// Google identity, app sessions, sign-out and erasure.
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
function cloudSessionValue(account){
  return JSON.stringify(account?{userId:account.userId,token:account.token,expiresAt:account.expiresAt,
    generation:account.generation,picture:cloudSafePicture(account.picture)}:null);
}
function cloudParseSession(raw){
  try{const value=JSON.parse(raw||"null");return cloudSessionShape(value)?{...value,picture:cloudSafePicture(value.picture)}:null;}catch{return null;}
}
function cloudReadTabSession(){
  try{return cloudParseSession(sessionStorage.getItem(CLOUD_SESSION_KEY));}catch{return null;}
}
function cloudClearTabSession(){
  try{sessionStorage.removeItem(CLOUD_SESSION_KEY);}catch{}
}
// Remember the app session (not the Google credential) on the same browser.
// A null marker prevents another old tab from migrating a logged-out session.
function cloudSaveSession(account,expectedToken=null){
  try{
    const current=cloudParseSession(localStorage.getItem(CLOUD_SESSION_KEY));
    if(expectedToken&&current&&current.token!==expectedToken){
      cloudClearTabSession();return;
    }
    localStorage.setItem(CLOUD_SESSION_KEY,cloudSessionValue(account));
    cloudClearTabSession();
  }catch{
    // If persistent storage is blocked, retain the former tab-only behavior.
    try{
      const current=cloudReadTabSession();
      if(expectedToken&&current&&current.token!==expectedToken)return;
      if(account)sessionStorage.setItem(CLOUD_SESSION_KEY,cloudSessionValue(account));
      else cloudClearTabSession();
    }catch{}
  }
}
function cloudLoadSession(){
  try{
    const raw=localStorage.getItem(CLOUD_SESSION_KEY);
    if(raw!==null){cloudClearTabSession();return cloudParseSession(raw);}
    const legacy=cloudReadTabSession();
    if(legacy)cloudSaveSession(legacy);
    return legacy;
  }catch{return cloudReadTabSession();}
}
function cloudSessionChanged(event){
  if(event.key!==CLOUD_SESSION_KEY&&event.key!==null)return;
  const account=cloudAccount;
  if(!account||account.needsLogin)return;
  try{
    if(event.storageArea!==localStorage)return;
    const saved=cloudParseSession(localStorage.getItem(CLOUD_SESSION_KEY));
    if(saved?.token===account.token)return;
  }catch{return;}
  // Never let another tab keep using or re-save a superseded session.
  account.needsLogin=true;
  cloudDeleteIntent=null;
  if(cloudTimer!==null){window.clearTimeout(cloudTimer);cloudTimer=null;cloudDueAt=0;}
  cloudSnapshot=null;state.progress={};state.daily={day:quizDayKey(),correct:0,wrong:0};
  totalCache=null;
  cloudNotice="Sign-in changed in another tab. Reload or sign in again.";
  resetCurrentSelection();renderCurrent();cloudRender();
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
    document.getElementById("board-google-button")?.replaceChildren();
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
    cloudAccount=null;cloudSnapshot=null;cloudSaveSession(null,account.token);
    document.getElementById("cloud-google-button")?.replaceChildren();
    document.getElementById("board-google-button")?.replaceChildren();
    state.progress=progress;state.daily=daily;totalCache=null;
    resetCurrentSelection();renderCurrent();
    cloudNotice="Signed out.";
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
    document.getElementById("board-google-button")?.replaceChildren();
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
    cloudAccount=null;cloudSnapshot=null;cloudSaveSession(null,account.token);
    try{localStorage.setItem(CLOUD_CHANGE_KEY,crypto.randomUUID());}catch{}
    document.getElementById("cloud-google-button")?.replaceChildren();
    document.getElementById("board-google-button")?.replaceChildren();
    state.progress=progress;state.daily=daily;totalCache=null;
    resetCurrentSelection();renderCurrent();
    cloudNotice=cleared.ok?"Cloud history deleted.":"Cloud history deleted. Clear this site's browser data to remove the remaining local copy.";
  }catch(error){
    if(error.status===401){account.needsLogin=true;cloudSaveSession(null,account.token);}
    cloudNotice="Deletion could not be confirmed. Sign in again to verify before retrying.";
  }finally{cloudSwitching=false;cloudRender();if(cloudAccount===account)cloudSchedule(0);}
}
