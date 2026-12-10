import type { Evidence, Line } from "../wire/bundles.js";
import { id,int,sha,valueText } from "./fields.js";
import { window,type Window } from "./policy.js";

interface Base {
  name:string;
  revision:number;
  station:string;
}

export interface Exercise extends Base,Window {
  kind:"trial";
  channel:string;
  passed:boolean;
  comment:string;
}
export interface Review extends Base {
  kind:"review";
  trial:string;
  trialRevision:number;
  verdict:"accept"|"reject";
  frame:string;
}
export interface Relay extends Base {
  kind:"relay";
  to:string;
  fromTrial:string;
  toTrial:string;
  tick:number;
  note:string;
}
export interface Cancellation extends Base {
  kind:"cancel";
  type:"trial"|"review"|"relay";
  to?:string;
  reason:string;
}

export type Entry=Exercise|Review|Relay|Cancellation;
export type Located<T extends Entry=Entry>=T & { origin:Evidence; minute:number };

export function subject(row: Entry) {
  if (row.kind==="relay") return "relay/"+row.station+"/"+row.to+"/"+row.name;
  if (row.kind==="cancel" && row.type==="relay") return "relay/"+row.station+"/"+row.to+"/"+row.name;
  return (row.kind==="cancel"?row.type:row.kind)+"/"+row.station+"/"+row.name;
}

export function parseEntry(row:Line,minute:number): Located {
  const [kind,name,revision,station,...rest]=row.fields;
  const base={name:id(name,"entry"),revision:int(revision,"revision",1,99999),
    station:id(station,"station"),origin:row.evidence,minute};
  if (kind==="TRIAL" && rest.length===5) {
    const [channel,start,end,result,comment]=rest;
    if (result!=="pass" && result!=="fail") throw new Error("unknown trial result");
    return {...base,kind:"trial",channel:id(channel,"channel"),...window(start,end),
      passed:result==="pass",comment:valueText(comment,"trial comment")};
  }
  if (kind==="CHECK" && rest.length===4) {
    const [trial,rev,verdict,frame]=rest;
    if (verdict!=="accept" && verdict!=="reject") throw new Error("unknown check result");
    return {...base,kind:"review",trial:id(trial,"trial"),trialRevision:int(rev,"trial revision",1,99999),
      verdict,frame:sha(frame,"trial proof")};
  }
  if (kind==="RELAY" && rest.length===5) {
    const [to,fromTrial,toTrial,tick,note]=rest;
    return {...base,kind:"relay",to:id(to,"station"),fromTrial:id(fromTrial,"observation"),
      toTrial:id(toTrial,"observation"),tick:int(tick,"handoff tick",0,999999),
      note:valueText(note,"relay note")};
  }
  if (kind==="CANCEL" && rest.length===3 && rest[0]==="relay") {
    const [,to,reason]=rest;
    return {...base,kind:"cancel",type:"relay",to:id(to,"station"),reason:valueText(reason,"withdrawal reason")};
  }
  if (kind==="CANCEL" && rest.length===2) {
    const [type,reason]=rest;
    if (type!=="trial" && type!=="review") throw new Error("unknown cancellation subject");
    return {...base,kind:"cancel",type,reason:valueText(reason,"withdrawal reason")};
  }
  throw new Error("unknown row shape");
}
