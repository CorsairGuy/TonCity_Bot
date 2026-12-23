'use strict';
// Тест настоящего обработчика массовой правки, включая очередь, отложенные сохранения и другие клетки.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync('src/web/client/src/pages/CityMapCity.tsx','utf8');
const start=src.indexOf('  reconLevelsRef.current = targets => {'),end=src.indexOf('\n  const stableReconLevels',start);
assert(start>=0&&end>start);
const code=src.slice(start,end),calls=[];
let queue=[{kind:'reconstruct',x:1,y:2},{kind:'upgrade',x:1,y:2},{kind:'reconstruct',x:9,y:9}];
const context={reconLevelsRef:{},reconPendingRef:{current:{next:[{x:1,y:2,target_level:25},{x:8,y:8,target_level:33}]}},reconstructPlan:[{x:8,y:8}],saveReconstructPlanNow:p=>calls.push(p),setQueue:f=>{queue=f(queue);},Set};
vm.runInNewContext(code,context);context.reconLevelsRef.current([{x:1,y:2,target_level:29},{x:3,y:4,target_level:15}]);
assert.equal(calls.length,1);assert.deepEqual(JSON.parse(JSON.stringify(calls[0])),[{x:8,y:8,target_level:33},{x:1,y:2,target_level:29},{x:3,y:4,target_level:15}]);
assert.deepEqual(queue,[{kind:'upgrade',x:1,y:2},{kind:'reconstruct',x:9,y:9}]);
context.reconLevelsRef.current([]);assert.equal(calls.length,1);
console.log('PASS batch reconstruction: one save, pending state preserved, distinct target levels and unrelated actions retained');
