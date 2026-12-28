// Diagnostic accessibility audit, external service outage and bounded long session.
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const {source:axeSource}=require("axe-core");
const base=process.env.POSITION_DRILL_TEST_URL||"http://127.0.0.1:8765/";
const ready=p=>p.waitForFunction(()=>state.current&&document.querySelector("#board-image")?.complete&&document.querySelector("#board-image")?.naturalWidth>0);
async function audit(page,label){
  await page.evaluate(axeSource);
  const result=await page.evaluate(()=>axe.run({runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa"]}}));
  const issues=result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target)}));
  console.log("Accessibility "+label+": "+JSON.stringify(issues));
  // Critical machine-detectable regressions block release. Other findings
  // are reported for review; automated checks are not WCAG certification.
  assert.equal(issues.filter(v=>v.impact==="critical").length,0,"critical accessibility failure");
}
async function mobileEndurance(browser){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:"reduce"});
  try {
    await context.route("https://accounts.google.com/**",r=>r.abort());
    await context.route("https://position-drill-sync.nobusukeyanagi-backgammon.workers.dev/**",r=>r.abort());
    const page=await context.newPage(),errors=[];
    page.on("pageerror",e=>errors.push(String(e)));
    await page.route(/\/app\.js(?:\?|$)/,async route=>{
      const response=await route.fetch(), source=await response.text();
      assert.ok(source.includes("function drillAccessAllowed() {"));
      await route.fulfill({response,body:source.replace("function drillAccessAllowed() {","function drillAccessAllowed() { return true; } function unusedDrillAccessAllowed() {")});
    });
    await page.goto(base,{waitUntil:"domcontentloaded"});await ready(page);
    const session=await context.newCDPSession(page);
    await session.send("HeapProfiler.collectGarbage");
    const before=(await session.send("Runtime.getHeapUsage")).usedSize;
    let maxBoards=0,maxAnalysis=0,maxActive=0,maxPendingBoards=0;
    const started=Date.now();
    for(let i=0;i<300;i++){
      if(i%5===0){
        await page.locator("#answer-button").click();
        await page.waitForFunction(()=>state.answered);
        await page.locator("#correct-button").click();
        await page.waitForFunction(()=>!state.answered&&!judging);
      }else await page.locator("#next-button").click();
      await ready(page);
      const counts=await page.evaluate(()=>({boards:boardPreloadCache.size,analysis:analysisCache.size,
        active:analysisInFlight.size,pendingBoards:[...boardPreloadCache.values()].filter(image=>!image.complete).length,policy:preloadPolicy(),queued:state.boardQueue.length}));
      maxBoards=Math.max(maxBoards,counts.boards);
      maxAnalysis=Math.max(maxAnalysis,counts.analysis);
      maxActive=Math.max(maxActive,counts.active);
      maxPendingBoards=Math.max(maxPendingBoards,counts.pendingBoards);
      assert.ok(counts.policy.boards<=1&&counts.policy.analyses===0&&!counts.policy.answers);
      assert.ok(counts.queued<=1&&counts.boards<=4&&counts.analysis<=6&&counts.active<=1&&counts.pendingBoards<=1,"mobile resource budget exceeded");
    }
    await page.evaluate(async()=>{await Promise.allSettled([...analysisCache.values()]);});
    await session.send("HeapProfiler.collectGarbage");
    const after=(await session.send("Runtime.getHeapUsage")).usedSize;
    assert.equal(await page.evaluate(()=>cachedTotalRecord().correct),60);
    assert.ok(after-before<50*1024*1024,"mobile retained-heap regression");
    assert.deepEqual(errors,[]);
    console.log("300-question mobile endurance: "+JSON.stringify({ms:Date.now()-started,heapBefore:before,heapAfter:after,maxBoards,maxAnalysis,maxActive,maxPendingBoards,correct:60}));
  }finally{await context.close();}
}
async function main(){
  const browser=await chromium.launch({headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:"reduce"});
    await context.route("https://accounts.google.com/**",r=>r.abort());
    await context.route("https://position-drill-sync.nobusukeyanagi-backgammon.workers.dev/**",r=>r.abort());
    const page=await context.newPage(),errors=[];
    page.on("pageerror",e=>errors.push(String(e)));
  await page.route(/\/app\.js(?:\?|$)/,async route=>{
    const response=await route.fetch();
    const source=await response.text();
    assert.ok(source.includes("function drillAccessAllowed() {"));
    await route.fulfill({response,body:source.replace("function drillAccessAllowed() {","function drillAccessAllowed() { return true; } function unusedDrillAccessAllowed() {")});
  });
    await page.goto(base,{waitUntil:"domcontentloaded"});await ready(page);
    await audit(page,"desktop");
    await page.locator("#sort-button").click();
    await page.waitForFunction(()=>document.querySelector("#cloud-status").textContent.includes("could not load"));
    await audit(page,"menu / external service unavailable");
    await page.keyboard.press("Escape");
    const session=await context.newCDPSession(page);
    await session.send("HeapProfiler.collectGarbage");
    const heapBefore=(await session.send("Runtime.getHeapUsage")).usedSize;
    const start=Date.now();
    for(let i=0;i<60;i++){
      if(i%5===0){
        await page.locator("#answer-button").click();
        await page.waitForFunction(()=>state.answered);
        await page.locator("#correct-button").click();
        await page.waitForFunction(()=>!state.answered&&!judging);
      }else await page.locator("#next-button").click();
      await ready(page);
    }
    await session.send("HeapProfiler.collectGarbage");
    const heapAfter=(await session.send("Runtime.getHeapUsage")).usedSize;
    const counts=await page.evaluate(()=>({correct:cachedTotalRecord().correct,boards:boardPreloadCache.size,analysis:analysisCache.size,boardLimit:BOARD_PRELOAD_CACHE_LIMIT,analysisLimit:ANALYSIS_CACHE_LIMIT}));
    assert.equal(counts.correct,12);
    assert.ok(counts.boards<=counts.boardLimit&&counts.analysis<=counts.analysisLimit);
    assert.ok(heapAfter-heapBefore<100*1024*1024,"large retained-heap regression");
    console.log("60-question guest session with blocked Google/API: "+JSON.stringify({ms:Date.now()-start,heapBefore,heapAfter,...counts}));
    for(const width of [320,390,430]){
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"narrow layout overflow");
    }
    await audit(page,"mobile");
    await page.goto(base+"privacy.html",{waitUntil:"load"});
    await page.locator("#privacy").waitFor({state:"visible"});
    await page.locator("#terms").waitFor({state:"visible"});
    await audit(page,"combined privacy policy / terms of use");
    // The old URL is a compatibility redirect. Wait for its destination
    // document instead of injecting axe into the outgoing execution context.
    const legacyDestination=new URL("privacy.html#terms",base).href;
    await page.goto(base+"terms.html",{waitUntil:"domcontentloaded"});
    await page.waitForURL(legacyDestination,{waitUntil:"load"});
    await page.locator("#terms").waitFor({state:"visible"});
    assert.equal(page.url(),legacyDestination,"legacy terms URL must redirect to combined terms section");
    assert.deepEqual(errors,[]);
    await context.close();
    await mobileEndurance(browser);
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
