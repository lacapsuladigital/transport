import {scheduleRoute,compareSchedule,candidateOrders} from './schedule.js'
const coordinate=location=>location?.latLng?{lat:location.latLng.latitude,lng:location.latLng.longitude}:null;
const endpoint='https://routes.googleapis.com/directions/v2:computeRoutes'
async function route(origin,order,key,request,optimize=false,departure=Date.now()){
  const point=({address})=>({address}),end=order.at(-1),middle=order.slice(0,-1)
  const res=await request(endpoint,{
    method:'POST',signal:AbortSignal.timeout(12000),
    headers:{'Content-Type':'application/json','X-Goog-Api-Key':key,
      'X-Goog-FieldMask':'routes.duration,routes.distanceMeters,routes.legs.duration,routes.legs.distanceMeters,routes.legs.startLocation,routes.legs.endLocation,routes.legs.polyline.encodedPolyline,routes.legs.steps.distanceMeters,routes.legs.steps.polyline.encodedPolyline,routes.legs.steps.navigationInstruction,routes.legs.steps.startLocation,routes.legs.steps.endLocation,routes.polyline.encodedPolyline,routes.optimizedIntermediateWaypointIndex'},
    body:JSON.stringify({origin,destination:point(end),intermediates:middle.map(point),travelMode:'DRIVE',
      routingPreference:'TRAFFIC_AWARE',...(departure>Date.now()+60000?{departureTime:new Date(departure).toISOString()}:{}),optimizeWaypointOrder:optimize&&middle.length>1,regionCode:'ES',languageCode:'ca',polylineQuality:'HIGH_QUALITY'})
  })
  if(!res.ok)throw Error('Google Routes HTTP '+res.status)
  const [r]=(await res.json()).routes||[]
  if(!r||r.legs?.length!==order.length)throw Error('Trams incomplets')
  const ordered=optimize&&middle.length>1?r.optimizedIntermediateWaypointIndex.map(i=>middle[i]).concat(end):order
  if(ordered.length!==r.legs.length||new Set(ordered.map(s=>s.id)).size!==order.length)throw Error('Ordre no vàlid')
  const legs=r.legs.map((leg,i)=>{
    const {latitude:lat,longitude:lng}=leg.endLocation.latLng
    return {id:ordered[i].id,lat,lng,meters:leg.distanceMeters||0,seconds:parseFloat(leg.duration||0),line:leg.polyline?.encodedPolyline||'',
      steps:(leg.steps||[]).map(step=>({
        meters:step.distanceMeters||0,line:step.polyline?.encodedPolyline||'',
        start:coordinate(step.startLocation),end:coordinate(step.endLocation),
        instruction:step.navigationInstruction?.instructions||'',maneuver:step.navigationInstruction?.maneuver||'STRAIGHT'
      }))}
  })
  return {legs,seconds:parseFloat(r.duration||0),meters:r.distanceMeters||0,line:r.polyline.encodedPolyline,start:coordinate(r.legs[0]?.startLocation)}
}
function permutations(stops){
  if(stops.length<=1)return [stops]
  return stops.flatMap((s,i)=>permutations(stops.filter((_,j)=>i!==j)).map(p=>[s,...p]))
}
const respectsArrived=(order,stops)=>{
  const count=stops.filter(s=>s.arrived).length
  return order.slice(0,count).every(s=>s.arrived)
}
// Up to six Compute Routes requests per calculation (same maximum as before).
// No additional Google routing API, matrix SKU, or service is required.
export const RETURN_ID='__base__'
export async function plan(origin,stops,key,request=fetch,departure=Date.now(),baseAddress=''){
  const home=baseAddress?{id:RETURN_ID,address:baseAddress,scheduleKind:'flexible',serviceMinutes:0}:null
  if(!stops.length&&!home)throw Error('Sense parades')
  if(home&&stops.length>25)throw Error('Màxim de 25 parades pendents')
  const complete=order=>home?[...order,home]:order
  const all=complete(stops)
  const scheduled=stops.some(s=>['appointment','opening'].includes(s.scheduleKind)||s.arrived)
  const valid=[];let attempted=0,failed=0
  async function evaluate(orders,optimize){
    attempted+=orders.length
    const results=await Promise.allSettled(orders.map(order=>route(origin,complete(order),key,request,optimize,departure)))
    for(const r of results)if(r.status==='fulfilled')valid.push(scheduleRoute(r.value,all,departure));else failed++
    return results
  }
  if(!scheduled&&home){
    await evaluate([stops],true)
  }else if(!scheduled){
    const candidates=stops.length<=6?stops:[stops.at(-1)]
    await evaluate(candidates.map(end=>stops.filter(s=>s!==end).concat(end)),true)
  }else if(stops.length<=3){
    // Exhaustive: for three or fewer stops, every admissible order is checked.
    await evaluate(permutations(stops).filter(order=>respectsArrived(order,stops)),false)
  }else{
    // One geographic baseline, then up to five schedule-aware candidate orders.
    const baselineOrder=[...stops].sort((a,b)=>Number(!!b.arrived)-Number(!!a.arrived))
    await evaluate([baselineOrder],!stops.some(s=>s.arrived))
    if(valid.length){
      const base=home?{...valid[0],legs:valid[0].legs.slice(0,-1),seconds:valid[0].seconds-valid[0].legs.at(-1).seconds,returnLeg:valid[0].legs.at(-1)}:valid[0]
      await evaluate(candidateOrders(stops,base,origin,departure,5).filter(order=>respectsArrived(order,stops)),false)
    }else{
      const deadline=[...baselineOrder].sort((a,b)=>Number(!!b.arrived)-Number(!!a.arrived)||(a.timeTo||'99:99').localeCompare(b.timeTo||'99:99'))
      await evaluate([deadline],false)
    }
  }
  if(!valid.length)throw Error('No hi ha cap ruta disponible')
  return {...valid.sort(compareSchedule)[0],generatedAt:Date.now(),partial:failed>0,scheduled,compared:attempted,...(home?{returnId:RETURN_ID,returnAddress:baseAddress}:{})}
}
export function distance(a,b) {
  const rad=Math.PI/180
  const h=Math.sin((a.lat-b.lat)*rad/2)**2+
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2
  return 12742000*Math.asin(Math.min(1,Math.sqrt(h)))
}
