'use strict';
// Перебор всех допустимых расстановок с отсечением занятых/тёмных клеток
// и перестановок неразличимых построек. Временной предел не выдаётся за доказательство.
const {prepare,planMoves}=require('./longNightLayout');
function exactSearch(island,{initialPlan=null,maxMs=7000,maxNodes=Number.MAX_SAFE_INTEGER,isCancelled=()=>false,onProgress=()=>{}}={}){
 const m=prepare(island),initial=m.evaluate(m.current),minWishes=initial.wishes;
 let bestRate=initial.rate,bestWishes=initial.wishes,bestPos=m.current.map(p=>({...p})),bestMoves=[],maxSeen=initial.rate;
 if(initialPlan?.positions?.length===m.pieces.length){const value=m.evaluate(initialPlan.positions),moves=planMoves(m,initialPlan.positions);if(moves&&value.wishes>=minWishes&&Number.isFinite(value.rate)&&value.rate>=bestRate){bestRate=value.rate;bestWishes=value.wishes;bestPos=initialPlan.positions.map(p=>({...p}));bestMoves=moves;}}
 const signature=i=>JSON.stringify([m.pieces[i].kind,m.pieces[i].resident??null,m.bases[i]]);
 // Сначала фонари, затем жители с наиболее ограниченными желаниями.
 const rank=p=>p.kind==='lantern'?0:p.kind==='cabin'?({lamplighter:1,fisherman:2,gardener:3,toymaker:4,twins:5,baker:6,skater:7,tailor:8,cat:9,postmistress:10}[p.resident]??11):12;
 const order=m.pieces.map((_,i)=>i).sort((a,b)=>rank(m.pieces[a])-rank(m.pieces[b])||signature(a).localeCompare(signature(b))||a-b);
 const prev=new Map(),predecessor=new Map();for(const i of order){const sig=signature(i);if(prev.has(sig))predecessor.set(i,prev.get(sig));prev.set(sig,i);}
 const positions=m.current.map(p=>({...p})),assigned=new Array(m.pieces.length).fill(-1),used=new Uint8Array(m.plots.length),started=Date.now();
 const maxNodeCount=Number.isFinite(maxNodes)?BigInt(maxNodes):null,numberOrString=n=>n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):n.toString();
 const adjacent=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<=1;
 const nearby=m.plots.map(p=>m.plots.map((q,j)=>adjacent(p,q)?j:-1).filter(j=>j>=0));
 const corners={minX:Math.min(...island.board.map(p=>p.x)),maxX:Math.max(...island.board.map(p=>p.x)),minY:Math.min(...island.board.map(p=>p.y)),maxY:Math.max(...island.board.map(p=>p.y))};
 const safeBounds=m.bases.every(n=>Number.isFinite(n)&&n>=0);
 const totalBakeries=m.pieces.filter(p=>p.kind==='bakery').length,totalKinds=new Set(m.pieces.map(p=>p.kind).filter(k=>k!=='lantern'&&k!=='rink')).size;
 // Оптимистичная граница: каждое ещё не поставленное здание получает лучшие
 // возможные соседства. Она может завышать тепло, но не должна занижать его.
 function upperBound(){
  let rate=Number(island.tree?.rate)||0,wishes=0;const remaining={cabin:0,bakery:0,rink:0,workshop:0};
  for(let i=0;i<m.pieces.length;i++)if(assigned[i]<0&&remaining[m.pieces[i].kind]!==undefined)remaining[m.pieces[i].kind]++;
  for(let i=0;i<m.pieces.length;i++){
   const piece=m.pieces[i],slot=assigned[i];
   if(piece.kind==='cabin'){
    if(slot<0){rate+=m.bases[i]*2*(1+.35*Math.min(8,totalBakeries));wishes++;continue;}
    const p=m.plots[slot];let cabins=0,bakeries=0,rinks=0,workshops=0;
    for(let j=0;j<m.pieces.length;j++)if(j!==i&&assigned[j]>=0&&adjacent(p,m.plots[assigned[j]])){const kind=m.pieces[j].kind;if(kind==='cabin')cabins++;else if(kind==='bakery')bakeries++;else if(kind==='rink')rinks++;else if(kind==='workshop')workshops++;}
    const free=nearby[slot].reduce((n,j)=>n+(!used[j]?1:0),0),maxBakeries=bakeries+Math.min(remaining.bakery,free);let possible=true;
    switch(piece.resident){
     case 'lamplighter':possible=adjacent(p,{x:0,y:0});break;
     case 'fisherman':possible=p.x===corners.minX||p.x===corners.maxX||p.y===corners.minY||p.y===corners.maxY;break;
     case 'gardener':possible=cabins===0;break;
     case 'twins':possible=cabins<=1&&(cabins===1||(remaining.cabin>0&&free>0));break;
     case 'postmistress':possible=cabins+Math.min(remaining.cabin,free)>=2;break;
     case 'baker':possible=bakeries>0||(remaining.bakery>0&&free>0);break;
     case 'skater':possible=rinks>0||(remaining.rink>0&&free>0);break;
     case 'toymaker':possible=bakeries===0&&(workshops>0||(remaining.workshop>0&&free>0));break;
    }
    if(possible)wishes++;rate+=m.bases[i]*(possible?2:1)*(1+.35*maxBakeries);
   }else if(piece.kind==='rink'){
    if(slot<0){rate+=7*Math.min(8,totalKinds)**2;continue;}
    const p=m.plots[slot],types=new Set(),pending=new Set();for(let j=0;j<m.pieces.length;j++){const kind=m.pieces[j].kind;if(kind==='lantern'||kind==='rink')continue;if(assigned[j]<0)pending.add(kind);else if(adjacent(p,m.plots[assigned[j]]))types.add(kind);}
    for(const kind of types)pending.delete(kind);const free=nearby[slot].reduce((n,j)=>n+(!used[j]?1:0),0);rate+=7*Math.min(8,types.size+Math.min(pending.size,free))**2;
   }
  }
  return{rate,wishes};
 }
 let nodes=0n,examined=0n,pruned=0n,complete=true,cancelled=false,lastProgress=started;
 function visit(depth){
  nodes++;if((nodes&255n)===0n){const now=Date.now();if(now-lastProgress>=1500){lastProgress=now;onProgress({nodes:numberOrString(nodes),examined:numberOrString(examined),pruned:numberOrString(pruned),bestRate,bestWishes,elapsedMs:now-started});}if(isCancelled()){cancelled=true;complete=false;return;}if(now-started>=maxMs){complete=false;return;}}if(maxNodeCount!==null&&nodes>maxNodeCount){complete=false;return;}

  if(safeBounds&&depth>0&&depth<order.length){const bound=upperBound();if(bound.wishes<minWishes||bound.rate<bestRate-1e-6){pruned++;return;}}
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
 return {currentRate:initial.rate,estimatedRate:bestRate,improvement:bestRate-initial.rate,moves:bestMoves,positions:bestPos,treeRadius:m.treeRadius,wishesBefore:minWishes,wishesAfter:bestWishes,approximate:!proven,exhaustive:complete,lightingAmbiguous:m.treeAmbiguous,cancelled,examined:numberOrString(examined),pruned:numberOrString(pruned),searchNodes:numberOrString(nodes)};
}
module.exports={exactSearch};
