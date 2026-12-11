// Similar: deterministic distance between original, player-relative question
// boards. No candidate answers, error loss or study record enters the metric.
const SIMILAR_WEIGHTS = Object.freeze({
  checker: Object.freeze({board:40, structure:25, pip:15, score:10, cube:5, dice:5}),
  cube: Object.freeze({board:40, structure:25, pip:10, score:20, cube:5, dice:0}),
});
const similarFeatureCache = new WeakMap();
let similarDistanceCache = null;
const clampUnit = n => Math.max(0, Math.min(1, n));

function similarityFeatures(position) {
  if (!position || typeof position !== "object") return null;
  if (similarFeatureCache.has(position)) return similarFeatureCache.get(position);
  const kind = decisionKind(position), take = kind === "take";
  const board = take && Array.isArray(position.quizPosition) ? position.quizPosition : position.position;
  if (!Array.isArray(board) || board.length !== 26 || board[0] > 0 || board[25] < 0 ||
      !board.every(n => Number.isInteger(n) && Math.abs(n) <= 15)) return null;
  const sides = [1,-1].map(sign => {
    // 0=borne off, 25=bar, 1..24=each player's own points.
    const counts = Array.from({length:26}, (_,p) =>
      p === 0 ? 0 : Math.max(0, sign * board[sign === 1 ? p : 25-p]));
    const on = counts.reduce((sum,n) => sum+n,0);
    if (on > 15 || on === 0) return null;
    counts[0] = 15-on;
    let pip=0, blots=0, made=0, homeMade=0, anchors=0, longest=0, run=0, rear=0;
    for(let p=1;p<=25;p++) {
      const n=counts[p]; pip+=n*p;
      if(n)rear=p;
      if(p<=24) {
        if(n===1)blots++;
        if(n>=2) {
          made++; if(p<=6)homeMade++; if(p>=18)anchors++;
          longest=Math.max(longest,++run);
        } else run=0;
      }
    }
    return {counts,pip,structure:[blots/15,made/7,homeMade/6,anchors/7,longest/7,rear/25,counts[25]/15,counts[0]/15]};
  });
  if(sides.some(s=>!s))return null;
  const length=Number(position.matchLength),type=positionMatchType(position);
  const scores=[take?position.quizPlayerScore:position.playerScore,
                take?position.quizOpponentScore:position.opponentScore];
  const away=type==="unlimited" ? null : scores.map(n=>n!=null && Number.isFinite(Number(n)) && length-Number(n)>0 ? length-Number(n):null);
  const cubeValue=Number(position.cubeValue);
  const owner=position.cubeOwner==="center"?"center":
    position.cubeOwner==="onRoll"?(take?"opponent":"self"):
    position.cubeOwner==="opponent"?(take?"self":"opponent"):null;
  const dice=Array.isArray(position.diceValues) && position.diceValues.length===2 &&
    position.diceValues.every(n=>Number.isInteger(n)&&n>=1&&n<=6)
    ? position.diceValues.slice().sort((a,b)=>a-b):null;
  const features={kind,sides,phase:classifyPositionFeatures(position),type,away,
    cube:Number.isFinite(cubeValue)&&cubeValue>0?Math.log2(cubeValue):null,
    owner,crawford:!!position.isCrawford,postCrawford:!!position.isPostCrawford,dice};
  similarFeatureCache.set(position,features);
  return features;
}

function meanDifference(left,right) {
  return left.reduce((sum,n,i)=>sum+Math.abs(n-right[i]),0)/left.length;
}

// Transport recognizes small moves as small changes; local occupancy
// preserves tactically important point-making and blots.
function checkerDistributionDistance(a,b) {
  let cumulative=0, transport=0, occupancy=0;
  for(let p=0;p<=25;p++) {
    const difference=a[p]-b[p];
    occupancy+=Math.abs(difference);
    cumulative+=difference;
    if(p<25)transport+=Math.abs(cumulative);
  }
  return 0.6*clampUnit(transport/(15*25))+0.4*clampUnit(occupancy/30);
}

function relativeDifference(a,b,scale) {
  if(a==null||b==null)return a===b?0:0.5;
  return clampUnit(Math.abs(a-b)/scale);
}

function similarityDistance(reference,candidate) {
  const a=similarityFeatures(reference),b=similarityFeatures(candidate);
  if(!a||!b||a.kind!==b.kind)return Infinity;
  const w=a.kind==="checker"?SIMILAR_WEIGHTS.checker:SIMILAR_WEIGHTS.cube;
  const board=(checkerDistributionDistance(a.sides[0].counts,b.sides[0].counts)+
    checkerDistributionDistance(a.sides[1].counts,b.sides[1].counts))/2;
  const tags=new Set([...a.phase,...b.phase]);
  const tagDistance=tags.size?1-a.phase.filter(tag=>b.phase.includes(tag)).length/tags.size:0;
  const raceMismatch=a.phase.includes("race")!==b.phase.includes("race")?1:0;
  const structure=0.5*(meanDifference(a.sides[0].structure,b.sides[0].structure)+
    meanDifference(a.sides[1].structure,b.sides[1].structure))/2+0.25*tagDistance+0.25*raceMismatch;
  const pipA=a.sides.map(s=>s.pip),pipB=b.sides.map(s=>s.pip);
  const pip=0.5*(relativeDifference(pipA[0],pipB[0],100)+relativeDifference(pipA[1],pipB[1],100))/2+
    0.5*relativeDifference(pipA[0]-pipA[1],pipB[0]-pipB[1],100);
  const score=a.type!==b.type?1:a.type==="unlimited"?0:
    (relativeDifference(a.away[0]===null?null:Math.log2(a.away[0]),b.away[0]===null?null:Math.log2(b.away[0]),4)+
     relativeDifference(a.away[1]===null?null:Math.log2(a.away[1]),b.away[1]===null?null:Math.log2(b.away[1]),4))/2;
  const cube=0.5*relativeDifference(a.cube,b.cube,4)+0.3*(a.owner===b.owner?0:a.owner===null||b.owner===null?0.5:1)+
    0.2*(a.crawford===b.crawford&&a.postCrawford===b.postCrawford?0:1);
  const dice=a.dice&&b.dice?0.75*meanDifference(a.dice,b.dice)/5+
    0.25*((a.dice[0]===a.dice[1])!==(b.dice[0]===b.dice[1])?1:0):a.dice===b.dice?0:0.5;
  return (w.board*board+w.structure*structure+w.pip*pip+w.score*score+w.cube*cube+w.dice*dice)/100;
}

function similarAnchorPosition() {
  return state.positions.find(p=>p.id===state.similarAnchorId && decisionKind(p)===state.currentKind) || null;
}

function sameSimilarQuestion(a,b) {
  return a.id===b.id || (a.xgid && b.xgid && a.xgid===b.xgid && decisionKind(a)===decisionKind(b));
}

function similarCandidates(pool) {
  let anchor=similarAnchorPosition();
  if(!anchor||!similarityFeatures(anchor)) {
    // A missing reference or changed decision type starts a new group.
    anchor=pool.find(p=>similarityFeatures(p))||null;
    if(!anchor)return [];
    state.similarAnchorId=anchor.id;
    saveSettings();
  }
  return pool.filter(p=>!sameSimilarQuestion(anchor,p)&&similarityFeatures(p));
}

function cachedSimilarityDistance(anchor,candidate) {
  if(!similarDistanceCache||similarDistanceCache.anchor!==anchor) {
    similarDistanceCache={anchor,values:new WeakMap()};
  }
  const values=similarDistanceCache.values;
  if(!values.has(candidate))values.set(candidate,similarityDistance(anchor,candidate));
  return values.get(candidate);
}

function compareSimilarPositions(anchor,left,right) {
  const a=cachedSimilarityDistance(anchor,left),b=cachedSimilarityDistance(anchor,right);
  if(a!==b)return a<b?-1:1;
  return compareNaturalText(left.id,right.id);
}

function orderSimilarPositions(pool) {
  const anchor=similarAnchorPosition();
  if(!anchor)return [];
  const eligible=pool.filter(p=>!sameSimilarQuestion(anchor,p)&&decisionKind(p)===decisionKind(anchor)&&similarityFeatures(p));
  for(const p of eligible)cachedSimilarityDistance(anchor,p);
  return eligible.sort((a,b)=>compareSimilarPositions(anchor,a,b));
}
