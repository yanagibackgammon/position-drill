const assert = require("node:assert/strict");
const vm = require("node:vm");

const { frontendSource } = require("./frontend_source");
const source = frontendSource().replace(/\nstart\(\);\s*$/, "\n");

function dummyElement() {
  return {
    hidden: false,
    innerHTML: "",
    textContent: "",
    src: "",
    dataset: {},
    classList: {
      toggle() {},
      add() {},
      remove() {},
    },
    style: {
      setProperty() {},
    },
    addEventListener() {},
    removeAttribute() {},
    setAttribute() {},
    querySelector() { return dummyElement(); },
    querySelectorAll() { return []; },
    contains() { return true; },
    scrollIntoView() {},
  };
}

const context = {
  console,
  URL,
  Date,
  Math,
  JSON,
  Promise,
  AbortController,
  Map,
  Set,
  Image: function Image() {},
  localStorage: {
    getItem() { return null; },
    setItem() {},
  },
  indexedDB: {
    open() { throw new Error("IndexedDB must not be used by pure-logic tests"); },
  },
  fetch: async () => {
    throw new Error("fetch must not be used by pure-logic tests");
  },
  document: {
    hidden: false,
    documentElement: { style: { setProperty() {} } },
    getElementById() { return dummyElement(); },
    querySelector() { return dummyElement(); },
    querySelectorAll() { return []; },
    addEventListener() {},
  },
  window: {
    location: { href: "https://example.test/position-drill/" },
    matchMedia() { return { matches: false }; },
    addEventListener() {},
    setInterval() { return 0; },
    setTimeout() { return 0; },
    clearTimeout() {},
  },
};
context.window.window = context.window;

vm.createContext(context);
vm.runInContext(source, context, { filename: "app.js" });
// These pure-logic tests cover the drill independent of authentication.
vm.runInContext("drillAccessAllowed = () => true", context);

function evaluate(expression) {
  return vm.runInContext(expression, context);
}

function run(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

run("Review: only when incorrect strictly exceeds correct", () => {
  evaluate("state.progress = {}");
  assert.equal(
    evaluate('isReviewPosition({id:"P1",decisionKind:"checker"})'),
    false,
  );

  evaluate('state.progress = {P1:{correct:1,wrong:1}}');
  assert.equal(
    evaluate('isReviewPosition({id:"P1",decisionKind:"checker"})'),
    false,
  );

  evaluate('state.progress = {P1:{correct:2,wrong:1}}');
  assert.equal(
    evaluate('isReviewPosition({id:"P1",decisionKind:"checker"})'),
    false,
  );

  evaluate('state.progress = {P1:{correct:1,wrong:2}}');
  assert.equal(
    evaluate('isReviewPosition({id:"P1",decisionKind:"checker"})'),
    true,
  );
});

run("New: build-time boolean wins, timestamp fallback is seven days", () => {
  assert.equal(evaluate("isNewPosition({isNew:true}, 0)"), true);
  assert.equal(evaluate("isNewPosition({isNew:false}, 0)"), false);

  const now = Date.parse("2026-08-24T00:00:00Z");
  context.testNow = now;
  context.within = {
    sourceUploadedAtMs: now - (7 * 24 * 60 * 60 * 1000),
  };
  context.outside = {
    sourceUploadedAtMs: now - (7 * 24 * 60 * 60 * 1000) - 1,
  };
  assert.equal(evaluate("isNewPosition(within, testNow)"), true);
  assert.equal(evaluate("isNewPosition(outside, testNow)"), false);
});

run("Review + New filters intersect and counts are per decision kind", () => {
  evaluate(`
    state.positions = [
      {id:"C1",errorLoss:0.060,decisionKind:"checker",matchLength:7,isNew:true},
      {id:"C2",errorLoss:0.060,decisionKind:"checker",matchLength:7,isNew:false},
      {id:"D1",errorLoss:0.060,decisionKind:"double",matchLength:7,isNew:true},
      {id:"T1",errorLoss:0.060,decisionKind:"take",matchLength:7,isNew:true}
    ];
    state.progress = {
      C1:{correct:0,wrong:1},
      C2:{correct:1,wrong:0},
      D1:{correct:2,wrong:0},
      T1:{correct:0,wrong:1}
    };
    state.matchType = "point";
    state.filters = {task:true,new:true};
    state.folderFilters = [];
  `);

  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("checker").map(p => p.id)')),
    ["C1"],
  );
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("double").map(p => p.id)')),
    [],
  );
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("take").map(p => p.id)')),
    ["T1"],
  );
});


run("Folder filter includes descendants and can isolate imports root", () => {
  evaluate(`
    state.positions = [
      {id:"R",errorLoss:0.060,decisionKind:"checker",sourceFolder:"",sourcePath:"root.xgp",matchLength:7,isNew:true},
      {id:"A",errorLoss:0.060,decisionKind:"checker",sourceFolder:"MATCH",sourcePath:"MATCH/a.xgp",matchLength:7,isNew:true},
      {id:"B",errorLoss:0.060,decisionKind:"checker",sourceFolder:"MATCH/2026",sourcePath:"MATCH/2026/b.xgp",matchLength:7,isNew:true},
      {id:"C",errorLoss:0.060,decisionKind:"checker",sourceFolder:"CUBE",sourcePath:"CUBE/c.xgp",matchLength:7,isNew:true}
    ];
    state.progress = {};
    state.matchType = "all";
    state.filters = {task:false,new:false};
    state.folderFilters = ["MATCH"];
  `);
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("checker").map(p => p.id)')),
    ["A", "B"],
  );
  evaluate('state.folderFilters = [ROOT_FOLDER_FILTER]');
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("checker").map(p => p.id)')),
    ["R"],
  );
  evaluate('state.folderFilters = ["MATCH", "CUBE"]');
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("checker").map(p => p.id)')),
    ["A", "B", "C"],
  );
  assert.deepEqual(
    Array.from(evaluate('availableFolderFilters()')),
    ["__root__", "CUBE", "MATCH", "MATCH/2026"],
  );
});

run("Progress merge keeps the highest non-negative counters", () => {
  context.recordA = { correct: 3, wrong: -2 };
  context.recordB = { correct: 1, wrong: 4 };
  assert.deepEqual(
    Object.fromEntries(Object.entries(evaluate("mergedRecord(recordA, recordB)"))),
    { correct: 3, wrong: 4 },
  );
});

run("Folder catalog counts parents, descendants and uncategorized positions in one pass", () => {
  evaluate(`
    state.positions = [
      {id:"R",errorLoss:0.060,sourceFolder:"",sourcePath:"root.xgp"},
      {id:"A",errorLoss:0.060,sourceFolder:"MATCH",sourcePath:"MATCH/a.xgp"},
      {id:"B",errorLoss:0.060,sourceFolder:"MATCH/2026",sourcePath:"MATCH/2026/b.xgp"},
      {id:"C",errorLoss:0.060,sourceFolder:"MATCH/2026",sourcePath:"MATCH/2026/c.xgp"},
      {id:"D",errorLoss:0.060,sourceFolder:"CUBE",sourcePath:"CUBE/d.xgp"}
    ];
  `);
  assert.deepEqual(
    Array.from(evaluate("folderFilterCatalog().filters")),
    ["__root__", "CUBE", "MATCH", "MATCH/2026"],
  );
  assert.deepEqual(
    Object.fromEntries(Array.from(evaluate("folderFilterCatalog().counts.entries()"))),
    { "__root__": 1, CUBE: 1, MATCH: 3, "MATCH/2026": 2 },
  );
});

run("Take/Pass game info always uses pre-offer No Double state", () => {
  context.takePosition = {
    decisionKind: "take",
    position: Array(26).fill(0),
    quizPosition: Array(26).fill(0),
    playerScore: 4,
    opponentScore: 4,
    quizPlayerScore: 4,
    quizOpponentScore: 4,
    cubeValue: 2,
    quizCubeValue: 4,
    matchLength: 7,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.39,
    loseRate: 0.61,
    gammonWinRate: 0.10,
    gammonLoseRate: 0.20,
    backgammonWinRate: 0.01,
    backgammonLoseRate: 0.02,
    quizWinRate: 0.61,
    quizLoseRate: 0.39,
    quizGammonWinRate: 0.20,
    quizGammonLoseRate: 0.10,
    quizBackgammonWinRate: 0.03,
    quizBackgammonLoseRate: 0.01,
    decisionType: "cube",
    candidates: [
      {
        rank: 1,
        action: "No Double",
        cubeValue: 2,
        winRate: 0.45,
        loseRate: 0.55,
        gammonWinRate: 0.11,
        gammonLoseRate: 0.18,
        backgammonWinRate: 0.01,
        backgammonLoseRate: 0.02,
      },
      {
        rank: 2,
        action: "Double/Take",
        cubeValue: 4,
        winRate: 0.39,
        loseRate: 0.61,
        gammonWinRate: 0.10,
        gammonLoseRate: 0.20,
        backgammonWinRate: 0.01,
        backgammonLoseRate: 0.03,
      },
    ],
  };

  const html = evaluate("summaryAnalysisHTML(takePosition)");
  assert.match(
    html,
    /<span class="stat-label">CB<\/span><span class="stat-value ">2<\/span>/,
  );
  assert.match(html, />55\.0%<\/span>/);
});


run("Cube game info stays No Double and source marker is hidden", () => {
  context.sourceDoublePosition = {
    decisionKind: "double",
    decisionType: "cube",
    position: Array(26).fill(0),
    playerScore: 1,
    opponentScore: 2,
    cubeValue: 1,
    matchLength: 7,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.50,
    loseRate: 0.50,
    gammonWinRate: 0.10,
    gammonLoseRate: 0.10,
    backgammonWinRate: 0.01,
    backgammonLoseRate: 0.01,
    candidates: [
      {
        action: "No Double",
        cubeValue: 1,
        winRate: 0.52,
        loseRate: 0.48,
        gammonWinRate: 0.11,
        gammonLoseRate: 0.09,
        backgammonWinRate: 0.01,
        backgammonLoseRate: 0.01,
      },
      {
        action: "Double/Take",
        cubeValue: 2,
        winRate: 0.61,
        loseRate: 0.39,
        gammonWinRate: 0.17,
        gammonLoseRate: 0.07,
        backgammonWinRate: 0.02,
        backgammonLoseRate: 0.01,
      },
    ],
  };
  context.sourceDtCandidate = {
    action: "Double/Take",
    cubeValue: 2,
    winRate: 0.61,
    loseRate: 0.39,
    gammonWinRate: 0.17,
    gammonLoseRate: 0.07,
    backgammonWinRate: 0.02,
    backgammonLoseRate: 0.01,
  };

  const ndHtml = evaluate("summaryAnalysisHTML(sourceDoublePosition)");
  assert.match(ndHtml, />52\.0%<\/span>/);
  assert.doesNotMatch(ndHtml, /<span class="stat-label">(?:ND|D\/T)<\/span>/);

  const dtHtml = evaluate("summaryAnalysisHTML(sourceDoublePosition, sourceDtCandidate)");
  assert.match(dtHtml, />52\.0%<\/span>/);
  assert.doesNotMatch(dtHtml, />61\.0%<\/span>/);
  assert.doesNotMatch(dtHtml, /<span class="stat-label">(?:ND|D\/T)<\/span>/);

  const takeHtml = evaluate("summaryAnalysisHTML(takePosition)");
  assert.match(takeHtml, />55\.0%<\/span>/);
  assert.doesNotMatch(takeHtml, /<span class="stat-label">(?:ND|D\/T)<\/span>/);
});

run("DMP and Unlimited game-info conventions stay fixed", () => {
  context.basePosition = {
    decisionKind: "double",
    position: Array(26).fill(0),
    playerScore: 0,
    opponentScore: 0,
    cubeValue: 4,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.5,
    loseRate: 0.5,
    gammonWinRate: 0,
    gammonLoseRate: 0,
    backgammonWinRate: 0,
    backgammonLoseRate: 0,
  };

  context.dmpPosition = { ...context.basePosition, matchLength: 1 };
  const dmp = evaluate("summaryAnalysisHTML(dmpPosition)");
  assert.match(dmp, />1<\/span>/);
  assert.match(dmp, />0 \(1a\)<\/span>/);

  context.unlimitedPosition = {
    ...context.basePosition,
    matchLength: 99999,
    cubeValue: 4,
  };
  const unlimited = evaluate("summaryAnalysisHTML(unlimitedPosition)");
  assert.match(
    unlimited,
    /<span class="stat-label">ML<\/span><span class="stat-value ">0<\/span>/,
  );
  assert.match(
    unlimited,
    /<span class="stat-label">CB<\/span><span class="stat-value ">4<\/span>/,
  );
});


run("Zero-result filter keeps the drill areas and game-info skeleton", () => {
  evaluate(`
    state.positions = [];
    state.current = null;
    state.filters = {task:true,new:true};
    renderCurrent();
  `);

  assert.equal(evaluate("elements.card.hidden"), false);
  assert.equal(evaluate("elements.empty.hidden"), true);
  assert.equal(evaluate("elements.sourceFile.hidden"), false);

  const summary = evaluate("elements.summaryAnalysis.innerHTML");
  assert.match(summary, />ML</);
  assert.match(summary, />CB</);
  assert.match(summary, />PIP</);
  assert.match(summary, />GW</);
  assert.match(summary, />BG</);
  assert.match(summary, /class="win-bar"/);
  assert.match(summary, /class="win-grid-line is-mid"/);
});



run("Checker candidate selection switches only W/GW/BG rates and graph", () => {
  context.checkerPosition = {
    decisionKind: "checker",
    decisionType: "checker",
    position: Array(26).fill(0),
    playerScore: 2,
    opponentScore: 3,
    cubeValue: 1,
    matchLength: 7,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.40,
    loseRate: 0.60,
    gammonWinRate: 0.10,
    gammonLoseRate: 0.20,
    backgammonWinRate: 0.01,
    backgammonLoseRate: 0.02,
    candidates: [
      {
        rank: 1,
        action: "13/8 6/5",
        equityLoss: 0,
        winRate: 0.62,
        loseRate: 0.38,
        gammonWinRate: 0.18,
        gammonLoseRate: 0.08,
        backgammonWinRate: 0.03,
        backgammonLoseRate: 0.01
      },
      {
        rank: 2,
        action: "13/7",
        equityLoss: 0.025,
        winRate: 0.55,
        loseRate: 0.45,
        gammonWinRate: 0.12,
        gammonLoseRate: 0.11,
        backgammonWinRate: 0.02,
        backgammonLoseRate: 0.01
      }
    ]
  };

  const actionHtml = evaluate("actionAnalysisHTML(checkerPosition)");
  assert.match(actionHtml, /data-checker-candidate-index="0"/);
  assert.match(actionHtml, /data-checker-candidate-index="1"/);

  context.selectedChecker = context.checkerPosition.candidates[1];
  const summary = evaluate("summaryAnalysisHTML(checkerPosition, selectedChecker)");
  assert.match(summary, />55\.0%<\/span>/);
  assert.match(summary, />45\.0%<\/span>/);
  assert.match(summary, />12\.0%<\/span>/);
  assert.match(summary, /left:55\.000%/);
});

run("Double actions expose selectable rows and do not repeat the best action", () => {
  context.cubePosition = {
    decisionKind: "double",
    decisionType: "cube",
    playedAction: "No Double",
    bestAction: "No Double",
    candidates: [
      {rank:1,action:"No Double",equityDifference:null},
      {rank:2,action:"Double/Take",equityDifference:-0.050}
    ]
  };

  const html = evaluate("actionAnalysisHTML(cubePosition)");
  assert.match(html, /data-cube-candidate-index=/);
  assert.match(html, /is-cube-candidate/);
  assert.doesNotMatch(html, /data-checker-candidate-index/);
  assert.equal((html.match(/>No Double<\/span>/g) || []).length, 1);
  assert.equal((html.match(/>Double\/Take<\/span>/g) || []).length, 1);
});



run("Match type classification uses score and current cube for DMP", () => {
  assert.equal(
    evaluate('positionMatchType({matchLength:11,playerScore:9,opponentScore:9,cubeValue:2})'),
    "dmp",
  );
  assert.equal(
    evaluate('positionMatchType({matchLength:11,playerScore:7,opponentScore:7,cubeValue:4})'),
    "dmp",
  );
  assert.equal(
    evaluate('positionMatchType({matchLength:11,playerScore:10,opponentScore:10,cubeValue:1})'),
    "dmp",
  );
  assert.equal(
    evaluate('positionMatchType({matchLength:11,playerScore:9,opponentScore:8,cubeValue:2})'),
    "point",
  );
  assert.equal(
    evaluate('positionMatchType({matchLength:11,playerScore:9,opponentScore:9,cubeValue:1})'),
    "point",
  );
  assert.equal(
    evaluate('positionMatchType({matchLength:7,playerScore:4,opponentScore:4,cubeValue:2})'),
    "point",
  );
  assert.equal(evaluate('positionMatchType({matchLength:1})'), "dmp");
  assert.equal(evaluate('positionMatchType({matchLength:0})'), "unlimited");
  assert.equal(evaluate('positionMatchType({matchLength:99999})'), "unlimited");
});

run("ALL decision kind and match type filter compose with Review/New", () => {
  evaluate(`
    state.positions = [
      {id:"C7",errorLoss:0.060,decisionKind:"checker",matchLength:7,isNew:true},
      {id:"D1",errorLoss:0.060,decisionKind:"double",matchLength:1,isNew:true},
      {id:"TU",errorLoss:0.060,decisionKind:"take",matchLength:99999,isNew:true},
      {id:"C7OLD",errorLoss:0.060,decisionKind:"checker",matchLength:7,isNew:false}
    ];
    state.progress = {
      C7:{correct:0,wrong:1},
      D1:{correct:0,wrong:0},
      TU:{correct:0,wrong:0},
      C7OLD:{correct:0,wrong:0}
    };
    state.matchType = "point";
    state.filters = {task:true,new:true};
    state.folderFilters = [];
  `);

  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("all").map(p => p.id)')),
    ["C7"],
  );
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("checker").map(p => p.id)')),
    ["C7"],
  );

  evaluate('state.matchType = "all"; state.filters = {task:false,new:false};');
});

run("Kind selector cycles Checker / Double / Take only", () => {
  assert.deepEqual(Array.from(evaluate("KIND_ORDER")), ["checker", "double", "take"]);
  assert.equal(evaluate('cycleOptionValue(KIND_ORDER, "checker", 1)'), "double");
  assert.equal(evaluate('cycleOptionValue(KIND_ORDER, "double", 1)'), "take");
  assert.equal(evaluate('cycleOptionValue(KIND_ORDER, "take", 1)'), "checker");
  assert.equal(evaluate('cycleOptionValue(KIND_ORDER, "checker", -1)'), "take");
});

run("Checker match selector includes DMP, Double/Take selector skips it", () => {
  assert.deepEqual(
    Array.from(evaluate('matchTypeOrderForKind("checker")')),
    ["all", "point", "dmp", "unlimited"],
  );
  assert.deepEqual(
    Array.from(evaluate('matchTypeOrderForKind("double")')),
    ["all", "point", "unlimited"],
  );
  assert.deepEqual(
    Array.from(evaluate('matchTypeOrderForKind("take")')),
    ["all", "point", "unlimited"],
  );
  assert.equal(evaluate('cycleOptionValue(matchTypeOrderForKind("checker"), "point", 1)'), "dmp");
  assert.equal(evaluate('cycleOptionValue(matchTypeOrderForKind("checker"), "dmp", 1)'), "unlimited");
  assert.equal(evaluate('cycleOptionValue(matchTypeOrderForKind("double"), "unlimited", 1)'), "all");
  assert.equal(evaluate('cycleOptionValue(matchTypeOrderForKind("take"), "all", -1)'), "unlimited");
  assert.equal(evaluate('matchTypeDisplayLabels("point").short'), "Match Play");
  assert.equal(evaluate('matchTypeDisplayLabels("all").full'), "ALL");
  assert.equal(evaluate('kindDisplayLabels("checker").full'), "Checker Play");
  assert.equal(evaluate('kindDisplayLabels("double").full'), "Double Action");
  assert.equal(evaluate('kindDisplayLabels("take").full'), "Take/Pass");
});



run("Positions count follows every active condition", () => {
  evaluate(`
    state.positions = [
      {id:"C7",errorLoss:0.060,decisionKind:"checker",matchLength:7,isNew:true},
      {id:"C7OLD",errorLoss:0.060,decisionKind:"checker",matchLength:7,isNew:false},
      {id:"D7",errorLoss:0.060,decisionKind:"double",matchLength:7,isNew:true},
      {id:"C1",errorLoss:0.060,decisionKind:"checker",matchLength:1,isNew:true},
      {id:"DU",errorLoss:0.060,decisionKind:"double",matchLength:99999,isNew:true}
    ];
    state.progress = {};
    state.currentKind = "checker";
    state.matchType = "point";
    state.filters = {task:false,new:true};
    updateCounts();
  `);

  assert.equal(evaluate("elements.positionCount.textContent"), "1");
});


run("Checker + DMP switches match type to ALL when changing to Double/Take", () => {
  evaluate(`
    state.positions = [
      {id:"DMP-C",errorLoss:0.060,decisionKind:"checker",matchLength:1},
      {id:"PM-D",errorLoss:0.060,decisionKind:"double",matchLength:7,playerScore:0,opponentScore:0}
    ];
    state.currentKind = "checker";
    state.matchType = "dmp";
    setKind("double");
  `);

  assert.equal(evaluate("state.currentKind"), "double");
  assert.equal(evaluate("state.matchType"), "all");
  assert.equal(evaluate("elements.kindSelector.disabled"), false);

  evaluate('state.currentKind = "checker"; state.matchType = "dmp"; setKind("take");');
  assert.equal(evaluate("state.currentKind"), "take");
  assert.equal(evaluate("state.matchType"), "all");
});

run("Double/Take reject DMP but keep normal match selections", () => {
  evaluate('state.currentKind = "double"; state.matchType = "all";');
  evaluate('setMatchType("dmp")');
  assert.equal(evaluate("state.matchType"), "all");
  evaluate('setMatchType("point")');
  assert.equal(evaluate("state.matchType"), "point");
  evaluate('setMatchType("unlimited")');
  assert.equal(evaluate("state.matchType"), "unlimited");
  evaluate('cycleMatchType(1)');
  assert.equal(evaluate("state.matchType"), "all");
});


run("Cube-aware DMP positions sort into DMP instead of Match Play", () => {
  evaluate(`
    state.positions = [
      {
        id:"DMP-99-11-C2",errorLoss:0.060,
        decisionKind:"checker",
        matchLength:11,
        playerScore:9,
        opponentScore:9,
        cubeValue:2,
        isNew:true
      },
      {
        id:"POINT-99-11-C1",errorLoss:0.060,
        decisionKind:"checker",
        matchLength:11,
        playerScore:9,
        opponentScore:9,
        cubeValue:1,
        isNew:true
      }
    ];
    state.progress = {};
    state.currentKind = "checker";
    state.filters = {task:false,new:false};
  `);

  evaluate('state.matchType = "dmp"');
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("checker").map(p => p.id)')),
    ["DMP-99-11-C2"],
  );

  evaluate('state.matchType = "point"');
  assert.deepEqual(
    Array.from(evaluate('filteredPositionsForKind("checker").map(p => p.id)')),
    ["POINT-99-11-C1"],
  );
});


run("Pre-answer PIP starts hidden as -- and toggles without answering", () => {
  context.pipPosition = {
    id: "PIP1",
    decisionKind: "checker",
    position: Array(26).fill(0),
    matchLength: 7,
    playerScore: 0,
    opponentScore: 0,
    cubeValue: 1,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.5,
    loseRate: 0.5,
    gammonWinRate: 0,
    gammonLoseRate: 0,
    backgammonWinRate: 0,
    backgammonLoseRate: 0,
    boardImage: "assets/boards/PIP1.svg",
    quizBoardImage: "assets/boards-quiz/PIP1.svg",
  };
  context.pipPosition.position[1] = 15;
  context.pipPosition.position[24] = -15;

  const html = evaluate("summaryAnalysisHTML(pipPosition)");
  assert.match(html, /class="pip-placeholder">--<\/span>/);
  assert.match(html, /class="pip-real">15<\/span>/);

  evaluate("state.current = pipPosition; state.answered = false; state.pipRevealed = false; elements.board.src = absoluteBoardUrl(pipPosition)");
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards-quiz/PIP1.svg",
  );
  evaluate("togglePreAnswerPip()");
  assert.equal(evaluate("state.pipRevealed"), true);
  assert.equal(evaluate("state.answered"), false);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/PIP1.svg",
  );
  evaluate("togglePreAnswerPip()");
  assert.equal(evaluate("state.pipRevealed"), false);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards-quiz/PIP1.svg",
  );
});

run("Checker candidate can be selected and deselected by pressing the same move", () => {
  context.checkerTogglePosition = {
    id: "CHK1",
    decisionKind: "checker",
    decisionType: "move",
    position: Array(26).fill(0),
    matchLength: 7,
    playerScore: 0,
    opponentScore: 0,
    cubeValue: 1,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.50,
    loseRate: 0.50,
    gammonWinRate: 0.10,
    gammonLoseRate: 0.10,
    backgammonWinRate: 0.01,
    backgammonLoseRate: 0.01,
    preRollWinRate: 0.44,
    preRollLoseRate: 0.56,
    preRollGammonWinRate: 0.08,
    preRollGammonLoseRate: 0.12,
    preRollBackgammonWinRate: 0.01,
    preRollBackgammonLoseRate: 0.02,
    boardImage: "assets/boards/CHK1.svg",
    quizBoardImage: "assets/boards-quiz/CHK1.svg",
    candidates: [{
      rank: 1,
      action: "13/8 6/5",
      moveBoardImage: "assets/boards-moves/CHK1-1.svg",
      equityLoss: 0,
      pipBlack: 40,
      pipWhite: 40,
      winRate: 0.60,
      loseRate: 0.40,
      gammonWinRate: 0.12,
      gammonLoseRate: 0.08,
      backgammonWinRate: 0.02,
      backgammonLoseRate: 0.01,
    }],
  };
  evaluate("state.current = checkerTogglePosition; state.answered = true; state.selectedCheckerCandidateIndex = null");
  evaluate("selectCheckerCandidate(0)");
  assert.equal(evaluate("state.selectedCheckerCandidateIndex"), 0);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />60\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), /class="pip-real">40<\/span>/);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards-moves/CHK1-1.svg",
  );

  evaluate("selectCheckerCandidate(0)");
  assert.equal(evaluate("state.selectedCheckerCandidateIndex"), null);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />44\.0%<\/span>/);
  assert.doesNotMatch(evaluate("elements.summaryAnalysis.innerHTML"), />50\.0%<\/span>/);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/CHK1.svg",
  );
});

run("CHECK auto-selects the best Checker move and deselect restores pre-roll state", () => {
  context.autoCheckerPosition = {
    id: "AUTO-C",
    decisionKind: "checker",
    decisionType: "checker",
    position: Array(26).fill(0),
    matchLength: 7,
    playerScore: 0,
    opponentScore: 0,
    cubeValue: 1,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.50,
    loseRate: 0.50,
    gammonWinRate: 0.10,
    gammonLoseRate: 0.10,
    backgammonWinRate: 0.01,
    backgammonLoseRate: 0.01,
    preRollWinRate: 0.47,
    preRollLoseRate: 0.53,
    preRollGammonWinRate: 0.09,
    preRollGammonLoseRate: 0.11,
    preRollBackgammonWinRate: 0.01,
    preRollBackgammonLoseRate: 0.02,
    boardImage: "assets/boards/AUTO-C.svg",
    quizBoardImage: "assets/boards-quiz/AUTO-C.svg",
    candidates: [{
      rank: 1,
      action: "13/8 6/5",
      moveBoardImage: "assets/boards-moves/AUTO-C-1.svg",
      equityLoss: 0,
      pipBlack: 38,
      pipWhite: 41,
      winRate: 0.63,
      loseRate: 0.37,
      gammonWinRate: 0.15,
      gammonLoseRate: 0.07,
      backgammonWinRate: 0.02,
      backgammonLoseRate: 0.01,
    }],
  };

  evaluate("state.current = autoCheckerPosition; state.answered = false; state.selectedCheckerCandidateIndex = null");
  evaluate("showAnswer()");
  assert.equal(evaluate("state.selectedCheckerCandidateIndex"), 0);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards-moves/AUTO-C-1.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />63\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), /class="pip-real">38(?: [^<]+)?<\/span>/);

  evaluate("selectCheckerCandidate(0)");
  assert.equal(evaluate("state.selectedCheckerCandidateIndex"), null);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-C.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />47\.0%<\/span>/);
  assert.doesNotMatch(evaluate("elements.summaryAnalysis.innerHTML"), />50\.0%<\/span>/);
});


run("Checker pre-roll rates stay blank when XG has no exact pre-roll evaluation", () => {
  context.noPreRollPosition = {
    decisionKind: "checker",
    position: Array(26).fill(0),
    matchLength: 7,
    playerScore: 0,
    opponentScore: 0,
    cubeValue: 1,
    winRate: 0.71,
    loseRate: 0.29,
    gammonWinRate: 0.20,
    gammonLoseRate: 0.05,
    backgammonWinRate: 0.03,
    backgammonLoseRate: 0.01,
    preRollWinRate: null,
    preRollLoseRate: null,
    preRollGammonWinRate: null,
    preRollGammonLoseRate: null,
    preRollBackgammonWinRate: null,
    preRollBackgammonLoseRate: null,
  };
  const html = evaluate("summaryAnalysisHTML(noPreRollPosition)");
  assert.doesNotMatch(html, />71\.0%<\/span>/);
  assert.match(html, />—<\/span>/);
});

run("Double keeps the best-action band fixed with No Double game info and pre-action board", () => {
  context.autoDoublePosition = {
    id: "AUTO-D",
    decisionKind: "double",
    decisionType: "cube",
    position: Array(26).fill(0),
    matchLength: 7,
    playerScore: 1,
    opponentScore: 2,
    cubeValue: 1,
    isCrawford: false,
    isPostCrawford: false,
    winRate: 0.50,
    loseRate: 0.50,
    gammonWinRate: 0.10,
    gammonLoseRate: 0.10,
    backgammonWinRate: 0.01,
    backgammonLoseRate: 0.01,
    boardImage: "assets/boards/AUTO-D.svg",
    quizBoardImage: "assets/boards-quiz/AUTO-D.svg",
    bestAction: "Double/Take",
    candidates: [
      {
        rank: 1,
        action: "No Double",
        equityDifference: -0.04,
        cubeValue: 1,
        cubeOwner: "center",
        actionBoardImage: "assets/boards-actions/AUTO-D-1.svg",
        winRate: 0.51,
        loseRate: 0.49,
        gammonWinRate: 0.10,
        gammonLoseRate: 0.09,
        backgammonWinRate: 0.01,
        backgammonLoseRate: 0.01,
      },
      {
        rank: 2,
        action: "Double/Take",
        equityDifference: null,
        cubeValue: 2,
        cubeOwner: "opponent",
        actionBoardImage: "assets/boards-actions/AUTO-D-2.svg",
        winRate: 0.61,
        loseRate: 0.39,
        gammonWinRate: 0.17,
        gammonLoseRate: 0.07,
        backgammonWinRate: 0.02,
        backgammonLoseRate: 0.01,
      },
    ],
  };

  evaluate("state.current = autoDoublePosition; state.answered = false; state.selectedCubeCandidateIndex = null");
  evaluate("showAnswer()");
  assert.equal(evaluate("state.selectedCubeCandidateIndex"), 1);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-D.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />51\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />CB<\/span><span class="stat-value ">1<\/span>/);

  evaluate("selectCubeCandidate(0)");
  assert.equal(evaluate("state.selectedCubeCandidateIndex"), 1);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-D.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />51\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />CB<\/span><span class="stat-value ">1<\/span>/);

  evaluate("selectCubeCandidate(1)");
  assert.equal(evaluate("state.selectedCubeCandidateIndex"), 1);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />51\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />CB<\/span><span class="stat-value ">1<\/span>/);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-D.svg",
  );

  evaluate("selectCubeCandidate(1)");
  assert.equal(evaluate("state.selectedCubeCandidateIndex"), 1);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-D.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />51\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />CB<\/span><span class="stat-value ">1<\/span>/);
});

run("Take/Pass keeps the best-action band and pre-offer board fixed", () => {
  context.autoTakePosition = {
    id: "AUTO-T",
    decisionKind: "take",
    decisionType: "cube",
    position: Array(26).fill(0),
    quizPosition: Array(26).fill(0),
    matchLength: 7,
    playerScore: 2,
    opponentScore: 1,
    quizPlayerScore: 1,
    quizOpponentScore: 2,
    cubeValue: 1,
    isCrawford: false,
    isPostCrawford: false,
    quizWinRate: 0.44,
    quizLoseRate: 0.56,
    quizGammonWinRate: 0.08,
    quizGammonLoseRate: 0.13,
    quizBackgammonWinRate: 0.01,
    quizBackgammonLoseRate: 0.02,
    boardImage: "assets/boards/AUTO-T.svg",
    quizBoardImage: "assets/boards-quiz/AUTO-T.svg",
    candidates: [
      {
        rank: 1,
        action: "No Double",
        cubeValue: 1,
        cubeOwner: "center",
        winRate: 0.57,
        loseRate: 0.43,
        gammonWinRate: 0.13,
        gammonLoseRate: 0.08,
        backgammonWinRate: 0.02,
        backgammonLoseRate: 0.01,
      },
      {
        rank: 2,
        action: "Double/Take",
        cubeValue: 2,
        cubeOwner: "opponent",
        winRate: 0.56,
        loseRate: 0.44,
        gammonWinRate: 0.13,
        gammonLoseRate: 0.08,
        backgammonWinRate: 0.02,
        backgammonLoseRate: 0.01,
      },
    ],
    quizCandidates: [
      {
        rank: 1,
        action: "Pass",
        equityDifference: null,
        cubeValue: 2,
        cubeOwner: "onRoll",
        actionBoardImage: "assets/boards-actions/AUTO-T-1.svg",
        winRate: 0,
        loseRate: 1,
        gammonWinRate: 0,
        gammonLoseRate: 0,
        backgammonWinRate: 0,
        backgammonLoseRate: 0,
      },
      {
        rank: 2,
        action: "Take",
        equityDifference: -0.05,
        cubeValue: 2,
        cubeOwner: "onRoll",
        actionBoardImage: "assets/boards-actions/AUTO-T-2.svg",
        winRate: 0.42,
        loseRate: 0.58,
        gammonWinRate: 0.08,
        gammonLoseRate: 0.14,
        backgammonWinRate: 0.01,
        backgammonLoseRate: 0.02,
      },
    ],
  };

  evaluate("state.current = autoTakePosition; state.answered = false; state.selectedCubeCandidateIndex = null");
  evaluate("showAnswer()");
  assert.equal(evaluate("state.selectedCubeCandidateIndex"), 0);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-T.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />43\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />CB<\/span><span class="stat-value ">1<\/span>/);

  evaluate("selectCubeCandidate(1)");
  assert.equal(evaluate("state.selectedCubeCandidateIndex"), 0);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-T.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />43\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />CB<\/span><span class="stat-value ">1<\/span>/);

  evaluate("selectCubeCandidate(1)");
  assert.equal(evaluate("state.selectedCubeCandidateIndex"), 0);
  assert.equal(
    evaluate("elements.board.src"),
    "https://example.test/position-drill/assets/boards/AUTO-T.svg",
  );
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />43\.0%<\/span>/);
  assert.match(evaluate("elements.summaryAnalysis.innerHTML"), />CB<\/span><span class="stat-value ">1<\/span>/);
});


run("SP kind labels keep full Checker Play / Double Action names", () => {
  assert.equal(evaluate('kindDisplayLabels("checker").short'), "Checker Play");
  assert.equal(evaluate('kindDisplayLabels("double").short'), "Double Action");
});

run("Folder choices exclude selectable ALL and root is Unfiled", () => {
  evaluate(`
    state.positions = [
      {id:"R",errorLoss:0.060,decisionKind:"checker",sourceFolder:"",sourcePath:"root.xgp",matchLength:7},
      {id:"A",errorLoss:0.060,decisionKind:"checker",sourceFolder:"MATCH",sourcePath:"MATCH/a.xgp",matchLength:7}
    ];
    state.folderFilters = [];
    renderFolderModal();
  `);
  assert.equal(evaluate('folderFilterDisplayLabel(ROOT_FOLDER_FILTER)'), "Unfiled");
  assert.equal(evaluate('elements.folderModalList.innerHTML.includes("Unfiled")'), true);
  assert.equal(evaluate('elements.folderModalList.innerHTML.includes("data-folder-filter=\\"\\"")'), false);
});

run("Folder selection keeps the sort modal open until the hamburger/X is pressed", () => {
  evaluate(`
    state.positions = [
      {id:"A",errorLoss:0.060,decisionKind:"checker",sourceFolder:"MATCH",sourcePath:"MATCH/a.xgp",matchLength:7}
    ];
    state.folderFilters = [];
    elements.folderModal.hidden = false;
    setFolderFilter("MATCH");
  `);
  assert.deepEqual(Array.from(evaluate('state.folderFilters')), ["MATCH"]);
  assert.equal(evaluate('elements.folderModal.hidden'), false);
});

run("Sort modal keeps the total position count", () => {
  evaluate(`
    state.positions = [
      {id:"all-a",decisionKind:"checker"},
      {id:"all-b",decisionKind:"double"},
      {id:"all-c",decisionKind:"take"}
    ];
    elements.sortAllCount = {textContent:""};
    updateSortModalCounts();
  `);
  assert.equal(evaluate('elements.sortAllCount.textContent'), "3");
});

run("Sort modes support filename and added-date ascending/descending order", () => {
  evaluate(`
    state.positions = [
      {id:"B2",errorLoss:0.060,decisionKind:"checker",sourceFile:"B10.xgp",sourcePath:"Z/B10.xgp",gameNumber:1,moveNumber:2,sourceUploadedAtMs:100},
      {id:"A2",errorLoss:0.060,decisionKind:"checker",sourceFile:"A2.xgp",sourcePath:"A/A2.xgp",gameNumber:2,moveNumber:1,sourceUploadedAtMs:300},
      {id:"A1",errorLoss:0.060,decisionKind:"checker",sourceFile:"A2.xgp",sourcePath:"A/A2.xgp",gameNumber:1,moveNumber:4,sourceUploadedAtMs:300},
      {id:"B1",errorLoss:0.060,decisionKind:"checker",sourceFile:"B2.xgp",sourcePath:"B/B2.xgp",gameNumber:1,moveNumber:1,sourceUploadedAtMs:200},
      {id:"U",errorLoss:0.060,decisionKind:"checker",sourceFile:"Undated.xgp",sourcePath:"U/Undated.xgp"}
    ];
  `);
  assert.deepEqual(
    Array.from(evaluate('orderedPositions(state.positions, "filename", "asc").map(p => p.id)')),
    ["A1", "A2", "B1", "B2", "U"],
  );
  assert.deepEqual(
    Array.from(evaluate('orderedPositions(state.positions, "filename", "desc").map(p => p.id)')),
    ["U", "B2", "B1", "A1", "A2"],
  );
  assert.deepEqual(
    Array.from(evaluate('orderedPositions(state.positions, "added", "desc").map(p => p.id)')),
    ["A1", "A2", "B1", "B2", "U"],
  );
  assert.deepEqual(
    Array.from(evaluate('orderedPositions(state.positions, "added", "asc").map(p => p.id)')),
    ["B2", "B1", "A1", "A2", "U"],
  );
  assert.deepEqual(
    Array.from(evaluate('orderedPositions(state.positions, "random", "desc").map(p => p.id)')),
    ["B2", "A2", "A1", "B1", "U"],
  );
});

run("Sequential sort modes follow the selected direction and wrap", () => {
  evaluate(`
    state.positions = [
      {id:"C",errorLoss:0.060,decisionKind:"checker",sourceFile:"C.xgp",sourceUploadedAtMs:100},
      {id:"A",errorLoss:0.060,decisionKind:"checker",sourceFile:"A.xgp",sourceUploadedAtMs:300},
      {id:"B",errorLoss:0.060,decisionKind:"checker",sourceFile:"B.xgp",sourceUploadedAtMs:200}
    ];
    state.matchType = "all";
    state.filters = {task:false,new:false};
    state.folderFilters = [];
    state.sortMode = "filename";
    state.sortDirection = "desc";
  `);
  assert.equal(evaluate('firstPositionForCurrentSort(activePool()).id'), "C");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "C").id'), "B");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "A").id'), "C");

  evaluate('state.sortDirection = "asc"');
  assert.equal(evaluate('firstPositionForCurrentSort(activePool()).id'), "A");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "A").id'), "B");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "C").id'), "A");

  evaluate('state.sortMode = "added"; state.sortDirection = "desc"');
  assert.equal(evaluate('firstPositionForCurrentSort(activePool()).id'), "A");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "A").id'), "B");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "C").id'), "A");

  evaluate('state.sortDirection = "asc"');
  assert.equal(evaluate('firstPositionForCurrentSort(activePool()).id'), "C");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "C").id'), "B");
  assert.equal(evaluate('nextPositionForCurrentSort(activePool(), "A").id'), "C");
});

run("Sort buttons select one mode and toggle filename/added direction on repeat clicks", () => {
  evaluate(`
    const makeSortButton = (mode) => ({
      dataset:{sortMode:mode},
      textContent:"",
      classList:{toggle(name, active){ this.active = active; }},
      setAttribute(name, value){ this[name] = value; }
    });
    elements.sortModeButtons = [makeSortButton("random"), makeSortButton("filename"), makeSortButton("added")];
    elements.folderModal.hidden = false;
    state.sortMode = "random";
    state.sortDirection = "desc";
    state.positions = [];
    setSortMode("filename");
  `);
  assert.equal(evaluate('state.sortMode'), "filename");
  assert.equal(evaluate('state.sortDirection'), "desc");
  assert.deepEqual(
    Array.from(evaluate('elements.sortModeButtons.map(b => b.textContent)')),
    ["Random", "Filename ↓", "Date Added ↓"],
  );
  assert.deepEqual(
    Array.from(evaluate('elements.sortModeButtons.map(b => b.classList.active)')),
    [false, true, false],
  );

  evaluate('setSortMode("filename")');
  assert.equal(evaluate('state.sortDirection'), "asc");
  assert.deepEqual(
    Array.from(evaluate('elements.sortModeButtons.map(b => b.textContent)')),
    ["Random", "Filename ↑", "Date Added ↓"],
  );

  evaluate('setSortMode("filename")');
  assert.equal(evaluate('state.sortDirection'), "desc");

  evaluate('setSortMode("added")');
  assert.equal(evaluate('state.sortMode'), "added");
  assert.equal(evaluate('state.sortDirection'), "desc");
  assert.deepEqual(
    Array.from(evaluate('elements.sortModeButtons.map(b => b.textContent)')),
    ["Random", "Filename ↓", "Date Added ↓"],
  );

  evaluate('setSortMode("added")');
  assert.equal(evaluate('state.sortDirection'), "asc");
  assert.deepEqual(
    Array.from(evaluate('elements.sortModeButtons.map(b => b.textContent)')),
    ["Random", "Filename ↓", "Date Added ↑"],
  );

  assert.deepEqual(
    Array.from(evaluate('elements.sortModeButtons.map(b => b["aria-pressed"])')),
    ["false", "false", "true"],
  );
  assert.equal(evaluate('elements.folderModal.hidden'), false);
});

run("Minimum error defaults to 50 and composes with existing filters", () => {
  assert.equal(evaluate("DEFAULT_ERROR_THRESHOLD"), 50);
  assert.equal(evaluate("normalizeErrorThreshold(undefined)"), 50);
  assert.equal(evaluate("normalizeErrorThreshold(0)"), 50);
  assert.equal(evaluate('normalizeErrorThreshold("100")'), 100);
  evaluate(`
    state.positions = [
      {id:"below",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.0199},
      {id:"20",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.020},
      {id:"49",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.0499},
      {id:"50",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.050},
      {id:"100",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.100},
      {id:"saved",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0,classification:"Position"},
      {id:"old",decisionKind:"checker",matchLength:7,isNew:false,errorLoss:0.150},
      {id:"double",decisionKind:"double",matchLength:7,isNew:true,errorLoss:0.150},
      {id:"unknown",decisionKind:"checker",matchLength:7,isNew:true}
    ];
    state.currentKind = "checker";
    state.matchType = "point";
    state.folderFilters = [];
    state.filters = {task:false,new:true};
    state.errorThreshold = DEFAULT_ERROR_THRESHOLD;
    state.progress = { "100": {correct:0,wrong:1} };
  `);
  const ids = () => Array.from(evaluate("activePool().map(p => p.id)"));
  assert.deepEqual(ids(), ["50", "100", "saved"]);
  evaluate('state.errorThreshold = 20');
  assert.deepEqual(ids(), ["20", "49", "50", "100", "saved"]);
  evaluate('state.errorThreshold = 100');
  assert.deepEqual(ids(), ["100", "saved"]);
  evaluate('state.filters.task = true');
  assert.deepEqual(ids(), ["100"]);
  evaluate(`
    elements.errorThresholdButtons = ERROR_THRESHOLDS.map(threshold => ({
      dataset: {errorThreshold: String(threshold)},
      classList: {toggle(name, active) { this.active = active; }},
      setAttribute(name, value) { this[name] = value; }
    }));
    elements.folderModal.hidden = false;
    state.positions = [];
    setErrorThreshold("50");
  `);
  assert.equal(evaluate("state.errorThreshold"), 50);
  assert.deepEqual(Array.from(evaluate('elements.errorThresholdButtons.map(b => b["aria-pressed"])')), ["false", "true", "false"]);
  assert.equal(evaluate("elements.folderModal.hidden"), false);
});

run("Unanswered uses zero records, combines with New and minimum error, and excludes Review", () => {
  evaluate(`
    state.positions = [
      {id:"U1",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.050},
      {id:"U2",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.100},
      {id:"U3",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.100},
      {id:"U4",decisionKind:"checker",matchLength:7,isNew:false,errorLoss:0.100},
      {id:"U5",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.020},
      {id:"U6",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.100},
      {id:"U7",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:0.100}
    ];
    state.progress = { U2:{correct:1,wrong:0}, U3:{correct:0,wrong:1}, U6:{correct:1,wrong:1}, U7:{correct:0,wrong:0} };
    state.currentKind = "checker";
    state.matchType = "point";
    state.folderFilters = [];
    state.filters = {task:false,unanswered:false,notYetCorrect:false,new:true};
    state.errorThreshold = 50;
    state.current = null;
    elements.folderModal.hidden = false;
    toggleFilter("unanswered");
  `);
  const ids = () => Array.from(evaluate("activePool().map(p => p.id)"));
  assert.deepEqual(ids(), ["U1", "U7"]);
  assert.equal(evaluate("elements.folderModal.hidden"), false);
  evaluate('toggleFilter("task")');
  assert.equal(evaluate("state.filters.unanswered"), false);
  assert.deepEqual(ids(), ["U3"]);
  evaluate('toggleFilter("unanswered")');
  assert.equal(evaluate("state.filters.task"), false);
  assert.deepEqual(ids(), ["U1", "U7"]);
  evaluate('state.progress.U1 = {correct:1,wrong:0}');
  assert.deepEqual(ids(), ["U7"]);
  evaluate('toggleFilter("unanswered")');
  assert.equal(evaluate("state.filters.unanswered"), false);
});

run("Not Yet Correct includes unanswered and incorrect-only, persists, and updates after a correct answer", () => {
  evaluate(`
    state.positions = [
      {id:"N1",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:.100},
      {id:"N2",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:.100},
      {id:"N3",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:.100},
      {id:"N4",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:.100},
      {id:"N5",decisionKind:"checker",matchLength:7,isNew:false,errorLoss:.100},
      {id:"N6",decisionKind:"checker",matchLength:7,isNew:true,errorLoss:.020}
    ];
    state.progress = {N2:{correct:0,wrong:3}, N3:{correct:1,wrong:0}, N4:{correct:1,wrong:5}};
    state.currentKind="checker"; state.matchType="point"; state.folderFilters=[]; state.gamePhaseFilters=[];
    state.errorThreshold=50; state.filters={task:false,unanswered:true,notYetCorrect:false,new:true};
    toggleFilter("notYetCorrect");
  `);
  const ids = () => Array.from(evaluate("activePool().map(p => p.id)"));
  assert.deepEqual(ids(), ["N1","N2"]);
  assert.equal(evaluate("state.filters.unanswered"),false);
  assert.equal(evaluate("sortSectionSummaryValues().progress"),"Not Yet Correct / New");
  evaluate('state.progress.N2={correct:1,wrong:3}');
  assert.deepEqual(ids(),["N1"]);
  evaluate('state.progress.N2={correct:1,wrong:9}');
  assert.deepEqual(ids(),["N1"]);
  evaluate('toggleFilter("task")');
  assert.equal(evaluate("state.filters.notYetCorrect"),false);
  assert.deepEqual(ids(),["N2","N4"]);
  evaluate('toggleFilter("notYetCorrect"); toggleFilter("new")');
  assert.deepEqual(ids(),["N1","N5"]);
  const original = context.localStorage.setItem;
  let saved;
  context.localStorage.setItem=(key,value)=>{saved=JSON.parse(value);};
  try { evaluate("saveSettings()"); assert.equal(saved.notYetCorrectOnly,true); }
  finally { context.localStorage.setItem=original; }
  evaluate('toggleFilter("unanswered")');
  assert.equal(evaluate("state.filters.notYetCorrect"),false);
  assert.equal(evaluate("state.filters.unanswered"),true);
  evaluate("resetDrillFilters()");
  assert.equal(evaluate("state.filters.notYetCorrect"),false);
});

run("Similar retains historical overlapping structural tags, colour symmetry and invalid-board rejection", () => {
  const board = (black, white, blackBar=0, whiteBar=0) => {
    const p = Array(26).fill(0);
    p[25]=blackBar; p[0]=-whiteBar;
    for(const [point,count] of black) p[point]=count;
    for(const [point,count] of white) {
      assert.equal(p[25-point],0,"fixture overlap");
      p[25-point]=-count;
    }
    return p;
  };
  const check = (name, points, expected, absent=[],extra={}) => {
    context.phaseFixture={position:points, ...extra};
    const result=Array.from(evaluate("classifyPositionFeatures(phaseFixture)"));
    for(const tag of expected) assert.ok(result.includes(tag), name+" missing "+tag+" ("+result+")");
    for(const tag of absent) assert.ok(!result.includes(tag), name+" unexpected "+tag);
    context.phaseFixture={position:points.slice().reverse().map(n=>-n), ...extra};
    assert.deepEqual(Array.from(evaluate("classifyPositionFeatures(phaseFixture)")),result,name+" mirror");
  };
  check("race",board([[8,15]],[[9,15]]),["race"],["bearoff","late-contact"]);
  check("bear-off",board([[6,14]],[[8,15]]),["race","bearoff"],["late-contact"]);
  check("late contact",board([[6,10]],[[21,2],[1,13]]),["bearoff","late-contact"],["race"]);
  check("backgame",board([[23,2],[21,2],[12,11]],[[5,2],[1,13]]),["backgame","bearoff"],["holding","race"]);
  check("holding",board([[20,2],[12,13]],[[6,2],[1,13]]),["holding"],["backgame","race"]);
  check("prime",board([[4,2],[5,2],[6,2],[7,2],[12,7]],[[23,1],[8,14]]),["prime"],["race"]);
  check("prime without trapped checker",board([[4,2],[5,2],[6,2],[7,2],[12,7]],[[8,15]]),["race"],["prime"]);
  check("blitz",board([[1,2],[2,3],[3,3],[8,7]],[[8,14]],0,1),["blitz"],["closeout","race"]);
  check("closeout",board([[1,2],[2,2],[3,2],[4,2],[5,2],[6,2],[8,3]],[[8,14]],0,1),["closeout","blitz","prime"],["race"]);
  const start=board([[24,2],[13,5],[8,3],[6,5]],[[24,2],[13,5],[8,3],[6,5]]);
  check("opening match",start,["opening"],["race"],{moveNumber:6});
  check("opening standalone",start,["opening"],["race"],{classification:"Position"});
  check("late event",start,[],["opening"],{moveNumber:7});
  context.phaseFixture={position:[0]};
  assert.deepEqual(Array.from(evaluate("classifyPositionFeatures(phaseFixture)")),[]);
  context.phaseFixture={decisionKind:"take",position:start,quizPosition:board([[6,15]],[[8,15]])};
  assert.deepEqual(Array.from(evaluate("classifyPositionFeatures(phaseFixture)")),["race","bearoff"]);
});

run("Primary Position Type: exhaustive, exclusive and colour symmetric", () => {
  const board=(black,white,bBar=0,wBar=0)=>{
    const p=Array(26).fill(0);p[25]=bBar;p[0]=-wBar;
    for(const [point,count] of black)p[point]=count;
    for(const [point,count] of white){assert.equal(p[25-point],0,"fixture overlap");p[25-point]=-count;}
    return p;
  };
  const check=(name,points,expected,extra={})=>{
    context.primaryFixture={position:points,...extra};
    assert.deepEqual(Array.from(evaluate("classifyGamePhases(primaryFixture)")),[expected],name);
    assert.equal(evaluate("primaryPositionType(primaryFixture)"),expected,name);
    context.primaryFixture={position:points.slice().reverse().map(n=>-n),...extra};
    assert.equal(evaluate("primaryPositionType(primaryFixture)"),expected,name+" mirror");
  };
  check("race",board([[8,15]],[[9,15]]),"race");
  check("bear-off not race",board([[6,14]],[[8,15]]),"bearoff");
  check("contact with bear-off ready before any off",board([[6,15]],[[21,2],[1,13]]),"late-contact");
  check("contact after bearing off",board([[8,14]],[[20,2],[1,13]]),"late-contact");
  check("backgame",board([[23,2],[21,2],[12,11]],[[8,2],[1,13]]),"backgame");
  check("holding",board([[20,2],[12,13]],[[8,2],[1,13]]),"holding");
  check("mutual holding at equal pips",board([[20,2],[10,13]],[[20,2],[10,13]]),"holding");
  check("prime",board([[4,2],[5,2],[6,2],[7,2],[12,7]],[[23,1],[8,14]]),"prime");
  check("blitz",board([[1,2],[2,3],[3,3],[8,7]],[[8,14]],0,1),"blitz");
  check("closeout merged with blitz",board([[1,2],[2,2],[3,2],[4,2],[5,2],[6,2],[8,3]],[[8,14]],0,1),"blitz");
  const start=board([[24,2],[13,5],[8,3],[6,5]],[[24,2],[13,5],[8,3],[6,5]]);
  check("opening match",start,"opening",{moveNumber:6});
  check("opening standalone",start,"opening",{classification:"Position"});
  check("general contact",start,"general-contact",{moveNumber:7});
  context.primaryFixture={decisionKind:"take",position:start,quizPosition:board([[6,15]],[[8,15]])};
  assert.equal(evaluate("primaryPositionType(primaryFixture)"),"bearoff");
  assert.deepEqual(Array.from(evaluate("classifyGamePhases({position:[0]})")),[]);
  assert.deepEqual(Array.from(evaluate('normalizeGamePhaseFilters(["closeout","blitz","race","unknown"])')),["race","blitz"]);
});

run("Game phase buttons allow OR selections and combine with existing filters", () => {
  evaluate(`
    const phaseBoard = (b,w) => { const p=Array(26).fill(0); p[b]=15;p[25-w]=-15;return p; };
    state.positions = [
      {id:"r",decisionKind:"checker",matchLength:7,errorLoss:0.1,isNew:true,position:phaseBoard(8,9)},
      {id:"b",decisionKind:"checker",matchLength:7,errorLoss:0.1,isNew:true,position:phaseBoard(6,8)},
      {id:"o",decisionKind:"checker",matchLength:7,errorLoss:0.1,isNew:true,moveNumber:2,position:phaseBoard(24,24)},
      {id:"old",decisionKind:"checker",matchLength:7,errorLoss:0.1,isNew:false,position:phaseBoard(8,9)},
      {id:"low",decisionKind:"checker",matchLength:7,errorLoss:0.02,isNew:true,position:phaseBoard(8,9)}
    ];
    state.currentKind="checker"; state.matchType="point";state.folderFilters=[];
    state.filters={task:false,unanswered:false,notYetCorrect:false,new:true};state.errorThreshold=50;
    state.gamePhaseFilters=[]; state.current=null;
    elements.gamePhaseButtons=GAME_PHASES.map(tag=>({
      dataset:{gamePhase:tag},classList:{toggle(name,active){this.active=active;}},
      setAttribute(name,value){this[name]=value;}
    }));
    elements.folderModal.hidden=false;
    toggleGamePhase("opening");
  `);
  const ids=()=>Array.from(evaluate("activePool().map(p=>p.id)"));
  assert.deepEqual(ids(),["o"]);
  evaluate('toggleGamePhase("race")');
  assert.deepEqual(ids(),["r","o"]);
  evaluate('toggleGamePhase("opening")');
  assert.deepEqual(ids(),["r"]);
  evaluate('toggleGamePhase("bearoff")');
  assert.deepEqual(ids(),["r","b"]);
  evaluate('toggleGamePhase("race")');
  assert.deepEqual(ids(),["b"]);
  evaluate('toggleGamePhase("bearoff")');
  assert.deepEqual(ids(),["r","b","o"]);
  assert.deepEqual(Array.from(evaluate('normalizeGamePhaseFilters(["race","race","unknown","opening"])')),["opening","race"]);
  assert.equal(evaluate("elements.folderModal.hidden"),false);
});

run("Sort sections collapse without clearing selected filters and show current settings", () => {
  evaluate(`
    state.sortMode="added"; state.sortDirection="asc";
    state.filters={task:true,unanswered:false,notYetCorrect:false,new:true};
    state.errorThreshold=100; state.gamePhaseFilters=["race","prime"];
    state.folderFilters=["MATCH"];
    elements.sortSections=Array.from({length:5},()=>({open:true}));
    elements.sortPanel={scrollTop:200};
  `);
  assert.deepEqual(JSON.parse(evaluate("JSON.stringify(sortSectionSummaryValues())")),{
    order:"Date Added ↑",progress:"Review / New",error:"Error ≥ 100",phase:"2 selected",folder:"1 selected"
  });
  evaluate("syncSortSectionSummaries(); collapseSortSections()");
  assert.equal(evaluate("elements.sortSectionValues.error.textContent"),"Error ≥ 100");
  assert.equal(evaluate("elements.sortSections.every(section=>!section.open)"),true);
  assert.equal(evaluate("elements.sortPanel.scrollTop"),0);
  assert.deepEqual(Array.from(evaluate("state.gamePhaseFilters")),["race","prime"]);
  assert.deepEqual(Array.from(evaluate("state.folderFilters")),["MATCH"]);
  assert.equal(evaluate("state.filters.task && state.filters.new"),true);
  assert.equal(evaluate("state.errorThreshold"),100);
});

console.log("All app regression tests passed.");

run("Sorted pool cache respects changes in membership and direction", () => {
  evaluate('state.positions = [{id:"a",sourceFile:"game2.xg"},{id:"b",sourceFile:"game10.xg"}];');
  const ids = (direction) => Array.from(evaluate(`orderedPositions(state.positions,"filename","${direction}").map(p=>p.id)`));
  assert.deepEqual(ids("asc"), ["a","b"]);
  evaluate('orderedPositions(state.positions,"filename","asc").reverse()');
  assert.deepEqual(ids("asc"), ["a","b"]);
  assert.deepEqual(ids("desc"), ["b","a"]);
  evaluate('state.positions = [{id:"c",sourceFile:"game1.xg"},state.positions[0]]');
  assert.deepEqual(ids("asc"), ["c","a"]);
});
run("Board preloading includes hidden question and answer variants", () => {
  evaluate('state.dataVersion = "test"; boardPreloadCache.clear(); const preloadTestPosition = {decisionKind:"checker",quizBoardImage:"quiz.svg",boardImage:"answer.svg",candidates:[{rank:1,action:"13/8",equityLoss:0,moveBoardImage:"best.svg"}]}; preloadBoard(preloadTestPosition); preloadAnswerBoards(preloadTestPosition);');
  assert.equal(evaluate("boardPreloadCache.size"), 3);
  assert.equal(evaluate('boardPreloadCache.has(absoluteAssetUrl("best.svg"))'), true);
  evaluate('preloadAnswerBoards(preloadTestPosition)');
  assert.equal(evaluate("boardPreloadCache.size"), 3);
});

run("Static filtering cache updates for settings and live Review records", () => {
  evaluate('state.positions = [{id:"a",decisionKind:"checker",errorLoss:.06},{id:"b",decisionKind:"checker",errorLoss:.03}]; state.currentKind="checker"; state.matchType="all"; state.errorThreshold=50; state.folderFilters=[]; state.gamePhaseFilters=[]; state.filters={task:false,unanswered:false,notYetCorrect:false,new:false}; state.progress={};');
  assert.deepEqual(Array.from(evaluate('activePool().map(p=>p.id)')), ["a"]);
  evaluate('state.errorThreshold=20; state.filters.task=true; state.progress.b={correct:0,wrong:1};');
  assert.deepEqual(Array.from(evaluate('activePool().map(p=>p.id)')), ["b"]);
  evaluate('state.progress.a={correct:0,wrong:2};');
  assert.deepEqual(Array.from(evaluate('activePool().map(p=>p.id)')), ["a","b"]);
});
run("Content addressed boards keep stable URLs across data revisions", () => {
  evaluate('state.dataVersion="v1";');
  const path = "assets/boards/1234567890abcdef1234567890abcdef.svg";
  const first = evaluate(`absoluteAssetUrl("${path}")`);
  evaluate('state.dataVersion="v2";');
  assert.equal(evaluate(`absoluteAssetUrl("${path}")`), first);
  assert.match(evaluate('absoluteAssetUrl("legacy.svg")'), /v=v2/);
});
run("Cached totals preserve deduplication after the production answer path", () => {
  evaluate('state.positions=[{id:"a",decisionKind:"checker",xgid:"shared"},{id:"b",decisionKind:"checker",xgid:"shared"}]; state.progress={}; state.current=state.positions[1];');
  evaluate('cachedTotalRecord(); publishStudySnapshot(applyStudyAnswer(state.progress,state.daily,state.current,"correct",quizDayKey())); publishStudySnapshot(applyStudyAnswer(state.progress,state.daily,state.current,"wrong",quizDayKey()));');
  assert.equal(evaluate('cachedTotalRecord().correct'), evaluate('totalRecord().correct'));
  assert.equal(evaluate('cachedTotalRecord().wrong'), evaluate('totalRecord().wrong'));
  assert.equal(evaluate('cachedTotalRecord().correct'), 1);
});

// Exercise the actual async loading path with a deterministic mock transport.
(async () => {
  context.AbortController = AbortController;
  let calls = 0;
  const path = "data/analysis/checker-1234567890abcdef1234567890abcdef.json";
  context.fetch = async () => {
    calls++;
    return {ok:true,json:async()=>({a:{candidates:[{rank:1,action:"13/8",equityLoss:0}]},b:{candidates:[]}})};
  };
  evaluate('analysisCache.clear()');
  const [a,b] = await evaluate(`Promise.all([loadPositionAnalysis({id:"a",analysisPath:"${path}"}),loadPositionAnalysis({id:"b",analysisPath:"${path}"})])`);
  assert.equal(calls,1);
  assert.equal(a.candidates[0].action,"13/8");
  assert.equal(b.candidates.length,0);
  evaluate('analysisCache.clear()');
  calls=0;
  context.fetch = async () => {
    calls++;
    if(calls<=2) throw new Error("offline");
    return {ok:true,json:async()=>({a:{candidates:[]}})};
  };
  await assert.rejects(evaluate(`loadPositionAnalysis({id:"a",analysisPath:"${path}"})`));
  await evaluate(`loadPositionAnalysis({id:"a",analysisPath:"${path}"})`);
  assert.equal(calls,3);
  console.log("ok - Analysis requests share chunks and recover after failed transport");
  // Skipping a question cancels the transport and never starts a fallback.
  const oldPath = "data/analysis/checker-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json";
  let cancelled = 0, attempts = 0;
  context.fetch = async (url, {signal}) => {
    attempts++;
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => {
      cancelled++; reject(new Error("cancelled"));
    }, {once:true}));
  };
  const stale = evaluate(`loadPositionAnalysis({id:"a",analysisPath:"${oldPath}"})`);
  const rejection = assert.rejects(stale);
  assert.equal(evaluate("analysisInFlight.size"),1);
  evaluate("cancelStaleAnalysis(new Set())");
  await rejection;
  assert.equal(cancelled,1);
  assert.equal(attempts,1,"cancelled requests must not retry");
  assert.equal(evaluate("analysisInFlight.size"),0);
  assert.equal(evaluate(`analysisCache.has("${oldPath}")`),false);
  console.log("ok - Cancel obsolete analysis without retry or retaining the request");
})().catch(error => {console.error(error);process.exitCode=1;});

run("Compact question index restores strings and exact numeric values", () => {
  const result = evaluate('decodeQuestionIndex({format:2,meta:{contentVersion:"v2",positionCount:1},fields:["id","decisionKind","analysisPath","errorLoss","sourceFolder","isNew"],strings:{decisionKind:["checker"],analysisPath:["data/analysis/checker-1234567890abcdef1234567890abcdef.json"],sourceFolder:[""]},rows:[["a",0,0,.123456789,0,false]]})');
  assert.equal(result.positions[0].decisionKind,"checker");
  assert.equal(result.positions[0].errorLoss,.123456789);
  assert.equal(result.positions[0].sourceFolder,"");
  assert.equal(result.positions[0].isNew,false);
  assert.throws(()=>evaluate('decodeQuestionIndex({format:2,meta:{contentVersion:"v2"},fields:["id","analysisPath"],strings:{},rows:[["a","bad"]]})'),/Invalid/);
});
run("Preload policy reduces speculative traffic on constrained connections", () => {
  context.window.navigator = {connection:{saveData:true}};
  assert.equal(evaluate("preloadPolicy().boards"),0);
  assert.equal(evaluate("preloadPolicy().analyses"),0);
  context.window.navigator = {connection:{effectiveType:"3g"}};
  assert.equal(evaluate("preloadPolicy().boards"),1);
  delete context.window.navigator;
  assert.equal(evaluate("preloadPolicy().boards"),3);
  const matchMedia=context.window.matchMedia;
  context.window.matchMedia=query=>({matches:query.includes("max-width")});
  assert.equal(evaluate("preloadPolicy().boards"),1);
  assert.equal(evaluate("preloadPolicy().analyses"),0);
  assert.equal(evaluate("preloadPolicy().answers"),false);
  assert.equal(evaluate("boardCacheLimit()"),4);
  assert.equal(evaluate("analysisCacheLimit()"),6);
  assert.equal(evaluate("cloudFlushDelay()"),15000);
  assert.equal(evaluate("cloudPollDelay()"),120000);
  context.document.hidden=true;
  assert.equal(evaluate("preloadPolicy().boards"),0);
  context.document.hidden=false;
  context.window.matchMedia=matchMedia;
  evaluate("noteNetworkPressure()");
  assert.equal(evaluate("preloadPolicy().boards"),0);
  evaluate("networkPressureUntil=0");
});

run("Atomic answer snapshots preserve previous counts and migrate legacy keys", () => {
  const snapshot = evaluate('applyStudyAnswer({legacy:{correct:2,wrong:3},"xgid:checker:abc":{correct:4,wrong:1}},{day:"2026-12-10",correct:1,wrong:2},{id:"legacy",decisionKind:"checker",xgid:"abc"},"correct","2026-12-11")');
  assert.equal(snapshot.progress["xgid:checker:abc"].correct,5);
  assert.equal(snapshot.progress["xgid:checker:abc"].wrong,3);
  assert.equal(snapshot.progress.legacy,undefined);
  assert.equal(snapshot.daily.correct,1);
  assert.equal(snapshot.daily.wrong,0);
});
run("Daily merge rejects stale days and invalid counters", () => {
  const merged = evaluate('mergeDaily({day:"2026-12-10",correct:100,wrong:100},{day:"2026-12-11",correct:2,wrong:1},{day:"2026-12-11",correct:1,wrong:3})');
  assert.equal(merged.correct,2);
  assert.equal(merged.wrong,3);
  assert.equal(evaluate('mergedRecord({correct:Infinity,wrong:-2}).correct'),0);
  assert.equal(evaluate('mergedRecord({correct:1.5,wrong:NaN}).wrong'),0);
});
run("Immutable analysis backup validates chunk boundaries", () => {
  assert.equal(evaluate('validAnalysisChunk({a:{candidates:[]}})'),true);
  assert.equal(evaluate('validAnalysisChunk({a:{candidates:null}})'),false);
  assert.equal(evaluate('validAnalysisChunk({})'),false);
});

run("Position classification is invariant under a complete colour reversal", () => {
  const results = evaluate(`(() => {
    const b=Array(26).fill(0); b[1]=2;b[2]=2;b[3]=2;b[4]=2;b[5]=2;b[6]=2;b[13]=3;b[0]=-1;b[19]=-5;b[20]=-5;b[24]=-4;
    const reversed=b.slice().reverse().map(n=>-n);
    return [classifyGamePhases({position:b,classification:"Position"}),classifyGamePhases({position:reversed,classification:"Position"}),classifyGamePhases({position:b,quizPosition:reversed,decisionKind:"take",classification:"Position"})];
  })()`);
  assert.deepEqual(Array.from(results[0]),Array.from(results[1]));
  assert.deepEqual(Array.from(results[1]),Array.from(results[2]));
  assert.deepEqual(Array.from(results[0]),["blitz"]);
});

run("Keyboard shortcuts do not interfere with focused controls or repeated events", () => {
  evaluate('elements.folderModal.hidden=true;elements.card.hidden=false;state.current={id:"a"};state.answered=false;judging=false;');
  assert.equal(evaluate('keyboardAction({key:"Enter"})'),"check");
  assert.equal(evaluate('keyboardAction({key:"p"})'),"pip");
  assert.equal(evaluate('keyboardAction({key:"n"})'),"skip");
  assert.equal(evaluate('keyboardAction({key:"Enter",target:{closest:()=>({})}})'),null);
  assert.equal(evaluate('keyboardAction({key:"n",repeat:true})'),null);
  assert.equal(evaluate('keyboardAction({key:"n",ctrlKey:true})'),null);
  evaluate('state.answered=true');
  assert.equal(evaluate('keyboardAction({key:"1"})'),"correct");
  assert.equal(evaluate('keyboardAction({key:"w"})'),"wrong");
  evaluate('elements.folderModal.hidden=false');
  assert.equal(evaluate('keyboardAction({key:"Escape",target:{closest:()=>({})}})'),"closeFilters");
  assert.equal(evaluate('keyboardAction({key:"n"})'),null);
  evaluate('elements.folderModal.hidden=true');
});
run("Board description includes side-relative checker locations without hidden analysis", () => {
  const description = evaluate(`describeBoard({decisionKind:"checker",position:[-1,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,-14,0],diceValues:[6,5],cubeValue:2})`);
  assert.match(description,/Black: point 1: 2/);
  assert.match(description,/White: point 1: 14; bar 1/);
  assert.match(description,/Dice 6 and 5/);
  assert.doesNotMatch(description,/PIP|equity|best/i);
});

run("Similar: transport distance, direction, context, and deterministic ranking", () => {
  evaluate(`
    const simBoard=Array(26).fill(0);
    for(const [p,n] of [[24,2],[13,5],[8,3],[6,5]]){simBoard[p]=n;simBoard[25-p]=-n;}
    const simNear=simBoard.slice();simNear[8]--;simNear[7]++;
    const simFar=simBoard.slice();simFar[24]-=2;simFar[20]+=2;simFar[13]-=3;simFar[10]+=3;
    const simBase={decisionKind:"checker",decisionType:"checker",matchLength:7,playerScore:2,opponentScore:3,cubeValue:1,cubeOwner:"center",diceValues:[6,1],classification:"Position"};
    const simA={...simBase,id:"A",xgid:"A",position:simBoard};
    const simB={...simBase,id:"B",xgid:"B",position:simNear};
    const simC={...simBase,id:"C",xgid:"C",position:simFar};
    const simDuplicate={...simA,id:"duplicate"};
    const simOther={...simA,id:"other",decisionKind:"double",decisionType:"cube"};
    const simUnlimited={...simA,id:"money",matchLength:0};
    const simDice={...simA,id:"dice",diceValues:[1,6]};
    const simScore={...simA,id:"score",playerScore:6,opponentScore:0};
    state.positions=[simA,simC,simDuplicate,simB,simOther];state.currentKind="checker";
    state.matchType="all";state.filters={task:false,unanswered:false,notYetCorrect:false,new:false};
    state.folderFilters=[];state.gamePhaseFilters=[];state.sortMode="similar";state.similarAnchorId="A";
    state.errorThreshold=50;
  `);
  assert.equal(evaluate("similarityDistance(simA,simA)"),0);
  assert.equal(evaluate("similarityDistance(simA,simDice)"),0);
  assert.equal(evaluate("similarityDistance(simA,simOther)"),Infinity);
  assert.ok(evaluate("similarityDistance(simA,simB)<similarityDistance(simA,simC)"));
  assert.ok(evaluate("similarityDistance(simA,simUnlimited)>0"));
  assert.ok(evaluate("similarityDistance(simA,simScore)>0"));
  assert.deepEqual(Array.from(evaluate("orderedPositions(activePool()).map(p=>p.id)")),["B","C"]);
  assert.equal(evaluate("nextPositionForCurrentSort(activePool(), 'B').id"),"C");
  assert.equal(evaluate("nextPositionForCurrentSort([simC], 'B').id"),"C");
  assert.equal(evaluate("nextPositionForCurrentSort(activePool(), 'C').id"),"B");
  assert.equal(evaluate("state.similarAnchorId"),"A");
  evaluate('state.sortMode="random";state.similarAnchorId=""');
});
run("Similar: Take/Pass uses the responder board and score; cube ignores dice",()=>{
  evaluate(`
    const simTakeA={...simA,decisionType:"cube",decisionKind:"take",quizPosition:simBoard,quizPlayerScore:3,quizOpponentScore:2};
    const simTakeB={...simTakeA,position:simFar,diceValues:[2,2],playerScore:6,opponentScore:0};
  `);
  assert.equal(evaluate("similarityDistance(simTakeA,simTakeB)"),0);
});
