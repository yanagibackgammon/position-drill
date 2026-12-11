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

