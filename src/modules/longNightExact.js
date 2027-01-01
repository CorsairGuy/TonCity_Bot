'use strict';
// Перебор всех допустимых расстановок с отсечением занятых/тёмных клеток
// и перестановок неразличимых построек. Временной предел не выдаётся за доказательство.
const {prepare,planMoves}=require('./longNightLayout');
function exactSearch(island,{initialPlan=null,maxMs=7000,maxNodes=Number.MAX_SAFE_INTEGER,isCancelled=()=>false,onProgress=()=>{}}={}){
 const m=prepare(island),initial=m.evaluate(m.current),minWishes=initial.wishes;
 let bestRate=initial.rate,bestWishes=initial.wishes,bestPos=m.current.map(p=>({...p})),bestMoves=[],maxSeen=initial.rate;
 if(initialPlan?.positions?.length===m.pieces.length){const value=m.evaluate(initialPlan.positions),moves=planMoves(m,initialPlan.positions);if(moves&&value.wishes>=minWishes&&Number.isFinite(value.rate)&&value.rate>=bestRate){bestRate=value.rate;bestWishes=value.wishes;bestPos=initialPlan.positions.map(p=>({...p}));bestMoves=moves;}}
 const signature=i=>JSON.stringify([m.pieces[i].kind,m.pieces[i].resident??null,m.bases[i]]);
 const order=m.pieces.map((_,i)=>i).sort((a,b)=>(m.pieces[a].kind==='lantern'?0:1)-(m.pieces[b].kind==='lantern'?0:1)||signature(a).localeCompare(signature(b))||a-b);
 const prev=new Map(),predecessor=new Map();for(const i of order){const sig=signature(i);if(prev.has(sig))predecessor.set(i,prev.get(sig));prev.set(sig,i);}
 const positions=m.current.map(p=>({...p})),assigned=new Array(m.pieces.length).fill(-1),used=new Uint8Array(m.plots.length),started=Date.now();
 const maxNodeCount=Number.isFinite(maxNodes)?BigInt(maxNodes):null,numberOrString=n=>n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):n.toString();
 let nodes=0n,examined=0n,complete=true,cancelled=false,lastProgress=started;
 function visit(depth){
  nodes++;if((nodes&255n)===0n){const now=Date.now();if(now-lastProgress>=1500){lastProgress=now;onProgress({nodes:numberOrString(nodes),examined:numberOrString(examined),bestRate,bestWishes,elapsedMs:now-started});}if(isCancelled()){cancelled=true;complete=false;return;}if(now-started>=maxMs){complete=false;return;}}if(maxNodeCount!==null&&nodes>maxNodeCount){complete=false;return;}

  if(depth===order.length){examined++;const value=m.evaluate(positions);if(!Number.isFinite(value.rate)||value.wishes<minWishes)return;
   if(value.rate>maxSeen)maxSeen=value.rate;
   if(value.rate<bestRate-1e-6||(Math.abs(value.rate-bestRate)<=1e-6&&value.wishes<=bestWishes))return;
   const moves=planMoves(m,positions);if(!moves)return;
   bestRate=value.rate;bestWishes=value.wishes;bestPos=positions.map(p=>({...p}));bestMoves=moves;return;
  }
  const i=order[depth],before=predecessor.get(i),start=before===undefined?0:assigned[before]+1;
  for(let j=start;j<m.plots.length;j++){
   if(used[j])continue;const plot=m.plots[j];
   if(m.pieces[i].kind!=='lantern'&&!m.lit(plot,positions))continue;
   used[j]=1;assigned[i]=j;positions[i]=plot;visit(depth+1);used[j]=0;assigned[i]=-1;
   if(!complete)return;
  }
 }
 visit(0);
 const proven=complete&&!m.treeAmbiguous&&maxSeen<=bestRate+1e-6;
 return {currentRate:initial.rate,estimatedRate:bestRate,improvement:bestRate-initial.rate,moves:bestMoves,positions:bestPos,treeRadius:m.treeRadius,wishesBefore:minWishes,wishesAfter:bestWishes,approximate:!proven,exhaustive:complete,lightingAmbiguous:m.treeAmbiguous,cancelled,examined:numberOrString(examined),searchNodes:numberOrString(nodes)};
}
module.exports={exactSearch};
