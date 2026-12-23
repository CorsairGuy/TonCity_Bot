'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
let rows=[{id:1,account:'A',x:1,y:2,target_level:null}],next=2;
function wrap(r){return {...r,update:async patch=>Object.assign(r,patch)};}
const model={findAll:async({where})=>rows.filter(r=>r.account===where.account).map(wrap),destroy:async({where})=>{rows=rows.filter(r=>!(Array.isArray(where.id)&&where.id.includes(r.id)));},bulkCreate:async list=>{for(const r of list)rows.push({...r,id:next++});}};
const OR=Symbol('or');
const db={seq:{transaction:async fn=>fn({})},CityReconstructPlan:model,CityUpgradeTarget:{findAll:async()=>[]},CityUpgradeQueue:{findAll:async()=>[]}};
const ctx={module:{exports:{}},require:name=>name==='sequelize'?{Op:{or:OR}}:db};vm.runInNewContext(fs.readFileSync('src/db/cityPlans.js','utf8'),ctx);const p=ctx.module.exports;
const plain=v=>JSON.parse(JSON.stringify(v));
(async()=>{assert.deepEqual(plain((await p.loadPlans('A')).reconstructPlan),[{x:1,y:2}]);await p.saveReconstruct('A',[{x:1,y:2,target_level:27}]);assert.equal(rows[0].target_level,27);assert.deepEqual(plain((await p.loadPlans('A')).reconstructPlan),[{x:1,y:2,target_level:27}]);await p.saveReconstruct('A',[{x:1,y:2}]);assert.equal(rows[0].target_level,null);await assert.rejects(p.saveReconstruct('A',[{x:1,y:2,target_level:-1}]));let conditions;const oldDestroy=model.destroy;model.destroy=async ({where})=>{conditions=where[OR];};await p.removeReconstructIfUnchanged('A',[{x:1,y:2,target_level:27}]);assert.equal(conditions[0].target_level,27);await p.removeReconstructIfUnchanged('A',[{x:1,y:2}]);assert.equal(conditions[0].target_level,null);model.destroy=oldDestroy;console.log('PASS reconstruction persistence: legacy null, update, reload, reset and validation');})().catch(e=>{console.error(e);process.exit(1)});
