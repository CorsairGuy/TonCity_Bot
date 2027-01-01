'use strict';
const assert=require('node:assert/strict');
const Module=require('node:module');
const routes={},writes=[],accounts=[1,2,3].map(id=>({id,name:`Account ${id}`,access_token:'token'}));
const states=Object.fromEntries(accounts.map(a=>[a.id,{can_collect:true,calendar:[{opened:false},{opened:false}]}]));
let release;const gate=new Promise(r=>release=r);let failed=false;
const apis=Object.fromEntries(accounts.map(({id})=>[id,{get:async()=>structuredClone(states[id]),post:async(_,body)=>{writes.push({id,body});if(id===1&&body.day===1)await gate;if(id===2&&!failed){failed=true;throw Error('соединение оборвалось')}states[id].calendar[body.day-1].opened=true;return{};}}]));
const original=Module._load;Module._load=function(id,parent,...rest){if(id==='../../db/index')return{Account:{findAll:async()=>accounts}};return original.call(this,id,parent,...rest)};
require('../../src/web/routes/longNight')({get:(p,f)=>routes['GET '+p]=f,post:(p,f)=>routes['POST '+p]=f},{makeApiForAccount:async id=>apis[id],midErr:e=>e.message});
async function call(method,path,body={},query={}){let code=200,out;await routes[`${method} ${path}`]({body,query},{status(n){code=n;return this},json(x){out=x;return this}});return{code,out}}
const steps=[1,2].map(day=>({action:'claim',body:{key:`window:${day}`,claim:{kind:'window',day}}}));
(async()=>{let response=await call('POST','/api/long-night/background/start',{section:'calendar',plans:[1,2,3].map(id=>({id,steps}))});assert.equal(response.code,200);assert.equal(response.out.job.running,true);
 await new Promise(r=>setImmediate(r));assert.equal(writes.filter(x=>x.id===1).length,1);release();let job;for(let i=0;i<100;i++){job=(await call('GET','/api/long-night/background/status',{}, {section:'calendar'})).out.job;if(!job.running)break;await new Promise(r=>setTimeout(r,5))}assert.equal(job.running,false);assert.deepEqual(job.rows.map(r=>r.status),['done','error','done']);assert.equal(job.rows[1].resynced,true);assert.equal(writes.filter(x=>x.id===2).length,1,'обрыв не должен повторять действие');assert.deepEqual(writes.filter(x=>x.id===1).map(x=>x.body.day),[1,2]);assert.equal(states[3].calendar.every(x=>x.opened),true);
 response=await call('POST','/api/long-night/background/start',{section:'calendar',plans:[{id:1,steps}]});assert.equal(response.code,200);for(let i=0;i<50;i++){job=(await call('GET','/api/long-night/background/status',{}, {section:'calendar'})).out.job;if(!job.running)break;await new Promise(r=>setTimeout(r,5))}assert.equal(writes.filter(x=>x.id===1).length,2,'уже открытые окна пропускаются');
 response=await call('POST','/api/long-night/background/start',{section:'calendar',plans:[{id:99,steps}]});assert.equal(response.code,400);console.log('PASS long night background: calendar, continuation, stale rewards, resync without retry');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{Module._load=original});
