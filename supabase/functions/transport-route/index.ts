import { plan } from "./plan.js";
import { localTimestamp } from "./schedule.js";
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
  if(!res.ok) throw Object.assign(new Error("Operació de base de dades rebutjada"),{status:res.status});
  return res.json();
}
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(req.method!=="POST")return json({error:"Mètode no vàlid"},405);
  const auth=req.headers.get("Authorization");
  if(!auth?.startsWith("Bearer "))return json({error:"Inicia sessió"},401);
  const input=await req.json().catch(()=>({}));
  if(input.action==="config"){
    try{
      await rpc("transport_state",anon,auth,{});
      return json({maps:Deno.env.get("TRANSPORT_MAPS_KEY")||"",baseAddress:Deno.env.get("TRANSPORT_BASE_ADDRESS")||""});
    }catch{return json({error:"Accés no autoritzat"},403);}
  }
  let claim:any;
  try {
    // The RPC checks auth.uid() against Transport membership and atomically claims the calculation.
    claim=await rpc("transport_claim_route",anon,auth,{});
  }catch(e){return json({error:"Ruta no autoritzada"},(e as any).status===401?401:403);}
  if(!claim)return json({skipped:true});
  const p=claim.trip.position;
  const base=Deno.env.get("TRANSPORT_BASE_ADDRESS");
  const key=Deno.env.get("TRANSPORT_ROUTES_KEY");
  const lastCompleted=claim.trip.stops.filter((s:any)=>s.done).sort((a:any,b:any)=>b.done-a.done)[0];
  const estimatedOrigin=lastCompleted?.address||base;
  const start=p&&Date.now()-p.at<90000?{location:{latLng:{latitude:p.lat,longitude:p.lng}}}:estimatedOrigin?{address:estimatedOrigin}:null;
  let result=null, message="";
  if(!key)message="Cal configurar Routes API";
  else if(!base)message="Cal configurar TRANSPORT_BASE_ADDRESS per calcular la tornada";
  else if(claim.stops.length>25)message="Màxim de 25 parades pendents més la tornada al local";
  else if(!start)message="Esperant el GPS o l’adreça del local";
  else {
    try {
      const planned=!claim.trip.start&&typeof claim.trip.plannedStart==="string"?claim.trip.plannedStart.split("T"):null;
      const departure=planned?Math.max(Date.now(),localTimestamp(planned[0],planned[1])||0):Date.now();
      result=await plan(start,claim.stops,key,fetch,departure,base);
      message=result.conflicts?`Atenció: ${result.conflicts} parada(es) no encaixen dins l’horari previst. Revisa-les.`:result.partial?"Comparació parcial de destinacions":"";
    }catch{message="Sense ruta · revisa les adreces i la clau de Routes";}
  }
  try{
    await rpc("transport_route_result",service,"Bearer "+service,{token:claim.claim,result,message});
    return json({ok:true});
  }catch{return json({error:"No s’ha pogut desar la ruta"},503);}
});
