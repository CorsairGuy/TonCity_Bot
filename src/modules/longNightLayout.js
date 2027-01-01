'use strict';
// Перестановка существующих построек. Исходные тарифы сверяются с ответом игры.
const near=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<=1;
const key=p=>`${p.x},${p.y}`;
const knownResidents=new Set(['lamplighter','baker','postmistress','skater','toymaker','twins','musician','tailor','cat','gardener','fisherman']);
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
 const bounds={minX:Math.min(...board.map(c=>c.x)),maxX:Math.max(...board.map(c=>c.x)),minY:Math.min(...board.map(c=>c.y)),maxY:Math.max(...board.map(c=>c.y))};
 const lamps=pieces.filter(p=>p.kind==='lantern');
 // До улучшения ёлка освещает квадрат вокруг себя; после него появляются лучи.
 // Проверяем обе геометрии по всему ответу, не предполагая стадию события.
 const shapes=Array.from({length:8},(_,r)=>[{radius:r,contains:p=>Math.abs(p.x)+Math.abs(p.y)<=r},{radius:r,contains:p=>Math.max(Math.abs(p.x),Math.abs(p.y))<=r}]).flat().filter(shape=>board.every(c=>!!c.lit===(shape.contains(c)||lamps.some(p=>near(c,p)))));
 if(!shapes.length)throw Error('Не удалось определить освещение ёлки: расчёт остановлен');
 // Если фонари скрывают различие, считаем гарантированно освещёнными только общие клетки.
 const treeLit=p=>shapes.every(shape=>shape.contains(p)),treeRadius=Math.min(...shapes.map(shape=>shape.radius)),treeAmbiguous=plots.some(p=>shapes.some(shape=>shape.contains(p)!==shapes[0].contains(p)));
 const lit=(p,positions)=>treeLit(p)||positions.some((v,i)=>pieces[i].kind==='lantern'&&near(p,v));
 const current=pieces.map(p=>({x:p.x,y:p.y}));
 function details(pos,extra=null){
  const all=extra?[...pieces,extra]:pieces,values=[];
  for(let i=0;i<all.length;i++){
   const p=all[i],at=pos[i],neighbors=all.map((q,j)=>({q,j})).filter(({j})=>j!==i&&near(at,pos[j]));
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
    case 'fisherman':granted=at.x===bounds.minX||at.x===bounds.maxX||at.y===bounds.minY||at.y===bounds.maxY;break;
   }
   const factor=p.kind==='cabin'?(1+.35*bakeries)*(granted?2:1):p.kind==='rink'?Math.pow(new Set(neighbors.map(n=>n.q.kind).filter(k=>k!=='lantern'&&k!=='rink')).size,2):0;
   values.push({granted,factor,lit:treeLit(at)||pos.some((v,j)=>all[j].kind==='lantern'&&near(at,v))});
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
 function evaluate(pos){
  const d=details(pos);let rate=treeRate,wishes=0;
  for(let i=0;i<pieces.length;i++){if(pieces[i].kind!=='lantern'&&!d[i].lit)return {rate:-Infinity,wishes:0};rate+=bases[i]*d[i].factor;if(pieces[i].kind==='cabin'&&d[i].granted)wishes++;}
  return {rate,wishes};
 }
 const score=pos=>evaluate(pos).rate;
 const expectedRate=score(current);
 if(!Number.isFinite(expectedRate)||Math.abs(expectedRate-island.rate)>Math.max(.05,island.rate*1e-6))throw Error('Модель не воспроизводит выработку острова: автоматический расчёт отключён');
 function virtual(kind,resident,at){
  if(!knownKinds.has(kind)||(kind==='cabin'&&!knownResidents.has(resident)))return null;
  if(!plots.some(p=>key(p)===key(at))||current.some(p=>key(p)===key(at)))return null;
  const extra={kind,resident:resident||null},pos=[...current,at],d=details(pos,extra);
  if((kind!=='lantern'&&!lit(at,current))||pieces.some((p,i)=>p.kind!=='lantern'&&!d[i].lit))return null;
  let rate=treeRate;for(let i=0;i<pieces.length;i++)rate+=bases[i]*d[i].factor;
  if(kind==='rink')rate+=7*d[pieces.length].factor;
  const currentWishes=pieces.reduce((sum,p,i)=>sum+(p.kind==='cabin'&&initialDetails[i].granted?1:0),0);
  const wishes=pieces.reduce((sum,p,i)=>sum+(p.kind==='cabin'&&d[i].granted?1:0),0)+(kind==='cabin'&&d[pieces.length].granted?1:0);
  const preserve=pieces.every((p,i)=>p.kind!=='cabin'||!initialDetails[i].granted||d[i].granted);
  const litFree=plots.filter(cell=>!pos.some(p=>key(p)===key(cell))&&(treeLit(cell)||pos.some((v,j)=>(j===pieces.length?kind:pieces[j].kind)==='lantern'&&near(cell,v)))).length;
  return {rate,wishes,currentWishes,preserve,ownGranted:kind==='cabin'?d[pieces.length].granted:true,ownFactor:d[pieces.length].factor,litFree};
 }
 return {pieces,plots,current,lit,score,evaluate,details,bases,virtual,treeRadius,treeAmbiguous};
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
function optimize(island,{iterations=120000,seed=912734,prioritizeWishes=true}={}){
 const m=prepare(island),initial=m.evaluate(m.current),current=initial.rate,minWishes=prioritizeWishes?initial.wishes:0;
 let best=current,bestWishes=initial.wishes,bestPos=m.current.map(p=>({...p})),state=seed>>>0;
 const rnd=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
 // Поиск может проходить через временно невыгодные варианты; итог не должен
 // уменьшать ни тепло, ни число уже исполненных желаний.
 const penalty=Math.max(1,current*.12),fitness=r=>Number.isFinite(r.rate)?r.rate-penalty*Math.max(0,minWishes-r.wishes):-Infinity;
 const better=r=>Number.isFinite(r.rate)&&r.wishes>=minWishes&&(r.rate>best+1e-6||(Math.abs(r.rate-best)<=1e-6&&r.wishes>bestWishes));
 function consider(pos,r){if(!better(r))return false;const moves=planMoves(m,pos);if(!moves)return false;best=r.rate;bestWishes=r.wishes;bestPos=pos.map(p=>({...p}));return true;}
 let pos=bestPos.map(p=>({...p})),value=fitness(initial);
 if(pos.length){for(let it=0;it<iterations;it++){
  if(it&&it%20000===0){pos=bestPos.map(p=>({...p}));value=fitness(m.evaluate(pos));}
  const before=pos.map(p=>({...p})),i=Math.floor(rnd()*pos.length),to=m.plots[Math.floor(rnd()*m.plots.length)];if(!to)break;
  const j=pos.findIndex(p=>key(p)===key(to));if(j===i)continue;
  const old=pos[i];pos[i]=to;if(j>=0)pos[j]=old;
  // Тройные циклы открывают варианты, недостижимые выгодными одиночными ходами.
  if(pos.length>=3&&rnd()<.15){let k=Math.floor(rnd()*pos.length);if(k!==i&&k!==j){const previous=pos[k];pos[k]=pos[i];pos[i]=previous;}}
  const result=m.evaluate(pos),next=fitness(result),temperature=Math.max(.15,Math.max(35,current*.025)*(1-(it%20000)/20000));
  if(Number.isFinite(next)&&(next>=value||rnd()<Math.exp((next-value)/temperature))){value=next;consider(pos,result);}else pos=before;
 }}
 // Детерминированная доводка проверяет каждый одиночный перенос и обмен,
 // чтобы не оставить очевидный выигрыш из-за случайного выбора ходов.
 for(let pass=0;pass<4&&bestPos.length;pass++){
  const base=bestPos.map(p=>({...p}));let improved=false;
  for(let i=0;i<base.length;i++)for(const target of m.plots){
   const j=base.findIndex(p=>key(p)===key(target));if(j===i)continue;
   const candidate=base.map(p=>({...p})),old=candidate[i];candidate[i]=target;if(j>=0)candidate[j]=old;
   if(consider(candidate,m.evaluate(candidate)))improved=true;
  }
  if(!improved)break;
 }
 const moves=planMoves(m,bestPos)||[];
 return {currentRate:current,estimatedRate:best,improvement:best-current,moves,positions:bestPos,iterations,treeRadius:m.treeRadius,wishesBefore:initial.wishes,wishesAfter:bestWishes,approximate:true};
}

module.exports={prepare,optimize,planMoves,supportsResident:name=>knownResidents.has(name)};
