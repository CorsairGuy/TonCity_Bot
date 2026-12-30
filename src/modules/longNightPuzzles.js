'use strict';
// Каждый сосед BFS — один ход игры, независимо от пройденного числа клеток.
const MAX_STATES=500000;
function boardSize(board){const n=board?.size;if(!Number.isInteger(n)||n<2||n>20)throw Error('Некорректный размер головоломки');return n;}
function bfs(initial,key,neighbors,done){
  const states=[{state:initial,prev:-1,move:null}],seen=new Set([key(initial)]);
  for(let head=0;head<states.length;head++){
    const {state}=states[head];
    if(done(state)){const moves=[];for(let i=head;states[i].prev!==-1;i=states[i].prev)moves.push(states[i].move);return moves.reverse();}
    for(const next of neighbors(state)){
      const k=key(next.state);if(seen.has(k))continue;
      if(states.length>=MAX_STATES)throw Error('Слишком много вариантов головоломки');
      seen.add(k);states.push({state:next.state,prev:head,move:next.move});
    }
  }
  throw Error('Решение головоломки не найдено');
}
function solveSkating(board){
  const n=boardSize(board),{start,exit,drifts}=board;
  if(!start||!exit||!Array.isArray(drifts))throw Error('Некорректное поле катка');
  const valid=p=>Number.isInteger(p?.x)&&Number.isInteger(p?.y)&&p.x>=0&&p.x<n&&p.y>=0&&p.y<n;
  if(!valid(start)||!valid(exit)||drifts.some(p=>!valid(p)))throw Error('Некорректные клетки катка');
  const blocks=new Set(drifts.map(p=>`${p.x},${p.y}`));
  if(blocks.has(`${start.x},${start.y}`)||blocks.has(`${exit.x},${exit.y}`))throw Error('Сугроб занимает начало или финиш');
  return bfs({x:start.x,y:start.y},p=>`${p.x},${p.y}`,p=>{
    const out=[];for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){
      let x=p.x,y=p.y;while(!(x===exit.x&&y===exit.y)){
        const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=n||ny>=n||blocks.has(`${nx},${ny}`))break;x=nx;y=ny;
      }
      if(x!==p.x||y!==p.y)out.push({state:{x,y},move:{piece:0,x:dx,y:dy}});
    }return out;
  },p=>p.x===exit.x&&p.y===exit.y);
}
function solveSleigh(board){
  const n=boardSize(board),pieces=board.pieces;
  if(!Array.isArray(pieces)||!pieces.length||pieces.length>25)throw Error('Некорректное поле саней');
  if(pieces[0].vertical)throw Error('Сани должны двигаться горизонтально');
  const occupied=new Set();
  for(const p of pieces){
    if(!Number.isInteger(p?.x)||!Number.isInteger(p?.y)||!Number.isInteger(p?.length)||p.length<1||typeof p.vertical!=='boolean')throw Error('Некорректная фигура');
    for(let i=0;i<p.length;i++){const x=p.x+(p.vertical?0:i),y=p.y+(p.vertical?i:0),k=`${x},${y}`;if(x<0||y<0||x>=n||y>=n||occupied.has(k))throw Error('Фигуры пересекаются или выходят за поле');occupied.add(k);}
  }
  const init=pieces.map(p=>p.vertical?p.y:p.x);
  return bfs(init,s=>s.join(','),s=>{
    const out=[];
    for(let i=0;i<pieces.length;i++){
      const occupied=new Set();for(let j=0;j<pieces.length;j++){if(i===j)continue;const p=pieces[j];for(let z=0;z<p.length;z++)occupied.add(p.vertical?`${p.x},${s[j]+z}`:`${s[j]+z},${p.y}`);}
      const p=pieces[i],pos=s[i];
      for(const dir of [-1,1])for(let dist=1;;dist++){
        const check=dir<0?pos-dist:pos+p.length-1+dist;
        if(check<0||check>=n||occupied.has(p.vertical?`${p.x},${check}`:`${check},${p.y}`))break;
        const next=s.slice();next[i]=pos+dir*dist;out.push({state:next,move:{piece:i,x:p.vertical?0:dir*dist,y:p.vertical?dir*dist:0}});
      }
    }return out;
  },s=>s[0]+pieces[0].length===n);
}
function solvePuzzle(type,board){if(type==='skating')return solveSkating(board);if(type==='sleigh')return solveSleigh(board);throw Error('Неизвестная головоломка');}
module.exports={solvePuzzle,solveSkating,solveSleigh};
