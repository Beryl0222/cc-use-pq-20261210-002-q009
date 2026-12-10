import type { Decision } from "./approval.js";
import type { Located,Relay } from "./entries.js";
import { lex } from "./fields.js";
import type { Rules,Window } from "./policy.js";
import type { StationView } from "./coverage.js";

export type RelationStatus = "usable"|"missing_observation"|"tick_outside"|"no_second_channel";
export interface RelationCheck {
  relation:Located<Relay>;
  status:RelationStatus;
  side?:"from"|"to";
}
export interface Boundary {
  from:string;
  to:string;
  relations:RelationCheck[];
  ticks:number[];
}
export interface Handoff {
  from:string;
  to:string;
  tick:number;
  relation:Located<Relay>;
}
export interface Segment extends Window { station:string }
export interface Chain {
  span:Window;
  segments:Segment[];
  handoffs:Handoff[];
}

function covers(decision:Decision,tick:number) {
  return decision.row.start<=tick && decision.row.end>=tick;
}

function independent(rules:Rules,decisions:Decision[],station:string,first:Decision,tick:number) {
  const place=rules.stations.find(row=>row.id===station)!;
  const team=new Map(rules.publishers.map(row=>[row.id,row.team]));
  const channel=(name:string)=>place.channels.find(row=>row.id===name)!;
  const left=channel(first.row.channel);
  return decisions.some(other=>{
    if (other.status!=="eligible" || other.row.station!==station || other.row.channel===first.row.channel) return false;
    const right=channel(other.row.channel);
    return right.household!==left.household && team.get(right.observer)!==team.get(left.observer) &&
      covers(other,tick);
  });
}

function assess(rules:Rules,decisions:Decision[],relation:Located<Relay>):RelationCheck {
  const sides:[side:"from"|"to",station:string,name:string][]=[
    ["from",relation.station,relation.fromTrial],
    ["to",relation.to,relation.toTrial],
  ];
  for (const [side,station,name] of sides) {
    const named=decisions.find(row=>row.row.station===station && row.row.name===name);
    if (!named || named.status!=="eligible") return {relation,status:"missing_observation",side};
    if (!covers(named,relation.tick)) return {relation,status:"tick_outside",side};
    if (!independent(rules,decisions,station,named,relation.tick)) {
      return {relation,status:"no_second_channel",side};
    }
  }
  return {relation,status:"usable"};
}

export function boundaries(rules:Rules,decisions:Decision[],relays:Located<Relay>[]) {
  const sequence=rules.joint!.sequence;
  const result:Boundary[]=[];
  const linked=new Set<Located<Relay>>();
  for (let index=1;index<sequence.length;index++) {
    const from=sequence[index-1],to=sequence[index];
    const checks=relays.filter(row=>row.station===from && row.to===to)
      .map(row=>assess(rules,decisions,row));
    for (const check of checks) linked.add(check.relation);
    checks.sort((a,b)=>a.relation.tick-b.relation.tick||a.relation.minute-b.relation.minute||
      lex(a.relation.origin.publisher,b.relation.origin.publisher)||lex(a.relation.name,b.relation.name));
    const usable=checks.filter(row=>row.status==="usable");
    const ticks=[...new Set(usable.map(row=>row.relation.tick))].sort((a,b)=>a-b);
    result.push({from,to,relations:checks,ticks});
  }
  return {boundaries:result,unlinked:relays.filter(row=>!linked.has(row))};
}

function chosen(boundary:Boundary,tick:number) {
  const options=boundary.relations.filter(row=>row.status==="usable" && row.relation.tick===tick);
  return options[0]?.relation;
}

function firstStart(intervals:Window[],tick:number,duration:number) {
  const found=intervals.find(row=>row.start<=tick-duration && tick<=row.end);
  return found ? found.start : null;
}

function linked(intervals:Window[],earlier:number,later:number,duration:number) {
  return intervals.some(row=>row.start<=earlier && later<=row.end && later-earlier>=duration);
}

function lastEnd(intervals:Window[],tick:number,duration:number) {
  const found=intervals.find(row=>row.start<=tick && tick+duration<=row.end);
  return found ? found.end : null;
}

function earlierPath(a:number[],b:number[]) {
  for (let index=0;index<Math.min(a.length,b.length);index++) {
    if (a[index]!==b[index]) return a[index]<b[index] ? -1 : 1;
  }
  return a.length-b.length;
}

export function solveChain(rules:Rules,views:StationView[],found:Boundary[]):Chain|null {
  const sequence=rules.joint!.sequence;
  const duration=rules.requiredDuration;
  const intervals=new Map(views.map(row=>[row.station,row.intervals]));
  interface State { t0:number; path:number[] }
  let previous=new Map<number,State>();
  for (const tick of found[0]?.ticks??[]) {
    const start=firstStart(intervals.get(sequence[0])??[],tick,duration);
    if (start!==null) previous.set(tick,{t0:start,path:[tick]});
  }
  for (let index=1;index<sequence.length-1 && previous.size;index++) {
    const current=new Map<number,State>();
    for (const tick of found[index].ticks) {
      let best:State|null=null;
      for (const [before,state] of previous) {
        if (!linked(intervals.get(sequence[index])??[],before,tick,duration)) continue;
        const candidate={t0:state.t0,path:[...state.path,tick]};
        if (!best || candidate.t0<best.t0 ||
          (candidate.t0===best.t0 && earlierPath(candidate.path,best.path)<0)) best=candidate;
      }
      if (best) current.set(tick,best);
    }
    previous=current;
  }
  let chain:Chain|null=null;
  for (const [tick,state] of previous) {
    const end=lastEnd(intervals.get(sequence[sequence.length-1])??[],tick,duration);
    if (end===null) continue;
    const path=[...state.path];
    const candidate:Chain={
      span:{start:state.t0,end},
      segments:sequence.map((station,index)=>({
        station,
        start:index===0?state.t0:path[index-1],
        end:index===sequence.length-1?end:path[index],
      })),
      handoffs:path.map((at,index)=>({
        from:sequence[index],to:sequence[index+1],tick:at,
        relation:chosen(found[index],at)!,
      })),
    };
    const span=candidate.span.end-candidate.span.start;
    const best=chain ? chain.span.end-chain.span.start : -1;
    if (!chain || span>best ||
      (span===best && (candidate.span.start<chain.span.start ||
        (candidate.span.start===chain.span.start &&
          earlierPath(candidate.segments.map(row=>row.end),chain.segments.map(row=>row.end))<0)))) {
      chain=candidate;
    }
  }
  return chain;
}
