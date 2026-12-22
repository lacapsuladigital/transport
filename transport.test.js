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

import {buildLeg,locate,routeMatches,orderedStops,decodePolyline} from './docs/navigation.js'

test('Navegació: projecció al tram, distància al gir, avanç i pèrdua de ruta',()=>{
  const start={lat:41,lng:2},turn={lat:41.001,lng:2},end={lat:41.001,lng:2.001}
  const leg=buildLeg({steps:[{start,end:turn,maneuver:'DEPART',instruction:'Continua recte'},{start:turn,end,maneuver:'TURN_RIGHT',instruction:'Gira a la dreta'}]})
  const first=locate(leg,{lat:41.0005,lng:2,accuracy:5})
  assert.equal(first.instruction,'Gira a la dreta')
  assert.equal(first.maneuver,'TURN_RIGHT')
  assert.ok(first.maneuverDistance>50&&first.maneuverDistance<60)
  const second=locate(leg,{lat:41.001,lng:2.0005,accuracy:5},first.offset)
  assert.equal(second.maneuver,'ARRIVE')
  assert.ok(second.remaining<45&&second.remaining>35)
  assert.ok(second.offset>first.offset)
  assert.equal(locate(leg,{lat:41.005,lng:2.005,accuracy:5},second.offset).offRoute,true)
  assert.equal(locate(leg,null),null)
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'),[{lat:38.5,lng:-120.2},{lat:40.7,lng:-120.95},{lat:43.252,lng:-126.453}])
})
test('Noves parades del local invaliden la ruta anterior i es respecta l’ordre nou',()=>{
  const trip={stops:[{id:'a'},{id:'b'},{id:'c',done:1}]}
  const old={legs:[{id:'b'},{id:'a'}]}
  assert.equal(routeMatches(trip,old),true)
  assert.deepEqual(orderedStops(trip.stops,old).map(s=>s.id),['b','a'])
  trip.stops.push({id:'d'})
  assert.equal(routeMatches(trip,old),false)
  assert.deepEqual(orderedStops(trip.stops,old).map(s=>s.id),['b','a','d'])
  const updated={legs:[{id:'d'},{id:'a'},{id:'b'}]}
  assert.equal(routeMatches(trip,updated),true)
  assert.deepEqual(orderedStops(trip.stops,updated).map(s=>s.id),['d','a','b'])
})
test('Routes API demana instruccions, geometria i català',async()=>{
  const r=await plan({address:'Base'},[{id:'a',address:'A'}],'mock',async(url,params)=>{
    const data=JSON.parse(params.body)
    assert.equal(data.languageCode,'ca')
    assert.equal(data.polylineQuality,'HIGH_QUALITY')
    assert.match(params.headers['X-Goog-FieldMask'],/routes\.legs\.steps\.navigationInstruction/)
    const point={latLng:{latitude:41,longitude:2}}
    return Response.json({routes:[{duration:'60s',distanceMeters:1000,polyline:{encodedPolyline:'abc'},legs:[{
      duration:'60s',distanceMeters:1000,endLocation:point,steps:[{distanceMeters:1000,polyline:{encodedPolyline:'abc'},startLocation:point,endLocation:point,navigationInstruction:{instructions:'Gira a l’esquerra',maneuver:'TURN_LEFT'}}]
    }]}]})
  })
  assert.equal(r.legs[0].steps[0].instruction,'Gira a l’esquerra')
  assert.equal(r.legs[0].steps[0].maneuver,'TURN_LEFT')
  assert.equal(r.legs[0].meters,1000)
  assert.ok(r.generatedAt)
})
