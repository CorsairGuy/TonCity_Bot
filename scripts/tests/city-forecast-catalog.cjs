'use strict';
// Настоящие сбор каталога, выбор целей, симуляция и роут; только транспорт/БД подменены.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'tc-forecast-'));
fs.mkdirSync(path.join(tmp,'config'));
const read=p=>fs.readFileSync(path.join(root,p),'utf8'),plain=x=>JSON.parse(JSON.stringify(x));
const all=JSON.parse(read('config/buildings.txt'));
fs.writeFileSync(path.join(tmp,'config/buildings.txt'),JSON.stringify(all));
process.chdir(tmp);
const catalogPath=path.join(root,'src/utils/buildingCatalog'),statsPath=path.join(root,'src/web/cityStats');
const catalog=require(catalogPath),stats=require(statsPath);
const absent=['COM_bank_2_star.png','SER_botanical_garden_1_star.png','RES_crystal_aurora_1_star.png'];
const conflict='COM_bank_1_star.png';
const first=all.filter(b=>!absent.includes(b.id));
const second=all.map(b=>b.id===conflict?{...b,base_price:b.base_price+1}:b);
const row=(account,ids)=>({account,buildings:JSON.stringify(ids.map(id=>({id})))});
const snapshots=[row('A',first.map(b=>b.id)),row('B',absent)];
function progressModule(catalogModule){
 const ctx={module:{exports:{}},require:name=>name==='../web/cityStats'?stats:name==='../utils/buildingCatalog'?catalogModule:{}};
 vm.runInNewContext(read('src/modules/progress.js'),ctx);return ctx.module.exports;
}
const prog=progressModule(catalog);
(async()=>{
 let calls=0;
 const fleet=await catalog.refreshFleet(snapshots,new Map([['A',{}],['B',{}]]),async name=>({get:async p=>{calls++;assert.equal(p,'/buildings/');return name==='A'?first:second;}}));
 assert.equal(calls,2);assert.deepEqual(fleet.missing,[]);assert.deepEqual(fleet.conflicts,[conflict]);
 const saved=JSON.parse(fs.readFileSync(path.join(tmp,'config/buildings-live.json'),'utf8'));
 for(const id of absent)assert(saved.some(b=>b.id===id),`${id}: объединение сохранено после первого неполного ответа`);
 assert(!saved.some(b=>b.id===conflict),'конфликтующая цена не попадает в сохранённый каталог');
 catalog.publishFleet(fleet);
 const upgrades=prog.upgradeBuildingsMap();
 for(const id of absent)assert(upgrades.has(id));assert(!upgrades.has(conflict));
 // Рестарт процесса: runtime fleet пуст, наблюдавшийся архив содержит старые цены — не используем их.
 delete require.cache[require.resolve(catalogPath)];
 const restarted=require(catalogPath);assert.equal(restarted.fleetCatalog(),null);
 stats.invalidateBuildingsMap();
 const afterRestart=progressModule(restarted).upgradeBuildingsMap();
 for(const id of absent)assert(afterRestart.has(id));assert(!afterRestart.has(conflict));
 assert.equal(calls,2,'чтение каталога после рестарта без API');
 const special=all.find(b=>b.id.startsWith('SPE_'));assert(special);
 const ids=[...absent,'COM_bank.png','COM_bank_3_star.png','RES_rootweave.png',special.id];
 const current=ids.map((id,x)=>({id,x,y:0,level:2}));
 const plan=new Map(ids.map(id=>[id,3]));
 const targets=prog.resolveEffectiveTargets(current,[],plan);
 const direct=prog.pickStrategyTargets(current,[],targets,upgrades,0,1,20,1e100);
 const forecast=prog.simulateFutureActions(current,[],[],plan,upgrades,0,1,20,1e100,0);
 assert.deepEqual(plain(forecast.map(e=>e.building_id)).sort(),ids.filter(id=>!id.startsWith('SPE_')).sort());
 assert.deepEqual(plain(forecast.map(e=>e.building_id)),plain(direct.picked.map(b=>b.id)),'прогноз и автоматика выбирают те же здания в том же порядке');
 for(const e of forecast){assert.equal(e.level_from,2);assert.equal(e.level_to,3);assert(e.duration_ms>0);}
 // Проверяем все записи каталога, а не только банковское семейство.
 const complete=all.filter(b=>b.id!==conflict).map((b,x)=>({id:b.id,x,y:1,level:2}));
 const fullPlan=new Map(complete.map(b=>[b.id,3]));
 const allEvents=prog.simulateFutureActions(complete,[],[],fullPlan,upgrades,0,1,complete.length,1e100,0);
 const expected=all.filter(b=>b.id!==conflict&&!b.id.startsWith('SPE_')&&b.category!=='special').map(b=>b.id).sort();
 assert.deepEqual(plain(allEvents.map(e=>e.building_id)).sort(),expected,'все обычные/звёздные/новые здания учтены');
 // Личная цель и ручная очередь также видят отсутствующий в первом ответе банк.
 assert(prog.simulateFutureActions([current[0]],[{x:0,y:0}],[],new Map(),upgrades,0,1,1,1e100,0).some(e=>e.building_id===absent[0]));
 assert(prog.simulateFutureActions([current[0]],[],[{x:0,y:0,target_level:3}],new Map(),upgrades,0,1,1,1e100,0).some(e=>e.building_id===absent[0]));
 // Роут прогноза обязан использовать тот же accessor, не отдельную карту первого ответа.
 const handlers=new Map(),apiCalls=[];
 const api={get:async p=>{apiCalls.push(p);assert.equal(p,'/progress/');return{progress:{data:{buildings:current,coins:1e100},builders:20}};}};
 const routeCtx={module:{exports:{}},require:name=>{
  if(name==='../../db/index')return{Account:{findOne:async()=>({id:1,name:'A',access_token:'fixture'})}};
  if(name==='../cityStats')return{...stats,buildingsMap:()=>{throw Error('роут выбрал неполный каталог');}};
  if(name==='../../utils/buildingCatalog')return{ensureExists:async()=>{},fleetCatalog:catalog.fleetCatalog};
  if(name==='../../utils/cityUpgradeCap')return{getCityUpgradeCap:async()=>({seconds:43200,source:'game',stale:false})};
  if(name==='../../modules/progress')return{...prog,loadStrategy:async()=>({targets:[],queue:[]}),loadGlobalPlan:async()=>plan,loadGuildBonuses:async()=>({discount:0,additionalBuilder:0,reducedUpgradeTimes:0}),loadPolicyEffects:async()=>({builderBonus:0,upgradeCostMultiplier:1,constructionTimeMultiplier:1}),loadConstructionBoostMods:async()=>null,loadBoosterTimeline:async()=>null};
  return{};
 }};
 vm.runInNewContext(read('src/web/routes/cityStrategy.js'),routeCtx);
 const app={get:(p,fn)=>handlers.set(p,fn),post:()=>{},put:()=>{},delete:()=>{}};
 routeCtx.module.exports(app,{makeApiForAccount:async()=>api});
 let response;const res={json:d=>{response=d;},status:()=>res};
 await handlers.get('/api/city-strategy/:account/forecast')({params:{account:'A'}},res);
 assert.equal(response.ok,true,response.error);assert.equal(response.upgradeCap.seconds,43200);assert(response.events.some(e=>e.building_id===absent[0]));assert.deepEqual(apiCalls,['/progress/']);
 // Обычное обновление каталога сбрасывает старое fleet в памяти и не сохраняет его цены.
 await catalog.refresh({get:async()=>first});
 assert.equal(catalog.fleetCatalog(),null);assert(!prog.upgradeBuildingsMap().has(absent[0]));
 console.log('PASS forecast/action catalog parity: bank ★2, other missing tiers, new buildings, exact plans, queue, SPE exclusion, price conflicts, persisted union/restart, single refresh invalidation and actual forecast route');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{process.chdir(root);fs.rmSync(tmp,{recursive:true,force:true});});
