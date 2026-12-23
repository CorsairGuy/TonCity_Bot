'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('src/modules/progress.js','utf8');
const start=source.indexOf('async function runPendingReconstructions('),end=source.indexOf('// Отложенная стройка',start);
assert(start>=0&&end>start);
async function scenario(level,target,busy,expected,edit){
 let posts=0,removed=0,reads=0;const p={x:1,y:2,...(target==null?{}:{target_level:target})};
 const ctx={cityPlans:{loadPlans:async()=>({reconstructPlan:++reads>1&&edit ? edit(p) : [p]}),removeReconstructIfUnchanged:async()=>{removed++;}},reconstructYieldAt:()=>({components:1,masterplans:1}),syncCityResources:async()=>({components:99}),logger:{warn(){},info(){}},runProgressAction:async(_,__,fn)=>{try{await fn();return true;}catch{return false;}},sleep:async()=>{},logAction:async()=>{}};
 const fn=vm.runInNewContext('('+source.slice(start,end).trim()+')',ctx);
 const api={post:async()=>{posts++;}},b={id:'bank',x:1,y:2,level,...(busy?{end:new Date(Date.now()+60000).toISOString()}:{})};
 await fn(api,'A',[b],new Map([['bank',{is_reconstructible:true,required_lvl:25}]]));assert.equal(posts,expected);assert.equal(removed,expected);
}
(async()=>{for(const t of [[24,null,false,0],[25,null,false,1],[25,27,false,0],[27,27,true,0],[27,27,false,1],[29,27,false,1]])await scenario(...t);await scenario(27,27,false,0,()=>[{x:1,y:2,target_level:29}]);await scenario(27,27,false,0,()=>[]);console.log('PASS reconstruction level gate: legacy, below target, in progress, reached and exceeded');})().catch(e=>{console.error(e);process.exit(1)});
