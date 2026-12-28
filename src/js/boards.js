// Board URLs, cache and adaptive preloading
function absoluteAssetUrl(path) {
  const url = new URL(path || "", POSITIONS_ROOT);
  // New boards have content-addressed filenames; legacy boards remain versioned.
  if (state.dataVersion && !CONTENT_BOARD_PATH_PATTERN.test(url.pathname)) {
    url.searchParams.set("v", state.dataVersion);
  }
  return url.href;
}

function absoluteBoardUrl(position, { showPip = false } = {}) {
  const primary = showPip ? position.boardImage : position.quizBoardImage;
  const fallback = showPip ? position.quizBoardImage : position.boardImage;
  return absoluteAssetUrl(primary || fallback || "");
}

function absoluteCheckerMoveBoardUrl(candidate) {
  return candidate?.moveBoardImage ? absoluteAssetUrl(candidate.moveBoardImage) : "";
}

function absoluteCubeActionBoardUrl(candidate) {
  return candidate?.actionBoardImage ? absoluteAssetUrl(candidate.actionBoardImage) : "";
}

const boardPreloadCache = new Map();
let networkPressureUntil = 0;

function lowResourceDevice() {
  const memory = window.navigator?.deviceMemory;
  return !!window.matchMedia?.(SMARTPHONE_MEDIA_QUERY)?.matches
    || !!window.matchMedia?.("(pointer: coarse)")?.matches
    || (Number.isFinite(memory) && memory <= 4);
}

function networkConstrained() {
  const c = window.navigator?.connection;
  return document.hidden || window.navigator?.onLine === false || c?.saveData
    || ["slow-2g", "2g", "3g"].includes(c?.effectiveType)
    || (typeof c?.downlink === "number" && c.downlink < 1.5)
    || (typeof c?.rtt === "number" && c.rtt >= 500)
    || Date.now() < networkPressureUntil;
}

function noteNetworkPressure() {
  networkPressureUntil = Math.max(networkPressureUntil, Date.now() + NETWORK_PRESSURE_MS);
}

function preloadPolicy() {
  if (document.hidden || window.navigator?.onLine === false || window.navigator?.connection?.saveData
      || Date.now() < networkPressureUntil) {
    return { queue: 1, boards: 0, analyses: 0, answers: false, pending: 0 };
  }
  if (lowResourceDevice() || networkConstrained()) {
    return { queue: 1, boards: 1, analyses: 0, answers: false, pending: 1 };
  }
  return { queue: BOARD_PRELOAD_COUNT, boards: BOARD_PRELOAD_COUNT, analyses: 1, answers: true, pending: 3 };
}

function boardCacheLimit() {
  return lowResourceDevice() || networkConstrained() ? MOBILE_BOARD_CACHE_LIMIT : BOARD_PRELOAD_CACHE_LIMIT;
}

function removeBoardPreload(url, image) {
  if (boardPreloadCache.get(url) !== image) return;
  boardPreloadCache.delete(url);
  image.onerror = null;
  // Do not force decoding or retain a detached, still-loading image.
  // Chromium/WebKit can release its speculative interest in this request.
  if (!image.complete) image.removeAttribute?.("src");
}

function trimBoardPreloadCache() {
  while (boardPreloadCache.size > boardCacheLimit()) {
    const [url, image] = boardPreloadCache.entries().next().value;
    removeBoardPreload(url, image);
  }
}

function pruneBoardPreloads(allowed) {
  for (const [url, image] of boardPreloadCache) {
    if (!image.complete && !allowed.has(url)) removeBoardPreload(url, image);
  }
  const pending = [...boardPreloadCache].filter(([, image]) => !image.complete);
  for (const [url, image] of pending.slice(0, Math.max(0, pending.length - preloadPolicy().pending))) {
    removeBoardPreload(url, image);
  }
  trimBoardPreloadCache();
}

function preloadBoardUrl(url) {
  if (!url) return;
  const policy = preloadPolicy();
  if (!policy.pending) return;
  if (boardPreloadCache.has(url)) {
    const cached = boardPreloadCache.get(url);
    boardPreloadCache.delete(url);
    boardPreloadCache.set(url, cached);
    return;
  }
  const pending = [...boardPreloadCache.values()].filter(image => !image.complete).length;
  if (pending >= policy.pending) return;

  const image = new Image();
  image.decoding = "async";
  image.fetchPriority = "low";
  image.onerror = () => {
    if (boardPreloadCache.get(url) === image) boardPreloadCache.delete(url);
  };
  boardPreloadCache.set(url, image);
  image.src = url;
  trimBoardPreloadCache();
}

function preloadBoard(position) {
  if (position) preloadBoardUrl(absoluteBoardUrl(position));
}

function preloadQueuedPositions(policy) {
  const current = state.current;
  const queued = state.boardQueue.slice(0, policy.boards);
  const allowed = new Set(current ? [absoluteBoardUrl(current), elements.board.src] : []);
  if (current && policy.answers) allowed.add(absoluteBoardUrl(current, { showPip: true }));
  if (current && policy.answers && Array.isArray(current.candidates) && current.decisionKind === "checker") {
    const best = orderedCheckerCandidates(current)[0];
    if (best) allowed.add(absoluteCheckerMoveBoardUrl(best));
  }
  for (const position of queued) allowed.add(absoluteBoardUrl(position));
  pruneBoardPreloads(policy.pending ? allowed : new Set());
  const currentPath = current?.analysisPath;
  const next = policy.analyses ? state.boardQueue.find(p => p.analysisPath && p.analysisPath !== currentPath) : null;
  cancelStaleAnalysis(new Set([currentPath, next?.analysisPath]));
  trimAnalysisCache();
  queued.forEach(preloadBoard);
  if (next) loadPositionAnalysis(next).catch(() => {});
}

function suspendSpeculativePreloads() {
  pruneBoardPreloads(new Set());
  cancelStaleAnalysis(new Set([state.current?.analysisPath]));
  trimAnalysisCache();
}

function preloadAnswerBoards(position) {
  if (!position || !preloadPolicy().answers) return;
  preloadBoardUrl(absoluteBoardUrl(position, { showPip: true }));
  if (position.decisionKind === "checker") {
    const best = orderedCheckerCandidates(position)[0];
    preloadBoardUrl(absoluteCheckerMoveBoardUrl(best));
  }
}

function resetBoardQueue({ clearCache = false } = {}) {
  state.boardQueue = [];
  suspendSpeculativePreloads();
  if (clearCache) {
    for (const url of boardPreloadCache.keys()) {
      if (!CONTENT_BOARD_PATH_PATTERN.test(new URL(url).pathname)) {
        removeBoardPreload(url, boardPreloadCache.get(url));
      }
    }
    orderedPoolCache = null;
    staticPoolCache = null;
    // Analysis chunks and new board paths are immutable and can be reused.
  }
}

function refillBoardQueue(pool = activePool()) {
  if (!pool.length) {
    state.boardQueue = [];
    suspendSpeculativePreloads();
    return;
  }

  const policy = preloadPolicy();
  if (state.sortMode !== "random") {
    const ordered = orderedPositions(pool);
    const currentIndex = ordered.findIndex((position) => position.id === state.current?.id);
    const startIndex = currentIndex >= 0 ? currentIndex + 1 : 0;
    const preloadCount = Math.min(policy.queue, Math.max(0, ordered.length - 1));
    state.boardQueue = [];
    for (let offset = 0; offset < preloadCount; offset += 1) {
      const position = ordered[(startIndex + offset) % ordered.length];
      if (!position || position.id === state.current?.id) continue;
      state.boardQueue.push(position);
    }
    preloadQueuedPositions(policy);
    return;
  }

  const activeIds = new Set(pool.map((position) => position.id));
  state.boardQueue = state.boardQueue.filter(
    (position) => position?.id && position.id !== state.current?.id && activeIds.has(position.id),
  );

  state.boardQueue = state.boardQueue.slice(0, policy.queue);
  const queuedIds = new Set(state.boardQueue.map((position) => position.id));
  if (state.current?.id) queuedIds.add(state.current.id);
  if (state.boardQueue.length < policy.queue) {
    const choices = pool.filter(position => !queuedIds.has(position.id));
    while (state.boardQueue.length < policy.queue && choices.length) {
      const index = Math.floor(Math.random() * choices.length);
      state.boardQueue.push(choices[index]);
      choices[index] = choices[choices.length - 1];
      choices.pop();
    }
  }
  preloadQueuedPositions(policy);
}

function queuedNextPosition(pool = activePool()) {
  // Preload the queue, but do not use stale order after study filters change.
  if (state.sortMode === "similar") return nextPositionForCurrentSort(pool, state.current?.id || null);
  const activeIds = new Set(pool.map((position) => position.id));

  while (state.boardQueue.length) {
    const position = state.boardQueue.shift();
    if (position?.id && position.id !== state.current?.id && activeIds.has(position.id)) {
      return position;
    }
  }

  return nextPositionForCurrentSort(pool, state.current?.id || null);
}

