const $=s=>document.querySelector(s)
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const clock=t=>new Date(t).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'})
const day=t=>new Date(t).toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'})
const duration=ms=>Math.floor(ms/3600000)+' h '+Math.floor(ms/60000%60)+' min'
const km=m=>(m/1000).toFixed(2).replace('.',',')+' km'
let state,local,tab='route',watch=null,stream,viewing=false,latest=0,toastTimer
function notify(message){
  const el=$('dialog').open?$('#edit'):document.body
  el.append($('#toast'))
  $('#toast').hidden=false
  $('#toast').textContent=message
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>$('#toast').hidden=true,4000)
}
async function api(url,data){
  const res=await fetch('/'+url,data===undefined?{}:{method:'POST',headers:{'X-Transport':'1'},body:JSON.stringify(data)})
  const result=await res.json()
  if(res.status===401&&state){stopMedia();location.reload()}
  if(!res.ok)throw Error(result.error)
  return result
}
async function sync(){
  const n=++latest
  try{
    const next=await api('state')
    if(n!==latest)return
    if(state&&next.trip.id!==state.trip.id){stopMedia();$('dialog').close()}
    if(state&&!local&&next.trip.stops.some(s=>!state.trip.stops.some(old=>old.id===s.id)))notify('El local ha añadido una parada')
    state=next
    local=state.role==='local'
    $('#login').hidden=true
    $('main').hidden=$('#session').hidden=false
    $('#tabs').hidden=!local
    $('#role').textContent=local?'Local':'Conductor'
    render()
  }catch(e){
    if(!state)$('#login').hidden=false
    else $('#role').textContent='Sin conexión'
    if(e.message!=='Inicia sesión')notify(e.message)
  }
}
$('#login').onsubmit=async e=>{
  e.preventDefault()
  try{await api('login',{password:$('#password').value});$('#password').value='';await sync()}
  catch(e){notify(e.message)}
}
$('#logout').onclick=async()=>{stopMedia();await api('logout',{});location.reload()}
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
  const {trip:t,route:r,places,live}=state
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
  $('#toggle').textContent=local?(viewing?'Cerrar vídeo':live?'Ver en directo':'Sin emisión'):(stream?'Detener emisión':'Compartir cámara')
  $('#toggle').disabled=local&&!live&&!viewing
  $('#toggle').classList.toggle('danger',!!stream)
  $('#camnote').textContent=stream?'Emitiendo al local · sin audio':local&&!live?'El conductor puede activar la cámara desde su móvil.':''
  if(!live&&local)hideFeed()
  if(state.maps)draw()
}
$('#search').oninput=render
const form=$('#edit')
const fill=s=>['name','address','phone','contact','notes'].forEach(k=>form.elements[k].value=s?.[k]||'')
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
  if(id)fill((a==='edit'?state.trip.stops:state.places).find(p=>p.id===id))
  $('dialog').showModal()
  form.onsubmit=async e=>{
    e.preventDefault()
    const data=Object.fromEntries(new FormData(form))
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
      else{stopGPS();await action('pause')}
    }else await action(a,{id})
    await sync()
  }catch(error){notify(error.message)}
  finally{b.disabled=false}
}
let last=0
function startGPS(){
  if(!navigator.geolocation)throw Error('GPS no disponible. Usa HTTPS.')
  watch=navigator.geolocation.watchPosition(({coords})=>{
    if(Date.now()-last<3000)return
    last=Date.now()
    const {latitude:lat,longitude:lng,accuracy}=coords
    action('gps',{lat,lng,accuracy}).catch(e=>notify(e.message))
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
    script.onerror=()=>notify('No se pudo cargar Google Maps')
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
let sending=false,receiving=false
const upload=blob=>fetch('/camera',{method:'POST',headers:{'X-Transport':'1','X-Trip':state.trip.id},body:blob,signal:AbortSignal.timeout(5000)})
function hideFeed(){
  viewing=false;feed.hidden=true
  URL.revokeObjectURL(feed.src);feed.removeAttribute('src')
}
function stopCamera(){
  if(stream){
    stream.getTracks().forEach(t=>t.stop());stream=null
    video.srcObject=null;video.hidden=true
    upload(new Blob()).catch(()=>{})
  }
  hideFeed()
}
function stopMedia(){stopGPS();stopCamera()}
$('#toggle').onclick=async()=>{
  try{
    if(local)viewing=!viewing
    if(local&&!viewing||stream)stopCamera()
    else if(!local){
      if(!navigator.mediaDevices)throw Error('Cámara no disponible. Usa HTTPS.')
      stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:640}},audio:false})
      video.srcObject=stream;video.hidden=false
      stream.getVideoTracks()[0].onended=()=>{stopCamera();render()}
      await video.play()
    }
    render()
  }catch(e){stopCamera();notify(e.message)}
}
setInterval(async()=>{
  if(stream&&video.videoWidth&&!sending){
    sending=true
    try{
      canvas.width=Math.min(640,video.videoWidth)
      canvas.height=Math.round(canvas.width*video.videoHeight/video.videoWidth)
      canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height)
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.58))
      if(stream&&!(await upload(blob)).ok)throw Error()
    }catch{stopCamera();notify('Emisión interrumpida');render()}
    finally{sending=false}
  }
  if(viewing&&!receiving){
    receiving=true
    try{
      const res=await fetch('/camera',{signal:AbortSignal.timeout(4000)})
      if(res.status!==200)throw Error()
      const blob=await res.blob()
      if(viewing){URL.revokeObjectURL(feed.src);feed.src=URL.createObjectURL(blob);feed.hidden=false}
    }catch{hideFeed()}
    finally{receiving=false}
  }
},250)
window.addEventListener('pagehide',stopMedia)
await sync()
setInterval(()=>{if(state)sync()},2000)
