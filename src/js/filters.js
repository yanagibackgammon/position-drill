// Position classification, filters and ordering
function isNewPosition(position, now = Date.now()) {
  if (typeof position?.isNew === "boolean") {
    return position.isNew;
  }

  // Backward compatibility for data generated before build-time New flags.
  const numericUploadedAt = Number(position?.sourceUploadedAtMs);
  const uploadedAt = Number.isFinite(numericUploadedAt) && numericUploadedAt > 0
    ? numericUploadedAt
    : Date.parse(position?.sourceUploadedAt || position?.sourceAddedAt || "");

  if (!Number.isFinite(uploadedAt)) return false;

  const age = now - uploadedAt;
  return age >= -NEW_POSITION_CLOCK_SKEW_MS && age <= NEW_POSITION_WINDOW_MS;
}

function decisionKind(position) {
  if (position.decisionKind) return position.decisionKind;
  if (position.decisionType === "checker") return "checker";
  return null;
}

function positionMatchType(position) {
  const matchLength = Number(position?.matchLength);
  if (!Number.isFinite(matchLength) || matchLength <= 0 || matchLength >= 99999) {
    return "unlimited";
  }

  const playerScore = Number(position?.playerScore);
  const opponentScore = Number(position?.opponentScore);
  const rawCubeValue = Number(position?.cubeValue);
  const cubeValue = Number.isFinite(rawCubeValue) && rawCubeValue > 0
    ? rawCubeValue
    : 1;

  if (Number.isFinite(playerScore) && Number.isFinite(opponentScore)) {
    const playerAway = matchLength - playerScore;
    const opponentAway = matchLength - opponentScore;

    if (
      playerAway > 0 &&
      opponentAway > 0 &&
      playerAway <= cubeValue &&
      opponentAway <= cubeValue
    ) {
      return "dmp";
    }
  }

  // A one-point match is always DMP, including older data that may not
  // contain explicit score fields.
  if (matchLength === 1) return "dmp";

  return "point";
}

function normalizedSourceFolder(position) {
  const explicit = String(position?.sourceFolder || "").replace(/^\/+|\/+$/g, "");
  if (explicit) return explicit;

  const path = String(position?.sourcePath || "").replace(/^\/+|\/+$/g, "");
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash) : "";
}

function normalizedFolderFilters(filters = state.folderFilters) {
  const values = Array.isArray(filters) ? filters : [filters];
  return [...new Set(values.map((value) => String(value || "")).filter(Boolean))];
}

function folderFilterMatches(position, filters = state.folderFilters) {
  const selected = normalizedFolderFilters(filters);
  const folder = normalizedSourceFolder(position);
  if (!selected.length) return true;
  return selected.some((filter) => {
    if (filter === ROOT_FOLDER_FILTER) return folder === "";
    return folder === filter || folder.startsWith(`${filter}/`);
  });
}

function folderFilterAncestors(position) {
  const folder = normalizedSourceFolder(position);
  if (!folder) return [ROOT_FOLDER_FILTER];

  const parts = folder.split("/").filter(Boolean);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

function folderFilterCatalog() {
  const counts = new Map();
  state.positions.forEach((position) => {
    folderFilterAncestors(position).forEach((filter) => {
      counts.set(filter, (counts.get(filter) || 0) + 1);
    });
  });

  const filters = [...counts.keys()].sort((a, b) => {
    if (a === ROOT_FOLDER_FILTER) return -1;
    if (b === ROOT_FOLDER_FILTER) return 1;
    return a.localeCompare(b, undefined, { numeric: true });
  });
  return { filters, counts };
}

function availableFolderFilters() {
  return folderFilterCatalog().filters;
}

function matchesErrorThreshold(position, threshold = state.errorThreshold) {
  // Saved standalone positions have no historical played-move error.
  if (position.classification === "Position") return true;
  const loss = Number(position.errorLoss);
  return Number.isFinite(loss) && loss >= 0 && loss + 1e-12 >= threshold / 1000;
}

// Extract features from the original question, not a selected answer.
// Both colours are evaluated in their own 1..24 coordinate system.
function analyzePositionStructure(position) {
  if (!position || typeof position !== "object") return null;
  const cached = gamePhaseCache.get(position);
  if (cached) return cached;
  const board = position.decisionKind === "take" && Array.isArray(position.quizPosition)
    ? position.quizPosition : position.position;
  if (!Array.isArray(board) || board.length !== 26 ||
      !board.every(n => Number.isInteger(n) && Math.abs(n) <= 15) ||
      board[0] > 0 || board[25] < 0) return null;
  const sides = [1, -1].map(sign => {
    const points = Array.from({length:25}, (_, p) =>
      p === 0 ? 0 : Math.max(0, sign * board[sign === 1 ? p : 25 - p]));
    const bar = sign === 1 ? board[25] : -board[0];
    const count = points.reduce((sum, n) => sum + n, bar);
    const pip = points.reduce((sum, n, p) => sum + n * p, bar * 25);
    const home = points.slice(1, 7);
    const outside = points.slice(7).reduce((sum, n) => sum + n, bar);
    return {points, bar, count, pip, off:15-count, outside,
      homeMade:home.filter(n => n >= 2).length,
      homeCount:home.reduce((sum,n) => sum+n,0),
      backAnchors:points.slice(19,25).filter(n => n >= 2).length,
      holdingAnchors:points.slice(18,25).filter(n => n >= 2).length,
      advancedAnchors:points.slice(18,23).filter(n => n >= 2).length,
      rear:bar ? 25 : points.findLastIndex(n => n > 0)};
  });
  const [black, white] = sides;
  if (sides.some(s => s.count <= 0 || s.count > 15)) return null;
  const race = black.bar === 0 && white.bar === 0 && black.rear + white.rear < 25;
  const tags = new Set();
  if (race) tags.add("race");
  if (sides.some(s => s.outside === 0)) tags.add("bearoff");
  if (!race && sides.some(s => s.off > 0)) tags.add("late-contact");

  // XG event indices include cube events.  The opening classification uses
  // the first six recorded events only for actual match history.
  // For standalone XGP, accept only an intact near-start board conservatively.
  const start = Array(26).fill(0);
  for (const [p,n] of [[24,2],[13,5],[8,3],[6,5]]) {
    start[p] = n; start[25-p] = -n;
  }
  const initialDistance = board.reduce((sum,n,p) => sum + Math.abs(n-start[p]),0);
  const moveNumber = Number(position.moveNumber);
  if (!race && sides.every(s => s.off === 0) &&
      ((position.classification !== "Position" && Number.isInteger(moveNumber) &&
        moveNumber >= 1 && moveNumber <= 6) ||
       (position.classification === "Position" && initialDistance <= 12 &&
        sides.every(s => s.bar === 0 && s.pip >= 137 && s.pip <= 167)))) {
    tags.add("opening");
  }

  if (!race) for (let i=0;i<2;i++) {
    const side = sides[i], enemy = sides[1-i];
    const deficit = side.pip - enemy.pip;
    // A deep two-anchor structure plus a substantial racing deficit.
    if (side.backAnchors >= 2 && deficit >= 30 && side.pip >= enemy.pip * 1.25)
      tags.add("backgame");
    // One enemy-home/bar-point anchor, no own bar checker, and a racing deficit.
    if (side.holdingAnchors === 1 && side.bar === 0 && deficit >= 10)
      tags.add("holding");
    // Enemy checkers must still be behind a run of >=4 made points, and
    // within a die's reach of that run (bar is distance 0 in this orientation).
    for (let first=1;first<=21;first++) {
      if (side.points[first]<2 || (first>1 && side.points[first-1]>=2)) continue;
      let end=first;
      while (end<=24 && side.points[end]>=2) end++;
      if (end-first<4) continue;
      const trapped = (enemy.bar>0 && first<=6) ||
        Array.from({length: Math.min(6, first-1)}, (_, j) => first-1-j)
          .some(p => enemy.points[25-p]>0);
      if (trapped) tags.add("prime");
    }
    // Structural proxy for active blitz: enemy on bar, strong home board,
    // no enemy home-board anchor, and substantial attacking material.
    if (enemy.bar>0 && side.bar===0 && side.homeMade>=3 && side.homeCount>=8 &&
        enemy.backAnchors===0) tags.add("blitz");
    if (enemy.bar>0 && side.homeMade===6) tags.add("closeout");
  }
  // Keep the old independent tags for Similar. In the primary classifier,
  // reciprocal advanced anchors also qualify as a mutual holding game even
  // with a small pip difference. Deep starting anchors alone do not.
  const features = POSITION_FEATURE_TAGS.filter(tag => tags.has(tag));
  const mutualHolding = !race && sides.every(s => s.bar === 0 &&
    s.holdingAnchors === 1 && s.advancedAnchors === 1);
  const bearoffReady = sides.some(s => s.outside === 0);
  const lateContact = !race && sides.some(s => s.outside === 0 || s.off > 0);
  // A single, exhaustive primary type, using the agreed priority.
  const primary = race ? (bearoffReady ? "bearoff" : "race") :
    lateContact ? "late-contact" :
    tags.has("opening") ? "opening" :
    tags.has("backgame") ? "backgame" :
    (tags.has("blitz") || tags.has("closeout")) ? "blitz" :
    tags.has("prime") ? "prime" :
    (tags.has("holding") || mutualHolding) ? "holding" : "general-contact";
  const result = {features, primary, mutualHolding};
  gamePhaseCache.set(position,result);
  return result;
}

function classifyPositionFeatures(position) {
  return analyzePositionStructure(position)?.features || [];
}

function primaryPositionType(position) {
  return analyzePositionStructure(position)?.primary || null;
}

// Keep the historical array-returning API for callers/tests. A valid board
// now has exactly one user-visible classification.
function classifyGamePhases(position) {
  const primary = primaryPositionType(position);
  return primary ? [primary] : [];
}

function normalizeGamePhaseFilters(value) {
  if (!Array.isArray(value)) return [];
  // Old Closeout selections map to their successor Blitz; all other saved
  // selections keep their existing identifiers and the new primary meaning.
  const selected = new Set(value.map(tag => tag === "closeout" ? "blitz" : tag));
  return GAME_PHASES.filter(tag => selected.has(tag));
}

function positionMatchesStaticFilters(position, kind) {
  if (!matchesErrorThreshold(position)) return false;
  if (kind !== "all" && decisionKind(position) !== kind) return false;
  if (state.folderFilters.length && !folderFilterMatches(position)) return false;
  if (state.matchType !== "all" && positionMatchType(position) !== state.matchType) return false;
  if (state.gamePhaseFilters.length && !state.gamePhaseFilters.includes(primaryPositionType(position))) return false;
  return true;
}

function positionMatchesStudyFilters(position) {
  if (state.filters.task && !isReviewPosition(position)) return false;
  if (state.filters.unanswered && !isUnanswered(position)) return false;
  if (state.filters.notYetCorrect && !isNotYetCorrect(position)) return false;
  if (state.filters.new && !isNewPosition(position)) return false;
  return true;
}

function positionMatchesActiveFilters(position, kind) {
  return positionMatchesStaticFilters(position, kind) && positionMatchesStudyFilters(position);
}

let staticPoolCache = null;

function filteredPositionsForKind(kind) {
  const key = JSON.stringify([kind, state.matchType, state.errorThreshold,
    state.folderFilters, state.gamePhaseFilters]);
  if (!staticPoolCache || staticPoolCache.positions !== state.positions
      || staticPoolCache.key !== key) {
    staticPoolCache = { positions: state.positions, key,
      pool: state.positions.filter(position => positionMatchesStaticFilters(position, kind)) };
  }
  const pool = staticPoolCache.pool;
  // Record-based status filters depend on live study records; New may depend on the clock.
  return state.filters.task || state.filters.unanswered || state.filters.notYetCorrect || state.filters.new
    ? pool.filter(positionMatchesStudyFilters) : pool.slice();
}

function activePool() {
  const pool = filteredPositionsForKind(state.currentKind);
  return state.sortMode === "similar" ? similarCandidates(pool) : pool;
}

function randomPosition(pool, avoidId = null) {
  if (!pool.length) return null;
  const choices = pool.length > 1 && avoidId
    ? pool.filter((position) => position.id !== avoidId)
    : pool;
  return choices[Math.floor(Math.random() * choices.length)] || pool[0];
}

function sourceFilename(position) {
  return String(position?.sourceFile || position?.sourcePath || "");
}

function sourcePathname(position) {
  return String(position?.sourcePath || position?.sourceFile || "");
}

function sourceAddedAtMs(position) {
  const numeric = Number(position?.sourceUploadedAtMs);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const parsed = Date.parse(position?.sourceUploadedAt || position?.sourceAddedAt || "");
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareNaturalText(left, right) {
  return naturalCollator.compare(String(left || ""), String(right || ""));
}

function comparePositionWithinSource(left, right) {
  const gameDiff = Number(left?.gameNumber || 0) - Number(right?.gameNumber || 0);
  if (gameDiff) return gameDiff;
  const moveDiff = Number(left?.moveNumber || 0) - Number(right?.moveNumber || 0);
  if (moveDiff) return moveDiff;
  return compareNaturalText(left?.id, right?.id);
}

function comparePositionsByFilename(left, right, direction = "asc") {
  const directionMultiplier = direction === "desc" ? -1 : 1;
  const fileDiff = compareNaturalText(sourceFilename(left), sourceFilename(right));
  if (fileDiff) return fileDiff * directionMultiplier;
  const pathDiff = compareNaturalText(sourcePathname(left), sourcePathname(right));
  if (pathDiff) return pathDiff * directionMultiplier;
  // Keep positions inside the same source file in natural Game/Move order.
  return comparePositionWithinSource(left, right);
}

function comparePositionsByAddedDate(left, right, direction = "desc") {
  const leftDate = sourceAddedAtMs(left);
  const rightDate = sourceAddedAtMs(right);
  if (leftDate !== rightDate) {
    if (!Number.isFinite(leftDate)) return 1;
    if (!Number.isFinite(rightDate)) return -1;
    return direction === "asc" ? leftDate - rightDate : rightDate - leftDate;
  }
  return comparePositionsByFilename(left, right, "asc");
}

let orderedPoolCache = null;

function orderedPositions(pool, mode = state.sortMode, direction = state.sortDirection) {
  if (mode !== "filename" && mode !== "added" && mode !== "similar") return pool.slice();
  const anchor = mode === "similar" ? similarAnchorPosition() : null;
  const cached = orderedPoolCache;
  if (cached && cached.mode === mode && cached.direction === direction && cached.anchor === anchor
      && cached.input.length === pool.length
      && cached.input.every((position, index) => position === pool[index])) {
    return cached.output.slice();
  }
  const output = mode === "similar" ? orderSimilarPositions(pool) : pool.slice().sort(mode === "filename"
    ? (left, right) => comparePositionsByFilename(left, right, direction)
    : (left, right) => comparePositionsByAddedDate(left, right, direction));
  orderedPoolCache = { mode, direction, anchor, input: pool.slice(), output };
  return output.slice();
}

function firstPositionForCurrentSort(pool) {
  if (!pool.length) return null;
  if (state.sortMode === "random") return randomPosition(pool);
  return orderedPositions(pool)[0] || null;
}

function nextPositionForCurrentSort(pool, currentId = null) {
  if (!pool.length) return null;
  if (state.sortMode === "random") return randomPosition(pool, currentId);

  const ordered = orderedPositions(pool);
  const index = ordered.findIndex((position) => position.id === currentId);
  if (index < 0) {
    // An answer under a record-based filter may remove the previous question from
    // the pool. Continue forward in the fixed anchor's ranking.
    if (state.sortMode === "similar" && currentId) {
      const anchor = similarAnchorPosition();
      const previous = state.positions.find(p=>p.id===currentId);
      if (anchor && previous) return ordered.find(p=>compareSimilarPositions(anchor,previous,p)<0) || ordered[0] || null;
    }
    return ordered[0] || null;
  }
  return ordered[(index + 1) % ordered.length] || ordered[0] || null;
}

