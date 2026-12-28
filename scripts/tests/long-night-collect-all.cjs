'use strict';
const assert=require('node:assert/strict');
const Module=require('node:module');
const {availableClaims,collectAccount}=require('../../src/modules/longNightClaims');
const original=Module._load;
const routes={},posts=[];
const initial=()=>({can_collect:true,day:3,lights:2,today:{finished:true,light_claimed:false,tasks:[{task:'build',progress:10,tiers:[{required:2,claimed:false},{required:5,claimed:false}]}]},due_earlier:true,lights_steps:[{lights:1,claimed:false},{lights:3,claimed:false}],road:{realm_coins:10,coins:5,stages:[{realm_goal:5,goal:5,claimed:false},{realm_goal:11,goal:1,claimed:false}]}});
function game(id,fail=false){const data=initial();return{get:async()=>structuredClone(data),post:async(path,body)=>{posts.push({id,path,body});if(fail)throw Error('отказ игры');if(body.kind==='day')data.today.light_claimed=true;else if(body.kind==='all')data.due_earlier=false;else if(body.kind==='build')data.today.tasks[0].tiers.find(t=>!t.claimed).claimed=true;else if(body.kind==='lights')data.lights_steps.find(x=>x.lights===body.tier).claimed=true;else if(body.kind==='road')data.road.stages[body.tier-1].claimed=true;}}}
const games={1:game(1),2:game(2,true),3:game(3)};
const accounts=[{id:1,name:'Один',access_token:'token'},{id:2,name:'Два',access_token:'token'},{id:3,name:'Три',access_token:'token'},{id:4,name:'Нет токена',access_token:null}];
Module._load=function(id,parent,...rest){if(id==='../../db/index')return{Account:{findAll:async()=>accounts}};return original.call(this,id,parent,...rest)};
require('../../src/web/routes/longNight')({get:(p,f)=>routes['GET '+p]=f,post:(p,f)=>routes['POST '+p]=f},{makeApiForAccount:async id=>games[id],midErr:e=>e.message});
async function call(section,plans=[]){let code=200,out;await routes['POST /api/long-night/collect-all']({body:{section,plans}},{status(n){code=n;return this},json(x){out=x;return this}});return{code,out}}
(async()=>{
 let d=initial();assert.equal(availableClaims(d,'tasks').length,3);assert.equal(availableClaims(d,'rewards').length,2);d.can_collect=false;assert.deepEqual(availableClaims(d,'tasks'),[]);assert.deepEqual(availableClaims(d,'rewards').map(x=>x.body.kind),['road']);
 const taskClaims=availableClaims(initial(),'tasks');
 let r=await call('tasks',[1,2,3].map(id=>({id,claims:taskClaims})));
 assert.equal(r.code,200);assert.deepEqual(r.out.results.map(x=>[x.name,x.ok,x.collected]),[['Один',true,3],['Два',false,0],['Три',true,3]]);
 assert.equal(posts.filter(x=>x.id===1&&x.body.kind==='build').length,1);assert.equal(posts.filter(x=>x.body.kind==='lights').length,0);
 const rewardClaims=availableClaims(initial(),'rewards');
 r=await call('rewards',[1,2,3].map(id=>({id,claims:rewardClaims})));
 assert.deepEqual(r.out.results.map(x=>[x.ok,x.collected]),[[true,2],[false,0],[true,2]]);
 assert.deepEqual(posts.filter(x=>x.id===1&&['lights','road'].includes(x.body.kind)).map(x=>x.body),[{kind:'lights',tier:1},{kind:'road',tier:1}]);
 r=await call('shop');assert.equal(r.code,400);
 const oldCount=posts.length;r=await call('tasks',[]);assert.deepEqual(r.out.results,[]);assert.equal(posts.length,oldCount);
 let repeat=0;const stale={get:async()=>initial(),post:async()=>{repeat++}};await collectAccount(stale,'tasks',taskClaims);assert.equal(repeat,3);
 const changed=initial();changed.today.light_claimed=true;let writes=[];const changedGame={get:async()=>structuredClone(changed),post:async(_,body)=>writes.push(body)};
 const result=await collectAccount(changedGame,'tasks',taskClaims);assert.equal(result.skipped,1);assert.equal(result.collected,2);assert.equal(writes.some(x=>x.kind==='day'),false);
 console.log('PASS long night: collect available rewards across accounts, tiers, failures and stale state');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{Module._load=original});
