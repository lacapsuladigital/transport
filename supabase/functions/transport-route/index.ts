import { plan } from "./plan.js";
// The only Google server key is stored in Supabase Edge Function secrets.
const url = Deno.env.get("SUPABASE_URL")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const origin = Deno.env.get("TRANSPORT_WEB_ORIGIN") || "https://lacapsuladigital.github.io";
const cors = {
  "Access-Control-Allow-Origin": origin, "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
};
const json = (body: unknown, status=200) => new Response(JSON.stringify(body),{status,headers:cors});
async function rpc(name: string, key: string, auth: string, payload: unknown) {
  const res = await fetch(url+"/rest/v1/rpc/"+name,{
    method:"POST",headers:{apikey:key,Authorization:auth,"Content-Type":"application/json"},
    body:JSON.stringify(payload),signal:AbortSignal.timeout(10000),
  });
  if(!res.ok) throw Object.assign(new Error("Operación de base de datos rechazada"),{status:res.status});
  return res.json();
}
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(req.method!=="POST")return json({error:"Método inválido"},405);
  const auth=req.headers.get("Authorization");
  if(!auth?.startsWith("Bearer "))return json({error:"Inicia sesión"},401);
  const input=await req.json().catch(()=>({}));
  if(input.action==="config"){
    try{
      await rpc("transport_state",anon,auth,{});
      return json({maps:Deno.env.get("TRANSPORT_MAPS_KEY")||""});
    }catch{return json({error:"Acceso no autorizado"},403);}
  }
  let claim:any;
  try {
    // The RPC checks auth.uid() against Transport membership and atomically claims the calculation.
    claim=await rpc("transport_claim_route",anon,auth,{});
  }catch(e){return json({error:"Ruta no autorizada"},(e as any).status===401?401:403);}
  if(!claim)return json({skipped:true});
  const p=claim.trip.position;
  const base=Deno.env.get("TRANSPORT_BASE_ADDRESS");
  const key=Deno.env.get("TRANSPORT_ROUTES_KEY");
  const start=p&&Date.now()-p.at<90000?{location:{latLng:{latitude:p.lat,longitude:p.lng}}}:!claim.trip.start&&base?{address:base}:null;
  let result=null, message="";
  if(!key)message="Falta configurar Routes API";
  else if(!start)message="Esperando GPS o dirección del local";
  else {
    try {
      result=await plan(start,claim.stops,key);
      message=result.partial?"Comparación parcial de destinos":"";
    }catch{message="Sin ruta · revisa las direcciones y la clave de Routes";}
  }
  try{
    await rpc("transport_route_result",service,"Bearer "+service,{token:claim.claim,result,message});
    return json({ok:true});
  }catch{return json({error:"No se pudo guardar la ruta"},503);}
});
