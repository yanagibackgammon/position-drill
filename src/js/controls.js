// Selectors, sort menu and browser events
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

// Explicit recovery from an empty filtered pool; never clear study records.
function resetDrillFilters() {
  state.matchType = "all";
  state.filters = {task:false, unanswered:false, notYetCorrect:false, new:false};
  state.folderFilters = [];
  state.gamePhaseFilters = [];
  state.errorThreshold = Math.min(...ERROR_THRESHOLDS);
  state.sortMode = "random";
  state.sortDirection = "desc";
  state.similarAnchorId = "";
  resetCurrentSelection();
  syncMatchTypeButtons();
  syncSortModeButtons();
  syncErrorThresholdButtons();
  syncGamePhaseButtons();
  syncFilterButtons();
  saveSettings();
  renderCurrent();
  if (!state.current) void refreshPositionsSilently();
}

function setKind(kind) {
  if (!KIND_ORDER.includes(kind)) return;
  if (kind !== state.currentKind && state.sortMode === "similar") state.similarAnchorId = "";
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
  if (mode === "similar") return "Similar";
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

  if (mode === "similar") {
    if (state.current && similarityFeatures(state.current)) state.similarAnchorId = state.current.id;
    state.sortMode = "similar";
    state.sortDirection = "desc";
    resetCurrentSelection();
    syncSortModeButtons();
    saveSettings();
    renderCurrent();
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
    state.similarAnchorId = "";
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
  // Choose one record-based status; New remains an independent filter.
  const recordFilters = ["task", "unanswered", "notYetCorrect"];
  if (state.filters[filter] && recordFilters.includes(filter)) {
    for (const key of recordFilters) if (key !== filter) state.filters[key] = false;
  }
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
  const progress = ["unanswered", "notYetCorrect", "task", "new"].filter(key => state.filters[key])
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
  const previousFocus = document.activeElement?.dataset?.folderFilter;
  elements.folderModalList.innerHTML = filters.map((filter) => {
    const selected = state.folderFilters.includes(filter);
    const depth = filter === ROOT_FOLDER_FILTER ? 0 : Math.max(0, filter.split("/").length - 1);
    const fullLabel = filter === ROOT_FOLDER_FILTER ? "Unfiled" : filter;
    const label = folderFilterDisplayLabel(filter);
    return `
      <button type="button" class="folder-option ${selected ? "is-selected" : ""}"
        data-folder-filter="${escapeHTML(filter)}" aria-pressed="${selected}"
        title="${escapeHTML(fullLabel)}" aria-label="${escapeHTML(fullLabel)}, ${counts.get(filter) || 0} positions" style="--folder-depth:${depth}">
        <span class="folder-option-mark" aria-hidden="true">${selected ? "✓" : ""}</span>
        <span class="folder-option-label">${escapeHTML(label)}</span>
        <span class="folder-option-count">${counts.get(filter) || 0}</span>
      </button>`;
  }).join("");
  if (previousFocus != null) {
    [...elements.folderModalList.querySelectorAll("[data-folder-filter]")]
      .find(button => button.dataset.folderFilter === previousFocus)?.focus?.({ preventScroll: true });
  }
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
  if(cloudEnabled)void cloudShowGoogle();
  window.setTimeout(() => {
    if (!elements.folderModal.hidden) elements.sortSections[0]?.querySelector("summary")?.focus?.({ preventScroll: true });
  }, 0);
}

function closeFolderModal() {
  if (!elements.folderModal || elements.folderModal.hidden) return;
  elements.folderModal.hidden = true;
  cloudCancelDelete();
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

function keyboardAction(event) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return null;
  const key = String(event.key || "").toLowerCase();
  if (key === "escape" && !elements.folderModal.hidden) return "closeFilters";
  if (event.target?.closest?.("button, a, input, textarea, select, summary, [role=button], [contenteditable=true]")) return null;
  if (!elements.folderModal.hidden) return key === "f" ? "closeFilters" : null;
  if (key === "f") return "filters";
  if (!state.current || elements.card.hidden || judging) return null;
  if (key === "n" || key === "arrowright") return "skip";
  if (key === "p" && !state.answered) return "pip";
  if (!state.answered && (key === "enter" || key === " ")) return "check";
  if (state.answered && (key === "1" || key === "c")) return "correct";
  if (state.answered && (key === "2" || key === "w")) return "wrong";
  return null;
}

function handleDrillKeyboard(event) {
  const action = keyboardAction(event);
  if (!action) return;
  event.preventDefault();
  if (action === "closeFilters") closeFolderModal();
  else if (action === "filters") openFolderModal();
  else if (action === "skip") selectNext();
  else if (action === "pip") togglePreAnswerPip();
  else if (action === "check" && !elements.answerButton.disabled) showAnswer();
  else if (action === "correct" || action === "wrong") judge(action);
}

function installEvents() {
  const smartphone = window.matchMedia(SMARTPHONE_MEDIA_QUERY);

  elements.sortButton?.addEventListener("click", toggleFolderModal);
  elements.resetDrillFilters?.addEventListener("click", resetDrillFilters);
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

  const swipeSuppressUntil = { kind: 0, match: 0 };
  elements.kindSelector.addEventListener("click", () => {
    if (Date.now() >= swipeSuppressUntil.kind) cycleKind(1);
  });
  elements.matchSelector.addEventListener("click", () => {
    if (Date.now() >= swipeSuppressUntil.match) cycleMatchType(1);
  });
  document.addEventListener("keydown", handleDrillKeyboard);
  for (const [button, selector] of [[elements.kindSelector, "kind"], [elements.matchSelector, "match"]]) {
    button.addEventListener("keydown", event => {
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key) || event.repeat) return;
      event.preventDefault();
      cycleSelector(selector, ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1);
    });
  }

  elements.filterButtons.forEach((button) => {
    button.addEventListener("click", () => toggleFilter(button.dataset.filter));
  });

  const installSelectorSwipe = (slot, selector) => {
    let startPoint = null;

    slot.addEventListener("touchstart", (event) => {
      startPoint = null;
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
      swipeSuppressUntil[selector] = Date.now() + DOUBLE_TAP_GUARD_MS;
      if (event.cancelable) event.preventDefault();
      cycleSelector(selector, dy < 0 ? 1 : -1);
    }, { passive: false });
    slot.addEventListener("touchcancel", () => { startPoint = null; }, { passive: true });
  };

  installSelectorSwipe(elements.kindSelectorSlot, "kind");
  installSelectorSwipe(elements.matchSelectorSlot, "match");

  elements.answerButton.addEventListener("click", showAnswer);
  elements.correctButton.addEventListener("click", () => judge("correct"));
  elements.wrongButton.addEventListener("click", () => judge("wrong"));
  elements.nextButton.addEventListener("click", selectNext);
  elements.summaryAnalysis.addEventListener("click", togglePreAnswerPip);
  elements.summaryAnalysis.addEventListener("keydown", event => {
    if (event.target !== elements.summaryAnalysis || state.answered || !["Enter", " "].includes(event.key) || event.repeat) return;
    event.preventDefault();
    togglePreAnswerPip();
  });
  elements.actionAnalysis.addEventListener("click", handleCheckerCandidateInteraction);
  elements.actionAnalysis.addEventListener("keydown", handleCheckerCandidateInteraction);
  elements.actionAnalysis.addEventListener("click", handleCubeCandidateInteraction);
  elements.actionAnalysis.addEventListener("keydown", handleCubeCandidateInteraction);
}

