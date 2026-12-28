'use strict';
const assert=require('node:assert/strict');const handlers={},pending=[],calls=[];
const api={get:path=>new Promise((resolve,reject)=>{calls.push(path);pending.push({resolve,reject})}),post:async()=>({ok:true})};
require('../../src/web/routes/longNight')({get:(p,f)=>handlers['GET '+p]=f,post:(p,f)=>handlers['POST '+p]=f},{makeApiForAccount:async()=>api,midErr:e=>e.message});
function res(){let body;return{status(){return this},json(x){body=x},value(){return body}}}
async function read(id){const r=res();await handlers['GET /api/long-night/:accountId/:section']({params:{accountId:id,section:'island'}},r);return r.value()}
async function mutate(id){const r=res();await handlers['POST /api/long-night/:accountId/island/:action']({params:{accountId:id,action:'collect'},body:{}},r);return r.value()}
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{const a=read('1'),b=read('1');await tick();assert.equal(calls.length,1);pending[0].resolve({value:1});assert.equal((await a).data.value,1);assert.equal((await b).data.value,1);
 const old=read('1');await tick();assert.equal(calls.length,2);await mutate('1');const fresh=read('1');await tick();assert.equal(calls.length,3,'после действия нельзя повторно использовать старое чтение');pending[1].resolve({value:'old'});pending[2].resolve({value:'new'});assert.equal((await old).data.value,'old');assert.equal((await fresh).data.value,'new');console.log('PASS island reads coalesce and mutations invalidate pending reads');})().catch(e=>{console.error(e);process.exitCode=1});
