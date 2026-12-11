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

function trimBoardPreloadCache() {
  while (boardPreloadCache.size > BOARD_PRELOAD_CACHE_LIMIT) {
    const oldestKey = boardPreloadCache.keys().next().value;
    boardPreloadCache.delete(oldestKey);
  }
}

function preloadBoardUrl(url) {
  if (!url) return;

  if (boardPreloadCache.has(url)) {
    const cached = boardPreloadCache.get(url);
    boardPreloadCache.delete(url);
    boardPreloadCache.set(url, cached);
    return;
  }

  const image = new Image();
  image.decoding = "async";
  image.fetchPriority = "low";
  image.onerror = () => {
    if (boardPreloadCache.get(url) === image) boardPreloadCache.delete(url);
  };
  boardPreloadCache.set(url, image);
  image.src = url;
  trimBoardPreloadCache();

  if (typeof image.decode === "function") {
    image.decode().catch(() => {});
  }
}

function preloadPolicy() {
  const connection = window.navigator?.connection;
  if (connection?.saveData) return { queue: 1, boards: 0, analyses: 0, answers: false };
  if (["slow-2g", "2g", "3g"].includes(connection?.effectiveType)) {
    return { queue: 1, boards: 1, analyses: 0, answers: false };
  }
  return { queue: BOARD_PRELOAD_COUNT, boards: BOARD_PRELOAD_COUNT, analyses: 1, answers: true };
}

function preloadBoard(position) {
  if (position) preloadBoardUrl(absoluteBoardUrl(position));
}

function preloadQueuedPositions(policy) {
  // The current question and its requested analysis have priority over future
  // questions. First warm board images, then at most one speculative chunk.
  state.boardQueue.slice(0, policy.boards).forEach(preloadBoard);
  const currentPath = state.current?.analysisPath;
  const paths = new Set(currentPath ? [currentPath] : []);
  let remaining = policy.analyses;
  for (const position of state.boardQueue) {
    if (remaining <= 0) break;
    if (!position.analysisPath || paths.has(position.analysisPath)) continue;
    paths.add(position.analysisPath);
    remaining--;
    loadPositionAnalysis(position).catch(() => {});
  }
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
  if (clearCache) {
    for (const url of boardPreloadCache.keys()) {
      if (!CONTENT_BOARD_PATH_PATTERN.test(new URL(url).pathname)) {
        boardPreloadCache.delete(url);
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

