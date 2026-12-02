import {createRemoteJWKSet,jwtVerify,customFetch} from "jose";
import {configured,workerFetch} from "./core.js";
import {response} from "./rest.js";
export const OAUTH_PATH="/mcp/oauth";
export const METADATA_PATH="/.well-known/oauth-protected-resource"+OAUTH_PATH;
export const READ_SCOPE="multica:read";
function httpsURL(value){
 try{const u=new URL(value);return u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash?u:null;}catch{return null;}
}
export function oauthConfig(env){
 if(env.ENABLE_OAUTH!=="true"||env.ENABLE_MCP==="false")return null;
 const issuer=httpsURL(env.OAUTH_ISSUER),jwks=httpsURL(env.OAUTH_JWKS_URL),resource=httpsURL(env.OAUTH_RESOURCE);
 if(!issuer||!jwks||!resource||issuer.origin!==jwks.origin||resource.pathname!==OAUTH_PATH||resource.href!==env.OAUTH_RESOURCE||typeof env.OAUTH_SUBJECT!=="string"||!env.OAUTH_SUBJECT.trim()||env.OAUTH_SUBJECT.length>512)return null;
 return {issuer:env.OAUTH_ISSUER,jwks:jwks.href,resource:resource.href,subject:env.OAUTH_SUBJECT,metadata:resource.origin+METADATA_PATH};
}
export function oauthMetadata(request,env){
 const c=oauthConfig(env);
 if(!c||!configured(env)||new URL(request.url).origin!==new URL(c.resource).origin)return response({error:"not_found"},404);
 if(request.method!=="GET")return response({error:"method_not_allowed"},405,{Allow:"GET"});
 return response({resource:c.resource,authorization_servers:[c.issuer],scopes_supported:[READ_SCOPE],bearer_methods_supported:["header"]});
}
export async function oauthGuard(request,env,fetcher=workerFetch){
 if(env.ENABLE_OAUTH!=="true"||env.ENABLE_MCP==="false")return response({error:"oauth_disabled"},404);
 const c=oauthConfig(env);
 if(!c||!configured(env))return response({error:"service_not_configured"},503);
 const url=new URL(request.url);
 if(url.origin+url.pathname!==c.resource||url.search)return response({error:"invalid_resource"},400);
 if(request.headers.has("Origin"))return response({error:"browser_origin_not_allowed"},403);
 const challenge=(code,status)=>response({error:code},status,{"WWW-Authenticate":'Bearer resource_metadata="'+c.metadata+'", scope="'+READ_SCOPE+'", error="'+code+'"'});
 const header=request.headers.get("Authorization")??"";
 if(!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(header)||header.length>8192)return challenge("invalid_token",401);
 try{
  const jwks=createRemoteJWKSet(new URL(c.jwks),{timeoutDuration:5000,[customFetch]:(input,init)=>fetcher(input,{...init,redirect:"manual"})});
  const {payload}=await jwtVerify(header.slice(7),jwks,{issuer:c.issuer,audience:c.resource,subject:c.subject,algorithms:["RS256"],requiredClaims:["exp","iat","sub"],clockTolerance:5});
  if(typeof payload.scope!=="string"||!payload.scope.split(/\s+/).includes(READ_SCOPE))return challenge("insufficient_scope",403);
  return null;
 }catch{return challenge("invalid_token",401);}
}
