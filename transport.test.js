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

import {localTimestamp,localDate,timing,scheduleRoute} from './supabase/functions/transport-route/schedule.js'
import {appointmentEnd,validateSchedule,scheduleFields} from './docs/schedule.js'
const dec='2026-12-22'
const at=t=>localTimestamp(dec,t)
const delivery={id:'delivery',address:'Delivery',task:'delivery',scheduleKind:'appointment',scheduleDate:dec,timeFrom:'09:30',timeTo:'10:00',serviceMinutes:5}
const shop={id:'shop',address:'Shop',task:'pickup',scheduleKind:'opening',timeFrom:'10:00',timeTo:'13:00',timeFrom2:'15:00',timeTo2:'19:00',serviceMinutes:5}
function mockRoutes(travel,calls=[]){
  return async(url,params)=>{
    const data=JSON.parse(params.body),addresses=data.intermediates.map(p=>p.address).concat(data.destination.address)
    calls.push(addresses)
    let prev='Base'
    const legs=addresses.map((address,i)=>{
      const seconds=travel(prev,address);prev=address
      return {duration:seconds+'s',distanceMeters:seconds*10,startLocation:{latLng:{latitude:41+i*.01,longitude:2}},endLocation:{latLng:{latitude:41+(i+1)*.01,longitude:2}},steps:[]}
    })
    return Response.json({routes:[{duration:legs.reduce((s,l)=>s+parseFloat(l.duration),0)+'s',distanceMeters:legs.reduce((s,l)=>s+l.distanceMeters,0),legs,polyline:{encodedPolyline:'xyz'},optimizedIntermediateWaypointIndex:data.intermediates.map((_,i)=>i)}]})
  }
}
test('Horaris: es prioritza el lliurament 09:30–10:00 davant del local que obre a les 10, encara que sigui més lluny',async()=>{
  const calls=[]
  const result=await plan({address:'Base'},[shop,delivery],'mock',mockRoutes((a,b)=>a==='Base'&&b==='Delivery'?1200:a==='Base'?300:600,calls),at('09:15'))
  assert.deepEqual(result.legs.map(l=>l.id),['delivery','shop'])
  assert.equal(result.legs[0].eta,at('09:35'))
  assert.equal(result.legs[1].arrivalAt,at('09:50'))
  assert.equal(result.legs[1].eta,at('10:00'))
  assert.equal(result.waitSeconds,600)
  assert.equal(result.conflicts,0)
  assert.equal(result.finishAt,at('10:05'))
  assert.equal(calls.length,2)
})
test('Horaris: la pausa del migdia obliga a esperar la reobertura i es compta el temps de servei',()=>{
  const early=timing(shop,at('13:05'),dec)
  assert.equal(early.eta,at('15:00'));assert.equal(early.waitSeconds,6900)
  const close=timing(shop,at('12:58'),dec)
  assert.equal(close.eta,at('15:00'))
  const missed=timing(delivery,at('09:58'),dec)
  assert.equal(missed.scheduleStatus,'late');assert.equal(missed.lateSeconds,180)
  assert.equal(timing(shop,at('19:10'),dec).scheduleStatus,'late')
})
test('Horaris: conserva el dia concertat i la zona horària de Madrid, hivern i estiu',()=>{
  assert.equal(new Date(at('09:30')).toISOString(),'2026-12-22T08:30:00.000Z')
  assert.equal(new Date(localTimestamp('2026-07-22','09:30')).toISOString(),'2026-07-22T07:30:00.000Z')
  assert.equal(localDate(at('23:30')),dec)
  assert.equal(timing(delivery,localTimestamp('2026-12-23','09:00'),'2026-12-23').scheduleStatus,'late')
  assert.equal(new Date(localTimestamp(dec,'24:00')).toISOString(),'2026-12-22T23:00:00.000Z')
})
test('Horaris: si cap ordre és compatible, marca el conflicte en lloc de fingir una hora viable',async()=>{
  const result=await plan({address:'Base'},[delivery,shop],'mock',mockRoutes(()=>600),at('10:15'))
  assert.equal(result.conflicts,1)
  assert.ok(result.legs.find(l=>l.id==='delivery').lateSeconds>0)
})
test('Horaris: amb diverses parades, proposa itineraris horaris i limita les consultes a sis',async()=>{
  const flexible=['A','B','C'].map(id=>({id,address:id,task:'other',scheduleKind:'flexible',serviceMinutes:5}))
  const calls=[]
  const result=await plan({address:'Base'},[shop,...flexible,delivery],'mock',mockRoutes(()=>600,calls),at('09:10'))
  assert.ok(calls.length<=6)
  assert.equal(result.conflicts,0)
  assert.ok(result.legs.findIndex(l=>l.id==='delivery')<result.legs.findIndex(l=>l.id==='shop'))
  assert.equal(result.legs.length,5)
})
test('Formulari: franja de 30 minuts, dues franges no solapades i data nova quan es reutilitza una fitxa',()=>{
  assert.equal(appointmentEnd('09:30'),'10:00')
  assert.equal(appointmentEnd('23:30'),'24:00')
  const data={task:'pickup',scheduleKind:'appointment',appointmentStart:'09:30',scheduleDate:dec,serviceMinutes:'5'}
  assert.equal(validateSchedule(data).timeTo,'10:00')
  assert.equal(validateSchedule(data,true).scheduleDate,'')
  assert.throws(()=>validateSchedule({...data,serviceMinutes:'31'}))
  assert.throws(()=>validateSchedule({...data,scheduleDate:''}))
  assert.throws(()=>validateSchedule({task:'other',scheduleKind:'opening',openingFrom:'09:00',openingTo:'13:00',openingFrom2:'12:00',openingTo2:'18:00',serviceMinutes:5}))
  const copied=scheduleFields({...delivery,scheduleDate:'2000-01-01'},false,true)
  assert.notEqual(copied.scheduleDate,'2000-01-01')
  assert.equal(copied.appointmentStart,'09:30')
})
test('Sortida prevista: Google rep la data futura i els horaris empren el dia de sortida',async()=>{
  const departure=Date.now()+86400000
  const date=localDate(departure)
  const nextStop={...delivery,scheduleDate:date}
  let requested
  const mock=mockRoutes(()=>600)
  const result=await plan({address:'Base'},[nextStop],'mock',async(url,params)=>{requested=JSON.parse(params.body);return mock(url,params)},departure)
  assert.equal(requested.departureTime,new Date(departure).toISOString())
  assert.equal(result.departureAt,departure)
  assert.ok(result.legs[0].eta>=departure)
})

import {navigationStops,RETURN_ID} from './docs/navigation.js'
test('Tornada: la base és la destinació fixa, amb horaris i distància de retorn inclosos',async()=>{
  const calls=[]
  const result=await plan({address:'Base'},[shop,delivery],'mock',mockRoutes((a,b)=>a==='Base'&&b==='Delivery'?1200:a==='Base'?300:600,calls),at('09:15'),'Base')
  assert.deepEqual(result.legs.map(l=>l.id),['delivery','shop',RETURN_ID])
  assert.ok(calls.every(c=>c.at(-1)==='Base'))
  assert.equal(result.returnId,RETURN_ID)
  assert.equal(result.conflicts,0)
  assert.equal(result.finishAt,at('10:15'))
  assert.equal(result.meters,24000)
  assert.equal(result.legs.at(-1).serviceSeconds,0)
  const trip={stops:[delivery,shop]}
  assert.equal(routeMatches(trip,result),true)
  assert.deepEqual(navigationStops(trip,result).map(s=>s.id),['delivery','shop',RETURN_ID])
  assert.equal(routeMatches(trip,{...result,legs:[result.legs.at(-1),...result.legs.slice(0,-1)]}),false)
})
test('Tornada: després de completar totes les parades es calcula i navega fins al local',async()=>{
  const result=await plan({location:{latLng:{latitude:41,longitude:2}}},[],'mock',mockRoutes(()=>900),at('12:00'),'Base')
  const trip={start:at('09:00'),stops:[{...shop,done:at('11:55')}]}
  assert.deepEqual(result.legs.map(l=>l.id),[RETURN_ID])
  assert.equal(result.finishAt,at('12:15'))
  assert.equal(routeMatches(trip,result),true)
  assert.deepEqual(navigationStops(trip,result).map(s=>s.id),[RETURN_ID])
  assert.equal(navigationStops({...trip,end:at('12:15')},result).length,0)
  assert.equal(routeMatches({...trip,stops:[...trip.stops,delivery]},result),false)
})
test('Tornada: els itineraris llargs mantenen el retorn i un pressupost de sis consultes',async()=>{
  const calls=[]
  const stops=[shop,delivery,...['A','B','C'].map(id=>({id,address:id}))]
  const result=await plan({address:'Base'},stops,'mock',mockRoutes(()=>600,calls),at('09:10'),'Base')
  assert.equal(result.legs.length,6)
  assert.equal(result.legs.at(-1).id,RETURN_ID)
  assert.ok(calls.length<=6&&calls.every(c=>c.at(-1)==='Base'))
  assert.equal(result.conflicts,0)
  await assert.rejects(plan({address:'Base'},Array.from({length:26},(_,i)=>({id:String(i),address:String(i)})),'mock',mockRoutes(()=>60),at('09:00'),'Base'),/25/)
})

import {buildPath,matchPath,remainingPath,navigationEstimate,gpsSample,adaptiveZoom,blendHeading,pointAhead,pathPointAt} from './docs/navigation.js'
test('GPS: encaixa una fixació precisa a la geometria del tram, retalla el recorregut i actualitza ETA',()=>{
  const path=buildPath([{lat:41,lng:2},{lat:41.001,lng:2},{lat:41.001,lng:2.001}])
  const p={lat:41.0005,lng:2.00005,accuracy:8,heading:0,speed:8,at:10000}
  const match=matchPath(path,p)
  assert.equal(match.confident,true)
  assert.equal(match.offRoute,false)
  assert.ok(Math.abs(match.point.lng-2)<1e-8)
  assert.ok(match.remaining<145&&match.remaining>130)
  assert.deepEqual(remainingPath(path,match)[0],match.point)
  assert.deepEqual(pathPointAt(path,path.total),path.points.at(-1))
  const estimate=navigationEstimate({meters:200,seconds:120},path,match,10000)
  assert.ok(estimate.meters>130&&estimate.meters<150)
  assert.ok(estimate.eta>90000&&estimate.eta<110000)
})
test('GPS: la continuïtat i el rumb eviten saltar a una calçada paral·lela amb final de ruta proper',()=>{
  const path=buildPath([{lat:41,lng:2},{lat:41.005,lng:2},{lat:41.005,lng:2.0002},{lat:41,lng:2.0002}])
  const p={lat:41.001,lng:2.00007,accuracy:12,heading:0,speed:10,at:10000}
  const first=matchPath(path,p)
  assert.ok(first.offset<130)
  const next=matchPath(path,{...p,lat:41.0011,lng:2.00013,at:11000},first)
  assert.equal(next.confident,true)
  assert.ok(next.offset<150)
  const bad=matchPath(path,{...p,lat:41.003,lng:2.002,at:12000},next)
  assert.equal(bad.offRoute,true);assert.equal(bad.point,null)
  const uncertain=matchPath(path,{...p,accuracy:55})
  assert.equal(uncertain.confident,false)
})
test('GPS: descarta mostres antigues, salts impossibles i sentits contraris; no fixa una posició falsa',()=>{
  const now=100000
  const p=gpsSample({latitude:41,longitude:2,accuracy:5,heading:359,speed:10},now,null,now)
  assert.equal(p.heading,359)
  assert.equal(gpsSample({latitude:41.1,longitude:2,accuracy:5,heading:0,speed:10},now+1000,p,now+1000),null)
  assert.equal(gpsSample({latitude:41,longitude:2,accuracy:5},now-16000,null,now),null)
  const path=buildPath([{lat:41,lng:2},{lat:41.002,lng:2}])
  assert.equal(matchPath(path,{lat:41.0005,lng:2,accuracy:5,heading:180,speed:10}).wrongWay,true)
  assert.equal(blendHeading(359,1,.5),0)
  assert.ok(adaptiveZoom(4)>adaptiveZoom(25))
  assert.ok(pointAhead(p,0,50).lat>p.lat)
})
test('Routes API: la geometria completa de cada tram es retorna separada dels passos',async()=>{
  const r=await plan({address:'Base'},[{id:'a',address:'A'}],'mock',async(url,params)=>{
    assert.match(params.headers['X-Goog-FieldMask'],/routes\.legs\.polyline\.encodedPolyline/)
    return Response.json({routes:[{duration:'60s',distanceMeters:1000,polyline:{encodedPolyline:'overview'},legs:[{
      duration:'60s',distanceMeters:1000,endLocation:{latLng:{latitude:41,longitude:2}},polyline:{encodedPolyline:'leg-polyline'},steps:[]
    }]}]})
  })
  assert.equal(r.legs[0].line,'leg-polyline')
  assert.equal(r.line,'overview')
})

import {fetchStatistics,summarizeStatistics,statisticsSheets,localDay} from './docs/statistics.js'
import {makeXlsx} from './docs/xlsx.js'
test('Estadístiques: inclou tot l’historial, no només les 50 últimes rutes, sense duplicats',async()=>{
  const all=Array.from({length:203},(_,i)=>({id:'id-'+i,closedAt:1000-i}))
  const calls=[]
  const result=await fetchStatistics(async cursor=>{calls.push(cursor);const start=cursor.p_before_id?all.findIndex(t=>t.id===cursor.p_before_id)+1:0;return all.slice(start,start+100)})
  assert.equal(result.length,203)
  assert.deepEqual(calls,[{},{p_before_closed:901,p_before_id:'id-99'},{p_before_closed:801,p_before_id:'id-199'}])
  await assert.rejects(fetchStatistics(async()=>all.slice(0,100)),/Paginació/)
})
test('Estadístiques: calcula km i durades reals, agrupa clients per nom/adreça, filtra dates de Madrid',()=>{
  const start=Date.parse('2026-12-20T08:00:00Z'),second=Date.parse('2026-12-21T08:00:00Z')
  const s=summarizeStatistics([
    {id:'a',start,end:start+3600000,meters:20000,returnedAt:start+3600000,stops:[{name:'CAFÈ A',address:'Carrer 1',done:start+120000,arrived:start+60000,task:'delivery'}]},
    {id:'b',start:second,end:second+7200000,meters:40000,stops:[{name:'cafe a',address:'carrer 1',done:second+60000,task:'pickup'},{name:'Cafe A',address:'Carrer 2',done:second+120000,task:'delivery'},{name:'No fet',address:'Carrer 3',task:'pickup'}]}
  ])
  assert.equal(s.trips.length,2);assert.equal(s.meters,60000);assert.equal(s.meanMeters,30000);assert.equal(s.meanElapsed,5400000)
  assert.equal(s.visits,3);assert.equal(s.customers.length,2);assert.equal(s.customers[0].visits,2);assert.equal(s.returns,1)
  assert.deepEqual(s.tasks,{delivery:2,pickup:1,other:0,unknown:0})
  assert.equal(summarizeStatistics(s.trips,'2026-12-21','2026-12-21').meters,40000)
  assert.equal(localDay(Date.parse('2026-12-20T23:30:00Z')),'2026-12-21')
  assert.deepEqual(statisticsSheets(s).map(x=>x.name),['Resum','Trajectes','Clients','Parades','Mesos'])
})
test('Excel: crea un fitxer XLSX amb valors numèrics i text escapats, inclosos noms que semblen fórmules',()=>{
  const bytes=makeXlsx([{name:'Resum',rows:[['Nom','Km'],['=1+1',20.5],['A & B',42]]}])
  assert.deepEqual([...bytes.slice(0,4)],[80,75,3,4])
  const content=new TextDecoder().decode(bytes)
  assert.match(content,/<t xml:space="preserve">=1\+1<\/t>/)
  assert.match(content,/<v>20\.5<\/v>/)
  assert.match(content,/A &amp; B/)
  assert.match(content,/xl\/workbook\.xml/)
})
