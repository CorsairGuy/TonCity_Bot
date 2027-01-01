'use strict';
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),handlers={},middleware=[];let calls=0,pending;
const api={get:async()=>{calls++;if(pending)return new Promise(resolve=>{pending.resolve=resolve});return{running:true,casts_left:3,depths:[]}}};
require('../../src/web/routes/longNight')({use:(p,f)=>middleware.push(f),get:(p,f)=>handlers['GET '+p]=f,post:(p,f)=>handlers['POST '+p]=f},{makeApiForAccount:async()=>api,midErr:e=>e.message});
function res(){let json;const e=new EventEmitter();e.status=()=>e;e.json=x=>{json=x};e.value=()=>json;return e;}
async function get(force){const out=res();await handlers['GET /api/long-night/:accountId/:section']({params:{accountId:'1',section:'fishing'},query:force?{force:'1'}:{}},out);return out.value()}
function mutate(){const out=res();middleware[0]({method:'POST',path:'/1/fishing/cast'},out,()=>{});out.emit('finish');}
(async()=>{assert((await get()).ok);assert((await get()).ok);assert.equal(calls,1);await get(true);assert.equal(calls,2);mutate();await get();assert.equal(calls,3);mutate();pending={};const first=get();await new Promise(r=>setImmediate(r));mutate();pending.resolve({running:true,casts_left:1,depths:[]});pending=null;await first;await get();assert.equal(calls,5);console.log('PASS shared event cache, forced refresh and mutation invalidation');})().catch(e=>{console.error(e);process.exitCode=1});
