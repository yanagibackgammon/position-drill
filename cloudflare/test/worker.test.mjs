import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { generateKeyPair, SignJWT } from "jose";
import { verifyGoogleCredential,verifyGoogleClaims,tokenHash } from "../src/auth.mjs";
import { createHandler } from "../src/worker.mjs";

const origin="https://yanagibackgammon.github.io";
const audience="test.apps.googleusercontent.com";
function fixture(){
  const sql=new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../migrations/0001_sync.sql",import.meta.url),"utf8"));
  sql.exec(readFileSync(new URL("../migrations/0002_account_generation.sql",import.meta.url),"utf8"));
  sql.exec(readFileSync(new URL("../migrations/0003_auth_replay.sql",import.meta.url),"utf8"));
  const generations=new Map();
  const DB={
    prepare(query){return {bind(...args){return {
      first:async()=>sql.prepare(query).get(...args)||null,
      run:async()=>sql.prepare(query).run(...args),
      execute:()=>({results:/^\s*SELECT/i.test(query)?sql.prepare(query).all(...args):(sql.prepare(query).run(...args),[])})
    };}};},
    async batch(stmts){sql.exec("BEGIN");try{const r=stmts.map(s=>s.execute());sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}
  };
  const env={DB,ALLOWED_ORIGIN:origin,GOOGLE_CLIENT_ID:audience};
  const handler=createHandler(async token=>{
    const [who,nonce]=String(token).split(":");
    if(!["alice","bob"].includes(who))throw Error("invalid");
    return {userId:who==="alice"?"111":"222",nonce:nonce||undefined,expiresAt:Math.floor(Date.now()/1000)+3600};
  });
  async function call(path,method="GET",body,token,requestOrigin=origin){
    return handler.fetch(new Request("https://sync.example.test"+path,{method,headers:{
      ...(requestOrigin?{Origin:requestOrigin}:{}),
      ...(body!==undefined?{"Content-Type":"application/json"}:{}),
      ...(token?{Authorization:"Bearer "+token}:{}),
    },...(body!==undefined?{body:JSON.stringify(body)}:{})}),env);
  }
  const login=async who=>{const nonce=crypto.randomUUID().replaceAll("-","")+crypto.randomUUID().replaceAll("-","");const r=await call("/v1/session","POST",{credential:who+":"+nonce,nonce});assert.equal(r.status,200);const result=await r.json();generations.set(result.token,result.generation);return result;};
  const send=async(token,events=[],cursor=0)=>{const r=await call("/v1/sync","POST",{cursor,events,generation:generations.get(token)},token);assert.equal(r.status,200);return r.json();};
  return {sql,call,login,send,env,handler};
}
const event=(overrides={})=>({id:crypto.randomUUID(),kind:"answer",positionKey:"xgid:checker:TEST",day:"2026-12-12",correct:1,wrong:0,...overrides});

test("Google signature, audience, issuer, expiry and subject validation",async()=>{
  const {publicKey,privateKey}=await generateKeyPair("RS256");
  const sign=(overrides={})=>new SignJWT({sub:"123456",...overrides})
    .setProtectedHeader({alg:"RS256"}).setIssuer("https://accounts.google.com")
    .setAudience(audience).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  assert.equal(await verifyGoogleCredential(await sign(),audience,publicKey),"123456");
  const nonce="a".repeat(64);
  assert.equal((await verifyGoogleClaims(await sign({nonce}),audience,publicKey)).nonce,nonce);
  await assert.rejects(verifyGoogleCredential(await sign(),"wrong",publicKey));
  await assert.rejects(verifyGoogleCredential(await sign({sub:"bad"}),audience,publicKey));
  await assert.rejects(verifyGoogleCredential(await sign({azp:"wrong"}),audience,publicKey));
  const expired=await new SignJWT({sub:"123456"}).setProtectedHeader({alg:"RS256"}).setIssuer("accounts.google.com").setAudience(audience).setIssuedAt(Math.floor(Date.now()/1000)-3600).setExpirationTime(Math.floor(Date.now()/1000)-60).sign(privateKey);
  await assert.rejects(verifyGoogleCredential(expired,audience,publicKey));
  const wrongIssuer=await new SignJWT({sub:"123456"}).setProtectedHeader({alg:"RS256"}).setIssuer("https://example.com").setAudience(audience).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  await assert.rejects(verifyGoogleCredential(wrongIssuer,audience,publicKey));
});
test("two devices share only their account; retries and incremental cursors",async()=>{
  const {sql,login,send,call}=fixture();
  const a=await login("alice"),a2=await login("alice"),b=await login("bob");
  assert.equal(a.userId,a2.userId);assert.notEqual(a.userId,b.userId);
  assert.equal(sql.prepare("SELECT token_hash FROM sessions WHERE token_hash=?").get(a.token),undefined);
  assert.ok(sql.prepare("SELECT token_hash FROM sessions WHERE token_hash=?").get(await tokenHash(a.token)));
  const one=event(),two=event({correct:0,wrong:1});
  const first=await send(a.token,[one]);assert.equal(first.cursor,1);
  assert.deepEqual(first.accepted,[one.id]);
  assert.equal((await send(a.token,[one])).events.length,1);
  const second=await send(a2.token,[two],1);assert.equal(second.cursor,2);
  assert.equal(second.events[0].id,two.id);
  assert.equal((await send(a.token,[],1)).events.length,1);
  assert.equal((await send(b.token)).events.length,0);
  assert.equal((await send(b.token,[one])).cursor,1);
  const conflict=await call("/v1/sync","POST",{cursor:0,events:[event(),{...one,correct:0,wrong:1}],generation:a.generation},a.token);
  assert.equal(conflict.status,409);
  assert.equal((await send(a.token)).events.length,2,"conflicting batch rolled back");
  assert.equal((await call("/v1/session","DELETE",undefined,a.token)).status,204);
  assert.equal((await call("/v1/sync","POST",{cursor:0,events:[]},a.token)).status,401);
  assert.equal((await send(a2.token)).events.length,2,"other device remains signed in");
  sql.close();
});
test("auth, origin, expired sessions, bounded input and legacy data",async()=>{
  const {sql,call,login,send}=fixture();
  assert.equal((await call("/health","GET",undefined,undefined,null)).status,200);
  assert.equal((await call("/v1/session","POST",{credential:"alice"},undefined,"https://evil.test")).status,403);
  const preflight=await call("/v1/sync","OPTIONS");assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"),origin);
  assert.equal((await call("/v1/session","POST",{credential:"bad"})).status,401);
  const a=await login("alice");
  assert.equal((await call("/v1/sync","POST",{cursor:0,events:[]})).status,401);
  for(const invalid of [
    {cursor:-1,events:[]},
    {cursor:0,events:Array.from({length:33},()=>event())},
    {cursor:0,events:[event({day:"2026-02-30"})]},
    {cursor:0,events:[event({positionKey:"__proto__"})]},
    {cursor:0,events:[event({correct:2})]},
    {cursor:0,events:[event({positionKey:"x".repeat(100000)})]}
  ])assert.ok([400,413].includes((await call("/v1/sync","POST",invalid,a.token)).status));
  const legacy=event({kind:"legacy-progress",day:"",correct:20,wrong:10});
  const daily=event({kind:"legacy-daily",positionKey:"",correct:2,wrong:3});
  await send(a.token,[legacy,daily]);
  assert.equal((await send(a.token,[legacy,daily])).events.length,2);
  sql.prepare("UPDATE sessions SET expires_at=0").run();
  assert.equal((await call("/v1/session","GET",undefined,a.token)).status,401);
  sql.close();
});
test("pagination has no gaps and retries do not advance cursor",async()=>{
  const {sql,login,send}=fixture();
  const a=await login("alice");
  for(let i=0;i<9;i++)await send(a.token,Array.from({length:32},()=>event()));
  const p=await send(a.token);assert.equal(p.events.length,256);assert.equal(p.hasMore,true);assert.equal(p.cursor,256);
  const q=await send(a.token,[],p.cursor);assert.equal(q.events.length,32);assert.equal(q.hasMore,false);assert.equal(q.cursor,288);
  assert.deepEqual([...p.events,...q.events].map(e=>e.seq),Array.from({length:288},(_,i)=>i+1));
  assert.equal((await send(a.token,[],q.cursor)).cursor,288);
  sql.close();
});

test("account erasure revokes every session, isolates other accounts and rejects old generations",async()=>{
  const {sql,login,send,call}=fixture();
  const a=await login("alice"),a2=await login("alice"),b=await login("bob");
  await send(a.token,[event()]);await send(b.token,[event()]);
  assert.equal((await call("/v1/account","DELETE",undefined)).status,401);
  assert.equal((await call("/v1/account","DELETE",undefined,a.token)).status,204);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM sessions WHERE user_id=?").get(a.userId).n,0);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM study_events WHERE user_id=?").get(a.userId).n,0);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM account_generations WHERE user_id=?").get(a.userId).n,0);
  assert.equal((await call("/v1/sync","POST",{cursor:0,events:[event()],generation:a2.generation},a2.token)).status,401);
  assert.equal((await send(b.token)).events.length,1);
  const fresh=await login("alice");
  assert.notEqual(fresh.generation,a.generation);
  assert.equal((await call("/v1/sync","POST",{cursor:0,events:[event()],generation:a.generation},fresh.token)).status,409);
  assert.equal((await send(fresh.token)).events.length,0);
  await send(fresh.token,[event()]);assert.equal((await send(fresh.token)).events.length,1);
  sql.close();
});

test("rate limiting and free quota errors return safe retry hints without writes",async()=>{
  const {sql,call,login,send,env}=fixture();
  const a=await login("alice");
  env.ACCOUNT_LIMIT={limit:async()=>({success:false})};
  let r=await call("/v1/sync","POST",{cursor:0,events:[event()],generation:a.generation},a.token);
  assert.equal(r.status,429);assert.equal(r.headers.get("Retry-After"),"60");
  assert.equal(r.headers.get("Access-Control-Expose-Headers"),"Retry-After");
  delete env.ACCOUNT_LIMIT;
  assert.equal((await send(a.token)).events.length,0);
  const batch=env.DB.batch;env.DB.batch=async()=>{throw Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit.");};
  r=await call("/v1/sync","POST",{cursor:0,events:[event()],generation:a.generation},a.token);
  assert.equal(r.status,429);assert.equal((await r.json()).error,"daily_quota_reached");
  assert.ok(Number(r.headers.get("Retry-After"))>0);
  env.DB.batch=batch;
  assert.equal((await send(a.token)).events.length,0);
  sql.close();
});

test("signed nonce is bound and single use; legacy credential replay and old deletion denied",async()=>{
  const {sql,call,login}=fixture();
  const nonce="a".repeat(64),credential="alice:"+nonce;
  assert.equal((await call("/v1/session","POST",{credential,nonce:"b".repeat(64)})).status,401);
  const first=await call("/v1/session","POST",{credential,nonce});assert.equal(first.status,200);
  assert.equal((await call("/v1/session","POST",{credential,nonce})).status,401);
  const legacy=await call("/v1/session","POST",{credential:"alice"});assert.equal(legacy.status,200);
  assert.equal((await call("/v1/session","POST",{credential:"alice"})).status,401);
  assert.equal((await call("/v1/account","DELETE",undefined,(await legacy.json()).token)).status,428);
  const a=await login("alice");
  sql.prepare("UPDATE sessions SET authenticated_at=0 WHERE token_hash=?").run(await tokenHash(a.token));
  assert.equal((await call("/v1/account","DELETE",undefined,a.token)).status,428);
  sql.close();
});
test("cursor mismatch after restore rejects writes and preserves existing data",async()=>{
  const {sql,call,login,send}=fixture();
  const a=await login("alice"),first=event();
  await send(a.token,[first]);
  const r=await call("/v1/sync","POST",{cursor:1,anchor:crypto.randomUUID(),events:[event()],generation:a.generation},a.token);
  assert.equal(r.status,409);assert.equal((await r.json()).error,"cursor_diverged");
  assert.equal((await send(a.token)).events.length,1);
  assert.equal((await call("/v1/sync","POST",{cursor:99,events:[event()],generation:a.generation},a.token)).status,409);
  assert.equal((await send(a.token)).events.length,1);
  assert.equal((await call("/health/db","GET",undefined,undefined,null)).status,200);
  sql.close();
});

test("simulated concurrent erasure revokes an already authenticated upload before its write batch",async()=>{
  const {sql,call,login,send,env}=fixture();
  const a=await login("alice"),b=await login("alice");
  await send(a.token,[event()]);
  const original=env.DB.batch;let first=true;
  env.DB.batch=async statements=>{
    if(first){first=false;
      assert.equal((await call("/v1/account","DELETE",undefined,a.token)).status,204);}
    return original.call(env.DB,statements);
  };
  const result=await call("/v1/sync","POST",{cursor:0,events:[event()],generation:b.generation},b.token);
  assert.equal(result.status,401);
  env.DB.batch=original;
  const fresh=await login("alice");
  assert.equal((await send(fresh.token)).events.length,0);
  sql.close();
});
test("large account pagination, duplicate retry, bounded cleanup and maintenance gate",async()=>{
  const {sql,call,login,send,env,handler}=fixture();
  const a=await login("alice");
  const started=performance.now(),events=Array.from({length:4096},()=>event());
  for(let i=0;i<events.length;i+=32)await send(a.token,events.slice(i,i+32));
  let cursor=0,seen=[];
  for(;;){
    const p=await send(a.token,[],cursor);
    seen.push(...p.events.map(e=>e.id));cursor=p.cursor;
    if(!p.hasMore)break;
  }
  assert.deepEqual(seen,events.map(e=>e.id));assert.equal(cursor,4096);
  await send(a.token,events.slice(0,32),cursor);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM study_events WHERE user_id=?").get(a.userId).n,4096);
  console.log("4096-event SQLite fixture duration ms:",Math.round(performance.now()-started));
  const b=await login("bob");
  sql.prepare("UPDATE sessions SET expires_at=0 WHERE token_hash=?").run(await tokenHash(b.token));
  sql.prepare("UPDATE credential_uses SET expires_at=0").run();
  await handler.scheduled({},env);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM credential_uses").get().n,0);
  assert.equal((await call("/v1/session","GET",undefined,b.token)).status,401);
  assert.equal((await call("/v1/session","GET",undefined,a.token)).status,200);
  env.SYNC_MAINTENANCE="true";
  assert.equal((await call("/health/db","GET",undefined,undefined,null)).status,503);
  assert.equal((await call("/v1/sync","POST",{cursor,events:[event()],generation:a.generation},a.token)).status,503);
  delete env.SYNC_MAINTENANCE;
  assert.equal((await send(a.token,[],cursor)).cursor,cursor);
  sql.close();
});
