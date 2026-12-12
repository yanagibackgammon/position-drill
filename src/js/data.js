// Dataset validation, network and recovery
const analysisCache = new Map();
let answerRequestedFor = null;

async function fetchJSON(url, cache = "no-cache") {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { cache, signal: controller.signal });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    window.clearTimeout(timeout);
  }
}

async function fetchWithCacheFallback(url, cache = "no-cache") {
  try {
    return await fetchJSON(url, cache);
  } catch (error) {
    // A previously cached response can keep the drill usable offline.
    try { return await fetchJSON(url, cache === "force-cache" ? "reload" : "force-cache"); }
    catch { throw error; }
  }
}

function validAnalysisChunk(chunk) {
  return !!chunk && typeof chunk === "object" && !Array.isArray(chunk)
    && Object.keys(chunk).length > 0
    && Object.keys(chunk).length <= MAX_COMPAT_ANALYSIS_CHUNK_SIZE
    && Object.values(chunk).every(detail => detail && Array.isArray(detail.candidates));
}

function storeAnalysisBackup(path, chunk) {
  if (!validAnalysisChunk(chunk)) return;
  // A small bounded cache, separate from permanent study records.
  updateLocalDB([ANALYSIS_BACKUP_KEY], values => {
    const existing = values.get(ANALYSIS_BACKUP_KEY);
    const entries = Array.isArray(existing) ? existing.filter(entry =>
      Array.isArray(entry) && entry.length === 2 && entry[0] !== path) : [];
    entries.push([path, chunk]);
    return { writes: [[ANALYSIS_BACKUP_KEY, entries.slice(-ANALYSIS_BACKUP_LIMIT)]] };
  }).catch(() => {});
}

async function readAnalysisBackup(path) {
  const entries = await readLocalDB(ANALYSIS_BACKUP_KEY).catch(() => null);
  const chunk = Array.isArray(entries) ? entries.find(entry => Array.isArray(entry) && entry[0] === path)?.[1] : null;
  return validAnalysisChunk(chunk) ? chunk : null;
}

async function fetchAnalysisChunk(path) {
  if (window.navigator?.onLine === false) {
    const offline = await readAnalysisBackup(path);
    if (offline) return offline;
  }
  try {
    const url = new URL(path, POSITIONS_ROOT).href;
    let chunk = await fetchWithCacheFallback(url, "force-cache");
    if (!validAnalysisChunk(chunk)) chunk = await fetchJSON(url, "reload");
    if (!validAnalysisChunk(chunk)) throw new Error("Invalid analysis chunk");
    return chunk;
  } catch (error) {
    const backup = await readAnalysisBackup(path);
    if (backup) return backup;
    throw error;
  }
}

function loadPositionAnalysis(position) {
  if (!position.analysisPath) return Promise.resolve(position);
  const path = position.analysisPath;
  if (!ANALYSIS_PATH_PATTERN.test(path)) {
    return Promise.reject(new Error("Invalid analysis path"));
  }
  let request = analysisCache.get(path);
  if (request) analysisCache.delete(path);
  else {
    request = fetchAnalysisChunk(path)
      .catch(error => {
        if (analysisCache.get(path) === request) analysisCache.delete(path);
        throw error;
      });
  }
  analysisCache.set(path, request);
  while (analysisCache.size > ANALYSIS_CACHE_LIMIT) {
    analysisCache.delete(analysisCache.keys().next().value);
  }
  return request.then(details => {
    const detail = details[position.id];
    if (!detail || !Array.isArray(detail.candidates)) {
      if (analysisCache.get(path) === request) analysisCache.delete(path);
      throw new Error("Missing position analysis");
    }
    return { ...position, ...detail };
  });
}

function prepareCurrentAnalysis(position, reveal = false) {
  const epoch = questionEpoch;
  if (reveal) answerRequestedFor = position;
  if (preloadPolicy().answers) preloadBoardUrl(absoluteBoardUrl(position, { showPip: true }));
  loadPositionAnalysis(position).then(full => {
    if (state.current !== position || questionEpoch !== epoch) return;
    const shouldReveal = answerRequestedFor === position;
    answerRequestedFor = null;
    state.current = full;
    const chunk = analysisCache.get(position.analysisPath);
    if (chunk) chunk.then(data => storeAnalysisBackup(position.analysisPath, data)).catch(() => {});
    // Keep the user's pre-answer PIP toggle and question state intact.
    populateAnswerData();
    setBoardDescription(full);
    preloadAnswerBoards(full);
    elements.answerButton.textContent = "CHECK";
    elements.answerButton.disabled = false;
    if (shouldReveal) showAnswer();
  }).catch(error => {
    if (state.current !== position || questionEpoch !== epoch) return;
    console.warn("position analysis unavailable", error);
    if (answerRequestedFor === position) {
      answerRequestedFor = null;
      elements.answerButton.textContent = "RETRY";
      refreshPositionsSilently();
    }
    elements.answerButton.disabled = false;
  });
}

function decodeQuestionIndex(raw) {
  if (raw?.format !== 2 || !Array.isArray(raw.fields) || !Array.isArray(raw.rows)
      || !raw.meta?.contentVersion || !raw.strings || typeof raw.strings !== "object") {
    throw new Error("Invalid compact position index");
  }
  const fields = raw.fields;
  if (new Set(fields).size !== fields.length || !fields.includes("id")
      || !fields.includes("analysisPath") || fields.some(key =>
        typeof key !== "string" || ["__proto__", "constructor", "prototype"].includes(key))) {
    throw new Error("Invalid compact index fields");
  }
  if (Number(raw.meta.positionCount ?? raw.rows.length) !== raw.rows.length) {
    throw new Error("Invalid compact index count");
  }
  const tables = fields.map(key => Object.prototype.hasOwnProperty.call(raw.strings, key)
    ? raw.strings[key] : null);
  const ids = new Set();
  const positions = raw.rows.map(values => {
    if (!Array.isArray(values) || values.length !== fields.length) {
      throw new Error("Invalid compact index row");
    }
    const position = {};
    values.forEach((value, index) => {
      if (value === null) return;
      const table = tables[index];
      if (table !== null) {
        if (!Array.isArray(table) || !Number.isInteger(value) ||
            value < 0 || value >= table.length || typeof table[value] !== "string") {
          throw new Error("Invalid compact index string");
        }
        value = table[value];
      }
      position[fields[index]] = value;
    });
    if (typeof position.id !== "string" || !position.id || ids.has(position.id)
        || !["checker", "double", "take"].includes(position.decisionKind)
        || !ANALYSIS_PATH_PATTERN.test(position.analysisPath)) {
      throw new Error("Invalid or duplicate compact index position");
    }
    ids.add(position.id);
    return position;
  });
  return { meta: raw.meta, positions };
}

function validatePositionVersion(payload, expectedVersion) {
  if (!Array.isArray(payload.positions) ||
      (expectedVersion && payload.meta?.contentVersion !== expectedVersion)) {
    throw new Error("Position data version mismatch");
  }
  return payload;
}

function persistCompactIndex(raw) {
  // One dataset snapshot only; never mix this cache with study history.
  // Storage denial or quota exhaustion leaves normal network loading intact.
  writeLocalDB(INDEX_CACHE_KEY, raw).then(saved => {
    if (saved) saveLocalJSON(INDEX_CACHE_MARKER, { version: raw.meta.contentVersion });
  }).catch(() => {});
}

async function fetchPositionsPayload(expectedVersion = null) {
  const marker = loadJSON(INDEX_CACHE_MARKER, null);
  let cached = null;
  if (marker?.version && (!expectedVersion || marker.version === expectedVersion)) {
    // Warm start: a tiny manifest plus the durable cache can avoid downloading
    // the index again. Network failures may use this last-known-good snapshot.
    const [raw, manifest] = await Promise.all([
      readLocalDB(INDEX_CACHE_KEY).catch(() => null),
      expectedVersion ? Promise.resolve({ contentVersion: expectedVersion })
        : fetchJSON(MANIFEST_URL).catch(() => null),
    ]);
    try {
      if (raw) cached = decodeQuestionIndex(raw);
      if (cached && (manifest?.contentVersion === cached.meta.contentVersion || !manifest)) {
        return validatePositionVersion(cached, expectedVersion);
      }
    } catch { cached = null; }
    if (manifest?.contentVersion) expectedVersion = manifest.contentVersion;
  }
  try {
    let raw = await fetchWithCacheFallback(INDEX_URL);
    let payload;
    try {
      payload = validatePositionVersion(decodeQuestionIndex(raw), expectedVersion);
    } catch {
      raw = await fetchJSON(INDEX_URL, "reload");
      payload = validatePositionVersion(decodeQuestionIndex(raw), expectedVersion);
    }
    persistCompactIndex(raw);
    return payload;
  } catch (error) {
    if (cached && (!expectedVersion || cached.meta.contentVersion === expectedVersion)) return cached;
    // Compatibility with a partially updated CDN or older published data.
    for (const url of [LEGACY_INDEX_URL, DATA_URL]) {
      try { return validatePositionVersion(await fetchWithCacheFallback(url), expectedVersion); }
      catch {}
    }
    throw error;
  }
}

async function syncPositions({ initial = false, payload = null } = {}) {
  payload = payload || await fetchPositionsPayload();
  const nextVersion = String(payload.meta?.contentVersion || payload.meta?.generatedAt || payload.meta?.positionCount || Date.now());
  if (!initial && nextVersion === state.dataVersion) return false;

  const previous = state.current;
  const previousId = previous?.id || null;
  state.positions = (payload.positions || []).filter((position) => decisionKind(position));
  totalCache = null;
  // A fresh/default session has no folder selection to validate. Avoid
  // building and sorting the entire folder catalog on the first render.
  if (state.folderFilters.length) {
    const availableFolders = new Set(availableFolderFilters());
    const validFolderFilters = state.folderFilters.filter((filter) => availableFolders.has(filter));
    if (validFolderFilters.length !== state.folderFilters.length) {
      state.folderFilters = validFolderFilters;
      saveSettings();
    }
  }
  migrateProgressKeys();
  ensureDailyRecord({ seedFromTotal: !state.daily?.day });
  if (state.dataVersion !== nextVersion) resetBoardQueue({ clearCache: true });
  state.dataVersion = nextVersion;

  const theme = payload.meta?.themeColor;
  if (theme) document.documentElement.style.setProperty("--theme", theme);

  if (previousId) {
    const replacement = state.positions.find((position) => position.id === previousId) || null;
    // Keep an in-flight answer, PIP toggle or selected move when its underlying
    // board and analysis are byte-identical. Changed questions render afresh.
    if (replacement && previous.analysisPath && previous.analysisPath === replacement.analysisPath
        && previous.boardImage === replacement.boardImage
        && previous.quizBoardImage === replacement.quizBoardImage
        && positionMatchesActiveFilters(replacement, state.currentKind)
        && (state.sortMode !== "similar" || activePool().some(p=>p.id===replacement.id))) {
      // Keep the same object for in-flight analysis and selected candidate, but
      // adopt updated index metadata (e.g. source date/New flag).
      Object.assign(previous, replacement);
      state.current = previous;
      const pool = activePool();
      updateCounts(pool);
      updateTotals();
      updatePositionRecord();
      refillBoardQueue(pool);
      return true;
    }
    state.current = replacement;
  }
  renderCurrent();
  return true;
}

let refreshInFlight = false;
let refreshRetryTimer = null;
let refreshFailures = 0;

function resetRefreshRecovery() {
  refreshFailures = 0;
  if (refreshRetryTimer !== null) window.clearTimeout(refreshRetryTimer);
  refreshRetryTimer = null;
}

function scheduleRefreshRecovery() {
  if (refreshRetryTimer !== null || refreshFailures >= RECOVERY_DELAYS.length) return;
  const delay = RECOVERY_DELAYS[refreshFailures++];
  refreshRetryTimer = window.setTimeout(() => {
    refreshRetryTimer = null;
    if (window.navigator?.onLine !== false) refreshPositionsSilently();
  }, delay);
}

async function refreshPositionsSilently() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    let expectedVersion = null;
    if (state.dataVersion) {
      try {
        const manifest = await fetchJSON(MANIFEST_URL);
        if (manifest.contentVersion === state.dataVersion) {
          resetRefreshRecovery();
          return;
        }
        expectedVersion = manifest.contentVersion || null;
      } catch (error) {
        // A missing manifest can be an older deployment; a network outage
        // must not replace a working dataset with stale cached data.
        if (error.status !== 404) {
          scheduleRefreshRecovery();
          return;
        }
      }
    }
    const payload = await fetchPositionsPayload(expectedVersion);
    await syncPositions({ payload });
    resetRefreshRecovery();
  } catch (error) {
    console.warn("positions sync failed", error);
    scheduleRefreshRecovery();
  } finally {
    refreshInFlight = false;
  }
}

