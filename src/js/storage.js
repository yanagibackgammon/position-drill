// Browser storage, study persistence and progress identity
function loadJSON(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
}

const lastSavedJSON = new Map();

function saveLocalJSON(key, value) {
  try {
    const serialized = JSON.stringify(value);
    if (lastSavedJSON.get(key) === serialized && localStorage.getItem(key) === serialized) return true;
    localStorage.setItem(key, serialized);
    lastSavedJSON.set(key, serialized);
    return true;
  } catch (error) {
    console.warn(`localStorage write failed: ${key}`, error);
    return false;
  }
}

function openLocalDB() {
  return new Promise((resolve) => {
    if (!("indexedDB" in window)) {
      resolve(null);
      return;
    }

    let settled = false;
    const finish = db => {
      if (settled) { db?.close(); return; }
      settled = true;
      window.clearTimeout(timeout);
      resolve(db);
    };
    const timeout = window.setTimeout(() => finish(null), DB_OPEN_TIMEOUT_MS);
    let request;
    try { request = indexedDB.open(LOCAL_DB_NAME, 1); }
    catch { finish(null); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LOCAL_DB_STORE)) {
        db.createObjectStore(LOCAL_DB_STORE);
      }
    };
    request.onsuccess = () => finish(request.result);
    request.onerror = () => finish(null);
    request.onblocked = () => finish(null);
  });
}

async function readLocalDB(key) {
  const db = await openLocalDB();
  if (!db) return null;

  return new Promise((resolve) => {
    const transaction = db.transaction(LOCAL_DB_STORE, "readonly");
    const request = transaction.objectStore(LOCAL_DB_STORE).get(key);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => resolve(null);
    transaction.oncomplete = () => db.close();
    transaction.onerror = () => { resolve(null); db.close(); };
    transaction.onabort = () => { resolve(null); db.close(); };
  });
}

// Read/modify/write inside one transaction, including across browser tabs.
async function updateLocalDB(keys, updater) {
  const db = await openLocalDB();
  if (!db) return { ok: false };
  try {
    return await new Promise(resolve => {
      const tx = db.transaction(LOCAL_DB_STORE, "readwrite");
      const store = tx.objectStore(LOCAL_DB_STORE);
      const values = new Map();
      let remaining = keys.length;
      let result;
      tx.oncomplete = () => resolve({ ok: true, result });
      tx.onabort = () => resolve({ ok: false });
      tx.onerror = () => {}; // Wait for transaction abort, not individual errors.
      for (const key of keys) {
        const request = store.get(key);
        request.onsuccess = () => {
          values.set(key, request.result);
          if (--remaining !== 0) return;
          try {
            const update = updater(values);
            result = update.result;
            for (const [k, value] of update.writes) store.put(value, k);
          } catch {
            try { tx.abort(); } catch { resolve({ ok: false }); }
          }
        };
      }
    });
  } catch {
    return { ok: false };
  } finally {
    db.close();
  }
}

async function writeLocalDB(key, value) {
  const outcome = await updateLocalDB([key], values => {
    const prior = values.get(key);
    const next = key === STORAGE_KEY ? mergeProgress(prior, value)
      : key === DAILY_STORAGE_KEY ? mergeDaily(prior, value) : value;
    return { writes: [[key, next]], result: next };
  });
  return outcome.ok;
}

// Keep localStorage synchronous for durability; serialize and coalesce backup writes.
const mirrorPending = new Map();
const mirrorRunning = new Set();

function mirrorLocalDB(key, value) {
  mirrorPending.set(key, value);
  if (mirrorRunning.has(key)) return;
  mirrorRunning.add(key);
  (async () => {
    while (mirrorPending.has(key)) {
      const latest = mirrorPending.get(key);
      mirrorPending.delete(key);
      try { await writeLocalDB(key, latest); } catch {}
    }
    mirrorRunning.delete(key);
  })();
}

async function loadLocalOrBackupObject(key, fallback = {}) {
  const local = loadJSON(key, null);
  if (local) return local;

  const backup = await readLocalDB(key);
  return backup && typeof backup === "object" ? backup : fallback;
}

function safeCount(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}

function mergedRecord(...records) {
  return records.reduce((merged, raw) => ({
    correct: Math.max(merged.correct, safeCount(raw?.correct)),
    wrong: Math.max(merged.wrong, safeCount(raw?.wrong)),
  }), { correct: 0, wrong: 0 });
}

function mergeDaily(...records) {
  const valid = records.filter(record => /^\d{4}-\d{2}-\d{2}$/.test(record?.day || ""));
  if (!valid.length) return { day: "", correct: 0, wrong: 0 };
  const day = valid.map(record => record.day).sort().at(-1);
  return { day, ...mergedRecord(...valid.filter(record => record.day === day)) };
}

function mergeProgress(primary, backup) {
  const keys = new Set([
    ...Object.keys(primary && typeof primary === "object" && !Array.isArray(primary) ? primary : {}),
    ...Object.keys(backup && typeof backup === "object" && !Array.isArray(backup) ? backup : {}),
  ].filter(key => !["__proto__", "constructor", "prototype"].includes(key)));
  return Object.fromEntries(
    [...keys].map((key) => [key, mergedRecord(primary?.[key], backup?.[key])]),
  );
}

async function loadProgress() {
  const local = loadJSON(STORAGE_KEY, {});
  const backup = await readLocalDB(STORAGE_KEY);
  const merged = mergeProgress(mergeProgress(local, backup), loadJSON(STORAGE_KEY, {}));
  saveLocalJSON(STORAGE_KEY, merged);
  mirrorLocalDB(STORAGE_KEY, merged);
  return merged;
}

function saveProgress() {
  if (cloudAccount) return;
  const snapshot = mergeProgress(state.progress, loadJSON(STORAGE_KEY, {}));
  saveLocalJSON(STORAGE_KEY, snapshot);
  mirrorLocalDB(STORAGE_KEY, snapshot);
}

async function loadDaily() {
  const backup = await readLocalDB(DAILY_STORAGE_KEY).catch(() => null);
  return mergeDaily(backup, loadJSON(DAILY_STORAGE_KEY, null));
}

function applyStudyAnswer(progress, daily, position, result, day) {
  const key = progressKey(position);
  if (!key || !["correct", "wrong"].includes(result)) throw new Error("Invalid study answer");
  const next = mergeProgress(progress, {});
  const record = mergedRecord(next[key], position.id && next[position.id]);
  record[result] = Math.min(Number.MAX_SAFE_INTEGER, record[result] + 1);
  next[key] = record;
  if (position.id && position.id !== key) delete next[position.id];
  const today = daily?.day === day ? { day, ...mergedRecord(daily) } : { day, correct: 0, wrong: 0 };
  today[result] = Math.min(Number.MAX_SAFE_INTEGER, today[result] + 1);
  return { progress: next, daily: today };
}

function publishStudySnapshot(snapshot) {
  // A delayed transaction must not overwrite a newer answer from another tab.
  state.progress = mergeProgress(mergeProgress(state.progress, snapshot.progress), loadJSON(STORAGE_KEY, {}));
  state.daily = mergeDaily(state.daily, snapshot.daily, loadJSON(DAILY_STORAGE_KEY, null));
  totalCache = null;
  const progressSaved = saveLocalJSON(STORAGE_KEY, state.progress);
  const dailySaved = saveLocalJSON(DAILY_STORAGE_KEY, state.daily);
  return progressSaved && dailySaved;
}

async function persistStudyAnswer(position, result) {
  if (cloudSwitching) throw Error("Account is changing");
  if (cloudAccount) return cloudPersistAnswer(position,result);
  const day = quizDayKey();
  const commit = async () => {
    const progress = mergeProgress(state.progress, loadJSON(STORAGE_KEY, {}));
    const daily = mergeDaily(state.daily, loadJSON(DAILY_STORAGE_KEY, null));
    const outcome = await updateLocalDB([STORAGE_KEY, DAILY_STORAGE_KEY], values => {
      const snapshot = applyStudyAnswer(mergeProgress(progress, values.get(STORAGE_KEY)),
        mergeDaily(daily, values.get(DAILY_STORAGE_KEY)), position, result, day);
      return { writes: [[STORAGE_KEY, snapshot.progress], [DAILY_STORAGE_KEY, snapshot.daily]], result: snapshot };
    });
    if (outcome.ok) {
      publishStudySnapshot(outcome.result);
      return true;
    }
    // Private mode / denied IndexedDB: the Web Lock still serializes local
    // writes where available. Do not increment again after a committed write.
    const snapshot = applyStudyAnswer(mergeProgress(progress, loadJSON(STORAGE_KEY, {})),
      mergeDaily(daily, loadJSON(DAILY_STORAGE_KEY, null)), position, result, day);
    const saved = publishStudySnapshot(snapshot);
    mirrorLocalDB(STORAGE_KEY, state.progress);
    mirrorLocalDB(DAILY_STORAGE_KEY, state.daily);
    if (!saved) announceStudyStorageFailure();
    return true; // Retain the answer in memory even if both stores are denied.
  };
  const locks = window.navigator?.locks;
  if (!locks?.request) return commit();
  let entered = false;
  try {
    return await locks.request(STUDY_LOCK_NAME, () => { entered = true; return commit(); });
  } catch (error) {
    if (entered) throw error;
    return commit();
  }
}

function announceStudyStorageFailure() {
  const status = document.getElementById("study-storage-status");
  if (status) {
    status.hidden = false;
    status.textContent = "Study history could not be saved on this device. Keep this tab open to retain your current session.";
  }
}

function synchronizeStudyStorage() {
  if (cloudAccount) { void cloudRefreshLocal(); return; }
  if (cloudSwitching) return;
  const progress = mergeProgress(state.progress, loadJSON(STORAGE_KEY, {}));
  const daily = mergeDaily(state.daily, loadJSON(DAILY_STORAGE_KEY, null));
  if (JSON.stringify(progress) !== JSON.stringify(state.progress)) {
    state.progress = progress;
    totalCache = null;
    updatePositionRecord();
    updateCounts();
    refillBoardQueue();
  }
  state.daily = daily;
  updateTotals();
}

function saveSettings() {
  const settings = {
    kind: state.currentKind,
    matchType: state.matchType,
    taskOnly: state.filters.task,
    unansweredOnly: Boolean(state.filters.unanswered),
    notYetCorrectOnly: Boolean(state.filters.notYetCorrect),
    newOnly: state.filters.new,
    sourceFolders: state.folderFilters.slice(),
    sourceFolder: state.folderFilters[0] || "",
    sortMode: state.sortMode,
    sortDirection: state.sortDirection,
    similarAnchorId: state.sortMode === "similar" ? state.similarAnchorId : "",
    errorThreshold: state.errorThreshold,
    gamePhaseFilters: state.gamePhaseFilters.slice(),
    filterModeVersion: FILTER_MODE_VERSION,
  };
  saveLocalJSON(SETTINGS_KEY, settings);
  mirrorLocalDB(SETTINGS_KEY, settings);
}

function progressKey(position) {
  if (!position) return "";

  const kind = decisionKind(position) || position.decisionKind || position.decisionType || "unknown";
  if (position.xgid) {
    return `xgid:${kind}:${position.xgid}`;
  }

  const source = position.sourcePath || position.sourceFile || "";
  const game = position.gameNumber ?? "";
  const move = position.moveNumber ?? "";
  if (source || game !== "" || move !== "") {
    return `event:${kind}:${source}:${game}:${move}`;
  }

  return position.id || "";
}

function normalizedRecord(raw) {
  return mergedRecord(raw);
}

function recordFor(position) {
  if (!position) return normalizedRecord(null);

  const key = progressKey(position);
  const stable = state.progress[key];
  const legacy = position.id ? state.progress[position.id] : null;
  return key === position.id
    ? normalizedRecord(stable)
    : mergedRecord(stable, legacy);
}

function migrateProgressKeys() {
  if (cloudAccount) return false;
  let changed = false;

  state.positions.forEach((position) => {
    const key = progressKey(position);
    if (!key || !position.id || key === position.id) return;

    const legacy = state.progress[position.id];
    if (!legacy) return;

    const current = state.progress[key];
    state.progress[key] = mergedRecord(current, legacy);
    delete state.progress[position.id];
    changed = true;
  });

  if (changed) saveProgress();
  return changed;
}

// The persisted setting retains its historical task key; use Review terminology
// in the implementation and UI.
function isReviewPosition(position) {
  const record = recordFor(position);
  return record.correct < record.wrong;
}

function isUnanswered(position) {
  const record = recordFor(position);
  return record.correct === 0 && record.wrong === 0;
}

function isNotYetCorrect(position) {
  return recordFor(position).correct === 0;
}

