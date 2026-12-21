// Basic compatibility tests for the two additional browser engines.
const assert = require("node:assert/strict");
const { firefox, webkit } = require("playwright");
const base = process.env.POSITION_DRILL_TEST_URL || "http://127.0.0.1:8765/";
async function ready(page) {
  await page.waitForFunction(() => typeof state !== "undefined" && state.current &&
    document.querySelector("#board-image").complete &&
    document.querySelector("#board-image").naturalWidth > 0, undefined, {timeout:20000});
}
async function testEngine(name,engine) {
  const browser=await engine.launch({headless:true});
  const errors=[];
  try {
    const context=await browser.newContext({viewport:{width:1280,height:800},reducedMotion:"reduce"});
    const page=await context.newPage();
    await page.route("https://accounts.google.com/gsi/client",route=>route.fulfill({status:200,contentType:"application/javascript",
      body:'window.google={accounts:{id:{initialize(){},renderButton(target){const b=document.createElement("button");b.textContent="Sign in with Google";target.appendChild(b);}}}};'}));
    page.on("pageerror",e=>errors.push(String(e)));
  await page.route(/\/app\.js(?:\?|$)/,async route=>{
    const response=await route.fetch();
    const source=await response.text();
    assert.ok(source.includes("function drillAccessAllowed() {"));
    await route.fulfill({response,body:source.replace("function drillAccessAllowed() {","function drillAccessAllowed() { return true; } function unusedDrillAccessAllowed() {")});
  });
    await page.goto(base,{waitUntil:"domcontentloaded"});
    await ready(page);
    assert.equal(await page.title(),"POSITION DRILL");
    const position=await page.evaluate(()=>state.current.id);
    await page.locator("#answer-button").click();
    await page.waitForFunction(()=>state.answered);
    await ready(page);
    assert.ok(await page.locator("#action-analysis .action-option").count()>0);
    await page.locator("#correct-button").click();
    await page.waitForFunction(()=>!state.answered && cachedTotalRecord().correct===1);
    await ready(page);
    assert.notEqual(await page.evaluate(()=>state.current.id),position);
    // This test checks persisted records after an ordinary reload. Let the
    // speculative analysis requests finish before replacing the document:
    // WebKit can report a cancelled fetch as a page error during navigation.
    // Do not suppress page errors or skip the separate interrupted-data tests.
    await page.evaluate(async () => { await Promise.all([...analysisCache.values()]); });
    await page.reload({waitUntil:"domcontentloaded"});
    await ready(page);
    assert.equal(await page.evaluate(()=>cachedTotalRecord().correct),1);
    await page.locator("#sort-button").click();
    assert.equal(await page.locator("#sort-button").getAttribute("aria-expanded"),"true");
    await page.getByRole("button",{name:"Sign in with Google",exact:true}).waitFor({state:"visible"});
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#sort-button").getAttribute("aria-expanded"),"false");
    for (const kind of ["double","take"]) {
      await page.evaluate(k=>setKind(k),kind);
      await ready(page);
      await page.locator("#answer-button").click();
      await page.waitForFunction(()=>state.answered);
      await ready(page);
      assert.equal(await page.evaluate(()=>state.current.decisionKind),kind);
    }
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"narrow viewport overflow");
    assert.deepEqual(errors,[],"uncaught browser errors");
    await context.close();
    console.log("Compatibility passed: "+name+" (three modes, answer, persistence, filter, narrow viewport)");
  } finally {await browser.close();}
}
(async()=>{await testEngine("Firefox",firefox);await testEngine("WebKit",webkit);})().catch(e=>{console.error(e);process.exitCode=1;});
