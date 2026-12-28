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
async function verifyMenuCaptions(page) {
  const widths=await page.evaluate(()=>{
    const bar=document.querySelector(".menu-bar");
    return [...bar.children].map(el=>({name:el.id||"positions",width:el.getBoundingClientRect().width,left:el.getBoundingClientRect().left}));
  });
  assert.deepEqual(widths.map(c=>c.name),["positions","kind-selector-slot","match-selector-slot","sort-button"]);
  assert.ok(widths.every((c,i)=>i===0||c.left>widths[i-1].left),"menu order must match DOM order");
  assert.ok(Math.abs(widths[1].width-widths[2].width)<1,"selector widths must be equal: "+JSON.stringify(widths));
  assert.ok(Math.abs(widths[0].width-widths[3].width)<1,"outer cells must be equal: "+JSON.stringify(widths));
  assert.ok(widths[1].width>widths[0].width,"selectors should be wider than outer cells");
  const layout=await page.evaluate(()=>{
    const positions=document.querySelector(".menu-position-count span");
    const captions=[...document.querySelectorAll(".menu-selector .selector-caption")];
    const top=positions.getBoundingClientRect().top;
    const ref=getComputedStyle(positions);
    return captions.map(c=>{
      const s=getComputedStyle(c),r=c.getBoundingClientRect(),b=c.closest("button").getBoundingClientRect();
      return {text:c.textContent, aligned:Math.abs(r.top-top)<1,
        typography:s.fontSize===ref.fontSize&&s.fontWeight===ref.fontWeight&&s.color===ref.color,
        fits:r.left>=b.left&&r.right<=b.right&&r.bottom<=b.bottom};
    });
  });
  assert.deepEqual(layout,["Decision Type","Match Type"].map(text=>({text,aligned:true,typography:true,fits:true})));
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
async function recoveryTests(browser, observe) {
  const context = await browser.newContext({viewport:{width:1280,height:800},reducedMotion:"reduce"});
  const page = await context.newPage();
  await observe(page);
  try {
    await page.goto(base,{waitUntil:"domcontentloaded"});
    await ready(page);
    await analysisReady(page);
    await check(page);
    const snapshot = await page.evaluate(() => ({
      id:state.current.id, epoch:questionEpoch, selected:state.selectedCheckerCandidateIndex,
      board:elements.board.src, version:state.dataVersion, path:state.current.analysisPath
    }));
    // Real browser refresh with an unchanged question and a new manifest.
    const version = snapshot.version + "-ci";
    const raw = await page.evaluate(async () => (await fetch(INDEX_URL)).json());
    raw.meta.contentVersion = version;
    const manifestRoute = route => route.fulfill({json:{contentVersion:version,positionCount:raw.rows.length,schemaVersion:1}});
    const indexRoute = route => route.fulfill({json:raw});
    await page.route("**/data/manifest.json",manifestRoute);
    await page.route("**/data/index-v2.json",indexRoute);
    await page.evaluate(() => refreshPositionsSilently());
    await page.waitForFunction(v => state.dataVersion === v,version);
    assert.deepEqual(await page.evaluate(() => ({
      id:state.current.id,epoch:questionEpoch,selected:state.selectedCheckerCandidateIndex,board:elements.board.src,answered:state.answered
    })),{id:snapshot.id,epoch:snapshot.epoch,selected:snapshot.selected,board:snapshot.board,answered:true});
    // A mismatching manifest/index must not replace the active question.
    await page.unroute("**/data/manifest.json",manifestRoute);
    const mismatched = route => route.fulfill({json:{contentVersion:"different-ci-version"}});
    await page.route("**/data/manifest.json",mismatched);
    await page.evaluate(() => refreshPositionsSilently());
    assert.equal(await page.evaluate(() => state.dataVersion),version);
    assert.equal(await page.evaluate(() => state.answered),true);
    await page.unroute("**/data/manifest.json",mismatched);
    await page.unroute("**/data/index-v2.json",indexRoute);
    await page.evaluate(() => {resetRefreshRecovery(); return refreshPositionsSilently();});
    await page.waitForFunction(v => state.dataVersion === v,snapshot.version);
    // An already-open drill can read the last-known-good index and analysis
    // without network access; this does not claim offline navigation works.
    await page.waitForFunction(async p => !!(await readAnalysisBackup(p)),snapshot.path);
    await context.setOffline(true);
    const offline = await page.evaluate(async () => {
      analysisCache.clear();
      const index = await fetchPositionsPayload();
      const full = await loadPositionAnalysis(state.current);
      return {count:index.positions.length, candidates:full.candidates.length};
    });
    assert.equal(offline.count,raw.rows.length);
    assert.ok(offline.candidates > 0);
    await context.setOffline(false);
    // Storage corruption must be recovered without erasing study history.
    await page.evaluate(async () => {
      await writeLocalDB(INDEX_CACHE_KEY,{format:2,meta:{contentVersion:state.dataVersion},fields:[],strings:{},rows:[]});
      saveLocalJSON(INDEX_CACHE_MARKER,{version:state.dataVersion});
    });
    await page.reload({waitUntil:"domcontentloaded"});
    await ready(page);
    assert.equal(await page.evaluate(() => state.positions.length),raw.rows.length);
    await page.waitForFunction(async () => (await readLocalDB(INDEX_CACHE_KEY))?.rows?.length === state.positions.length);
    // Simulate quota/permission denial in both stores. Keep in-session data
    // and show an explicit warning rather than silently losing the answer.
    const quota = await page.evaluate(async () => {
      const p = state.current, before = recordFor(p).correct;
      const originalUpdate = updateLocalDB, originalSet = Storage.prototype.setItem;
      try {
        updateLocalDB = async () => ({ok:false});
        Storage.prototype.setItem = function(){throw new DOMException("CI quota","QuotaExceededError");};
        await persistStudyAnswer(p,"correct");
        return {before,after:recordFor(p).correct,warning:!document.getElementById("study-storage-status").hidden};
      } finally {
        updateLocalDB = originalUpdate;
        Storage.prototype.setItem = originalSet;
      }
    });
    assert.equal(quota.after,quota.before+1);
    assert.equal(quota.warning,true);
  } finally {await context.close();}

  // A genuinely empty browser profile, with analysis transport broken before
  // navigation, exercises the retry button and stale asynchronous responses.
  const fresh = await browser.newContext({viewport:{width:1280,height:800},reducedMotion:"reduce"});
  const retry = await fresh.newPage();
  await observe(retry);
  try {
    const blocked = route => route.abort("failed");
    await retry.route("**/data/analysis/**",blocked);
    await retry.goto(base,{waitUntil:"domcontentloaded"});
    await ready(retry);
    await retry.locator("#answer-button").click();
    await retry.waitForFunction(() => elements.answerButton.textContent === "RETRY" && !elements.answerButton.disabled);
    assert.equal(await retry.evaluate(() => state.answered),false);
    await retry.unroute("**/data/analysis/**",blocked);
    await retry.locator("#answer-button").click();
    await retry.waitForFunction(() => state.answered);
    await ready(retry);
    // Deliberately stall a current question's analysis while selecting another
    // decision type. Releasing it must not restore the old question.
    // Intercept only one known immutable chunk. Resolve the held handler
    // before removing routes so Playwright cannot handle the same route twice.
    const old = await retry.evaluate(() => state.positions.find(p => p.decisionKind === "checker" && p.analysisPath && p.analysisPath !== state.current.analysisPath));
    assert.ok(old,"expected another checker analysis chunk");
    const oldUrl = new URL(old.analysisPath,base).href;
    const body = await retry.evaluate(async url => (await fetch(url)).json(),oldUrl);
    let release, intercepted, finished;
    const hold = new Promise(resolve => {release=resolve;});
    const entered = new Promise(resolve => {intercepted=resolve;});
    const completed = new Promise(resolve => {finished=resolve;});
    const delayed = async route => {
      intercepted();
      try {
        await hold;
        try { await route.fulfill({json:body}); } catch (error) {
          // A previously held request may already have been cancelled by the browser.
          if (!/cancel|abort|closed|invalid interception/i.test(String(error))) throw error;
        }
      } finally {finished();}
    };
    await retry.route(oldUrl,delayed,{times:1});
    try {
      await retry.evaluate(id => {
        analysisCache.clear();
        resetCurrentSelection();
        state.current = state.positions.find(p => p.id === id);
        renderCurrent();
      },old.id);
      let interceptionTimeout;
      try {
        await Promise.race([entered,new Promise((_,reject)=>{interceptionTimeout=setTimeout(()=>reject(new Error("Delayed request not intercepted")),5000);})]);
      } finally {clearTimeout(interceptionTimeout);}
      await retry.evaluate(() => setKind("take"));
      assert.equal(await retry.evaluate(p=>analysisInFlight.has(p),old.analysisPath),false,"obsolete question transport was removed");
    } finally {release();}
    await completed;
    await retry.unrouteAll({behavior:"wait"});
    await analysisReady(retry);
    // Wait for the stale request's promise and its continuation to settle.
    await retry.evaluate(async path => {
      const pending = analysisCache.get(path);
      if(pending) await pending.catch(()=>{});
      await new Promise(resolve => setTimeout(resolve,0));
    },old.analysisPath);
    assert.equal(await retry.evaluate(() => state.current.decisionKind),"take");
    assert.equal(await retry.evaluate(() => state.answered),false);
  } finally {await fresh.close();}
  console.log("Recovery browser tests passed: refresh continuity, mixed versions, offline data, corrupt index, quota warning, retry and stale analysis.");
}

async function main() {
  const browser = await chromium.launch({headless:true});
  const errors = [];
  const external = [];
  const gisRequests = [];
  const gisURL = "https://accounts.google.com/gsi/client";
  const observe = async page => {
  await page.route(/\/app\.js(?:\?|$)/,async route=>{
    const response=await route.fetch();
    const source=await response.text();
    assert.ok(source.includes("function drillAccessAllowed() {"));
    await route.fulfill({response,body:source.replace("function drillAccessAllowed() {","function drillAccessAllowed() { return true; } function unusedDrillAccessAllowed() {")});
  });
    // This exact Google script is the only allowed external request in guest
    // mode, and only after opening the menu. Never depend on Google's network
    // or real credentials in the ordinary browser test.
    await page.route(gisURL,route=>route.fulfill({status:200,contentType:"application/javascript",
      body:'window.google={accounts:{id:{initialize(){},renderButton(target){const b=document.createElement("button");b.textContent="Sign in with Google";target.appendChild(b);}}}};'}));
    page.on("pageerror", error => errors.push(String(error)));
    page.on("request", request => {
      const url=request.url();
      if(url===gisURL){gisRequests.push(url);return;}
      if (!url.startsWith(base) && !url.startsWith("data:")) external.push(url);
    });
  };
  try {
    const context = await browser.newContext({viewport:{width:1440,height:900}, reducedMotion:"reduce"});
    const page = await context.newPage();
    await observe(page);
    let start = performance.now();
    await page.goto(base, {waitUntil:"domcontentloaded"});
    await ready(page);
    measured("cold", start);
    await verifyMenuCaptions(page);
    assert.equal(gisRequests.length,0,"guest startup must not request GIS");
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
    await page.getByRole("button",{name:"Sign in with Google",exact:true}).waitFor({state:"visible"});
    assert.equal(gisRequests.length,1,"normal URL loads GIS only when opening the menu");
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
    await observe(other);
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
    // Exercise the actual menu, not just its internal setKind function.
    for (const kind of ["double", "take"]) {
      await page.locator("#kind-selector").click();
      await page.waitForFunction(k=>state.currentKind===k,kind);
      await ready(page);
      await analysisReady(page);
      await check(page);
      assert.equal(await page.evaluate(() => state.current.decisionKind),kind);
    }
    // A saved restrictive filter can legitimately leave both cube modes empty.
    // Explicit recovery preserves the selected decision and all study records.
    const beforeRecovery=await page.evaluate(()=>cachedTotalRecord());
    for (const kind of ["double", "take"]) {
      await page.evaluate(k=>{
        state.folderFilters=["__nonexistent_ci_folder__"];
        setKind(k);
      },kind);
      await page.locator("#reset-drill-filters").waitFor({state:"visible"});
      assert.equal(await page.locator("#position-count").textContent(),"0");
      await page.locator("#reset-drill-filters").click();
      await ready(page);
      await analysisReady(page);
      assert.equal(await page.evaluate(()=>state.current.decisionKind),kind);
      assert.equal(await page.locator("#reset-drill-filters").isVisible(),false);
      assert.ok(Number(await page.locator("#position-count").textContent())>0);
      assert.deepEqual(await page.evaluate(()=>cachedTotalRecord()),beforeRecovery);
    }
    // Similar: fixed anchor, exact ordering, persisted setting and history.
    await page.evaluate(()=>setKind("checker"));
    await ready(page);
    const anchor=await page.evaluate(()=>state.current.id);
    const historyBefore=await page.evaluate(()=>cachedTotalRecord().correct);
    await page.locator("#sort-button").click();
    await page.locator('[data-sort-section="order"] summary').click();
    const simStart=performance.now();
    await page.locator('[data-sort-mode="similar"]').click();
    await page.waitForFunction(id=>state.sortMode==="similar"&&state.similarAnchorId===id&&state.current?.id!==id,anchor);
    await ready(page);
    metrics.similarMs=Math.round(performance.now()-simStart);
    assert.ok(metrics.similarMs<5000,"Similar selection exceeded local budget");
    assert.equal(await page.locator('[data-sort-mode="similar"]').getAttribute("aria-pressed"),"true");
    await page.keyboard.press("Escape");
    const ranked=await page.evaluate(()=>orderedPositions(activePool()).slice(0,3).map(p=>p.id));
    assert.ok(ranked.length>=3);
    assert.equal(await page.evaluate(()=>state.current.id),ranked[0]);
    await page.locator("#next-button").click();
    await page.waitForFunction(id=>state.current?.id===id,ranked[1]);
    assert.equal(await page.evaluate(()=>state.similarAnchorId),anchor);
    await page.reload({waitUntil:"domcontentloaded"});
    await ready(page);
    assert.equal(await page.evaluate(()=>state.sortMode),"similar");
    assert.equal(await page.evaluate(()=>state.similarAnchorId),anchor);
    assert.equal(await page.evaluate(()=>cachedTotalRecord().correct),historyBefore);
    const newAnchor=await page.evaluate(()=>state.current.id);
    await page.evaluate(()=>setSortMode("similar"));
    await ready(page);
    assert.equal(await page.evaluate(()=>state.similarAnchorId),newAnchor);
    assert.notEqual(await page.evaluate(()=>state.current.id),newAnchor);
    await page.evaluate(()=>setKind("double"));
    await ready(page);
    assert.equal(await page.evaluate(()=>similarAnchorPosition()?.decisionKind),"double");
    assert.notEqual(await page.evaluate(()=>state.current.id),await page.evaluate(()=>state.similarAnchorId));
    await page.evaluate(()=>setSortMode("random"));
    await ready(page);
    // Audit the complete real corpus: exclusive primary types, historical
    // overlaps and new distribution, without changing a single study record.
    const phaseAudit = await page.evaluate(()=>{
      const counts=Object.fromEntries(GAME_PHASES.map(tag=>[tag,0]));
      const old=Object.fromEntries(POSITION_FEATURE_TAGS.map(tag=>[tag,0]));
      const overlaps={raceBearoff:0,blitzCloseout:0,primeCloseout:0,unclassified:0,multiple:0};
      const byKind={};
      const examples={};
      let invalid=0;
      for(const p of state.positions){
        const features=classifyPositionFeatures(p), primary=primaryPositionType(p);
        if(!primary || !(primary in counts) || classifyGamePhases(p).length!==1){invalid++;continue;}
        counts[primary]++;
        const kind=decisionKind(p);
        byKind[kind] ||= Object.fromEntries(GAME_PHASES.map(tag=>[tag,0]));
        byKind[kind][primary]++;
        examples[primary] ||= [];
        if(examples[primary].length<3)examples[primary].push({id:p.id,source:p.sourcePath,game:p.gameNumber,move:p.moveNumber});
        for(const tag of features)old[tag]++;
        if(!features.length)overlaps.unclassified++;
        if(features.length>1)overlaps.multiple++;
        if(features.includes("race")&&features.includes("bearoff"))overlaps.raceBearoff++;
        if(features.includes("blitz")&&features.includes("closeout"))overlaps.blitzCloseout++;
        if(features.includes("prime")&&features.includes("closeout"))overlaps.primeCloseout++;
      }
      return {total:state.positions.length,invalid,counts,old,overlaps,byKind,examples};
    });
    assert.equal(phaseAudit.invalid,0,"every real question must have one valid primary type");
    assert.equal(Object.values(phaseAudit.counts).reduce((a,b)=>a+b,0),phaseAudit.total);
    metrics.positionTypes=phaseAudit;
    console.log("Position Type audit: "+JSON.stringify(phaseAudit));
    // Check that choosing multiple types adds their disjoint counts.
    await page.locator("#sort-button").click();
    await page.locator('[data-sort-section="phase"] summary').click();
    await page.locator('[data-game-phase="race"]').click();
    const raceCount=await page.evaluate(()=>activePool().length);
    await page.locator('[data-game-phase="bearoff"]').click();
    const combined=await page.evaluate(()=>activePool().length);
    await page.locator('[data-game-phase="race"]').click();
    assert.equal(combined,raceCount+await page.evaluate(()=>activePool().length));
    await page.locator('[data-game-phase="bearoff"]').click();
    await page.keyboard.press("Escape");
    await ready(page);
    // Stress only the actual compact decoder, without altering study state.
    const stress = await page.evaluate(async () => {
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
      const decodeMs = performance.now() - start;
      const saved = {...state};
      const heapBefore = performance.memory?.usedJSHeapSize ?? null;
      const filterStart = performance.now();
      try {
        state.positions=decoded.positions;
        state.currentKind="checker";state.matchType="all";state.errorThreshold=20;
        state.folderFilters=[];state.gamePhaseFilters=[];state.filters={task:false,unanswered:false,notYetCorrect:false,new:false};
        staticPoolCache=null;orderedPoolCache=null;totalCache=null;
        const pool=activePool();
        if (!pool.length) throw new Error("Stress filter empty");
        const ordered=orderedPositions(pool,"filename","asc");
        if(ordered.length!==pool.length) throw new Error("Stress sort count mismatch");
        updateCounts(pool); updateTotals();
        for(let i=0;i<20;i++) orderedPositions(activePool(),"filename","asc");
        return {decodeMs,filterMs:performance.now()-filterStart,matching:pool.length,heapBefore,heapAfter:performance.memory?.usedJSHeapSize??null};
      } finally {
        Object.assign(state,saved); staticPoolCache=null;orderedPoolCache=null;totalCache=null;
        updateCounts(); updateTotals();
      }
    });
    metrics.stressMs = Math.round(stress.decodeMs);
    metrics.stressFilterMs = Math.round(stress.filterMs);
    metrics.stressMatching = stress.matching;
    metrics.stressHeapBeforeBytes = stress.heapBefore;
    metrics.stressHeapAfterBytes = stress.heapAfter;
    assert.ok(stress.decodeMs <= budgets.stress, "50k decoder budget exceeded");
    assert.ok(stress.filterMs <= budgets.stress, "50k filtering/sorting budget exceeded");
    const cacheSizes = await page.evaluate(() => ({boards:boardPreloadCache.size,analysis:analysisCache.size,boardLimit:BOARD_PRELOAD_CACHE_LIMIT,analysisLimit:ANALYSIS_CACHE_LIMIT}));
    assert.ok(cacheSizes.boards<=cacheSizes.boardLimit && cacheSizes.analysis<=cacheSizes.analysisLimit);
    metrics.cacheSizes=cacheSizes;
    await context.close();

    // Actual mobile viewport and touch-enabled browser context.
    const mobile = await browser.newContext({viewport:{width:390,height:844}, isMobile:true,hasTouch:true,deviceScaleFactor:2,reducedMotion:"reduce"});
    const mp = await mobile.newPage();
    await observe(mp);
    await mp.goto(base,{waitUntil:"domcontentloaded"});
    await ready(mp);
    await verifyMenuCaptions(mp);
    assert.ok(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), "mobile horizontal overflow");
    await mp.locator("#sort-button").tap();
    await mp.waitForFunction(() => !document.querySelector("#folder-modal").hidden);
    await mp.locator('[data-sort-section="progress"] summary').tap();
    await mp.locator('[data-filter="unanswered"]').tap();
    assert.equal(await mp.locator('[data-filter="unanswered"]').getAttribute("aria-pressed"),"true");
    await mp.locator('[data-filter="notYetCorrect"]').tap();
    assert.equal(await mp.locator('[data-filter="notYetCorrect"]').getAttribute("aria-pressed"),"true");
    assert.equal(await mp.locator('[data-filter="unanswered"]').getAttribute("aria-pressed"),"false");
    assert.deepEqual(await mp.evaluate(() => {
      const row = document.querySelector(".study-status-row");
      const style = getComputedStyle(row);
      return [style.gridTemplateColumns.split(" ").length, style.gridTemplateRows.split(" ").length];
    }),[2,2]);
    await mp.locator("#sort-button").tap();
    await ready(mp);
    assert.equal(await mp.evaluate(() => recordFor(state.current).correct),0);
    await check(mp);
    assert.ok(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), "mobile answer overflow");
    await mobile.close();
    await recoveryTests(browser,observe);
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
