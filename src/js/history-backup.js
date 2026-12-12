// Portable aggregate study history. Never export credentials or identifiers.
const HISTORY_BACKUP_FORMAT = "position-drill-study";
const HISTORY_BACKUP_MAX_BYTES = 16*1024*1024;
function historyBackupRecord(value){
  if(!cloudMap(value)||!cloudCount(value.correct)||!cloudCount(value.wrong))throw Error("Invalid record");
  return {correct:value.correct,wrong:value.wrong};
}
function validateHistoryBackup(raw){
  if(!cloudMap(raw)||raw.format!==HISTORY_BACKUP_FORMAT||raw.version!==1||
     !["device","cloud"].includes(raw.source)||!cloudMap(raw.progress)||!cloudMap(raw.daily))throw Error("Invalid backup");
  const entries=Object.entries(raw.progress),days=Object.entries(raw.daily);
  if(entries.length>100000||days.length>10000)throw Error("Backup too large");
  const progress=Object.fromEntries(entries.map(([key,value])=>{
    if(!cloudValidKey(key))throw Error("Invalid position key");
    return [key,historyBackupRecord(value)];
  }));
  const daily=Object.fromEntries(days.map(([day,value])=>{
    if(!cloudValidDay(day))throw Error("Invalid day");
    return [day,historyBackupRecord(value)];
  }));
  return {progress,daily};
}
function historyDailyMap(snapshot){
  if(!snapshot)return {};
  const base={...snapshot.baseDaily},answers={...snapshot.answersDaily};
  for(const e of snapshot.pending){
    if(e.kind==="answer")answers[e.day]=cloudAddRecord(answers[e.day],e);
    else if(e.kind==="legacy-daily")base[e.day]=mergedRecord(base[e.day],e);
  }
  return Object.fromEntries([...new Set([...Object.keys(base),...Object.keys(answers)])].map(day=>[day,cloudAddRecord(base[day],answers[day])]));
}
async function makeHistoryBackup(){
  const account=cloudAccount;
  let progress,daily;
  if(account){
    // If durable storage is temporarily unavailable, export the last known
    // in-memory view rather than losing the user's recovery option.
    let snapshot=cloudSnapshot;
    try{snapshot=await cloudRead(account);}catch{}
    if(!snapshot||cloudAccount!==account)throw Error("Account data unavailable");
    progress=cloudStudyView(snapshot).progress;daily=historyDailyMap(snapshot);
  }else{
    const [saved,day]=await Promise.all([loadProgress(),loadDaily()]);
    progress=mergeProgress(saved,state.progress);
    const latest=mergeDaily(day,state.daily);
    daily=cloudValidDay(latest.day)?{[latest.day]:mergedRecord(latest)}:{};
  }
  const backup={format:HISTORY_BACKUP_FORMAT,version:1,source:account?"cloud":"device",createdAt:new Date().toISOString(),progress,daily};
  validateHistoryBackup(backup);
  return backup;
}
async function exportHistoryBackup(){
  if(cloudSwitching||judging)return;
  cloudSwitching=true;cloudRender();
  try{
    const json=JSON.stringify(await makeHistoryBackup(),null,2);
    const blob=new Blob([json],{type:"application/json"});
    if(blob.size>HISTORY_BACKUP_MAX_BYTES)throw Error("Backup too large");
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="position-drill-history-"+new Date().toISOString().slice(0,10)+".json";
    document.body.append(link);link.click();link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),10000);
    cloudNotice="History exported.";
  }catch{cloudNotice="History export failed. Your records are unchanged.";}
  finally{cloudSwitching=false;cloudRender();}
}
function historyBackupEvents(backup,snapshot){
  const events=cloudLegacyEvents(backup.progress,null,snapshot,state.positions);
  for(const [day,record] of Object.entries(backup.daily)){
    if(record.correct||record.wrong)events.push({id:crypto.randomUUID(),kind:"legacy-daily",positionKey:"",day,...record});
  }
  return events;
}
async function restoreHistoryBackup(raw){
  const backup=validateHistoryBackup(raw),account=cloudAccount;
  if(cloudSwitching||judging)throw Error("Busy");
  if(account){
    if(account.needsLogin||account.syncPaused||cloudBusy)throw Error("Cloud unavailable");
    if(!window.confirm("Restore this backup into an empty cloud account? Existing cloud records are never overwritten or added to. Only continue if this account has no study history."))return false;
    // Check the server, then check the latest shared IDB transaction. An
    // already-populated cloud account is deliberately not a restore target.
    await cloudSync();
    if(cloudAccount!==account||cloudNotice!=="Synced"||!cloudSnapshot||cloudSnapshot.cursor!==0||cloudSnapshot.pending.length)throw Error("Cloud account not empty or not synced");
    cloudSwitching=true;cloudRender();
    try{
      const snapshot=await cloudMutate(account,s=>{
        if(s.cursor||s.pending.length||Object.keys(s.base).length||Object.keys(s.answers).length)throw Error("Cloud account not empty");
        for(const event of historyBackupEvents(backup,s))s.pending.push(event);
      });
      cloudPublish(account,snapshot);cloudNotice="Backup restored. Syncing…";
    }finally{cloudSwitching=false;cloudRender();cloudSchedule(0);}
  }else{
    if(!window.confirm("Restore into this browser's device history? For each position, keep the higher correct and incorrect counts. Older daily totals remain in the backup file; this browser stores only its current/latest day."))return false;
    cloudSwitching=true;cloudRender();
    try{
      const day=Object.keys(backup.daily).sort().at(-1);
      const importedDaily=day?{day,...backup.daily[day]}:null;
      const [saved,daily]=await Promise.all([loadProgress(),loadDaily()]);
      const outcome=await updateLocalDB([STORAGE_KEY,DAILY_STORAGE_KEY],values=>{
        const snapshot={progress:mergeProgress(mergeProgress(mergeProgress(saved,state.progress),values.get(STORAGE_KEY)),backup.progress),
          daily:mergeDaily(daily,state.daily,values.get(DAILY_STORAGE_KEY),importedDaily)};
        return {writes:[[STORAGE_KEY,snapshot.progress],[DAILY_STORAGE_KEY,snapshot.daily]],result:snapshot};
      });
      if(!outcome.ok)throw Error("Storage unavailable");
      publishStudySnapshot(outcome.result);
      resetCurrentSelection();renderCurrent();
      cloudNotice="Backup restored.";
    }finally{cloudSwitching=false;cloudRender();}
  }
  return true;
}
function installHistoryBackup(){
  const file=document.getElementById("history-backup-file");
  document.getElementById("history-export").addEventListener("click",()=>void exportHistoryBackup());
  document.getElementById("history-restore").addEventListener("click",()=>{if(!cloudSwitching&&!judging)file.click();});
  file.addEventListener("change",async()=>{
    const selected=file.files?.[0];file.value="";
    if(!selected)return;
    try{
      if(selected.size>HISTORY_BACKUP_MAX_BYTES)throw Error("Backup too large");
      await restoreHistoryBackup(JSON.parse(await selected.text()));
    }catch{
      cloudNotice="Restore failed. Check the backup file and available storage; cloud restore requires an empty, synchronized account.";
      cloudRender();
    }
  });
}
