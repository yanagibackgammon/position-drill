const assert=require("node:assert/strict");
const vm=require("node:vm");
const {webcrypto}=require("node:crypto");
const {frontendSource}=require("./frontend_source");
const source=frontendSource().replace(/\nstart\(\);\s*$/,"\n");
const element=()=>({hidden:true,textContent:"",classList:{add(){},remove(){},toggle(){}},style:{},querySelector(){return element()},querySelectorAll(){return []},addEventListener(){},setAttribute(){}});
const makeStorage=()=>{const values=new Map();return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};};
const ctx={console,URL,Date,Math,Map,Set,crypto:webcrypto,window:{location:{href:"https://example.test/position-drill/"},setTimeout(){return 0},clearTimeout(){}},document:{getElementById:element,querySelector:element,querySelectorAll:()=>[]},localStorage:makeStorage(),sessionStorage:makeStorage(),Image:function(){}};
vm.createContext(ctx);vm.runInContext(source,ctx);
const run=s=>vm.runInContext(s,ctx);

// Persistent app session, legacy migration, and protection against a stale tab.
const key=run("CLOUD_SESSION_KEY");
const a={userId:"111",token:"a".repeat(64),expiresAt:Math.floor(Date.now()/1000)+86400,generation:"legacy",picture:"https://lh3.googleusercontent.com/photo"};
const b={...a,token:"b".repeat(64)};
ctx.savedA=a;ctx.savedB=b;
ctx.sessionStorage.setItem(key,JSON.stringify(a));
assert.equal(run("cloudLoadSession().token"),a.token);
assert.equal(JSON.parse(ctx.localStorage.getItem(key)).token,a.token);
assert.equal(ctx.sessionStorage.getItem(key),null);
run("cloudSaveSession(savedB)");
assert.equal(run("cloudLoadSession().token"),b.token);
run("cloudSaveSession(null,savedA.token)");
assert.equal(run("cloudLoadSession().token"),b.token,"stale tab cannot clear the newer session");
run("cloudSaveSession(null,savedB.token)");
assert.equal(run("cloudLoadSession()"),null);
ctx.sessionStorage.setItem(key,JSON.stringify(a));
assert.equal(run("cloudLoadSession()"),null,"signed-out marker blocks a legacy tab from restoring");
assert.equal(ctx.sessionStorage.getItem(key),null);
assert.equal(ctx.localStorage.getItem(key),"null");
const persistent=ctx.localStorage;
ctx.localStorage={getItem(){throw Error("blocked")},setItem(){throw Error("blocked")}};
run("cloudSaveSession(savedA)");
assert.equal(run("cloudLoadSession().token"),a.token,"tab-only fallback when persistent storage is blocked");
run("cloudSaveSession(null,savedA.token)");
assert.equal(run("cloudLoadSession()"),null);
ctx.localStorage=persistent;
console.log("ok - persistent session, migration, logout marker, stale-tab protection and storage fallback");

run(`
  const q={id:"old",xgid:"abc",decisionKind:"checker"};
  const k=progressKey(q),day="2026-12-12";
  const s=blankCloudSnapshot();
  const e1={id:crypto.randomUUID(),kind:"answer",positionKey:k,day,correct:1,wrong:0};
  const e2={id:crypto.randomUUID(),kind:"answer",positionKey:k,day,correct:0,wrong:1};
  const base={id:crypto.randomUUID(),kind:"legacy-progress",positionKey:k,day:"",correct:10,wrong:5};
  const older={...base,id:crypto.randomUUID(),correct:8,wrong:7};
  s.pending=[e1,e2,base,older];
`);
const view=()=>JSON.parse(run("JSON.stringify(cloudStudyView(s,day))"));
assert.deepEqual(view().progress["xgid:checker:abc"],{correct:11,wrong:8});
assert.deepEqual(view().daily,{day:"2026-12-12",correct:1,wrong:1});
// Acknowledged event beyond the returned page stays pending until seen.
run('cloudApplyPage(s,{accepted:[e2.id],events:[{...e1,seq:1}],cursor:1,hasMore:false},0,[e2])');
assert.equal(run("s.pending.length"),3);
assert.deepEqual(view().progress["xgid:checker:abc"],{correct:11,wrong:8});
run('cloudApplyPage(s,{accepted:[],events:[{...e2,seq:2},{...base,seq:3},{...older,seq:4}],cursor:4,hasMore:false},1,[])');
assert.equal(run("s.pending.length"),0);
assert.deepEqual(view().progress["xgid:checker:abc"],{correct:11,wrong:8});
// Another tab receiving the same page cannot count any event twice.
run('cloudApplyPage(s,{accepted:[],events:[{...e1,seq:1},{...e2,seq:2}],cursor:2,hasMore:false},0,[])');
assert.deepEqual(view().progress["xgid:checker:abc"],{correct:11,wrong:8});
assert.throws(()=>run('cloudApplyPage(s,{accepted:[],events:[{...e1,seq:6}],cursor:6,hasMore:false},4,[])'));
assert.throws(()=>run('cloudValidatedSnapshot({format:1,pending:[]})'));
assert.equal(run('cloudLegacyEvents({old:{correct:10,wrong:7}}, {day,correct:0,wrong:0}, s,[q]).length'),0);
assert.equal(run('cloudLegacyEvents({old:{correct:12,wrong:7}}, {day,correct:2,wrong:0}, s,[q]).length'),2);
assert.notEqual(run('cloudStoreKey("123")'),run('cloudStoreKey("456")'));
console.log("ok - account snapshots, pending retries, duplicate pages, canonical legacy import, account isolation");

assert.equal(run('cloudSnapshotForAccount(null,{generation:"legacy"}).generation'),"legacy");
assert.throws(()=>run('cloudSnapshotForAccount({...blankCloudSnapshot("deleted")},{generation:"legacy"})'));
assert.throws(()=>run('cloudSnapshotForAccount({...blankCloudSnapshot("new")},{generation:"old"})'));

assert.equal(run("s.anchor===older.id"),true);
assert.match(run("cloudNewNonce()"),/^[0-9a-f]{64}$/);
assert.notEqual(run("cloudNewNonce()"),run("cloudNewNonce()"));

assert.throws(()=>run('cloudValidatedSnapshot({...blankCloudSnapshot(),base:{[k]:{correct:-1,wrong:0}}})'));
const large=JSON.parse(run(`JSON.stringify((()=>{
  const start=Date.now(),x=blankCloudSnapshot();
  for(let i=0;i<50000;i++)x.base["position-"+i]={correct:2,wrong:1};
  for(let i=0;i<4096;i++)x.pending.push({id:crypto.randomUUID(),kind:"answer",positionKey:"position-"+i,day,correct:1,wrong:0});
  const all=x.pending.slice();
  for(let i=0;i<all.length;i+=256){
    const events=all.slice(i,i+256).map((e,j)=>({...e,seq:i+j+1}));
    cloudApplyPage(x,{accepted:[],events,cursor:i+events.length,hasMore:i+events.length<all.length},i,[]);
  }
  const view=cloudStudyView(cloudValidatedSnapshot(x),day);
  return {count:Object.keys(view.progress).length,daily:view.daily.correct,pending:x.pending.length,cursor:x.cursor,ms:Date.now()-start};
})())`));
assert.equal(large.count,50000);assert.equal(large.daily,4096);assert.equal(large.pending,0);assert.equal(large.cursor,4096);
console.log("Large account aggregate fixture:",large);
