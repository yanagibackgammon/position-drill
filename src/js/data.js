// Dataset validation, network and recovery
const analysisCache = new Map();
const analysisInFlight = new Map();
const analysisBackupRecent = new Set();
let answerRequestedFor = null;

async function fetchJSON(url, cache = "no-cache", signal = null) {
  if (signal?.aborted) throw signal.reason;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = window.setTimeout(cancel, FETCH_TIMEOUT_MS);
  const started = Date.now();
  try {
    const response = await fetch(url, { cache, signal: controller.signal });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const result = await response.json();
    if (signal?.aborted) throw signal.reason;
    if (Date.now() - started >= 2500) noteNetworkPressure();
    return result;
  } catch (error) {
    if (!signal?.aborted && (!error.status || error.status === 429 || error.status >= 500)) noteNetworkPressure();
    throw error;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}

async function fetchWithCacheFallback(url, cache = "no-cache", signal = null) {
  try {
    return await fetchJSON(url, cache, signal);
  } catch (error) {
    // An intentionally cancelled request must never go on to retry.
    if (signal?.aborted || (cache === "force-cache" && (window.navigator?.onLine === false || (lowResourceDevice() && Date.now() < networkPressureUntil)))) throw error;
    try { return await fetchJSON(url, cache === "force-cache" ? "reload" : "force-cache", signal); }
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
  if (!validAnalysisChunk(chunk) || analysisBackupRecent.has(path)) return;
  analysisBackupRecent.add(path);
  // Remember only a small recent set; immutable data need not be written again.
  while (analysisBackupRecent.size > ANALYSIS_BACKUP_LIMIT) analysisBackupRecent.delete(analysisBackupRecent.values().next().value);
  // A small bounded cache, separate from permanent study records.
  updateLocalDB([ANALYSIS_BACKUP_KEY], values => {
    const existing = values.get(ANALYSIS_BACKUP_KEY);
    const entries = Array.isArray(existing) ? existing.filter(entry =>
      Array.isArray(entry) && entry.length === 2 && entry[0] !== path) : [];
    entries.push([path, chunk]);
    return { writes: [[ANALYSIS_BACKUP_KEY, entries.slice(-ANALYSIS_BACKUP_LIMIT)]] };
  }).then(result => { if (!result.ok) analysisBackupRecent.delete(path); }).catch(() => analysisBackupRecent.delete(path));
}

async function readAnalysisBackup(path) {
  const entries = await readLocalDB(ANALYSIS_BACKUP_KEY).catch(() => null);
  const chunk = Array.isArray(entries) ? entries.find(entry => Array.isArray(entry) && entry[0] === path)?.[1] : null;
  return validAnalysisChunk(chunk) ? chunk : null;
}

async function fetchAnalysisChunk(path, signal) {
  if (signal?.aborted) throw signal.reason;
  if (window.navigator?.onLine === false) {
    const offline = await readAnalysisBackup(path);
    if (signal?.aborted) throw signal.reason;
    if (offline) return offline;
  }
  try {
    const url = new URL(path, POSITIONS_ROOT).href;
    let chunk = await fetchWithCacheFallback(url, "force-cache", signal);
    if (!validAnalysisChunk(chunk)) chunk = await fetchJSON(url, "reload", signal);
    if (!validAnalysisChunk(chunk)) throw new Error("Invalid analysis chunk");
    return chunk;
  } catch (error) {
    if (signal?.aborted) throw error;
    const backup = await readAnalysisBackup(path);
    if (signal?.aborted) throw error;
    if (backup) return backup;
    throw error;
  }
}

function analysisCacheLimit() {
  return lowResourceDevice() || networkConstrained() ? MOBILE_ANALYSIS_CACHE_LIMIT : ANALYSIS_CACHE_LIMIT;
}

function trimAnalysisCache() {
  // Active requests are tracked separately; never evict one and start a duplicate.
  while (analysisCache.size > analysisCacheLimit()) {
    const oldest = [...analysisCache.keys()].find(path => !analysisInFlight.has(path));
    if (!oldest) break;
    analysisCache.delete(oldest);
  }
}

function cancelStaleAnalysis(keep) {
  for (const [path, job] of analysisInFlight) {
    if (keep.has(path)) continue;
    analysisInFlight.delete(path);
    if (analysisCache.get(path) === job.request) analysisCache.delete(path);
    job.controller.abort();
  }
}

function loadPositionAnalysis(position) {
  if (!position.analysisPath) return Promise.resolve(position);
  const path = position.analysisPath;
  if (!ANALYSIS_PATH_PATTERN.test(path)) {
    return Promise.reject(new Error("Invalid analysis path"));
  }
  let request = analysisCache.get(path) || analysisInFlight.get(path)?.request;
  if (request) analysisCache.delete(path);
  else {
    const controller = new AbortController();
    request = fetchAnalysisChunk(path, controller.signal).then(
      chunk => {
        if (analysisInFlight.get(path)?.request === request) analysisInFlight.delete(path);
        trimAnalysisCache();
        return chunk;
      },
      error => {
        if (analysisInFlight.get(path)?.request === request) analysisInFlight.delete(path);
        if (analysisCache.get(path) === request) analysisCache.delete(path);
        throw error;
      });
    analysisInFlight.set(path, { controller, request });
  }
  analysisCache.set(path, request);
  trimAnalysisCache();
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
let lastRefreshStartedAt = 0;

function resetRefreshRecovery() {
  refreshFailures = 0;
  if (refreshRetryTimer !== null) window.clearTimeout(refreshRetryTimer);
  refreshRetryTimer = null;
}

function scheduleRefreshRecovery() {
  if (document.hidden || refreshRetryTimer !== null || refreshFailures >= RECOVERY_DELAYS.length) return;
  const delay = RECOVERY_DELAYS[refreshFailures++];
  refreshRetryTimer = window.setTimeout(() => {
    refreshRetryTimer = null;
    if (!document.hidden && window.navigator?.onLine !== false) refreshPositionsSilently();
  }, delay);
}

function suspendRefreshRecovery() {
  if (refreshRetryTimer !== null) window.clearTimeout(refreshRetryTimer);
  refreshRetryTimer = null;
}
function refreshPositionsIfDue() {
  if (!state.dataVersion || Date.now() - lastRefreshStartedAt >= RESUME_REFRESH_MIN_MS) {
    return refreshPositionsSilently();
  }
}
async function refreshPositionsSilently() {
  if (refreshInFlight || document.hidden || window.navigator?.onLine === false) return;
  refreshInFlight = true;
  lastRefreshStartedAt = Date.now();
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

