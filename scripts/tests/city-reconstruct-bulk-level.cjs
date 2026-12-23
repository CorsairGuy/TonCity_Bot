'use strict';
// Проверяем фактический обработчик кисти: разные типы, групповой мазок, изменение и отмена.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync('src/web/client/src/pages/CityMapCity.tsx','utf8');
const start=src.indexOf('  const toggleReconstruct = (x: number, y: number) => {'),end=src.indexOf('\n  toggleReconRef.current = toggleReconstruct;',start);
assert(start>=0&&end>start);
const code=src.slice(start,end).replace('(x: number, y: number)', '(x, y)');
let plan=[],posts=0;const owned=[{id:'bank',x:1,y:2},{id:'tower',x:2,y:3}],buildingParamMap=new Map([['bank',{is_reconstructible:true,required_lvl:25}],['tower',{is_reconstructible:true,required_lvl:15}]]);
const context={owned,buildingParamMap,reconStep:2,setReconstructPlan:fn=>{plan=fn(plan)},api:{saveReconstructPlan:()=>{posts++}}};
const pick=vm.runInNewContext(`(()=>{${code};return toggleReconstruct;})()`,context);
pick(1,2);pick(2,3);assert.deepEqual(JSON.parse(JSON.stringify(plan)),[{x:1,y:2,target_level:27},{x:2,y:3,target_level:17}]);assert.equal(posts,0);
context.reconStep=1;pick(1,2);assert.equal(plan.find(p=>p.x===1).target_level,25);pick(1,2);assert.equal(plan.some(p=>p.x===1),false);
console.log('PASS reconstruction dock: 1=base, 2=base+2, multi-cell draft, replace/toggle, no API before save');
