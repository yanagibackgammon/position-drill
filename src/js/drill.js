// Question display, candidate selection and judging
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

function describeBoard(position, candidate = null) {
  const points = candidate?.positionAfter || (position?.decisionKind === "take" && Array.isArray(position.quizPosition)
    ? position.quizPosition : position?.position);
  if (!Array.isArray(points) || points.length !== 26) return "";
  const sides = [1, -1].map(sign => {
    const occupied = [];
    let count = 0;
    for (let p=1; p<=24; p++) {
      const n = Math.max(0, sign * Number(points[sign === 1 ? p : 25-p] || 0));
      if (n) { occupied.push(`point ${p}: ${n}`); count += n; }
    }
    const bar = Math.max(0, sign * Number(points[sign === 1 ? 25 : 0] || 0));
    count += bar;
    return `${sign === 1 ? "Black" : "White"}: ${occupied.join(", ") || "no checkers on points"}; bar ${bar}; borne off ${Math.max(0, 15-count)}.`;
  });
  const turn = position.decisionKind === "take" ? "White on roll; Black to respond." : "Black on roll.";
  const dice = Array.isArray(position.diceValues) && position.diceValues.length === 2
    ? ` Dice ${position.diceValues.join(" and ")}.` : "";
  const owner = position.cubeOwner === "center" ? " centered"
    : position.cubeOwner === "onRoll" ? (position.decisionKind === "take" ? ", White owns it" : ", Black owns it")
    : position.cubeOwner === "opponent" ? (position.decisionKind === "take" ? ", Black owns it" : ", White owns it") : "";
  const cube = position.isCrawford ? " Crawford game." : ` Cube ${position.cubeValue ?? 1}${owner}.`;
  const length = Number(position.matchLength);
  const score = length > 0 && length < 99999
    ? ` ${length}-point match. Black score ${position.decisionKind === "take" ? position.quizPlayerScore : position.playerScore}, White score ${position.decisionKind === "take" ? position.quizOpponentScore : position.opponentScore}.` : " Unlimited play.";
  return `${turn}${dice}${cube}${score} ${sides.join(" ")}`;
}

function setBoardDescription(position, candidate = null) {
  const node = document.getElementById("board-description");
  if (node) node.textContent = describeBoard(position, candidate);
}

function announceDrill(message) {
  const node = document.getElementById("drill-status");
  if (node) node.textContent = message;
}

function syncAnswerAccessibility() {
  elements.actionAnalysis.setAttribute("aria-hidden", String(!state.answered));
  elements.actionAnalysis.querySelectorAll("[data-checker-candidate-index], [data-cube-candidate-index]").forEach(row => {
    const checker = row.dataset.checkerCandidateIndex != null;
    const index = Number(checker ? row.dataset.checkerCandidateIndex : row.dataset.cubeCandidateIndex);
    const selected = index === (checker ? state.selectedCheckerCandidateIndex : state.selectedCubeCandidateIndex);
    row.setAttribute("tabindex", state.answered ? "0" : "-1");
    row.setAttribute("aria-pressed", String(selected));
  });
  elements.summaryAnalysis.setAttribute("aria-label", state.answered
    ? "Game information and win probabilities" : "Game information; pip counts can be toggled");
  elements.summaryAnalysis.setAttribute("tabindex", "0");
  elements.summaryAnalysis.setAttribute("aria-keyshortcuts", "P");
}

function populateAnswerData() {
  if (!state.current) return;
  elements.actionAnalysis.innerHTML = actionAnalysisHTML(state.current);
  elements.summaryAnalysis.innerHTML = summaryAnalysisHTML(state.current);
  elements.sourceFile.textContent = sourceFileLabel(state.current);
  syncAnswerAccessibility();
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
    setBoardDescription(state.current);
    syncAnswerAccessibility();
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
    const description = document.getElementById("board-description");
    if (description) description.textContent = `Candidate result: ${candidate.action || "checker play"}. Black pip count ${candidate.pipBlack ?? "unavailable"}; White pip count ${candidate.pipWhite ?? "unavailable"}.`;
  } else {
    elements.board.src = absoluteBoardUrl(state.current, { showPip: true });
    setBoardDescription(state.current);
  }
  syncAnswerAccessibility();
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
    syncAnswerAccessibility();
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
  syncAnswerAccessibility();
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
  suspendSpeculativePreloads();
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
  elements.emptyFilterRecovery.hidden = false;

  elements.board.alt = "No matching positions";
  setBoardDescription(null);
  announceDrill("No positions match the current filters.");
  syncAnswerAccessibility();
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


// A restored non-expired session remains usable offline; a signed-out or
// expired account must authenticate before a position can be selected.
function drillAccessAllowed() {
  return !!cloudAccount && !cloudAccount.needsLogin && cloudAccount.expiresAt > Math.floor(Date.now()/1000);
}

function renderLoginRequired() {
  renderEmptyDrillState();
  elements.card.classList.add("is-login-required");
  elements.emptyFilterRecovery.hidden = true;
  document.getElementById("board-login").hidden = false;
  elements.board.hidden = true;
  elements.board.removeAttribute("src");
  delete elements.board.dataset.failedUrl;
  elements.board.alt = "";
  elements.answerPanel.hidden = true;
  elements.answerPanel.inert = true;
  resetBoardQueue({clearCache:true});
  announceDrill("Sign in with Google to practice.");
}

function renderCurrent(pool = activePool()) {
  updateCounts(pool);
  updateTotals();

  if (!drillAccessAllowed()) { renderLoginRequired(); return; }
  elements.card.classList.remove("is-login-required");
  document.getElementById("board-login").hidden = true;
  elements.board.hidden = false;
  elements.answerPanel.hidden = false;
  elements.answerPanel.inert = false;

  if (!state.current || !pool.some((position) => position.id === state.current.id)) {
    state.current = firstPositionForCurrentSort(pool);
  }

  if (!state.current) {
    renderEmptyDrillState();
    return;
  }

  // Retain only the new current analysis before starting any new work.
  cancelStaleAnalysis(new Set([state.current.analysisPath]));
  elements.card.hidden = false;
  elements.card.classList.remove("is-empty");
  elements.emptyFilterRecovery.hidden = true;
  elements.sourceFile.hidden = false;
  elements.empty.hidden = true;
  elements.board.fetchPriority = "high";
  delete elements.board.dataset.failedUrl;
  const questionUrl = absoluteBoardUrl(state.current);
  if (elements.board.src !== questionUrl) elements.board.src = questionUrl;
  const currentKindLabel = KIND_LABELS[decisionKind(state.current)] || KIND_LABELS[state.currentKind] || "Position";
  elements.board.alt = `${currentKindLabel} quiz position`;
  setBoardDescription(state.current);
  announceDrill(`${currentKindLabel}. ${pool.length} matching positions.`);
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

function selectNext() {
  if (!drillAccessAllowed()) { renderCurrent(); return; }
  const pool = activePool();
  state.current = queuedNextPosition(pool);
  renderCurrent(pool);
}

function togglePreAnswerPip() {
  if (!state.current || state.answered) return;
  state.pipRevealed = !state.pipRevealed;
  announceDrill(state.pipRevealed ? "Pip counts shown." : "Pip counts hidden.");
  elements.card.classList.toggle("is-pip-revealed", state.pipRevealed);
  elements.board.src = absoluteBoardUrl(state.current, { showPip: state.pipRevealed });
}

function showAnswer() {
  if (!drillAccessAllowed()) { renderCurrent(); return; }
  if (!state.current) return;
  if (state.current.analysisPath && !Array.isArray(state.current.candidates)) {
    elements.answerButton.textContent = "LOADING";
    elements.answerButton.disabled = true;
    prepareCurrentAnalysis(state.current, true);
    return;
  }
  const hadCheckFocus = document.activeElement === elements.answerButton;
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

  syncAnswerAccessibility();
  announceDrill("Analysis revealed. Mark your answer correct or incorrect, or skip.");
  if (hadCheckFocus) elements.correctButton.focus?.({ preventScroll: true });
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  elements.answerPanel.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "nearest" });
}

async function judge(result) {
  if (!drillAccessAllowed()) { renderCurrent(); return; }
  if (!state.current || !state.answered || judging || cloudSwitching || !["correct", "wrong"].includes(result)) return;
  const position = state.current;
  const epoch = questionEpoch;
  const hadJudgeFocus = [elements.correctButton, elements.wrongButton].includes(document.activeElement);
  judging = true;
  elements.correctButton.disabled = true;
  elements.wrongButton.disabled = true;
  try {
    await persistStudyAnswer(position, result);
    if (questionEpoch === epoch && state.current === position) {
      selectNext();
      if (hadJudgeFocus && (!document.activeElement || document.activeElement === document.body ||
          [elements.correctButton,elements.wrongButton].includes(document.activeElement))) {
        elements.answerButton.focus?.({ preventScroll: true });
      }
    }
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

