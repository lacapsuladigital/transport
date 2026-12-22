import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {plan,distance} from './routes.js'

test('Compara destinos y conserva la correspondencia de tramos y paradas',async()=>{
  const stops=['A','B','C'].map(id=>({id,address:id}))
  const result=await plan({address:'Base'},stops,'mock',async(url,params)=>{
    const data=JSON.parse(params.body)
    assert.equal(data.routingPreference,'TRAFFIC_AWARE')
    assert.ok(data.optimizeWaypointOrder)
    const duration=data.destination.address==='B'?'30s':'45s'
    return Response.json({routes:[{duration,optimizedIntermediateWaypointIndex:[1,0],
      legs:stops.map(()=>({duration:'10s',endLocation:{latLng:{latitude:41,longitude:2}}})),polyline:{encodedPolyline:'xyz'}}]})
  })
  assert.deepEqual(result.legs.map(l=>l.id),['C','A','B'])
  assert.equal(result.legs[2].eta-result.legs[0].eta,20000)
  assert.ok(Math.abs(distance({lat:41,lng:2},{lat:41.001,lng:2})-111)<1)
})

test('Dos sesiones, permisos, GPS, cámara, ruta en marcha y persistencia',async t=>{
  const dir=mkdtempSync(tmpdir()+'/transport-')
  const env={DATA_DIR:dir,PORT:'31892',LOCAL_PASSWORD:randomUUID(),DRIVER_PASSWORD:randomUUID()}
  let child
  async function boot(){
    child=spawn(process.execPath,['server.js'],{env,stdio:['ignore','pipe','inherit']})
    await once(child.stdout,'data')
  }
  async function shutdown(){child.kill();await once(child,'exit')}
  t.after(async()=>{await shutdown();rmSync(dir,{recursive:true})})
  await boot()
  let trip=''
  const call=(path,cookie='',data)=>fetch('http://127.0.0.1:'+env.PORT+'/'+path,{
    method:data?'POST':'GET',headers:{cookie,'x-transport':'1','x-trip':trip},
    body:Buffer.isBuffer(data)?data:JSON.stringify(data)})
  const login=async password=>(await call('login','',{password})).headers.get('set-cookie').split(';')[0]
  const state=async cookie=>(await call('state',cookie)).json()
  async function act(cookie,action,data={},status=200){
    const res=await call('action',cookie,{action,trip,...data})
    assert.equal(res.status,status,await res.text())
  }
  assert.equal((await call('state')).status,401)
  const l=await login(env.LOCAL_PASSWORD),d=await login(env.DRIVER_PASSWORD)
  trip=(await state(l)).trip.id
  await act(d,'start')
  const stop={name:'Estudio',address:'Calle 1',contact:'Recepción',phone:'123',notes:'Dejar material'}
  await act(d,'add',stop,403)
  await act(l,'place',stop)
  await act(l,'add',stop)
  const [s]=(await state(d)).trip.stops
  assert.equal(s.notes,stop.notes)
  await act(d,'finish',{},409)
  await act(d,'gps',{lat:41,lng:2,accuracy:4})
  await new Promise(resolve=>setTimeout(resolve,400))
  await act(d,'gps',{lat:41.0002,lng:2,accuracy:4})
  assert.ok((await state(l)).trip.meters>20)
  const jpeg=Buffer.from([255,216,255,217])
  assert.equal((await call('camera',l,jpeg)).status,403)
  assert.equal((await call('camera',d,jpeg)).status,200)
  assert.deepEqual(Buffer.from(await (await call('camera',l)).arrayBuffer()),jpeg)
  await act(d,'arrive',s)
  await act(d,'done',s)
  assert.ok((await state(l)).trip.stops[0].done)
  await act(d,'finish')
  assert.equal((await call('camera',l)).status,204)
  await act(l,'new')
  await act(l,'add',stop,409)
  await shutdown()
  await boot()
  const again=await login(env.LOCAL_PASSWORD)
  assert.equal((await state(again)).places[0].name,stop.name)
  assert.equal((await (await call('history',again)).json())[0].id,trip)
})
