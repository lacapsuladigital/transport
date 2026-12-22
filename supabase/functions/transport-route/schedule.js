// Scheduling uses the operating timezone regardless of the phone/server timezone.
const ZONE='Europe/Madrid',MIN=60000
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
function parts(ms){return Object.fromEntries(formatter.formatToParts(ms).filter(p=>p.type!=='literal').map(p=>[p.type,+p.value]))}
export function localDate(ms){const p=parts(ms);return [p.year,String(p.month).padStart(2,'0'),String(p.day).padStart(2,'0')].join('-')}
export function minutes(value){
  if(value==='24:00')return 1440
  if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value||''))return null
  return +value.slice(0,2)*60 + +value.slice(3)
}
export function localTimestamp(date,time){
  const m=minutes(time)
  if(m===null||!/^\d{4}-\d{2}-\d{2}$/.test(date))return null
  const [y,mo,d]=date.split('-').map(Number)
  const target=Date.UTC(y,mo-1,d,0,m)
  let result=target
  // Resolve the UTC offset at the intended local time, including DST.
  for(let i=0;i<4;i++){const p=parts(result),rendered=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)
    const correction=target-rendered
    if(!correction)return result
    result+=correction
  }
  // An impossible local wall-clock time (DST gap) is an invalid window.
  return null
}
export function windowsFor(stop,date){
  if(!['appointment','opening'].includes(stop.scheduleKind))return []
  const useDate=stop.scheduleKind==='appointment'&&stop.scheduleDate?stop.scheduleDate:date
  const windows=[[stop.timeFrom,stop.timeTo]]
  if(stop.scheduleKind==='opening'&&stop.timeFrom2&&stop.timeTo2)windows.push([stop.timeFrom2,stop.timeTo2])
  return windows.map(([from,to])=>[localTimestamp(useDate,from),localTimestamp(useDate,to)]).filter(([a,b])=>Number.isFinite(a)&&Number.isFinite(b)&&a<b)
}
export function serviceSeconds(stop){return Math.max(0,Math.min(180,Number(stop.serviceMinutes)||0))*60}
export function timing(stop,arrivalAt,date,precomputed){
  const service=serviceSeconds(stop),end=service*1000
  const constrained=['appointment','opening'].includes(stop.scheduleKind)
  const windows=precomputed??windowsFor(stop,date)
  if(!constrained)return {arrivalAt,eta:arrivalAt,departAt:arrivalAt+end,waitSeconds:0,lateSeconds:0,scheduleStatus:'flexible',serviceSeconds:service}
  // Do not silently roll a missed shop or booked slot over to the next day.
  for(const [from,to] of windows){
    const eta=Math.max(arrivalAt,from)
    if(eta+end<=to)return {arrivalAt,eta,departAt:eta+end,waitSeconds:Math.round((eta-arrivalAt)/1000),lateSeconds:0,scheduleStatus:eta>arrivalAt?'waiting':'on-time',serviceSeconds:service,windowFrom:from,windowTo:to}
  }
  const last=windows.at(-1),eta=last?Math.max(arrivalAt,last[0]):arrivalAt
  const lateSeconds=last?Math.max(1,Math.ceil((eta+end-last[1])/1000)):86400
  return {arrivalAt,eta,departAt:eta+end,waitSeconds:Math.round((eta-arrivalAt)/1000),lateSeconds,scheduleStatus:'late',serviceSeconds:service,...(last?{windowFrom:last[0],windowTo:last[1]}:{})}
}
export function scheduleRoute(route,stops,departure){
  const byId=new Map(stops.map(s=>[s.id,s])),date=localDate(departure)
  let time=departure,waitSeconds=0,service=0,lateSeconds=0,conflicts=0,appointmentConflicts=0
  const legs=route.legs.map(leg=>{
    const stop=byId.get(leg.id)
    const travel=Math.max(0,leg.seconds)*1000
    // A stop already reached stays first. Use actual arrival to credit time already spent there.
    const arrival=stop?.arrived?Math.min(stop.arrived,time+travel):time+travel
    const slot=timing(stop||{},arrival,date)
    const remainingWait=stop?.arrived?Math.max(0,(slot.eta-departure)/1000):slot.waitSeconds
    const remainingService=stop?.arrived?Math.max(0,(slot.departAt-Math.max(departure,slot.eta))/1000):slot.serviceSeconds
    time=Math.max(time+travel,slot.departAt);waitSeconds+=remainingWait;service+=remainingService;lateSeconds+=slot.lateSeconds
    if(slot.scheduleStatus==='late'){conflicts++;if(stop?.scheduleKind==='appointment')appointmentConflicts++}
    return {...leg,...slot,waitSeconds:remainingWait,serviceSeconds:remainingService,departAt:time}
  })
  return {...route,legs,departureAt:departure,finishAt:time,waitSeconds,serviceSeconds:service,lateSeconds,conflicts,appointmentConflicts,elapsedSeconds:Math.max(0,(time-departure)/1000)}
}
export function compareSchedule(a,b){
  return a.conflicts-b.conflicts||a.appointmentConflicts-b.appointmentConflicts||a.lateSeconds-b.lateSeconds||a.elapsedSeconds-b.elapsedSeconds||a.seconds-b.seconds||a.meters-b.meters
}
// A bounded beam explores time-feasible itineraries without buying a quadratic Google
// Route Matrix. Estimated travel is used ONLY to generate candidates. Final ranking
// always uses the actual traffic-aware durations returned for the exact order.
export function candidateOrders(stops,baseline,origin,departure,max=5){
  const n=stops.length,date=localDate(departure),byId=new Map(stops.map((s,i)=>[s.id,i]))
  const coordinates=new Map(baseline.legs.map(l=>[l.id,{lat:l.lat,lng:l.lng}]))
  const first=origin.location?.latLng
  const start=first?{lat:first.latitude,lng:first.longitude}:baseline.start
  const positions=[...stops.map(s=>coordinates.get(s.id)),start]
  const direct=(a,b)=>{
    if(!a||!b)return null
    const r=Math.PI/180,h=Math.sin((a.lat-b.lat)*r/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin((a.lng-b.lng)*r/2)**2
    return 12742000*Math.asin(Math.min(1,Math.sqrt(h)))
  }
  const known=new Map();let totalD=0,totalS=0,previous=n
  for(const leg of baseline.legs){
    const i=byId.get(leg.id);known.set(previous+':'+i,leg.seconds)
    const d=direct(positions[previous],positions[i]);if(d!==null&&leg.seconds>0){totalD+=d;totalS+=leg.seconds}
    previous=i
  }
  const speed=Math.max(3,Math.min(22,totalS?totalD/totalS:9))
  const typical=Math.max(120,baseline.seconds/Math.max(1,n))
  const travel=(a,b)=>{const actual=known.get(a+':'+b);if(actual!==undefined)return actual
    const d=direct(positions[a],positions[b]);return d===null?typical:Math.max(60,d/speed)}
  const windows=stops.map(s=>windowsFor(s,date))
  const arrived=stops.map((s,i)=>s.arrived?i:-1).filter(i=>i>=0)
  const returnTravel=node=>{const d=direct(positions[node.last],baseline.returnLeg);return d===null?0:d/speed}
  const priority=(x,y)=>x.conflicts-y.conflicts||x.appointmentConflicts-y.appointmentConflicts||x.late-y.late||(x.time+1000*returnTravel(x))-(y.time+1000*returnTravel(y))||x.drive-y.drive
  let beam=[{order:[],mask:0,time:departure,conflicts:0,appointmentConflicts:0,late:0,drive:0,last:n}]
  for(let depth=0;depth<n;depth++){
    const expanded=[]
    for(const node of beam)for(let i=0;i<n;i++){
      if(node.mask&(1<<i))continue
      if(depth<arrived.length&&!arrived.includes(i))continue
      const seconds=travel(node.last,i),arrival=node.time+seconds*1000,slot=timing(stops[i],arrival,date,windows[i])
      expanded.push({order:[...node.order,i],mask:node.mask|(1<<i),time:slot.departAt,conflicts:node.conflicts+(slot.scheduleStatus==='late'?1:0),appointmentConflicts:node.appointmentConflicts+(slot.scheduleStatus==='late'&&stops[i].scheduleKind==='appointment'?1:0),late:node.late+slot.lateSeconds,drive:node.drive+seconds,last:i})
    }
    expanded.sort(priority)
    // Keep distinct candidate states, not dozens of permutations of the same subset.
    const seen=new Set()
    beam=expanded.filter(x=>{const key=x.mask+':'+x.last+':'+Math.floor(x.time/300000);if(seen.has(key))return false;seen.add(key);return true}).slice(0,80)
  }
  const result=[],used=new Set([baseline.legs.map(l=>l.id).join('|')])
  const add=order=>{const key=order.map(s=>s.id).join('|');if(!used.has(key)){used.add(key);result.push(order)}}
  // Include deadline-first and opening-first as distinct alternatives.
  const sorted=(field)=>stops.map((s,i)=>({s,i,rank:windows[i].length?windows[i][field==='deadline'?windows[i].length-1:0][field==='deadline'?1:0]:Infinity})).sort((a,b)=>Number(!!b.s.arrived)-Number(!!a.s.arrived)||a.rank-b.rank||a.i-b.i).map(x=>x.s)
  add(sorted('deadline'));add(sorted('open'))
  for(const b of beam){add(b.order.map(i=>stops[i]));if(result.length>=max)break}
  return result.slice(0,max)
}
