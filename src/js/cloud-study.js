// Optional cloud study history. Guest records keep their original keys.
const CLOUD_API = "https://position-drill-sync.nobusukeyanagi-backgammon.workers.dev";
const CLOUD_GOOGLE_CLIENT = "635924754526-l0iahaoju77cpmi35sid2k169hm7mh21.apps.googleusercontent.com";
const CLOUD_SESSION_KEY = "position-drill-cloud-session-v1";
const CLOUD_CHANGE_KEY = "position-drill-cloud-change-v1";
const CLOUD_BATCH = 32;
const CLOUD_POLL_MS = 60000;
const CLOUD_FLUSH_MS = 5000;
let cloudAccount = null, cloudSnapshot = null, cloudSwitching = false;
let cloudTimer = null, cloudDueAt = 0, cloudBusy = null, cloudRetry = 0, cloudGooglePromise = null;
let cloudEnabled = false, cloudNotice = "", cloudRetryAfter = 0, cloudDeleteIntent = null;
function cloudNewNonce(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");}
function cloudCancelDelete(){
  if(!cloudDeleteIntent)return;
  cloudDeleteIntent=null;cloudNotice="";
  document.getElementById("cloud-google-button")?.replaceChildren();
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
    const raw=values.get(key),previous=cloudValidatedSnapshot(raw);
    const generation=cloudGeneration(account);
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
function cloudValidatedSnapshot(raw) {
  if(raw===undefined||raw===null)return blankCloudSnapshot();
  if(raw.format!==1||!Number.isSafeInteger(raw.revision)||raw.revision<0||
      !Number.isSafeInteger(raw.cursor)||raw.cursor<0||
      !["base","answers","baseDaily","answersDaily"].every(k=>cloudMap(raw[k]))||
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
  cloudNotice="Cloud account history changed. Sign in again.";
  // Do not continue displaying or writing a deleted generation in this tab.
  cloudSnapshot=null;state.progress={};state.daily={day:quizDayKey(),correct:0,wrong:0};
  totalCache=null;updatePositionRecord();updateCounts();updateTotals();cloudRender();
}
function cloudPublish(account,snapshot){
  if(cloudAccount!==account||(cloudSnapshot&&snapshot.revision<=cloudSnapshot.revision))return;
  cloudSnapshot=snapshot;
  const view=cloudStudyView(snapshot);
  state.progress=view.progress;
  state.daily=view.daily;
  totalCache=null;
  updatePositionRecord();updateCounts();updateTotals();refillBoardQueue();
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
  cloudSchedule(CLOUD_FLUSH_MS);
  return true;
}
function cloudSessionShape(v){
  return cloudMap(v)&&typeof v.userId==="string"&&/^[0-9]{1,255}$/.test(v.userId)&&
    typeof v.token==="string"&&/^[0-9a-f]{64}$/.test(v.token)&&Number.isSafeInteger(v.expiresAt)&&
    (v.generation===undefined||v.generation==="legacy"||/^[0-9a-f-]{36}$/.test(v.generation));
}
// The server has already verified this exact Google ID token. The browser
// reads its picture claim only for presentation; it never derives identity
// or authorization from an unverified token. No image URL is stored in D1.
function cloudSafePicture(value){
  if(typeof value!=="string"||value.length>2048)return "";
  try{
    const u=new URL(value);
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||
      !/^lh[0-9]+\.googleusercontent\.com$/.test(u.hostname))return "";
    return u.href;
  }catch{return "";}
}
function cloudCredentialPicture(credential,userId){
  try{
    const part=credential.split(".")[1];
    if(!part||part.length>12000||!(/^[A-Za-z0-9_-]+$/.test(part)))return "";
    const bytes=Uint8Array.from(atob(part.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
    const payload=JSON.parse(new TextDecoder().decode(bytes));
    return payload.sub===userId?cloudSafePicture(payload.picture):"";
  }catch{return "";}
}
function cloudSaveSession(account){
  try{
    if(account)sessionStorage.setItem(CLOUD_SESSION_KEY,JSON.stringify({userId:account.userId,token:account.token,expiresAt:account.expiresAt,generation:account.generation,picture:cloudSafePicture(account.picture)}));
    else sessionStorage.removeItem(CLOUD_SESSION_KEY);
  }catch{}
}
function cloudLoadSession(){
  try{const value=JSON.parse(sessionStorage.getItem(CLOUD_SESSION_KEY)||"null");return cloudSessionShape(value)?{...value,picture:cloudSafePicture(value.picture)}:null;}catch{return null;}
}
async function cloudRequest(path,{method="GET",body,account}={}){
  const controller=new AbortController();
  const timer=window.setTimeout(()=>controller.abort(),FETCH_TIMEOUT_MS);
  try{
    const response=await fetch(CLOUD_API+path,{method,credentials:"omit",cache:"no-store",redirect:"error",
      headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(account?{Authorization:"Bearer "+account.token}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:controller.signal});
    if(!response.ok){const error=Error("Sync request failed");error.status=response.status;
      const retry=Number(response.headers.get("Retry-After"));
      if(Number.isFinite(retry)&&retry>0)error.retryAfter=Math.min(86400,retry)*1000;
      try{error.code=(await response.json()).error;}catch{}
      throw error;}
    return response.status===204?null:await response.json();
  }finally{window.clearTimeout(timer);}
}
function cloudSchedule(delay=CLOUD_POLL_MS){
  if(!cloudAccount||cloudAccount.needsLogin||cloudAccount.syncPaused)return;
  // Idle background tabs do not poll. Keep flushing durable unsent work.
  if(document.hidden&&!cloudSnapshot?.pending.length)return;
  const due=Math.max(Date.now()+delay,cloudRetryAfter);
  // Continuous answering must not postpone an already scheduled flush.
  if(cloudTimer!==null&&cloudDueAt<=due)return;
  if(cloudTimer!==null)window.clearTimeout(cloudTimer);
  cloudDueAt=due;
  cloudTimer=window.setTimeout(()=>{cloudTimer=null;cloudDueAt=0;void cloudSync();},Math.max(0,due-Date.now()));
}
async function cloudSync(){
  const account=cloudAccount;
  if(!account||account.needsLogin||account.syncPaused)return;
  if(document.hidden&&!cloudSnapshot?.pending.length)return;
  if(cloudSwitching||cloudBusy){cloudSchedule(1000);return;}
  if(cloudRetryAfter>Date.now()){cloudSchedule(0);return;}
  if(window.navigator?.onLine===false){cloudNotice="Offline — answers saved on this device.";cloudRender();cloudSchedule(CLOUD_POLL_MS);return;}
  if(cloudTimer!==null){window.clearTimeout(cloudTimer);cloudTimer=null;cloudDueAt=0;}
  cloudBusy=account;
  cloudNotice="Syncing…";cloudRender();
  let delay=CLOUD_POLL_MS;
  try{
    if(account.expiresAt<=Math.floor(Date.now()/1000)){const e=Error("Expired session");e.status=401;throw e;}
    if(!account.verified){
      const remote=await cloudRequest("/v1/session",{account});
      if(remote?.userId!==account.userId||remote.expiresAt!==account.expiresAt)throw Error("Account mismatch");
      if((remote.generation||"legacy")!==cloudGeneration(account)){
        const e=Error("Account changed");e.status=401;throw e;
      }
      account.generation=remote.generation;account.verified=true;cloudSaveSession(account);
    }
    let more=false;
    // Limit one flush to four requests, yielding to the UI and free quota.
    for(let i=0;i<4;i++){
      if(cloudAccount!==account||cloudSwitching)return;
      const before=await cloudRead(account);
      const submitted=before.pending.slice(0,CLOUD_BATCH);
      const page=await cloudRequest("/v1/sync",{method:"POST",account,body:{cursor:before.cursor,anchor:before.anchor||null,events:submitted,generation:cloudGeneration(account)}});
      // A read-only poll with no new events should not rewrite IndexedDB,
      // invalidate caches or notify every other tab.
      let next;
      if(!submitted.length&&Array.isArray(page.events)&&!page.events.length&&(!page.previousAnchor||before.anchor)){
        cloudApplyPage(before,page,before.cursor,submitted);
        next=before;
      }else next=await cloudMutate(account,s=>cloudApplyPage(s,page,before.cursor,submitted));
      cloudPublish(account,next);
      more=page.hasMore||next.pending.length>0;
      if(!more)break;
    }
    if(cloudAccount!==account)return;
    cloudRetry=0;cloudRetryAfter=0;
    cloudNotice=more?"Syncing…":"Synced";
    delay=more?500:CLOUD_POLL_MS;
  }catch(error){
    if(cloudAccount!==account)return;
    if(error.code==="cursor_diverged"){
      cloudNotice="Cloud history differs from this device. Export a backup before contacting support. Automatic sync paused.";
      account.syncPaused=true;
    }else if(error.status===401||error.code==="account_generation_changed"){
      account.needsLogin=true;
      cloudNotice="Session expired — sign in again to sync. Local answers are retained.";
    }else{
      cloudNotice=error.status===429?"Sync limit reached — answers saved on this device. Retrying automatically.":"Sync unavailable — answers saved on this device.";
      delay=Math.min(300000,15000*2**Math.min(cloudRetry++,5));
      cloudRetryAfter=Date.now()+Math.max(delay,error.retryAfter||0);
    }
  }finally{
    if(cloudBusy===account)cloudBusy=null;
    if(cloudAccount===account){cloudRender();cloudSchedule(delay);}
  }
}
async function cloudActivate(account){
  const snapshot=account.verified?await cloudPrepareGeneration(account):await cloudRead(account);
  cloudAccount=account;
  cloudSnapshot=null;
  cloudRetry=0;cloudRetryAfter=0;cloudNotice="Saved account history loaded.";
  cloudSaveSession(account);
  cloudPublish(account,snapshot);
  resetCurrentSelection();renderCurrent();
}
async function cloudSignIn(credential,nonce){
  if(cloudSwitching||judging||typeof credential!=="string")return;
  const previous=cloudAccount,intent=cloudDeleteIntent;
  let eraseAfterLogin=false;
  cloudSwitching=true;cloudNotice="Signing in…";cloudRender();
  try{
    const result=await cloudRequest("/v1/session",{method:"POST",body:{credential,...(nonce?{nonce}:{})}});
    if(!cloudSessionShape(result))throw Error("Invalid session response");
    // A reauthentication must not silently move this account's local answers.
    if(cloudAccount&&cloudAccount.userId!==result.userId){
      try{await cloudRequest("/v1/session",{method:"DELETE",account:result});}catch{}
      throw Error("Use the same account or sign out first");
    }
    const picture=cloudCredentialPicture(credential,result.userId)||cloudSafePicture(cloudAccount?.picture);
    await cloudActivate({...result,picture,verified:true,needsLogin:false});
    if(previous&&previous.token!==result.token)try{await cloudRequest("/v1/session",{method:"DELETE",account:previous});}catch{}
    eraseAfterLogin=!!(intent&&cloudDeleteIntent===intent&&intent.until>Date.now()&&result.nonceVerified===true&&
      result.userId===intent.userId&&cloudGeneration(result)===intent.generation);
    if(intent&&!eraseAfterLogin)cloudNotice="Deletion canceled. The account or authentication version changed.";
  }catch(error){
    cloudNotice=error.status===426?"Reload this page to sign in.":"Sign-in failed. Check your connection and Google account, then try again.";
  }finally{
    cloudDeleteIntent=null;
    document.getElementById("cloud-google-button")?.replaceChildren();
    cloudSwitching=false;cloudRender();
    if(eraseAfterLogin)await cloudExecuteDelete();
    else if(cloudAccount)cloudSchedule(0);
  }
}
async function cloudLogout(){
  if(!cloudAccount||cloudSwitching||judging)return;
  const account=cloudAccount;
  cloudDeleteIntent=null;
  if(cloudSnapshot?.pending.length&&!window.confirm("Unsynced answers will remain on this browser. Sign in to the same Google account later to sync them. Sign out?"))return;
  cloudSwitching=true;cloudRender();
  if(cloudTimer!==null){window.clearTimeout(cloudTimer);cloudTimer=null;cloudDueAt=0;}
  try{
    // Read original guest data, never the current account view.
    const [progress,daily]=await Promise.all([loadProgress(),loadDaily()]);
    cloudAccount=null;cloudSnapshot=null;cloudSaveSession(null);
    document.getElementById("cloud-google-button")?.replaceChildren();
    state.progress=progress;state.daily=daily;totalCache=null;
    resetCurrentSelection();renderCurrent();
    cloudNotice="Signed out. Device-only history is active.";
    try{await cloudRequest("/v1/session",{method:"DELETE",account});}
    catch{cloudNotice="Signed out on this device. Server session could not be revoked.";}
  }catch{cloudNotice="Could not switch history. Try again.";}
  finally{cloudSwitching=false;cloudRender();}
}
async function cloudDeleteHistory(){
  const account=cloudAccount;
  if(!account||!account.generation||account.needsLogin||cloudSwitching||judging)return;
  if(window.prompt("Permanently delete all cloud study history for this Google account, including unsynced answers on this browser? This signs out all devices. Device-only history is unchanged. Type DELETE to confirm.")!=="DELETE")return;
  cloudDeleteIntent={userId:account.userId,generation:cloudGeneration(account),until:Date.now()+300000};
  cloudNotice="Sign in with the same Google account to confirm deletion.";
  document.getElementById("cloud-google-button")?.replaceChildren();
  cloudRender();
}
async function cloudExecuteDelete(){
  const account=cloudAccount;
  if(!account||account.nonceVerified!==true||cloudSwitching)return;
  cloudSwitching=true;cloudRender();
  if(cloudTimer!==null){window.clearTimeout(cloudTimer);cloudTimer=null;cloudDueAt=0;}
  try{
    const [progress,daily]=await Promise.all([loadProgress(),loadDaily()]);
    await cloudRequest("/v1/account",{method:"DELETE",account});
    // The remote deletion is committed. Never report it as failed merely
    // because clearing this browser's copy encounters a storage error.
    const key=cloudStoreKey(account.userId);
    const cleared=await updateLocalDB([key],values=>{
      const previous=cloudValidatedSnapshot(values.get(key));
      if((previous.generation||"legacy")!==cloudGeneration(account))return {writes:[],result:true};
      const next=blankCloudSnapshot("deleted");next.revision=previous.revision+1;
      return {writes:[[key,next]],result:true};
    });
    cloudAccount=null;cloudSnapshot=null;cloudSaveSession(null);
    try{localStorage.setItem(CLOUD_CHANGE_KEY,crypto.randomUUID());}catch{}
    document.getElementById("cloud-google-button")?.replaceChildren();
    state.progress=progress;state.daily=daily;totalCache=null;
    resetCurrentSelection();renderCurrent();
    cloudNotice=cleared.ok?"Cloud history deleted.":"Cloud history deleted. Clear this site's browser data to remove the remaining local copy.";
  }catch(error){
    if(error.status===401)account.needsLogin=true;
    cloudNotice="Deletion could not be confirmed. Sign in again to verify before retrying.";
  }finally{cloudSwitching=false;cloudRender();if(cloudAccount===account)cloudSchedule(0);}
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
  if(!account||account.needsLogin||cloudSwitching||judging)return;
  if(!window.confirm("Copy device-only history into this Google account? Historical counts from different devices are combined by the higher count per position and result, not added. Your original device-only history stays intact."))return;
  cloudSwitching=true;cloudRender();
  try{
    const [progress,daily]=await Promise.all([loadProgress(),loadDaily()]);
    let added=0;
    const snapshot=await cloudMutate(account,s=>{
      const events=cloudLegacyEvents(progress,daily,s,state.positions);
      added=events.length;s.pending.push(...events);
    });
    cloudNotice=added?"History copied. Syncing…":"No additional device history to import.";
    cloudPublish(account,snapshot);
  }catch{cloudNotice="Import could not be saved. Your device-only history is unchanged.";}
  finally{cloudSwitching=false;cloudRender();if(cloudAccount===account)cloudSchedule(0);}
}
function cloudRenderAvatar(){
  const avatar=document.getElementById("cloud-menu-avatar"),photo=document.getElementById("cloud-menu-photo");
  if(!avatar||!photo)return;
  const signed=!!cloudAccount;
  avatar.hidden=!signed;
  elements.sortButton?.classList.toggle("has-account-avatar",signed);
  const picture=signed?cloudSafePicture(cloudAccount.picture):"";
  // Avoid reloading the image on every background sync. A failed photo
  // leaves the generic account silhouette visible until the next sign-in.
  if(photo.dataset.picture===picture)return;
  photo.dataset.picture=picture;
  photo.hidden=true;
  if(!picture){photo.removeAttribute("src");return;}
  photo.onload=()=>{if(photo.dataset.picture===picture)photo.hidden=false;};
  photo.onerror=()=>{if(photo.dataset.picture===picture)photo.hidden=true;};
  photo.src=picture;
}
const CLOUD_QUIET_NOTICES=new Set(["","Synced","Syncing…","Saved account history loaded.",
  "Signed out. Device-only history is active.","Signing in…"]);
function cloudRender(){
  cloudRenderAvatar();
  const panel=document.getElementById("cloud-study");
  if(!panel)return;
  panel.hidden=!cloudEnabled;
  if(!cloudEnabled)return;
  const signed=!!cloudAccount;
  const login=document.getElementById("cloud-google-button"),logout=document.getElementById("cloud-signout"),
    migrate=document.getElementById("cloud-import"),
    status=document.getElementById("cloud-status"),erase=document.getElementById("cloud-delete");
  login.hidden=(signed&&!cloudAccount.needsLogin&&!cloudDeleteIntent)||cloudSwitching;
  document.getElementById("cloud-cancel-delete").hidden=!cloudDeleteIntent||cloudSwitching;
  panel.querySelector(".cloud-study-controls").hidden=!signed;
  logout.hidden=migrate.hidden=!signed;
  logout.disabled=cloudSwitching;
  migrate.disabled=cloudSwitching||!!cloudAccount?.needsLogin;
  erase.hidden=!signed||!cloudAccount.generation;
  erase.disabled=cloudSwitching||!!cloudAccount?.needsLogin||!!cloudDeleteIntent;
  document.getElementById("history-export").disabled=cloudSwitching;
  document.getElementById("history-restore").disabled=cloudSwitching||!!cloudAccount?.needsLogin||!!cloudAccount?.syncPaused;
  const pending=signed?(cloudSnapshot?.pending.length||0):0;
  const notice=CLOUD_QUIET_NOTICES.has(cloudNotice)?"":cloudNotice;
  status.textContent=[notice,pending?pending+" pending":""].filter(Boolean).join(" · ");
  status.hidden=!status.textContent;
  if(!login.hidden&&!elements.folderModal.hidden&&!login.childElementCount)void cloudShowGoogle();
}
let cloudGoogleRendering=false;
async function cloudShowGoogle(){
  if(!cloudEnabled||cloudSwitching||judging||cloudGoogleRendering||elements.folderModal.hidden||
     (cloudAccount&&!cloudAccount.needsLogin&&!cloudDeleteIntent))return;
  const target=document.getElementById("cloud-google-button");
  if(!target||target.childElementCount)return;
  cloudGoogleRendering=true;
  try{
    if(!cloudGooglePromise){
      cloudGooglePromise=new Promise((resolve,reject)=>{
        const script=document.createElement("script");
        script.src="https://accounts.google.com/gsi/client";script.async=true;
        const timeout=window.setTimeout(()=>{script.remove();reject(Error("Google login timeout"));},12000);
        script.onload=()=>{window.clearTimeout(timeout);resolve();};
        script.onerror=()=>{window.clearTimeout(timeout);script.remove();reject(Error("Google login unavailable"));};
        document.head.appendChild(script);
      }).catch(error=>{cloudGooglePromise=null;throw error;});
    }
    await cloudGooglePromise;
    if(!window.google?.accounts?.id){cloudGooglePromise=null;throw Error("Google login unavailable");}
    if(cloudSwitching||elements.folderModal.hidden||(cloudAccount&&!cloudAccount.needsLogin&&!cloudDeleteIntent))return;
    const nonce=cloudNewNonce();
    window.google.accounts.id.initialize({client_id:CLOUD_GOOGLE_CLIENT,nonce,callback:r=>void cloudSignIn(r.credential,nonce),
      auto_select:false,ux_mode:"popup"});
    target.replaceChildren();
    window.google.accounts.id.renderButton(target,{theme:"filled_black",size:"large",text:"signin_with",shape:"rectangular"});
    if(cloudNotice==="Google sign-in could not load. Reopen the menu to retry.")cloudNotice="";
    cloudRender();
  }catch{
    target.replaceChildren();
    cloudNotice="Google sign-in could not load. Reopen the menu to retry.";
    cloudRender();
  }finally{cloudGoogleRendering=false;}
}
async function initCloudStudy(){
  const restored=cloudLoadSession();
  // Public rollout: preserve guest storage and existing sessions on every URL.
  // Google Identity Services is still loaded only when the menu is opened.
  cloudEnabled=true;
  document.getElementById("cloud-signout").addEventListener("click",cloudLogout);
  document.getElementById("cloud-import").addEventListener("click",cloudImportGuest);
  document.getElementById("cloud-delete").addEventListener("click",cloudDeleteHistory);
  document.getElementById("cloud-cancel-delete").addEventListener("click",cloudCancelDelete);
  installHistoryBackup();
  window.addEventListener("online",()=>cloudSchedule(0));
  window.addEventListener("storage",e=>{if(e.key===CLOUD_CHANGE_KEY)void cloudRefreshLocal();});
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden&&cloudAccount)cloudSchedule(0);
    else if(!cloudSnapshot?.pending.length&&cloudTimer!==null){window.clearTimeout(cloudTimer);cloudTimer=null;cloudDueAt=0;}
  });
  if(restored){
    cloudSwitching=true;
    try{
      await cloudActivate({...restored,verified:false,needsLogin:restored.expiresAt<=Math.floor(Date.now()/1000)});
      if(cloudAccount.needsLogin)cloudNotice="Session expired — sign in again to sync.";
    }catch{cloudSaveSession(null);cloudNotice="Account storage unavailable or changed. Sign in again; guest history is unchanged.";}
    finally{cloudSwitching=false;}
    if(cloudAccount)cloudSchedule(0);
  }
  cloudRender();
}
