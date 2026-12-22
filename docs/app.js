import {addressFields,addressKeys,formatAddress} from './address.js'
import {orderedStops,navigationStops,RETURN_ID,routeMatches,buildLeg,locate,formatDistance,maneuverIcon,buildPath,decodePolyline,matchPath,remainingPath,navigationEstimate,gpsSample,bearing,blendHeading,pointAhead,adaptiveZoom,pathPointAt} from './navigation.js?v=gps-5'
import {scheduleFields,validateSchedule,scheduleLabel,appointmentEnd,todayMadrid} from './schedule.js?v=horaris-3'
import {effectiveMode} from './mode.js'
import {api,signedIn,clearSession,CameraChannel} from './backend.js?v=driver-6'
import {fetchStatistics,summarizeStatistics,statisticsSheets,localDay,taskName} from './statistics.js?v=driver-6'
import {makeXlsx} from './xlsx.js?v=driver-6'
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
      stopMedia();clearSession();statsData=null;statsFetchedAt=0;state=null;$('main').hidden=$('#session').hidden=$('#tabs').hidden=true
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
  for(const name of ['route','history','places','statistics'])$('#'+name).hidden=name!==tab
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab))
  $('#date').textContent=day(t.created)
  $('#title').textContent=tab==='places'?'Llocs habituals':tab==='history'?'Historial':tab==='statistics'?'Estadístiques':t.end?'Ruta tancada':t.start?'Ruta en curs':'Prepara la ruta'
  if(tab==='history'){html('#actions','');return}
  if(tab==='statistics'){html('#actions','');if(!statsBusy&&Date.now()-statsFetchedAt>30000)loadStats();return}
  if(tab==='places'){
    html('#actions',btn('place','＋ Nou lloc','','primary'))
    const q=$('#search').value.toLowerCase()
    const filtered=places.filter(s=>[s.name,s.address,s.contact,s.phone,s.notes].join(' ').toLowerCase().includes(q))
    html('#cards',filtered.map((s,i)=>'<article class="content place-card"><span class="place-number">'+(i+1)+'</span>'+details(s)+'<div class="buttons">'+(!t.end?btn('use','＋ Afegeix a la ruta',s.id,'primary'):'')+btn('locatePlace','Mostra al mapa',s.id)+btn('pinPlace','Situa manualment',s.id)+btn('place','Edita',s.id)+btn('removePlace','Elimina',s.id)+'</div></article>').join('')||'<p>No hi ha llocs per mostrar.</p>')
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
      if(!local){controls+=btn('gps',watch===null?'Navega amb GPS':'Obre la navegació','','primary');if(watch!==null)controls+=btn('gps-stop','Atura el GPS','','danger')}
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
    if(!local&&document.body.classList.contains('driving')&&!['nav-map','nav-drive','nav-steps','nav-back','voice','follow','overview','fullscreen','orientation','gps','gps-retry','gps-stop'].includes(a))return
    if(a==='nav-back'){backToRoute();return}
    if(a==='stats-refresh'){await loadStats(true);return}
    if(a==='stats-all'){$('#stats-from').value=$('#stats-to').value='';renderStats();return}
    if(a==='stats-export'){await exportStatistics();return}
    if(a==='fullscreen'){await toggleExpanded();return}
    if(a==='cancelPin'){cancelPin();return}
    if(a==='locatePlace'){locatePlace(id);return}
    if(a==='pinPlace'){startPin(id);return}
    if(['add','use','place','edit'].includes(a))return editor(a,id)
    if(['remove','removePlace','finish'].includes(a)&&!confirm(b.textContent+' · Ho confirmes?'))return
    b.disabled=true
    if(['nav-map','nav-drive','nav-steps'].includes(a)){
      selectNavigationView(a==='nav-map'?'map':a==='nav-drive'?'drive':'steps')
      if(a==='nav-drive'&&state.trip.start&&!state.trip.end&&watch===null)startGPS()
      return
    }
    if(a==='orientation'){headingUp=!headingUp;followGPS=true;manualMapView=false;cameraReset=true;signature=null;render();return}
    if(a==='follow'){
      if(!state.trip.start||state.trip.end){manualMapView=false;followGPS=false;signature=null;draw();notify('Vista general de la ruta');return}
      followGPS=true;manualMapView=false;cameraReset=true;signature=null
      if(!local&&state.trip.start&&!state.trip.end&&watch===null)startGPS()
      const p=livePosition()
      if(!p){if(!gpsDenied&&!gpsMessage)gpsMessage='Esperant el senyal del GPS…';notify(gpsMessage||'Esperant el senyal del GPS');render()}
      else{render();if(map&&navView==='map'){map.setCenter({lat:p.lat,lng:p.lng});map.setZoom(17);map.setHeading?.(0);map.setTilt?.(0)}}
      return
    }
    if(a==='overview'){followGPS=false;manualMapView=false;cameraReset=true;signature=null;render();return}
    if(a==='voice'){toggleVoice();return}
    if(a==='plan_start'){await action(a,{plannedStart:$('#planned-start').value});await sync();return}
    if(a==='gps'||a==='gps-retry'){
      selectNavigationView('drive')
      if(watch===null)startGPS()
      if(a==='gps'&&!isExpanded())await openExpanded()
    }else if(a==='gps-stop'){
      stopGPS();gpsMessage='GPS aturat · pots reprendre’l';backToRoute();await action('pause',{device}).catch(e=>notify(e.message))
    }else {await action(a,{id});if(a==='start'&&!local&&watch===null){await sync();selectNavigationView('drive');startGPS();await openExpanded()}}
    await sync()
  }catch(error){notify(error.message)}
  finally{b.disabled=false}
}
let navView='map',moving=false,gpsMessage='',gpsDenied=false
let last=0,gpsFix=null,followGPS=true,wakeLock=null,voice=false,spoken='',voiceDistance=Infinity
let navLeg=null,navSignature='',navOffset=null,offSince=0,lastReroute=0,navResult=null
let mapPath=null,mapPathKey='',mapMatch=null,mapPrior=null,mapFixTime=null,navEstimate=null,offFixTime=null,offCount=0,headingUp=true,cameraReset=true,manualMapView=false
function resetNavigationProgress(){
  mapPath=null;mapPathKey='';mapMatch=null;mapPrior=null;mapFixTime=null;navEstimate=null;offFixTime=null;offCount=0;offSince=0
  navLeg=null;navSignature='';navOffset=null;navResult=null;cameraReset=true
}
function activeLegPath(r,leg){
  // Never reuse step geometries to draw the map. A single-leg legacy route can use its overall polyline.
  return leg?.line||(r?.legs.length===1?r.line:'')
}
function updateMapProgress(r,leg,fix){
  const encoded=activeLegPath(r,leg),key=encoded?state.trip.id+':'+leg.id+':'+(r.generatedAt||encoded):''
  if(key!==mapPathKey){
    mapPathKey=key;mapPath=encoded?buildPath(decodePolyline(encoded)):null;mapPrior=null;mapFixTime=null;mapMatch=null
    offSince=0;offFixTime=null;offCount=0
  }
  if(!fix||!mapPath?.total){mapMatch=null;navEstimate=null;return}
  if(fix.at!==mapFixTime){
    mapFixTime=fix.at
    mapMatch=matchPath(mapPath,fix,mapPrior)
    if(mapMatch?.confident)mapPrior=mapMatch
  }
  navEstimate=navigationEstimate(leg,mapPath,mapMatch,Date.now())
}
function detectDeviation(result,fix,r){
  if(!fix||!result||fix.at===offFixTime)return
  offFixTime=fix.at
  if(!result.offRoute){offSince=0;offCount=0;return}
  offSince ||= fix.at;offCount++
  // Require sustained deviation and respect the existing server's 45-second bound.
  if(offCount>=3&&fix.at-offSince>=4500&&Date.now()-lastReroute>=45000&&Date.now()-(r?.generatedAt||0)>=45000){
    lastReroute=Date.now();action('reroute',{device}).then(sync).catch(()=>{})
  }
}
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
function livePosition(){
  if(!local){if(gpsFix&&Date.now()-gpsFix.at<=15000)return gpsFix
    if(watch!==null)return null
  }
  const p=state?.trip?.position
  return p&&Date.now()-p.at<=30000?p:null
}
function startGPS(){
  if(watch!==null)return
  gpsDenied=false;gpsMessage='Sol·licitant la ubicació del dispositiu…'
  if(!navigator.geolocation){gpsMessage='GPS no disponible. Fes servir HTTPS.';render();return}
  followGPS=true;manualMapView=false;gpsFix=null;resetNavigationProgress()
  watch=navigator.geolocation.watchPosition(({coords,timestamp})=>{
    if(local||watch===null||!state||state.trip.end)return
    const next=gpsSample(coords,timestamp||Date.now(),gpsFix)
    if(!next){
      if(!gpsFix||Date.now()-gpsFix.at>15000)renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,routeMatches(state.trip,state.route)?state.route:null,baseAddress))
      return
    }
    gpsFix=next;gpsMessage='';gpsDenied=false
    const {lat,lng,accuracy}=next
    moving=next.speed===null||next.speed>1.5
    renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,routeMatches(state.trip,state.route)?state.route:null,baseAddress))
    if(state.maps)draw()
    if(Date.now()-last<5000)return
    last=Date.now()
    action('gps',{lat,lng,accuracy,device}).then(()=>{if(!state.route)sync()}).catch(e=>{
      if(e.message.includes('Otro dispositivo')||e.message.includes('Un altre dispositiu')){stopGPS(false);gpsMessage='Un altre dispositiu comparteix el GPS. Atura’l abans de continuar.';render()}
      notify(e.message)
    })
  },e=>{
    gpsMessage=e.code===1?'Permís del GPS denegat. Activa la ubicació als ajustos del navegador.':e.code===2?'Ubicació no disponible · comprova la ubicació del telèfon.':'Esperant un senyal GPS precís…'
    if(e.code===1){stopGPS(false);gpsDenied=true}
    render()
  },{enableHighAccuracy:true,maximumAge:1000,timeout:20000})
  keepAwake();render()
}
function stopGPS(resetView=true){
  if(watch!==null)navigator.geolocation.clearWatch(watch)
  watch=null;last=0;gpsFix=null;moving=false;if(resetView)navView='map';voice=false;resetNavigationProgress();lastReroute=0;stopMapAnimation()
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
  const stepsView=driver&&navView==='steps'&&!t.end,driveView=driver&&navView==='drive'&&!t.end
  document.body.classList.toggle('drive-view',driveView)
  const restricted=active&&watch!==null&&(!fix||moving)
  document.body.classList.toggle('driving',restricted)
  $('#mode').disabled=modeChanging||restricted
  $('#logout').disabled=restricted
  const next=todo.find(s=>s.arrived)||todo[0],leg=r?.legs[0]
  const targetLeg=r?.legs.find(l=>l.id===next?.id)
  const waitingHere=next?.arrived&&targetLeg?.eta>Date.now()&&targetLeg.waitSeconds>0
  updateMapProgress(r,leg,active&&!next?.arrived&&leg?.id===next?.id?fix:null)
  if(active&&!next?.arrived&&mapMatch)detectDeviation(mapMatch,fix,r)
  $('#nav-live-summary').hidden=!driver||!next||!t.start||!!t.end
  const estimate=active&&fix&&!next?.arrived&&leg?.id===next?.id?navEstimate:null
  const fallbackLeg=mapMatch?.offRoute?null:targetLeg
  const estimatedAt=estimate?.eta??fallbackLeg?.arrivalAt??fallbackLeg?.eta
  $('#nav-time').textContent=next?.arrived?'0 min':Number.isFinite(estimate?.seconds??fallbackLeg?.seconds)?mins(estimate?.seconds??fallbackLeg.seconds):'—'
  $('#nav-distance').textContent=next?.arrived?'0 m':formatDistance(estimate?.meters??fallbackLeg?.meters)
  $('#nav-eta').textContent=estimatedAt?etaClock(estimatedAt):'—'
  $('#nav-speed').hidden=!active||!driveView||!fix
  $('#speed-value').textContent=Number.isFinite(fix?.speed)?String(Math.round(fix.speed*3.6)):'—'
  $('#orientation').textContent=headingUp?'↑ Rumb':'N Nord'
  $('#orientation').setAttribute('aria-pressed',String(headingUp))
  $('#orientation').hidden=!driveView||!map||map.getRenderingType?.()!=='VECTOR'
  $('#map-title').textContent=driver?(driveView?'Navegació en ruta':stepsView?'Girs i veu':'Mapa de ruta'):'Furgoneta'
  $('#nav-back').hidden=!driver||(!isExpanded()&&navView==='map')
  $('#nav-views').hidden=!driver||!!t.end
  $('#nav-map').setAttribute('aria-pressed',String(!stepsView&&!driveView))
  $('#nav-drive').setAttribute('aria-pressed',String(driveView))
  $('#nav-steps').setAttribute('aria-pressed',String(stepsView))
  $('#nav-guidance').hidden=!stepsView||!!t.end
  $('#nav-status').hidden=!driver||stepsView||!!t.end
  $('#gps-help').hidden=!active||(!gpsMessage&&!!fix&&watch!==null)
  $('#gps-message').textContent=gpsMessage||(!fix?'Esperant el senyal del dispositiu…':'GPS actiu')
  $('#gps-retry').hidden=watch!==null
  $('#gps-retry').textContent=gpsDenied?'Torna-ho a provar':'Activa GPS'
  $('#nav-gps-stop').hidden=watch===null
  $('#map-frame').hidden=stepsView
  $('#voice-controls').hidden=!stepsView||!active
  $('#map-controls').hidden=!driver||!!t.end||!map||stepsView
  $('#nav-destination').hidden=!next||(!driver&&!isExpanded())
  $('#follow').textContent='◎ Centra GPS'
  $('#map-overview').hidden=!driver||stepsView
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
  else if(!stepsView){instruction='';warning=!!mapMatch?.offRoute}
  else if(!leg.steps?.length){instruction='Actualitzant les indicacions de la ruta…';warning=true}
  else{
    const key=t.id+':'+leg.id+':'+(r.generatedAt||r.line)
    if(key!==navSignature){navSignature=key;navLeg=buildLeg(leg);navOffset=null;offSince=0}
    const result=locate(navLeg,fix,navOffset)
    if(result){
      navResult=result
      if(result.offRoute){
        warning=true;icon='↻';instruction='Fora de ruta · recalculant…'
        if(!mapMatch)detectDeviation(result,fix,r)
      }else if(!result.confident){
        warning=true;instruction='GPS poc precís · esperant la ubicació';meters='—'
      }else{
        if(!mapMatch)detectDeviation(result,fix,r)
        navOffset=result
        icon=maneuverIcon(result.maneuver);meters=formatDistance(result.maneuverDistance);instruction=result.instruction
        if(result.remaining<35){instruction=next.return?'Arribada al local':'Arribada a la parada';icon='◎';meters=formatDistance(result.remaining)}
        speakInstruction({...result,instruction},leg.id)
      }
    }else{instruction='Segueix la ruta marcada al mapa';warning=true}
  }
  $('#nav-status').textContent=!next?'No hi ha parades pendents':next.arrived?(waitingHere?'Espera fins a les '+etaClock(targetLeg.eta):'A la parada'):!t.start?'Previsualització de ruta · inicia el trajecte':watch===null?'Previsualització · activa el GPS':!fix?'Previsualització · esperant GPS':!r?'Calculant la ruta amb trànsit…':(mapMatch?.offRoute||navResult?.offRoute)?'Desviació detectada · recalculant…':next.return?'Tornada al local · ruta actualitzada':'GPS ± '+Math.round(fix.accuracy)+' m · '+todo.filter(s=>!s.return).length+' parades pendents'
  $('#maneuver-icon').textContent=icon
  $('#maneuver-distance').textContent=meters
  $('#maneuver-instruction').textContent=instruction
  $('#nav-guidance').classList.toggle('warning',warning)
  if(next){
    const remaining=estimate?.meters??fallbackLeg?.meters
    const eta=estimatedAt?'Arribada prevista '+etaClock(estimatedAt):'Esperant el càlcul de ruta'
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
  $('#nav-fullscreen').innerHTML=expanded?'× <span>Surt</span>':'⛶ <span>Pantalla completa</span>'
  $('#nav-fullscreen').setAttribute('aria-label',expanded?'Surt de la pantalla completa':'Pantalla completa')
  if(state&&tab==='route')renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,state.route,baseAddress))
  setTimeout(()=>{if(map&&tab==='route'&&navView!=='steps'){google.maps.event.trigger(map,'resize');cameraReset=true;signature=null;draw()}},100)
}
let fullscreenHistory=false,nativeWasExpanded=false
function exitExpanded(fromHistory=false){
  if(!isExpanded())return
  navCard.classList.remove('nav-expanded')
  if(document.fullscreenElement===navCard)document.exitFullscreen?.().catch(()=>{})
  if(fullscreenHistory){fullscreenHistory=false;if(!fromHistory&&history.state?.transportNavigation)history.back()}
  refreshExpanded()
}
function selectNavigationView(view){
  navView=view;voice=false;window.speechSynthesis?.cancel()
  manualMapView=false;followGPS=view==='drive';if(view==='drive')headingUp=true
  cameraReset=true;signature=null;stopMapAnimation()
  render()
  if(view!=='steps'&&map){google.maps.event.trigger(map,'resize');draw()}
}
function backToRoute(fromHistory=false){
  selectNavigationView('map')
  exitExpanded(fromHistory)
  // GPS continues to be shared even when the driver goes back to the route list.
  setTimeout(()=>{if(!isExpanded()&&map){google.maps.event.trigger(map,'resize');signature=null;draw()}},140)
}
async function openExpanded(){
  if(isExpanded())return
  if(!local&&navView!=='steps'){selectNavigationView('drive')}
  try{
    if(!navCard.requestFullscreen)throw Error('Pantalla completa no disponible')
    await navCard.requestFullscreen()
  }catch{
    navCard.classList.add('nav-expanded')
    if(!history.state?.transportNavigation){history.pushState({...history.state,transportNavigation:true},'');fullscreenHistory=true}
  }
  refreshExpanded()
}
async function toggleExpanded(){if(isExpanded()){backToRoute();return}await openExpanded()}
document.addEventListener('fullscreenchange',()=>{
  const native=document.fullscreenElement===navCard
  if(nativeWasExpanded&&!native&&!navCard.classList.contains('nav-expanded')&&state&&!local){
    nativeWasExpanded=false
    if(navView!=='map')selectNavigationView('map')
  }
  nativeWasExpanded=native;refreshExpanded()
})
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&isExpanded())backToRoute()})
window.addEventListener('popstate',()=>{if(fullscreenHistory&&!history.state?.transportNavigation){fullscreenHistory=false;backToRoute(true)}})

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
  for(const [i,s] of visiblePlaces.entries()){
    const p=pointForPlace(s),m=placeMarkers.get(s.id)
    if(!p){if(m){m.setMap(null);placeMarkers.delete(s.id)};continue}
    bounds.extend(p)
    const label={text:String(i+1),fontWeight:'800',fontSize:i>=99?'11px':'14px',color:'#2d1f0c'}
    if(m){m.setPosition(p);m.setTitle(s.name);m.setLabel(label);continue}
    const marker=new google.maps.Marker({map:placesMap,position:p,title:s.name,label,zIndex:100+i,icon:{path:google.maps.SymbolPath.CIRCLE,scale:17,fillColor:'#FF9200',fillOpacity:1,strokeColor:'#502d00',strokeWeight:3}})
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
  const position=pointForPlace(s)
  const nearby=visiblePlaces.filter(other=>{const p=pointForPlace(other);return p&&position&&Math.abs(p.lat-position.lat)<.00008&&Math.abs(p.lng-position.lng)<.0001})
  placeInfo.setContent(nearby.map(other=>'<div class="place-popup"><strong>'+esc(other.name)+'</strong><div>'+esc(other.address)+'</div></div>').join(''))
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

let map,van,accuracyCircle,line,activeCasing,activeLine,pins=[],loading=false,signature,followed=false
let mapFrame=0,displayPoint=null,displayCourse=null,displayOffset=null,displayPathKey='',cameraKey='',lastRouteDraw=''
const orange='#FF9200',orangeEdge='#804900'
function stopMapAnimation(){if(mapFrame)cancelAnimationFrame(mapFrame);mapFrame=0;cameraKey='';displayPoint=null;displayCourse=null;displayOffset=null;displayPathKey=''}
function draw(){
  if(!state||tab!=='route'||(!local&&navView==='steps')){stopMapAnimation();return}
  if(!ensureMaps())return
  if(!map){
    $('#map').className='loaded'
    map=new google.maps.Map($('#map'),{center:{lat:41.38,lng:2.16},zoom:12,renderingType:google.maps.RenderingType?.VECTOR||'VECTOR',isFractionalZoomEnabled:true,streetViewControl:false,mapTypeControl:false,fullscreenControl:false,rotateControl:false,tiltInteractionEnabled:false,headingInteractionEnabled:false,gestureHandling:'greedy',styles:[{featureType:'poi.business',elementType:'labels',stylers:[{visibility:'off'}]}]})
    new google.maps.TrafficLayer().setMap(map)
    accuracyCircle=new google.maps.Circle({map,visible:false,clickable:false,strokeColor:orangeEdge,strokeOpacity:.25,strokeWeight:1,fillColor:orange,fillOpacity:.13})
    van=new google.maps.Marker({map,title:'Furgoneta',visible:false,zIndex:1000,icon:{path:'M 0,-12 L 9,10 L 0,5 L -9,10 Z',scale:1.55,rotation:0,fillColor:orange,fillOpacity:1,strokeColor:'#482d00',strokeWeight:2}})
    map.addListener('dragstart',()=>{
      if(!local&&watch!==null){followGPS=false;manualMapView=true;stopMapAnimation();renderNavigation(routeMatches(state.trip,state.route)?state.route:null,navigationStops(state.trip,state.route,baseAddress))}
    })
    map.addListener('renderingtype_changed',()=>{cameraReset=true;if(state)draw()})
  }
  const r=routeMatches(state.trip,state.route)?state.route:null
  const p=livePosition()||(!local?null:state.trip.position)
  const drive=!local&&navView==='drive'
  const follow=!local&&followGPS&&!!p
  const vector=map.getRenderingType?.()==='VECTOR'
  $('#orientation').hidden=!drive||!vector
  $('#map-controls').hidden=local||!!state.trip.end
  van.setVisible(!!p);accuracyCircle.setVisible(!!p&&(!follow||!mapMatch?.confident))
  if(p){
    accuracyCircle.setCenter({lat:p.lat,lng:p.lng})
    accuracyCircle.setRadius(Math.max(5,p.accuracy||15))
    van.setOpacity(Date.now()-p.at>30000?.45:1)
  }else stopMapAnimation()
  const newMode=follow!==followed;followed=follow
  const key=JSON.stringify([r?.generatedAt,r?.line,r?.legs.map(l=>l.id),!!p,local,follow,navView])
  if(key!==signature){
    signature=key
    pins.forEach(m=>m.setMap(null));pins=[];line?.setMap(null);line=null
    activeCasing?.setMap(null);activeLine?.setMap(null);activeCasing=activeLine=null;lastRouteDraw=''
    if(r?.line){
      const path=decodePolyline(r.line)
      // The route overview stays visible; the currently navigated leg has its own high-contrast casing.
      line=new google.maps.Polyline({map,path,strokeColor:follow&&mapPath?.total?'#a69882':orange,strokeOpacity:follow&&mapPath?.total ? .68 : 1,strokeWeight:follow&&mapPath?.total?5:7,zIndex:1})
      if(follow&&mapPath?.total){
        activeCasing=new google.maps.Polyline({map,path:mapPath.points,strokeColor:orangeEdge,strokeOpacity:.95,strokeWeight:11,zIndex:5})
        activeLine=new google.maps.Polyline({map,path:mapPath.points,strokeColor:orange,strokeOpacity:1,strokeWeight:7,zIndex:6})
      }
      pins=r.legs.map((l,i)=>new google.maps.Marker({map,position:{lat:l.lat,lng:l.lng},label:{text:l.id===RETURN_ID?'L':String(i+1),color:l.id===RETURN_ID?'#fff':'#302008',fontWeight:'800',fontSize:i===0?'15px':'12px'},title:l.id===RETURN_ID?'Tornada al local':state.trip.stops.find(s=>s.id===l.id)?.name,icon:{path:google.maps.SymbolPath.CIRCLE,scale:i===0?17:12,fillColor:l.id===RETURN_ID?'#59372a':orange,fillOpacity:1,strokeColor:i===0?'#693b00':'#fff',strokeWeight:i===0?3:2},zIndex:100-i}))
    }
    if(drive&&!p&&!manualMapView&&followGPS)previewCamera(r,vector)
    else fitOverview(p,r,follow)
  }else if(newMode&&!follow)fitOverview(p,r,false)
  if(activeLine&&mapPath){
    // Position comes from leg geometry, not directions. Avoid cutting the route when uncertain.
    const drawKey=mapPathKey+':'+(mapMatch?.confident?Math.floor(mapMatch.offset/4):'full')
    if(drawKey!==lastRouteDraw){
      lastRouteDraw=drawKey
      const path=remainingPath(mapPath,mapMatch?.confident?mapMatch:null)
      activeLine.setPath(path);activeCasing.setPath(path)
    }
  }
  if(p)animateVehicle(p,follow,vector,newMode,drive)
}
function previewCamera(r,vector){
  const first=mapPath?.segments[0]||buildPath(decodePolyline(r?.line||'')).segments[0]
  if(!first){fitOverview(null,r,false);return}
  const camera=vector?first.heading:0
  const center=pointAhead(first.a,first.heading,40)
  if(map.moveCamera)map.moveCamera({center,zoom:18.5,heading:camera,tilt:vector?58:0})
  else{map.setCenter(center);map.setZoom(18)}
}
function animateVehicle(p,follow,vector,newMode,drive){
  const matched=follow&&mapMatch?.confident&&mapMatch.point
  const target=matched?mapMatch.point:{lat:p.lat,lng:p.lng}
  const targetOffset=matched?mapMatch.offset:null
  const heading=Number.isFinite(p.heading)?p.heading:matched?mapMatch.heading:displayCourse??mapPath?.segments[0]?.heading??0
  const course=Number.isFinite(heading)?heading:displayCourse??0
  const zoom=drive?Math.max(16.4,adaptiveZoom(p.speed||0)+.2):17
  const cameraHeading=follow&&drive&&vector&&headingUp?course:0
  const key=[p.at,mapPathKey,target.lat,target.lng,follow,vector,headingUp,isExpanded(),drive].join(':')
  if(key===cameraKey&&!cameraReset&&!newMode)return
  cameraKey=key
  if(mapFrame)cancelAnimationFrame(mapFrame)
  const start=displayPoint||target,fromHeading=displayCourse??course,fromCamera=map.getHeading?.()||0,fromZoom=map.getZoom()||zoom
  const samePath=matched&&displayPathKey===mapPathKey&&displayOffset!==null&&Math.abs(targetOffset-displayOffset)<150
  const fromOffset=displayOffset
  const jump=Math.hypot((start.lat-target.lat)*111000,(start.lng-target.lng)*83000)>130
  const immediate=cameraReset||newMode||jump||!displayPoint
  cameraReset=false
  const started=performance.now(),duration=immediate?0:450
  function frame(t){
    const f=duration?Math.min(1,(t-started)/duration):1,q=1-(1-f)**2
    displayPoint=samePath?pathPointAt(mapPath,fromOffset+(targetOffset-fromOffset)*q):{lat:start.lat+(target.lat-start.lat)*q,lng:start.lng+(target.lng-start.lng)*q}
    displayCourse=blendHeading(fromHeading,course,q)
    displayOffset=samePath?fromOffset+(targetOffset-fromOffset)*q:f===1?targetOffset:null
    displayPathKey=matched?mapPathKey:''
    if(follow){
      // Center the camera slightly ahead of the vehicle. No dead reckoning: only animate confirmed fixes.
      const camera=drive&&vector&&headingUp?blendHeading(fromCamera,cameraHeading,q):0
      const meters=drive&&headingUp&&vector?Math.min(130,42+(p.speed||0)*2.5):0
      const center=pointAhead(displayPoint,camera,meters)
      const options={center,zoom:immediate?zoom:fromZoom+(zoom-fromZoom)*q,heading:camera,tilt:drive&&vector&&headingUp?55:0}
      if(map.moveCamera)map.moveCamera(options);else {map.setCenter(center);map.setZoom(zoom)}
    }
    van.setPosition(displayPoint)
    van.setIcon({...van.getIcon(),rotation:displayCourse-(map.getHeading?.()||0)})
    mapFrame=f<1?requestAnimationFrame(frame):0
  }
  frame(started)
}
function fitOverview(p,r,follow){
  if(follow||(!local&&manualMapView))return
  map.setHeading?.(0);map.setTilt?.(0)
  const bounds=new google.maps.LatLngBounds()
  if(p)bounds.extend({lat:p.lat,lng:p.lng})
  if(r?.line){
    decodePolyline(r.line).forEach(x=>bounds.extend(x))
    if(!bounds.isEmpty())map.fitBounds(bounds,46)
  }else if(p){map.setCenter({lat:p.lat,lng:p.lng});map.setZoom(15)}
}

// Statistics: always fetch all authorized history pages, independent of the 50-row history view.
let statsBusy=null,statsData=null,statsFetchedAt=0,statsError=''
const statsNum=(n,d=0)=>Number(n||0).toLocaleString('ca-ES',{maximumFractionDigits:d})
const statsKm=m=>statsNum(m/1000,1)+' km'
const statsTime=ms=>duration(ms)
function selectedStats(){
  const from=$('#stats-from').value,to=$('#stats-to').value
  if(from&&to&&from>to)throw Error('La data inicial ha de ser anterior a la final')
  return summarizeStatistics(statsData||[],from,to)
}
function renderStats(){
  const status=$('#stats-status')
  if(!statsData){$('#stats-content').hidden=true;$('#stats-export').disabled=!!statsBusy;status.textContent=statsError||'Carregant l’historial complet…';return}
  let s
  try{s=selectedStats()}catch(e){status.textContent=e.message;$('#stats-content').hidden=true;$('#stats-export').disabled=true;return}
  $('#stats-content').hidden=false
  $('#stats-export').disabled=!!statsBusy
  status.textContent=statsError?'No s’ha pogut actualitzar · es mostra la darrera consulta.':statsBusy?'Actualitzant…':s.trips.length+' trajectes tancats · '+(s.from||'Tot l’historial')+(s.to?' fins a '+s.to:'')+' · Actualitzat '+clock(statsFetchedAt)
  const metrics=[['Trajectes',statsNum(s.trips.length)],['Quilòmetres recorreguts',statsKm(s.meters)],['Temps total',statsTime(s.elapsed)],['Mitjana km / trajecte',s.trips.length?statsKm(s.meanMeters):'—'],['Mitjana temps / trajecte',s.durationCount?statsTime(s.meanElapsed):'—'],['Parades completades',statsNum(s.visits)],['Clients / adreces',statsNum(s.customers.length)],['Tornades confirmades',statsNum(s.returns)]]
  html('#stats-metrics',metrics.map(([label,value])=>'<article><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong></article>').join(''))
  const max=Math.max(1,...s.monthly.map(m=>m.meters))
  html('#stats-months',s.monthly.length?'<table class="stats-table"><thead><tr><th>Mes</th><th>Rutes</th><th>Km</th><th>Temps</th></tr></thead><tbody>'+s.monthly.map(m=>'<tr><td>'+esc(m.month)+'</td><td>'+m.trips+'</td><td><div class="stat-bar"><span style="width:'+Math.max(0,Math.min(100,m.meters/max*100))+'%"></span><b>'+esc(statsKm(m.meters))+'</b></div></td><td>'+esc(statsTime(m.elapsed))+'</td></tr>').join('')+'</tbody></table>':'<p class="empty">Sense trajectes en aquest període.</p>')
  html('#stats-services',Object.entries(s.tasks).map(([k,v])=>'<div class="stat-service"><span>'+esc(taskName(k))+'</span><strong>'+v+'</strong><div><i style="width:'+(s.visits?v/s.visits*100:0)+'%"></i></div></div>').join(''))
  $('#stats-client-count').textContent=s.customers.length+' clients / adreces'
  html('#stats-customers',s.customers.length?'<table class="stats-table"><thead><tr><th>Client / lloc</th><th>Visites</th><th>Lliuraments</th><th>Recollides</th><th>Altres</th><th>Última visita</th></tr></thead><tbody>'+s.customers.map(c=>'<tr><td><strong>'+esc(c.name)+'</strong><span class="stats-address">'+esc(c.address)+'</span></td><td><strong class="visit-count">'+c.visits+'</strong></td><td>'+c.delivery+'</td><td>'+c.pickup+'</td><td>'+(c.other+c.unknown)+'</td><td>'+esc(localDay(c.lastVisit)||'—')+'</td></tr>').join('')+'</tbody></table>':'<p class="empty">Encara no hi ha clients en aquest període.</p>')
}
async function loadStats(force=false){
  if(statsBusy)return statsBusy
  if(!force&&statsData&&Date.now()-statsFetchedAt<30000)return statsData
  statsError=''
  statsBusy=fetchStatistics(cursor=>api('statistics',cursor))
  renderStats()
  try{statsData=await statsBusy;statsFetchedAt=Date.now();return statsData}
  catch(e){statsError=translate(e.message);statsFetchedAt=Date.now();if(force)throw e;return null}
  finally{statsBusy=null;renderStats()}
}
async function exportStatistics(){
  try{
    await loadStats(true)
    if(!statsData)throw Error('No s’ha pogut carregar l’historial')
    const s=selectedStats(),file=makeXlsx(statisticsSheets(s))
    const url=URL.createObjectURL(new Blob([file],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}))
    const a=document.createElement('a');a.href=url;a.download='Transport_estadistiques_'+(s.from||'inici')+'_'+(s.to||localDay(Date.now()))+'.xlsx'
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000)
  }catch(e){notify(e.message)}
}
$('#stats-from').onchange=$('#stats-to').onchange=renderStats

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
