// CI-only dependency: pinned Playwright. Tests the assembled public site.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { performance } = require("node:perf_hooks");
const fs = require("node:fs");
const base = process.env.POSITION_DRILL_TEST_URL || "http://127.0.0.1:8765/";
const metrics = {};
const budgets = { cold: 10000, check: 5000, skip: 5000, warm: 10000, stress: 5000 };
function measured(name, start) {
  const ms = Math.round(performance.now() - start);
  metrics[name + "Ms"] = ms;
  assert.ok(ms <= budgets[name], name + " exceeded local CI budget: " + ms + "ms");
}
async function ready(page) {
  await page.waitForFunction(() => typeof state !== "undefined" && state.current &&
    document.querySelector("#board-image").complete &&
    document.querySelector("#board-image").naturalWidth > 0, undefined, {timeout: 20000});
}
async function analysisReady(page) {
  await page.waitForFunction(() => state.current && Array.isArray(state.current.candidates));
}
async function check(page) {
  await page.locator("#answer-button").click();
  await page.waitForFunction(() => state.answered && !document.querySelector("#judge-buttons").hidden);
  await ready(page);
}
async function bodyFocus(page) {
  await page.evaluate(() => document.activeElement?.blur());
}
async function main() {
  const browser = await chromium.launch({headless:true});
  const errors = [];
  const external = [];
  const observe = page => {
    page.on("pageerror", error => errors.push(String(error)));
    page.on("request", request => {
      if (!request.url().startsWith(base) && !request.url().startsWith("data:")) external.push(request.url());
    });
  };
  try {
    const context = await browser.newContext({viewport:{width:1440,height:900}, reducedMotion:"reduce"});
    const page = await context.newPage();
    observe(page);
    let start = performance.now();
    await page.goto(base, {waitUntil:"domcontentloaded"});
    await ready(page);
    measured("cold", start);
    assert.equal(await page.title(), "POSITION DRILL");
    assert.ok(await page.evaluate(() => state.positions.length > 0));
    // Verify the first real checker question and displayed candidate.
    await analysisReady(page);
    start = performance.now();
    await check(page);
    measured("check", start);
    assert.ok(await page.locator("#action-analysis .action-option").count() > 0);
    const before = await page.evaluate(() => cachedTotalRecord().correct);
    await page.locator("#correct-button").click();
    await page.waitForFunction(previous => cachedTotalRecord().correct === previous + 1 && !state.answered, before);
    await ready(page);
    // Skip advances without recording a result.
    const prev = await page.evaluate(() => state.current.id);
    start = performance.now();
    await page.locator("#next-button").click();
    await page.waitForFunction(id => state.current && state.current.id !== id, prev);
    await ready(page);
    measured("skip", start);
    assert.equal(await page.evaluate(() => cachedTotalRecord().correct), before + 1);
    // Sort menu and Escape.
    await page.locator("#sort-button").click();
    await page.waitForFunction(() => !document.querySelector("#folder-modal").hidden);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#folder-modal").hidden);
    // Native keyboard activation and PIP toggle.
    await bodyFocus(page);
    await page.keyboard.press("p");
    assert.equal(await page.evaluate(() => state.pipRevealed), true);
    await page.keyboard.press("p");
    assert.equal(await page.evaluate(() => state.pipRevealed), false);
    // Warm load must preserve learning history and may use its IDB index.
    await page.waitForFunction(() => !!localStorage.getItem(INDEX_CACHE_MARKER));
    let warmIndexRequests = 0;
    const countIndex = req => { if (req.url().endsWith("/data/index-v2.json")) warmIndexRequests++; };
    page.on("request", countIndex);
    start = performance.now();
    await page.reload({waitUntil:"domcontentloaded"});
    await ready(page);
    measured("warm", start);
    page.off("request", countIndex);
    metrics.warmIndexRequests = warmIndexRequests;
    assert.equal(warmIndexRequests, 0, "unchanged warm load should reuse IndexedDB index");
    assert.equal(await page.evaluate(() => cachedTotalRecord().correct), before + 1);
    // Concurrent transactions from two real tabs must both survive.
    const other = await context.newPage();
    observe(other);
    await other.goto(base, {waitUntil:"domcontentloaded"});
    await ready(other);
    const position = await page.evaluate(() => state.current);
    const previousCount = await page.evaluate(p => recordFor(p).wrong, position);
    await Promise.all([
      page.evaluate(p => persistStudyAnswer(p,"wrong"),position),
      other.evaluate(p => persistStudyAnswer(p,"wrong"),position),
    ]);
    await page.waitForFunction(({p, n}) => recordFor(p).wrong === n + 2, {p:position,n:previousCount});
    await other.waitForFunction(({p, n}) => recordFor(p).wrong === n + 2, {p:position,n:previousCount});
    await other.close();
    // All decision modes produce a question and an answer.
    for (const kind of ["double", "take"]) {
      await page.evaluate(k => setKind(k), kind);
      await ready(page);
      await analysisReady(page);
      await check(page);
      assert.equal(await page.evaluate(() => state.current.decisionKind),kind);
    }
    // Stress only the actual compact decoder, without altering study state.
    const stressMs = await page.evaluate(async () => {
      const raw = await (await fetch(INDEX_URL)).json();
      const idCol = raw.fields.indexOf("id");
      const source = raw.rows;
      raw.rows = Array.from({length:50000},(_,i) => {
        const row = source[i % source.length].slice(); row[idCol] = "stress-" + i; return row;
      });
      raw.meta.positionCount = raw.rows.length;
      const start = performance.now();
      const decoded = decodeQuestionIndex(raw);
      if (decoded.positions.length !== 50000) throw new Error("Stress decoder count mismatch");
      return performance.now() - start;
    });
    metrics.stressMs = Math.round(stressMs);
    assert.ok(stressMs <= budgets.stress, "50k decoder budget exceeded");
    await context.close();

    // Actual mobile viewport and touch-enabled browser context.
    const mobile = await browser.newContext({viewport:{width:390,height:844}, isMobile:true,hasTouch:true,deviceScaleFactor:2,reducedMotion:"reduce"});
    const mp = await mobile.newPage();
    observe(mp);
    await mp.goto(base,{waitUntil:"domcontentloaded"});
    await ready(mp);
    assert.ok(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), "mobile horizontal overflow");
    await mp.locator("#sort-button").tap();
    await mp.waitForFunction(() => !document.querySelector("#folder-modal").hidden);
    await mp.locator('[data-sort-section="progress"] summary').tap();
    await mp.locator('[data-filter="unanswered"]').tap();
    assert.equal(await mp.locator('[data-filter="unanswered"]').getAttribute("aria-pressed"),"true");
    await mp.locator("#sort-button").tap();
    await ready(mp);
    await check(mp);
    assert.ok(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), "mobile answer overflow");
    await mobile.close();
    assert.deepEqual(errors, [], "uncaught browser errors");
    assert.deepEqual(external, [], "unexpected external network requests");
    console.log("Browser smoke tests passed: desktop, mobile, storage, filters, three decision modes, 50k decode.");
  } finally {
    fs.mkdirSync(".browser-results",{recursive:true});
    fs.writeFileSync(".browser-results/metrics.json",JSON.stringify({metrics,budgets,errors,external},null,2));
    console.log("Browser performance: " + JSON.stringify(metrics));
    await browser.close();
  }
}
main().catch(error => {console.error(error);process.exitCode=1});
