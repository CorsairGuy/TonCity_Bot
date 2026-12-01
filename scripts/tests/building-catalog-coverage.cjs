'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'tc-cover-'));fs.mkdirSync(path.join(tmp,'config'));process.chdir(tmp);
const {chooseCoverage,refreshFleet}=require(path.join(root,'src/utils/buildingCatalog'));
const row=(account,ids)=>({account,buildings:JSON.stringify(ids.map(id=>({id})))});
const rows=[row('A',['a','b','c']),row('B',['a','b']),row('C',['c','d']),row('D',['d'])],available=new Map(rows.map(r=>[r.account,{}]));
assert.equal(chooseCoverage(rows,new Set(['a','b','c','d'])).account,'A');
let calls=[];const make=ids=>[...ids,...Array.from({length:10},(_,i)=>'extra'+i)].map(id=>({id,base_price:1}));
(async()=>{const result=await refreshFleet(rows,available,async name=>({get:async()=>{calls.push(name);if(name==='A')throw Error('offline');return{buildings:make(name==='B'?['a','b']:['c','d'])};}}));assert.deepEqual(calls,['A','B','C']);assert.deepEqual(result.missing,[]);assert.equal(result.results[0].ok,false);assert.equal(result.needed.length,4);assert(fs.existsSync(path.join(tmp,'config','buildings-observed.json')));console.log('PASS coverage: greedy selection, offline fallback, actual response coverage');})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{process.chdir(root);for(const n of ['buildings-observed.json','buildings-live.json'])try{fs.unlinkSync(path.join(tmp,'config',n));}catch(_){}try{fs.rmdirSync(path.join(tmp,'config'));fs.rmdirSync(tmp);}catch(_){}});
