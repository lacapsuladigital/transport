// Local navigation runs from the GPS and Google Routes step geometry. No extra API.
const R=6371000,rad=Math.PI/180
export function distance(a,b){
  const h=Math.sin((a.lat-b.lat)*rad/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2
  return 2*R*Math.asin(Math.min(1,Math.sqrt(h)))
}
export function decodePolyline(encoded=''){
  const points=[];let i=0,lat=0,lng=0
  function read(){
    let value=0,shift=0,b
    do{if(i>=encoded.length||shift>30)throw Error('Polilínia no vàlida');b=encoded.charCodeAt(i++)-63;value|=(b&31)<<shift;shift+=5}while(b>=32)
    return value&1?~(value>>1):value>>1
  }
  try{while(i<encoded.length){lat+=read();lng+=read();points.push({lat:lat/1e5,lng:lng/1e5})}}catch{return []}
  return points
}
export function orderedStops(stops,route){
  const rank=new Map((route?.legs||[]).map((l,i)=>[l.id,i]))
  return stops.filter(s=>!s.done).sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity))
}
export const RETURN_ID='__base__'
export function navigationStops(trip,route,baseAddress=''){
  const pending=orderedStops(trip.stops,route)
  if(!trip.end&&(trip.stops.length||trip.start))pending.push({
    id:RETURN_ID,name:'Tornada al local',address:route?.returnAddress||baseAddress||'Adreça del local pendent de configurar',return:true
  })
  return pending
}
export function routeMatches(trip,route){
  const pending=trip.stops.filter(s=>!s.done)
  if(!route||!Array.isArray(route.legs))return false
  const returning=route.returnId===RETURN_ID
  return pending.length+Number(returning)===route.legs.length&&(!returning||route.legs.at(-1)?.id===RETURN_ID)&&pending.every(s=>route.legs.some(l=>l.id===s.id))
}
export function buildLeg(leg){
  let total=0;const segments=[],steps=[]
  for(const step of leg?.steps||[]){
    let points=decodePolyline(step.line)
    if(points.length<2&&step.start&&step.end)points=[step.start,step.end]
    const start=total
    for(let i=1;i<points.length;i++){
      const length=distance(points[i-1],points[i])
      if(length<.1)continue
      segments.push({a:points[i-1],b:points[i],start:total,length});total+=length
    }
    steps.push({...step,startAt:start,endAt:total})
  }
  return {segments,steps,total}
}
function project(p,{a,b,start,length}){
  const x=(a.lng-p.lng)*rad*R*Math.cos(p.lat*rad),y=(a.lat-p.lat)*rad*R
  const dx=(b.lng-a.lng)*rad*R*Math.cos(p.lat*rad),dy=(b.lat-a.lat)*rad*R
  const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)))
  return {offset:start+t*length,dist:Math.hypot(x+t*dx,y+t*dy)}
}
export function locate(leg,p,previous=null){
  if(!p||!leg.segments.length)return null
  const candidates=leg.segments.map(s=>project(p,s))
  const closest=candidates.reduce((a,b)=>a.dist<b.dist?a:b)
  // Prefer continuity and avoid jumping to another branch of a crossing.
  const near=candidates.filter(c=>c.dist<=closest.dist+12&& (previous===null||c.offset>=previous-50&&c.offset<=previous+350))
  const best=near.length?near.reduce((a,b)=>previous===null?(a.offset<b.offset?a:b):(Math.abs(a.offset-previous)<Math.abs(b.offset-previous)?a:b)):closest
  const offRoute=closest.dist>Math.max(65,(p.accuracy||0)+35)
  const offset=offRoute?previous??best.offset:Math.max(previous??0,best.offset)
  const i=leg.steps.findIndex(s=>s.endAt>offset+8)
  const current=i<0?leg.steps.length-1:i
  const step=leg.steps[current]
  const next=leg.steps[current+1]
  return {offset,offRoute,crossTrack:closest.dist,remaining:Math.max(0,leg.total-offset),
    maneuver:next?.maneuver||'ARRIVE',instruction:next?.instruction||'Arribada a la parada',
    maneuverDistance:Math.max(0,(step?.endAt??leg.total)-offset),index:current}
}
export function formatDistance(m){
  if(!Number.isFinite(m))return '—'
  return m>=1000?(m/1000).toLocaleString('ca-ES',{maximumFractionDigits:1})+' km':Math.max(0,Math.round(m/10)*10)+' m'
}
export function maneuverIcon(m=''){
  if(m.includes('UTURN'))return '↶'
  if(m.includes('ROUNDABOUT'))return '⟳'
  if(m.includes('LEFT'))return '↰'
  if(m.includes('RIGHT'))return '↱'
  if(m==='ARRIVE'||m==='DESTINATION')return '◎'
  if(m.includes('MERGE')||m.includes('FORK'))return '↗'
  return '↑'
}
