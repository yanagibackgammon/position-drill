// Optional cloud study history. Guest records keep their original keys.
const CLOUD_API = "https://position-drill-sync.nobusukeyanagi-backgammon.workers.dev";
const CLOUD_GOOGLE_CLIENT = "635924754526-l0iahaoju77cpmi35sid2k169hm7mh21.apps.googleusercontent.com";
const CLOUD_SESSION_KEY = "position-drill-cloud-session-v1";
const CLOUD_CHANGE_KEY = "position-drill-cloud-change-v1";
const CLOUD_BATCH = 32;
const CLOUD_POLL_MS = 60000;
const CLOUD_FLUSH_MS = 5000;
const MOBILE_CLOUD_POLL_MS = 120000;
const MOBILE_CLOUD_FLUSH_MS = 15000;
let cloudAccount = null, cloudSnapshot = null, cloudSwitching = false;
let cloudTimer = null, cloudDueAt = 0, cloudBusy = null, cloudRetry = 0, cloudGooglePromise = null;
let cloudEnabled = false, cloudNotice = "", cloudRetryAfter = 0, cloudDeleteIntent = null;
function cloudNewNonce(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");}
function cloudCancelDelete(){
  if(!cloudDeleteIntent)return;
  cloudDeleteIntent=null;cloudNotice="";
  document.getElementById("cloud-google-button")?.replaceChildren();
  document.getElementById("board-google-button")?.replaceChildren();
  cloudRender();
}

function cloudStoreKey(userId) { return "position-drill-cloud-records-v1:"+userId; }
function blankCloudSnapshot(generation="legacy") {
  return {format:1, generation, revision:0, cursor:0, anchor:null, base:{}, answers:{}, baseDaily:{}, answersDaily:{}, pending:[]};
}
function cloudGeneration(account){return account?.generation||"legacy";}
function cloudSnapshotForAccount(raw,account){
  const snapshot=raw==null?blankCloudSnapshot(cloudGeneration(account)):cloudValidatedSnapshot(raw);
  if((snapshot.generation||"legacy")!==cloudGeneration(account))throw Error("Account generation changed");
  return snapshot;
}
// Only a fresh, server-verified login may replace an older generation.
async function cloudPrepareGeneration(account){
  const key=cloudStoreKey(account.userId);
  const result=await updateLocalDB([key],values=>{
    const raw=values.get(key);
    const generation=cloudGeneration(account);
    let previous;
    try{previous=cloudValidatedSnapshot(raw);}catch{
      // Confirmed aggregates can be replayed from the server. Do not discard
      // an invalid pending queue, and do not reuse a deleted generation.
      if(!raw||!Array.isArray(raw.pending)||!raw.pending.every(cloudValidEvent)||(raw.generation||"legacy")!==generation)throw Error("Local history needs recovery");
      const repaired=blankCloudSnapshot(generation);
      repaired.pending=raw.pending.slice();
      repaired.revision=Number.isSafeInteger(raw.revision)&&raw.revision>=0&&raw.revision<Number.MAX_SAFE_INTEGER?raw.revision+1:1;
      return {writes:[[key,repaired]],result:repaired};
    }
    if((previous.generation||"legacy")===generation)return {writes:[],result:previous};
    if(raw&&!account.generation)throw Error("Server version mismatch");
    const snapshot=blankCloudSnapshot(generation);
    snapshot.revision=previous.revision+1;
    return {writes:[[key,snapshot]],result:snapshot};
  });
  if(!result.ok)throw Error("Account storage unavailable");
  return result.result;
}
function cloudMap(v){return !!v&&typeof v==="object"&&!Array.isArray(v);}
function cloudCount(v){return Number.isSafeInteger(v)&&v>=0&&v<=1000000000;}
function cloudValidDay(v){
  if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const t=Date.parse(v+"T00:00:00Z");
  return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===v;
}
function cloudValidKey(v){return typeof v==="string"&&v.length>0&&v.length<=1024&&
  !["__proto__","constructor","prototype"].includes(v)&&!/[\x00-\x1f\x7f]/.test(v);}
function cloudValidEvent(e) {
  if(!cloudMap(e)||typeof e.id!=="string"||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(e.id))||
     !cloudCount(e.correct)||!cloudCount(e.wrong))return false;
  return e.kind==="answer"?cloudValidKey(e.positionKey)&&cloudValidDay(e.day)&&e.correct+e.wrong===1:
    e.kind==="legacy-progress"?cloudValidKey(e.positionKey)&&e.day==="":
    e.kind==="legacy-daily"&&e.positionKey===""&&cloudValidDay(e.day);
}
function cloudValidAggregateMap(value,keyCheck){
  return cloudMap(value)&&Object.entries(value).every(([key,r])=>keyCheck(key)&&cloudMap(r)&&
    Number.isSafeInteger(r.correct)&&r.correct>=0&&Number.isSafeInteger(r.wrong)&&r.wrong>=0);
}
function cloudValidatedSnapshot(raw) {
  if(raw===undefined||raw===null)return blankCloudSnapshot();
  if(raw.format!==1||!Number.isSafeInteger(raw.revision)||raw.revision<0||
      !Number.isSafeInteger(raw.cursor)||raw.cursor<0||
      !["base","answers"].every(k=>cloudValidAggregateMap(raw[k],cloudValidKey))||
      !["baseDaily","answersDaily"].every(k=>cloudValidAggregateMap(raw[k],cloudValidDay))||
      (raw.anchor!=null&&!/^[0-9a-f-]{36}$/.test(raw.anchor))||
      !Array.isArray(raw.pending)||!raw.pending.every(cloudValidEvent))throw Error("Invalid local account data");
  return raw;
}
function cloudAddRecord(a,b) {
  return {correct:Math.min(Number.MAX_SAFE_INTEGER,safeCount(a?.correct)+safeCount(b?.correct)),
          wrong:Math.min(Number.MAX_SAFE_INTEGER,safeCount(a?.wrong)+safeCount(b?.wrong))};
}
function cloudApplyEvent(snapshot,e){
  if(e.kind==="answer"){
    snapshot.answers[e.positionKey]=cloudAddRecord(snapshot.answers[e.positionKey],e);
    snapshot.answersDaily[e.day]=cloudAddRecord(snapshot.answersDaily[e.day],e);
  }else if(e.kind==="legacy-progress"){
    snapshot.base[e.positionKey]=mergedRecord(snapshot.base[e.positionKey],e);
  }else{
    snapshot.baseDaily[e.day]=mergedRecord(snapshot.baseDaily[e.day],e);
  }
}
// Materialize the confirmed aggregate plus unconfirmed events once. An
// upload acknowledgement alone never removes an event: the cursor must see it.
function cloudStudyView(snapshot,day=quizDayKey()){
  const base={...snapshot.base},answers={...snapshot.answers};
  let baseDay=mergedRecord(snapshot.baseDaily[day]),answerDay=mergedRecord(snapshot.answersDaily[day]);
  for(const e of snapshot.pending){
    if(e.kind==="answer"){
      answers[e.positionKey]=cloudAddRecord(answers[e.positionKey],e);
      if(e.day===day)answerDay=cloudAddRecord(answerDay,e);
    }else if(e.kind==="legacy-progress"){
      base[e.positionKey]=mergedRecord(base[e.positionKey],e);
    }else if(e.day===day)baseDay=mergedRecord(baseDay,e);
  }
  const progress=Object.fromEntries([...new Set([...Object.keys(base),...Object.keys(answers)])]
    .map(k=>[k,cloudAddRecord(base[k],answers[k])]));
  return {progress,daily:{day,...cloudAddRecord(baseDay,answerDay)}};
}
function cloudApplyPage(snapshot,page,requestCursor,submitted){
  if(!cloudMap(page)||!Array.isArray(page.events)||page.events.length>256||
    !Array.isArray(page.accepted)||page.accepted.length!==submitted.length||
    !submitted.every(e=>page.accepted.includes(e.id))||typeof page.hasMore!=="boolean")throw Error("Invalid sync response");
  if(snapshot.cursor===requestCursor&&snapshot.anchor&&page.previousAnchor!=null&&snapshot.anchor!==page.previousAnchor)throw Error("Cursor anchor mismatch");
  if(snapshot.cursor===requestCursor&&!snapshot.anchor&&page.previousAnchor) snapshot.anchor=page.previousAnchor;
  let expected=requestCursor;
  for(const e of page.events){
    if(!cloudValidEvent(e)||e.seq!==++expected)throw Error("Invalid event sequence");
  }
  if(page.cursor!==expected||(page.hasMore&&page.events.length!==256))throw Error("Invalid cursor");
  // A second tab might already have advanced the shared cursor.
  if(snapshot.cursor<requestCursor)throw Error("Local cursor changed");
  const seen=new Set();
  for(const e of page.events){
    if(e.seq>snapshot.cursor){
      if(e.seq!==snapshot.cursor+1)throw Error("Missing event");
      cloudApplyEvent(snapshot,e);
      snapshot.cursor=e.seq;snapshot.anchor=e.id;
    }
    seen.add(e.id);
  }
  snapshot.pending=snapshot.pending.filter(e=>!seen.has(e.id));
  return snapshot;
}
async function cloudMutate(account,updater){
  const key=cloudStoreKey(account.userId);
  const result=await updateLocalDB([key],values=>{
    const raw=values.get(key);
    if(raw&&(raw.generation||"legacy")!==cloudGeneration(account))return {writes:[],result:null};
    const snapshot=cloudSnapshotForAccount(raw,account);
    updater(snapshot);
    snapshot.revision++;
    return {writes:[[key,snapshot]],result:snapshot};
  });
  if(!result.ok)throw Error("Account data could not be saved on this device");
  if(!result.result){cloudLocalGenerationChanged(account);throw Error("Account generation changed");}
  // Signal only; do not put account identifiers or study records in localStorage.
  try{localStorage.setItem(CLOUD_CHANGE_KEY,crypto.randomUUID());}catch{}
  return result.result;
}
async function cloudRead(account){
  // A read/write transaction verifies durable storage is available. Do not
  // silently fall back to guest storage if it is unavailable.
  const key=cloudStoreKey(account.userId);
  const result=await updateLocalDB([key],values=>{
    const raw=values.get(key);
    if(raw&&(raw.generation||"legacy")!==cloudGeneration(account))return {writes:[],result:null};
    const snapshot=cloudSnapshotForAccount(raw,account);
    return {writes:[],result:snapshot};
  });
  if(!result.ok)throw Error("Account storage unavailable");
  if(!result.result){cloudLocalGenerationChanged(account);const error=Error("Account generation changed");error.code="account_generation_changed";throw error;}
  return result.result;
}
function cloudLocalGenerationChanged(account){
  if(cloudAccount!==account)return;
  account.needsLogin=true;
  cloudSaveSession(null,account.token);
  cloudNotice="Cloud account history changed. Sign in again.";
  // Do not continue displaying or writing a deleted generation in this tab.
  cloudSnapshot=null;state.progress={};state.daily={day:quizDayKey(),correct:0,wrong:0};
  totalCache=null;updatePositionRecord();updateCounts();updateTotals();cloudRender();
}
function cloudPublish(account,snapshot){
  if(cloudAccount!==account||account.needsLogin||(cloudSnapshot&&snapshot.revision<=cloudSnapshot.revision))return;
  cloudSnapshot=snapshot;
  const view=cloudStudyView(snapshot);
  state.progress=view.progress;
  state.daily=view.daily;
  totalCache=null;
  updatePositionRecord();updateCounts();updateTotals();
  // A judged answer immediately selects another question; do not preload twice.
  if (!judging && state.current && !document.hidden) refillBoardQueue();
  cloudRender();
}
function cloudDailyRecord(){
  const day=quizDayKey(),s=cloudSnapshot;
  if(!s)return {day,correct:0,wrong:0};
  let base=mergedRecord(s.baseDaily[day]),answers=mergedRecord(s.answersDaily[day]);
  for(const e of s.pending){
    if(e.day!==day)continue;
    if(e.kind==="answer")answers=cloudAddRecord(answers,e);
    else if(e.kind==="legacy-daily")base=mergedRecord(base,e);
  }
  return {day,...cloudAddRecord(base,answers)};
}
async function cloudRefreshLocal(){
  const account=cloudAccount;
  if(!account)return;
  try{
    const snapshot=await cloudRead(account);
    if(cloudAccount===account&&(!cloudSnapshot||snapshot.revision>cloudSnapshot.revision))cloudPublish(account,snapshot);
  }catch(error){if(error.code!=="account_generation_changed"){cloudNotice="Account storage unavailable. Your saved records have not been replaced.";cloudRender();}}
}
async function cloudPersistAnswer(position,result){
  const account=cloudAccount;
  if(!account||cloudSwitching)throw Error("Account is changing");
  const e={id:crypto.randomUUID(),kind:"answer",positionKey:progressKey(position),
    day:quizDayKey(),correct:result==="correct"?1:0,wrong:result==="wrong"?1:0};
  if(!cloudValidEvent(e))throw Error("Invalid answer");
  const snapshot=await cloudMutate(account,s=>s.pending.push(e));
  cloudPublish(account,snapshot);
  cloudSchedule(cloudFlushDelay());
  return true;
}
function cloudLegacyEvents(progress,daily,snapshot,positions){
  const canonical={};
  // Map any historical IDs onto the existing stable progress keys.
  const ids=new Map(positions.map(p=>[p.id,progressKey(p)]));
  for(const [key,record] of Object.entries(progress)){
    const mapped=ids.get(key)||key;
    if(cloudValidKey(mapped))canonical[mapped]=mergedRecord(canonical[mapped],record);
  }
  const baseline={...snapshot.base},days={...snapshot.baseDaily};
  for(const e of snapshot.pending){
    if(e.kind==="legacy-progress")baseline[e.positionKey]=mergedRecord(baseline[e.positionKey],e);
    if(e.kind==="legacy-daily")days[e.day]=mergedRecord(days[e.day],e);
  }
  const events=[];
  for(const [key,record] of Object.entries(canonical)){
    const prior=mergedRecord(baseline[key]);
    if((record.correct>prior.correct||record.wrong>prior.wrong)&&cloudCount(record.correct)&&cloudCount(record.wrong))
      events.push({id:crypto.randomUUID(),kind:"legacy-progress",positionKey:key,day:"",...record});
  }
  if(cloudValidDay(daily?.day)&&cloudCount(daily.correct)&&cloudCount(daily.wrong)){
    const prior=mergedRecord(days[daily.day]);
    if(daily.correct>prior.correct||daily.wrong>prior.wrong)
      events.push({id:crypto.randomUUID(),kind:"legacy-daily",positionKey:"",day:daily.day,correct:daily.correct,wrong:daily.wrong});
  }
  return events;
}
async function cloudImportGuest(){
  const account=cloudAccount;
  if(!account||account.needsLogin||account.syncPaused||cloudSwitching||judging)return;
  if(!window.confirm("Copy device-only history into this Google account? Historical counts from different devices are combined by the higher count per position and result, not added. Your original device-only history stays intact."))return;
  cloudSwitching=true;cloudRender();
  try{
    const [progress,daily]=await Promise.all([loadProgress(),loadDaily()]);
    let added=0;
    const snapshot=await cloudMutate(account,s=>{
      const events=cloudLegacyEvents(progress,daily,s,state.positions);
      added=events.length;for(const event of events)s.pending.push(event);
    });
    cloudNotice=added?"History copied. Syncing…":"No additional device history to import.";
    cloudPublish(account,snapshot);
  }catch{cloudNotice="Import could not be saved. Your device-only history is unchanged.";}
  finally{cloudSwitching=false;cloudRender();if(cloudAccount===account)cloudSchedule(0);}
}
