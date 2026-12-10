import { boundaries,solveChain,type Chain } from "../training/chain.js";
import { gaps } from "../training/policy.js";
import type { Inspection } from "./inspect.js";

function named(chain:Chain|null,from:string,to:string,name:string,revision:number) {
  return !!chain?.handoffs.some(row=>row.from===from && row.to===to &&
    row.relation.name===name && row.relation.revision===revision);
}

export function relay(view:Inspection) {
  const joint=view.rules.joint;
  if (!joint) throw new Error("policy has no joint exercise");
  const scope={start:view.asked.start,end:view.asked.end};
  const found=boundaries(view.rules,view.audit.decisions,view.book.relays);
  const chain=solveChain(view.rules,view.stations,found.boundaries);
  return {
    cutoff:view.asked.cutoff,
    scope,
    joint,
    chain:chain ? {
      span:chain.span,
      segments:chain.segments.map(({station,start,end})=>({station,start,end})),
      handoffs:chain.handoffs.map(row=>({
        from:row.from,to:row.to,tick:row.tick,
        relation:{name:row.relation.name,revision:row.relation.revision,
          publisher:row.relation.origin.publisher},
        trials:[row.relation.fromTrial,row.relation.toTrial],
      })),
    } : null,
    boundaries:found.boundaries.map(boundary=>({
      from:boundary.from,
      to:boundary.to,
      ready:boundary.ticks.length>0,
      ticks:boundary.ticks,
      relations:boundary.relations.map(row=>({
        name:row.relation.name,
        revision:row.relation.revision,
        publisher:row.relation.origin.publisher,
        tick:row.relation.tick,
        trials:[row.relation.fromTrial,row.relation.toTrial],
        status:row.status,
        ...(row.side?{side:row.side}:{}),
        selected:named(chain,boundary.from,boundary.to,row.relation.name,row.relation.revision),
      })),
    })),
    unlinked:found.unlinked.map(row=>({
      name:row.name,revision:row.revision,publisher:row.origin.publisher,
      from:row.station,to:row.to,tick:row.tick,
    })),
    stations:joint.sequence.map(place=>{
      const saved=view.stations.find(row=>row.station===place)!;
      return {station:place,intervals:saved.intervals,missing:gaps(scope,saved.intervals)};
    }),
  };
}

export type RelayReport=ReturnType<typeof relay>;
