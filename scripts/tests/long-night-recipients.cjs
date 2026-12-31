'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),Module=require('node:module'),ts=require('../../src/web/client/node_modules/typescript'),path=require('node:path').resolve(__dirname,'../../src/web/client/src/longNightRecipients.ts');
const js=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,mod=new Module(path,module);mod.filename=path;mod.paths=module.paths;mod._compile(js,path);
const {addRecipient,distributeRecipients}=mod.exports;
const own=(id,p=0)=>({key:`account:${id}`,name:String(id),accountId:id,priority:p}),player=(id)=>({key:`player:${id}`,name:String(id),playerId:id,priority:1});
let a=[own(1),own(2),own(3)];a=addRecipient(a,player(20),3);assert.deepEqual(a.map(x=>x.key),['account:1','account:2','player:20']);a=addRecipient(a,own(1,1),3);assert.equal(a[0].priority,1);a=addRecipient(a,player(21),3);assert.deepEqual(a.map(x=>x.key),['account:1','player:20','player:21']);assert.equal(addRecipient(a,player(22),3),a);
const m=distributeRecipients([{id:1},{id:2},{id:3}],[own(2,1),own(3,1),own(1,1)]);assert.equal(new Set(Object.values(m)).size,3);assert(Object.entries(m).every(([s,t])=>t!==`account:${s}`));
assert.deepEqual(distributeRecipients([{id:1}],[own(1)]),{});console.log('PASS recipient limits, priorities and self-exclusion');
