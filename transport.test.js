import test from 'node:test'
import assert from 'node:assert/strict'
import {plan,distance} from './supabase/functions/transport-route/plan.js'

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


test('Cliente Supabase: autenticación, RPC y dos canales de cámara privados',async t=>{
  const originalFetch=globalThis.fetch, originalWS=globalThis.WebSocket
  const storage=new Map()
  globalThis.sessionStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}
  const calls=[]
  globalThis.fetch=async(url,params)=>{
    calls.push({url,params})
    if(url.includes('grant_type=password'))return Response.json({access_token:'jwt-test',refresh_token:'refresh-test',expires_in:3600})
    return Response.json({role:'local',trip:{id:'test'}})
  }
  class MockSocket{
    static OPEN=1
    constructor(url){this.url=url;this.readyState=1;this.out=[];MockSocket.instance=this}
    send(s){this.out.push(JSON.parse(s))}
    close(){this.readyState=3}
    emit(m){this.onmessage({data:JSON.stringify(m)})}
  }
  globalThis.WebSocket=MockSocket
  t.after(()=>{globalThis.fetch=originalFetch;globalThis.WebSocket=originalWS;delete globalThis.sessionStorage})
  const {api,signedIn,CameraChannel}=await import('./docs/backend.js')
  await api('login',{email:'local@example.invalid',password:'fake'})
  assert.equal(signedIn(),true)
  await api('state');await api('action',{action:'gps'})
  assert.equal(calls[1].params.headers.Authorization,'Bearer jwt-test')
  assert.deepEqual(JSON.parse(calls[2].params.body),{v:{action:'gps'}})
  let received,ready
  const channel=new CameraChannel('test','local',(event,payload)=>{received={event,payload}},x=>ready=x)
  t.after(()=>channel.stop())
  await new Promise(resolve=>setImmediate(resolve))
  const ws=MockSocket.instance
  ws.onopen()
  const joins=ws.out.filter(m=>m.event==='phx_join')
  assert.equal(joins.length,2)
  assert.ok(joins.every(m=>m.payload.config.private&&m.payload.access_token==='jwt-test'))
  for(const join of joins)ws.emit({event:'phx_reply',topic:join.topic,ref:join.ref,payload:{status:'ok'}})
  assert.equal(ready,true)
  assert.equal(channel.send('view',{}),true)
  assert.ok(ws.out.at(-1).topic.endsWith(':requests'))
  ws.emit({topic:'realtime:transport-camera:test:frames',event:'broadcast',payload:{event:'frame',payload:{jpg:'test'}}})
  assert.deepEqual(received,{event:'frame',payload:{jpg:'test'}})
  channel.stop()
  await api('logout')
  assert.equal(signedIn(),false)
  assert.ok(calls.at(-1).url.endsWith('/auth/v1/logout?scope=local'))
})

import {effectiveMode} from './docs/mode.js'
test('La cuenta team puede seleccionar cualquiera de los dos modos',()=>{
  assert.equal(effectiveMode('team',null,false),'local')
  assert.equal(effectiveMode('team',null,true),'driver')
  assert.equal(effectiveMode('team','local',true),'local')
  assert.equal(effectiveMode('team','driver',false),'driver')
  assert.equal(effectiveMode('driver','local'),'driver')
  assert.equal(effectiveMode('local','driver'),'local')
})

import {addressFields,formatAddress} from './docs/address.js'
test('Dirección estructurada: cinco campos, CP de 5 dígitos y conservación de anteriores',()=>{
  const values={via:'Carrer',street:'de la Pau',number:'12',postalCode:'08850',city:'Gavà'}
  const address='Carrer de la Pau, 12, 08850 Gavà, España'
  assert.equal(formatAddress(values),address)
  assert.equal(formatAddress({...values,postalCode:'8850'}),'')
  assert.equal(formatAddress({...values,number:'s/n'}),'Carrer de la Pau, s/n, 08850 Gavà, España')
  assert.deepEqual(addressFields({...values,address}),{fields:values,legacy:''})
  assert.deepEqual(addressFields({address}),{fields:values,legacy:address})
  assert.equal(addressFields({address:'Carrer de la Pau 12, Gavà'}).fields.postalCode,'')
  assert.equal(addressFields({address:'Dirección antigua'}).legacy,'Dirección antigua')
})
