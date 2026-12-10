import type { Document,Evidence } from "../wire/bundles.js";
import { digest } from "../wire/notation.js";
import { id,int,lex,many,obj,only,sha } from "../training/fields.js";
import { readRules,window,type Window } from "../training/policy.js";
import { boundaries,solveChain,type Chain } from "../training/chain.js";
import { bundlesFor,firstDiff,ordered,validateReferences,type BundleProof } from "./archive.js";
import { inspect,request,type Inspection } from "./inspect.js";

interface ChainSegment extends Window { station:string; refs:number[] }
interface ChainHandoff {
  from:string;
  to:string;
  tick:number;
  relation:{name:string;revision:number;publisher:string};
  trials:[string,string];
  refs:number[];
}
export interface ChainBody {
  schema:1;
  kind:"relay";
  label:string;
  rules:Inspection["rules"];
  request:Inspection["asked"];
  span:Window;
  segments:ChainSegment[];
  handoffs:ChainHandoff[];
  references:Evidence[];
  bundles:BundleProof[];
}
export interface ChainArchive { body:ChainBody; checksum:string }

function gather(view:Inspection,chain:Chain) {
  const found=new Map<string,Evidence>();
  const keep=(records:Evidence[])=>{
    const keys:string[]=[];
    for (const record of records) {
      const key=record.file+"/"+record.from;
      if (!found.has(key)) found.set(key,record);
      keys.push(key);
    }
    return keys;
  };
  const segments=chain.segments.map(segment=>{
    const saved=view.stations.find(row=>row.station===segment.station)!;
    const evidence=saved.pairs
      .filter(pair=>pair.end>segment.start && pair.start<segment.end)
      .flatMap(pair=>pair.proofs.flatMap(proof=>proof.evidence));
    return {station:segment.station,start:segment.start,end:segment.end,keys:keep(evidence)};
  });
  const handoffs=chain.handoffs.map(handoff=>{
    const observations=[handoff.relation.fromTrial,handoff.relation.toTrial].map((name,index)=>{
      const station=index===0?handoff.from:handoff.to;
      return view.audit.decisions.find(row=>row.row.station===station && row.row.name===name)!;
    });
    const evidence=[handoff.relation.origin,...observations.flatMap(row=>row.evidence)];
    return {
      from:handoff.from,to:handoff.to,tick:handoff.tick,
      relation:{name:handoff.relation.name,revision:handoff.relation.revision,
        publisher:handoff.relation.origin.publisher},
      trials:[handoff.relation.fromTrial,handoff.relation.toTrial] as [string,string],
      keys:keep(evidence),
    };
  });
  const references=[...found.values()].sort((a,b)=>lex(a.file,b.file)||a.from-b.from);
  const position=new Map(references.map((record,index)=>[record.file+"/"+record.from,index]));
  return {
    references,
    segments:segments.map(({keys,...segment})=>({...segment,refs:keys.map(key=>position.get(key)!)})),
    handoffs:handoffs.map(({keys,...handoff})=>({...handoff,refs:keys.map(key=>position.get(key)!)})),
  };
}

export function issueChain(view:Inspection,input:unknown):ChainArchive {
  const label=id(input,"archive label");
  if (!view.rules.joint) throw new Error("policy has no joint exercise");
  const found=boundaries(view.rules,view.audit.decisions,view.book.relays);
  const chain=solveChain(view.rules,view.stations,found.boundaries);
  if (!chain) throw new Error("no qualifying relay chain");
  const {references,segments,handoffs}=gather(view,chain);
  const body:ChainBody={schema:1,kind:"relay",label,rules:view.rules,request:view.asked,
    span:chain.span,segments,handoffs,references,bundles:bundlesFor(view,references)};
  return {body,checksum:digest(ordered(body))};
}

function readRefs(value:unknown,name:string) {
  return many(value,name,0,400000,entry=>int(entry,"reference index",0,399999));
}

export function openedChain(raw:unknown):ChainArchive {
  const data=obj(raw,"archive");
  only(data,["body","checksum"],"archive");
  const body=obj(data.body,"body");
  only(body,["schema","kind","label","rules","request","span","segments","handoffs","references","bundles"],"body");
  if (body.schema!==1 || body.kind!=="relay" || !Array.isArray(body.references) ||
    !Array.isArray(body.bundles)) throw new Error("invalid archive schema");
  id(body.label,"archive label");
  const rules=readRules(body.rules);
  if (!rules.joint) throw new Error("archive rules have no joint exercise");
  request(body.request);
  const span=obj(body.span,"span");
  only(span,["start","end"],"span");
  window(span.start,span.end);
  validateReferences(body);
  const segments=many(body.segments,"archive segments",1,60,entry=>{
    const row=obj(entry,"archive segment");
    only(row,["station","start","end","refs"],"archive segment");
    const bounds=window(row.start,row.end);
    return {station:id(row.station,"station"),...bounds,refs:readRefs(row.refs,"segment refs")};
  });
  if (segments.map(row=>row.station).join("")!==rules.joint.sequence.join("")) {
    throw new Error("archive segments do not match the joint sequence");
  }
  const handoffs=many(body.handoffs,"archive handoffs",1,60,entry=>{
    const row=obj(entry,"archive handoff");
    only(row,["from","to","tick","relation","trials","refs"],"archive handoff");
    const relation=obj(row.relation,"handoff relation");
    only(relation,["name","revision","publisher"],"handoff relation");
    const trials=many(row.trials,"handoff trials",2,2,entry=>id(entry,"observation"));
    return {
      from:id(row.from,"station"),to:id(row.to,"station"),tick:int(row.tick,"handoff tick",0,999999),
      relation:{name:id(relation.name,"relation"),revision:int(relation.revision,"revision",1,99999),
        publisher:id(relation.publisher,"publisher")},
      trials:[trials[0],trials[1]] as [string,string],
      refs:readRefs(row.refs,"handoff refs"),
    };
  });
  for (const [index,handoff] of handoffs.entries()) {
    if (handoff.from!==rules.joint.sequence[index] || handoff.to!==rules.joint.sequence[index+1]) {
      throw new Error("archive handoff does not match the joint sequence");
    }
  }
  const total=(body.references as unknown[]).length;
  for (const group of [...segments,...handoffs]) {
    if (group.refs.some(ref=>ref>=total)) throw new Error("archive reference index out of range");
  }
  const checksum=sha(data.checksum,"archive checksum");
  if (checksum!==digest(ordered(body))) throw new Error("archive changed");
  return {body:body as unknown as ChainBody,checksum};
}

function resolvable(reference:Evidence,bundles:BundleProof[],files:Document[]) {
  const expected=bundles.find(row=>row.file===reference.file && row.code===reference.bundle &&
    row.from<reference.from && row.to>reference.to);
  if (!expected) return false;
  const original=files.find(row=>row.label===reference.file);
  const bundle=original?.bundles.find(row=>row.accepted && row.from===expected.from &&
    row.to===expected.to && row.hash===expected.sha);
  return !!bundle?.lines.some(item=>item.evidence.from===reference.from &&
    item.evidence.to===reference.to && item.evidence.sha===reference.sha &&
    item.evidence.publisher===reference.publisher);
}

export function verifyChain(value:unknown,files:Document[]) {
  const old=openedChain(value);
  const missing:{segment:string;reference:Evidence}[]=[];
  old.body.references.forEach((reference,index)=>{
    if (resolvable(reference,old.body.bundles,files)) return;
    const where=[
      ...old.body.segments.filter(row=>row.refs.includes(index)).map(row=>"station:"+row.station),
      ...old.body.handoffs.filter(row=>row.refs.includes(index)).map(row=>"handoff:"+row.from+">"+row.to),
    ];
    for (const segment of where.length?where:["unattributed"]) missing.push({segment,reference});
  });
  const current=inspect(old.body.rules,files,old.body.request);
  let rebuild:ChainArchive|null=null;
  try {
    rebuild=issueChain(current,old.body.label);
  } catch {
    rebuild=null;
  }
  const field=rebuild ? firstDiff(old.body,rebuild.body,"body") : "body.span";
  return {
    verified:missing.length===0 && field===null && rebuild!==null && rebuild.checksum===old.checksum,
    field,missing,issue:old.body.label,current:rebuild?rebuild.checksum:null,
  };
}
