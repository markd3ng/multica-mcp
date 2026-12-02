import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPair,exportJWK,SignJWT} from "jose";
import {oauthConfig,oauthGuard,oauthMetadata,METADATA_PATH,READ_SCOPE} from "../src/oauth.js";
const resource="https://gateway.example/mcp/oauth",issuer="https://identity.example/";
const env={ENABLE_OAUTH:"true",OAUTH_RESOURCE:resource,OAUTH_ISSUER:issuer,OAUTH_JWKS_URL:issuer+".well-known/jwks.json",OAUTH_SUBJECT:"user|owner",MULTICA_WORKSPACE_ID:"example-team",MULTICA_PROJECT_ID:"11111111-1111-4111-8111-111111111111",MULTICA_PAT:"mul_test_dummy_only",MCP_ACCESS_TOKEN:"a".repeat(64)};
const {publicKey,privateKey}=await generateKeyPair("RS256",{extractable:true});
const jwk={...await exportJWK(publicKey),kid:"key-1",alg:"RS256",use:"sig"};
const fetcher=async(url,init)=>{assert.equal(String(url),env.OAUTH_JWKS_URL);assert.equal(init.redirect,"manual");return Response.json({keys:[jwk]});};
const none=()=>assert.fail("unexpected fetch");
const req=(token,url=resource,extra={})=>new Request(url,{headers:{...(token?{Authorization:"Bearer "+token}:{}),...extra}});
const token=async({sub=env.OAUTH_SUBJECT,aud=resource,iss=issuer,scope=READ_SCOPE,exp="5m"}={})=>new SignJWT({scope}).setProtectedHeader({alg:"RS256",kid:"key-1",typ:"at+jwt"}).setIssuer(iss).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime(exp).sign(privateKey);
test("OAuth is optional; discovery exposes only public configuration",async()=>{
 assert.equal(oauthConfig({...env,ENABLE_OAUTH:"false"}),null);
 assert.equal((await oauthGuard(req(),{...env,ENABLE_OAUTH:"false"},none)).status,404);
 assert.equal((await oauthGuard(req(),{...env,OAUTH_SUBJECT:""},none)).status,503);
 const r=oauthMetadata(new Request("https://gateway.example"+METADATA_PATH),env);
 assert.equal(r.status,200);const body=await r.json();assert.deepEqual(body,{resource,authorization_servers:[issuer],scopes_supported:[READ_SCOPE],bearer_methods_supported:["header"]});
 assert.ok(!JSON.stringify(body).includes(env.OAUTH_SUBJECT));
 assert.equal(oauthMetadata(new Request("https://wrong.example"+METADATA_PATH),env).status,404);
});
test("OAuth accepts signed access token only for configured owner, issuer and resource",async()=>{
 assert.equal(await oauthGuard(req(await token()),env,fetcher),null);
 for(const args of [{sub:"other"},{aud:"https://other.example/mcp"},{iss:"https://other.example/"},{exp:"-1m"}]){
  const r=await oauthGuard(req(await token(args)),env,fetcher);assert.equal(r.status,401);
 }
 const r=await oauthGuard(req(await token({scope:"other:read"})),env,fetcher);assert.equal(r.status,403);assert.match(r.headers.get("www-authenticate"),/insufficient_scope/);
});
test("OAuth challenges without exposing credentials; rejects static key, origin and wrong resource",async()=>{
 for(const t of [undefined,env.MCP_ACCESS_TOKEN,"x.y.z"]){
  const r=await oauthGuard(req(t),env,t==="x.y.z"?fetcher:none);
  assert.equal(r.status,401);assert.match(r.headers.get("www-authenticate"),/resource_metadata=/);assert.ok(!(await r.text()).includes(env.MCP_ACCESS_TOKEN));
 }
 assert.equal((await oauthGuard(req(await token(),resource,{Origin:"https://evil.example"}),env,none)).status,403);
 assert.equal((await oauthGuard(req(await token(),resource+"?x=1"),env,none)).status,400);
 const bad=await token();const parts=bad.split(".");parts[2]=(parts[2][0]==="A"?"B":"A")+parts[2].slice(1);
 assert.equal((await oauthGuard(req(parts.join(".")),env,fetcher)).status,401);
 assert.equal((await oauthGuard(req(await token()),env,async()=>new Response(null,{status:302,headers:{Location:"https://evil.example/"}}))).status,401);
});
