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
