'use strict';
// Транспорт и БД подменены, выбор целей и цикл runProgress настоящие.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),Module=require('node:module');
const root=path.resolve(__dirname,'../..'),source=p=>fs.readFileSync(path.join(root,p),'utf8');
const old=Module._load;Module._load=function(id,parent,...rest){if(id==='./logger'&&parent?.filename.endsWith('/utils/buildingCatalog.js'))return{info(){},warn(){},error(){}};return old.call(this,id,parent,...rest)};
const catalog=require('../../src/utils/buildingCatalog'),stats=require('../../src/web/cityStats');
const aurora='RES_crystal_aurora_1_star.png',normal='RES_crystal_aurora.png';
const all=JSON.parse(source('config/buildings.txt'));
const base=all.filter(b=>b.id!==aurora),auroraInfo=all.find(b=>b.id===aurora),globalMap=new Map(base.map(b=>[b.id,b]));
const row=(price)=>({...auroraInfo,base_price:price});
(async()=>{
 let count=0;const apiA={get:async p=>{assert.equal(p,'/buildings/');count++;return{buildings:[...base,row(2500000000)]}}};
 const [a,a2]=await Promise.all([catalog.ensureAccountCatalog(apiA,'owner-a',[aurora],globalMap),catalog.ensureAccountCatalog(apiA,'owner-a',[aurora],globalMap)]);
 assert.equal(count,1,'одновременные запросы владельца объединены');assert.equal(a.get(aurora).base_price,2500000000);assert.equal(a2.get(aurora).base_price,2500000000);assert(!globalMap.has(aurora));
 const b=await catalog.ensureAccountCatalog({get:async()=>[...base,row(6000000000)]},'owner-b',[aurora],globalMap);assert.equal(b.get(aurora).base_price,6000000000,'цена не переносится между аккаунтами');
 const missing=await catalog.ensureAccountCatalog({get:async()=>base},'missing',[aurora],globalMap);assert.equal(missing.has(aurora),false,'старая цена не подставляется');
 const invalid=await catalog.ensureAccountCatalog({get:async()=>[...base,row(null)]},'invalid',[aurora],new Map([...globalMap,[aurora,row(null)]]));assert.equal(invalid.has(aurora),false);
 let paused=false,posts=[],reads=0;
 const liveApi={get:async p=>{if(p==='/buildings/'){reads++;return [...base,row(2500000000)]}if(p==='/policies/cabinet')return{};assert.equal(p,'/progress/');return{progress:{builders:1,data:{coins:1e12,buildings:[{id:aurora,x:3,y:6,level:1}]}}}},post:async(p,body)=>{posts.push({p,body});paused=true;return{coins:1e12}}};
 const bonuses={ensure:async()=>({discount:0,buildDiscount:0,additionalBuilder:0,revision:0}),current:()=>({revision:0})};
 const cp={ensureFleet:async()=>({buildings:base}),fleetCatalog:()=>base,ensureAccountCatalog:catalog.ensureAccountCatalog};
 const deps={'../db/index':{GlobalUpgradePlan:{},CitySnapshot:{upsert:async()=>{}}},'../db/cityPlans':{},'../utils/guildBonuses':bonuses,'../utils/logger':{info(){},warn(){},error(){}},'../utils/lock':{globalLock:{run:async fn=>fn()}},'../utils/helpers':{sleep:async()=>{},fmt:String,withRetry:async fn=>fn()},'../utils/botState':{isCityPaused:()=>paused},'../utils/cityWake':{waitOrWake:async()=>{}},'../utils/cityLive':{broadcast(){}},'../utils/cityMutation':{revision:()=>0,run:async(_,fn)=>fn()},'../web/cityStats':stats,'./cityActionLog':{logAction:async()=>null,updateAction:async()=>{}},'../utils/cityResources':{},'../utils/buildingCatalog':cp,'../utils/cityLiveData':{syncBuildCriteria:async()=>{}},'../config':{getConfig:()=>({features:{journey:false}})}};
 const testDeps={loadStrategy:async()=>({targets:[{x:3,y:6,target_level:3}],queue:[]}),loadGlobalPlan:async()=>new Map(),runPendingReconstructions:async()=>false,runPendingBuilds:async()=>false};
 const mod={exports:{}};vm.runInNewContext(source('src/modules/progress.js')+'\n({loadStrategy,loadGlobalPlan,runPendingReconstructions,runPendingBuilds}=testDeps);',{module:mod,exports:mod.exports,require:id=>{assert(id in deps,id);return deps[id]},testDeps,Date,Map,Set,Math,Number,JSON,Promise,Error,isFinite});
 const unavailable={...liveApi,get:async p=>p==='/buildings/'?base:p==='/progress/'?{progress:{builders:2,data:{coins:1e12,buildings:[{id:aurora,x:3,y:6,level:1},{id:'RES_busy.png',x:0,y:0,level:2,end:new Date(Date.now()+3600000).toISOString()}]}}}:liveApi.get(p)};
 await assert.rejects(mod.exports.runProgress(unavailable,'retry-loop'),e=>e.transient===true&&/Нет актуальной цены/.test(e.message));assert.equal(posts.length,0,'без цены запрос улучшения не отправляется');
 await mod.exports.runProgress(liveApi,'real-loop');assert.equal(reads,1);assert.equal(posts.length,1);assert.equal(posts[0].p,'/progress/');assert.equal(posts[0].body[0].id,aurora);assert.equal(posts[0].body[0].type,'upgrade');
 // Реальная ручка карты города возвращает индивидуальную актуальную цену.
 const handlers=new Map(),routeModule={exports:{}},routeDeps={'path':path,'fs':fs,'../../utils/logger':{warn(){}},'../../utils/buildingCatalog':{fleetCatalog:()=>base,ensureAccountCatalog:catalog.ensureAccountCatalog,statisticsFallback:()=>[]},'../../db/index':{CitySnapshot:{findOne:async()=>({buildings:JSON.stringify([{id:aurora}])})},Account:{findOne:async()=>({id:42,access_token:'fixture'})}}};
 vm.runInNewContext(source('src/web/routes/plans.js'),{module:routeModule,exports:routeModule.exports,require:id=>{assert(id in routeDeps,id);return routeDeps[id]},process,Map,Number,JSON,Promise,Error});
 const app={get:(p,f)=>handlers.set(p,f),post(){},put(){},delete(){}};routeModule.exports(app,{makeApiForAccount:async()=>apiA});
 let response;const res={json:x=>{response=x;return res},status:()=>res};await handlers.get('/api/buildingslist')({query:{type:'city',account:'ui-owner'}},res);
 assert.equal(response.buildings.find(x=>x.id===aurora).base_price,2500000000);
 // Цена из личного каталога применима и к обычному зданию, если общий каталог неполон.
 assert((await catalog.ensureAccountCatalog(apiA,'owner-a',[normal],new Map())).has(normal));
 console.log('PASS Aurora ★1: live owner-specific price, two concurrent reads, account isolation, missing/invalid data and actual upgrade loop to level 3');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{Module._load=old});
