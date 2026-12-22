import http from 'node:http'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,readFileSync} from 'node:fs'
import {plan,distance} from './routes.js'

const {LOCAL_PASSWORD,DRIVER_PASSWORD,MAPS_KEY,ROUTES_KEY,BASE_ADDRESS,DATA_DIR='data',PORT=3000}=process.env
if (![LOCAL_PASSWORD,DRIVER_PASSWORD].every(s=>s?.length>=12)||LOCAL_PASSWORD===DRIVER_PASSWORD)
  throw Error('Configura dos contraseñas distintas de al menos 12 caracteres en .env')
mkdirSync(DATA_DIR,{recursive:true})
const db=new DatabaseSync(DATA_DIR+'/transport.sqlite')
db.exec('CREATE TABLE IF NOT EXISTS trips(id TEXT PRIMARY KEY, body TEXT); CREATE TABLE IF NOT EXISTS prefs(id INTEGER PRIMARY KEY, body TEXT)')
const fresh=()=>({id:randomUUID(),created:Date.now(),meters:0,stops:[]})
let trip=JSON.parse(db.prepare('SELECT body FROM trips ORDER BY rowid DESC LIMIT 1').get()?.body||'null')||fresh()
let places=JSON.parse(db.prepare('SELECT body FROM prefs WHERE id=1').get()?.body||'[]')
function save(){
  db.prepare('INSERT INTO trips VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(trip.id,JSON.stringify(trip))
}
save()
const sessions=new Map(), failures=new Map()
let route,notice='',revision=0,timer,frame,cameraTime=0,anchor
const pending=()=>trip.stops.filter(s=>!s.done)
function refresh(reset=true){
  if(reset){route=null;revision++;clearTimeout(timer)}
  if(trip.end||!pending().length){notice='';return}
  if(!ROUTES_KEY){notice='Falta configurar Routes API';return}
  const p=trip.position
  const origin=p&&Date.now()-p.at<90000?{location:{latLng:{latitude:p.lat,longitude:p.lng}}}:
    !trip.start&&BASE_ADDRESS?{address:BASE_ADDRESS}:null
  if(!origin){route=null;notice='Esperando ubicación de la furgoneta';return}
  const rev=++revision
  clearTimeout(timer)
  notice='Calculando con tráfico…'
  timer=setTimeout(async()=>{
    try{
      const result=await plan(origin,pending(),ROUTES_KEY)
      if(rev!==revision)return
      route=result
      notice=result.partial?'Comparación parcial de destinos':''
    }catch(error){
      if(rev===revision){route=null;notice='Sin ruta · revisa las direcciones y la clave de Routes';console.warn(error.message)}
    }
  },1200)
}
refresh()
setInterval(()=>{
  if(trip.start&&!trip.end)refresh(false)
  for(const [k,v] of sessions)if(v.until<Date.now())sessions.delete(k)
  failures.clear()
},120000)
setInterval(()=>{if(Date.now()-cameraTime>3500)frame=null},500)
function check(ok,message='Acción no disponible',status=409){
  if(!ok)throw Object.assign(Error(message),{status})
}
function text(value,required=false){
  check(typeof value==='string'&&value.length<=500&&(!required||value.trim()),'Revisa los campos obligatorios',400)
  return value.trim()
}
function record(v){
  return {name:text(v.name,true),address:text(v.address,true),contact:text(v.contact,true),phone:text(v.phone,true),notes:text(v.notes)}
}
function mutate(v,role){
  const {action,id}=v
  const now=Date.now()
  const local=role==='local'
  check(local||['start','arrive','done','gps','pause','finish'].includes(action),'Sin permiso',403)
  if(['place','removePlace'].includes(action)){
    const index=places.findIndex(x=>x.id===id)
    if(action==='removePlace'){check(index>=0);places.splice(index,1)}
    else if(id){check(index>=0);Object.assign(places[index],record(v))}
    else places.push({...record(v),id:randomUUID()})
    db.prepare('INSERT OR REPLACE INTO prefs VALUES(1,?)').run(JSON.stringify(places))
    return
  }
  check(v.trip===trip.id,'La ruta ha cambiado. Actualiza la página.')
  if(action==='new'){check(trip.end);trip=fresh();anchor=null;save();refresh();return}
  check(!trip.end,'Ruta cerrada')
  const s=trip.stops.find(s=>s.id===id)
  switch(action){
    case 'add':
      check(pending().length<26,'Máximo de 26 paradas pendientes')
      trip.stops.push({...record(v),id:randomUUID(),created:now})
      break
    case 'edit':check(s&&!s.done);Object.assign(s,record(v));break
    case 'remove':check(s&&!s.done&&!s.arrived);trip.stops.splice(trip.stops.indexOf(s),1);break
    case 'start':trip.start ||= now;break
    case 'arrive':check(trip.start&&s&&!s.done);s.arrived ||= now;break
    case 'done':check(trip.start&&s&&!s.done);s.arrived ||= now;s.done=now;s.meters=trip.meters;break
    case 'undo':check(s?.done);delete s.done;delete s.arrived;delete s.meters;break
    case 'finish':
      check(trip.start&&!pending().length,'Hay paradas pendientes')
      trip.end=now;delete trip.position;anchor=null;frame=null;break
    case 'pause':delete trip.position;anchor=null;break
    case 'gps':{
      const {lat,lng,accuracy}=v
      check(trip.start&&[lat,lng,accuracy].every(Number.isFinite)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&accuracy>=0&&accuracy<=60,'GPS impreciso',400)
      const point={lat,lng,accuracy,at:now}
      const first=!trip.position||now-trip.position.at>90000
      if(!anchor||now-anchor.at>90000)anchor=point
      const d=distance(anchor,point)
      if(d>=Math.max(10,accuracy,anchor.accuracy)&&d<55*(now-anchor.at)/1000+15){
        trip.meters+=d;anchor=point
      }
      trip.position=point
      save()
      if(first)refresh()
      return
    }
    default:check(false,'Acción desconocida',400)
  }
  save()
  refresh()
}
const files={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']}
http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('X-Frame-Options','DENY')
  res.setHeader('Permissions-Policy','camera=(self), geolocation=(self), microphone=()')
  function send(data,status=200,type='application/json'){
    res.writeHead(status,{'Content-Type':type})
    res.end(Buffer.isBuffer(data)?data:JSON.stringify(data))
  }
  try{
    const path=req.url.split('?')[0]
    if(Object.hasOwn(files,path)){
      const [file,type]=files[path]
      return send(readFileSync('public/'+file),200,type+'; charset=utf-8')
    }
    const post=req.method==='POST'
    check(post||req.method==='GET','Método incorrecto',405)
    let body
    if(post){
      check(req.headers['x-transport']==='1','Petición inválida',403)
      const chunks=[]
      let size=0
      for await(const part of req){size+=part.length;check(size<=300000,'Demasiado grande',413);chunks.push(part)}
      body=Buffer.concat(chunks)
      if(path!='/camera'){
        try{body=JSON.parse(body)}catch{check(false,'JSON inválido',400)}
        check(body&&typeof body==='object','Datos inválidos',400)
      }
    }
    const cookie=(id,age)=>res.setHeader('Set-Cookie','transport='+id+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+age+(process.env.NODE_ENV==='production'?'; Secure':''))
    if(post&&path==='/login'){
      const ip=req.socket.remoteAddress
      check((failures.get(ip)||0)<12,'Espera dos minutos',429)
      const role=body.password===LOCAL_PASSWORD?'local':body.password===DRIVER_PASSWORD?'driver':null
      if(!role){failures.set(ip,(failures.get(ip)||0)+1);check(false,'Contraseña incorrecta',401)}
      const token=randomUUID()
      sessions.set(token,{role,until:Date.now()+43200000})
      cookie(token,43200)
      return send({role})
    }
    const token=req.headers.cookie?.match(/(?:^|; *)transport=([^;]+)/)?.[1]
    const session=sessions.get(token)
    check(session?.until>Date.now(),'Inicia sesión',401)
    const {role}=session
    if(post&&path==='/logout'){sessions.delete(token);cookie('',0);return send({})}
    if(path==='/camera'){
      if(post){
        check(role==='driver'&&trip.start&&!trip.end&&req.headers['x-trip']===trip.id,'Cámara inactiva',403)
        check(!body.length||body.readUInt16BE(0)===0xffd8,'Formato incorrecto',400)
        frame=body.length?body:null;cameraTime=Date.now();return send({})
      }
      check(role==='local','Sin permiso',403)
      return frame?send(frame,200,'image/jpeg'):send({},204)
    }
    if(!post&&path==='/history'&&role==='local')
      return send(db.prepare('SELECT body FROM trips ORDER BY rowid DESC LIMIT 51').all().map(row=>JSON.parse(row.body)).filter(t=>t.end))
    if(post&&path==='/action'){mutate(body,role);return send({})}
    if(!post&&path==='/state')return send({role,trip,places:role==='local'?places:[],route,notice,live:!!frame,maps:MAPS_KEY||''})
    send({},404)
  }catch(e){if(!e.status)console.error(e.message);send({error:e.status?e.message:'Error del servidor'},e.status||500)}
}).listen(PORT,()=>console.log('Transport · puerto '+PORT))
