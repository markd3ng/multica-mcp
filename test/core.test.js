import test from "node:test";
import assert from "node:assert/strict";
import {authorized,configured,execute,redact} from "../src/core.js";
const P="11111111-1111-4111-8111-111111111111",W="22222222-2222-4222-8222-222222222222",I="33333333-3333-4333-8333-333333333333";
const env={MULTICA_PROJECT_ID:P,MULTICA_WORKSPACE_ID:W,MULTICA_PAT:"mul_test_dummy_only",MCP_ACCESS_TOKEN:"a".repeat(64)};
const issue={id:I,project_id:P};
const json=x=>Response.json(x);
test("configuration fails closed",()=>{
  assert.equal(configured(env),true);
  for(const key of Object.keys(env))assert.equal(configured({...env,[key]:"replace-me"}),false);
});
test("bearer secret must be exact",async()=>{
  const s=env.MCP_ACCESS_TOKEN;
  assert.equal(await authorized("Bearer "+s,s),true);
  assert.equal(await authorized("Bearer "+"b".repeat(64),s),false);
  assert.equal(await authorized(null,s),false);
  assert.equal(await authorized("Bearer short","short"),false);
});
test("fixed origin, GET only, workspace pin, checks before and after subresource",async()=>{
  const calls=[];
  const r=await execute("get_issue_comments",{issue_id:I},env,async(u,o)=>{
    calls.push(u.pathname);assert.equal(u.origin,"https://api.multica.ai");assert.equal(o.method,"GET");assert.equal(o.redirect,"manual");assert.equal(o.headers["X-Workspace-ID"],W);
    return json(calls.length===2?[{body:"test"}]:issue);
  });
  assert.deepEqual(calls,["/api/issues/"+I,"/api/issues/"+I+"/comments","/api/issues/"+I]);assert.equal(r.data[0].body,"test");
});
test("foreign project stops before comments",async()=>{
  let n=0;await assert.rejects(execute("get_issue_comments",{issue_id:I},env,async()=>{n++;return json({...issue,project_id:W});}),/outside allowed project/);assert.equal(n,1);
});
test("detects issue moved during read",async()=>{
  let n=0;await assert.rejects(execute("get_issue_comments",{issue_id:I},env,async()=>json(++n===1?issue:n===2?[{body:"test"}]:{...issue,project_id:W})),/outside allowed project/);assert.equal(n,3);
});
test("malformed UUID and unknown operation never fetch",async()=>{
  const f=()=>assert.fail("fetch called");
  await assert.rejects(execute("get_issue",{issue_id:"../../me"},env,f));
  await assert.rejects(execute("create_issue",{},env,f));
});
test("foreign or unknown issue membership fails closed",async()=>{
  for(const value of [{issues:[{id:I}]},{issues:[{...issue,project_id:W}]}])await assert.rejects(execute("list_issues",{},env,async()=>json(value)),/Unexpected issue project/);
});
test("valid list forwards pagination",async()=>{
  const r=await execute("list_issues",{limit:10,offset:20},env,async u=>{assert.equal(u.searchParams.get("project_id"),P);assert.equal(u.searchParams.get("limit"),"10");return json({issues:[issue]});});assert.equal(r.data.returned,1);
});
test("structured and exact configured secrets filtered",()=>{
  assert.deepEqual(redact({apiKey:"x",nested:{token:"y"},body:"mul_abcdefghijklmnop "+env.MCP_ACCESS_TOKEN},[env.MCP_ACCESS_TOKEN]),{nested:{},body:"[REDACTED] [REDACTED]"});
});
test("upstream errors never echo body",async()=>{
  await assert.rejects(execute("get_issue",{issue_id:I},env,async()=>new Response("secret",{status:403})),{message:"Multica API HTTP 403"});
});
test("bounded response",async()=>{
  await assert.rejects(execute("get_issue",{issue_id:I},env,async()=>new Response("x".repeat(524289))),/exceeds 512 KiB/);
});

test("workspace slug uses native slug header and keeps project scope",async()=>{
 const slugEnv={...env,MULTICA_WORKSPACE_ID:"example-team"};
 assert.equal(configured(slugEnv),true);
 await execute("get_issue",{issue_id:I},slugEnv,async(u,o)=>{
   assert.equal(o.headers["X-Workspace-Slug"],"example-team");
   assert.equal(o.headers["X-Workspace-ID"],undefined);
   return json(issue);
 });
 for(const invalid of ["replace-me","https://example.test/team","team/other","team\nother"," "])assert.equal(configured({...env,MULTICA_WORKSPACE_ID:invalid}),false);
});

test("upstream redirects are refused and never followed",async()=>{
 let n=0;await assert.rejects(execute("get_issue",{issue_id:I},env,async(u,o)=>{n++;assert.equal(o.redirect,"manual");return new Response(null,{status:302,headers:{Location:"https://example.invalid/secret"}});}),/Upstream redirect refused/);assert.equal(n,1);
});
