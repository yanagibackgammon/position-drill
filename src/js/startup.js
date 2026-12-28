// Application startup and lifecycle
async function start() {
  // Never let a restored account's first answer land in guest history.
  if(cloudLoadSession())cloudSwitching=true;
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
  if (state.sortMode === "similar" && typeof settings.similarAnchorId === "string") state.similarAnchorId = settings.similarAnchorId;
  state.errorThreshold = normalizeErrorThreshold(settings.errorThreshold);
  state.gamePhaseFilters = normalizeGamePhaseFilters(settings.gamePhaseFilters);
  if (Number(settings.filterModeVersion) >= 2) {
    state.filters.task = Boolean(settings.taskOnly ?? settings.challengeOnly ?? false);
    state.filters.unanswered = !state.filters.task && Boolean(settings.unansweredOnly ?? false);
    state.filters.notYetCorrect = !state.filters.task && !state.filters.unanswered && Boolean(settings.notYetCorrectOnly ?? false);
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
    state.filters.notYetCorrect = false;
    state.filters.new = false;
  }
  // Migrate only the sort/filter preferences, never study history. Persist
  // a formerly selected Closeout as Blitz so a reload cannot lose it.
  if (Array.isArray(settings.gamePhaseFilters) && settings.gamePhaseFilters.includes("closeout")) saveSettings();
  syncKindButtons();
  syncMatchTypeButtons();
  syncSortModeButtons();
  syncErrorThresholdButtons();
  syncGamePhaseButtons();
  syncFilterButtons();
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
    elements.empty.innerHTML = "<strong>Unable to load position data.</strong><span>Check your connection and try again. Position Drill will retry automatically.</span>";
    announceDrill("Unable to load positions. Retrying automatically.");
    scheduleRefreshRecovery();
  }

  await initCloudStudy();
  window.setInterval(() => { if (!document.hidden) refreshPositionsSilently(); }, SYNC_INTERVAL_MS);
  window.navigator?.connection?.addEventListener?.("change", () => {
    if (networkConstrained()) suspendSpeculativePreloads();
    if (!document.hidden && state.current) refillBoardQueue();
  });
  window.addEventListener("offline", suspendSpeculativePreloads);
  window.addEventListener("pagehide", () => { suspendSpeculativePreloads(); suspendRefreshRecovery(); });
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
    if (event.key === INDEX_CACHE_MARKER && !document.hidden) {
      const marker = loadJSON(INDEX_CACHE_MARKER, null);
      if (marker?.version !== state.dataVersion) refreshPositionsIfDue();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { suspendSpeculativePreloads(); suspendRefreshRecovery(); return; }

    synchronizeStudyStorage();
    if (ensureDailyRecord()) updateToday();
    scheduleDailyReset();
    refreshPositionsIfDue();
    if (state.current) refillBoardQueue();
  });
}
