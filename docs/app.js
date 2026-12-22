import {addressFields,addressKeys,formatAddress} from './address.js'
import {effectiveMode} from './mode.js'
import {api,signedIn,clearSession,CameraChannel} from './backend.js'
const $=s=>document.querySelector(s)
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const clock=t=>new Date(t).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'})
const day=t=>new Date(t).toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'})
const duration=ms=>Math.floor(ms/3600000)+' h '+Math.floor(ms/60000%60)+' min'
const km=m=>(m/1000).toFixed(2).replace('.',',')+' km'
let state,local,tab='route',watch=null,stream,viewing=false,latest=0,toastTimer,modeChanging=false
let preferredMode=sessionStorage.getItem('transport-mode')
const device=sessionStorage.getItem('transport-device')||crypto.randomUUID()
sessionStorage.setItem('transport-device',device)
function notify(message){
  const el=$('dialog').open?$('#edit'):document.body
  el.append($('#toast'))
  $('#toast').hidden=false
  $('#toast').textContent=message
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>$('#toast').hidden=true,4000)
}
let calculating=false,lastCalc=0,syncing=false,mapsKey=null,configLoading=false
async function sync(){
  if(syncing)return
  if(!signedIn()){$('#login').hidden=false;return}
  syncing=true
  const n=++latest
  try{
    const next=await api('state')
    if(n!==latest)return
    if(state&&next.trip.id!==state.trip.id){stopMedia();$('dialog').close()}
    if(state&&!local&&next.trip.stops.some(s=>!state.trip.stops.some(old=>old.id===s.id)))notify('El local ha añadido una parada')
    state=next
    if(mapsKey)state.maps=mapsKey
    if(mapsKey===null&&!configLoading){
      configLoading=true
      api('config').then(c=>{mapsKey=c.maps||'';if(state&&mapsKey){state.maps=mapsKey;render()}}).catch(()=>{}).finally(()=>configLoading=false)
    }
    const mode=effectiveMode(state.role,preferredMode,matchMedia('(max-width: 700px)').matches)
    if(local!==undefined&&local!==(mode==='local')){stopMedia();tab='route'}
    local=mode==='local'
    $('#mode').hidden=state.role!=='team'
    $('#mode').value=mode
    $('#role').hidden=state.role==='team'
    $('#login').hidden=true
    $('main').hidden=$('#session').hidden=false
    $('#tabs').hidden=!local
    $('#role').textContent=local?'Local':'Conductor'
    render()
    if(next.routeDue&&!calculating&&Date.now()-lastCalc>8000){
      calculating=true;lastCalc=Date.now()
      api('calculate').catch(e=>notify(e.message)).finally(()=>calculating=false)
    }
  }catch(e){
    if(!signedIn()||[401,403].includes(e.status)){
      stopMedia();clearSession();state=null;$('main').hidden=$('#session').hidden=$('#tabs').hidden=true
      $('#login').hidden=false
    }else if(!state)$('#login').hidden=false
    else {$('#role').hidden=false;$('#role').textContent='Sin conexión'}
    if(e.message!=='Inicia sesión')notify(e.message)
  }finally{syncing=false}
}
$('#login').onsubmit=async e=>{
  e.preventDefault()
  try{await api('login',{email:$('#email').value,password:$('#password').value});$('#password').value='';await sync()}
  catch(e){notify(e.message)}
}
$('#logout').onclick=async()=>{
  const sharing=watch!==null
  stopMedia()
  if(sharing&&state?.trip?.start&&!state.trip.end)await action('pause',{device}).catch(()=>{})
  await api('logout',{}).catch(()=>{});location.reload()
}
$('#mode').onchange=async e=>{
  if(state?.role!=='team'||modeChanging)return
  const next=effectiveMode('team',e.target.value)
  if(local===(next==='local'))return
  modeChanging=true;$('#mode').disabled=true
  try{
    const sharing=watch!==null
    stopMedia()
    if(sharing&&state.trip.start&&!state.trip.end)await action('pause',{device}).catch(()=>{})
    preferredMode=next;sessionStorage.setItem('transport-mode',next)
    $('#mode').value=next
    local=next==='local';tab='route'
    if($('dialog').open)$('dialog').close()
    $('#tabs').hidden=!local;$('#role').hidden=true
    render()
  }finally{modeChanging=false;$('#mode').disabled=false}
}
const action=(action,data={})=>api('action',{trip:state.trip.id,...data,action})
const btn=(a,t,id='',cls='')=>'<button class="'+cls+'" data-act="'+a+'" data-id="'+id+'">'+t+'</button>'
function details(s){
  return '<h3>'+esc(s.name)+'</h3><p>'+esc(s.address)+'</p><p>'+esc(s.contact)+' · <a class="phone" href="tel:'+s.phone.replace(/[^+0-9]/g,'')+'">'+esc(s.phone)+'</a></p>'+(s.notes?'<div class="note">'+esc(s.notes)+'</div>':'')
}
function stopRow(s,i,old=false){
  const t=state.trip
  const addr=encodeURIComponent(s.address)
  const leg=!old&&state.route?.legs.find(l=>l.id===s.id)
  const timing=s.done?'✓ '+clock(s.arrived)+' – '+clock(s.done)+' · '+km(s.meters)+' acumulados':s.arrived?'Llegada · '+clock(s.arrived):leg?'Prevista · '+clock(leg.eta):'Pendiente'
  let buttons=''
  if(!s.done){
    if(t.start)buttons+=s.arrived?btn('done','✓ Completar',s.id,'primary'):btn('arrive','He llegado',s.id,'primary')
    buttons+='<a rel="noreferrer" target="_blank" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&destination='+addr+'">Google Maps ↗</a><a rel="noreferrer" target="_blank" href="https://www.waze.com/ul?'+(leg?'ll='+leg.lat+','+leg.lng:'q='+addr)+'&navigate=yes&utm_source=transport">Waze ↗</a>'
    if(local)buttons+=btn('edit','Editar',s.id)+(!s.arrived?btn('remove','Quitar',s.id):'')
  }else if(local&&!old&&!t.end)buttons=btn('undo','Reabrir',s.id)
  return '<div class="row '+(!s.done&&!i?'next':'')+'"><span class="num">'+(s.done?'✓':i+1)+'</span><div class="content"><small>'+timing+'</small>'+details(s)+'<div class="buttons">'+buttons+'</div></div></div>'
}
function html(sel,value){
  const el=$(sel)
  if(el.dataset.render!==value){el.innerHTML=value;el.dataset.render=value}
}
function render(){
  const {trip:t,route:r,places}=state
  if(t.end)stopMedia()
  for(const name of ['route','history','places'])$('#'+name).hidden=name!==tab
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab))
  $('#date').textContent=day(t.created)
  $('#title').textContent=tab==='places'?'Frecuentados':tab==='history'?'Historial':t.end?'Ruta cerrada':t.start?'Ruta en curso':'Preparar ruta'
  if(tab==='history'){html('#actions','');return}
  if(tab==='places'){
    html('#actions',btn('place','＋ Nuevo lugar','','primary'))
    const q=$('#search').value.toLowerCase()
    html('#cards',places.filter(s=>Object.values(s).join(' ').toLowerCase().includes(q)).map(s=>'<article class="content">'+details(s)+'<div class="buttons">'+(!t.end?btn('use','＋ Añadir a ruta',s.id,'primary'):'')+btn('place','Editar',s.id)+btn('removePlace','Eliminar',s.id)+'</div></article>').join('')||'<p>Sin lugares que mostrar.</p>')
    return
  }
  const done=t.stops.filter(s=>s.done).sort((a,b)=>a.done-b.done)
  const todo=t.stops.filter(s=>!s.done)
  if(r)todo.sort((a,b)=>r.legs.findIndex(l=>l.id===a.id)-r.legs.findIndex(l=>l.id===b.id))
  let controls=''
  if(!t.end){
    if(local)controls+=btn('add','＋ Añadir parada','','primary')
    if(!t.start)controls+=btn('start','Iniciar ruta','','primary')
    else{
      if(!local)controls+=btn('gps',watch===null?'Compartir GPS':'Detener GPS','',watch===null?'primary':'danger')
      if(!todo.length)controls+=btn('finish','Cerrar ruta')
    }
  }else if(local)controls=btn('new','＋ Nueva ruta','','primary')
  html('#actions',controls)
  const pos=t.position,age=pos?Math.floor((Date.now()-pos.at)/1000):0
  $('#gps').textContent=pos?(age<30?'GPS · hace '+age+' s':'Última señal · '+clock(pos.at)):'GPS inactivo'
  $('#gps').classList.toggle('live',!!pos&&age<30)
  const metrics=[['Recorridos · GPS',km(t.meters)],['Tiempo de ruta',t.start?duration((t.end||Date.now())-t.start):'—'],['Por recorrer',r?km(r.meters):'—'],['Última llegada',r?clock(r.legs.at(-1).eta):t.end?clock(t.end):'—']]
  html('#metrics',metrics.map(([k,v])=>'<div>'+k+'<strong>'+v+'</strong></div>').join(''))
  $('#count').textContent=done.length+' de '+t.stops.length+' completadas'
  html('#list',[...todo,...done].map((s,i)=>stopRow(s,i)).join('')||'<div class="empty">'+(local?'Añade la primera parada o elige un lugar de Frecuentados.':'Esperando paradas del local.')+'</div>')
  $('#info').textContent=[state.notice,r?'Google · '+duration(r.seconds*1000)+' de conducción con tráfico, sin contar las entregas. '+(todo.length>6?'Última parada fija.':''):'',!local?'Mantén esta pantalla abierta para compartir el GPS y la cámara. Usa los controles solo en parado.':''].filter(Boolean).join(' ')
  $('#camera').hidden=!t.start||!!t.end
  $('#toggle').textContent=local?(viewing?'Cerrar vídeo':'Ver en directo'):(stream?'Detener emisión':'Compartir cámara')
  $('#toggle').disabled=false
  $('#toggle').classList.toggle('danger',!!stream)
  $('#camnote').textContent=stream?(Date.now()-requestedAt<16000?'Emitiendo al local · sin audio':'Cámara preparada · esperando al local'):local?(viewing?'Vista en directo · '+(Date.now()-frameAt<5000?'recibiendo imágenes':'esperando emisión'):'El conductor debe activar la cámara desde su móvil.'):''
  if(state.maps)draw()
}
$('#search').oninput=render
const form=$('#edit')
function previewAddress(){
  const address=formatAddress(Object.fromEntries(new FormData(form)))
  $('#address-preview').hidden=!address
  $('#address-preview').textContent=address
}
const fill=s=>{
  const {fields,legacy}=addressFields(s)
  for(const k of ['name','phone','contact','notes'])form.elements[k].value=s?.[k]||''
  for(const k of addressKeys)form.elements[k].value=fields[k]
  $('#legacy-address').hidden=!legacy
  $('#legacy-address').textContent=legacy?'Dirección anterior: '+legacy+'. Revisa los campos antes de guardar.':''
  previewAddress()
}
form.addEventListener('input',previewAddress)
$('#pick').onchange=e=>fill(state.places.find(p=>p.id===e.target.value))
$('#close').onclick=()=>$('dialog').close()
function editor(a,id){
  form.reset()
  const place=a==='place',add=a==='add'||a==='use'
  $('#heading').textContent=place?(id?'Editar lugar':'Nuevo lugar'):add?'Añadir parada':'Editar parada'
  $('#chooser').hidden=!add||!state.places.length
  $('#pick').innerHTML='<option value="">Lugar nuevo</option>'+state.places.map(p=>'<option value="'+p.id+'">'+esc(p.name)+'</option>').join('')
  $('#remember').hidden=place
  if(a==='use')$('#pick').value=id
  fill(id?(a==='edit'?state.trip.stops:state.places).find(p=>p.id===id):null)
  $('dialog').showModal()
  form.onsubmit=async e=>{
    e.preventDefault()
    const data=Object.fromEntries(new FormData(form))
    data.address=formatAddress(data)
    if(!data.address){notify('Revisa la dirección y el código postal de 5 dígitos');return}
    $('#submit').disabled=true
    try{
      if(!place&&$('#star').checked){await action('place',data);$('#star').checked=false}
      await action(add?'add':a,{...data,id:add?'':id})
      $('dialog').close()
      if(add)tab='route'
      await sync()
    }catch(error){notify(error.message)}
    finally{$('#submit').disabled=false}
  }
}
document.onclick=async e=>{
  const b=e.target.closest('button')
  if(!b)return
  const {act:a,id,tab:name}=b.dataset
  try{
    if(name){
      tab=name;render()
      if(tab==='history'){
        const trips=await api('history')
        html('#history',trips.map(t=>'<article><details><summary class="bar">'+day(t.created)+' · '+clock(t.start)+' – '+clock(t.end)+' · '+km(t.meters)+' ▾</summary>'+t.stops.map((s,i)=>stopRow(s,i,true)).join('')+'</details></article>').join('')||'<p>Aún no hay rutas cerradas.</p>')
      }
    }
    if(!a)return
    if(['add','use','place','edit'].includes(a))return editor(a,id)
    if(['remove','removePlace','finish'].includes(a)&&!confirm(b.textContent+' · ¿Confirmar?'))return
    b.disabled=true
    if(a==='gps'){
      if(watch===null)startGPS()
      else{stopGPS();await action('pause',{device})}
    }else await action(a,{id})
    await sync()
  }catch(error){notify(error.message)}
  finally{b.disabled=false}
}
let last=0
function startGPS(){
  if(!navigator.geolocation)throw Error('GPS no disponible. Usa HTTPS.')
  watch=navigator.geolocation.watchPosition(({coords})=>{
    if(local||watch===null||Date.now()-last<5000)return
    last=Date.now()
    const {latitude:lat,longitude:lng,accuracy}=coords
    action('gps',{lat,lng,accuracy,device}).catch(e=>{if(e.message.includes('Otro dispositivo')){stopGPS();render()}notify(e.message)})
  },e=>{notify(e.message);if(e.code===1){stopGPS();render()}},{enableHighAccuracy:true,maximumAge:2000,timeout:20000})
}
function stopGPS(){if(watch!==null)navigator.geolocation.clearWatch(watch);watch=null;last=0}

let map,van,line,pins=[],loading=false,signature
function draw(){
  if(!map){
    if(loading)return
    loading=true
    const script=document.createElement('script')
    window.initMap=()=>{
      $('#map').className='loaded'
      map=new google.maps.Map($('#map'),{center:{lat:41.38,lng:2.16},zoom:12,streetViewControl:false,mapTypeControl:false})
      new google.maps.TrafficLayer().setMap(map)
      van=new google.maps.Marker({map,title:'Furgoneta',icon:{path:google.maps.SymbolPath.CIRCLE,scale:10,fillColor:'#00694f',fillOpacity:1,strokeColor:'#fff',strokeWeight:3}})
      draw()
    }
    script.src='https://maps.googleapis.com/maps/api/js?loading=async&libraries=geometry&callback=initMap&key='+encodeURIComponent(state.maps)
    script.onerror=()=>{loading=false;notify('No se pudo cargar Google Maps')}
    document.head.append(script)
    return
  }
  const p=state.trip.position,r=state.route
  van.setVisible(!!p)
  if(p)van.setPosition(p)
  const key=JSON.stringify([r?.line,r?.legs.map(l=>l.id),!!p])
  if(key===signature)return
  signature=key
  pins.forEach(m=>m.setMap(null));line?.setMap(null)
  const bounds=new google.maps.LatLngBounds()
  if(p)bounds.extend(p)
  if(r){
    const path=google.maps.geometry.encoding.decodePath(r.line)
    line=new google.maps.Polyline({map,path,strokeColor:'#3156de',strokeWeight:5})
    path.forEach(x=>bounds.extend(x))
    pins=r.legs.map((l,i)=>new google.maps.Marker({map,position:l,label:String(i+1),title:state.trip.stops.find(s=>s.id===l.id)?.name}))
    map.fitBounds(bounds,46)
  }else if(p){map.setCenter(p);map.setZoom(15)}
}

const video=$('video'),canvas=document.createElement('canvas'),feed=$('#feed')
let channel,requestedAt=0,frameAt=0,startedView=0,lastRequest=0,cameraGeneration=0
function stopCamera(){
  cameraGeneration++
  if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true}
  channel?.stop();channel=null;viewing=false;requestedAt=frameAt=0
  feed.hidden=true;feed.removeAttribute('src')
}
function stopMedia(){stopGPS();stopCamera()}
function joinCamera(){
  channel?.stop()
  channel=new CameraChannel(state.trip.id,local?'local':'driver',(event,payload)=>{
    if(!local&&stream&&event==='view')requestedAt=Date.now()
    if(local&&viewing&&event==='frame'&&typeof payload?.jpg==='string'&&payload.jpg.startsWith('data:image/jpeg;base64,')&&payload.jpg.length<45000){
      feed.src=payload.jpg;feed.hidden=false;frameAt=Date.now()
    }
  },ready=>{
    if(ready&&viewing){channel.send('view',{});lastRequest=Date.now()}
    if(!ready){requestedAt=0;feed.hidden=true;frameAt=0}
  })
}
$('#toggle').onclick=async()=>{
  try{
    if(viewing||stream){stopCamera();render();return}
    if(local){viewing=true;startedView=Date.now()}
    else{
      if(!navigator.mediaDevices)throw Error('Cámara no disponible. Usa HTTPS.')
      const generation=++cameraGeneration
      const media=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:480}},audio:false})
      if(generation!==cameraGeneration||local||!state||state.trip.end){media.getTracks().forEach(t=>t.stop());return}
      stream=media
      video.srcObject=stream;video.hidden=false
      stream.getVideoTracks()[0].onended=()=>{stopCamera();render()}
      await video.play()
    }
    joinCamera();render()
  }catch(e){stopCamera();notify(e.message)}
}
setInterval(()=>{
  if(!state)return
  if(viewing){
    if(Date.now()-startedView>=5*60000){stopCamera();render();notify('Vista en directo cerrada tras 5 minutos para ahorrar datos');return}
    if(Date.now()-lastRequest>=8000){channel?.send('view',{});lastRequest=Date.now()}
    if(Date.now()-frameAt>5000){feed.hidden=true;feed.removeAttribute('src')}
  }
  if(stream&&video.videoWidth&&Date.now()-requestedAt<16000){
    // One small JPEG per second, only while the local is actively viewing.
    canvas.width=Math.min(360,video.videoWidth)
    canvas.height=Math.round(canvas.width*video.videoHeight/video.videoWidth)
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height)
    let jpg=canvas.toDataURL('image/jpeg',.45)
    if(jpg.length>24000)jpg=canvas.toDataURL('image/jpeg',.26)
    if(jpg.length<=32000)channel?.send('frame',{jpg})
  }
},1000)
window.addEventListener('pagehide',stopMedia)
await sync()
setInterval(()=>{if(signedIn())sync()},3000)
