// Native workerd smoke test, using the Miniflare version shipped with pinned Wrangler.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
const fromWrangler=createRequire(require.resolve("wrangler"));
const {Miniflare,Response:MFResponse}=fromWrangler("miniflare");
const Reply=MFResponse??Response;
const cfg=JSON.parse(readFileSync("wrangler.jsonc","utf8"));
const P="11111111-1111-4111-8111-111111111111";
const key="a".repeat(64);
const I="33333333-3333-4333-8333-333333333333";
const bindings={MULTICA_PAT:"mul_test_dummy_only",MULTICA_WORKSPACE_ID:"example-team",MULTICA_PROJECT_ID:P,MCP_ACCESS_TOKEN:key};
const modules=Object.fromEntries(["scripts/runtime-worker.mjs","src/core.js","src/rest.js","src/delivery.js"].map(path=>[path,{type:"esm",contents:readFileSync(path,"utf8")}]));
let projectCalls=0;
const calls=[];
const handler=async request=>{
 const u=new URL(request.url);
 calls.push({path:u.pathname,origin:u.origin,method:request.method,auth:request.headers.get("authorization"),slug:request.headers.get("x-workspace-slug")});
 if(u.origin!=="https://api.multica.ai"||request.method!=="GET")return new Reply("unexpected",{status:400});
 const json=x=>new Reply(JSON.stringify(x),{headers:{"content-type":"application/json"}});
 if(u.pathname==="/api/issues/"+I)return json({id:I,project_id:P});
 if(u.pathname==="/api/issues/"+I+"/active-task")return json({tasks:[]});
 if(u.pathname==="/api/me")return json({id:"account"});
 if(u.pathname==="/api/projects"){
   if(++projectCalls===1)return json({projects:[{id:P,title:"Example"}]});
   return new Reply(null,{status:302,headers:{location:"https://example.invalid/secret"}});
 }
 return new Reply("unexpected",{status:404});
};
const mf=new Miniflare({workers:[{config:{
 name:"runtime-smoke",
 compatibilityDate:cfg.compatibility_date,
 compatibilityFlags:cfg.compatibility_flags,
 manifest:{mainModule:"scripts/runtime-worker.mjs",modulesRoot:process.cwd(),modules},
 env:Object.fromEntries(Object.entries(bindings).map(([k,value])=>[k,{type:"text",value}]))
},dev:{outboundService:{type:"fetcher",handler}}}]});
try {
 const request=path=>mf.dispatchFetch("https://gateway.test"+path,{headers:{authorization:"Bearer "+key}});
 const r=await request("/api/v1/diagnostics?probe=upstream");
 assert.equal(r.status,200);
 assert.deepEqual((await r.json()).upstream,{account:{status:"PASS"},projects:{status:"PASS"}});
 const redirected=await request("/api/v1/projects");
 assert.equal(redirected.status,502);
 assert.deepEqual(await redirected.json(),{error:"upstream_redirect_refused"});
 const inactive=await request("/api/v1/issues/"+I+"/active-task");
 assert.equal(inactive.status,200);assert.deepEqual((await inactive.json()).data,[]);
 const before=calls.length;
 const reference=await request("/api/v1/issues/"+I+"/active-task?format=md&delivery=reference");
 assert.equal(reference.status,200);const ref=(await reference.json()).resource.url;assert.equal(calls.length,before);
 const document=await request(ref);assert.equal(document.status,200);assert.match(await document.text(),/No records\./);
 assert.deepEqual(calls.map(x=>x.path),["/api/me","/api/projects","/api/projects","/api/issues/"+I,"/api/issues/"+I+"/active-task","/api/issues/"+I,"/api/issues/"+I,"/api/issues/"+I+"/active-task","/api/issues/"+I]);
 assert.ok(calls.every(x=>x.origin==="https://api.multica.ai"&&x.method==="GET"&&x.auth==="Bearer mul_test_dummy_only"&&x.slug==="example-team"));
 console.log("WORKER_RUNTIME_PASS: native fetch, slug header, account/project probe, redirect refusal and empty active-task projection");
} finally {await mf.dispose();}
