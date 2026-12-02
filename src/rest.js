import { authorized, configured, configurationDiagnostics, validClientSecret, execute, isId, upstreamError, probeUpstream, workerFetch } from "./core.js";
import { formats, deliveries, issueReference, readReference, serialize, contentTypes, byteLength, MAX_BYTES, TTL_SECONDS } from "./delivery.js";

export const routes = Object.freeze([
  {path:"/projects", operation:"list_projects", fields:["id","title","name","status"]},
  {path:"/issues", operation:"list_issues", list:true, fields:["id","identifier","title","status","state","priority","updated_at","updatedAt"]},
  {path:"/project-snapshot", operation:"list_issues", list:true, snapshot:true, fields:["id","identifier","title","status","state","priority","updated_at","updatedAt"]},
  {path:"/issues/{issue_id}", operation:"get_issue", fields:["id","identifier","title","status","state","priority","updated_at","updatedAt"]},
  {path:"/issues/{issue_id}/comments", operation:"get_issue_comments", fields:["id","body","content","created_at","createdAt","updated_at","parent_id","parentId"]},
  {path:"/issues/{issue_id}/runs", operation:"get_issue_runs", fields:["id","status","state","model","provider","started_at","finished_at","created_at","updated_at","exit_code"]},
  {path:"/issues/{issue_id}/usage", operation:"get_issue_usage", fields:["id","model","provider","input_tokens","output_tokens","cache_read_tokens","thinking_tokens","cost_usd_ticks","uncosted_input_tokens","uncosted_output_tokens"]},
  {path:"/issues/{issue_id}/active-task", operation:"get_active_task", fields:["id","status","state","model","provider","started_at","updated_at"]}
]);

export function response(body,status=200,headers={}) {
  return Response.json(body,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...headers}});
}
const error=(code,status,headers)=>response({error:code},status,headers);
export async function guard(request,env,{diagnostics=false}={}) {
  if(request.headers.has("Origin")) return error("browser_origin_not_allowed",403);
  if(!validClientSecret(env.MCP_ACCESS_TOKEN)||env.MCP_ACCESS_TOKEN===env.MULTICA_PAT) return error("service_not_configured",503);
  if(!await authorized(request.headers.get("Authorization"),env.MCP_ACCESS_TOKEN))
    return error("unauthorized",401,{"WWW-Authenticate":"Bearer"});
  if(!diagnostics&&!configured(env)) return error("service_not_configured",503);
  return null;
}
function parseQuery(url,route) {
  const q=url.searchParams;
  const allowed=new Set(["view","fields","format","delivery",...(route.list?["limit","offset"]:[])]);
  for(const k of q.keys()) if(!allowed.has(k)||q.getAll(k).length!==1) throw Error("invalid_query");
  const view=q.get("view")??"compact";
  if(!["compact","full"].includes(view))throw Error("invalid_query");
  if(view==="full"&&q.has("fields"))throw Error("invalid_query");
  if(route.snapshot&&view==="full")throw Error("invalid_query");
  const fields=q.has("fields")?q.get("fields").split(","):route.fields;
  if(fields.some(f=>!route.fields.includes(f))||new Set(fields).size!==fields.length)throw Error("invalid_fields");
  const args={};
  if(route.list) {
    for(const [key,def,min,max] of [["limit",30,1,50],["offset",0,0,100000]]) {
      const s=q.get(key)??String(def);
      if(!/^\d+$/.test(s)||!Number.isSafeInteger(+s)||+s<min||+s>max)throw Error("invalid_query");
      args[key]=+s;
    }
  }
  const format=q.get("format")??"json",delivery=q.get("delivery")??"inline";
  if(!formats.includes(format)||!deliveries.includes(delivery))throw Error("invalid_query");
  return {view,fields,args,format,delivery};
}
function selectRecord(record,fields) {
  if(!record||typeof record!=="object"||Array.isArray(record))throw Error("unsupported_compact_shape");
  const selected={};
  for(const key of fields) {
    if(!Object.hasOwn(record,key))continue;
    const v=record[key];
    if(v===null||["string","number","boolean"].includes(typeof v))
      selected[key]=typeof v==="string"&&v.length>1000?v.slice(0,1000)+"…":v;
  }
  if(!Object.keys(selected).length)throw Error("unsupported_compact_shape");
  return selected;
}
function compact(data,route,fields) {
  if(data===null)return null;
  if(route.list) {
    if(!Array.isArray(data?.items))throw Error("unsupported_compact_shape");
    const items=data.items.map(x=>selectRecord(x,fields));
    const envelope={items,limit:data.limit,offset:data.offset,returned:data.returned,pagination:data.pagination};
    if(route.snapshot) {
      const counts=Object.create(null);
      for(const row of data.items) {
        const s=typeof row.status==="string"?row.status:typeof row.state==="string"?row.state:"UNKNOWN";
        counts[s]=(counts[s]??0)+1;
      }
      return {...envelope,counts_on_returned_page:counts,scope:"returned_page_only"};
    }
    return envelope;
  }
  if(Array.isArray(data))return data.map(x=>selectRecord(x,fields));
  // Multica's active-task endpoint returns a tasks array, including an empty array
  // for inactive issues. Preserve multiplicity and reject malformed envelopes.
  if(route.operation==="get_active_task"&&data&&Object.hasOwn(data,"tasks")) {
    if(!Array.isArray(data.tasks))throw Error("unsupported_compact_shape");
    return data.tasks.map(x=>selectRecord(x,fields));
  }
  const keys={get_issue_comments:["comments","items","data"],get_issue_runs:["runs","task_runs","items","data"],get_issue_usage:["usage","items","data"],get_active_task:["task","active_task","data"]}[route.operation]??[];
  for(const key of keys) {
    if(!Object.hasOwn(data,key))continue;
    const value=data[key];
    if(value===null)return null;
    if(Array.isArray(value))return value.map(x=>selectRecord(x,fields));
    return selectRecord(value,fields);
  }
  return selectRecord(data,fields);
}

export function openapi() {
  const paths={};
  for(const route of routes) {
    const parameters=[{name:"format",in:"query",schema:{type:"string",enum:formats,default:"json"}},{name:"delivery",in:"query",description:"Inline data or authenticated short-lived live query reference (no upstream read until redeemed).",schema:{type:"string",enum:deliveries,default:"inline"}}];
    if(route.path.includes("{issue_id}"))parameters.push({name:"issue_id",in:"path",required:true,schema:{type:"string",format:"uuid"}});
    parameters.push({name:"view",in:"query",schema:{type:"string",enum:route.snapshot?["compact"]:["compact","full"],default:"compact"}},{name:"fields",in:"query",description:"Comma-separated compact scalar fields: "+route.fields.join(", ")+". Not valid with full view.",schema:{type:"string"}});
    if(route.list)parameters.push({name:"limit",in:"query",schema:{type:"integer",minimum:1,maximum:50,default:30}},{name:"offset",in:"query",schema:{type:"integer",minimum:0,maximum:100000,default:0}});
    const representations=Object.fromEntries(Object.values(contentTypes).map(t=>[t.split(";")[0],{schema:t.startsWith("application/json")?{type:"object"}:{type:"string"}}]));
    const responses={"200":{description:"Inline observation or reference manifest",content:representations}};
    for(const [status,description] of Object.entries({400:"Invalid input",401:"Authentication required",403:"Access denied",405:"Method not allowed",502:"Upstream failure or unsupported shape",503:"Unavailable"}))responses[status]={description};
    paths["/api/v1"+route.path]={get:{operationId:route.snapshot?"project_snapshot":route.operation,summary:route.snapshot?"Page-scoped issue counts and compact issue list":route.operation.replaceAll("_"," "),parameters,responses}};
  }
  paths["/api/v1/resources/{reference}"]={get:{operationId:"fetch_resource",summary:"Redeem an authenticated signed live query reference",parameters:[{name:"reference",in:"path",required:true,schema:{type:"string"},description:"Final path segment from resource.url, including extension."}],responses:{"200":{description:"Fresh data in requested format",content:Object.fromEntries(Object.values(contentTypes).map(t=>[t.split(";")[0],{schema:t.startsWith("application/json")?{type:"object"}:{type:"string"}}]))},"400":{description:"Invalid reference"},"401":{description:"Authentication required"},"403":{description:"Access denied"},"410":{description:"Expired reference"},"502":{description:"Upstream failure"}}}};
  paths["/api/v1/diagnostics"]={get:{operationId:"configuration_diagnostics",summary:"Authenticated configuration checks and optional fixed upstream probes; no secret values",parameters:[{name:"probe",in:"query",schema:{type:"string",enum:["upstream"]}}],responses:{"200":{description:"Local configuration status"},"401":{description:"Authentication required"},"403":{description:"Origin denied"},"503":{description:"Client credential missing or invalid"}}}};
  return {openapi:"3.1.0",info:{title:"Multica Gateway",version:"0.3.0",description:"Independent read-only gateway; native Multica API/CLI preferred for trusted clients."},servers:[{url:"/"}],security:[{bearerAuth:[]}],components:{securitySchemes:{bearerAuth:{type:"http",scheme:"bearer"}}},paths};
}

export async function handleRest(request,env,fetcher=workerFetch) {
  let url=new URL(request.url);
  const diagnostic=url.pathname==="/api/v1/diagnostics";
  const denied=await guard(request,env,{diagnostics:diagnostic});
  if(denied)return denied;
  if(request.method!=="GET")return error("method_not_allowed",405,{Allow:"GET"});
  if(diagnostic) {
    if(url.search&&url.search!=="?probe=upstream")return error("invalid_query",400);
    const valid=configured(env);
    const upstream=valid&&url.searchParams.get("probe")==="upstream"?await probeUpstream(env,fetcher):"NOT_TESTED";
    return response({version:"0.3.0",configured:valid,configuration:configurationDiagnostics(env),upstream});
  }
  if(url.pathname==="/openapi.json"||url.pathname==="/api/v1/openapi.json")return response(openapi());
  const prefix="/api/v1";
  if(!url.pathname.startsWith(prefix+"/"))return error("not_found",404);
  let redeemed=false;
  if(url.pathname.startsWith(prefix+"/resources/")){
    if(url.search)return error("invalid_query",400);
    try{
      const ref=await readReference(url.pathname,env);
      url=new URL(request.url);url.pathname=ref.path;url.search=ref.query;
      if(url.searchParams.get("format")!==ref.format||url.searchParams.get("delivery")!=="inline")return error("invalid_reference",400);
      redeemed=true;
    }catch(e){return error(e.message==="expired_reference"?"expired_reference":"invalid_reference",e.message==="expired_reference"?410:400);}
  }
  const path=url.pathname.slice(prefix.length);
  let match, route;
  for(const candidate of routes) {
    const pattern="^"+candidate.path.replace("{issue_id}","([^/]+)")+"$";
    const m=path.match(new RegExp(pattern));
    if(m){match=m;route=candidate;break;}
  }
  if(!route)return error("not_found",404);
  let parsed;
  try {parsed=parseQuery(url,route);} catch(e){return error(e.message==="invalid_fields"?"invalid_fields":"invalid_query",400);}
  if(match[1]) {
    if(!isId(match[1]))return error("invalid_issue_id",400);
    parsed.args.issue_id=match[1];
  }
  try {
    if(parsed.delivery==="reference"){
      if(redeemed)return error("invalid_reference",400);
      const query=new URLSearchParams(url.searchParams);
      query.set("format",parsed.format);query.set("delivery","inline");query.sort();
      const ref=await issueReference(url.pathname,query.toString(),parsed.format,env);
      return response({source:"multica-cloud",view:parsed.view,delivery:"reference",summary:{operation:route.snapshot?"project_snapshot":route.operation,requested:parsed.args,observation:"NOT_FETCHED"},resource:{url:ref.path,format:parsed.format,expires_at:ref.expires_at,expires_in:TTL_SECONDS,semantics:"live_query_on_read",authentication:"bearer_required"}});
    }
    const result=await execute(route.operation,parsed.args,env,fetcher);
    const data=parsed.view==="full"?result.data:compact(result.data,route,parsed.fields);
    const body={...result,view:parsed.view,data};
    const serialized=serialize(body,parsed.format,parsed.fields);
    if(byteLength(serialized)>MAX_BYTES)return error("response_too_large",502);
    if(parsed.format==="json")return response(body);
    return new Response(serialized,{headers:{"Content-Type":contentTypes[parsed.format],"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Referrer-Policy":"no-referrer"}});

  } catch(e) {
    const msg=e?.message??"";
    if(msg==="Issue outside allowed project or unsupported shape"||msg==="Unexpected issue project or response shape; refusing data")return error("scope_or_shape_denied",403);
    if(msg==="Multica API HTTP 429")return response({error:"upstream_rate_limited",upstream_status:429},503);
    if(msg==="response_too_large")return error("response_too_large",502);
    if(msg==="invalid_reference")return error("invalid_reference",400);
    if(msg==="unsupported_compact_shape")return error("unsupported_compact_shape",502);
    return response(upstreamError(e),502);
  }
}
