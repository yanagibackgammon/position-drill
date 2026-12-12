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
let cloudPilot = false, cloudNotice = "";

function cloudStoreKey(userId) { return "position-drill-cloud-records-v1:"+userId; }
function blankCloudSnapshot() {
  return {format:1, revision:0, cursor:0, base:{}, answers:{}, baseDaily:{}, answersDaily:{}, pending:[]};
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
      snapshot.cursor=e.seq;
    }
    seen.add(e.id);
  }
  snapshot.pending=snapshot.pending.filter(e=>!seen.has(e.id));
  return snapshot;
}
async function cloudMutate(account,updater){
  const key=cloudStoreKey(account.userId);
  const result=await updateLocalDB([key],values=>{
    const snapshot=cloudValidatedSnapshot(values.get(key));
    updater(snapshot);
    snapshot.revision++;
    return {writes:[[key,snapshot]],result:snapshot};
  });
  if(!result.ok)throw Error("Account data could not be saved on this device");
  // Signal only; do not put account identifiers or study records in localStorage.
  try{localStorage.setItem(CLOUD_CHANGE_KEY,crypto.randomUUID());}catch{}
  return result.result;
}
async function cloudRead(account){
  // A read/write transaction verifies durable storage is available. Do not
  // silently fall back to guest storage if it is unavailable.
  const key=cloudStoreKey(account.userId);
  const result=await updateLocalDB([key],values=>{
    const snapshot=cloudValidatedSnapshot(values.get(key));
    return {writes:[],result:snapshot};
  });
  if(!result.ok)throw Error("Account storage unavailable");
  return result.result;
}
function cloudPublish(account,snapshot){
  if(cloudAccount!==account||(cloudSnapshot&&snapshot.revision<cloudSnapshot.revision))return;
  cloudSnapshot=snapshot;
  const view=cloudStudyView(snapshot);
  state.progress=view.progress;
  state.daily=view.daily;
  totalCache=null;
  updatePositionRecord();updateCounts();updateTotals();refillBoardQueue();
  cloudRender();
}
function cloudDailyRecord(){
  return cloudSnapshot?cloudStudyView(cloudSnapshot).daily:{day:quizDayKey(),correct:0,wrong:0};
}
async function cloudRefreshLocal(){
  const account=cloudAccount;
  if(!account)return;
  try{
    const snapshot=await cloudRead(account);
    if(cloudAccount===account&&(!cloudSnapshot||snapshot.revision>cloudSnapshot.revision))cloudPublish(account,snapshot);
  }catch{cloudNotice="Account storage unavailable. Your saved records have not been replaced.";cloudRender();}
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
    typeof v.token==="string"&&/^[0-9a-f]{64}$/.test(v.token)&&Number.isSafeInteger(v.expiresAt);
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
    if(account)sessionStorage.setItem(CLOUD_SESSION_KEY,JSON.stringify({userId:account.userId,token:account.token,expiresAt:account.expiresAt,picture:cloudSafePicture(account.picture)}));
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
    if(!response.ok){const error=Error("Sync request failed");error.status=response.status;throw error;}
    return response.status===204?null:await response.json();
  }finally{window.clearTimeout(timer);}
}
function cloudSchedule(delay=CLOUD_POLL_MS){
  if(!cloudAccount||cloudAccount.needsLogin)return;
  const due=Date.now()+delay;
  // Continuous answering must not postpone an already scheduled flush.
  if(cloudTimer!==null&&cloudDueAt<=due)return;
  if(cloudTimer!==null)window.clearTimeout(cloudTimer);
  cloudDueAt=due;
  cloudTimer=window.setTimeout(()=>{cloudTimer=null;cloudDueAt=0;void cloudSync();},delay);
}
async function cloudSync(){
  const account=cloudAccount;
  if(!account||account.needsLogin)return;
  if(cloudSwitching||cloudBusy){cloudSchedule(1000);return;}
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
      account.verified=true;
    }
    // Limit one flush to four requests, yielding to the UI and free quota.
    for(let i=0;i<4;i++){
      if(cloudAccount!==account||cloudSwitching)return;
      const before=await cloudRead(account);
      const submitted=before.pending.slice(0,CLOUD_BATCH);
      const page=await cloudRequest("/v1/sync",{method:"POST",account,body:{cursor:before.cursor,events:submitted}});
      const next=await cloudMutate(account,s=>cloudApplyPage(s,page,before.cursor,submitted));
      cloudPublish(account,next);
      if(!page.hasMore&&!next.pending.length)break;
    }
    if(cloudAccount!==account)return;
    cloudRetry=0;
    cloudNotice=cloudSnapshot?.pending.length?"Saved locally — syncing remaining answers.":"Synced";
    delay=cloudSnapshot?.pending.length?CLOUD_FLUSH_MS:CLOUD_POLL_MS;
  }catch(error){
    if(cloudAccount!==account)return;
    if(error.status===401){
      account.needsLogin=true;
      cloudNotice="Session expired — sign in again to sync. Local answers are retained.";
    }else{
      cloudNotice="Sync unavailable — answers saved on this device.";
      delay=Math.min(300000,15000*2**Math.min(cloudRetry++,5));
    }
  }finally{
    if(cloudBusy===account)cloudBusy=null;
    if(cloudAccount===account){cloudRender();cloudSchedule(delay);}
  }
}
async function cloudActivate(account){
  const snapshot=await cloudRead(account);
  cloudAccount=account;
  cloudSnapshot=null;
  cloudRetry=0;cloudNotice="Saved account history loaded.";
  cloudSaveSession(account);
  cloudPublish(account,snapshot);
  resetCurrentSelection();renderCurrent();
}
async function cloudSignIn(credential){
  if(cloudSwitching||judging||typeof credential!=="string")return;
  cloudSwitching=true;cloudNotice="Signing in…";cloudRender();
  try{
    const result=await cloudRequest("/v1/session",{method:"POST",body:{credential}});
    if(!cloudSessionShape(result))throw Error("Invalid session response");
    // A reauthentication must not silently move this account's local answers.
    if(cloudAccount&&cloudAccount.userId!==result.userId){
      try{await cloudRequest("/v1/session",{method:"DELETE",account:result});}catch{}
      throw Error("Use the same account or sign out first");
    }
    const picture=cloudCredentialPicture(credential,result.userId)||cloudSafePicture(cloudAccount?.picture);
    await cloudActivate({...result,picture,verified:true,needsLogin:false});
    document.getElementById("cloud-google-button")?.replaceChildren();
  }catch{
    cloudNotice="Sign-in failed. Check your connection and Google account, then try again.";
  }finally{
    cloudSwitching=false;cloudRender();
    if(cloudAccount)cloudSchedule(0);
  }
}
async function cloudLogout(){
  if(!cloudAccount||cloudSwitching||judging)return;
  const account=cloudAccount;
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
  if(!account||cloudSwitching||judging)return;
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
  "Optional cloud sync (beta)","Choose a Google account using the button.",
  "Signed out. Device-only history is active.","Signing in…"]);
function cloudRender(){
  cloudRenderAvatar();
  const panel=document.getElementById("cloud-study");
  if(!panel)return;
  panel.hidden=!cloudPilot;
  if(!cloudPilot)return;
  const signed=!!cloudAccount;
  const login=document.getElementById("cloud-google-button"),logout=document.getElementById("cloud-signout"),
    migrate=document.getElementById("cloud-import"),
    label=document.getElementById("cloud-account"),status=document.getElementById("cloud-status");
  login.hidden=(signed&&!cloudAccount.needsLogin)||cloudSwitching;
  panel.querySelector(".cloud-study-controls").hidden=!signed;
  logout.hidden=migrate.hidden=!signed;
  logout.disabled=migrate.disabled=cloudSwitching;
  label.textContent=signed?"Google account •••"+cloudAccount.userId.slice(-6):"";
  const pending=signed?(cloudSnapshot?.pending.length||0):0;
  const notice=CLOUD_QUIET_NOTICES.has(cloudNotice)?"":cloudNotice;
  status.textContent=[notice,pending?pending+" pending":""].filter(Boolean).join(" · ");
  status.hidden=!status.textContent;
  if(!login.hidden&&!elements.folderModal.hidden&&!login.childElementCount)void cloudShowGoogle();
}
let cloudGoogleRendering=false;
async function cloudShowGoogle(){
  if(!cloudPilot||cloudSwitching||judging||cloudGoogleRendering||elements.folderModal.hidden||
     (cloudAccount&&!cloudAccount.needsLogin))return;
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
    if(cloudSwitching||elements.folderModal.hidden||(cloudAccount&&!cloudAccount.needsLogin))return;
    window.google.accounts.id.initialize({client_id:CLOUD_GOOGLE_CLIENT,callback:r=>void cloudSignIn(r.credential),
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
  // Deliberate pilot opt-in; load GIS only when the account menu is opened.
  cloudPilot=new URL(window.location.href).searchParams.get("sync")==="1"||!!restored;
  if(!cloudPilot)return;
  document.getElementById("cloud-signout").addEventListener("click",cloudLogout);
  document.getElementById("cloud-import").addEventListener("click",cloudImportGuest);
  window.addEventListener("online",()=>cloudSchedule(0));
  window.addEventListener("storage",e=>{if(e.key===CLOUD_CHANGE_KEY)void cloudRefreshLocal();});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden&&cloudAccount)cloudSchedule(0);});
  if(restored){
    cloudSwitching=true;
    try{
      await cloudActivate({...restored,verified:false,needsLogin:restored.expiresAt<=Math.floor(Date.now()/1000)});
      if(cloudAccount.needsLogin)cloudNotice="Session expired — sign in again to sync.";
    }catch{cloudNotice="Account storage unavailable. Sign in again; guest history is unchanged.";}
    finally{cloudSwitching=false;}
    if(cloudAccount)cloudSchedule(0);
  }
  cloudRender();
}
