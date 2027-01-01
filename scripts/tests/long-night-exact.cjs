'use strict';
const assert=require('node:assert/strict'),{prepare}=require('../../src/modules/longNightLayout'),{exactSearch}=require('../../src/modules/longNightExact');
const board=[];for(let y=-1;y<=1;y++)for(let x=-1;x<=1;x++)board.push({x,y,ground:x===0&&y===0?'tree':'plot',lit:true});
const island={running:true,day:3,tree:{rate:14},board,pieces:[{kind:'cabin',resident:'baker',level:4,x:-1,y:-1,granted:true,rate:102.6},{kind:'cabin',resident:'lamplighter',level:4,x:1,y:0,granted:true,rate:76},{kind:'bakery',x:-1,y:0,rate:0}],rate:192.6};
const m=prepare(island),min=m.evaluate(m.current).wishes;let brute=-Infinity,examined=0;
for(const a of m.plots)for(const b of m.plots)for(const c of m.plots){if(a===b||a===c||b===c)continue;const r=m.evaluate([a,b,c]);if(r.wishes>=min){brute=Math.max(brute,r.rate);examined++;}}
const result=exactSearch(island,{maxMs:10000});assert.equal(result.exhaustive,true);assert.equal(result.approximate,false);assert(Math.abs(result.estimatedRate-brute)<1e-6);assert(result.examined>=examined);assert.equal(result.wishesBefore,2);assert(result.wishesAfter>=2);
const interrupted=exactSearch(island,{maxMs:10000,maxNodes:5});assert.equal(interrupted.exhaustive,false);assert.equal(interrupted.approximate,true);assert(interrupted.estimatedRate>=island.rate);
const lights={...island,pieces:[{kind:'lantern',x:1,y:0,rate:0},{kind:'lantern',x:0,y:1,rate:0}],rate:14};const symmetric=exactSearch(lights,{maxMs:10000});assert.equal(symmetric.exhaustive,true);assert.equal(symmetric.examined,28);
console.log('PASS exhaustive search matches independent brute force, handles symmetry and reports interruption');
// Сверка отсечения ветвей с независимым полным перебором на плотном острове.
const kinds=['lamplighter','baker','skater','postmistress'];
function makeDense(coords){const pieces=[...kinds.map((resident,i)=>({kind:'cabin',resident,level:1,...coords[i]})),{kind:'bakery',...coords[4]},{kind:'rink',...coords[5]}];const near=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<=1;for(const p of pieces){const neighbors=pieces.filter(q=>q!==p&&near(p,q)),cabins=neighbors.filter(q=>q.kind==='cabin').length,bakeries=neighbors.filter(q=>q.kind==='bakery').length;if(p.kind==='cabin'){p.granted=p.resident==='lamplighter'?near(p,{x:0,y:0}):p.resident==='baker'?bakeries>0:p.resident==='skater'?neighbors.some(q=>q.kind==='rink'):cabins>=2;p.rate=10*(p.granted?2:1)*(1+.35*bakeries);}else if(p.kind==='rink')p.rate=7*new Set(neighbors.map(q=>q.kind).filter(k=>k!=='lantern'&&k!=='rink')).size**2;else p.rate=0;}return{running:true,day:4,tree:{rate:14},board,pieces,rate:14+pieces.reduce((n,p)=>n+p.rate,0)}}
const dense=makeDense([{x:-1,y:-1},{x:0,y:-1},{x:1,y:-1},{x:-1,y:0},{x:1,y:0},{x:-1,y:1}]),dm=prepare(dense),minDense=dm.evaluate(dm.current).wishes;let denseBest=-Infinity;
function bruteDense(pos,used){if(pos.length===dense.pieces.length){const value=dm.evaluate(pos);if(value.wishes>=minDense)denseBest=Math.max(denseBest,value.rate);return;}for(let i=0;i<dm.plots.length;i++){if(used.has(i))continue;used.add(i);bruteDense([...pos,dm.plots[i]],used);used.delete(i)}}
bruteDense([],new Set());const denseResult=exactSearch(dense,{maxMs:10000});assert.equal(denseResult.exhaustive,true);assert.equal(denseResult.approximate,false);assert(Math.abs(denseResult.estimatedRate-denseBest)<1e-6);assert(denseResult.pruned>0,'отсекаются ветви, которые не способны улучшить результат');
console.log('PASS branch-and-bound agrees with full brute force on a dense island');
let random=8791;function rnd(){random=(Math.imul(random,1664525)+1013904223)>>>0;return random/4294967296}
for(let run=0;run<5;run++){const coords=dm.plots.map(p=>({...p}));for(let i=coords.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[coords[i],coords[j]]=[coords[j],coords[i]];}const sample=makeDense(coords.slice(0,6)),model=prepare(sample),required=model.evaluate(model.current).wishes;let expected=-Infinity;
 function enumerate(pos,used){if(pos.length===sample.pieces.length){const value=model.evaluate(pos);if(value.wishes>=required)expected=Math.max(expected,value.rate);return;}for(let i=0;i<model.plots.length;i++){if(used.has(i))continue;used.add(i);enumerate([...pos,model.plots[i]],used);used.delete(i)}}
 enumerate([],new Set());const found=exactSearch(sample,{maxMs:10000});assert.equal(found.exhaustive,true);assert.equal(found.approximate,false);assert(Math.abs(found.estimatedRate-expected)<1e-6,`случай ${run}: отсечение не должно пропускать максимум`);
}
console.log('PASS branch-and-bound matches independent brute force across varied starting layouts');
