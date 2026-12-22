// All statistics use closed trips and actual recorded GPS distance / elapsed time.
const dateFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Madrid',year:'numeric',month:'2-digit',day:'2-digit'})
const timeFormat=new Intl.DateTimeFormat('ca-ES',{timeZone:'Europe/Madrid',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
export const localDay=t=>Number.isFinite(t)&&t>0?dateFormat.format(new Date(t)):''
const dateTime=t=>localDay(t)?localDay(t)+' '+timeFormat.format(new Date(t)):''
const positive=n=>Number.isFinite(Number(n))?Math.max(0,Number(n)):0
const normalize=s=>String(s||'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ')
const rounded=(n,d=2)=>Number(n.toFixed(d))
export const taskName=t=>({delivery:'Lliurament',pickup:'Recollida',other:'Compra / gestió'})[t]||'Sense tipus'
export async function fetchStatistics(fetchPage){
  const all=[],seen=new Set();let cursor={}
  while(true){
    const page=await fetchPage(cursor)
    if(!Array.isArray(page)||page.length>100)throw Error('Resposta d’estadístiques no vàlida')
    for(const t of page){
      if(!t?.id||!Number.isFinite(t.closedAt)||seen.has(t.id))throw Error('Paginació d’estadístiques no vàlida')
      seen.add(t.id);all.push(t)
    }
    if(page.length<100)return all
    const last=page.at(-1);cursor={p_before_closed:last.closedAt,p_before_id:last.id}
  }
}
export function summarizeStatistics(raw,from='',to=''){
  const trips=raw.filter(t=>{
    const d=localDay(t.start||t.created||t.closedAt)
    return (!!t.end||!!t.closedAt)&&(!from||d>=from)&&(!to||d<=to)
  }).sort((a,b)=>(b.start||b.created||b.closedAt)-(a.start||a.created||a.closedAt))
  let meters=0,elapsed=0,visits=0,returns=0,durationCount=0
  const customers=new Map(),monthly=new Map(),tasks={delivery:0,pickup:0,other:0,unknown:0},rows=[]
  for(const t of trips){
    const start=t.start||t.created||t.closedAt,end=t.end||t.closedAt
    const validTime=Number.isFinite(t.start)&&Number.isFinite(end)&&end>=t.start
    const ms=validTime?end-t.start:0
    const m=positive(t.meters),done=(t.stops||[]).filter(s=>s.done)
    meters+=m;elapsed+=ms;visits+=done.length;if(validTime)durationCount++
    if(t.returnedAt)returns++
    const month=localDay(start).slice(0,7)||'Sense data'
    const mon=monthly.get(month)||{month,trips:0,meters:0,elapsed:0,visits:0};mon.trips++;mon.meters+=m;mon.elapsed+=ms;mon.visits+=done.length;monthly.set(month,mon)
    for(const stop of done){
      const name=String(stop.name||'Sense nom').trim(),address=String(stop.address||'').trim()
      const key=normalize(name)+'|'+normalize(address),kind=Object.hasOwn(tasks,stop.task)?stop.task:'unknown'
      tasks[kind]++
      const row=customers.get(key)||{name,address,visits:0,delivery:0,pickup:0,other:0,unknown:0,lastVisit:0,serviceMs:0,serviceCount:0}
      row.visits++;row[kind]++
      row.lastVisit=Math.max(row.lastVisit,positive(stop.done))
      if(Number.isFinite(stop.arrived)&&Number.isFinite(stop.done)&&stop.done>=stop.arrived){row.serviceCount++;row.serviceMs+=stop.done-stop.arrived}
      customers.set(key,row)
      rows.push({trip:t.id,name,address,task:stop.task,arrived:stop.arrived,done:stop.done})
    }
  }
  return {trips,meters,elapsed,visits,returns,durationCount,meanMeters:trips.length?meters/trips.length:0,meanElapsed:durationCount?elapsed/durationCount:0,customers:[...customers.values()].sort((a,b)=>b.visits-a.visits||b.lastVisit-a.lastVisit||a.name.localeCompare(b.name,'ca')),monthly:[...monthly.values()].sort((a,b)=>b.month.localeCompare(a.month)),tasks,rows,from,to}
}
export function statisticsSheets(s){
  const range=(s.from||'Sense límit')+' — '+(s.to||'Sense límit')
  return [
    {name:'Resum',rows:[['Indicador','Valor'],['Període',range],['Trajectes tancats',s.trips.length],['Quilòmetres GPS',rounded(s.meters/1000)],['Hores totals de ruta',rounded(s.elapsed/3600000)],['Mitjana km per trajecte',rounded(s.meanMeters/1000)],['Mitjana minuts per trajecte',rounded(s.meanElapsed/60000)],['Parades completades',s.visits],['Clients / adreces diferents',s.customers.length],['Tornades confirmades',s.returns],['Lliuraments',s.tasks.delivery],['Recollides',s.tasks.pickup],['Compres / gestions',s.tasks.other],['Sense tipus',s.tasks.unknown],['Criteri','Rutes tancades; temps entre inici i tancament, incloses esperes. Distància GPS registrada.']]},
    {name:'Trajectes',rows:[['ID','Inici (Madrid)','Fi (Madrid)','Km GPS','Durada (min)','Parades','Tornada confirmada'],...s.trips.map(t=>[t.id,dateTime(t.start),dateTime(t.end||t.closedAt),rounded(positive(t.meters)/1000),Number.isFinite(t.start)&&Number.isFinite(t.end||t.closedAt)?rounded(Math.max(0,(t.end||t.closedAt)-t.start)/60000):null,(t.stops||[]).filter(x=>x.done).length,t.returnedAt?'Sí':'—'])]},
    {name:'Clients',rows:[['Nom','Adreça','Visites','Lliuraments','Recollides','Compres / gestions','Sense tipus','Última visita','Mitjana servei (min)'],...s.customers.map(c=>[c.name,c.address,c.visits,c.delivery,c.pickup,c.other,c.unknown,dateTime(c.lastVisit),c.serviceCount?rounded(c.serviceMs/c.serviceCount/60000):null])]},
    {name:'Parades',rows:[['Trajecte ID','Nom','Adreça','Tipus','Arribada (Madrid)','Final (Madrid)'],...s.rows.map(r=>[r.trip,r.name,r.address,taskName(r.task),dateTime(r.arrived),dateTime(r.done)])]},
    {name:'Mesos',rows:[['Mes','Trajectes','Km GPS','Hores de ruta','Parades'],...s.monthly.map(m=>[m.month,m.trips,rounded(m.meters/1000),rounded(m.elapsed/3600000),m.visits])]}
  ]
}
