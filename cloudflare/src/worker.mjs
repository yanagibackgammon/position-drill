import { verifyGoogleClaims, newSessionToken, tokenHash } from "./auth.mjs";

const SESSION_SECONDS = 30 * 86400;
const REAUTH_SECONDS = 300;
const NONCE = /^[0-9a-f]{64}$/;
const FEATURES = ["account-erasure","generation-bound-sync","nonce-replay-protection","fresh-erasure-auth","cursor-anchor","db-health"];
const MAX_BODY = 96 * 1024;
const MAX_EVENTS = 32;
const PAGE_SIZE = 256;
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BAD_KEYS = new Set(["__proto__","prototype","constructor"]);
const PATHS = new Set(["/health","/health/db","/v1/session","/v1/sync","/v1/account"]);
class HttpError extends Error {
  constructor(status,code){super(code);this.status=status;this.code=code;}
}
const fail = (status,code) => {throw new HttpError(status,code);};
const nowSeconds = () => Math.floor(Date.now()/1000);
const plain = v => !!v && typeof v==="object" && !Array.isArray(v);

function response(origin, status, data, retryAfter) {
  const headers = {"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Vary":"Origin"};
  if(retryAfter){headers["Retry-After"]=String(retryAfter);headers["Access-Control-Expose-Headers"]="Retry-After";}
  if(origin)headers["Access-Control-Allow-Origin"]=origin;
  if(status===204)return new Response(null,{status,headers});
  headers["Content-Type"]="application/json; charset=utf-8";
  return new Response(JSON.stringify(data),{status,headers});
}
async function readJson(req) {
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get("Content-Type")||""))fail(415,"json_required");
  if(Number(req.headers.get("Content-Length"))>MAX_BODY)fail(413,"body_too_large");
  if(!req.body)fail(400,"invalid_json");
  const reader=req.body.getReader(), chunks=[];
  let size=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_BODY){await reader.cancel();fail(413,"body_too_large");}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const bytes=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let data;
  try{data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}
  catch{fail(400,"invalid_json");}
  if(!plain(data))fail(400,"invalid_json");
  return data;
}
function validDay(day) {
  if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
  const time=Date.parse(day+"T00:00:00Z");
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===day;
}
function validKey(key) {
  return typeof key==="string"&&key.length>0&&key.length<=1024&&!BAD_KEYS.has(key)&&
    !/[\x00-\x1f\x7f]/.test(key);
}
const count = n => Number.isSafeInteger(n)&&n>=0&&n<=1000000000;

export function validateSync(data) {
  if(!Number.isSafeInteger(data.cursor)||data.cursor<0||
     !Array.isArray(data.events)||data.events.length>MAX_EVENTS)fail(400,"invalid_sync");
  const ids=new Set();
  const events=data.events.map(e=>{
    if(!plain(e)||typeof e.id!=="string"||!EVENT_ID.test(e.id)||
       !["answer","legacy-progress","legacy-daily"].includes(e.kind)||
       !count(e.correct)||!count(e.wrong))fail(400,"invalid_event");
    const id=e.id.toLowerCase();
    if(ids.has(id))fail(400,"duplicate_batch_id");
    ids.add(id);
    if(e.kind==="answer"&&(!validKey(e.positionKey)||!validDay(e.day)||e.correct+e.wrong!==1))fail(400,"invalid_answer");
    if(e.kind==="legacy-progress"&&(!validKey(e.positionKey)||e.day!==""))fail(400,"invalid_legacy_progress");
    if(e.kind==="legacy-daily"&&(e.positionKey!==""||!validDay(e.day)))fail(400,"invalid_legacy_daily");
    return {id,kind:e.kind,positionKey:e.positionKey,day:e.day,correct:e.correct,wrong:e.wrong};
  });
  return {cursor:data.cursor,events};
}
async function session(req,env) {
  const match=/^Bearer ([0-9a-f]{64})$/.exec(req.headers.get("Authorization")||"");
  if(!match)fail(401,"sign_in_required");
  const hash=await tokenHash(match[1]);
  const row=await env.DB.prepare("SELECT s.user_id, s.expires_at, s.authenticated_at, s.nonce_verified, COALESCE(g.generation,'legacy') AS generation FROM sessions s LEFT JOIN account_generations g ON g.user_id=s.user_id WHERE s.token_hash=? AND s.expires_at>?")
    .bind(hash,nowSeconds()).first();
  if(!row)fail(401,"session_expired");
  return {userId:row.user_id,hash,expiresAt:row.expires_at,generation:row.generation,authenticatedAt:row.authenticated_at,nonceVerified:!!row.nonce_verified};
}
const INSERT_EVENT = `INSERT INTO study_events(user_id,seq,event_id,kind,position_key,study_day,correct,wrong)
SELECT ?,COALESCE(MAX(seq),0)+1,?,?,?,?,?,? FROM study_events WHERE user_id=?
HAVING EXISTS (SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?)
AND (? IS NULL OR EXISTS (SELECT 1 FROM study_events WHERE user_id=? AND seq=? AND (event_id=? OR ? IS NULL)))
ON CONFLICT(user_id,event_id) DO NOTHING`;
const READ_EVENTS = `SELECT seq,event_id AS id,kind,position_key AS positionKey,study_day AS day,correct,wrong
FROM study_events WHERE user_id=? AND seq>? ORDER BY seq LIMIT ?`;

async function sync(req,env) {
  const auth=await session(req,env);
  if(env.ACCOUNT_LIMIT&&!(await env.ACCOUNT_LIMIT.limit({key:auth.userId})).success)fail(429,"rate_limited");
  const data=await readJson(req);
  const {cursor,events}=validateSync(data);
  if((data.generation??"legacy")!==auth.generation)fail(409,"account_generation_changed");
  const now=nowSeconds();
  // Old pages omit the anchor. New pages always attach their last confirmed
  // event ID; a rolled-back database must never silently accept stale cursors.
  const anchor=data.anchor??null;
  if(anchor!==null&&(typeof anchor!=="string"||!EVENT_ID.test(anchor)||cursor===0))fail(400,"invalid_anchor");
  // Check the session inside the write transaction, not just before it:
  // account erasure or logout may have revoked it concurrently.
  const statements=[env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?").bind(auth.hash,auth.userId,now)];
  statements.push(env.DB.prepare("SELECT event_id FROM study_events WHERE user_id=? AND seq=?").bind(auth.userId,cursor));
  // Validate the old cursor before writes, including nonce-less legacy clients
  // when their cursor exceeds the restored server history.
  const guardAnchor=cursor===0?null:(anchor||"");
  for(const e of events)statements.push(env.DB.prepare(INSERT_EVENT)
    .bind(auth.userId,e.id,e.kind,e.positionKey,e.day,e.correct,e.wrong,auth.userId,auth.hash,auth.userId,now,guardAnchor,auth.userId,cursor,anchor,anchor));
  statements.push(env.DB.prepare(READ_EVENTS).bind(auth.userId,cursor,PAGE_SIZE+1));
  let result;
  try{result=await env.DB.batch(statements);}
  catch(error){
    if(String(error?.message||"").includes("EVENT_ID_CONFLICT"))fail(409,"event_id_conflict");
    throw error;
  }
  if(!result[0].results?.length)fail(401,"session_expired");
  const prior=result[1].results?.[0]?.event_id;
  if(cursor>0&&(!prior||(anchor&&prior!==anchor)))fail(409,"cursor_diverged");
  const rows=result.at(-1).results||[];
  const page=rows.slice(0,PAGE_SIZE);
  return {accepted:events.map(e=>e.id),events:page,
    cursor:page.at(-1)?.seq??cursor,previousAnchor:prior??null,hasMore:rows.length>PAGE_SIZE};
}

// Injection is available only to local automated tests; production uses
// Google's real JWKS and the configured OAuth client ID.
export function createHandler(verify=verifyGoogleClaims) {
  return {async fetch(req,env){
    const path=new URL(req.url).pathname;
    const origin=req.headers.get("Origin");
    const allowed=origin===env.ALLOWED_ORIGIN?origin:null;
    // Health is intentionally database-free and contains no account details.
    if(path==="/health"&&req.method==="GET"){
      if(origin&&!allowed)return response(null,403,{error:"origin_denied"});
      return response(allowed,200,{service:"position-drill-sync",apiVersion:1,status:"ok",features:FEATURES});
    }
    if(path==="/health/db"&&req.method==="GET"){
      if(origin&&!allowed)return response(null,403,{error:"origin_denied"});
      try{
        if(env.SYNC_MAINTENANCE==="true")return response(allowed,503,{status:"maintenance"});
        // Read only schema metadata, never account rows.
        const row=await env.DB.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('sessions','study_events','account_generations','credential_uses')").bind().first();
        if(row?.n!==4)throw Error("Schema unavailable");
        return response(allowed,200,{status:"ok",schema:3,features:FEATURES});
      }catch{return response(allowed,503,{status:"unavailable"});}
    }
    if(!allowed)return response(null,403,{error:"origin_denied"});
    if(!PATHS.has(path))return response(allowed,404,{error:"not_found"});
    if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{
      "Access-Control-Allow-Origin":allowed,
      "Access-Control-Allow-Methods":"GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":"Authorization, Content-Type",
      "Access-Control-Max-Age":"600","Vary":"Origin"
    }});
    try{
      if(env.SYNC_MAINTENANCE==="true")fail(503,"maintenance");
      const source=req.headers.get("CF-Connecting-IP");
      if(source&&env.REQUEST_LIMIT&&!(await env.REQUEST_LIMIT.limit({key:source})).success)fail(429,"rate_limited");
      if(path==="/v1/session"&&req.method==="POST"){
        // Bound authentication abuse before fetching Google keys. IP is used
        // only as a transient Cloudflare limiter key, never persisted in D1.
        const ip=req.headers.get("CF-Connecting-IP");
        if(ip&&env.LOGIN_LIMIT&&!(await env.LOGIN_LIMIT.limit({key:ip})).success)fail(429,"rate_limited");
        const data=await readJson(req);
        let claims;
        try{claims=await verify(data.credential,env.GOOGLE_CLIENT_ID);}
        catch{fail(401,"google_auth_failed");}
        const {userId}=claims,now=nowSeconds();
        // A signed nonce must match the initiating browser's random value.
        // Legacy cached pages may still use a nonce-less ID token, but only
        // once per exact credential and never for destructive operations.
        const nonceVerified=typeof claims.nonce==="string"&&NONCE.test(claims.nonce)&&claims.nonce===data.nonce;
        if((claims.nonce!==undefined||data.nonce!==undefined)&&!nonceVerified)fail(401,"nonce_mismatch");
        if(!nonceVerified&&env.REQUIRE_NONCE==="true")fail(426,"reload_required");
        const proof=await tokenHash(nonceVerified?"nonce:"+claims.nonce:"legacy:"+data.credential);
        const token=newSessionToken(),hash=await tokenHash(token),expiresAt=now+SESSION_SECONDS;
        const result=await env.DB.batch([
          env.DB.prepare("DELETE FROM credential_uses WHERE expires_at<=?").bind(now),
          env.DB.prepare("INSERT OR IGNORE INTO credential_uses(proof_hash,session_hash,expires_at) VALUES (?,?,?)").bind(proof,hash,Math.max(now+60,claims.expiresAt+60)),
          env.DB.prepare("INSERT OR IGNORE INTO account_generations(user_id,generation) SELECT ?,? WHERE EXISTS (SELECT 1 FROM credential_uses WHERE proof_hash=? AND session_hash=?)").bind(userId,crypto.randomUUID(),proof,hash),
          env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND expires_at<=?").bind(userId,now),
          env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,authenticated_at,nonce_verified) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM credential_uses WHERE proof_hash=? AND session_hash=?)").bind(hash,userId,expiresAt,now,nonceVerified?1:0,proof,hash),
          env.DB.prepare("SELECT g.generation FROM account_generations g JOIN sessions s ON s.user_id=g.user_id WHERE s.token_hash=?").bind(hash)
        ]);
        if(!result.at(-1).results?.length)fail(401,"credential_replayed");
        return response(allowed,200,{token,userId,expiresAt,generation:result.at(-1).results[0].generation,authenticatedAt:now,nonceVerified});
      }
      if(path==="/v1/session"&&req.method==="GET"){
        const auth=await session(req,env);
        return response(allowed,200,{userId:auth.userId,expiresAt:auth.expiresAt,generation:auth.generation,authenticatedAt:auth.authenticatedAt,nonceVerified:auth.nonceVerified});
      }
      if(path==="/v1/session"&&req.method==="DELETE"){
        const auth=await session(req,env);
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash=? AND user_id=?").bind(auth.hash,auth.userId).run();
        return response(allowed,204,null);
      }
      if(path==="/v1/account"&&req.method==="DELETE"){
        const auth=await session(req,env);
        const now=nowSeconds();
        if(!auth.nonceVerified||auth.authenticatedAt<now-REAUTH_SECONDS)fail(428,"reauthentication_required");
        // Require the same still-valid session for every destructive statement.
        // Delete all account study records, generation and sessions atomically.
        const guard="EXISTS (SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?)";
        const result=await env.DB.batch([
          env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?").bind(auth.hash,auth.userId,now),
          env.DB.prepare("DELETE FROM study_events WHERE user_id=? AND "+guard).bind(auth.userId,auth.hash,auth.userId,now),
          env.DB.prepare("DELETE FROM account_generations WHERE user_id=? AND "+guard).bind(auth.userId,auth.hash,auth.userId,now),
          env.DB.prepare("WITH target AS MATERIALIZED (SELECT user_id FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?) DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM target)").bind(auth.hash,auth.userId,now)
        ]);
        if(!result[0].results?.length)fail(401,"session_expired");
        return response(allowed,204,null);
      }
      if(path==="/v1/sync"&&req.method==="POST")return response(allowed,200,await sync(req,env));
      return response(allowed,405,{error:"method_not_allowed"});
    }catch(error){
      if(error instanceof HttpError)return response(allowed,error.status,{error:error.code},error.status===429?60:undefined);
      // Free D1 daily quotas reset at midnight UTC. Return a safe retry hint
      // rather than encouraging every signed-in client to keep polling.
      if(/exceeded D1.s free tier daily row (read|write) limit/i.test(String(error?.message||""))){
        console.warn("Position Drill sync: D1 daily quota reached");
        const seconds=86400-(nowSeconds()%86400);
        return response(allowed,429,{error:"daily_quota_reached"},seconds);
      }
      // Do not log tokens, identifiers, answer payloads or raw database errors.
      console.warn("Position Drill sync: request failed");
      return response(allowed,503,{error:"temporarily_unavailable"});
    }
  },async scheduled(_event,env){
    if(env.SYNC_MAINTENANCE==="true")return;
    const now=nowSeconds();
    // Bounded cleanup preserves D1 free-tier write/query budgets.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at<=? LIMIT 500)").bind(now),
      env.DB.prepare("DELETE FROM credential_uses WHERE proof_hash IN (SELECT proof_hash FROM credential_uses WHERE expires_at<=? LIMIT 500)").bind(now)
    ]);
  }};
}
export default createHandler();
