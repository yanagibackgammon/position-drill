// Real browser/IndexedDB; mock Google and the deployed API at the network boundary.
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const base=process.env.POSITION_DRILL_TEST_URL||"http://127.0.0.1:8765/";
const api="https://position-drill-sync.nobusukeyanagi-backgammon.workers.dev";
const sessions=new Map(),events=new Map(),generations=new Map();
const picture="https://lh3.googleusercontent.com/mock-profile";
const credential=who=>["eyJhbGciOiJSUzI1NiJ9",Buffer.from(JSON.stringify({sub:who==="alice"?"111":"222",picture:who==="alice"?picture:"https://example.invalid/not-google"})).toString("base64url"),"test"].join(".");
let serial=0,offline=false;
async function setup(browser,viewport={width:1280,height:900},legacyURL=false){
  const context=await browser.newContext({viewport,reducedMotion:"reduce"});
  let gisRequests=0;
  await context.route("https://accounts.google.com/gsi/client",route=>{
    gisRequests++;
    return route.fulfill({status:200,contentType:"application/javascript",body:`window.google={accounts:{id:{initialize(o){window.mockGISCallback=o.callback;window.mockGISNonce=o.nonce;},renderButton(target,options){window.mockGISButtonOptions=options;const b=document.createElement("button");b.type="button";b.textContent="Sign in with Google";b.addEventListener("click",()=>window.mockGISCallback({credential:window.mockGISCredential}));target.appendChild(b);}}}};`});
  });
  await context.route(picture,route=>route.fulfill({status:200,contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="blue"/></svg>'}));
  await context.route(api+"/**",async route=>{
    const r=route.request(),path=new URL(r.url()).pathname,method=r.method();
    const headers={"Access-Control-Allow-Origin":new URL(base).origin,"Access-Control-Allow-Headers":"authorization,content-type","Access-Control-Allow-Methods":"GET,POST,DELETE,OPTIONS"};
    const finish=(status,json)=>route.fulfill({status,headers,...(json===null?{}:{json})});
    if(method==="OPTIONS")return finish(204,null);
    if(offline)return finish(503,{error:"offline"});
    if(path==="/v1/session"&&method==="POST"){
      const userId=JSON.parse(Buffer.from(r.postDataJSON().credential.split(".")[1],"base64url").toString()).sub;
      const token=(++serial).toString(16).padStart(64,"0"),expiresAt=Math.floor(Date.now()/1000)+86400;
      const nonceVerified=typeof r.postDataJSON().nonce==="string"&&/^[0-9a-f]{64}$/.test(r.postDataJSON().nonce);
      if(!generations.has(userId))generations.set(userId,require("node:crypto").randomUUID());
      const generation=generations.get(userId);
      sessions.set(token,{userId,expiresAt,generation,nonceVerified});return finish(200,{userId,token,expiresAt,generation,nonceVerified});
    }
    const token=(r.headers().authorization||"").slice(7),session=sessions.get(token);
    if(!session)return finish(401,{error:"session_expired"});
    if(path==="/v1/session"){
      if(method==="DELETE"){sessions.delete(token);return finish(204,null);}
      return finish(200,session);
    }
    if(path==="/v1/account"&&method==="DELETE"){
      if(!session.nonceVerified)return finish(428,{error:"reauthentication_required"});
      events.delete(session.userId);generations.delete(session.userId);
      for(const [key,value] of sessions)if(value.userId===session.userId)sessions.delete(key);
      return finish(204,null);
    }
    const body=r.postDataJSON(),list=events.get(session.userId)||[];
    if(body.generation!==session.generation)return finish(409,{error:"account_generation_changed"});
    if(body.cursor>list.length||(body.anchor&&list[body.cursor-1]?.id!==body.anchor))return finish(409,{error:"cursor_diverged"});
    const previousAnchor=list[body.cursor-1]?.id??null;
    for(const e of body.events)if(!list.some(old=>old.id===e.id))list.push({...e,seq:list.length+1});
    events.set(session.userId,list);
    const page=list.filter(e=>e.seq>body.cursor).slice(0,256);
    return finish(200,{accepted:body.events.map(e=>e.id),events:page,cursor:page.at(-1)?.seq??body.cursor,previousAnchor,hasMore:list.length>(page.at(-1)?.seq??body.cursor)});
  });
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(15000);
  page.on("pageerror",e=>errors.push(String(e)));
  page.on("dialog",d=>d.accept(d.type()==="prompt"?"DELETE":undefined));
  await page.goto(base+(legacyURL?"?sync=1":""),{waitUntil:"domcontentloaded"});
  await page.waitForFunction(()=>typeof cloudEnabled!=="undefined"&&cloudEnabled&&state.positions.length&&!document.querySelector("#cloud-study").hidden);
  assert.equal(await page.locator("#cloud-study").isVisible(),false,"account controls are hidden when the menu is closed");
  assert.equal(await page.locator("#folder-modal .sort-modal-filters > :last-child").getAttribute("id"),"cloud-study");
  await page.locator("#board-google-button button").waitFor({state:"visible"});
  assert.equal(gisRequests,1,"GIS loads for the sign-in gate");
  assert.equal(await page.locator("#board-image").isVisible(),false);
  assert.equal(await page.locator("#board-image").getAttribute("src"),null);
  assert.equal(await page.locator("#answer-button").isVisible(),false);
  assert.equal(await page.evaluate(()=>state.current),null);
  return {context,page,errors,getGISRequests:()=>gisRequests};
}
// Open the same hamburger menu a real user uses, including after reload.
async function assertCenteredAccountIcon(page, selector) {
  const offset=await page.evaluate(selector=>{
    const button=document.querySelector("#sort-button").getBoundingClientRect();
    const icon=document.querySelector(selector).getBoundingClientRect();
    return {width:icon.width,x:Math.abs(icon.left+icon.width/2-button.left-button.width/2)};
  },selector);
  assert.ok(offset.width>0 && offset.x<1,"account icon must be centered: "+JSON.stringify(offset));
}
async function verifyAccountActions(page) {
  const layout=await page.evaluate(()=>{
    const panel=document.querySelector(".cloud-study").getBoundingClientRect();
    const signout=document.querySelector("#cloud-signout");
    const migrate=document.querySelector("#cloud-import");
    const erase=document.querySelector("#cloud-delete");
    const center=el=>{const r=el.getBoundingClientRect();return Math.abs(r.left+r.width/2-panel.left-panel.width/2)<1;};
    const m=getComputedStyle(migrate),d=getComputedStyle(erase);
    const mr=migrate.getBoundingClientRect(),dr=erase.getBoundingClientRect(),sr=signout.getBoundingClientRect();
    const group=migrate.parentElement,gr=group.getBoundingClientRect();
    return {singleButton:document.querySelectorAll(".cloud-study-buttons button").length===1,
      sameStyle:["fontSize","color","textDecorationLine","backgroundColor","borderTopWidth","paddingTop","marginTop"].every(k=>m[k]===d[k]),
      underlined:m.textDecorationLine.includes("underline"),
      order:migrate.nextElementSibling===erase && mr.right<=dr.left && Math.abs(mr.top+mr.height/2-dr.top-dr.height/2)<1,
      centered:[signout,group].every(center),
      fits:mr.left>=gr.left-1&&dr.right<=gr.right+1,
      signoutSize:Math.abs(sr.width-240)<1&&Math.abs(sr.height-Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--check-button-height")))<1,
      matchingRadius:getComputedStyle(signout).borderRadius===getComputedStyle(document.querySelector("#answer-button")).borderRadius};
  });
  assert.deepEqual(layout,{singleButton:true,sameStyle:true,underlined:true,order:true,centered:true,fits:true,signoutSize:true,matchingRadius:true});
}
async function accountMenu(page) {
  if (!(await page.locator("#folder-modal").isVisible())) await page.locator("#sort-button").click();
  await page.locator("#cloud-study").waitFor({state:"visible"});
}
// An initial automatic flush can race the manual flush. Wait for any active
// request before initiating a new one; report failures at the actual stage.
const sync=async p=>{
  await p.waitForFunction(()=>!cloudBusy&&!cloudSwitching);
  await p.evaluate(()=>cloudSync());
  await p.waitForFunction(()=>!cloudBusy);
};
const login=async(p,who)=>{
  await p.evaluate(token=>cloudSignIn(token),credential(who));
  await p.waitForFunction(id=>cloudAccount?.userId===id&&!cloudSwitching,who==="alice"?"111":"222");
  await sync(p);
};
// Do not serialize the entire position corpus or compare cache internals.
const total=p=>p.evaluate(()=>{const {correct,wrong}=cachedTotalRecord();return {correct,wrong};});
async function main(){
  const browser=await chromium.launch({headless:true});
  try{
    console.log("Cloud test: normal production URL and legacy test URL");
    const a=await setup(browser),b=await setup(browser,{width:320,height:720},true);
    const p=a.page,q=b.page;
    await assertCenteredAccountIcon(p,"#sort-button .menu-toggle-icon");
    await assertCenteredAccountIcon(q,"#sort-button .menu-toggle-icon");
    await p.evaluate(()=>persistStudyAnswer(state.positions[0],"correct"));
    assert.equal((await total(p)).correct,1);
    console.log("Cloud test: guest isolation and first sign-in");
    await p.locator("#board-google-button button").waitFor({state:"visible"});
    await p.keyboard.press("Enter");
    await p.evaluate(()=>setKind("double"));
    assert.equal(await p.evaluate(()=>state.current),null,"filters and shortcuts cannot expose a guest question");
    await accountMenu(p);
    assert.equal(await p.locator("#board-login").isVisible(),false,"hide the board sign-in while the account menu is open");
    await p.locator("#cloud-google-button button").waitFor({state:"visible"});
    assert.equal(await p.getByRole("button",{name:"Sign in with Google",exact:true}).count(),1,"only the menu sign-in is exposed");
    assert.deepEqual(await p.evaluate(()=>window.mockGISButtonOptions),{theme:"filled_black",size:"large",text:"signin_with",shape:"rectangular",width:240,logo_alignment:"left"});
    assert.equal(await p.locator("#cloud-study > :last-child").textContent(),"Privacy Policy & Terms of Use");
    assert.equal(await p.locator("#history-export, #history-restore, #history-backup-file").count(),0);
    const policy=await p.request.get(base+"privacy.html");assert.equal(policy.status(),200);
    const policyText=await policy.text();
    assert.ok(policyText.includes("Delete cloud history")&&policyText.includes('id="terms"'));
    assert.ok(!policyText.includes("Export history")&&!policyText.includes("Restore history"));
    assert.equal(a.getGISRequests(),1);
    assert.equal(await p.locator("#cloud-account").count(),0);
    assert.equal(await p.locator("#cloud-signin").count(),0);
    assert.equal(await p.locator("#cloud-status").isVisible(),false,"no routine guest explanation");
    assert.equal(await p.locator("#cloud-menu-avatar").isVisible(),false);
    await p.evaluate(token=>{window.mockGISCredential=token;},credential("alice"));
    await p.locator("#sort-button").click();
    await p.locator("#board-google-button button").click();
    await p.waitForFunction(()=>cloudAccount?.userId==="111"&&!cloudSwitching&&state.current);
    assert.equal(await p.locator("#board-login").isVisible(),false);
    await accountMenu(p);
    await sync(p);
    assert.equal((await total(p)).correct,0,"guest not uploaded automatically");
    await p.waitForFunction(()=>cloudNotice==="Synced");
    assert.equal(await p.locator("#cloud-status").isVisible(),false,"no routine synced message");
    await p.locator("#sort-button").click();
    await p.locator("#cloud-menu-photo").waitFor({state:"visible"});
    assert.equal(await p.locator("#cloud-menu-photo").getAttribute("src"),picture);
    assert.equal(await p.locator("#sort-button .menu-toggle-icon").isVisible(),false);
    await assertCenteredAccountIcon(p,"#cloud-menu-photo");
    await accountMenu(p);
    assert.equal(await p.locator("#cloud-menu-avatar").isVisible(),false,"menu keeps the close icon");
    await assertCenteredAccountIcon(p,"#sort-button .menu-toggle-icon");
    await verifyAccountActions(p);
    await accountMenu(p);
    await p.locator("#cloud-import").click();
    await p.waitForFunction(()=>!cloudSwitching);
    await sync(p);await p.waitForFunction(()=>cloudSnapshot.pending.length===0);
    assert.equal((await total(p)).correct,1);
    console.log("Cloud test: historical import and second device");
    await login(q,"alice");
    await q.waitForFunction(()=>cachedTotalRecord().correct===1);
    await accountMenu(q);
    await verifyAccountActions(q);
    await assertCenteredAccountIcon(q,"#sort-button .menu-toggle-icon");
    await q.locator("#sort-button").click();
    await assertCenteredAccountIcon(q,"#cloud-menu-photo");
    console.log("Cloud test: failed request retains answer");
    offline=true;
    await p.evaluate(()=>persistStudyAnswer(state.current,"wrong"));
    await sync(p);
    assert.equal(await p.evaluate(()=>cloudSnapshot.pending.length),1);
    assert.equal((await total(p)).wrong,1);
    console.log("Cloud test: retry and convergence");
    offline=false;
    // Simulate passage of the retry delay, not a manual user-facing sync button.
    await p.evaluate(()=>{cloudRetryAfter=0;});
    await Promise.all([sync(p),q.evaluate(()=>persistStudyAnswer(state.current,"correct"))]);
    await sync(q);await sync(p);
    await p.waitForFunction(()=>cloudSnapshot.pending.length===0&&cachedTotalRecord().correct===2&&cachedTotalRecord().wrong===1);
    await q.waitForFunction(()=>cloudSnapshot.pending.length===0&&cachedTotalRecord().correct===2&&cachedTotalRecord().wrong===1);
    console.log("Cloud test: reload, new tab persistence and account separation");
    // Reload preserves account and local cache; no guest overwrite.
    await p.reload({waitUntil:"domcontentloaded"});
    await p.waitForFunction(()=>cloudAccount?.userId==="111"&&!cloudSwitching&&cachedTotalRecord().correct===2);
    await p.locator("#cloud-menu-photo").waitFor({state:"visible"});
    // A fresh top-level page has no old tab sessionStorage. The same browser
    // profile must restore the account without invoking Google again.
    const reopened=await a.context.newPage();
    reopened.on("pageerror",e=>a.errors.push(String(e)));
    await reopened.goto(base,{waitUntil:"domcontentloaded"});
    await reopened.waitForFunction(()=>cloudAccount?.userId==="111"&&!cloudSwitching&&state.current&&cachedTotalRecord().correct===2);
    assert.equal(await reopened.locator("#board-login").isVisible(),false);
    assert.equal(await reopened.evaluate(()=>sessionStorage.getItem(CLOUD_SESSION_KEY)),null);
    assert.equal(await reopened.evaluate(()=>cloudLoadSession()?.token),await p.evaluate(()=>cloudAccount.token));
    assert.equal(a.getGISRequests(),1,"restored sessions must not load Google sign-in");
    await accountMenu(p);
    await p.locator("#cloud-signout").click();
    await p.waitForFunction(()=>!cloudAccount&&!cloudSwitching);
    assert.deepEqual(await total(p),{correct:1,wrong:0});
    assert.equal(await p.locator("#board-image").isVisible(),false);
    assert.equal(await p.locator("#board-image").getAttribute("src"),null);
    assert.equal(await p.locator("#answer-panel").isVisible(),false);
    assert.equal(await p.evaluate(()=>state.current),null);
    await reopened.waitForFunction(()=>!drillAccessAllowed()&&state.current===null);
    assert.equal(await reopened.locator("#board-image").isVisible(),false);
    await reopened.reload({waitUntil:"domcontentloaded"});
    await reopened.waitForFunction(()=>cloudEnabled&&!cloudSwitching&&!cloudAccount&&state.positions.length);
    assert.equal(await reopened.evaluate(()=>cloudLoadSession()),null);
    await reopened.locator("#board-google-button button").waitFor({state:"visible"});
    await reopened.close();
    await p.locator("#sort-button").click();
    await p.locator("#board-google-button button").waitFor({state:"visible"});
    assert.equal(await p.locator("#cloud-menu-avatar").getAttribute("hidden"),"");
    assert.equal(await p.locator("#cloud-menu-photo").getAttribute("src"),null);
    await login(p,"bob");
    assert.deepEqual(await total(p),{correct:0,wrong:0});
    assert.equal(await p.locator("#cloud-menu-photo").getAttribute("src"),null,"non-Google image must not load");
    await p.evaluate(()=>persistStudyAnswer(state.current,"wrong"));
    await sync(p);
    assert.equal((await total(p)).wrong,1);
    assert.deepEqual(await total(q),{correct:2,wrong:1});
    await accountMenu(p);
    await p.locator("#cloud-signout").click();
    await p.waitForFunction(()=>!cloudAccount&&!cloudSwitching);
    await login(p,"alice");
    assert.deepEqual(await total(p),{correct:2,wrong:1});
    console.log("Cloud test: repeat import is idempotent");
    // Importing the same historical record again is not an increment.
    await accountMenu(p);
    await p.locator("#cloud-import").click();
    await p.waitForFunction(()=>!cloudSwitching);
    await sync(p);
    assert.deepEqual(await total(p),{correct:2,wrong:1});
    console.log("Cloud test: deletion, session revocation and safe reauthentication");
    await p.locator("#cloud-delete").click();
    await p.waitForFunction(()=>!!cloudDeleteIntent);
    assert.equal(events.get("111").length>0,true,"typing DELETE alone must not erase");
    await p.getByRole("button",{name:"Cancel deletion",exact:true}).click();
    assert.equal(await p.evaluate(()=>cloudDeleteIntent),null);
    await p.locator("#cloud-delete").click();
    await p.getByRole("button",{name:"Sign in with Google",exact:true}).waitFor({state:"visible"});
    await p.evaluate(token=>{window.mockGISCredential=token;},credential("alice"));
    await p.getByRole("button",{name:"Sign in with Google",exact:true}).click();
    await p.waitForFunction(()=>!cloudAccount&&!cloudSwitching);
    assert.deepEqual(await total(p),{correct:1,wrong:0},"guest data survives erasure");
    await sync(q);
    await q.waitForFunction(()=>cloudAccount?.needsLogin);
    assert.equal(await q.evaluate(()=>cloudLoadSession()),null,"revoked token is not restored on next visit");
    assert.equal(await q.locator("#board-image").isVisible(),false);
    assert.equal(await q.locator("#board-image").getAttribute("src"),null);
    assert.equal(await q.locator("#answer-panel").isVisible(),false);
    assert.equal(await q.evaluate(()=>state.current),null);
    await login(q,"alice");
    assert.deepEqual(await total(q),{correct:0,wrong:0},"erased data cannot return on re-login");
    await login(p,"alice");
    assert.deepEqual(await total(p),{correct:0,wrong:0},"initiating device is also reset");
    assert.equal(events.get("222").length,1,"other account untouched");
    assert.deepEqual([...a.errors,...b.errors],[]);
    console.log("Cloud browser tests passed: independent devices, guest isolation, offline retry, reload, account switching and repeat import (mock API/Google).");
    await a.context.close();await b.context.close();
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
