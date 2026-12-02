import test from "node:test";
import assert from "node:assert/strict";
import {handleRest,openapi,routes} from "../src/rest.js";
const P="11111111-1111-4111-8111-111111111111",W="22222222-2222-4222-8222-222222222222",I="33333333-3333-4333-8333-333333333333";
const env={MULTICA_PROJECT_ID:P,MULTICA_WORKSPACE_ID:W,MULTICA_PAT:"mul_test_dummy_only",MCP_ACCESS_TOKEN:"a".repeat(64)};
const issue={id:I,project_id:P,identifier:"ABC-1",title:"Example",status:"blocked",description:"private long description",token:"secret"};
const req=(path,options={})=>new Request("https://example.test"+path,{headers:{Authorization:"Bearer "+env.MCP_ACCESS_TOKEN},...options});
const failFetch=()=>assert.fail("unexpected upstream request");
const list=async()=>Response.json({issues:[issue]});
test("REST default compact allowlist omits body",async()=>{
 const r=await handleRest(req("/api/v1/issues"),env,list);
 assert.equal(r.status,200);const j=await r.json();assert.equal(j.view,"compact");assert.equal(j.data.items[0].title,"Example");assert.equal(j.data.items[0].description,undefined);
});
test("explicit full retains redacted upstream data",async()=>{
 const r=await handleRest(req("/api/v1/issues?view=full"),env,list);
 const j=await r.json();assert.equal(j.data.items[0].description,issue.description);assert.equal(j.data.items[0].token,undefined);
});
test("field selection restricted and unknown parameters rejected before fetch",async()=>{
 for(const q of ["fields=description","fields=title,title","view=full&fields=title","limit=0","limit=1.5","limit=51","offset=-1","project_id="+W,"limit=2&limit=3","view=unknown"])assert.equal((await handleRest(req("/api/v1/issues?"+q),env,failFetch)).status,400);
 const r=await handleRest(req("/api/v1/issues?fields=id,status"),env,list);assert.deepEqual((await r.json()).data.items,[{id:I,status:"blocked"}]);
});
test("page snapshot one upstream read and no project-wide claim",async()=>{
 let n=0;const r=await handleRest(req("/api/v1/project-snapshot"),env,async()=>{n++;return list();});const j=await r.json();
 assert.equal(n,1);assert.equal(j.data.scope,"returned_page_only");assert.deepEqual(j.data.counts_on_returned_page,{blocked:1});
});
test("REST authentication, origin, config and method enforcement",async()=>{
 assert.equal((await handleRest(req("/api/v1/issues",{headers:{}}),env,failFetch)).status,401);
 assert.equal((await handleRest(req("/api/v1/issues",{headers:{Origin:"https://bad.test"}}),env,failFetch)).status,403);
 assert.equal((await handleRest(req("/api/v1/issues"),{},failFetch)).status,503);
 for(const method of ["POST","PUT","DELETE","PATCH","HEAD"])assert.equal((await handleRest(req("/api/v1/issues",{method}),env,failFetch)).status,405);
});
test("invalid id and arbitrary routes do not reach upstream",async()=>{
 assert.equal((await handleRest(req("/api/v1/issues/not-a-uuid"),env,failFetch)).status,400);
 assert.equal((await handleRest(req("/api/v1/me"),env,failFetch)).status,404);
});
test("foreign issues and malformed data fail closed",async()=>{
 assert.equal((await handleRest(req("/api/v1/issues/"+I),env,async()=>Response.json({...issue,project_id:W}))).status,403);
 assert.equal((await handleRest(req("/api/v1/issues"),env,async()=>Response.json({issues:[{project_id:P}]}))).status,502);
});
test("upstream error body and secrets not forwarded",async()=>{
 const r=await handleRest(req("/api/v1/issues"),env,async()=>new Response("private", {status:500}));assert.equal(r.status,502);assert.deepEqual(await r.json(),{error:"upstream_http_error",upstream_status:500});
});
test("subresource membership checked and compact strings bounded",async()=>{
 let n=0;const r=await handleRest(req("/api/v1/issues/"+I+"/comments"),env,async()=>Response.json(++n===2?{comments:[{id:I,body:"x".repeat(1200),secret:"no"}]}:issue));
 const j=await r.json();assert.equal(n,3);assert.equal(j.data[0].body.length,1001);assert.equal(j.data[0].secret,undefined);
});
test("OpenAPI is authenticated and matches registered GET routes",async()=>{
 assert.equal((await handleRest(req("/openapi.json",{headers:{}}),env,failFetch)).status,401);
 const r=await handleRest(req("/openapi.json"),env,failFetch);assert.equal(r.status,200);
 const schema=await r.json();assert.deepEqual(schema,openapi());assert.equal(Object.keys(schema.paths).length,routes.length+2);
 for(const route of routes)assert.deepEqual(Object.keys(schema.paths["/api/v1"+route.path]),["get"]);
});

test("diagnostics bypasses upstream config failure only after valid client authentication",async()=>{
 const broken={...env,MULTICA_PAT:"invalid-secret",MULTICA_PROJECT_ID:"wrong-project"};
 const r=await handleRest(req("/api/v1/diagnostics"),broken,failFetch);
 assert.equal(r.status,200);
 const j=await r.json();assert.equal(j.configured,false);assert.equal(j.upstream,"NOT_TESTED");assert.equal(j.version,"0.3.1");
 assert.deepEqual(j.configuration,{MULTICA_PAT:"INVALID_FORMAT",MULTICA_WORKSPACE_ID:"VALID_FORMAT",MULTICA_PROJECT_ID:"INVALID_FORMAT",MCP_ACCESS_TOKEN:"VALID_FORMAT"});
 assert.ok(!JSON.stringify(j).includes(broken.MULTICA_PAT));assert.ok(!JSON.stringify(j).includes(env.MCP_ACCESS_TOKEN));
 assert.equal((await handleRest(req("/api/v1/diagnostics",{headers:{}}),broken,failFetch)).status,401);
 assert.equal((await handleRest(req("/api/v1/issues"),broken,failFetch)).status,503);
});
test("diagnostics cannot bypass malformed gateway credential or origin",async()=>{
 assert.equal((await handleRest(req("/api/v1/diagnostics"),{...env,MCP_ACCESS_TOKEN:"bad"},failFetch)).status,503);
 assert.equal((await handleRest(req("/api/v1/diagnostics",{headers:{Origin:"https://bad.test",Authorization:"Bearer "+env.MCP_ACCESS_TOKEN}}),env,failFetch)).status,403);
 assert.equal((await handleRest(req("/api/v1/diagnostics",{method:"POST"}),env,failFetch)).status,405);
 assert.equal((await handleRest(req("/api/v1/diagnostics?secret=1"),env,failFetch)).status,400);
});

test("explicit upstream diagnostic reports account and project checks without bodies",async()=>{
 const paths=[];
 const r=await handleRest(req("/api/v1/diagnostics?probe=upstream"),env,async u=>{
   paths.push(u.pathname);return Response.json(u.pathname==="/api/me"?{email:"private@example.test"}:{projects:[{id:P,title:"private title"}]});
 });
 const j=await r.json();assert.deepEqual(paths,["/api/me","/api/projects"]);assert.deepEqual(j.upstream,{account:{status:"PASS"},projects:{status:"PASS"}});assert.ok(!JSON.stringify(j).includes("private"));
});
test("upstream diagnostic stops after account authentication failure",async()=>{
 let n=0;const r=await handleRest(req("/api/v1/diagnostics?probe=upstream"),env,async()=>{n++;return new Response("sensitive",{status:401});});
 assert.equal(n,1);assert.deepEqual((await r.json()).upstream,{account:{status:"FAIL",error:"upstream_http_error",upstream_status:401},projects:{status:"NOT_TESTED"}});
});
test("upstream diagnostic distinguishes workspace failure and transport failure",async()=>{
 let n=0;const r=await handleRest(req("/api/v1/diagnostics?probe=upstream"),env,async()=>++n===1?Response.json({id:I}):new Response("secret",{status:403}));
 assert.deepEqual((await r.json()).upstream.projects,{status:"FAIL",error:"upstream_http_error",upstream_status:403});
 const t=await handleRest(req("/api/v1/projects"),env,async()=>{throw Error("sensitive URL");});assert.deepEqual(await t.json(),{error:"upstream_transport_error"});
});
test("upstream invalid JSON is distinguishable",async()=>{
 const r=await handleRest(req("/api/v1/projects"),env,async()=>new Response("not JSON"));assert.deepEqual(await r.json(),{error:"upstream_invalid_json"});
});
test("probe cannot bypass gateway auth or invalid config",async()=>{
 assert.equal((await handleRest(req("/api/v1/diagnostics?probe=upstream",{headers:{}}),env,failFetch)).status,401);
 const r=await handleRest(req("/api/v1/diagnostics?probe=upstream"),{...env,MULTICA_PAT:"bad"},failFetch);assert.equal((await r.json()).upstream,"NOT_TESTED");
});

test("live active-task envelope preserves empty and populated arrays",async()=>{
 const path="/api/v1/issues/"+I+"/active-task";
 const taskA={id:"task-a",status:"running",started_at:"2026-01-01T00:00:00Z",internal:"private"};
 const taskB={id:"task-b",status:"queued"};
 for(const [tasks,expected] of [[[],[]],[[taskA,taskB],[{id:"task-a",status:"running",started_at:taskA.started_at},{id:"task-b",status:"queued"}]]]){
   let n=0;
   const r=await handleRest(req(path),env,async u=>{n++;return Response.json(u.pathname.endsWith("/active-task")?{tasks}:issue);});
   assert.equal(r.status,200);assert.deepEqual((await r.json()).data,expected);assert.equal(n,3);
 }
 const full=await handleRest(req(path+"?view=full"),env,async u=>Response.json(u.pathname.endsWith("/active-task")?{tasks:[]}:issue));
 assert.deepEqual((await full.json()).data,{tasks:[]});
});
test("malformed active-task envelopes fail closed, foreign issue denied before task fetch",async()=>{
 const path="/api/v1/issues/"+I+"/active-task";
 for(const payload of [{tasks:null},{tasks:{}},{tasks:[null]},{tasks:[{unexpected:true}]},{unknown:[]}]){
   const r=await handleRest(req(path),env,async u=>Response.json(u.pathname.endsWith("/active-task")?payload:issue));
   assert.equal(r.status,502);assert.deepEqual(await r.json(),{error:"unsupported_compact_shape"});
 }
 let n=0;
 const denied=await handleRest(req(path),env,async()=>{n++;return Response.json({...issue,project_id:W});});
 assert.equal(denied.status,403);assert.equal(n,1);
});

test("format negotiation preserves scope, metadata and default JSON",async()=>{
 for(const [format,type] of [["md","text/markdown"],["txt","text/plain"],["tsv","text/tab-separated-values"]]){
  const r=await handleRest(req("/api/v1/issues?format="+format+"&fields=identifier,title,status"),env,list);
  assert.equal(r.status,200);assert.ok(r.headers.get("content-type").startsWith(type));
  const body=await r.text();assert.match(body,/ABC-1/);assert.match(body,/blocked/);assert.match(body,/observed/);assert.match(body,/pagination/);assert.ok(!body.includes(issue.description));
 }
 const r=await handleRest(req("/api/v1/issues?format=md&view=full"),env,list);
 assert.match(await r.text(),/private long description/);
 for(const q of ["format=html","delivery=public","format=md&format=txt","delivery=reference&project_id="+W,"delivery=reference&view=full&fields=title"])
  assert.equal((await handleRest(req("/api/v1/issues?"+q),env,failFetch)).status,400);
});
test("reference creation performs no upstream calls and redemption is live",async()=>{
 const r=await handleRest(req("/api/v1/issues?format=tsv&fields=identifier,title,status&limit=1&delivery=reference"),env,failFetch);
 assert.equal(r.status,200);const j=await r.json();
 assert.equal(j.summary.observation,"NOT_FETCHED");assert.equal(j.resource.expires_in,900);assert.match(j.resource.url,/\.tsv$/);
 assert.ok(!JSON.stringify(j).includes(env.MULTICA_PAT));assert.ok(!JSON.stringify(j).includes(env.MCP_ACCESS_TOKEN));
 let n=0;const get=async u=>{assert.equal(u.searchParams.get("limit"),"1");return Response.json({issues:[{...issue,title:"revision-"+(++n)}]});};
 for(let i=1;i<=2;i++){const x=await handleRest(req(j.resource.url),env,get);assert.equal(x.status,200);assert.match(await x.text(),new RegExp("revision-"+i));}
 assert.equal(n,2);
});
test("reference auth, tamper, extension, expiry, scope rotation and method enforcement",async()=>{
 const {issueReference}=await import("../src/delivery.js");
 const ref=(await issueReference("/api/v1/issues","format=md&delivery=inline","md",env)).path;
 assert.equal((await handleRest(req(ref,{headers:{}}),env,failFetch)).status,401);
 assert.equal((await handleRest(req(ref,{method:"POST"}),env,failFetch)).status,405);
 assert.equal((await handleRest(req(ref+"?limit=1"),env,failFetch)).status,400);
 assert.equal((await handleRest(req(ref.replace(/\.md$/,".txt")),env,failFetch)).status,400);
 const parts=ref.split(".");parts[1]=(parts[1][0]==="a"?"b":"a")+parts[1].slice(1);
 assert.equal((await handleRest(req(parts.join(".")),env,failFetch)).status,400);
 assert.equal((await handleRest(req(ref),{...env,MULTICA_PROJECT_ID:W},failFetch)).status,400);
 assert.equal((await handleRest(req(ref),{...env,MULTICA_PAT:"mul_other_dummy_only"},failFetch)).status,400);
 const expired=(await issueReference("/api/v1/issues","format=md&delivery=inline","md",env,Math.floor(Date.now()/1000)-901)).path;
 assert.equal((await handleRest(req(expired),env,failFetch)).status,410);
});
test("reference redemption cannot bypass issue membership or accept arbitrary URLs",async()=>{
 const r=await handleRest(req("/api/v1/issues/"+I+"/comments?format=md&delivery=reference"),env,failFetch);
 const j=await r.json();let n=0;
 const denied=await handleRest(req(j.resource.url),env,async()=>{n++;return Response.json({...issue,project_id:W});});
 assert.equal(denied.status,403);assert.equal(n,1);
 assert.equal((await handleRest(req("/api/v1/resources/https://evil.test"),env,failFetch)).status,400);
});
test("text output escapes untrusted content, preserves long full comments and caps expansion",async()=>{
 const payload={...issue,title:"=evil|\n<script>",description:"a\n"+String.fromCharCode(96).repeat(4)+"\nb"};
 const get=async()=>Response.json({issues:[payload]});
 const md=await (await handleRest(req("/api/v1/issues?format=md"),env,get)).text();
 assert.ok(!md.includes("<script>"));assert.ok(md.includes("&lt;script&gt;"));
 const tsv=await (await handleRest(req("/api/v1/issues?format=tsv"),env,get)).text();assert.ok(tsv.includes("'=evil|\\n<script>"));
 const full=await (await handleRest(req("/api/v1/issues?format=md&view=full"),env,get)).text();assert.ok(full.includes(String.fromCharCode(96).repeat(5)+"text"));
 const large=await handleRest(req("/api/v1/issues?format=md&view=full"),env,async()=>Response.json({issues:[{...issue,description:"<".repeat(200000)}]}));
 assert.equal(large.status,502);assert.deepEqual(await large.json(),{error:"response_too_large"});
});
