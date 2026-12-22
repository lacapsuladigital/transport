// Minimal standards-compliant OOXML workbook; generated offline without services/CDNs.
// Inline strings prevent customer names from being interpreted as Excel formulas.
const utf8=new TextEncoder()
const xml=s=>String(s??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&apos;")
const declaration='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const mainNS='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNS='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageNS='http://schemas.openxmlformats.org/package/2006/relationships'
function column(i){let s='';for(i++;i;i=Math.floor((i-1)/26))s=String.fromCharCode(65+(i-1)%26)+s;return s}
function sheetXML(rows){
  const width=Math.max(1,...rows.slice(0,1).map(r=>r.length))
  const widths=Array.from({length:width},(_,i)=>Math.min(58,Math.max(14,...rows.slice(0,200).map(r=>String(r[i]??'').length+2))))
  const cells=rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>{
    if(v===null||v===undefined)return ''
    const ref=column(j)+(i+1),style=i===0?' s="1"':''
    return typeof v==='number'&&Number.isFinite(v)?'<c r="'+ref+'"'+style+'><v>'+v+'</v></c>':'<c r="'+ref+'" t="inlineStr"'+style+'><is><t xml:space="preserve">'+xml(v)+'</t></is></c>'
  }).join('')+'</row>').join('')
  return declaration+'<worksheet xmlns="'+mainNS+'"><dimension ref="A1:'+column(width-1)+Math.max(1,rows.length)+'"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>'+widths.map((w,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>').join('')+'</cols><sheetData>'+cells+'</sheetData>'+(rows.length>1?'<autoFilter ref="A1:'+column(width-1)+rows.length+'"/>':'')+'</worksheet>'
}
const styles=declaration+'<styleSheet xmlns="'+mainNS+'"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF2C1B00"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFF9200"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0})
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0}
function header(size,entries){const arr=new Uint8Array(size),v=new DataView(arr.buffer);for(const [at,n,bits] of entries)bits===16?v.setUint16(at,n,true):v.setUint32(at,n,true);return arr}
function zip(files){
  const locals=[],central=[];let offset=0,centralSize=0
  for(const [name,value] of files){
    const n=utf8.encode(name),data=utf8.encode(value),crc=crc32(data)
    if(data.length>0xffffffff||offset>0xffffffff)throw Error('Fitxer massa gran')
    const h=header(30,[[0,0x04034b50],[4,20,16],[6,0x800,16],[12,33,16],[14,crc],[18,data.length],[22,data.length],[26,n.length,16]])
    const c=header(46,[[0,0x02014b50],[4,20,16],[6,20,16],[8,0x800,16],[14,33,16],[16,crc],[20,data.length],[24,data.length],[28,n.length,16],[42,offset]])
    locals.push(h,n,data);central.push(c,n);offset+=h.length+n.length+data.length;centralSize+=c.length+n.length
  }
  const end=header(22,[[0,0x06054b50],[8,files.length,16],[10,files.length,16],[12,centralSize],[16,offset]])
  const out=new Uint8Array(offset+centralSize+end.length);let at=0
  for(const b of [...locals,...central,end]){out.set(b,at);at+=b.length}
  return out
}
export function makeXlsx(sheets){
  if(!sheets.length)throw Error('Sense fulls')
  const files=[
    ['[Content_Types].xml',declaration+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+sheets.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')+'</Types>'],
    ['_rels/.rels',declaration+'<Relationships xmlns="'+packageNS+'"><Relationship Id="rId1" Type="'+relNS+'/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml',declaration+'<workbook xmlns="'+mainNS+'" xmlns:r="'+relNS+'"><bookViews><workbookView/></bookViews><sheets>'+sheets.map((s,i)=>'<sheet name="'+xml(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels',declaration+'<Relationships xmlns="'+packageNS+'">'+sheets.map((_,i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+relNS+'/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join('')+'<Relationship Id="styles" Type="'+relNS+'/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml',styles],
    ...sheets.map((s,i)=>['xl/worksheets/sheet'+(i+1)+'.xml',sheetXML(s.rows)])
  ]
  return zip(files)
}
