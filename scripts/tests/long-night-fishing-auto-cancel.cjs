'use strict';
const assert=require('node:assert/strict'),{runAutomaticFishing}=require('../../src/modules/longNightFishingAuto');
(async()=>{let cancelled=false,release,started;const requestStarted=new Promise(resolve=>{started=resolve}),gate=new Promise(resolve=>{release=resolve});let posts=0,state={running:true,casts_left:2,price:5,snowflakes:100,depths:Array.from({length:7},()=>({})),hook:null};const clone=x=>JSON.parse(JSON.stringify(x));
 const api={get:async()=>clone(state),post:async()=>{posts++;started();await gate;state.casts_left--;state.snowflakes-=5;state.hook={depth:1,catch:{item_id:14,amount:1}};return clone(state)}};
 const work=runAutomaticFishing(api,{depths:[7],rewards:[],match:'either',paid:true,budget:null},{cancelled:()=>cancelled});await requestStarted;cancelled=true;release();const result=await work;assert.equal(posts,1);assert.equal(result.casts,1);assert.equal(result.state.hook.depth,1);assert.equal(result.reason,'Остановлено пользователем');console.log('PASS cancellation waits for the current fishing request and sends no further actions');
})().catch(e=>{console.error(e);process.exitCode=1});
