import {addressFields,addressKeys,formatAddress} from './address.js'
import {orderedStops,navigationStops,RETURN_ID,routeMatches,buildLeg,locate,formatDistance,maneuverIcon} from './navigation.js?v=retorn-4'
import {scheduleFields,validateSchedule,scheduleLabel,appointmentEnd,todayMadrid} from './schedule.js?v=horaris-3'
import {effectiveMode} from './mode.js'
import {api,signedIn,clearSession,CameraChannel} from './backend.js'
const $=s=>document.querySelector(s)
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const clock=t=>new Date(t).toLocaleTimeString('ca-ES',{timeZone:'Europe/Madrid',hour:'2-digit',minute:'2-digit'})
const day=t=>new Date(t).toLocaleDateString('ca-ES',{timeZone:'Europe/Madrid',weekday:'long',day:'numeric',month:'long'})
const etaClock=t=>todayMadrid(t)===todayMadrid()?clock(t):new Date(t).toLocaleDateString('ca-ES',{timeZone:'Europe/Madrid',day:'numeric',month:'short'})+' '+clock(t)
const mins=s=>Math.ceil(s/60)+' min'
const duration=ms=>Math.floor(ms/3600000)+' h '+Math.floor(ms/60000%60)+' min'
const km=m=>(m/1000).toFixed(2).replace('.',',')+' km'
let state,local,tab='route',watch=null,stream,viewing=false,latest=0,toastTimer,modeChanging=false
let preferredMode=sessionStorage.getItem('transport-mode')
const device=sessionStorage.getItem('transport-device')||crypto.randomUUID()
sessionStorage.setItem('transport-device',device)
function notify(message){
  message=translate(message)
  const el=$('dialog').open?$('#edit'):document.body
  el.append($('#toast'))
  $('#toast').hidden=false
  $('#toast').textContent=message
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>$('#toast').hidden=true,4000)
}
let departureValue=null
let calculating=false,lastCalc=0,syncing=false,mapsKey=null,baseAddress='',configLoading=false
async function sync(){
  if(syncing)return
  if(!signedIn()){$('#login').hidden=false;return}
  syncing=true
  const n=++latest
  try{
    const next=await api('state')
    if(n!==latest)return
    if(state&&next.trip.id!==state.trip.id){stopMedia();$('dialog').close()}
    if(state&&!local&&next.trip.id===state.trip.id){
      const fingerprint=t=>JSON.stringify(t.stops.filter(s=>!s.done).map(s=>[s.id,s.address,s.name,s.task,s.scheduleKind,s.timeFrom,s.timeTo,s.timeFrom2,s.timeTo2,s.scheduleDate,s.serviceMinutes]))
      if(fingerprint(next.trip)!==fingerprint(state.trip)){
        const added=next.trip.stops.some(s=>!state.trip.stops.some(old=>old.id===s.id))
        notify(added?'El local ha afegit una parada · actualitzant la ruta':'Parades actualitzades · recalculant la ruta')
      }
    }
    state=next
    if(mapsKey)state.maps=mapsKey
    if(mapsKey===null&&!configLoading){
      configLoading=true
      api('config').then(c=>{mapsKey=c.maps||'';baseAddress=c.baseAddress||'';if(state){state.maps=mapsKey;render()}}).catch(()=>{}).finally(()=>configLoading=false)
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
      api('calculate').catch(e=>notify(e.message)).finally(()=>{calculating=false;sync()})
    }
  }catch(e){
    if(!signedIn()||[401,403].includes(e.status)){
      stopMedia();clearSession();state=null;$('main').hidden=$('#session').hidden=$('#tabs').hidden=true
      $('#login').hidden=false
    }else if(!state)$('#login').hidden=false
    else {$('#role').hidden=false;$('#role').textContent='Sense connexió'}
    if(!['Inicia sessió','Inicia sesión'].includes(e.message))notify(e.message)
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
  if(s.return)return '<h3>'+esc(s.name)+'</h3><p>'+esc(s.address)+'</p>'
  const schedule=scheduleLabel(s)
  return '<h3>'+esc(s.name)+'</h3>'+(schedule?'<div class="schedule-chip">'+esc(schedule)+'</div>':'')+'<p>'+esc(s.address)+'</p><p>'+esc(s.contact)+' · <a class="phone" href="tel:'+String(s.phone||'').replace(/[^+0-9]/g,'')+'">'+esc(s.phone)+'</a></p>'+(s.notes?'<div class="note">'+esc(s.notes)+'</div>':'')
}
function legStatus(leg){
  if(!leg)return ''
  if(leg.scheduleStatus==='late')return '<span class="time-badge late">⚠ Fora d’horari · '+mins(leg.lateSeconds)+'</span>'
  if(leg.waitSeconds>0)return '<span class="time-badge waiting">Espera '+mins(leg.waitSeconds)+' · servei '+esc(etaClock(leg.eta))+'</span>'
  if(leg.scheduleStatus==='on-time')return '<span class="time-badge on-time">Dins l’horari</span>'
  return ''
}
function stopRow(s,i,old=false){
  const t=state.trip
  const addr=encodeURIComponent(s.address)
  const leg=!old&&routeMatches(t,state.route)&&state.route.legs.find(l=>l.id===s.id)
  const timing=s.done?'✓ '+clock(s.arrived)+' – '+clock(s.done)+' · '+km(s.meters)+' acumulats':s.arrived?'Arribada · '+clock(s.arrived):leg?'Arribada prevista · '+etaClock(leg.arrivalAt??leg.eta):'Pendent'
  let buttons=''
  if(!s.done){
    if(t.start)buttons+=s.arrived?btn('done','✓ Completa',s.id,'primary'):btn('arrive','He arribat',s.id,'primary')
    if(local)buttons+='<a rel="noreferrer" target="_blank" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&destination='+addr+'">Google Maps ↗</a><a rel="noreferrer" target="_blank" href="https://www.waze.com/ul?'+(leg?'ll='+leg.lat+','+leg.lng:'q='+addr)+'&navigate=yes&utm_source=transport">Waze ↗</a>'
    if(local)buttons+=btn('edit','Edita',s.id)+(!s.arrived?btn('remove','Treu',s.id):'')
  }else if(local&&!old&&!t.end)buttons=btn('undo','Reobre',s.id)
  return '<div class="row '+(!s.done&&!i?'next':'')+'"><span class="num">'+(s.done?'✓':i+1)+'</span><div class="content"><small>'+timing+'</small>'+details(s)+(!s.done&&!s.arrived?legStatus(leg):'')+'<div class="buttons">'+buttons+'</div></div></div>'
}
function returnRow(s,leg,ready){
  return '<div class="row return-row '+(ready?'next':'')+'"><span class="num">↩</span><div class="content"><small>'+(leg?'Arribada prevista · '+etaClock(leg.arrivalAt??leg.eta):'Última parada')+'</small>'+details(s)+(ready&&state.trip.start?'<div class="buttons">'+btn('finish','He tornat al local · tanca la ruta','','primary')+'</div>':'')+'</div></div>'
}
function html(sel,value){
  const el=$(sel)
  if(el.dataset.render!==value){el.innerHTML=value;el.dataset.render=value}
}
function render(){
  const {trip:t,places}=state
  const r=routeMatches(t,state.route)?state.route:null
  if(t.end)stopMedia()
  if(tab!=='route'||t.end)exitExpanded()
  if(tab!=='places'&&pinTarget)cancelPin()
  for(const name of ['route','history','places'])$('#'+name).hidden=name!==tab
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab))
  $('#date').textContent=day(t.created)
  $('#title').textContent=tab==='places'?'Llocs habituals':tab==='history'?'Historial':t.end?'Ruta tancada':t.start?'Ruta en curs':'Prepara la ruta'
  if(tab==='history'){html('#actions','');return}
  if(tab==='places'){
    html('#actions',btn('place','＋ Nou lloc','','primary'))
    const q=$('#search').value.toLowerCase()
    const filtered=places.filter(s=>[s.name,s.address,s.contact,s.phone,s.notes].join(' ').toLowerCase().includes(q))
    html('#cards',filtered.map(s=>'<article class="content">'+details(s)+'<div class="buttons">'+(!t.end?btn('use','＋ Afegeix a la ruta',s.id,'primary'):'')+btn('locatePlace','Mostra al mapa',s.id)+btn('pinPlace','Situa manualment',s.id)+btn('place','Edita',s.id)+btn('removePlace','Elimina',s.id)+'</div></article>').join('')||'<p>No hi ha llocs per mostrar.</p>')
    drawPlaces(filtered)
    return
  }
  $('#departure-plan').hidden=!local||!!t.start||!!t.end
  const departureKey=t.id+':'+(t.plannedStart||'')
  if(departureValue!==departureKey){departureValue=departureKey;$('#planned-start').value=t.plannedStart||''}
  const done=t.stops.filter(s=>s.done).sort((a,b)=>a.done-b.done)
  const todo=orderedStops(t.stops,r)
  document.body.classList.toggle('driver',!local)
  let controls=''
  if(!t.end){
    if(local)controls+=btn('add','＋ Afegeix una parada','','primary')
    if(!t.start)controls+=btn('start',local?'Inicia la ruta':'Inicia la navegació','','primary')
    else{
      if(!local)controls+=btn('gps',watch===null?'Navega amb GPS':'Atura el GPS','',watch===null?'primary':'danger')
      if(!todo.length)controls+=btn('finish','He tornat al local · tanca la ruta')
    }
  }else if(local)controls=btn('new','＋ Nova ruta','','primary')
  html('#actions',controls)
  const pos=!local&&gpsFix?gpsFix:t.position,age=pos?Math.floor((Date.now()-pos.at)/1000):0
  $('#gps').textContent=pos?(age<30?'GPS · fa '+age+' s':'Últim senyal · '+clock(pos.at)):'GPS inactiu'
  $('#gps').classList.toggle('live',!!pos&&age<30)
  const metrics=[['Recorreguts · GPS',km(t.meters)],['Temps de ruta',t.start?duration((t.end||Date.now())-t.start):'—'],['Per recórrer',r?km(r.meters):'—'],['Fi prevista',r?.legs.length?etaClock(r.finishAt||r.legs.at(-1).eta):t.end?clock(t.end):'—']]
  html('#metrics',metrics.map(([k,v])=>'<div>'+k+'<strong>'+v+'</strong></div>').join(''))
  $('#schedule-alert').hidden=!r?.conflicts
  if(r?.conflicts)$('#schedule-alert').textContent='⚠ '+r.conflicts+' '+(r.conflicts===1?'parada no encaixa':'parades no encaixen')+' dins l’horari previst. Revisa les franges marcades.'
  $('#count').textContent=done.length+' de '+t.stops.length+' completades'
  const navTodo=navigationStops(t,r,baseAddress),home=navTodo.find(s=>s.return)
  html('#list',todo.map((s,i)=>stopRow(s,i)).join('')+done.map((s,i)=>stopRow(s,i)).join('')+(home?returnRow(home,r?.legs.find(l=>l.id===RETURN_ID),!todo.length):'')+(t.returnedAt?'<div class="row return-row"><span class="num">✓</span><div><h3>Tornada al local</h3><p>Confirmada · '+clock(t.returnedAt)+'</p></div></div>':'' )||'<div class="empty">'+(local?'Afegeix la primera parada o tria un lloc habitual.':'Esperant parades del local.')+'</div>')
  $('#info').textContent=[translate(state.notice),!state.maps&&mapsKey===''?'Cal configurar TRANSPORT_MAPS_KEY per veure el mapa.':'',r?'Google · '+(!t.start&&r.departureAt?'Sortida '+etaClock(r.departureAt)+' · ':'')+duration(r.seconds*1000)+' de conducció amb trànsit'+(r.serviceSeconds?' · '+mins(r.serviceSeconds)+' de servei':'')+(r.waitSeconds?' · '+mins(r.waitSeconds)+' d’espera':'')+(!t.start&&r.generatedAt?' · Previsió calculada '+etaClock(r.generatedAt):'')+'.':'',!local?'Mantén la pantalla oberta. Utilitza els controls només amb el vehicle aturat.':''].filter(Boolean).join(' ')
  $('#camera').hidden=!t.start||!!t.end
  $('#toggle').textContent=local?(viewing?'Tanca el vídeo':'En directe'):(stream?'Atura l’emissió':'Comparteix la càmera')
  $('#toggle').disabled=false
  $('#toggle').classList.toggle('danger',!!stream)
  $('#camnote').textContent=stream?(Date.now()-requestedAt<16000?'Emetent al local · sense àudio':'Càmera preparada · esperant el local'):local?(viewing?'Vista en directe · '+(Date.now()-frameAt<5000?'rebent imatges':'esperant emissió'):'El conductor ha d’activar la càmera des del mòbil.'):''
  renderNavigation(r,navTodo)
  if(state.maps)draw()
}
$('#search').oninput=render
const form=$('#edit')
let editingPlace=false
function refreshSchedule(){
  const kind=form.elements.scheduleKind.value,appointment=kind==='appointment',opening=kind==='opening'
  $('#appointment-fields').hidden=!appointment
  $('#opening-fields').hidden=!opening
  $('#schedule-date').hidden=editingPlace
  for(const name of ['appointmentStart','scheduleDate','openingFrom','openingTo','openingFrom2','openingTo2']){
    const el=form.elements[name],active=name==='appointmentStart'?appointment:name==='scheduleDate'?appointment&&!editingPlace:opening
    el.disabled=!active;el.required=active&&!name.endsWith('2')
  }
  form.elements.serviceMinutes.max=appointment?30:180
  $('#appointment-end').textContent=appointmentEnd(form.elements.appointmentStart.value)||'—'
}
function fillSchedule(s,copy=false){
  const values=scheduleFields(s,editingPlace,copy)
  if(!editingPlace&&(!s||copy||!s.scheduleDate)&&state.trip.plannedStart&&!state.trip.start)values.scheduleDate=state.trip.plannedStart.slice(0,10)
  for(const [k,v] of Object.entries(values))form.elements[k].value=v
  refreshSchedule()
}
form.elements.scheduleKind.addEventListener('change',refreshSchedule)
form.elements.appointmentStart.addEventListener('input',refreshSchedule)
function previewAddress(){
  const address=formatAddress(Object.fromEntries(new FormData(form)))
  $('#address-preview').hidden=!address
  $('#address-preview').textContent=address
}
const fill=(s,copy=false)=>{
  const {fields,legacy}=addressFields(s)
  for(const k of ['name','phone','contact','notes'])form.elements[k].value=s?.[k]||''
  for(const k of addressKeys)form.elements[k].value=fields[k]
  $('#legacy-address').hidden=!legacy
  $('#legacy-address').textContent=legacy?'Adreça anterior: '+legacy+'. Revisa els camps abans de desar.':''
  fillSchedule(s,copy)
  previewAddress()
}
form.addEventListener('input',previewAddress)
$('#pick').onchange=e=>fill(state.places.find(p=>p.id===e.target.value),true)
$('#close').onclick=()=>$('dialog').close()
function editor(a,id){
  form.reset()
  const place=a==='place',add=a==='add'||a==='use'
  editingPlace=place
  $('#heading').textContent=place?(id?'Edita el lloc':'Nou lloc'):add?'Afegeix una parada':'Edita la parada'
  $('#chooser').hidden=!add||!state.places.length
  $('#pick').innerHTML='<option value="">Lloc nou</option>'+state.places.map(p=>'<option value="'+p.id+'">'+esc(p.name)+'</option>').join('')
  $('#remember').hidden=place
  if(a==='use')$('#pick').value=id
  fill(id?(a==='edit'?state.trip.stops:state.places).find(p=>p.id===id):null,add)
  $('dialog').showModal()
  form.onsubmit=async e=>{
    e.preventDefault()
    const data=Object.fromEntries(new FormData(form))
    data.address=formatAddress(data)
    if(!data.address){notify('Revisa l’adreça i el codi postal de 5 dígits');return}
    try{Object.assign(data,validateSchedule(data,place))}catch(error){notify(error.message);return}
    $('#submit').disabled=true
    try{
      if(!place&&$('#star').checked){await action('place',{...data,scheduleDate:''});$('#star').checked=false}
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
        html('#history',trips.map(t=>'<article><details><summary class="bar">'+day(t.created)+' · '+clock(t.start)+' – '+clock(t.end)+' · '+km(t.meters)+(t.returnedAt?' · Tornada confirmada':'')+' ▾</summary>'+t.stops.map((s,i)=>stopRow(s,i,true)).join('')+'</details></article>').join('')||'<p>Encara no hi ha rutes tancades.</p>')
      }
    }
    if(!a)return
    if(!local&&document.body.classList.contains('driving')&&!['nav-map','nav-steps','voice','follow','fullscreen'].includes(a))return
    if(a==='fullscreen'){await toggleExpanded();return}
    if(a==='cancelPin'){cancelPin();return}
    if(a==='locatePlace'){locatePlace(id);return}
    if(a==='pinPlace'){startPin(id);return}
    if(['add','use','place','edit'].includes(a))return editor(a,id)
    if(['remove','removePlace','finish'].includes(a)&&!confirm(b.textContent+' · Ho confirmes?'))return
    b.disabled=true
    if(a==='nav-map'||a==='nav-steps'){
      navView=a==='nav-map'?'map':'steps'
      if(navView==='map'){voice=false;window.speechSynthesis?.cancel()}
      render();if(navView==='map'&&map){google.maps.event.trigger(map,'resize');signature=null;draw()}
      return
    }
    if(a==='follow'){followGPS=!followGPS;draw();renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,routeMatches(state.trip,state.route)?state.route:null,baseAddress));return}
    if(a==='voice'){toggleVoice();return}
    if(a==='plan_start'){await action(a,{plannedStart:$('#planned-start').value});await sync();return}
    if(a==='gps'){
      if(watch===null)startGPS()
      else{stopGPS();await action('pause',{device})}
    }else {await action(a,{id});if(a==='start'&&!local&&watch===null)startGPS()}
    await sync()
  }catch(error){notify(error.message)}
  finally{b.disabled=false}
}
let navView='map',moving=false
let last=0,gpsFix=null,followGPS=true,wakeLock=null,voice=false,spoken='',voiceDistance=Infinity
let navLeg=null,navSignature='',navOffset=null,offSince=0,lastReroute=0,navResult=null
const translateMessages={
  'Sin acceso a Transport':'Sense accés a Transport','Sin permiso':'Sense permís',
  'Inicia sesión':'Inicia sessió','Error de conexión':'Error de connexió',
  'Revisa los campos obligatorios':'Revisa els camps obligatoris',
  'Completa la vía, nombre, número, código postal y población':'Completa la via, el nom, el número, el codi postal i la població',
  'El código postal debe contener cinco dígitos':'El codi postal ha de tenir cinc dígits','Revisa la dirección':'Revisa l’adreça',
  'Lugar inexistente':'Lloc inexistent','Límite de 1000 frecuentados':'Límit de 1.000 llocs habituals',
  'La ruta ha cambiado. Actualiza la página.':'La ruta ha canviat. Actualitza la pàgina.',
  'Cierra la ruta actual':'Tanca la ruta actual','Ruta cerrada':'Ruta tancada',
  'Máximo de 26 paradas pendientes':'Màxim de 26 parades pendents','Máximo de 200 paradas por ruta':'Màxim de 200 parades per ruta',
  'Parada no editable':'Parada no editable','Parada no eliminable':'No es pot treure la parada',
  'Parada no disponible':'Parada no disponible','Parada no completada':'Parada no completada',
  'Hay paradas pendientes o la ruta no ha comenzado':'Hi ha parades pendents o la ruta no ha començat',
  'Solo el conductor puede compartir GPS':'Només el conductor pot compartir el GPS',
  'Otro dispositivo está compartiendo GPS':'Un altre dispositiu està compartint el GPS',
  'GPS no autorizado':'GPS no autoritzat','GPS impreciso':'GPS imprecís','Dispositivo GPS inválido':'Dispositiu GPS no vàlid',
  'Acción desconocida':'Acció desconeguda','Calculando con tráfico…':'Calculant amb trànsit…',
  'Falta configurar Routes API':'Cal configurar Routes API','Esperando GPS o dirección del local':'Esperant el GPS o l’adreça del local',
  'Comparación parcial de destinos':'Comparació parcial de destinacions',
  'Sin ruta · revisa las direcciones y la clave de Routes':'Sense ruta · revisa les adreces i la clau de Routes',
  'Invalid login credentials':'Credencials incorrectes','Email not confirmed':'Correu electrònic no confirmat',
  'Failed to fetch':'No s’ha pogut connectar','The operation was aborted due to timeout':'Temps de connexió esgotat'
}
function translate(message){return translateMessages[message]||message||''}
async function keepAwake(){
  if(!navigator.wakeLock||watch===null||document.hidden||wakeLock)return
  try{const lock=await navigator.wakeLock.request('screen');if(watch===null){await lock.release();return}wakeLock=lock;lock.addEventListener('release',()=>{if(wakeLock===lock)wakeLock=null})}catch{}
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){keepAwake();if(signedIn())sync()}})
function startGPS(){
  if(!navigator.geolocation)throw Error('GPS no disponible. Fes servir HTTPS.')
  followGPS=true;gpsFix=null;navOffset=null;offSince=0
  watch=navigator.geolocation.watchPosition(({coords,timestamp})=>{
    if(local||watch===null||!state||state.trip.end)return
    const {latitude:lat,longitude:lng,accuracy,heading,speed}=coords
    if(!Number.isFinite(accuracy)||accuracy>60){
      if(!gpsFix||Date.now()-gpsFix.at>15000)renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,routeMatches(state.trip,state.route)?state.route:null,baseAddress))
      return
    }
    const at=timestamp||Date.now()
    const previous=gpsFix
    const travel=previous?Math.hypot((lat-previous.lat)*111000,(lng-previous.lng)*83000):0
    const measured=Number.isFinite(speed)?speed:previous&&at>previous.at?travel/((at-previous.at)/1000):null
    moving=measured===null||measured>1.5
    gpsFix={lat,lng,accuracy,heading:Number.isFinite(heading)?heading:null,speed:measured,at}
    renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,routeMatches(state.trip,state.route)?state.route:null,baseAddress))
    if(state.maps)draw()
    if(Date.now()-last<5000)return
    last=Date.now()
    action('gps',{lat,lng,accuracy,device}).then(()=>{if(!state.route)sync()}).catch(e=>{
      if(e.message.includes('Otro dispositivo')||e.message.includes('Un altre dispositiu')){stopGPS();render()}
      notify(e.message)
    })
  },e=>{notify(e.code===1?'Permís del GPS denegat':e.code===2?'Ubicació no disponible':'Esperant un senyal GPS precís');if(e.code===1){stopGPS();render()}},{enableHighAccuracy:true,maximumAge:2000,timeout:20000})
  keepAwake();render()
}
function stopGPS(){
  if(watch!==null)navigator.geolocation.clearWatch(watch)
  watch=null;last=0;gpsFix=null;moving=false;navView='map';voice=false;navOffset=null;navSignature='';navLeg=null;offSince=0;lastReroute=0
  wakeLock?.release().catch(()=>{});wakeLock=null
  window.speechSynthesis?.cancel();spoken='';voiceDistance=Infinity
}
function toggleVoice(){
  if(!window.speechSynthesis){notify('La veu no està disponible en aquest navegador');return}
  voice=!voice;spoken='';voiceDistance=Infinity
  if(!voice)window.speechSynthesis.cancel()
  else if(navResult&&!navResult.offRoute){const u=new SpeechSynthesisUtterance('Indicacions de veu activades');u.lang='ca-ES';window.speechSynthesis.speak(u)}
  renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,routeMatches(state.trip,state.route)?state.route:null,baseAddress))
}
function speakInstruction(result,legId){
  if(!voice||navView!=='steps'||!window.speechSynthesis||result.offRoute)return
  const key=legId+':'+result.instruction
  const threshold=result.maneuverDistance<=60?60:result.maneuverDistance<=250?250:Infinity
  if(!Number.isFinite(threshold)||(spoken===key&&threshold>=voiceDistance))return
  spoken=key;voiceDistance=threshold
  const msg=new SpeechSynthesisUtterance('A '+formatDistance(result.maneuverDistance)+', '+result.instruction)
  msg.lang='ca-ES';window.speechSynthesis.cancel();window.speechSynthesis.speak(msg)
}
function renderNavigation(r,todo){
  const t=state.trip,driver=!local,active=driver&&!!t.start&&!t.end
  const fix=gpsFix&&Date.now()-gpsFix.at<=15000?gpsFix:null
  const stepsView=driver&&navView==='steps'&&!t.end
  const restricted=active&&watch!==null&&(!fix||moving)
  document.body.classList.toggle('driving',restricted)
  $('#mode').disabled=modeChanging||restricted
  $('#logout').disabled=restricted
  const next=todo.find(s=>s.arrived)||todo[0],leg=r?.legs[0]
  const targetLeg=r?.legs.find(l=>l.id===next?.id)
  const waitingHere=next?.arrived&&targetLeg?.eta>Date.now()&&targetLeg.waitSeconds>0
  $('#map-title').textContent=driver?'Navegació GPS':'Furgoneta'
  $('#nav-views').hidden=!driver||!!t.end
  $('#nav-map').setAttribute('aria-pressed',String(!stepsView))
  $('#nav-steps').setAttribute('aria-pressed',String(stepsView))
  $('#nav-guidance').hidden=!stepsView||!!t.end
  $('#nav-status').hidden=!driver||stepsView||!!t.end
  $('#map-frame').hidden=stepsView
  $('#voice-controls').hidden=!stepsView||!active
  $('#map-controls').hidden=!driver||!active||!map||stepsView
  $('#nav-destination').hidden=!next||(!driver&&!isExpanded())
  $('#follow').textContent=followGPS?'Vista general':'Centra el GPS'
  $('#follow').setAttribute('aria-pressed',String(followGPS))
  $('#voice').textContent=voice?'Veu: activada':'Veu: desactivada'
  $('#voice').setAttribute('aria-pressed',String(voice))
  let instruction='Inicia la navegació quan estiguis a punt',meters='—',icon='↑',warning=false
  navResult=null
  if(!next){instruction='No hi ha parades pendents';icon='✓'}
  else if(!t.start){instruction='Ruta preparada · inicia el trajecte'}
  else if(next.arrived){instruction=waitingHere?'Espera fins a les '+etaClock(targetLeg.eta):'A la parada · completa el servei';icon='◎'}
  else if(watch===null){instruction='Activa el GPS per navegar';warning=true}
  else if(!fix){instruction='Esperant un senyal GPS precís';warning=true}
  else if(!r||!leg){instruction='Calculant la ruta amb trànsit…';warning=true}
  else if(!leg.steps?.length){instruction='Actualitzant les indicacions de la ruta…';warning=true}
  else{
    const key=t.id+':'+leg.id+':'+(r.generatedAt||r.line)
    if(key!==navSignature){navSignature=key;navLeg=buildLeg(leg);navOffset=null;offSince=0}
    const result=locate(navLeg,fix,navOffset)
    if(result){
      navResult=result
      if(result.offRoute){
        warning=true;icon='↻';instruction='Fora de ruta · recalculant…'
        offSince ||= Date.now()
        if(Date.now()-offSince>10000&&Date.now()-lastReroute>45000){
          lastReroute=Date.now()
          action('reroute',{device}).then(sync).catch(()=>{})
        }
      }else{
        offSince=0;navOffset=result.offset
        icon=maneuverIcon(result.maneuver);meters=formatDistance(result.maneuverDistance);instruction=result.instruction
        if(result.remaining<35){instruction=next.return?'Arribada al local':'Arribada a la parada';icon='◎';meters=formatDistance(result.remaining)}
        speakInstruction({...result,instruction},leg.id)
      }
    }else{instruction='Segueix la ruta marcada al mapa';warning=true}
  }
  $('#nav-status').textContent=!next?'No hi ha parades pendents':next.arrived?(waitingHere?'Espera fins a les '+etaClock(targetLeg.eta):'A la parada'):!t.start?'Ruta preparada':watch===null?'Activa el GPS per navegar':!fix?'Senyal GPS imprecís o absent':!r?'Calculant la ruta amb trànsit…':navResult?.offRoute?'Fora de ruta · actualitzant el recorregut…':next.return?'Tornada al local · ruta actualitzada':'Ruta actualitzada · '+todo.filter(s=>!s.return).length+' parades pendents'
  $('#maneuver-icon').textContent=icon
  $('#maneuver-distance').textContent=meters
  $('#maneuver-instruction').textContent=instruction
  $('#nav-guidance').classList.toggle('warning',warning)
  if(next){
    const remaining=stepsView&&navResult&&!navResult.offRoute&&leg?.id===next.id?navResult.remaining:targetLeg?.meters
    const eta=targetLeg?'Arribada prevista '+etaClock(targetLeg.arrivalAt??targetLeg.eta):'Esperant el càlcul de ruta'
    const progress=remaining!==undefined?' · '+formatDistance(remaining):''
    html('#nav-destination','<small>'+(next.return?'Destinació final':'Propera parada')+'</small>'+details(next)+'<div class="eta">'+eta+progress+'</div>'+(!next.arrived||waitingHere?legStatus(targetLeg):'')+'<div class="buttons">'+(t.start&&!t.end?(next.return?btn('finish','He tornat al local · tanca la ruta','','primary'):next.arrived?btn('done','✓ Completa la parada',next.id,'primary'):btn('arrive','He arribat',next.id,'primary')):'')+'</div>')
  }
}

// A single navigation surface; the EEA terms require map and route steps to stay in separate views.
const navCard=$('#navigation-card')
function isExpanded(){return document.fullscreenElement===navCard||navCard.classList.contains('nav-expanded')}
function refreshExpanded(){
  const expanded=isExpanded()
  document.body.classList.toggle('nav-expanded',expanded)
  $('#nav-fullscreen').setAttribute('aria-pressed',String(expanded))
  $('#nav-fullscreen').innerHTML=expanded?'× <span>Surt de la pantalla completa</span>':'⛶ <span>Pantalla completa</span>'
  $('#nav-fullscreen').setAttribute('aria-label',expanded?'Surt de la pantalla completa':'Pantalla completa')
  if(state&&tab==='route')renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,state.route,baseAddress))
  setTimeout(()=>{if(map&&tab==='route'&&navView==='map'){google.maps.event.trigger(map,'resize');signature=null;draw()}},100)
}
function exitExpanded(){
  if(!isExpanded())return
  navCard.classList.remove('nav-expanded')
  if(document.fullscreenElement===navCard)document.exitFullscreen?.().catch(()=>{})
  refreshExpanded()
}
async function toggleExpanded(){
  if(isExpanded()){exitExpanded();return}
  try{
    if(!navCard.requestFullscreen)throw Error('Pantalla completa no disponible')
    await navCard.requestFullscreen()
  }catch{navCard.classList.add('nav-expanded')}
  refreshExpanded()
}
document.addEventListener('fullscreenchange',refreshExpanded)
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&isExpanded())exitExpanded()})

// Both maps share the same Maps JavaScript API script and existing restricted browser key.
function ensureMaps(){
  if(window.google?.maps?.Map)return true
  if(loading||!state?.maps)return false
  loading=true
  const script=document.createElement('script')
  window.initMap=()=>{loading=false;if(state)render()}
  window.gm_authFailure=()=>{notify('Google Maps no autoritzat · comprova la clau i les restriccions');$('#places-map-status').textContent='Google Maps no autoritzat'}
  script.src='https://maps.googleapis.com/maps/api/js?loading=async&libraries=geometry,geocoding&language=ca&region=ES&callback=initMap&key='+encodeURIComponent(state.maps)
  script.onerror=()=>{loading=false;script.remove();notify('No s’ha pogut carregar Google Maps')}
  document.head.append(script)
  return false
}
let placesMap,placeInfo,placeSignature='',visiblePlaces=[],placeMarkers=new Map(),pinTarget=null,geocoder,geocoding=false
const geocoded=new Map()
function pointForPlace(s){
  const p=s.pin?.address===s.address?s.pin:geocoded.get(s.address)?.point
  return p&&Number.isFinite(p.lat)&&Number.isFinite(p.lng)?p:null
}
function drawPlaces(places){
  visiblePlaces=places
  if(!ensureMaps()){
    $('#places-map-status').textContent=mapsKey===''?'Cal configurar la clau de Google Maps.':'Carregant Google Maps…'
    return
  }
  if(!placesMap){
    $('#places-map').className='loaded'
    placesMap=new google.maps.Map($('#places-map'),{center:{lat:41.38,lng:2.16},zoom:11,streetViewControl:false,mapTypeControl:false,fullscreenControl:true})
    placeInfo=new google.maps.InfoWindow()
    placesMap.addListener('click',async e=>{
      if(!pinTarget||!e.latLng)return
      const target=pinTarget,place=state.places.find(s=>s.id===target.id)
      if(!place||place.address!==target.address){cancelPin();notify('L’adreça ha canviat');return}
      if(!confirm('Desar aquesta ubicació per a '+place.name+'?'))return
      try{
        await action('place_pin',{id:place.id,address:place.address,lat:e.latLng.lat(),lng:e.latLng.lng()})
        cancelPin();placeSignature='';await sync()
      }catch(error){notify(error.message)}
    })
  }
  if(pinTarget&&!places.some(s=>s.id===pinTarget.id&&s.address===pinTarget.address))cancelPin()
  const key=JSON.stringify(places.map(s=>[s.id,s.name,s.address,s.pin]))
  if(placeSignature!==key){placeSignature=key;updatePlaceMarkers(true)}
  resolvePlaces()
}
function placeStatus(){
  if(pinTarget)return
  const found=visiblePlaces.filter(pointForPlace).length
  const missing=visiblePlaces.length-found
  const pending=visiblePlaces.some(s=>!pointForPlace(s)&&!geocoded.has(s.address))
  const denied=visiblePlaces.some(s=>!pointForPlace(s)&&geocoded.get(s.address)?.status==='REQUEST_DENIED')
  $('#places-map-status').textContent=found+' de '+visiblePlaces.length+' llocs al mapa'+(pending?' · Cercant adreces…':missing?' · '+missing+' sense ubicació. '+(denied?'Activa Geocoding API o situa’ls manualment.':'Revisa l’adreça o situa’ls manualment.'):'')
}
function updatePlaceMarkers(fit=false){
  if(!placesMap||tab!=='places')return
  const bounds=new google.maps.LatLngBounds(),ids=new Set(visiblePlaces.map(s=>s.id))
  for(const [id,m] of placeMarkers)if(!ids.has(id)){m.setMap(null);placeMarkers.delete(id)}
  for(const s of visiblePlaces){
    const p=pointForPlace(s),m=placeMarkers.get(s.id)
    if(!p){if(m){m.setMap(null);placeMarkers.delete(s.id)};continue}
    bounds.extend(p)
    if(m){m.setPosition(p);m.setTitle(s.name);continue}
    const marker=new google.maps.Marker({map:placesMap,position:p,title:s.name,icon:{path:google.maps.SymbolPath.CIRCLE,scale:9,fillColor:'#c4470d',fillOpacity:1,strokeColor:'#fff',strokeWeight:2}})
    marker.addListener('click',()=>{if(!pinTarget)locatePlace(s.id,false)})
    placeMarkers.set(s.id,marker)
  }
  if(fit&&!pinTarget&&!bounds.isEmpty()){
    if(placeMarkers.size===1){placesMap.setCenter(bounds.getCenter());placesMap.setZoom(15)}
    else placesMap.fitBounds(bounds,60)
  }
  placeStatus()
}
async function resolvePlaces(){
  if(geocoding||tab!=='places'||!placesMap)return
  geocoding=true
  try{
    if(!geocoder)geocoder=new google.maps.Geocoder()
    // Resolve only the visible list, one request at a time; don't repeat on sync.
    while(tab==='places'){
      const s=visiblePlaces.find(s=>!pointForPlace(s)&&!geocoded.has(s.address))
      if(!s)break
      const result=await new Promise(resolve=>{const request=geocoder.geocode({address:s.address,region:'ES'},(results,status)=>{
        const first=results?.[0],location=first?.geometry?.location
        resolve(status==='OK'&&location&&!first.partial_match?{point:{lat:location.lat(),lng:location.lng()},status}:{status})
      });request?.catch(()=>resolve({status:'ZERO_RESULTS'}))})
      geocoded.set(s.address,result)
      if(result.status==='REQUEST_DENIED'||result.status==='OVER_QUERY_LIMIT'){
        for(const p of visiblePlaces)if(!pointForPlace(p)&&!geocoded.has(p.address))geocoded.set(p.address,{status:result.status})
      }
      updatePlaceMarkers(true)
      if(result.status==='REQUEST_DENIED'||result.status==='OVER_QUERY_LIMIT')break
    }
  }catch{for(const s of visiblePlaces)if(!pointForPlace(s)&&!geocoded.has(s.address))geocoded.set(s.address,{status:'REQUEST_DENIED'});placeStatus()}
  finally{geocoding=false}
}
function locatePlace(id,center=true){
  const s=visiblePlaces.find(p=>p.id===id),m=placeMarkers.get(id)
  if(!s||!m){notify('Lloc sense ubicació · revisa l’adreça o situa’l manualment');return}
  if(center){placesMap.panTo(m.getPosition());placesMap.setZoom(Math.max(15,placesMap.getZoom()||0));$('#places-map-card').scrollIntoView({block:'nearest',behavior:'smooth'})}
  placeInfo.setContent('<strong>'+esc(s.name)+'</strong><div>'+esc(s.address)+'</div>')
  placeInfo.open({map:placesMap,anchor:m})
}
function startPin(id){
  const s=visiblePlaces.find(p=>p.id===id)
  if(!s||!placesMap){notify('Espera que es carregui Google Maps');return}
  pinTarget={id,address:s.address}
  placeInfo.close()
  const p=pointForPlace(s)
  if(p){placesMap.panTo(p);placesMap.setZoom(16)}
  placesMap.setOptions({draggableCursor:'crosshair'})
  $('#places-map-status').textContent='Fes clic al mapa per situar '+s.name
  $('#places-pin-cancel').hidden=false
  $('#places-map-card').scrollIntoView({block:'nearest',behavior:'smooth'})
}
function cancelPin(){
  pinTarget=null
  placesMap?.setOptions({draggableCursor:null})
  $('#places-pin-cancel').hidden=true
  placeStatus()
}

let map,van,line,pins=[],loading=false,signature,followed=false
function draw(){
  if(!state||tab!=='route'||(!local&&navView==='steps'))return
  if(!ensureMaps())return
  if(!map){
    $('#map').className='loaded'
    map=new google.maps.Map($('#map'),{center:{lat:41.38,lng:2.16},zoom:12,streetViewControl:false,mapTypeControl:false,fullscreenControl:false,gestureHandling:'greedy'})
    new google.maps.TrafficLayer().setMap(map)
    van=new google.maps.Marker({map,title:'Furgoneta',zIndex:1000,icon:{path:google.maps.SymbolPath.FORWARD_CLOSED_ARROW,scale:7,rotation:0,fillColor:'#c4470d',fillOpacity:1,strokeColor:'#fff',strokeWeight:2}})
    map.addListener('dragstart',()=>{if(!local&&watch!==null){followGPS=false;renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,routeMatches(state.trip,state.route)?state.route:null,baseAddress))}})
  }
  const r=routeMatches(state.trip,state.route)?state.route:null
  const p=!local&&watch!==null?(gpsFix&&Date.now()-gpsFix.at<=15000?gpsFix:null):state.trip.position
  const follow=!local&&watch!==null&&followGPS&&!!p
  van.setVisible(!!p)
  van.setOpacity(p&&Date.now()-p.at>30000?.45:1)
  if(p){
    van.setPosition({lat:p.lat,lng:p.lng})
    if(Number.isFinite(p.heading))van.setIcon({...van.getIcon(),rotation:p.heading})
  }
  const newMode=follow!==followed;followed=follow
  const key=JSON.stringify([r?.line,r?.legs.map(l=>l.id),!!p,local])
  if(key!==signature){
    signature=key
    pins.forEach(m=>m.setMap(null));pins=[];line?.setMap(null);line=null
    if(r?.line){
      const path=google.maps.geometry.encoding.decodePath(r.line)
      line=new google.maps.Polyline({map,path,strokeColor:'#d6510c',strokeOpacity:.96,strokeWeight:6})
      pins=r.legs.map((l,i)=>new google.maps.Marker({map,position:{lat:l.lat,lng:l.lng},label:{text:l.id===RETURN_ID?'L':String(i+1),color:'#fff',fontWeight:'700'},title:l.id===RETURN_ID?'Tornada al local':state.trip.stops.find(s=>s.id===l.id)?.name,icon:{path:google.maps.SymbolPath.CIRCLE,scale:13,fillColor:l.id===RETURN_ID?'#59372a':'#b8440d',fillOpacity:1,strokeColor:'#fff',strokeWeight:2}}))
    }
    fitOverview(p,r,follow)
  }else if(newMode&&!follow)fitOverview(p,r,false)
  if(follow){if(newMode||map.getZoom()<15)map.setZoom(17);map.setCenter({lat:p.lat,lng:p.lng})}
}
function fitOverview(p,r,follow){
  if(follow)return
  const bounds=new google.maps.LatLngBounds()
  if(p)bounds.extend({lat:p.lat,lng:p.lng})
  if(r?.line){
    google.maps.geometry.encoding.decodePath(r.line).forEach(x=>bounds.extend(x))
    if(!bounds.isEmpty())map.fitBounds(bounds,46)
  }else if(p){map.setCenter({lat:p.lat,lng:p.lng});map.setZoom(15)}
}

const video=$('video'),canvas=document.createElement('canvas'),feed=$('#feed')
let channel,requestedAt=0,frameAt=0,startedView=0,lastRequest=0,cameraGeneration=0
function stopCamera(){
  cameraGeneration++
  if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true}
  channel?.stop();channel=null;viewing=false;requestedAt=frameAt=0
  feed.hidden=true;feed.removeAttribute('src')
}
function stopMedia(){exitExpanded();stopGPS();stopCamera()}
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
      if(!navigator.mediaDevices)throw Error('Càmera no disponible. Fes servir HTTPS.')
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
    if(Date.now()-startedView>=5*60000){stopCamera();render();notify('Vista en directe tancada al cap de 5 minuts per estalviar dades');return}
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
