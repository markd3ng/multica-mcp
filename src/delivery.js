// Stateless signed query references. No stored upstream data.
export const formats=Object.freeze(["json","md","txt","tsv"]);
export const deliveries=Object.freeze(["inline","reference"]);
export const MAX_BYTES=524288, TTL_SECONDS=900;
const enc=new TextEncoder(),dec=new TextDecoder("utf-8",{fatal:true});
const b64=b=>btoa(String.fromCharCode(...b)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
function unb64(s){
 if(!/^[A-Za-z0-9_-]+$/.test(s)||s.length%4===1)throw Error("invalid_reference");
 const b=Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")),x=>x.charCodeAt(0));
 if(b64(b)!==s)throw Error("invalid_reference");return b;
}
const scope=(e,p)=>enc.encode(JSON.stringify(["multica-reference-v1",e.MULTICA_WORKSPACE_ID,e.MULTICA_PROJECT_ID,e.MULTICA_PAT,p]));
const key=e=>crypto.subtle.importKey("raw",enc.encode(e.MCP_ACCESS_TOKEN),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
export const referencePattern=/^\/api\/v1\/resources\/([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{43})\.(json|md|txt|tsv)$/;
export async function issueReference(path,query,format,env,now=Math.floor(Date.now()/1000)){
 const p=b64(enc.encode(JSON.stringify({v:1,path,query,format,exp:now+TTL_SECONDS,nonce:b64(crypto.getRandomValues(new Uint8Array(12)))})));
 if(p.length>2048)throw Error("invalid_reference");
 const sig=b64(new Uint8Array(await crypto.subtle.sign("HMAC",await key(env),scope(env,p))));
 return {path:"/api/v1/resources/"+p+"."+sig+"."+format,expires_at:new Date((now+TTL_SECONDS)*1000).toISOString()};
}
export async function readReference(path,env,now=Math.floor(Date.now()/1000)){
 try{
  const m=referencePattern.exec(path);if(!m)throw Error("invalid_reference");
  const [,p,sig,ext]=m;
  if(!await crypto.subtle.verify("HMAC",await key(env),unb64(sig),scope(env,p)))throw Error("invalid_reference");
  const r=JSON.parse(dec.decode(unb64(p)));
  if(r.v!==1||!Number.isSafeInteger(r.exp)||r.exp>now+TTL_SECONDS||typeof r.path!=="string"||!r.path.startsWith("/api/v1/")||r.path.startsWith("/api/v1/resources/")||/[?#\\]/.test(r.path)||typeof r.query!=="string"||r.query.length>1200||r.format!==ext||!formats.includes(r.format)||typeof r.nonce!=="string")throw Error("invalid_reference");
  if(r.exp<=now)throw Error("expired_reference");return r;
 }catch(e){throw Error(e?.message==="expired_reference"?"expired_reference":"invalid_reference");}
}
const scalar=v=>{
 if(v===undefined)return "\\M";if(v===null)return "\\N";
 if(typeof v==="object")v=JSON.stringify(v);
 if(typeof v!=="string")return String(v);
 return v.replaceAll("\\","\\\\").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,c=>c==="\n"?"\\n":c==="\r"?"\\r":c==="\t"?"\\t":"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
};
const md=v=>scalar(v).replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"})[c]).replace(/[\\|\x60*_~\[\]!]/g,c=>"\\"+c);
const tsv=v=>{const s=scalar(v);return typeof v==="string"&&/^\s*[=+\-@]/.test(s)?"'"+s:s;};
const record=v=>v&&typeof v==="object"&&!Array.isArray(v);
function rowsAndMeta(data){
 if(Array.isArray(data))return {rows:data,meta:{}};
 if(record(data)&&Array.isArray(data.items)){const {items,...meta}=data;return {rows:items,meta};}
 if(record(data)&&Array.isArray(data.tasks)){const {tasks,...meta}=data;return {rows:tasks,meta:{collection:"tasks",...meta}};}
 return {rows:data===null?[]:[data],meta:data===null?{data:null}:{}};
}
export function serialize(body,format,preferred=[]){
 if(format==="json")return JSON.stringify(body);
 const {rows,meta}=rowsAndMeta(body.data);
 const normalized=rows.map(r=>record(r)?r:{value:r});
 const all=[...new Set(normalized.flatMap(r=>Object.keys(r)))];
 const columns=[...preferred.filter(k=>all.includes(k)),...all.filter(k=>!preferred.includes(k))];
 // Upstream metadata is namespaced so it cannot override observation metadata.
 const pairs=[...Object.entries({source:body.source,observed_at:body.observed_at,view:body.view,returned_rows:rows.length}),...Object.entries(meta).map(([k,v])=>["data."+k,v])];
 if(format==="tsv"){
  const header=pairs.map(([k,v])=>"# "+tsv(k)+"\t"+tsv(v));
  // Bound sparse table expansion before creating a potentially huge matrix.
  if(columns.length*normalized.length>MAX_BYTES/2)throw Error("response_too_large");
  return [...header,...(columns.length?[columns.map(tsv).join("\t"),...normalized.map(r=>columns.map(k=>tsv(Object.hasOwn(r,k)?r[k]:undefined)).join("\t"))]:[])].join("\n")+"\n";
 }
 if(format==="txt")return [...pairs.map(([k,v])=>scalar(k)+": "+scalar(v)),...normalized.flatMap((r,i)=>["","[record "+(i+1)+"]",...Object.entries(r).map(([k,v])=>scalar(k)+": "+scalar(v))])].join("\n")+"\n";
 if(format==="md"){
  const out=["# Multica observation",...pairs.map(([k,v])=>"- "+md(k)+": "+md(v)),""];
  if(body.view==="compact"){
   if(columns.length)out.push("| "+columns.map(md).join(" | ")+" |","| "+columns.map(()=> "---").join(" | ")+" |",...normalized.map(r=>"| "+columns.map(k=>md(Object.hasOwn(r,k)?r[k]:undefined)).join(" | ")+" |"));
   else out.push("No records.");
  }else{
   for(const [i,r] of normalized.entries()){
    out.push("## Record "+(i+1));
    for(const [k,v] of Object.entries(r)){
     if(typeof v==="string"&&v.includes("\n")){
      const clean=v.replace(/\r\n?/g,"\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
      let n=3;for(const m of clean.matchAll(/\x60+/g))n=Math.max(n,m[0].length+1);
      const fence="\x60".repeat(n);
      out.push("### "+md(k),fence+"text",clean,fence);
     }else out.push("- "+md(k)+": "+md(v));
    }
   }
   if(!rows.length)out.push("No records.");
  }
  return out.join("\n")+"\n";
 }
 throw Error("invalid_query");
}
export const contentTypes={json:"application/json; charset=utf-8",md:"text/markdown; charset=utf-8",txt:"text/plain; charset=utf-8",tsv:"text/tab-separated-values; charset=utf-8"};
export const byteLength=s=>enc.encode(s).byteLength;
