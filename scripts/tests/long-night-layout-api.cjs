'use strict';
const assert=require('node:assert/strict');
const worker=require('../../src/modules/longNightLayoutWorker');
worker.calculate=async()=>({currentRate:10,estimatedRate:20,improvement:10,moves:[
 {piece:0,kind:'cabin',resident:'baker',from:{x:0,y:1},to:{x:1,y:1}},
 {piece:1,kind:'bakery',resident:null,from:{x:0,y:2},to:{x:1,y:2}}
]});
const handlers={},initial={running:true,day:4,fire:1,tree:{rate:10},board:[{x:0,y:1,ground:'plot',lit:true},{x:0,y:2,ground:'plot',lit:true},{x:1,y:1,ground:'plot',lit:true},{x:1,y:2,ground:'plot',lit:true}],pieces:[{kind:'cabin',resident:'baker',level:1,x:0,y:1},{kind:'bakery',x:0,y:2}]};
let data=structuredClone(initial),posts=[],failAt=0,ambiguousAt=0;
const api={get:async()=>structuredClone(data),post:async(path,body)=>{if(failAt&&posts.length+1===failAt)throw Error('ошибка игры');posts.push({path,body});data.pieces[body.piece].x=body.x;data.pieces[body.piece].y=body.y;if(ambiguousAt&&posts.length===ambiguousAt)throw Error('потерян ответ');return structuredClone(data)}};
require('../../src/web/routes/longNight')({get:(p,f)=>handlers['GET '+p]=f,post:(p,f)=>handlers['POST '+p]=f},{makeApiForAccount:async()=>api,midErr:e=>e.message});
async function call(route,body={}){let status=200,json;await handlers['POST '+route]({params:{accountId:'1'},body},{status(n){status=n;return this},json(x){json=x;return this}});return{status,json}}
const op='/api/long-night/:accountId/island-layout/optimize',apply='/api/long-night/:accountId/island-layout/apply';
(async()=>{
 let plan=await call(op);assert.equal(plan.status,200);data.pieces[0].x=5;let r=await call(apply,{token:plan.json.token});assert.equal(r.status,409);assert.equal(posts.length,0);
 data=structuredClone(initial);plan=await call(op);r=await call(apply,{token:plan.json.token});assert.equal(r.status,200);assert.equal(r.json.completed,2);assert.equal(posts.length,2);assert.deepEqual(posts[0],{path:'/long-night/island/move',body:{piece:0,x:1,y:1}});assert.equal((await call(apply,{token:plan.json.token})).status,409);
 data=structuredClone(initial);posts=[];failAt=2;plan=await call(op);r=await call(apply,{token:plan.json.token});assert.equal(r.status,409);assert.equal(r.json.completed,1);assert.equal(posts.length,1);assert.equal(data.pieces[0].x,1);assert.equal(data.pieces[1].x,0);
 data=structuredClone(initial);posts=[];failAt=0;ambiguousAt=2;plan=await call(op);r=await call(apply,{token:plan.json.token});assert.equal(r.status,409);assert.equal(r.json.completed,2);assert.equal(posts.length,2);
 console.log('PASS: устаревший план не применяется, перемещения выполняются последовательно, повтор блокируется, частичная ошибка учитывается');
})().catch(e=>{console.error(e);process.exitCode=1});
