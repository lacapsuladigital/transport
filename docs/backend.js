import {SUPABASE_URL as URL,SUPABASE_KEY as KEY, MAPS_KEY} from './config.js'
const STORAGE='transport-session:'+URL
let session
try{session=JSON.parse(sessionStorage.getItem(STORAGE)||'null')}catch{}
let refreshing
const store=s=>{
  session=s?{...s,expires_at:s.expires_at||Math.floor(Date.now()/1000)+(s.expires_in||3600)}:null
  session?sessionStorage.setItem(STORAGE,JSON.stringify(session)):sessionStorage.removeItem(STORAGE)
}
export const signedIn=()=>!!session
export const clearSession=()=>store(null)
async function request(path,data,token){
  if(!URL||!KEY)throw Error('Configura Supabase a docs/config.js')
  const res=await fetch(URL+path,{
    method:'POST',headers:{apikey:KEY,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:JSON.stringify(data),signal:AbortSignal.timeout(path.includes("/functions/v1/transport-route")&&data?.action==="calculate"?42000:18000)
  })
  let result
  try{result=await res.json()}catch{result={}}
  if(!res.ok)throw Object.assign(Error(result.msg||result.message||result.error_description||result.error||'Error de connexió'),{status:res.status})
  return result
}
export async function token(){
  if(!session)throw Error('Inicia sessió')
  if((session.expires_at||0)*1000>Date.now()+60000)return session.access_token
  if(!refreshing)refreshing=request('/auth/v1/token?grant_type=refresh_token',{refresh_token:session.refresh_token}).then(s=>{
    store(s);return s.access_token
  }).catch(e=>{if([400,401,403].includes(e.status))store(null);throw e}).finally(()=>refreshing=null)
  return refreshing
}
export async function api(url,data={}){
  if(url==='login'){
    store(await request('/auth/v1/token?grant_type=password',{email:data.email.trim(),password:data.password}))
    return
  }
  if(url==='logout'){
    try{await request('/auth/v1/logout?scope=local',{},await token())}finally{store(null)}
    return
  }
  const access=await token()
  const names={state:'transport_state',history:'transport_history',statistics:'transport_stats_page',action:'transport_action'}
  if(url==='calculate'||url==='config')return request('/functions/v1/transport-route',{action:url},access)
  const result=await request('/rest/v1/rpc/'+names[url],url==='action'?{v:data}:url==='statistics'?data:{},access)
  return url==='state'?{...result,maps:MAPS_KEY}:result
}

// Supabase Realtime protocol v1. Two private topics separate frame and viewer permissions.
// No external SDK, CDN, media relay or peer-to-peer STUN/TURN service is required.
export class CameraChannel {
  constructor(trip,role,onEvent,onStatus){
    this.role=role;this.onEvent=onEvent;this.onStatus=onStatus
    this.receive='realtime:transport-camera:'+trip+':'+(role==='local'?'frames':'requests')
    this.sendTopic='realtime:transport-camera:'+trip+':'+(role==='local'?'requests':'frames')
    this.ref=0;this.closed=false;this.ready=new Set();this.connect()
  }
  next(){return String(++this.ref)}
  push(topic,event,payload,ref=this.next()){
    if(this.ws?.readyState!==WebSocket.OPEN)return false
    this.ws.send(JSON.stringify({topic,event,payload,ref,join_ref:this.joins?.get(topic)||null}))
    return true
  }
  async connect(){
    try{
      const access=await token()
      if(this.closed)return
      this.joins=new Map();this.ready.clear()
      this.ws=new WebSocket(URL.replace(/^https:/,'wss:')+'/realtime/v1/websocket?apikey='+encodeURIComponent(KEY)+'&vsn=1.0.0')
      this.ws.onopen=()=>{
        for(const topic of [this.receive,this.sendTopic]){
          const ref=this.next();this.joins.set(topic,ref)
          this.push(topic,'phx_join',{config:{broadcast:{self:false,ack:false},presence:{enabled:false},private:true,postgres_changes:[]},access_token:access},ref)
        }
        let last=access
        clearInterval(this.heartbeat)
        this.heartbeat=setInterval(async()=>{
          this.push('phoenix','heartbeat',{})
          try{const t=await token();if(t!==last){last=t;for(const topic of this.joins.keys())this.push(topic,'access_token',{access_token:t})}}
          catch{this.stop()}
        },20000)
      }
      this.ws.onmessage=e=>{
        let m;try{m=JSON.parse(e.data)}catch{return}
        if(m.event==='phx_reply'&&m.ref===this.joins.get(m.topic)){
          if(m.payload.status==='ok'){this.ready.add(m.topic);if(this.ready.size===2)this.onStatus(true)}
          else{this.onStatus(false);this.ws.close()}
        }else if(m.event==='broadcast'&&m.topic===this.receive&&this.ready.has(this.receive)){
          this.onEvent(m.payload.event,m.payload.payload)
        }else if(['phx_error','phx_close'].includes(m.event)){this.ws.close()}
      }
      this.ws.onclose=()=>{
        clearInterval(this.heartbeat);this.ready.clear();this.onStatus(false)
        if(!this.closed)this.retry=setTimeout(()=>this.connect(),5000)
      }
    }catch{if(!this.closed)this.retry=setTimeout(()=>this.connect(),5000)}
  }
  send(event,payload){
    if(!this.ready.has(this.sendTopic)||this.ws?.bufferedAmount>50000)return false
    return this.push(this.sendTopic,'broadcast',{type:'broadcast',event,payload})
  }
  stop(){
    this.closed=true;clearTimeout(this.retry);clearInterval(this.heartbeat);this.ready.clear()
    if(this.ws){this.ws.onclose=null;this.ws.close()}
  }
}
