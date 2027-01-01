'use strict';
const assert=require('node:assert/strict'),ops=require('../../src/web/lib/opRegistry'),{collectIsland}=require('../../src/modules/longNightCollect');
(async()=>{
 let release,calls=[];const previous=ops.run('longNightLayout:41',()=>new Promise(resolve=>{release=resolve}));
 const api={get:async()=>{calls.push('get');return{running:true,stored:10,warmth:100,fire:1}},post:async()=>{calls.push('post');return{warmth:111}}};
 const running=collectIsland(api,41);await Promise.resolve();assert.deepEqual(calls,[]);release();await previous;await running;assert.deepEqual(calls,['get','post']);
 let reads=0,posts=0;const applied={get:async()=>++reads===1?{running:true,stored:10,warmth:100,fire:0}:{running:true,stored:0,warmth:110,fire:0},post:async()=>{posts++;throw Error('timeout')}};
 const result=await collectIsland(applied,42);assert.equal(result.resynced,true);assert.equal(posts,1);assert.equal(reads,2);
 reads=0;posts=0;const uncertain={get:async()=>{reads++;return{running:true,stored:10,warmth:100,fire:0}},post:async()=>{posts++;throw Error('timeout')}};
 await assert.rejects(collectIsland(uncertain,43),/не подтверждён/);assert.equal(posts,1);assert.equal(reads,2);
 console.log('PASS periodic island collection waits for automation and resyncs without repeating POST');
})().catch(e=>{console.error(e);process.exitCode=1});
