import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { readFile,rm,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "../src/wire/notation.js";
import { fixture,relayFixture,sheet,run } from "./example.js";

const setup=await fixture();
const command=new URL("../src/cli.js",import.meta.url).pathname;
const invoke=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[command,...args],{encoding:"utf8"}));
const source=["--manifest",setup.manifest];
const scope=[...source,"--policy",setup.policy,"--start","0","--end","50"];
const first=join(setup.folder,"old.json");
const current=join(setup.folder,"new.json");
try {
  const earlier=invoke("issue",...scope,"--cutoff","25","--name","Early","--out",first,"--width","1");
  const later=invoke("issue",...scope,"--cutoff","28","--name","Interim","--out",current,"--width","17");
  assert.equal(earlier.best.start,12);
  assert.equal(later.best.start,18);
  for (const archive of [first,current]) {
    assert.equal(invoke("verify",...source,"--archive",archive,"--width","27").verified,true);
  }
  const compare=invoke("compare","--prior",first,"--archive",current);
  assert.deepEqual(compare.lostCoverage,[{start:12,end:18}]);
  const record=invoke("original",...source,"--archive",first,"--ref","HillTwo")[0];
  const raw=await readFile(join(setup.folder,"north.log"));
  assert.equal(digest(raw.subarray(record.evidence.from,record.evidence.to)),record.evidence.sha);
  const rough=sheet("East","Rough",18,[run("Omitted","Hill","H1",0,50)]).subarray(0,-10);
  const received=sheet("East","Receive",20,[run("Saved","Hill","H1",0,50)]);
  await writeFile(join(setup.folder,"mix.log"),Buffer.concat([rough,Buffer.from("\n"),received]));
  const revised=join(setup.folder,"rev.json");
  await writeFile(revised,JSON.stringify({sources:[
    ...setup.files.map(({label,file})=>({label,file})),{label:"mixed",file:"mix.log"},
  ]}));
  const damaged=invoke("preview","--manifest",revised,"--policy",setup.policy,"--start","0",
    "--end","50","--cutoff","25","--width","3");
  const actual=damaged.sources.filter((row:{file:string})=>row.file==="mixed");
  assert.deepEqual(actual.map((row:{status:string})=>row.status),["incomplete","ready"]);
  assert.equal(damaged.line.best.start,12);
  console.log(JSON.stringify({first:earlier.label,second:later.label,verified:2,lost:compare.lostCoverage,
    source:record.evidence.file,acceptedBundles:actual.length}));
} finally {
  await rm(setup.folder,{recursive:true,force:true});
}

const joint=await relayFixture();
const chained=join(joint.folder,"chain.json");
try {
  const scope=["--manifest",joint.manifest,"--policy",joint.policy,"--start","0","--end","50","--cutoff","25"];
  const report=invoke("relay",...scope,"--width","13");
  assert.deepEqual(report.chain.span,{start:5,end:45});
  assert.equal(report.chain.handoffs[0].relation.name,"HandOne");
  assert.deepEqual(report.stations.map((row:{station:string})=>row.station),["Hill","River"]);
  const issued=invoke("relayissue",...scope,"--name","Chain","--out",chained,"--width","9");
  assert.deepEqual(issued.span,{start:5,end:45});
  assert.equal(invoke("relayverify","--manifest",joint.manifest,"--archive",chained,"--width","5").verified,true);
  const unused=new Set(["amend","confirm","echo","odd","late"]);
  const partial=join(joint.folder,"partial.json");
  await writeFile(partial,JSON.stringify({sources:[
    ...joint.files.filter(({label})=>!unused.has(label)).map(({label,file})=>({label,file})),
    {label:"ghost",file:"ghost.log"},
  ]}));
  const tolerant=invoke("relayverify","--manifest",partial,"--archive",chained,"--width","7");
  assert.equal(tolerant.verified,true);
  assert.equal(tolerant.unreadable.length,1);
  const noWitness=join(joint.folder,"nowitness.json");
  await writeFile(noWitness,JSON.stringify({sources:joint.files
    .filter(({label})=>label!=="wit").map(({label,file})=>({label,file}))}));
  const failed=spawnSync(process.execPath,[command,"relayverify","--manifest",noWitness,"--archive",chained]);
  assert.equal(failed.status,3);
  const missed=JSON.parse(failed.stdout.toString());
  assert.equal(missed.verified,false);
  assert.ok(missed.missing.some((row:{segment:string})=>row.segment==="handoff:Hill>River"));
  const bare=join(joint.folder,"bare.json");
  await writeFile(bare,JSON.stringify({sources:joint.files
    .filter(({label})=>!["wit","echo","odd","late"].includes(label)).map(({label,file})=>({label,file}))}));
  const empty=spawnSync(process.execPath,[command,"relay","--manifest",bare,"--policy",joint.policy,
    "--start","0","--end","50","--cutoff","25"]);
  assert.equal(empty.status,2);
  const ranges=JSON.parse(empty.stdout.toString());
  assert.equal(ranges.chain,null);
  assert.deepEqual(ranges.stations[0].intervals,[{start:5,end:35}]);
  console.log(JSON.stringify({chain:issued.label,span:issued.span,verified:true,
    handoff:report.chain.handoffs[0].relation.name,tolerated:tolerant.unreadable.length,
    missing:missed.missing.length}));
} finally {
  await rm(joint.folder,{recursive:true,force:true});
}
