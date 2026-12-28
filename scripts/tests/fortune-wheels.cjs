'use strict';
const assert=require('node:assert/strict'),Module=require('node:module');
const routes={},logs=[],calls=[];
const state={daily:{price:0,spins:2,made:0,board:[{key:'d',item_id:15,amount:2}]},grand:{price:12,spins:1,made:0,board:[{key:'g',crystals:7}]}};
const account={id:1,name:'Тест',access_token:'token',crystals:100,special_buildings:'fortune',update:async()=>{}};
const db={Account:{findByPk:async()=>account,findAll:async()=>[account]},FortuneLog:{create:async x=>logs.push(x)},FortuneStatus:{upsert:async()=>{},findAll:async()=>[]}};
const game={get:async()=>state,post:async(path,body)=>{calls.push({path,body});return {prize:body.wheel==='grand'?'g':'d'}}};
const old=Module._load;Module._load=function(id,parent,...rest){if(id==='../../db/index')return db;if(id==='../lib/opRegistry')return{run:async(_,f)=>f()};if(id==='../../api/client')return function(){};if(id==='sequelize')return{Op:{between:Symbol('between')}};if(id==='../../utils/logger')return{};return old.call(this,id,parent,...rest)};
require('../../src/web/routes/fortune')({get:(p,f)=>routes['GET '+p]=f,post:(p,f)=>routes['POST '+p]=f},{apiForAcc:()=>game,midErr:e=>e.message});Module._load=old;
async function request(path,body){let code=200,out;const res={status(n){code=n;return this},json(x){out=x;return this}};await routes[path]({body,query:{}},res);return{code,out}}
(async()=>{Module._load=function(id,parent,...rest){if(id==='../../db/index')return db;if(id==='../../api/client')return function(){};if(id==='sequelize')return{Op:{between:Symbol('between')}};return old.call(this,id,parent,...rest)};
 let r=await request('POST /api/fortune/spin',{account_id:1,wheel:'grand',expected_cost:11});assert.equal(r.code,409);assert.equal(calls.length,0);
 r=await request('POST /api/fortune/spin',{account_id:1,wheel:'grand',expected_cost:12});assert.equal(r.out.spins,1);assert.deepEqual(calls[0].body,{wheel:'grand',price:12});assert.deepEqual(JSON.parse(logs[0].reward),{type:'crystals',amount:7,prize:'g',wheel:'grand'});
 r=await request('POST /api/fortune/spin',{account_id:1,wheel:'daily',expected_cost:0});assert.equal(r.out.spins,1);assert.equal(JSON.parse(logs[1].reward).item_id,15);
 r=await request('POST /api/fortune/spin-all',{wheel:'grand',expected_costs:{1:12}});assert.equal(r.out.results[0].spins,1);assert.deepEqual(calls[2].body,{wheel:'grand',price:12});
 r=await request('POST /api/fortune/spin-all',{wheel:'grand',expected_costs:{1:11}});assert.equal(r.out.results[0].spins,0);assert.equal(calls.length,3);console.log('PASS fortune: daily/grand, reward and price confirmation');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{Module._load=old});
