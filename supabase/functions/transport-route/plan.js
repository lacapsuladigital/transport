const coordinate=location=>location?.latLng?{lat:location.latLng.latitude,lng:location.latLng.longitude}:null;
// Google only optimizes intermediate waypoints. Compare candidate endpoints too.
export async function plan(origin, stops, key, request = fetch) {
  const candidates = stops.length <= 6 ? stops : [stops.at(-1)]
  const results = await Promise.allSettled(candidates.map(async end => {
    const middle = stops.filter(s => s !== end)
    const point = ({address}) => ({address})
    const res = await request('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method:'POST', signal:AbortSignal.timeout(12000),
      headers:{'Content-Type':'application/json','X-Goog-Api-Key':key,
        'X-Goog-FieldMask':'routes.duration,routes.distanceMeters,routes.legs.duration,routes.legs.distanceMeters,routes.legs.endLocation,routes.legs.steps.distanceMeters,routes.legs.steps.polyline.encodedPolyline,routes.legs.steps.navigationInstruction,routes.legs.steps.startLocation,routes.legs.steps.endLocation,routes.polyline.encodedPolyline,routes.optimizedIntermediateWaypointIndex'},
      body:JSON.stringify({origin,destination:point(end),intermediates:middle.map(point),
        travelMode:'DRIVE',routingPreference:'TRAFFIC_AWARE',optimizeWaypointOrder:middle.length>1,regionCode:'ES',languageCode:'ca',polylineQuality:'HIGH_QUALITY'})
    })
    if (!res.ok) throw Error('Google Routes HTTP '+res.status)
    const [r] = (await res.json()).routes || []
    const order = middle.length>1 ? r.optimizedIntermediateWaypointIndex.map(i=>middle[i]) : middle
    order.push(end)
    if (r.legs.length!==order.length) throw Error('Tramos incompletos')
    let time = Date.now()
    const legs = r.legs.map((leg,i)=>{
      time += parseFloat(leg.duration||0)*1000
      const {latitude:lat,longitude:lng}=leg.endLocation.latLng
      return {id:order[i].id,eta:time,lat,lng,meters:leg.distanceMeters||0,
        seconds:parseFloat(leg.duration||0),steps:(leg.steps||[]).map(step=>({
          meters:step.distanceMeters||0,line:step.polyline?.encodedPolyline||'',
          start:coordinate(step.startLocation),end:coordinate(step.endLocation),
          instruction:step.navigationInstruction?.instructions||'',
          maneuver:step.navigationInstruction?.maneuver||'STRAIGHT'
        }))}
    })
    return {legs, seconds:parseFloat(r.duration||0),meters:r.distanceMeters||0,line:r.polyline.encodedPolyline,generatedAt:Date.now()}
  }))
  const valid = results.filter(x=>x.status==='fulfilled').map(x=>x.value)
  if (!valid.length) throw results[0].reason
  return {...valid.sort((a,b)=>a.seconds-b.seconds||a.meters-b.meters)[0],partial:valid.length<candidates.length}
}

export function distance(a,b) {
  const rad=Math.PI/180
  const h=Math.sin((a.lat-b.lat)*rad/2)**2+
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2
  return 12742000*Math.asin(Math.min(1,Math.sqrt(h)))
}
