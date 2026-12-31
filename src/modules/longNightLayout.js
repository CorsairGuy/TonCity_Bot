'use strict';
// Перестановка существующих построек. Исходные тарифы сверяются с ответом игры.
const near=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<=1;
const key=p=>`${p.x},${p.y}`;
const knownResidents=new Set(['lamplighter','baker','postmistress','skater','toymaker','twins','musician','tailor','cat','gardener']);
const knownKinds=new Set(['cabin','lantern','bakery','rink','workshop']);
function prepare(island){
 if(!island?.running||!Array.isArray(island.board)||!Array.isArray(island.pieces)||!Number.isFinite(island.rate))throw Error('Игра не вернула действующий остров');
 const pieces=island.pieces.map(p=>({...p})), board=island.board, plots=board.filter(p=>p.ground==='plot').map(({x,y})=>({x,y}));
 if(!plots.length)throw Error('На острове нет доступных клеток');
 const unknownKinds=[...new Set(pieces.filter(p=>!knownKinds.has(p.kind)).map(p=>p.kind))];
 const unknownResidents=[...new Set(pieces.filter(p=>p.kind==='cabin'&&!knownResidents.has(p.resident)).map(p=>p.resident||'неизвестный'))];
 if(unknownKinds.length)throw Error(`Для построек ${unknownKinds.join(', ')} числовые бонусы ещё не сверены с игрой; расчёт отключён`);
 if(unknownResidents.length)throw Error(`Для жителей ${unknownResidents.join(', ')} условия ещё не сверены с игрой; расчёт отключён`);
 if(pieces.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||!plots.some(q=>key(p)===key(q))))throw Error('Некорректные координаты построек');
 if(new Set(pieces.map(key)).size!==pieces.length)throw Error('Несколько построек занимают одну клетку');
 const lamps=pieces.filter(p=>p.kind==='lantern');
 const radii=Array.from({length:8},(_,r)=>r).filter(r=>board.every(c=>!!c.lit===(Math.abs(c.x)+Math.abs(c.y)<=r||lamps.some(p=>near(c,p)))));
 if(!radii.length)throw Error('Не удалось определить освещение ёлки: расчёт остановлен');
 const treeRadius=Math.min(...radii);
 const lit=(p,positions)=>Math.abs(p.x)+Math.abs(p.y)<=treeRadius||positions.some((v,i)=>pieces[i].kind==='lantern'&&near(p,v));
 const current=pieces.map(p=>({x:p.x,y:p.y}));
 function details(pos){
  const values=[];
  for(let i=0;i<pieces.length;i++){
   const p=pieces[i],at=pos[i],neighbors=pieces.map((q,j)=>({q,j})).filter(({j})=>j!==i&&near(at,pos[j]));
   const cabins=neighbors.filter(x=>x.q.kind==='cabin'),bakeries=neighbors.filter(x=>x.q.kind==='bakery').length;
   const has=kind=>neighbors.some(x=>x.q.kind===kind), person=name=>cabins.some(x=>x.q.resident===name);
   let granted=false;
   switch(p.resident){
    case 'lamplighter':granted=near(at,{x:0,y:0});break;
    case 'baker':granted=bakeries>0;break;
    case 'postmistress':granted=cabins.length>=2;break;
    case 'skater':granted=has('rink');break;
    case 'toymaker':granted=has('workshop')&&!bakeries;break;
    case 'twins':granted=cabins.length===1;break;
    case 'musician':granted=has('bandstand')&&cabins.length>=3;break;
    case 'tailor':granted=person('toymaker');break;
    case 'cat':granted=(person('baker')||person('fisherman'))&&!has('rink');break;
    case 'gardener':granted=cabins.length===0;break;
   }
   const factor=p.kind==='cabin'?(1+.35*bakeries)*(granted?2:1):p.kind==='rink'?Math.pow(new Set(neighbors.map(n=>n.q.kind).filter(k=>k!=='lantern'&&k!=='rink')).size,2):0;
   values.push({granted,factor,lit:lit(at,pos)});
  }
  return values;
 }
 const initialDetails=details(current);const bases=pieces.map((p,i)=>{
  const d=initialDetails[i];
  if(p.kind==='cabin' && (!!p.granted!==d.granted||!d.lit||!Number.isFinite(p.rate)||d.factor<=0))throw Error('Желания или выработка жителей не совпали с расчётом: обновите данные');
  if((p.kind==='cabin'||p.kind==='rink')&&Number.isFinite(p.rate)&&d.factor>0)return p.rate/d.factor;
  if(p.kind==='rink'&&Number(p.rate)===0)return 7;
  return 0;
 });
 for(let i=0;i<pieces.length;i++)if(pieces[i].kind==='rink'&&Math.abs(bases[i]-7)>1e-6)throw Error('Бонус катка изменился: автоматический расчёт отключён');
 const treeRate=Number(island.tree?.rate)||0;
 const calculated=treeRate+pieces.reduce((s,p)=>s+(Number(p.rate)||0),0);
 if(Math.abs(calculated-island.rate)>Math.max(.05,island.rate*1e-6))throw Error('Суммарное тепло не совпало с ответом игры: автоматический расчёт отключён');
 function score(pos){
  const d=details(pos);let total=treeRate;
  for(let i=0;i<pieces.length;i++){if(pieces[i].kind!=='lantern'&&!d[i].lit)return -Infinity;total+=bases[i]*d[i].factor}
  return total;
 }
 const expectedRate=score(current);
 if(!Number.isFinite(expectedRate)||Math.abs(expectedRate-island.rate)>Math.max(.05,island.rate*1e-6))throw Error('Модель не воспроизводит выработку острова: автоматический расчёт отключён');
 return {pieces,plots,current,lit,score,treeRadius};
}
function planMoves(model,target){
 const pos=model.current.map(p=>({...p})), moves=[], seen=new Set();
 const occupied=p=>pos.findIndex(q=>key(q)===key(p));
 const equal=(a,b)=>a.x===b.x&&a.y===b.y;
 for(let step=0;step<model.pieces.length*8;step++){
  const todo=pos.map((p,i)=>equal(p,target[i])?-1:i).filter(i=>i>=0);
  if(!todo.length)return moves;
  const signature=pos.map(key).join('|');if(seen.has(signature))return null;seen.add(signature);
  let i=todo.find(j=>occupied(target[j])<0&&(model.pieces[j].kind==='lantern'||model.lit(target[j],pos)));
  let dest=i===undefined?null:target[i];
  if(i===undefined){
   for(const j of todo){const blocker=occupied(target[j]);if(blocker<0||blocker===j)continue;
    const temp=model.plots.find(p=>occupied(p)<0&&!target.some(q=>equal(p,q))&&(model.pieces[blocker].kind==='lantern'||model.lit(p,pos)));
    if(temp){i=blocker;dest=temp;break}
   }
  }
  if(i===undefined||!dest)return null;
  moves.push({piece:i,kind:model.pieces[i].kind,resident:model.pieces[i].resident||null,from:{...pos[i]},to:{...dest}});pos[i]={...dest};
 }
 return null;
}
function optimize(island,{iterations=120000,seed=912734}={}){
 const m=prepare(island), current=m.score(m.current);let best=current,bestPos=m.current.map(p=>({...p})),state=seed>>>0;
 const rnd=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
 let pos=bestPos.map(p=>({...p})),value=current;
 for(let it=0;it<iterations;it++){
  if(it && it%20000===0){pos=bestPos.map(p=>({...p}));value=best}
  const i=Math.floor(rnd()*pos.length),to=m.plots[Math.floor(rnd()*m.plots.length)];if(!to)break;
  const j=pos.findIndex(p=>key(p)===key(to));if(j===i)continue;
  const old=pos[i];pos[i]=to;if(j>=0)pos[j]=old;
  const next=m.score(pos),temperature=Math.max(.15,35*(1-(it%20000)/20000));
  if(Number.isFinite(next)&&(next>=value||rnd()<Math.exp((next-value)/temperature))){value=next;if(next>best+1e-7){const candidate=planMoves(m,pos);if(candidate){best=next;bestPos=pos.map(p=>({...p}))}}}
  else{pos[i]=old;if(j>=0)pos[j]=to}
 }
 const moves=planMoves(m,bestPos)||[];
 return {currentRate:current,estimatedRate:best,improvement:best-current,moves,positions:bestPos,iterations,treeRadius:m.treeRadius,approximate:true};
}
module.exports={prepare,optimize,planMoves};
