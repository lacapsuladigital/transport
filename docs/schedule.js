const minute=t=>t==='24:00'?1440:/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t||'')?+t.slice(0,2)*60 + +t.slice(3):null
const hhmm=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')
export const taskNames={delivery:'Lliurament',pickup:'Recollida',other:'Compra / gestió'}
export function todayMadrid(ms=Date.now()){
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Madrid',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(ms)
  const part=k=>p.find(x=>x.type===k).value
  return part('year')+'-'+part('month')+'-'+part('day')
}
export function appointmentEnd(start){
  const n=minute(start)
  return n!==null&&n+30<=1440?hhmm(n+30):''
}
export function scheduleFields(record,isPlace=false,copy=false){
  const kind=record?.scheduleKind||'flexible'
  return {
    task:record?.task||'delivery',scheduleKind:kind,
    appointmentStart:kind==='appointment'?record.timeFrom||'09:00':'09:00',
    scheduleDate:isPlace?'':!copy&&kind==='appointment'&&record.scheduleDate?record.scheduleDate:todayMadrid(),
    openingFrom:kind==='opening'?record.timeFrom||'09:00':'09:00',openingTo:kind==='opening'?record.timeTo||'18:00':'18:00',
    openingFrom2:kind==='opening'?record.timeFrom2||'':'',openingTo2:kind==='opening'?record.timeTo2||'':'',
    serviceMinutes:record?.serviceMinutes??5
  }
}
export function validateSchedule(data,isPlace=false){
  const {task,scheduleKind:kind}=data
  if(!Object.hasOwn(taskNames,task)||!['flexible','appointment','opening'].includes(kind))throw Error('Selecciona el tipus de parada i l’horari')
  const s=Number(data.serviceMinutes)
  if(data.serviceMinutes===''||!Number.isInteger(s)||s<0||s>180)throw Error('Indica una durada de parada entre 0 i 180 minuts')
  const result={task,scheduleKind:kind,serviceMinutes:s,timeFrom:'',timeTo:'',timeFrom2:'',timeTo2:'',scheduleDate:''}
  if(kind==='appointment'){
    const end=appointmentEnd(data.appointmentStart)
    if(!end)throw Error('Indica una franja concertada vàlida de 30 minuts')
    if(s>30)throw Error('La durada no pot superar la franja de 30 minuts')
    const date=data.scheduleDate||''
    if(!isPlace&&!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('Indica el dia del lliurament o la recollida')
    Object.assign(result,{timeFrom:data.appointmentStart,timeTo:end,scheduleDate:isPlace?'':date})
  }
  if(kind==='opening'){
    const a=minute(data.openingFrom),b=minute(data.openingTo)
    if(a===null||b===null||a>=b)throw Error('L’hora de tancament ha de ser posterior a l’obertura')
    const second=!!(data.openingFrom2||data.openingTo2)
    const c=minute(data.openingFrom2),d=minute(data.openingTo2)
    if(second&&(c===null||d===null||c<b||d<=c))throw Error('Revisa la segona franja: no pot solapar-se amb la primera')
    if(Math.max(b-a,second?d-c:0)<s)throw Error('La durada de la parada no cap dins de l’horari d’obertura')
    Object.assign(result,{timeFrom:data.openingFrom,timeTo:data.openingTo,timeFrom2:second?data.openingFrom2:'',timeTo2:second?data.openingTo2:''})
  }
  return result
}
export function scheduleLabel(s){
  if(!s?.scheduleKind)return ''
  const kind=s.scheduleKind,task=taskNames[s.task]||'Parada'
  if(kind==='appointment'){
    const date=s.scheduleDate&&s.scheduleDate!==todayMadrid()?s.scheduleDate.split('-').reverse().join('/')+' · ':''
    return task+' · '+date+s.timeFrom+'–'+s.timeTo
  }
  if(kind==='opening')return task+' · Obert '+s.timeFrom+'–'+s.timeTo+(s.timeFrom2?' / '+s.timeFrom2+'–'+s.timeTo2:'')
  return task+' · Sense hora fixada'
}
