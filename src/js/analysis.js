// Analysis formatting, PIP counts and markup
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

const STAT_LABELS = Object.freeze({
  ML: "Match length", CB: "Cube value", BK: "Black score", WH: "White score",
  PIP: "Pip count", W: "Win probability", GW: "Gammon win probability (including backgammons)",
  BG: "Backgammon win probability",
});

function statLine(label, value, extraClass = "", valueClass = "") {
  return `<div class="stat-line ${extraClass}" title="${escapeHTML(STAT_LABELS[label] || label)}"><span class="stat-label">${escapeHTML(label)}</span><span class="stat-value ${valueClass}">${value}</span></div>`;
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


