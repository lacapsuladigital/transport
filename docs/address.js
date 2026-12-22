export const addressKeys=['via','street','number','postalCode','city']
const clean=s=>String(s??'').trim()
export function formatAddress(values){
  const [via,street,number,postalCode,city]=addressKeys.map(k=>clean(values[k]))
  if(![via,street,number,city].every(Boolean)||!/^\d{5}$/.test(postalCode))return ''
  return `${via} ${street}, ${number}, ${postalCode} ${city}, España`
}
// Older records stay untouched. Recover only clearly recognisable components for editing.
export function addressFields(record){
  const blank=Object.fromEntries(addressKeys.map(k=>[k,'']))
  if(!record)return {fields:blank,legacy:''}
  if(addressKeys.some(k=>clean(record[k]))){
    return {fields:Object.fromEntries(addressKeys.map(k=>[k,clean(record[k])])),legacy:''}
  }
  const original=clean(record.address)
  if(!original)return {fields:blank,legacy:''}
  let source=original.replace(/,\s*(España|Spain)$/i,'').trim()
  const parts=source.split(',').map(clean).filter(Boolean)
  const tail=parts.at(-1)||''
  if(parts.length>=2){
    const postcode=tail.match(/^(\d{5})\s+(.+)$/)
    if(postcode){blank.postalCode=postcode[1];blank.city=postcode[2];parts.pop()}
    else if(!/^\d/.test(tail)){blank.city=tail;parts.pop()}
    if(!blank.postalCode&&parts.length>=2&&/^\d{5}$/.test(parts.at(-1)))blank.postalCode=parts.pop()
  }
  if(parts.length>=2&&/^(?:\d+[\w\s/-]*|s\/?n)$/i.test(parts.at(-1)))blank.number=parts.pop()
  let road=parts.join(', ')
  if(!blank.number){
    const m=road.match(/^(.+?)\s+(\d+[a-zA-Z]?(?:[-/]\d+[a-zA-Z]?)?|s\/?n)$/i)
    if(m){road=m[1];blank.number=m[2]}
  }
  const m=road.match(/^(Polígono industrial|Polígon industrial|Carrer|Calle|Avinguda|Avenida|Passeig|Paseo|Plaça|Plaza|Ronda|Carretera|Camí|Camino|Passatge|Pasaje|Rambla|Travessera|Travesía|Via|Vía)\s+(.+)$/i)
  if(m){blank.via=m[1];blank.street=m[2]}else blank.street=road
  return {fields:blank,legacy:original}
}
