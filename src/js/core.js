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
const RECOVERY_DELAYS = Object.freeze([15000, 30000, 60000]);
const DB_OPEN_TIMEOUT_MS = 2000;
const FETCH_TIMEOUT_MS = 12000;
const MAX_COMPAT_ANALYSIS_CHUNK_SIZE = 24;
const ANALYSIS_PATH_PATTERN = /^data\/analysis\/(checker|double|take)-[0-9a-f]{32}\.json$/;
const CONTENT_BOARD_PATH_PATTERN = /\/[0-9a-f]{32}\.svg$/;
const MANIFEST_URL = `${POSITIONS_ROOT}data/manifest.json`;
const ANALYSIS_CACHE_LIMIT = 16;
const MOBILE_ANALYSIS_CACHE_LIMIT = 6;
const STORAGE_KEY = "yanagi-backgammon-quiz-progress-v1";
const SETTINGS_KEY = "yanagi-backgammon-quiz-settings-v1";
const FILTER_MODE_VERSION = 6;
const ROOT_FOLDER_FILTER = "__root__";
const DAILY_STORAGE_KEY = "yanagi-backgammon-quiz-daily-v1";
const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const RESUME_REFRESH_MIN_MS = 60000;
const BOARD_PRELOAD_COUNT = 3;
const BOARD_PRELOAD_CACHE_LIMIT = 12;
const MOBILE_BOARD_CACHE_LIMIT = 4;
const NETWORK_PRESSURE_MS = 90000;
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
  notYetCorrect: "Not Yet Correct",
  new: "New",
};

const KIND_ORDER = ["checker", "double", "take"];
const MATCH_TYPE_ORDER = ["all", "point", "dmp", "unlimited"];
const CUBE_MATCH_TYPE_ORDER = ["all", "point", "unlimited"];
const SORT_MODE_ORDER = ["random", "filename", "added", "similar"];
const SORT_DIRECTION_ORDER = ["desc", "asc"];
const ERROR_THRESHOLDS = [20, 50, 100];
const DEFAULT_ERROR_THRESHOLD = 50;
// User-facing primary types are mutually exclusive. The historical feature
// tags remain independent for Similar and diagnostic comparisons.
const GAME_PHASES = Object.freeze(["opening","race","bearoff","holding","backgame","prime","blitz","late-contact","general-contact"]);
const POSITION_FEATURE_TAGS = Object.freeze(["opening","race","bearoff","holding","backgame","prime","blitz","closeout","late-contact"]);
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
  filters: { task: false, unanswered: false, notYetCorrect: false, new: false },
  folderFilters: [],
  sortMode: "random",
  sortDirection: "desc",
  similarAnchorId: "",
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
  emptyFilterRecovery: document.getElementById("empty-filter-recovery"),
  resetDrillFilters: document.getElementById("reset-drill-filters"),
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

