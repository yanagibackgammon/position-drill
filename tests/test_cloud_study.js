const assert=require("node:assert/strict");
const vm=require("node:vm");
const {webcrypto}=require("node:crypto");
const {frontendSource}=require("./frontend_source");
const source=frontendSource().replace(/\nstart\(\);\s*$/,"\n");
const element=()=>({hidden:true,textContent:"",classList:{add(){},remove(){},toggle(){}},style:{},querySelector(){return element()},querySelectorAll(){return []},addEventListener(){},setAttribute(){}});
const ctx={console,URL,Date,Math,Map,Set,crypto:webcrypto,window:{location:{href:"https://example.test/position-drill/"},setTimeout(){return 0},clearTimeout(){}},document:{getElementById:element,querySelector:element,querySelectorAll:()=>[]},localStorage:{getItem(){return null},setItem(){}},Image:function(){}};
vm.createContext(ctx);vm.runInContext(source,ctx);
const run=s=>vm.runInContext(s,ctx);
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

const backup=JSON.parse(run('JSON.stringify(validateHistoryBackup({format:HISTORY_BACKUP_FORMAT,version:1,source:"cloud",progress:{[k]:{correct:11,wrong:8}},daily:{[day]:{correct:1,wrong:1}}}))'));
assert.equal(backup.progress["xgid:checker:abc"].correct,11);
assert.throws(()=>run('validateHistoryBackup({format:HISTORY_BACKUP_FORMAT,version:1,source:"cloud",progress:JSON.parse(\'{"__proto__":{"correct":1,"wrong":0}}\'),daily:{}})'));
assert.throws(()=>run('validateHistoryBackup({format:HISTORY_BACKUP_FORMAT,version:1,source:"device",progress:{[k]:{correct:-1,wrong:0}},daily:{}})'));
assert.throws(()=>run('validateHistoryBackup({format:HISTORY_BACKUP_FORMAT,version:1,source:"device",progress:{},daily:{"2026-02-30":{correct:1,wrong:0}}})'));
assert.equal(run('historyDailyMap(s)[day].correct'),1);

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
