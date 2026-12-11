const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8").replace(/\nstart\(\);\s*$/,"\n");
const storage = new Map(), database = new Map();
let tail = Promise.resolve();
let denied = false;
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
function element(){return {hidden:false,textContent:"",dataset:{},classList:{add(){},remove(){},toggle(){}},style:{setProperty(){}},querySelector(){return element()},querySelectorAll(){return []},addEventListener(){},setAttribute(){},removeAttribute(){}}}
function tab(){
  const context = {console,URL,Date,Math,Promise,Map,Set,Image:function(){},window:{location:{href:"https://example.test/position-drill/"},setTimeout(){return 0},clearTimeout(){},navigator:{}},document:{getElementById(){return element()},querySelector(){return element()},querySelectorAll(){return []}},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}, transaction: (keys, updater)=>{
    const work = tail.then(()=>{
      if(denied) return {ok:false};
      const update=updater(new Map(keys.map(key=>[key,clone(database.get(key))])));
      for(const [key,value] of update.writes) database.set(key,clone(value));
      return {ok:true,result:clone(update.result)};
    });
    tail=work.catch(()=>{});
    return work;
  }};
  vm.createContext(context);
  vm.runInContext(source,context);
  vm.runInContext("updateLocalDB = transaction",context);
  return code=>vm.runInContext(code,context);
}
(async()=>{
  const a=tab(), b=tab();
  const position='{id:"legacy",decisionKind:"checker",xgid:"abc"}';
  database.set("yanagi-backgammon-quiz-progress-v1",{"xgid:checker:abc":{correct:3,wrong:2}});
  await Promise.all([a(`persistStudyAnswer(${position},"correct")`),b(`persistStudyAnswer(${position},"correct")`),a(`persistStudyAnswer(${position},"wrong")`)]);
  const record=database.get("yanagi-backgammon-quiz-progress-v1")["xgid:checker:abc"];
  assert.deepEqual(record,{correct:5,wrong:3});
  assert.deepEqual(JSON.parse(storage.get("yanagi-backgammon-quiz-progress-v1"))["xgid:checker:abc"],record);
  const daily=database.get("yanagi-backgammon-quiz-daily-v1");
  assert.equal(daily.correct,2); assert.equal(daily.wrong,1);
  denied=true;
  await b(`persistStudyAnswer(${position},"wrong")`);
  assert.equal(JSON.parse(storage.get("yanagi-backgammon-quiz-progress-v1"))["xgid:checker:abc"].wrong,4);
  console.log("ok - simultaneous study answers, legacy progress and denied database");
})().catch(error=>{console.error(error);process.exitCode=1});
