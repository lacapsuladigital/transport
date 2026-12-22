export function effectiveMode(role,preferred,narrow=false) {
  if(role==='team')return ['local','driver'].includes(preferred)?preferred:narrow?'driver':'local'
  return role==='driver'?'driver':'local'
}
