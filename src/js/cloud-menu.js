// Account menu rendering and lazy Google Identity Services initialization.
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
  "Signed out. Device-only history is active.","Signed out.","Signing in…"]);
function cloudRender(){
  cloudRenderAvatar();
  const locked=!drillAccessAllowed();
  if(locked!==elements.card.classList.contains("is-login-required")||(locked&&elements.card.hidden))renderCurrent();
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
  panel.querySelector(".cloud-history-actions").hidden=!signed;
  logout.hidden=migrate.hidden=!signed;
  logout.disabled=cloudSwitching;
  migrate.disabled=cloudSwitching||!!cloudAccount?.needsLogin||!!cloudAccount?.syncPaused;
  erase.hidden=!signed||!cloudAccount.generation;
  erase.disabled=cloudSwitching||!!cloudAccount?.needsLogin||!!cloudDeleteIntent;
  const pending=signed?(cloudSnapshot?.pending.length||0):0;
  const notice=CLOUD_QUIET_NOTICES.has(cloudNotice)?"":cloudNotice;
  status.textContent=[notice,pending?pending+" pending":""].filter(Boolean).join(" · ");
  status.hidden=!status.textContent;
  const boardTarget=document.getElementById("board-google-button"),retry=document.getElementById("board-login-retry"),
    boardStatus=document.getElementById("board-login-status");
  boardTarget.hidden=cloudSwitching;
  retry.hidden=!!boardTarget.childElementCount&&!cloudSwitching;
  retry.disabled=cloudSwitching||cloudGoogleRendering;
  retry.textContent=cloudSwitching?"Signing in…":"Sign in with Google";
  boardStatus.textContent=locked?notice:"";
  boardStatus.hidden=!boardStatus.textContent;
  if(locked&&!cloudSwitching&&!boardTarget.childElementCount&&!cloudGoogleRendering&&!notice.startsWith("Google sign-in could not load"))void cloudShowGoogle();
  else if(!login.hidden&&!elements.folderModal.hidden&&!login.childElementCount)void cloudShowGoogle();
}
let cloudGoogleRendering=false;
async function cloudShowGoogle(){
  if(!cloudEnabled||cloudSwitching||judging||cloudGoogleRendering)return;
  const locked=!drillAccessAllowed();
  if(!locked&&(elements.folderModal.hidden||!cloudDeleteIntent&&!cloudAccount?.needsLogin&&cloudAccount))return;
  const menuTarget=document.getElementById("cloud-google-button"),boardTarget=document.getElementById("board-google-button");
  const targets=locked?[boardTarget,menuTarget]:[menuTarget];
  if(targets.every(target=>target.childElementCount))return;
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
    if(cloudSwitching||locked!==!drillAccessAllowed()||(!locked&&(elements.folderModal.hidden||!cloudDeleteIntent&&!cloudAccount?.needsLogin&&cloudAccount)))return;
    const nonce=cloudNewNonce();
    window.google.accounts.id.initialize({client_id:CLOUD_GOOGLE_CLIENT,nonce,callback:r=>void cloudSignIn(r.credential,nonce),
      auto_select:false,ux_mode:"popup"});
    for(const target of targets){
      target.replaceChildren();
      window.google.accounts.id.renderButton(target,{theme:"filled_black",size:"large",text:"signin_with",shape:"rectangular",width:240,logo_alignment:"left"});
    }
    if(cloudNotice.startsWith("Google sign-in could not load"))cloudNotice="";
    cloudRender();
  }catch{
    for(const target of targets)target.replaceChildren();
    cloudNotice="Google sign-in could not load. Try again.";
    cloudRender();
  }finally{cloudGoogleRendering=false;document.getElementById("board-login-retry").disabled=cloudSwitching;}
}
async function initCloudStudy(){
  const restored=cloudLoadSession();
  // Public rollout: preserve guest storage and existing sessions on every URL.
  // The signed-out board offers Google sign-in immediately.
  cloudEnabled=true;
  document.getElementById("board-login-retry").addEventListener("click",()=>void cloudShowGoogle());
  document.getElementById("cloud-signout").addEventListener("click",cloudLogout);
  document.getElementById("cloud-import").addEventListener("click",cloudImportGuest);
  document.getElementById("cloud-delete").addEventListener("click",cloudDeleteHistory);
  document.getElementById("cloud-cancel-delete").addEventListener("click",cloudCancelDelete);
  window.addEventListener("online",()=>cloudSchedule(0));
  window.addEventListener("storage",e=>{cloudSessionChanged(e);if(e.key===CLOUD_CHANGE_KEY)void cloudRefreshLocal();});
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden&&cloudAccount)cloudSchedule(0);
    else if(!cloudSnapshot?.pending.length&&cloudTimer!==null){window.clearTimeout(cloudTimer);cloudTimer=null;cloudDueAt=0;}
  });
  if(restored){
    cloudSwitching=true;
    try{
      await cloudActivate({...restored,verified:false,needsLogin:restored.expiresAt<=Math.floor(Date.now()/1000)});
      if(cloudAccount.needsLogin){cloudSaveSession(null,restored.token);cloudNotice="Session expired — sign in again to sync."; }
    }catch{cloudSaveSession(null,restored.token);cloudNotice="Account storage unavailable or changed. Sign in again; guest history is unchanged.";}
    finally{cloudSwitching=false;}
    if(cloudAccount)cloudSchedule(0);
  }
  cloudRender();
}
