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
// Map geometry is the leg polyline, NOT turn instructions or step descriptions.
const clamp=(v,min,max)=>Math.min(max,Math.max(min,v))
export const normalizeHeading=n=>((n%360)+360)%360
export const headingDelta=(a,b)=>((b-a+540)%360)-180
export const blendHeading=(a,b,t)=>normalizeHeading(a+headingDelta(a,b)*t)
export function bearing(a,b){
  const y=Math.sin((b.lng-a.lng)*rad)*Math.cos(b.lat*rad)
  const x=Math.cos(a.lat*rad)*Math.sin(b.lat*rad)-Math.sin(a.lat*rad)*Math.cos(b.lat*rad)*Math.cos((b.lng-a.lng)*rad)
  return normalizeHeading(Math.atan2(y,x)/rad)
}
export function pointAhead(p,heading,meters){
  const lat=p.lat*rad,lng=p.lng*rad,d=meters/R,h=heading*rad
  const y=Math.asin(Math.sin(lat)*Math.cos(d)+Math.cos(lat)*Math.sin(d)*Math.cos(h))
  const x=lng+Math.atan2(Math.sin(h)*Math.sin(d)*Math.cos(lat),Math.cos(d)-Math.sin(lat)*Math.sin(y))
  return {lat:y/rad,lng:((x/rad+540)%360)-180}
}
export function buildPath(points=[]){
  let total=0;const segments=[]
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],length=distance(a,b)
    if(!Number.isFinite(length)||length<.1)continue
    segments.push({a,b,start:total,length,heading:bearing(a,b),pointIndex:i});total+=length
  }
  return {points,segments,total}
}
function project(p,{a,b,start,length,heading,pointIndex}){
  const x=(a.lng-p.lng)*rad*R*Math.cos(p.lat*rad),y=(a.lat-p.lat)*rad*R
  const dx=(b.lng-a.lng)*rad*R*Math.cos(p.lat*rad),dy=(b.lat-a.lat)*rad*R
  const t=clamp(-(x*dx+y*dy)/(dx*dx+dy*dy||1),0,1)
  return {offset:start+t*length,dist:Math.hypot(x+t*dx,y+t*dy),point:{lat:a.lat+(b.lat-a.lat)*t,lng:a.lng+(b.lng-a.lng)*t},heading:heading??bearing(a,b),pointIndex}
}
export function matchPath(path,p,previous=null){
  if(!p||!path?.segments.length)return null
  const accuracy=Number.isFinite(p.accuracy)?p.accuracy:30
  const heading=Number.isFinite(p.heading)&&(p.speed??0)>=2.5?p.heading:null
  const prior=previous?.at&&p.at&&p.at-previous.at>30000?null:typeof previous==='number'?previous:previous?.offset
  const elapsed=previous?.at&&p.at?clamp((p.at-previous.at)/1000,0,15):2
  // Restrict jumps on loops and parallel carriageways to plausible progress between fixes.
  const forward=typeof previous==='number'?350:Math.max(75,(Math.max(3,p.speed||0)+10)*elapsed+accuracy*2)
  const candidates=path.segments.map(s=>project(p,s))
  const closest=candidates.reduce((a,b)=>a.dist<b.dist?a:b)
  const near=candidates.filter(c=>c.dist<=closest.dist+Math.min(25,accuracy+6))
  const plausible=Number.isFinite(prior)?near.filter(c=>c.offset>=prior-45&&c.offset<=prior+forward):near
  const score=c=>c.dist+(heading===null?0:Math.abs(headingDelta(heading,c.heading))*.22)+(Number.isFinite(prior)?Math.abs(c.offset-prior)*.05:0)
  const best=(plausible.length?plausible:near).reduce((a,b)=>score(a)<=score(b)?a:b)
  const wrongWay=heading!==null&&accuracy<=30&&Math.abs(headingDelta(heading,best.heading))>125
  const discontinuous=Number.isFinite(prior)&&!plausible.length
  const offRoute=closest.dist>clamp(accuracy+20,32,65)||wrongWay||discontinuous
  const confident=!offRoute&&!discontinuous&&accuracy<=35&&best.dist<=Math.min(28,accuracy+9)
  const offset=offRoute||discontinuous?(prior??best.offset):best.offset
  return {offset,remaining:Math.max(0,path.total-offset),offRoute,wrongWay,confident,crossTrack:closest.dist,point:confident?best.point:null,heading:confident?best.heading:null,pointIndex:confident?best.pointIndex:null,at:p.at}
}
export function pathPointAt(path,offset){
  if(!path?.segments.length)return null
  const segment=path.segments.find(s=>s.start+s.length>=offset)||path.segments.at(-1)
  const t=clamp((offset-segment.start)/segment.length,0,1)
  return {lat:segment.a.lat+(segment.b.lat-segment.a.lat)*t,lng:segment.a.lng+(segment.b.lng-segment.a.lng)*t}
}
export function remainingPath(path,match){
  if(!match?.point||!Number.isInteger(match.pointIndex))return path.points
  return [match.point,...path.points.slice(match.pointIndex)]
}
export function navigationEstimate(leg,path,match,now=Date.now()){
  if(!leg||!path?.total||!match?.confident||!Number.isFinite(leg.meters)||!Number.isFinite(leg.seconds))return null
  const fraction=clamp(match.remaining/path.total,0,1)
  const meters=Math.max(0,leg.meters*fraction)
  const seconds=Math.max(0,leg.seconds*fraction)
  return {meters,seconds,eta:now+seconds*1000}
}
export function adaptiveZoom(speed=0){return clamp(18.6-Math.max(0,speed)*.067,16.3,18.6)}
export function gpsSample(coords,at,previous=null,now=Date.now()){
  const {latitude:lat,longitude:lng,accuracy,heading,speed}=coords
  if(![lat,lng,accuracy,at].every(Number.isFinite)||Math.abs(lat)>90||Math.abs(lng)>180||accuracy<0||accuracy>60||now-at>15000||at>now+5000||(previous&&at<=previous.at))return null
  const seconds=previous?(at-previous.at)/1000:0,travel=previous?distance(previous,{lat,lng}):0
  if(previous&&seconds<30&&travel>65*seconds+accuracy+previous.accuracy+20)return null
  const measured=Number.isFinite(speed)&&speed>=0&&speed<65?speed:previous&&seconds>0?Math.max(0,travel-Math.max(accuracy,previous.accuracy)*.45)/seconds:null
  let course=Number.isFinite(heading)&&heading>=0&&(measured??0)>=2?normalizeHeading(heading):null
  if(course===null&&previous&&travel>Math.max(7,(accuracy+previous.accuracy)*.45)&&(measured??0)>=2)course=bearing(previous,{lat,lng})
  return {lat,lng,accuracy,at,speed:measured,heading:course}
}
export function locate(leg,p,previous=null){
  const result=matchPath(leg,p,previous)
  if(!result)return null
  const i=leg.steps.findIndex(s=>s.endAt>result.offset+8)
  const current=i<0?leg.steps.length-1:i
  const step=leg.steps[current],next=leg.steps[current+1]
  return {...result,maneuver:next?.maneuver||'ARRIVE',instruction:next?.instruction||'Arribada a la parada',
    maneuverDistance:Math.max(0,(step?.endAt??leg.total)-result.offset),index:current}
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
