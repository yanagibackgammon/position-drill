// Transport, bounded synchronization and retries.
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
function cloudPollDelay(){return lowResourceDevice() || networkConstrained() ? MOBILE_CLOUD_POLL_MS : CLOUD_POLL_MS;}
function cloudFlushDelay(){return lowResourceDevice() || networkConstrained() ? MOBILE_CLOUD_FLUSH_MS : CLOUD_FLUSH_MS;}
function cloudSchedule(delay=cloudPollDelay()){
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
  if(window.navigator?.onLine===false){cloudNotice="Offline — answers saved on this device.";cloudRender();cloudSchedule(cloudPollDelay());return;}
  if(cloudTimer!==null){window.clearTimeout(cloudTimer);cloudTimer=null;cloudDueAt=0;}
  cloudBusy=account;
  cloudNotice="Syncing…";cloudRender();
  let delay=cloudPollDelay();
  try{
    if(account.expiresAt<=Math.floor(Date.now()/1000)){const e=Error("Expired session");e.status=401;throw e;}
    if(!account.verified){
      const remote=await cloudRequest("/v1/session",{account});
      if(remote?.userId!==account.userId||remote.expiresAt!==account.expiresAt)throw Error("Account mismatch");
      if((remote.generation||"legacy")!==cloudGeneration(account)){
        const e=Error("Account changed");e.status=401;throw e;
      }
      if(cloudAccount!==account||account.needsLogin)return;
      account.generation=remote.generation;account.verified=true;
    }
    let more=false;
    // Limit one flush to four requests, yielding to the UI and free quota.
    const maxRequests=lowResourceDevice() || networkConstrained() ? 2 : 4;
    for(let i=0;i<maxRequests;i++){
      if(cloudAccount!==account||cloudSwitching||account.needsLogin)return;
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
      if(cloudAccount!==account||account.needsLogin)return;
      cloudPublish(account,next);
      more=page.hasMore||next.pending.length>0;
      if(!more)break;
    }
    if(cloudAccount!==account)return;
    cloudRetry=0;cloudRetryAfter=0;
    cloudNotice=more?"Syncing…":"Synced";
    delay=more?(lowResourceDevice() || networkConstrained()?2000:500):cloudPollDelay();
  }catch(error){
    if(cloudAccount!==account)return;
    if(error.code==="cursor_diverged"){
      cloudNotice="Cloud history differs from this device. Export a backup before contacting support. Automatic sync paused.";
      account.syncPaused=true;
    }else if(error.status===401||error.code==="account_generation_changed"){
      account.needsLogin=true;
      cloudSaveSession(null,account.token);
      cloudNotice="Session expired — sign in again to sync. Local answers are retained.";
    }else{
      cloudNotice=error.status===429?"Sync limit reached — answers saved on this device. Retrying automatically.":"Sync unavailable — answers saved on this device.";
      if (!error.status || error.status===429 || error.status>=500) noteNetworkPressure();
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
  if(!account.verified&&cloudLoadSession()?.token!==account.token)throw Error("Saved session changed");
  cloudAccount=account;
  cloudSnapshot=null;
  cloudRetry=0;cloudRetryAfter=0;cloudNotice="Saved account history loaded.";
  if(account.verified)cloudSaveSession(account);
  cloudPublish(account,snapshot);
  resetCurrentSelection();renderCurrent();
}
