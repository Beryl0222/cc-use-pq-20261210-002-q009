import assert from "node:assert/strict";
import { test } from "node:test";
import { readRules } from "../src/training/policy.js";
import { inspect } from "../src/reports/inspect.js";
import { relay } from "../src/reports/relay.js";
import { issueChain,openedChain,verifyChain } from "../src/reports/relay-archive.js";
import { ordered } from "../src/reports/archive.js";
import { digest } from "../src/wire/notation.js";
import { cancelRelay,check,jointRule,parse,query,relay as relayRow,relaySample,run,sample,sheet } from "./example.js";

test("joint chain needs exact relations, eligible observations and independent second channels",()=>{
  const view=inspect(jointRule,relaySample(),query);
  assert.deepEqual(view.overall.best,{start:12,end:35});
  const report=relay(view);
  assert.deepEqual(report.joint.sequence,["Hill","River"]);
  assert.deepEqual(report.chain!.span,{start:5,end:45});
  assert.deepEqual(report.chain!.segments,[
    {station:"Hill",start:5,end:25},
    {station:"River",start:25,end:45},
  ]);
  assert.deepEqual(report.chain!.handoffs,[
    {from:"Hill",to:"River",tick:25,
      relation:{name:"HandOne",revision:1,publisher:"Wit"},trials:["HillOne","RiverTwo"]},
  ]);
  const boundary=report.boundaries[0];
  assert.equal(boundary.ready,true);
  assert.deepEqual(boundary.ticks,[25,30]);
  const byName=new Map(boundary.relations.map(row=>[row.name,row]));
  assert.equal(byName.get("HandOne")!.selected,true);
  assert.equal(byName.get("HandTwo")!.status,"usable");
  assert.equal(byName.get("NoObs")!.status,"missing_observation");
  assert.equal(byName.get("NoObs")!.side,"from");
  assert.equal(byName.get("FarTick")!.status,"tick_outside");
  assert.equal(byName.get("Alone")!.status,"no_second_channel");
  assert.deepEqual(report.unlinked,[{name:"WrongWay",revision:1,publisher:"Wit",
    from:"River",to:"Hill",tick:20}]);
  const river=view.stations.find(row=>row.station==="River")!;
  assert.deepEqual(river.pairs.map(row=>[row.left,row.right]),[["R1","R2"]]);
  assert.equal(report.stations.length,2);
});

test("a relation received later cannot release the chain before its receipt",()=>{
  const early=relay(inspect(jointRule,relaySample(),query));
  assert.deepEqual(early.boundaries[0].ticks,[25,30]);
  assert.equal(early.chain!.handoffs[0].relation.name,"HandOne");
  const later=relay(inspect(jointRule,relaySample(),{...query,cutoff:28}));
  assert.deepEqual(later.boundaries[0].ticks,[25,28,30]);
  assert.deepEqual(later.chain!.span,{start:18,end:45});
  assert.equal(later.chain!.handoffs[0].relation.name,"LateHand");
  assert.equal(later.chain!.handoffs[0].tick,28);
});

test("cancelled and same-named relations leave the boundary to its owner",()=>{
  const fix=parse("fix",sheet("Wit","Fix",20,[cancelRelay("HandTwo","Hill","River")]));
  const view=inspect(jointRule,[...relaySample(),fix],query);
  assert.deepEqual(relay(view).boundaries[0].ticks,[25]);
  assert.equal(view.book.decisions.find(row=>row.ref==="relay/Hill/River/HandTwo"&&row.rev===2)?.result,
    "cancelled");
  const echo=view.book.decisions.find(row=>row.ref==="relay/Hill/River/HandOne"&&
    row.origin.publisher==="Echo");
  assert.equal(echo?.result,"other_owner");
  assert.equal(relay(view).boundaries[0].relations.some(row=>row.tick===15),false);
});

test("a missing segment still shows each station's passing range",()=>{
  const report=relay(inspect(jointRule,sample(),query));
  assert.equal(report.chain,null);
  assert.equal(report.boundaries[0].ready,false);
  assert.deepEqual(report.boundaries[0].relations,[]);
  assert.deepEqual(report.stations,[
    {station:"Hill",intervals:[{start:5,end:35}],missing:[{start:0,end:5},{start:35,end:50}]},
    {station:"River",intervals:[{start:12,end:45}],missing:[{start:0,end:12},{start:45,end:50}]},
  ]);
  assert.throws(()=>issueChain(inspect(jointRule,sample(),query),"Chain"),/no qualifying relay chain/);
  assert.throws(()=>relay(inspect(rule_without_joint(),sample(),query)),/no joint exercise/);
});

function rule_without_joint() {
  const copy=structuredClone(jointRule) as Record<string,unknown>;
  delete copy.joint;
  return copy;
}

test("relay entries respect roles, scope, ownership and revision order",()=>{
  const forged=parse("forged",sheet("East","Relay",19,[relayRow("Bad","Hill","River","HillOne","RiverTwo",25)]));
  const own=parse("own",sheet("Wit","Trial",19,[run("WitTrial","Hill","H1",0,30)]));
  const self=parse("self",sheet("Wit","Self",19,[relayRow("Looped","Hill","Hill","HillOne","HillThree",20)]));
  const away=parse("away",sheet("Wit","Away",19,[relayRow("Far","Hill","Lake","HillOne","RiverTwo",20)]));
  const skip=parse("skip",sheet("Wit","Skip",19,[relayRow("HandOne","Hill","River","HillOne","RiverTwo",25,3)]));
  const view=inspect(jointRule,[...relaySample(),forged,own,self,away,skip],query);
  const decision=(ref:string,rev:number)=>view.book.decisions.find(row=>row.ref===ref&&row.rev===rev);
  assert.equal(decision("relay/Hill/River/Bad",1)?.result,"unauthorised");
  assert.equal(decision("relay/Hill/River/Bad",1)?.note,"not a relay publisher");
  assert.equal(decision("trial/Hill/WitTrial",1)?.result,"unauthorised");
  assert.equal(decision("relay/Hill/Hill/Looped",1)?.note,"relay must bridge two stations");
  assert.equal(decision("relay/Hill/Lake/Far",1)?.note,"outside station scope");
  assert.equal(decision("relay/Hill/River/HandOne",3)?.result,"missing_revision");
  assert.equal(relay(view).chain!.handoffs[0].relation.name,"HandOne");
});

test("joint policy validates its sequence and relay role",()=>{
  const unknown=structuredClone(jointRule) as {joint:{sequence:string[]}};
  unknown.joint.sequence=["Hill","Lake"];
  assert.throws(()=>readRules(unknown),/unknown joint station/);
  const repeated=structuredClone(jointRule) as {joint:{sequence:string[]}};
  repeated.joint.sequence=["Hill","Hill"];
  assert.throws(()=>readRules(repeated),/duplicate joint station/);
  const single=structuredClone(jointRule) as {joint:{sequence:string[]}};
  single.joint.sequence=["Hill"];
  assert.throws(()=>readRules(single),/invalid item count/);
  assert.equal(readRules(jointRule).joint!.id,"PaperChain");
});

test("chained evidence archive round-trips and attributes each missing original to its segment",()=>{
  const documents=relaySample();
  const archive=issueChain(inspect(jointRule,documents,query),"Chain");
  assert.deepEqual(archive.body.span,{start:5,end:45});
  assert.deepEqual(archive.body.segments.map(row=>[row.station,row.start,row.end]),
    [["Hill",5,25],["River",25,45]]);
  assert.equal(archive.body.handoffs[0].relation.publisher,"Wit");
  assert.deepEqual(archive.body.references.map(row=>row.file),
    ["east","east","north","signed","signed","signed","signed","south","wit"]);
  assert.equal(verifyChain(archive,documents).verified,true);
  const unused=new Set(["amend","confirm","echo","odd","late"]);
  const thinned=documents.filter(row=>!unused.has(row.label));
  assert.equal(verifyChain(archive,thinned).verified,true);
  const noWitness=verifyChain(archive,documents.filter(row=>row.label!=="wit"));
  assert.equal(noWitness.verified,false);
  assert.deepEqual([...new Set(noWitness.missing.map(row=>row.segment))],["handoff:Hill>River"]);
  const noNorth=verifyChain(archive,documents.filter(row=>row.label!=="north"));
  assert.equal(noNorth.verified,false);
  assert.deepEqual([...new Set(noNorth.missing.map(row=>row.segment))],["station:Hill"]);
  const noChecks=verifyChain(archive,documents.filter(row=>row.label!=="signed"));
  assert.equal(noChecks.verified,false);
  assert.deepEqual([...new Set(noChecks.missing.map(row=>row.segment))].sort(),
    ["handoff:Hill>River","station:Hill","station:River"]);
});

test("relay archive tampering is caught by checksum and recompute",()=>{
  const documents=relaySample();
  const archive=issueChain(inspect(jointRule,documents,query),"Chain");
  const changed=structuredClone(archive);
  changed.body.handoffs[0].tick=26;
  assert.throws(()=>openedChain(changed),/archive changed/);
  changed.checksum=digest(ordered(changed.body));
  const result=verifyChain(changed,documents);
  assert.equal(result.verified,false);
  assert.match(result.field!,/^body\.handoffs\[0\]/);
  const swapped=structuredClone(archive);
  [swapped.body.segments[0],swapped.body.segments[1]]=[swapped.body.segments[1],swapped.body.segments[0]];
  swapped.checksum=digest(ordered(swapped.body));
  assert.throws(()=>openedChain(swapped),/joint sequence/);
});

const trio={
  event:"Trio",
  requiredDuration:5,
  stations:[
    {id:"AA",label:"甲台",channels:[
      {id:"A1",household:"Red",observer:"OA"},{id:"A2",household:"Blue",observer:"OB"}]},
    {id:"BB",label:"乙台",channels:[
      {id:"B1",household:"Red",observer:"OC"},{id:"B2",household:"Blue",observer:"OD"}]},
    {id:"CC",label:"丙台",channels:[
      {id:"C1",household:"Red",observer:"OE"},{id:"C2",household:"Blue",observer:"OF"}]},
  ],
  publishers:[
    {id:"OA",role:"observer",team:"T1",stations:["AA"]},
    {id:"OB",role:"observer",team:"T2",stations:["AA"]},
    {id:"OC",role:"observer",team:"T3",stations:["BB"]},
    {id:"OD",role:"observer",team:"T4",stations:["BB"]},
    {id:"OE",role:"observer",team:"T5",stations:["CC"]},
    {id:"OF",role:"observer",team:"T6",stations:["CC"]},
    {id:"RV",role:"reviewer",team:"T9",stations:["AA","BB","CC"]},
    {id:"WT",role:"relay",team:"T9",stations:["AA","BB","CC"]},
  ],
  joint:{id:"TrioChain",sequence:["AA","BB","CC"]},
};

function trioDocuments() {
  const trials=[
    run("TA1","AA","A1",0,100),run("TA2","AA","A2",0,100),
    run("TB1","BB","B1",0,50),run("TB2","BB","B2",0,50),
    run("TB3","BB","B1",55,100),run("TB4","BB","B2",55,100),
    run("TC1","CC","C1",0,100),run("TC2","CC","C2",0,100),
  ];
  const files:[string,Buffer][]=[
    ["oa",sheet("OA","P1",10,[trials[0]])],
    ["ob",sheet("OB","P2",10,[trials[1]])],
    ["oc",sheet("OC","P3",10,[trials[2],trials[4]])],
    ["od",sheet("OD","P4",10,[trials[3],trials[5]])],
    ["oe",sheet("OE","P5",10,[trials[6]])],
    ["of",sheet("OF","P6",10,[trials[7]])],
    ["rv",sheet("RV","Sign",20,trials.map((row,index)=>check("Accept"+index,row)))],
    ["wt",sheet("WT","Link",30,[
      relayRow("LegOne","AA","BB","TA1","TB1",30),
      relayRow("LegFar","BB","CC","TB3","TC1",60),
      relayRow("LegTwo","BB","CC","TB1","TC1",45),
    ])],
  ];
  return files.map(([label,bytes])=>parse(label,bytes));
}

test("a three-station chain routes around a gap in the middle station",()=>{
  const report=relay(inspect(trio,trioDocuments(),{start:0,end:100,cutoff:50}));
  assert.deepEqual(report.boundaries.map(row=>row.ticks),[[30],[45,60]]);
  assert.deepEqual(report.chain!.span,{start:0,end:100});
  assert.deepEqual(report.chain!.segments.map(row=>[row.station,row.start,row.end]),
    [["AA",0,30],["BB",30,45],["CC",45,100]]);
  assert.deepEqual(report.chain!.handoffs.map(row=>[row.relation.name,row.tick]),
    [["LegOne",30],["LegTwo",45]]);
  const archive=issueChain(inspect(trio,trioDocuments(),{start:0,end:100,cutoff:50}),"Trio");
  assert.equal(archive.body.handoffs.length,2);
  assert.equal(verifyChain(archive,trioDocuments()).verified,true);
});
