'use strict';
const assert=require('node:assert/strict');
const {prepare,optimize}=require('../../src/modules/longNightLayout');
const board=[];for(let y=-3;y<=3;y++)for(let x=-3;x<=3;x++)board.push({x,y,ground:x===0&&y===0?'tree':'plot',lit:Math.abs(x)+Math.abs(y)<=2});
const island={running:true,day:4,fire:1,tree:{rate:14},board,pieces:[
 {kind:'cabin',resident:'baker',level:4,x:-2,y:0,lit:true,granted:false,rate:38},
 {kind:'cabin',resident:'lamplighter',level:4,x:1,y:0,lit:true,granted:true,rate:76},
 {kind:'bakery',x:0,y:2,lit:true,granted:false,rate:0}
],rate:128};
const m=prepare(island);assert.equal(m.score(m.current),128);
const result=optimize(island,{iterations:8000,seed:123});assert(result.estimatedRate>result.currentRate);assert(result.moves.length>0);
let state=m.current.map(p=>({...p}));for(const move of result.moves){assert.deepEqual(state[move.piece],move.from);assert(!state.some(p=>p.x===move.to.x&&p.y===move.to.y));assert(m.pieces[move.piece].kind==='lantern'||m.lit(move.to,state));state[move.piece]=move.to;}
assert(Math.abs(m.score(state)-result.estimatedRate)<1e-8);
assert.throws(()=>prepare({...island,pieces:[...island.pieces,{kind:'observatory',x:0,y:-1,rate:0}]}),/ещё не сверены с игрой/);
assert.throws(()=>prepare({...island,pieces:island.pieces.map((p,i)=>i===0?{...p,granted:true}:p)}),/не совпали/);
assert.throws(()=>prepare({...island,rate:999}),/не совпало/);
const changedMechanics={...island,rate:island.rate+1,pieces:island.pieces.map(p=>p.kind==='bakery'?{...p,rate:1}:p)};
assert.throws(()=>prepare(changedMechanics),/не воспроизводит выработку/);
console.log('PASS: поиск улучшает тепло, план состоит из допустимых ходов, неподтверждённые механики и неверные данные блокируются');
