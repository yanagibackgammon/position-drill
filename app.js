"use strict";

const POSITIONS_ROOT = new URL("./", window.location.href).href;
const DATA_URL = `${POSITIONS_ROOT}data/positions.json`;
const INDEX_URL = `${POSITIONS_ROOT}data/index-v2.json`;
const LEGACY_INDEX_URL = `${POSITIONS_ROOT}data/index.json`;
const INDEX_CACHE_KEY = "position-drill-index-v2";
const INDEX_CACHE_MARKER = "position-drill-index-cache-marker-v2";
const STUDY_LOCK_NAME = "position-drill-study-v1";
const ANALYSIS_BACKUP_KEY = "position-drill-analysis-cache-v1";
const ANALYSIS_BACKUP_LIMIT = 8;
const RECOVERY_DELAYS = [15000, 30000, 60000];
const MANIFEST_URL = `${POSITIONS_ROOT}data/manifest.json`;
const ANALYSIS_CACHE_LIMIT = 16;
const STORAGE_KEY = "yanagi-backgammon-quiz-progress-v1";
const SETTINGS_KEY = "yanagi-backgammon-quiz-settings-v1";
const FILTER_MODE_VERSION = 5;
const ROOT_FOLDER_FILTER = "__root__";
const DAILY_STORAGE_KEY = "yanagi-backgammon-quiz-daily-v1";
const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const BOARD_PRELOAD_COUNT = 3;
const BOARD_PRELOAD_CACHE_LIMIT = 12;
const LOCAL_DB_NAME = "position-drill-local-v1";
const LOCAL_DB_STORE = "records";
const NEW_POSITION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const NEW_POSITION_CLOCK_SKEW_MS = 5 * 60 * 1000;
const SELECTOR_SWIPE_THRESHOLD_PX = 28;
const DOUBLE_TAP_GUARD_MS = 350;
const SMARTPHONE_MEDIA_QUERY = "(max-width: 790px)";
const DESKTOP_MEDIA_QUERY = "(min-width: 791px)";

const KIND_LABELS = {
  all: "ALL",
  checker: "Checker Play",
  double: "Double Action",
  take: "Take/Pass",
};

const MATCH_TYPE_LABELS = {
  all: "ALL",
  point: "Match Play",
  dmp: "DMP",
  unlimited: "Unlimited",
};

const FILTER_LABELS = {
  task: "Review",
  unanswered: "Unanswered",
  new: "New",
};

const KIND_ORDER = ["checker", "double", "take"];
const MATCH_TYPE_ORDER = ["all", "point", "dmp", "unlimited"];
const CUBE_MATCH_TYPE_ORDER = ["all", "point", "unlimited"];
const SORT_MODE_ORDER = ["random", "filename", "added"];
const SORT_DIRECTION_ORDER = ["desc", "asc"];
const ERROR_THRESHOLDS = [20, 50, 100];
const DEFAULT_ERROR_THRESHOLD = 50;
const GAME_PHASES = Object.freeze(["opening","race","bearoff","holding","backgame","prime","blitz","closeout","late-contact"]);
const gamePhaseCache = new WeakMap();

const state = {
  positions: [],
  currentKind: "checker",
  matchType: "all",
  current: null,
  answered: false,
  pipRevealed: false,
  selectedCheckerCandidateIndex: null,
  selectedCubeCandidateIndex: null,
  progress: {},
  daily: { day: "", correct: 0, wrong: 0 },
  dailyResetTimer: null,
  dataVersion: "",
  boardQueue: [],
  filters: { task: false, unanswered: false, new: false },
  folderFilters: [],
  sortMode: "random",
  sortDirection: "desc",
  errorThreshold: DEFAULT_ERROR_THRESHOLD,
  gamePhaseFilters: [],
};

const elements = {
  card: document.getElementById("quiz-card"),
  empty: document.getElementById("empty-state"),
  kindSelector: document.getElementById("kind-selector"),
  kindSelectorSlot: document.getElementById("kind-selector-slot"),
  matchSelector: document.getElementById("match-selector"),
  matchSelectorSlot: document.getElementById("match-selector-slot"),
  positionCount: document.getElementById("position-count"),
  filterButtons: [...document.querySelectorAll("[data-filter]")],
  sortButton: document.getElementById("sort-button"),
  folderModal: document.getElementById("folder-modal"),
  folderModalList: document.getElementById("folder-modal-list"),
  sortSections: [...document.querySelectorAll("[data-sort-section]")],
  sortPanel: document.querySelector(".folder-modal-panel"),
  sortSectionValues: Object.fromEntries(["order", "progress", "error", "phase", "folder"].map(key =>
    [key, document.getElementById(`sort-section-${key}-value`)])),
  sortAllCount: document.getElementById("sort-all-count"),
  sortModeButtons: [...document.querySelectorAll("[data-sort-mode]")],
  errorThresholdButtons: [...document.querySelectorAll("[data-error-threshold]")],
  gamePhaseButtons: [...document.querySelectorAll("[data-game-phase]")],
  board: document.getElementById("board-image"),
  positionCorrect: document.getElementById("position-correct"),
  positionWrong: document.getElementById("position-wrong"),
  answerButton: document.getElementById("answer-button"),
  answerPanel: document.getElementById("answer-panel"),
  actionAnalysis: document.getElementById("action-analysis"),
  summaryAnalysis: document.getElementById("summary-analysis"),
  judgeButtons: document.getElementById("judge-buttons"),
  correctButton: document.getElementById("correct-button"),
  wrongButton: document.getElementById("wrong-button"),
  nextButton: document.getElementById("next-button"),
  sourceFile: document.getElementById("source-file"),
  totalCorrect: document.getElementById("total-correct"),
  totalWrong: document.getElementById("total-wrong"),
  todayCorrect: document.getElementById("today-correct"),
  todayWrong: document.getElementById("today-wrong"),
};

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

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
    const timeout = window.setTimeout(() => finish(null), 2000);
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
    newOnly: state.filters.new,
    sourceFolders: state.folderFilters.slice(),
    sourceFolder: state.folderFilters[0] || "",
    sortMode: state.sortMode,
    sortDirection: state.sortDirection,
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

function isChallenge(position) {
  const record = recordFor(position);
  return record.correct < record.wrong;
}

function isUnanswered(position) {
  const record = recordFor(position);
  return record.correct === 0 && record.wrong === 0;
}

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

// Classify the original question board, not a selected answer.  Both colours
// are evaluated in their own 1..24 coordinate system; the labels are nonexclusive.
function classifyGamePhases(position) {
  if (!position || typeof position !== "object") return [];
  const cached = gamePhaseCache.get(position);
  if (cached) return cached;
  const board = position.decisionKind === "take" && Array.isArray(position.quizPosition)
    ? position.quizPosition : position.position;
  if (!Array.isArray(board) || board.length !== 26 ||
      !board.every(n => Number.isInteger(n) && Math.abs(n) <= 15) ||
      board[0] > 0 || board[25] < 0) return [];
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
      rear:bar ? 25 : points.findLastIndex(n => n > 0)};
  });
  const [black, white] = sides;
  if (sides.some(s => s.count <= 0 || s.count > 15)) return [];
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
  const result = GAME_PHASES.filter(tag => tags.has(tag));
  gamePhaseCache.set(position,result);
  return result;
}

function normalizeGamePhaseFilters(value) {
  return Array.isArray(value) ? GAME_PHASES.filter(tag => value.includes(tag)) : [];
}

function positionMatchesStaticFilters(position, kind) {
  if (!matchesErrorThreshold(position)) return false;
  if (kind !== "all" && decisionKind(position) !== kind) return false;
  if (state.folderFilters.length && !folderFilterMatches(position)) return false;
  if (state.matchType !== "all" && positionMatchType(position) !== state.matchType) return false;
  if (state.gamePhaseFilters.length && !classifyGamePhases(position).some(tag => state.gamePhaseFilters.includes(tag))) return false;
  return true;
}

function positionMatchesStudyFilters(position) {
  if (state.filters.task && !isChallenge(position)) return false;
  if (state.filters.unanswered && !isUnanswered(position)) return false;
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
  // Review/Unanswered depend on live study records; New may depend on the clock.
  return state.filters.task || state.filters.unanswered || state.filters.new
    ? pool.filter(positionMatchesStudyFilters) : pool.slice();
}

function activePool() {
  return filteredPositionsForKind(state.currentKind);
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
  if (mode !== "filename" && mode !== "added") return pool.slice();
  const cached = orderedPoolCache;
  if (cached && cached.mode === mode && cached.direction === direction
      && cached.input.length === pool.length
      && cached.input.every((position, index) => position === pool[index])) {
    return cached.output.slice();
  }
  const output = pool.slice().sort(mode === "filename"
    ? (left, right) => comparePositionsByFilename(left, right, direction)
    : (left, right) => comparePositionsByAddedDate(left, right, direction));
  orderedPoolCache = { mode, direction, input: pool.slice(), output };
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
  if (index < 0) return ordered[0] || null;
  return ordered[(index + 1) % ordered.length] || ordered[0] || null;
}

function absoluteAssetUrl(path) {
  const url = new URL(path || "", POSITIONS_ROOT);
  // New boards have content-addressed filenames; legacy boards remain versioned.
  if (state.dataVersion && !/\/[0-9a-f]{32}\.svg$/.test(url.pathname)) {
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
      if (!/\/[0-9a-f]{32}\.svg$/.test(new URL(url).pathname)) {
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
  const activeIds = new Set(pool.map((position) => position.id));

  while (state.boardQueue.length) {
    const position = state.boardQueue.shift();
    if (position?.id && position.id !== state.current?.id && activeIds.has(position.id)) {
      return position;
    }
  }

  return nextPositionForCurrentSort(pool, state.current?.id || null);
}

function formatError(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return `−${Math.abs(number).toFixed(3)}`;
}

function formatSignedEquity(value) {
  if (value == null || value === "") return "";
  const number = Number(value);
  if (!Number.isFinite(number) || Math.abs(number) < 0.0005) return "";
  const sign = number > 0 ? "+" : "−";
  return `${sign}${Math.abs(number).toFixed(3)}`;
}

function formatPercent(value) {
  if (value == null || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${(number * 100).toFixed(1)}%`;
}

function awayText(position, away) {
  if (Number(away) === 1 && position.isCrawford) return "Cr";
  if (Number(away) === 1 && position.isPostCrawford) return "PC";
  return `${Math.max(0, Number(away) || 0)}a`;
}

function cubeStateText(position, cubeValue = position.cubeValue) {
  if (position.isCrawford) return "Cr";
  return String(cubeValue ?? "—");
}

function pipCountsFromPoints(points) {
  const boardPoints = Array.isArray(points) ? points : [];
  let black = 0;
  let white = 0;
  for (let point = 1; point <= 24; point += 1) {
    const value = Number(boardPoints[point] || 0);
    if (value > 0) black += point * value;
    if (value < 0) white += (25 - point) * -value;
  }
  black += 25 * Math.max(Number(boardPoints[25] || 0), 0);
  white += 25 * Math.max(-Number(boardPoints[0] || 0), 0);
  return { black, white };
}

function pipCounts(position) {
  // Keep the drill owner as black/bottom.  For Take/Pass that means the
  // cube receiver/taker is black, even though the displayed state is still
  // immediately before the opponent's cube offer.
  const points = position.decisionKind === "take" && Array.isArray(position.quizPosition)
    ? position.quizPosition
    : (Array.isArray(position.position) ? position.position : []);
  return pipCountsFromPoints(points);
}

function checkerCandidatePipCounts(position, candidate) {
  const black = Number(candidate?.pipBlack);
  const white = Number(candidate?.pipWhite);
  if (Number.isFinite(black) && Number.isFinite(white)) {
    return { black, white };
  }
  return pipCounts(position);
}

function statLine(label, value, extraClass = "", valueClass = "") {
  return `<div class="stat-line ${extraClass}"><span class="stat-label">${escapeHTML(label)}</span><span class="stat-value ${valueClass}">${value}</span></div>`;
}

function pipDisplayValues(pips) {
  const black = Number(pips?.black);
  const white = Number(pips?.white);
  const values = {
    black: Number.isFinite(black) ? String(black) : "—",
    white: Number.isFinite(white) ? String(white) : "—",
  };

  if (!Number.isFinite(black) || !Number.isFinite(white) || black <= 0 || white <= 0 || black === white) {
    return values;
  }

  const lower = Math.min(black, white);
  const higher = Math.max(black, white);
  const differencePercent = ((higher / lower) - 1) * 100;
  const suffix = ` (${differencePercent.toFixed(1)}%)`;

  if (black < white) values.black += suffix;
  if (white < black) values.white += suffix;
  return values;
}

function errorToneClass(value, { lossMagnitude = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  if (!lossMagnitude && number >= 0) return "";

  const roundedMagnitude = Math.round((Math.abs(number) + Number.EPSILON) * 1000) / 1000;
  if (roundedMagnitude >= 0.050) return "error-severe";
  if (roundedMagnitude >= 0.020) return "error-warning";
  return "";
}

function displayedPlayedAction(position) {
  const played = String(position.playedAction || "").trim();
  if (position.decisionKind !== "take") return played;

  const lower = played.toLowerCase();
  if (lower === "take" || lower.endsWith("/take")) return "Take";
  if (lower === "pass" || lower === "drop" || lower.endsWith("/pass") || lower.endsWith("/drop")) return "Pass";
  return played;
}

function checkerCandidateHasRates(candidate) {
  if (!candidate) return false;
  return [
    "winRate",
    "loseRate",
    "gammonWinRate",
    "gammonLoseRate",
    "backgammonWinRate",
    "backgammonLoseRate",
  ].every((key) => candidate[key] != null && Number.isFinite(Number(candidate[key])));
}

function orderedCheckerCandidates(position) {
  return (Array.isArray(position?.candidates) ? position.candidates : [])
    .filter((candidate) => {
      const loss = Number(candidate?.equityLoss);
      return Number.isFinite(loss) && loss >= 0 && loss < 100;
    })
    .slice()
    .sort((a, b) => Number(a.rank || 0) - Number(b.rank || 0));
}

function cubeActionCandidates(position) {
  if (!position || position.decisionType !== "cube") return [];
  const source = position.decisionKind === "take" ? position.quizCandidates : position.candidates;
  return (Array.isArray(source) ? source : [])
    .filter((candidate) => candidate && candidate.action)
    .slice(0, position.decisionKind === "take" ? 2 : 3);
}

function bestCubeCandidateIndex(position) {
  const candidates = cubeActionCandidates(position);
  if (!candidates.length) return null;
  if (position.decisionKind === "take") return 0;

  const bestAction = String(position.bestAction || "").trim();
  const exact = candidates.findIndex(
    (candidate) => String(candidate.action || "").trim() === bestAction,
  );
  if (exact >= 0) return exact;

  // Too Good is the same no-offer continuation as the first cube candidate.
  return 0;
}

function candidateHasRates(candidate) {
  return checkerCandidateHasRates(candidate);
}

function actionAnalysisHTML(position) {
  const playedAction = displayedPlayedAction(position);
  const isPlayed = (action) => playedAction && String(action || "").trim() === playedAction;

  if (position.decisionType === "cube") {
    if (position.decisionKind === "take" && Array.isArray(position.quizCandidates)) {
      const choices = position.quizCandidates
        .filter((candidate) => candidate && candidate.action)
        .slice(0, 2);
      return `<div class="action-list">${choices.map((candidate, index) => {
        const best = index === 0;
        const tone = best ? "" : errorToneClass(candidate.equityDifference);
        return `
        <div class="action-option is-action-candidate is-cube-candidate ${best ? "is-best" : ""}" data-cube-candidate-index="${index}" role="button" tabindex="0">
          <span class="action-text ${isPlayed(candidate.action) ? "is-played" : ""}">${escapeHTML(candidate.action || "—")}</span>
          <span class="action-error ${best ? "best-marker" : tone}">${escapeHTML(best ? "BEST" : formatSignedEquity(candidate.equityDifference))}</span>
        </div>`;
      }).join("")}</div>`;
    }

    const outcomes = (Array.isArray(position.candidates) ? position.candidates : [])
      .filter((candidate) => candidate && candidate.action)
      .slice(0, 3);
    const bestAction = position.bestAction || "—";
    const bestIndex = bestCubeCandidateIndex(position);
    const bestWasPlayed = isPlayed(bestAction)
      || (bestIndex != null && isPlayed(outcomes[bestIndex]?.action));
    const rows = [
      `<div class="action-option is-best is-action-candidate is-cube-candidate"${bestIndex != null ? ` data-cube-candidate-index="${bestIndex}" role="button" tabindex="0"` : ""}><span class="action-text ${bestWasPlayed ? "is-played" : ""}">${escapeHTML(bestAction)}</span><span class="action-error best-marker">BEST</span></div>`,
      ...outcomes.flatMap((candidate, index) => {
        // The first row already represents the best Double action. Do not
        // repeat that same underlying candidate again in the rows below.
        if (index === bestIndex) return [];
        const tone = errorToneClass(candidate.equityDifference);
        return [`
        <div class="action-option is-action-candidate is-cube-candidate" data-cube-candidate-index="${index}" role="button" tabindex="0">
          <span class="action-text ${isPlayed(candidate.action) ? "is-played" : ""}">${escapeHTML(candidate.action || "—")}</span>
          <span class="action-error ${tone}">${escapeHTML(formatSignedEquity(candidate.equityDifference))}</span>
        </div>`];
      }),
    ];
    return `<div class="action-list">${rows.join("")}</div>`;
  }

  const ordered = orderedCheckerCandidates(position);

  // Checker Play shows every analysed move exported by XG, not just the top three.
  const candidates = ordered.slice();
  if (!candidates.length) candidates.push({ rank: 1, action: position.bestAction, equityLoss: 0 });

  if (playedAction && !candidates.some((candidate) => String(candidate.action || "").trim() === playedAction)) {
    const playedCandidate = ordered.find((candidate) => String(candidate.action || "").trim() === playedAction);
    const candidateLoss = Number(playedCandidate?.equityLoss);
    candidates.push({
      rank: playedCandidate?.rank ?? (candidates.length + 1),
      action: playedAction,
      equityLoss: Number.isFinite(candidateLoss) && candidateLoss >= 0 && candidateLoss < 100
        ? candidateLoss
        : position.errorLoss,
    });
  }

  return `<div class="action-list">${candidates.map((candidate, index) => {
    const best = index === 0 || Number(candidate.rank) === 1;
    const tone = best ? "" : errorToneClass(candidate.equityLoss, { lossMagnitude: true });
    return `
      <div class="action-option is-action-candidate is-checker-candidate ${best ? "is-best" : ""}" data-checker-candidate-index="${index}" role="button" tabindex="0">
        <span class="action-text ${isPlayed(candidate.action) ? "is-played" : ""}">${escapeHTML(candidate.action || "—")}</span>
        <span class="action-error ${best ? "best-marker" : tone}">${escapeHTML(best ? "BEST" : formatError(candidate.equityLoss))}</span>
      </div>`;
  }).join("")}</div>`;
}

function summaryAnalysisHTML(position, selectedCandidate = null) {
  const checkerCandidate = position.decisionKind === "checker" ? selectedCandidate : null;
  const pips = checkerCandidate
    ? checkerCandidatePipCounts(position, checkerCandidate)
    : pipCounts(position);
  const pipDisplay = pipDisplayValues(pips);
  const isTake = position.decisionKind === "take";
  const isCubeDecision = position.decisionKind === "double" || isTake;

  // Double and Take/Pass game information always represents the state before
  // the cube offer (No Double). Candidate selection only changes the answer
  // highlight; it must not change W/GW/BG or the displayed cube value.
  const noDoubleCandidate = isCubeDecision && Array.isArray(position.candidates)
    ? position.candidates.find((candidate) => {
        const action = String(candidate?.action || "").trim().toLowerCase();
        return action === "no double" || action === "no redouble";
      }) || position.candidates[0] || null
    : null;
  const noDoubleRates = noDoubleCandidate && candidateHasRates(noDoubleCandidate)
    ? (isTake
      ? {
          winRate: noDoubleCandidate.loseRate,
          loseRate: noDoubleCandidate.winRate,
          gammonWinRate: noDoubleCandidate.gammonLoseRate,
          gammonLoseRate: noDoubleCandidate.gammonWinRate,
          backgammonWinRate: noDoubleCandidate.backgammonLoseRate,
          backgammonLoseRate: noDoubleCandidate.backgammonWinRate,
        }
      : noDoubleCandidate)
    : null;

  // Black/bottom is always the drill owner. In Take/Pass the drill owner is
  // the receiver/taker, so retain the responder-perspective scores while using
  // the pre-offer (No Double) probability vector above.
  const rawPlayerScore = isTake && position.quizPlayerScore != null
    ? position.quizPlayerScore
    : position.playerScore;
  const rawOpponentScore = isTake && position.quizOpponentScore != null
    ? position.quizOpponentScore
    : position.opponentScore;
  const rawCubeValue = position.cubeValue;
  const checkerRateSource = checkerCandidate && checkerCandidateHasRates(checkerCandidate)
    ? checkerCandidate
    : position;
  // With no Checker move selected, show the position BEFORE the dice roll,
  // rather than the move that happened in the recorded match. New builds
  // publish explicit preRoll* fields for this state. The property check keeps
  // backward compatibility with older cached JSON that lacks those fields.
  const hasCheckerPreRollRates = position.decisionKind === "checker"
    && !checkerCandidate
    && Object.prototype.hasOwnProperty.call(position, "preRollWinRate");
  const checkerBaseRates = hasCheckerPreRollRates
    ? {
        winRate: position.preRollWinRate,
        loseRate: position.preRollLoseRate,
        gammonWinRate: position.preRollGammonWinRate,
        gammonLoseRate: position.preRollGammonLoseRate,
        backgammonWinRate: position.preRollBackgammonWinRate,
        backgammonLoseRate: position.preRollBackgammonLoseRate,
      }
    : checkerRateSource;
  const gameInfoRates = noDoubleRates || checkerBaseRates;
  const winRate = gameInfoRates.winRate;
  const loseRate = gameInfoRates.loseRate;
  const gammonWinRate = gameInfoRates.gammonWinRate;
  const gammonLoseRate = gameInfoRates.gammonLoseRate;
  const backgammonWinRate = gameInfoRates.backgammonWinRate;
  const backgammonLoseRate = gameInfoRates.backgammonLoseRate;

  const rawMatchLength = Number(position.matchLength) || 0;
  const isDmp = rawMatchLength === 1;
  const isUnlimited = rawMatchLength === 0 || rawMatchLength >= 99999;

  // Display conventions:
  // - 1-point match (DMP): ML 1 / CB 1 / BK 0 (1a) / WH 0 (1a)
  // - Unlimited (money game): ML 0 / BK 0 / WH 0; the live cube value remains meaningful.
  const matchLength = isUnlimited ? 0 : rawMatchLength;
  const playerScore = isDmp || isUnlimited ? 0 : Number(rawPlayerScore || 0);
  const opponentScore = isDmp || isUnlimited ? 0 : Number(rawOpponentScore || 0);
  const cubeValue = isDmp ? 1 : rawCubeValue;
  const playerAway = Math.max(0, matchLength - playerScore);
  const opponentAway = Math.max(0, matchLength - opponentScore);
  const playerScoreText = isDmp
    ? "0 (1a)"
    : isUnlimited
      ? "0"
      : `${playerScore} (${awayText(position, playerAway)})`;
  const opponentScoreText = isDmp
    ? "0 (1a)"
    : isUnlimited
      ? "0"
      : `${opponentScore} (${awayText(position, opponentAway)})`;

  const blackWin = Number(winRate);
  const whiteWin = Number(loseRate);
  const blackGammon = Number(gammonWinRate);
  const whiteGammon = Number(gammonLoseRate);
  const blackBackgammon = Number(backgammonWinRate);
  const whiteBackgammon = Number(backgammonLoseRate);
  const blackWidth = Number.isFinite(blackWin) ? Math.max(0, Math.min(100, blackWin * 100)) : 50;
  const whiteWidth = Number.isFinite(whiteWin) ? Math.max(0, Math.min(100, whiteWin * 100)) : 100 - blackWidth;
  // Hide G/BG overlays below 1%. Exactly 1.0% or more remains visible.
  const blackOverlay = Number.isFinite(blackGammon) && blackGammon >= 0.01
    ? Math.max(0, blackGammon * 100)
    : 0;
  const whiteOverlay = Number.isFinite(whiteGammon) && whiteGammon >= 0.01
    ? Math.max(0, whiteGammon * 100)
    : 0;
  const blackBackgammonOverlay = Number.isFinite(blackBackgammon) && blackBackgammon >= 0.01
    ? Math.max(0, blackBackgammon * 100)
    : 0;
  const whiteBackgammonOverlay = Number.isFinite(whiteBackgammon) && whiteBackgammon >= 0.01
    ? Math.max(0, whiteBackgammon * 100)
    : 0;

  return `
    <div class="summary-text-scroll" aria-label="Game information">
      <div class="summary-text-grid">
        ${statLine("ML", escapeHTML(matchLength))}
        ${statLine("BK", escapeHTML(playerScoreText), "side-black")}
        ${statLine("WH", escapeHTML(opponentScoreText), "side-white")}

        ${statLine("CB", escapeHTML(isDmp ? "1" : cubeStateText(position, cubeValue)))}
        ${statLine("PIP", `<span class="pip-placeholder">--</span><span class="pip-real">${escapeHTML(pipDisplay.black)}</span>`)}
        ${statLine("PIP", `<span class="pip-placeholder">--</span><span class="pip-real">${escapeHTML(pipDisplay.white)}</span>`)}

        <div aria-hidden="true"></div>
        ${statLine("W", escapeHTML(formatPercent(winRate)), "", "answer-only-value")}
        ${statLine("W", escapeHTML(formatPercent(loseRate)), "", "answer-only-value")}

        <div aria-hidden="true"></div>
        ${statLine("GW", escapeHTML(formatPercent(gammonWinRate)), "", "answer-only-value")}
        ${statLine("GW", escapeHTML(formatPercent(gammonLoseRate)), "", "answer-only-value")}

        <div aria-hidden="true"></div>
        ${statLine("BG", escapeHTML(formatPercent(backgammonWinRate)), "", "answer-only-value")}
        ${statLine("BG", escapeHTML(formatPercent(backgammonLoseRate)), "", "answer-only-value")}
      </div>
    </div>
    <div class="win-scale" aria-hidden="true">
      <span style="left:30%">30%</span>
      <span style="left:50%">50%</span>
      <span style="left:70%">70%</span>
      <span class="win-boundary-marker answer-only-chart" style="left:${blackWidth.toFixed(3)}%">▼</span>
    </div>
    <div class="win-bar" aria-hidden="true">
      <span class="win-grid-line" style="left:10%"></span>
      <span class="win-grid-line" style="left:20%"></span>
      <span class="win-grid-line" style="left:30%"></span>
      <span class="win-grid-line" style="left:40%"></span>
      <span class="win-grid-line is-mid" style="left:50%"></span>
      <span class="win-grid-line" style="left:60%"></span>
      <span class="win-grid-line" style="left:70%"></span>
      <span class="win-grid-line" style="left:80%"></span>
      <span class="win-grid-line" style="left:90%"></span>
      <div class="win-black answer-only-chart" style="width:${blackWidth.toFixed(3)}%"></div>
      <div class="win-white answer-only-chart" style="width:${whiteWidth.toFixed(3)}%"></div>
      <div class="win-black-gammon answer-only-chart" style="width:${Math.min(blackOverlay, blackWidth).toFixed(3)}%"></div>
      <div class="win-white-gammon answer-only-chart" style="width:${Math.min(whiteOverlay, whiteWidth).toFixed(3)}%"></div>
      <div class="win-black-backgammon answer-only-chart" style="width:${Math.min(blackBackgammonOverlay, blackOverlay, blackWidth).toFixed(3)}%"></div>
      <div class="win-white-backgammon answer-only-chart" style="width:${Math.min(whiteBackgammonOverlay, whiteOverlay, whiteWidth).toFixed(3)}%"></div>
    </div>`;
}

function emptySummaryAnalysisHTML() {
  // Preserve the complete game-information layout when the active filter has
  // no matching positions. Labels and the graph frame stay visible; only
  // position-specific values are blank.
  return `
    <div class="summary-text-scroll" aria-label="Game information">
      <div class="summary-text-grid">
        ${statLine("ML", "")}
        ${statLine("BK", "", "side-black")}
        ${statLine("WH", "", "side-white")}

        ${statLine("CB", "")}
        ${statLine("PIP", "")}
        ${statLine("PIP", "")}

        <div aria-hidden="true"></div>
        ${statLine("W", "")}
        ${statLine("W", "")}

        <div aria-hidden="true"></div>
        ${statLine("GW", "")}
        ${statLine("GW", "")}

        <div aria-hidden="true"></div>
        ${statLine("BG", "")}
        ${statLine("BG", "")}
      </div>
    </div>
    <div class="win-scale" aria-hidden="true">
      <span style="left:30%">30%</span>
      <span style="left:50%">50%</span>
      <span style="left:70%">70%</span>
    </div>
    <div class="win-bar" aria-hidden="true">
      <span class="win-grid-line" style="left:10%"></span>
      <span class="win-grid-line" style="left:20%"></span>
      <span class="win-grid-line" style="left:30%"></span>
      <span class="win-grid-line" style="left:40%"></span>
      <span class="win-grid-line is-mid" style="left:50%"></span>
      <span class="win-grid-line" style="left:60%"></span>
      <span class="win-grid-line" style="left:70%"></span>
      <span class="win-grid-line" style="left:80%"></span>
      <span class="win-grid-line" style="left:90%"></span>
    </div>`;
}


let totalCache = null;

function cachedTotalRecord() {
  if (!totalCache || totalCache.positions !== state.positions || totalCache.progress !== state.progress) {
    const representatives = new Map();
    let correct = 0, wrong = 0;
    for (const position of state.positions) {
      const key = progressKey(position);
      if (!key || representatives.has(key)) continue;
      representatives.set(key, position);
      const record = recordFor(position);
      correct += record.correct;
      wrong += record.wrong;
    }
    totalCache = { positions: state.positions, progress: state.progress, representatives, correct, wrong };
  }
  return totalCache;
}

function totalRecord() {
  let correct = 0;
  let wrong = 0;
  const counted = new Set();

  state.positions.forEach((position) => {
    const key = progressKey(position);
    if (!key || counted.has(key)) return;
    counted.add(key);

    const record = recordFor(position);
    correct += record.correct;
    wrong += record.wrong;
  });

  return { correct, wrong };
}

function quizDayKey(date = new Date()) {
  const shifted = new Date(date.getTime());
  shifted.setHours(shifted.getHours() - 4);
  const year = shifted.getFullYear();
  const month = String(shifted.getMonth() + 1).padStart(2, "0");
  const day = String(shifted.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function saveDaily() {
  const snapshot = mergeDaily(state.daily, loadJSON(DAILY_STORAGE_KEY, null));
  saveLocalJSON(DAILY_STORAGE_KEY, snapshot);
  mirrorLocalDB(DAILY_STORAGE_KEY, snapshot);
}

function ensureDailyRecord({ seedFromTotal = false } = {}) {
  const day = quizDayKey();
  if (state.daily?.day === day) return false;

  const isFirstSetup = !state.daily?.day;
  const seed = isFirstSetup && seedFromTotal ? totalRecord() : { correct: 0, wrong: 0 };
  state.daily = {
    day,
    correct: seed.correct,
    wrong: seed.wrong,
  };
  saveDaily();
  return true;
}

function updateToday() {
  ensureDailyRecord();
  elements.todayCorrect.textContent = String(Math.max(0, Number(state.daily.correct) || 0));
  elements.todayWrong.textContent = String(Math.max(0, Number(state.daily.wrong) || 0));
}

function scheduleDailyReset() {
  if (state.dailyResetTimer) window.clearTimeout(state.dailyResetTimer);
  const now = new Date();
  const next = new Date(now);
  next.setHours(4, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  const delay = Math.max(1000, next.getTime() - now.getTime() + 100);
  state.dailyResetTimer = window.setTimeout(() => {
    ensureDailyRecord();
    updateToday();
    scheduleDailyReset();
  }, delay);
}

function updatePositionRecord() {
  if (!state.current) return;
  const record = recordFor(state.current);
  elements.positionCorrect.textContent = String(record.correct);
  elements.positionWrong.textContent = String(record.wrong);
}

function updateTotals() {
  const total = cachedTotalRecord();
  elements.totalCorrect.textContent = String(total.correct);
  elements.totalWrong.textContent = String(total.wrong);
  updateToday();
}

function updateCounts(pool = activePool()) {
  syncSortSectionSummaries();
  // The left menu cell shows the final number of positions after every current
  // condition has been applied: kind, match type, Review/Unanswered/New, error, game phase and source folder.
  const filteredCount = pool.length;
  if (elements.positionCount) elements.positionCount.textContent = String(filteredCount);
}

function sourceFileLabel(position) {
  const source = position?.sourceFile || "";
  if (!source) return "";

  const matchLength = Number(position.matchLength) || 0;
  const gameNumber = Number(position.gameNumber) || 0;
  const isPointMatch = matchLength > 0 && matchLength < 99999;

  return isPointMatch && gameNumber > 0
    ? `${source} Game${gameNumber}`
    : source;
}

function populateAnswerData() {
  if (!state.current) return;
  elements.actionAnalysis.innerHTML = actionAnalysisHTML(state.current);
  elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current);
  elements.sourceFile.textContent = sourceFileLabel(state.current);
}

function resetSummaryTextScroll() {
  const scroller = elements.summaryAnalysis.querySelector(".summary-text-scroll");
  if (scroller) scroller.scrollTop = 0;
}

function selectCheckerCandidate(index) {
  if (!state.current || !state.answered || state.current.decisionKind !== "checker") return;

  const numericIndex = Number(index);
  const candidates = orderedCheckerCandidates(state.current);

  const candidate = candidates[numericIndex];
  if (!candidate) return;

  elements.actionAnalysis
    .querySelectorAll(".action-option.is-selected")
    .forEach((row) => row.classList.remove("is-selected"));

  if (state.selectedCheckerCandidateIndex === numericIndex) {
    state.selectedCheckerCandidateIndex = null;
    elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current);
    elements.summaryAnalysis.scrollTop = 0;
    resetSummaryTextScroll();
    elements.board.src = absoluteBoardUrl(state.current, { showPip: true });
    elements.board.alt = `${KIND_LABELS.checker} quiz position`;
    return;
  }

  state.selectedCheckerCandidateIndex = numericIndex;
  const selected = elements.actionAnalysis.querySelector(
    `[data-checker-candidate-index="${numericIndex}"]`,
  );
  if (selected) selected.classList.add("is-selected");

  elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current, candidate);
  elements.summaryAnalysis.scrollTop = 0;
  resetSummaryTextScroll();

  const moveBoardUrl = absoluteCheckerMoveBoardUrl(candidate);
  if (moveBoardUrl) {
    elements.board.src = moveBoardUrl;
    elements.board.alt = `Position after ${candidate.action || "the checker play"}`;
  } else {
    elements.board.src = absoluteBoardUrl(state.current, { showPip: true });
  }
}

function selectCubeCandidate(index) {
  if (!state.current || !state.answered || state.current.decisionType !== "cube") return;

  const numericIndex = Number(index);
  const candidates = cubeActionCandidates(state.current);
  const candidate = candidates[numericIndex];
  if (!candidate) return;

  elements.actionAnalysis
    .querySelectorAll(".action-option.is-selected")
    .forEach((row) => row.classList.remove("is-selected"));

  // Double and Take/Pass keep both the position diagram and game information
  // fixed at the state before the cube offer (No Double). Because candidate
  // selection no longer changes either display, keep the dark-gold answer band
  // fixed on the best action even if another action row is pressed.
  if (state.current.decisionKind === "double" || state.current.decisionKind === "take") {
    const bestIndex = bestCubeCandidateIndex(state.current);
    state.selectedCubeCandidateIndex = bestIndex;
    const selected = bestIndex == null ? null : elements.actionAnalysis.querySelector(
      `[data-cube-candidate-index="${bestIndex}"]`,
    );
    if (selected) selected.classList.add("is-selected");
    elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current);
    elements.summaryAnalysis.scrollTop = 0;
    resetSummaryTextScroll();
    elements.board.src = absoluteBoardUrl(state.current, { showPip: true });
    elements.board.alt = `${KIND_LABELS[state.current.decisionKind] || "Cube Action"} quiz position`;
    return;
  }

  if (state.selectedCubeCandidateIndex === numericIndex) {
    state.selectedCubeCandidateIndex = null;
    elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current);
    elements.summaryAnalysis.scrollTop = 0;
    resetSummaryTextScroll();
    elements.board.src = absoluteBoardUrl(state.current, { showPip: true });
    elements.board.alt = `${KIND_LABELS[state.current.decisionKind] || "Cube Action"} quiz position`;
    return;
  }

  state.selectedCubeCandidateIndex = numericIndex;
  const selected = elements.actionAnalysis.querySelector(
    `[data-cube-candidate-index="${numericIndex}"]`,
  );
  if (selected) selected.classList.add("is-selected");

  elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current, candidate);
  elements.summaryAnalysis.scrollTop = 0;
  resetSummaryTextScroll();

  const actionBoardUrl = absoluteCubeActionBoardUrl(candidate);
  if (actionBoardUrl) {
    elements.board.src = actionBoardUrl;
    elements.board.alt = `${candidate.action || "Cube action"} position`;
  } else {
    elements.board.src = absoluteBoardUrl(state.current, { showPip: true });
  }
}

function handleCheckerCandidateInteraction(event) {
  if (!state.current || !state.answered || state.current.decisionKind !== "checker") return;

  const row = event.target.closest?.("[data-checker-candidate-index]");
  if (!row || !elements.actionAnalysis.contains(row)) return;

  if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
  if (event.type === "keydown") event.preventDefault();

  selectCheckerCandidate(row.dataset.checkerCandidateIndex);
}

function handleCubeCandidateInteraction(event) {
  if (!state.current || !state.answered || state.current.decisionType !== "cube") return;

  const row = event.target.closest?.("[data-cube-candidate-index]");
  if (!row || !elements.actionAnalysis.contains(row)) return;

  if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
  if (event.type === "keydown") event.preventDefault();

  selectCubeCandidate(row.dataset.cubeCandidateIndex);
}

let questionEpoch = 0;
let judging = false;

function resetAnswerUI() {
  questionEpoch++;
  answerRequestedFor = null;
  state.answered = false;
  state.pipRevealed = false;
  state.selectedCheckerCandidateIndex = null;
  state.selectedCubeCandidateIndex = null;
  elements.card.classList.remove("is-answered");
  elements.card.classList.remove("is-pip-revealed");
  elements.answerPanel.hidden = false;
  elements.answerButton.hidden = false;
  elements.answerButton.textContent = "CHECK";
  elements.answerButton.disabled = false;
  elements.judgeButtons.hidden = true;
  elements.nextButton.hidden = false;
  elements.correctButton.setAttribute("aria-pressed", "false");
  elements.wrongButton.setAttribute("aria-pressed", "false");
  elements.actionAnalysis.scrollTop = 0;
  elements.summaryAnalysis.scrollTop = 0;
  resetSummaryTextScroll();
  if (state.current) {
    const url = absoluteBoardUrl(state.current);
    if (elements.board.src !== url) elements.board.src = url;
  }
}

function renderEmptyDrillState() {
  questionEpoch++;
  answerRequestedFor = null;
  state.current = null;
  state.answered = false;
  state.pipRevealed = false;
  state.selectedCheckerCandidateIndex = null;
  state.selectedCubeCandidateIndex = null;

  // Keep every layout area mounted so filtering to zero positions does not
  // cause the page to jump or collapse.
  elements.card.hidden = false;
  elements.card.classList.remove("is-answered");
  elements.card.classList.remove("is-pip-revealed");
  elements.card.classList.add("is-empty");
  elements.empty.hidden = true;

  elements.board.alt = "No matching positions";
  elements.actionAnalysis.innerHTML = '<div class="action-list" aria-hidden="true"></div>';
  elements.summaryAnalysis.innerHTML = emptySummaryAnalysisHTML();

  elements.answerPanel.hidden = false;
  elements.answerButton.hidden = false;
  elements.answerButton.textContent = "CHECK";
  elements.answerButton.disabled = false;
  elements.judgeButtons.hidden = true;
  elements.nextButton.hidden = false;

  elements.positionCorrect.textContent = "0";
  elements.positionWrong.textContent = "0";
  elements.sourceFile.textContent = "";
  elements.sourceFile.hidden = false;

  elements.actionAnalysis.scrollTop = 0;
  elements.summaryAnalysis.scrollTop = 0;
}


function renderCurrent(pool = activePool()) {
  updateCounts(pool);
  updateTotals();

  if (!state.current || !pool.some((position) => position.id === state.current.id)) {
    state.current = firstPositionForCurrentSort(pool);
  }

  if (!state.current) {
    renderEmptyDrillState();
    return;
  }

  elements.card.hidden = false;
  elements.card.classList.remove("is-empty");
  elements.sourceFile.hidden = false;
  elements.empty.hidden = true;
  elements.board.fetchPriority = "high";
  delete elements.board.dataset.failedUrl;
  const questionUrl = absoluteBoardUrl(state.current);
  if (elements.board.src !== questionUrl) elements.board.src = questionUrl;
  const currentKindLabel = KIND_LABELS[decisionKind(state.current)] || KIND_LABELS[state.currentKind] || "Position";
  elements.board.alt = `${currentKindLabel} quiz position`;
  updatePositionRecord();
  resetAnswerUI();
  if (state.current.analysisPath && !Array.isArray(state.current.candidates)) {
    elements.actionAnalysis.innerHTML = '<div class="action-list" aria-hidden="true"></div>';
    elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current);
    elements.sourceFile.textContent = sourceFileLabel(state.current);
    prepareCurrentAnalysis(state.current);
  } else {
    populateAnswerData();
    preloadAnswerBoards(state.current);
  }
  refillBoardQueue(pool);
}

function recordResult(result) {
  if (!state.current || (result !== "correct" && result !== "wrong")) return false;

  const total = cachedTotalRecord();
  const representative = total.representatives.get(progressKey(state.current));
  const before = representative ? recordFor(representative) : null;
  const record = recordFor(state.current);
  if (result === "correct") record.correct += 1;
  else record.wrong += 1;
  state.progress[progressKey(state.current)] = record;
  if (state.current.id && state.current.id !== progressKey(state.current)) {
    delete state.progress[state.current.id];
  }
  if (representative) {
    const after = recordFor(representative);
    total.correct += after.correct - before.correct;
    total.wrong += after.wrong - before.wrong;
  }
  saveProgress();

  ensureDailyRecord();
  if (result === "correct") state.daily.correct += 1;
  else state.daily.wrong += 1;
  saveDaily();
  return true;
}

function selectNext() {
  const pool = activePool();
  state.current = queuedNextPosition(pool);
  renderCurrent(pool);
}

function togglePreAnswerPip() {
  if (!state.current || state.answered) return;
  state.pipRevealed = !state.pipRevealed;
  elements.card.classList.toggle("is-pip-revealed", state.pipRevealed);
  elements.board.src = absoluteBoardUrl(state.current, { showPip: state.pipRevealed });
}

function showAnswer() {
  if (!state.current) return;
  if (state.current.analysisPath && !Array.isArray(state.current.candidates)) {
    elements.answerButton.textContent = "LOADING";
    elements.answerButton.disabled = true;
    prepareCurrentAnalysis(state.current, true);
    return;
  }
  state.answered = true;
  state.pipRevealed = false;
  state.selectedCheckerCandidateIndex = null;
  state.selectedCubeCandidateIndex = null;
  elements.card.classList.remove("is-pip-revealed");
  elements.actionAnalysis.scrollTop = 0;
  elements.summaryAnalysis.scrollTop = 0;
  resetSummaryTextScroll();
  elements.card.classList.add("is-answered");
  elements.answerButton.hidden = true;
  elements.judgeButtons.hidden = false;
  elements.board.src = absoluteBoardUrl(state.current, { showPip: true });

  if (state.current.decisionKind === "checker") {
    selectCheckerCandidate(0);
  } else if (state.current.decisionType === "cube") {
    const bestIndex = bestCubeCandidateIndex(state.current);
    if (bestIndex != null) selectCubeCandidate(bestIndex);
  }

  elements.answerPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function judge(result) {
  if (!state.current || !state.answered || judging || !["correct", "wrong"].includes(result)) return;
  const position = state.current;
  const epoch = questionEpoch;
  judging = true;
  elements.correctButton.disabled = true;
  elements.wrongButton.disabled = true;
  try {
    await persistStudyAnswer(position, result);
    if (questionEpoch === epoch && state.current === position) selectNext();
    else {
      updatePositionRecord();
      updateCounts();
      updateTotals();
    }
  } catch (error) {
    console.warn("study answer save failed", error);
    announceStudyStorageFailure();
  } finally {
    judging = false;
    elements.correctButton.disabled = false;
    elements.wrongButton.disabled = false;
  }
}

function kindDisplayLabels(kind) {
  const label = KIND_LABELS[kind] || KIND_LABELS.all;
  return { full: label, short: label };
}

function matchTypeDisplayLabels(matchType) {
  return {
    full: MATCH_TYPE_LABELS[matchType] || "Match Play",
    short: MATCH_TYPE_LABELS[matchType] || "Match Play",
  };
}

function setSelectorLabels(button, labels) {
  if (!button) return;
  const full = button.querySelector(".selector-label-full");
  const short = button.querySelector(".selector-label-short");
  if (full) full.textContent = labels.full;
  if (short) short.textContent = labels.short;
}

function syncKindButtons() {
  setSelectorLabels(elements.kindSelector, kindDisplayLabels(state.currentKind));

  if (elements.kindSelector) {
    elements.kindSelector.disabled = false;
    elements.kindSelector.setAttribute(
      "aria-label",
      `Decision type: ${KIND_LABELS[state.currentKind]}`,
    );
  }

  // The first selector (Checker / Double / Take) never uses the gold active fill.
  elements.kindSelector?.classList.remove("is-active");
  elements.kindSelectorSlot?.classList.remove("is-disabled");
}

function matchTypeOrderForKind(kind = state.currentKind) {
  return kind === "checker" ? MATCH_TYPE_ORDER : CUBE_MATCH_TYPE_ORDER;
}

function normalizeMatchTypeForKind(kind, matchType) {
  return matchTypeOrderForKind(kind).includes(matchType) ? matchType : "all";
}

function resetCurrentSelection() {
  state.current = null;
  resetBoardQueue();
}

function setKind(kind) {
  if (!KIND_ORDER.includes(kind)) return;
  state.currentKind = kind;
  state.matchType = normalizeMatchTypeForKind(kind, state.matchType);
  resetCurrentSelection();
  syncKindButtons();
  syncMatchTypeButtons();
  saveSettings();
  renderCurrent();
}

function syncMatchTypeButtons() {
  setSelectorLabels(elements.matchSelector, matchTypeDisplayLabels(state.matchType));
  if (elements.matchSelector) {
    // The second selector (ALL / Match Play / Unlimited / DMP) also stays visually neutral.
    elements.matchSelector.classList.remove("is-active");
    elements.matchSelector.setAttribute("aria-label", `Match type: ${MATCH_TYPE_LABELS[state.matchType]}`);
  }
}

function setMatchType(matchType) {
  if (!matchTypeOrderForKind().includes(matchType)) return;
  state.matchType = matchType;

  resetCurrentSelection();
  syncMatchTypeButtons();
  syncKindButtons();
  saveSettings();
  renderCurrent();
}

function cycleOptionValue(order, current, delta) {
  const currentIndex = Math.max(0, order.indexOf(current));
  const nextIndex = (currentIndex + Number(delta) + order.length) % order.length;
  return order[nextIndex];
}

function cycleKind(delta) {
  setKind(cycleOptionValue(KIND_ORDER, state.currentKind, delta));
}

function cycleMatchType(delta) {
  const order = matchTypeOrderForKind();
  setMatchType(cycleOptionValue(order, state.matchType, delta));
}

function cycleSelector(selector, delta) {
  if (selector === "kind") cycleKind(delta);
  if (selector === "match") cycleMatchType(delta);
}

function updateSortModalCounts() {
  if (elements.sortAllCount) elements.sortAllCount.textContent = String(state.positions.length);
}

function sortModeButtonLabel(mode, active = mode === state.sortMode) {
  if (mode === "random") return "Random";
  const prefix = mode === "filename" ? "Filename" : "Date Added";
  const direction = active ? state.sortDirection : "desc";
  return `${prefix} ${direction === "asc" ? "↑" : "↓"}`;
}

function syncSortModeButtons() {
  elements.sortModeButtons.forEach((button) => {
    const mode = button.dataset.sortMode;
    const active = mode === state.sortMode;
    const label = sortModeButtonLabel(mode, active);
    button.textContent = label;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("aria-label", `${label}${active ? ": selected" : ""}`);
  });
}

function setSortMode(mode) {
  if (!SORT_MODE_ORDER.includes(mode)) {
    syncSortModeButtons();
    return;
  }

  if (mode === state.sortMode) {
    if (mode === "random") {
      syncSortModeButtons();
      return;
    }
    state.sortDirection = state.sortDirection === "desc" ? "asc" : "desc";
  } else {
    state.sortMode = mode;
    state.sortDirection = "desc";
  }

  resetCurrentSelection();
  syncSortModeButtons();
  saveSettings();
  renderCurrent();
}

function normalizeErrorThreshold(value) {
  const threshold = Number(value);
  return ERROR_THRESHOLDS.includes(threshold) ? threshold : DEFAULT_ERROR_THRESHOLD;
}

function syncErrorThresholdButtons() {
  elements.errorThresholdButtons.forEach((button) => {
    const active = Number(button.dataset.errorThreshold) === state.errorThreshold;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function setErrorThreshold(value) {
  const threshold = normalizeErrorThreshold(value);
  if (threshold === state.errorThreshold) return;
  state.errorThreshold = threshold;
  resetCurrentSelection();
  syncErrorThresholdButtons();
  saveSettings();
  renderCurrent();
}

function syncGamePhaseButtons() {
  elements.gamePhaseButtons.forEach(button => {
    const active = state.gamePhaseFilters.includes(button.dataset.gamePhase);
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function toggleGamePhase(tag) {
  if (!GAME_PHASES.includes(tag)) return;
  state.gamePhaseFilters = normalizeGamePhaseFilters(state.gamePhaseFilters.includes(tag)
    ? state.gamePhaseFilters.filter(item => item !== tag)
    : [...state.gamePhaseFilters, tag]);
  resetCurrentSelection();
  syncGamePhaseButtons();
  saveSettings();
  renderCurrent();
}

function syncFilterButtons() {
  updateSortModalCounts();
  elements.filterButtons.forEach((button) => {
    const filter = button.dataset.filter;
    const active = Boolean(state.filters[filter]);
    const activeLabel = FILTER_LABELS[filter] || FILTER_LABELS.new;
    const label = button.querySelector(".filter-label");
    if (label) label.textContent = activeLabel;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("aria-label", `${activeLabel} filter: ${active ? "on" : "off"}`);
  });
}

function toggleFilter(filter) {
  if (!(filter in state.filters)) return;
  state.filters[filter] = !state.filters[filter];
  // Review and Unanswered have disjoint record conditions.
  if (state.filters[filter] && filter === "task") state.filters.unanswered = false;
  if (state.filters[filter] && filter === "unanswered") state.filters.task = false;
  resetCurrentSelection();
  syncFilterButtons();
  saveSettings();
  renderCurrent();
}

function folderFilterDisplayLabel(filter) {
  if (!filter) return "ALL";
  if (filter === ROOT_FOLDER_FILTER) return "Unfiled";
  const parts = String(filter).split("/");
  return parts[parts.length - 1] || filter;
}

function sortSectionSummaryValues() {
  const progress = ["task", "unanswered", "new"].filter(key => state.filters[key])
    .map(key => FILTER_LABELS[key]);
  const order = sortModeButtonLabel(state.sortMode);
  return {
    order,
    progress: progress.length ? progress.join(" / ") : "None",
    error: `Error ≥ ${state.errorThreshold}`,
    phase: state.gamePhaseFilters.length ? `${state.gamePhaseFilters.length} selected` : "None",
    folder: state.folderFilters.length ? `${state.folderFilters.length} selected` : "None",
  };
}

function syncSortSectionSummaries() {
  const values = sortSectionSummaryValues();
  Object.entries(values).forEach(([key, value]) => {
    const element = elements.sortSectionValues[key];
    if (element) element.textContent = value;
  });
}

function collapseSortSections() {
  elements.sortSections.forEach(section => { section.open = false; });
  if (elements.sortPanel) elements.sortPanel.scrollTop = 0;
}

function renderFolderModal() {
  if (!elements.folderModalList) return;

  updateSortModalCounts();
  syncSortModeButtons();
  syncErrorThresholdButtons();
  syncGamePhaseButtons();
  syncSortSectionSummaries();
  const { filters, counts } = folderFilterCatalog();
  elements.folderModalList.innerHTML = filters.map((filter) => {
    const selected = state.folderFilters.includes(filter);
    const depth = filter === ROOT_FOLDER_FILTER ? 0 : Math.max(0, filter.split("/").length - 1);
    const fullLabel = filter === ROOT_FOLDER_FILTER ? "Unfiled" : filter;
    const label = folderFilterDisplayLabel(filter);
    return `
      <button type="button" class="folder-option ${selected ? "is-selected" : ""}"
        data-folder-filter="${escapeHTML(filter)}" role="option" aria-selected="${selected}"
        title="${escapeHTML(fullLabel)}" style="--folder-depth:${depth}">
        <span class="folder-option-mark" aria-hidden="true">${selected ? "✓" : ""}</span>
        <span class="folder-option-label">${escapeHTML(label)}</span>
        <span class="folder-option-count">${counts.get(filter) || 0}</span>
      </button>`;
  }).join("");
}

function positionFolderModalBelowMenu() {
  if (!elements.folderModal || !elements.sortButton) return;
  const menuBar = elements.sortButton.closest?.(".menu-bar");
  const menuRect = menuBar?.getBoundingClientRect?.();
  if (!menuRect) return;

  const top = Math.max(0, Math.round(menuRect.bottom));
  elements.folderModal.style.setProperty("--folder-modal-top", `${top}px`);

  if (window.matchMedia(DESKTOP_MEDIA_QUERY).matches) {
    const answerColumn = document.querySelector(".answer-column");
    const answerRect = answerColumn?.getBoundingClientRect?.();
    if (answerRect) {
      elements.folderModal.style.setProperty("--folder-modal-left", `${Math.round(answerRect.left)}px`);
      elements.folderModal.style.setProperty("--folder-modal-width", `${Math.round(answerRect.width)}px`);
    }
  } else {
    elements.folderModal.style.removeProperty("--folder-modal-left");
    elements.folderModal.style.removeProperty("--folder-modal-width");
  }
}

function setFolderModalOpenState(open) {
  elements.sortButton?.classList.toggle("is-open", open);
  elements.sortButton?.setAttribute("aria-expanded", String(open));
  elements.sortButton?.setAttribute("aria-label", open ? "Close sort and filter menu" : "Open sort and filter menu");
}

function openFolderModal() {
  if (!elements.folderModal) return;
  collapseSortSections();
  renderFolderModal();
  positionFolderModalBelowMenu();
  elements.folderModal.hidden = false;
  document.body.classList.add("folder-modal-open");
  setFolderModalOpenState(true);
  window.setTimeout(() => {
    if (!elements.folderModal.hidden) elements.sortSections[0]?.querySelector("summary")?.focus?.({ preventScroll: true });
  }, 0);
}

function closeFolderModal() {
  if (!elements.folderModal || elements.folderModal.hidden) return;
  elements.folderModal.hidden = true;
  document.body.classList.remove("folder-modal-open");
  setFolderModalOpenState(false);
  elements.sortButton?.focus?.({ preventScroll: true });
}

function toggleFolderModal() {
  if (!elements.folderModal || elements.folderModal.hidden) openFolderModal();
  else closeFolderModal();
}

function setFolderFilter(filter) {
  const requested = String(filter || "");
  const available = availableFolderFilters();
  if (!requested || !available.includes(requested)) return;

  const selected = new Set(state.folderFilters);
  if (selected.has(requested)) selected.delete(requested);
  else selected.add(requested);
  state.folderFilters = available.filter((value) => selected.has(value));

  resetCurrentSelection();
  saveSettings();
  renderCurrent();
  renderFolderModal();
}

function installSmartphoneZoomGuard() {
  const smartphone = window.matchMedia(SMARTPHONE_MEDIA_QUERY);
  const preventGesture = (event) => {
    if (smartphone.matches) event.preventDefault();
  };

  ["gesturestart", "gesturechange", "gestureend", "dblclick"].forEach((type) => {
    document.addEventListener(type, preventGesture, { passive: false });
  });

  document.addEventListener("touchmove", (event) => {
    if (smartphone.matches && event.touches.length > 1) event.preventDefault();
  }, { passive: false });

  let lastTouchEnd = 0;
  let lastTouchTarget = null;
  document.addEventListener("touchend", (event) => {
    if (!smartphone.matches) return;

    const now = Date.now();
    const sameTarget = event.target === lastTouchTarget;
    if (sameTarget && now - lastTouchEnd < DOUBLE_TAP_GUARD_MS) {
      event.preventDefault();
    }
    lastTouchEnd = now;
    lastTouchTarget = event.target;
  }, { passive: false });
}

function installEvents() {
  const smartphone = window.matchMedia(SMARTPHONE_MEDIA_QUERY);

  elements.sortButton?.addEventListener("click", toggleFolderModal);
  elements.sortModeButtons.forEach((button) => {
    button.addEventListener("click", () => setSortMode(button.dataset.sortMode));
  });
  elements.errorThresholdButtons.forEach((button) => {
    button.addEventListener("click", () => setErrorThreshold(button.dataset.errorThreshold));
  });
  elements.gamePhaseButtons.forEach(button => {
    button.addEventListener("click", () => toggleGamePhase(button.dataset.gamePhase));
  });
  elements.folderModalList?.addEventListener("click", (event) => {
    const option = event.target.closest?.("[data-folder-filter]");
    if (!option) return;
    setFolderFilter(option.dataset.folderFilter || "");
  });
  window.addEventListener("resize", () => {
    if (elements.folderModal && !elements.folderModal.hidden) positionFolderModalBelowMenu();
  });

  elements.kindSelector.addEventListener("click", () => cycleKind(1));
  elements.matchSelector.addEventListener("click", () => cycleMatchType(1));

  elements.filterButtons.forEach((button) => {
    button.addEventListener("click", () => toggleFilter(button.dataset.filter));
  });

  const installSelectorSwipe = (slot, selector) => {
    let startPoint = null;

    slot.addEventListener("touchstart", (event) => {
      if (!smartphone.matches || event.touches.length !== 1) return;
      const touch = event.touches[0];
      startPoint = { x: touch.clientX, y: touch.clientY };
    }, { passive: true });

    slot.addEventListener("touchend", (event) => {
      if (!startPoint || !smartphone.matches) {
        startPoint = null;
        return;
      }

      const touch = event.changedTouches?.[0];
      if (!touch) {
        startPoint = null;
        return;
      }

      const dx = touch.clientX - startPoint.x;
      const dy = touch.clientY - startPoint.y;
      startPoint = null;

      if (Math.abs(dy) < SELECTOR_SWIPE_THRESHOLD_PX || Math.abs(dy) <= Math.abs(dx)) return;
      cycleSelector(selector, dy < 0 ? 1 : -1);
    }, { passive: true });
  };

  installSelectorSwipe(elements.kindSelectorSlot, "kind");
  installSelectorSwipe(elements.matchSelectorSlot, "match");

  elements.answerButton.addEventListener("click", showAnswer);
  elements.correctButton.addEventListener("click", () => judge("correct"));
  elements.wrongButton.addEventListener("click", () => judge("wrong"));
  elements.nextButton.addEventListener("click", selectNext);
  elements.summaryAnalysis.addEventListener("click", togglePreAnswerPip);
  elements.actionAnalysis.addEventListener("click", handleCheckerCandidateInteraction);
  elements.actionAnalysis.addEventListener("keydown", handleCheckerCandidateInteraction);
  elements.actionAnalysis.addEventListener("click", handleCubeCandidateInteraction);
  elements.actionAnalysis.addEventListener("keydown", handleCubeCandidateInteraction);
}

const analysisCache = new Map();
let answerRequestedFor = null;

async function fetchJSON(url, cache = "no-cache") {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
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
    && Object.keys(chunk).length <= 24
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
    const chunk = await fetchWithCacheFallback(new URL(path, POSITIONS_ROOT).href, "force-cache");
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
  if (!/^data\/analysis\/(checker|double|take)-[0-9a-f]{32}\.json$/.test(path)) {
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
        || !/^data\/analysis\/(checker|double|take)-[0-9a-f]{32}\.json$/.test(position.analysisPath)) {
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
    const raw = await fetchWithCacheFallback(INDEX_URL);
    const payload = validatePositionVersion(decodeQuestionIndex(raw), expectedVersion);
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
  const availableFolders = new Set(availableFolderFilters());
  const validFolderFilters = state.folderFilters.filter((filter) => availableFolders.has(filter));
  if (validFolderFilters.length !== state.folderFilters.length) {
    state.folderFilters = validFolderFilters;
    saveSettings();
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
        && positionMatchesActiveFilters(replacement, state.currentKind)) {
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

async function start() {
  // Start the network request alongside browser storage reads.
  const initialData = fetchPositionsPayload().then(
    payload => ({ payload }), error => ({ error }),
  );
  const [progress, daily, settings] = await Promise.all([
    loadProgress(),
    loadDaily(),
    loadLocalOrBackupObject(SETTINGS_KEY),
  ]);
  state.progress = progress;
  state.daily = daily;
  // Seed a first-use daily record only after the position dataset is present.
  if (KIND_ORDER.includes(settings.kind)) state.currentKind = settings.kind;
  if (MATCH_TYPE_ORDER.includes(settings.matchType)) state.matchType = settings.matchType;
  state.matchType = normalizeMatchTypeForKind(state.currentKind, state.matchType);
  if (SORT_MODE_ORDER.includes(settings.sortMode)) state.sortMode = settings.sortMode;
  if (SORT_DIRECTION_ORDER.includes(settings.sortDirection)) state.sortDirection = settings.sortDirection;
  state.errorThreshold = normalizeErrorThreshold(settings.errorThreshold);
  state.gamePhaseFilters = normalizeGamePhaseFilters(settings.gamePhaseFilters);
  if (Number(settings.filterModeVersion) >= 2) {
    state.filters.task = Boolean(settings.taskOnly ?? settings.challengeOnly ?? false);
    state.filters.unanswered = !state.filters.task && Boolean(settings.unansweredOnly ?? false);
    state.filters.new = Boolean(settings.newOnly ?? false);
    if (Array.isArray(settings.sourceFolders)) {
      state.folderFilters = normalizedFolderFilters(settings.sourceFolders);
    } else if (typeof settings.sourceFolder === "string" && settings.sourceFolder) {
      state.folderFilters = [settings.sourceFolder];
    } else {
      state.folderFilters = [];
    }
  } else {
    state.filters.task = false;
    state.filters.unanswered = false;
    state.filters.new = false;
  }
  syncKindButtons();
  syncMatchTypeButtons();
  syncSortModeButtons();
  syncErrorThresholdButtons();
  syncGamePhaseButtons();
  syncFilterButtons();
  installSmartphoneZoomGuard();
  installEvents();
  scheduleDailyReset();

  try {
    const result = await initialData;
    if (result.error) throw result.error;
    await syncPositions({ initial: true, payload: result.payload });
  } catch (error) {
    console.error(error);
    elements.card.hidden = true;
    elements.empty.hidden = false;
    elements.empty.innerHTML = "<strong>Unable to load position data.</strong><span>Please try again later or check the Position Drill deployment status.</span>";
    scheduleRefreshRecovery();
  }

  window.setInterval(refreshPositionsSilently, SYNC_INTERVAL_MS);
  window.addEventListener("online", () => {
    resetRefreshRecovery();
    refreshPositionsSilently();
    if (elements.board.dataset.failedUrl && state.current) {
      elements.board.src = elements.board.dataset.failedUrl;
      delete elements.board.dataset.failedUrl;
    }
    if (state.current?.analysisPath && !Array.isArray(state.current.candidates)) {
      prepareCurrentAnalysis(state.current);
    }
  });
  elements.board.addEventListener("error", () => {
    if (!state.current || !elements.board.src) return;
    const url = new URL(elements.board.src);
    if (url.searchParams.has("retry")) {
      url.searchParams.delete("retry");
      elements.board.dataset.failedUrl = url.href;
      return;
    }
    url.searchParams.set("retry", "1");
    elements.board.src = url.href;
  });
  elements.board.addEventListener("load", () => { delete elements.board.dataset.failedUrl; });
  window.addEventListener("storage", event => {
    if ([STORAGE_KEY, DAILY_STORAGE_KEY].includes(event.key)) synchronizeStudyStorage();
    if (event.key === INDEX_CACHE_MARKER && !document.hidden) refreshPositionsSilently();
  });
  window.addEventListener("pagehide", () => {
    // Every answer is already committed. Never overwrite another tab's newer
    // record with a stale page snapshot on unload.
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;

    synchronizeStudyStorage();
    if (ensureDailyRecord()) updateToday();
    scheduleDailyReset();
    refreshPositionsSilently();
  });
}

start();
