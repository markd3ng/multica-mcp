const BASE = "https://api.multica.ai";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const operations = Object.freeze({
  list_projects: "/api/projects",
  list_issues: "/api/issues",
  get_issue: "",
  get_issue_comments: "/comments",
  get_issue_runs: "/task-runs",
  get_issue_usage: "/usage",
  get_active_task: "/active-task",
});
export const isId = id => typeof id === "string" && UUID.test(id);
// Workspace slugs are sent to the upstream resolver; project scope stays UUID-pinned.
export const validClientSecret = value => typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
const present = value => typeof value === "string" && value.length > 0;
const workspaceSlug = value => typeof value === "string" && value !== "replace-me" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 128;
const status = (value,valid) => !present(value) ? "MISSING" : valid ? "VALID_FORMAT" : "INVALID_FORMAT";
export function configurationDiagnostics(env) {
  const workspace=env.MULTICA_WORKSPACE_ID;
  const distinct=env.MULTICA_PAT!==env.MCP_ACCESS_TOKEN;
  return {
    MULTICA_PAT:status(env.MULTICA_PAT,present(env.MULTICA_PAT) && /^mul_[A-Za-z0-9_-]{8,}$/.test(env.MULTICA_PAT) && distinct),
    MULTICA_WORKSPACE_ID:status(workspace,isId(workspace)||workspaceSlug(workspace)),
    MULTICA_PROJECT_ID:status(env.MULTICA_PROJECT_ID,isId(env.MULTICA_PROJECT_ID)),
    MCP_ACCESS_TOKEN:status(env.MCP_ACCESS_TOKEN,validClientSecret(env.MCP_ACCESS_TOKEN)&&distinct)
  };
}
export function configured(env) {
  return Object.values(configurationDiagnostics(env)).every(v=>v==="VALID_FORMAT");
}
export async function authorized(header, secret) {
  if (!/^[0-9a-f]{64}$/i.test(secret ?? "") || !header?.startsWith("Bearer ")) return false;
  const token = header.slice(7);
  if (token.length !== 64) return false;
  const hash = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a,b] = await Promise.all([hash(token),hash(secret)]);
  let diff = 0;
  for (let i=0; i<a.length; i++) diff |= a[i]^b[i];
  return diff === 0;
}
function fail(message) { throw new Error(message); }
function projectOf(issue) { return issue?.project_id ?? issue?.projectId ?? issue?.project?.id; }
function rows(data, key) {
  const a = Array.isArray(data) ? data : data?.[key] ?? data?.items ?? data?.data;
  if (!Array.isArray(a)) fail("Unsupported upstream list shape; qualification required");
  return a;
}
const secretKey = /(^|_)(token|secret|password|authorization|cookie|api_key|apikey|credentials?)(_|$)|^(accessToken|refreshToken|apiKey|environmentVariables|env)$/i;
export function redact(value, secrets=[]) {
  if (Array.isArray(value)) return value.map(v=>redact(v,secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([k])=>!secretKey.test(k)).map(([k,v])=>[k,redact(v,secrets)]));
  if (typeof value === "string") {
    for (const s of secrets) if (s) value=value.split(s).join("[REDACTED]");
    return value.replace(/\bmul_[A-Za-z0-9_-]{12,}\b/g,"[REDACTED]");
  }
  return value;
}
export async function execute(name, args, env, fetcher=fetch) {
  if (!Object.hasOwn(operations,name)) fail("Unknown tool");
  if (!configured(env)) fail("Adapter not configured");
  const project=env.MULTICA_PROJECT_ID.toLowerCase();
  const checkProject=p=>typeof p==="string" && p.toLowerCase()===project;
  async function get(path, params={}) {
    const url=new URL(path,BASE);
    for (const [k,v] of Object.entries(params)) url.searchParams.set(k,String(v));
    const res=await fetcher(url,{method:"GET",redirect:"error",headers:{
      Authorization:"Bearer "+env.MULTICA_PAT,[isId(env.MULTICA_WORKSPACE_ID)?"X-Workspace-ID":"X-Workspace-Slug"]:env.MULTICA_WORKSPACE_ID,
      Accept:"application/json","Cache-Control":"no-store"
    },signal:AbortSignal.timeout(12000)});
    if (!res.ok) fail("Multica API HTTP "+res.status);
    const reader=res.body?.getReader();
    if (!reader) fail("Missing upstream body");
    const chunks=[];let size=0;
    try {
      while(true) {
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>524288){await reader.cancel();fail("Upstream response exceeds 512 KiB; use narrower query");}
        chunks.push(value);
      }
    } finally {reader.releaseLock();}
    const all=new Uint8Array(size);let offset=0;
    for(const c of chunks){all.set(c,offset);offset+=c.length;}
    try{return JSON.parse(new TextDecoder().decode(all));}catch{fail("Invalid upstream JSON");}
  }
  let data;
  if(name==="list_projects") {
    data=rows(await get("/api/projects"),"projects").filter(p=>checkProject(p?.id));
  } else if(name==="list_issues") {
    const limit=args.limit??30,offset=args.offset??0;
    if(!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(offset)||offset<0||offset>100000)fail("Invalid pagination");
    const list=rows(await get("/api/issues",{project_id:project,limit,offset}),"issues");
    if(list.some(i=>!checkProject(projectOf(i))))fail("Unexpected issue project or response shape; refusing data");
    data={items:list,limit,offset,returned:list.length,pagination:"upstream completeness unverified"};
  } else {
    const id=args.issue_id;
    if(!isId(id))fail("Expected full issue UUID");
    const path="/api/issues/"+id;
    async function checkIssue(){
      const raw=await get(path);const issue=raw?.issue??raw;
      if(!checkProject(projectOf(issue))||!isId(issue?.id)||issue.id.toLowerCase()!==id.toLowerCase())fail("Issue outside allowed project or unsupported shape");
      return issue;
    }
    const issue=await checkIssue();
    if(name==="get_issue")data=issue;
    else {
      data=await get(path+operations[name]);
      // Best-effort race detection, not an atomic upstream authorization boundary.
      await checkIssue();
    }
  }
  return {observed_at:new Date().toISOString(),source:"multica-cloud",data:redact(data,[env.MULTICA_PAT,env.MCP_ACCESS_TOKEN])};
}
