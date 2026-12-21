// Study totals and daily counters
let totalCache = null;

function calculateTotalRecord() {
  let correct = 0, wrong = 0;
  const counted = new Set();
  for (const position of state.positions) {
    const key = progressKey(position);
    if (!key || counted.has(key)) continue;
    counted.add(key);
    const record = recordFor(position);
    correct += record.correct;
    wrong += record.wrong;
  }
  return { correct, wrong };
}

function cachedTotalRecord() {
  if (!totalCache || totalCache.positions !== state.positions || totalCache.progress !== state.progress) {
    totalCache = { positions: state.positions, progress: state.progress, ...calculateTotalRecord() };
  }
  return totalCache;
}

function totalRecord() {
  return calculateTotalRecord();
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
  if (cloudAccount) return;
  const snapshot = mergeDaily(state.daily, loadJSON(DAILY_STORAGE_KEY, null));
  saveLocalJSON(DAILY_STORAGE_KEY, snapshot);
  mirrorLocalDB(DAILY_STORAGE_KEY, snapshot);
}

function ensureDailyRecord({ seedFromTotal = false } = {}) {
  const day = quizDayKey();
  if (state.daily?.day === day) return false;
  if (cloudAccount) { state.daily = cloudDailyRecord(); return true; }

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
  // condition has been applied: kind, match type, Review/Unanswered/Not Yet Correct/New, error, game phase and source folder.
  const filteredCount = pool.length;
  if (elements.positionCount && elements.positionCount.textContent !== String(filteredCount)) {
    elements.positionCount.textContent = String(filteredCount);
  }
}

