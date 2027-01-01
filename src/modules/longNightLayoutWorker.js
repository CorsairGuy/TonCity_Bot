'use strict';
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
if(!isMainThread){try{
 if(workerData?.mode==='exhaustive'){
  const {exactSearch}=require('./longNightExact'),signal=new Int32Array(workerData.signal);
  const result=exactSearch(workerData.island,{initialPlan:workerData.initialPlan,maxMs:Infinity,maxNodes:Infinity,isCancelled:()=>Atomics.load(signal,0)!==0,onProgress:progress=>parentPort.postMessage({progress})});
  parentPort.postMessage({result});
 }else{
  const island=workerData?.mode==='bounded'?workerData.island:workerData,exactMs=workerData?.mode==='bounded'?workerData.exactMs:7000;
  const {optimize}=require('./longNightLayout'),started=Date.now(),seeds=[912734,347911,712409];let best=null,runs=0;
  for(const seed of seeds){if(runs&&Date.now()-started>30000)break;const result=optimize(island,{seed});runs++;if(!best||result.estimatedRate>best.estimatedRate+1e-6||(Math.abs(result.estimatedRate-best.estimatedRate)<=1e-6&&result.wishesAfter>best.wishesAfter))best=result;}
  const {exactSearch}=require('./longNightExact'),exact=exactSearch(island,{initialPlan:best,maxMs:exactMs});
  parentPort.postMessage({result:{...exact,searchRuns:runs}});
 }
}catch(e){parentPort.postMessage({error:e.message})}}
function calculate(island,{exactMs=7000}={}){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(__filename,{workerData:{mode:'bounded',island,exactMs}});let settled=false;
  const timeout=setTimeout(()=>finish(new Error('Превышено время поиска расстановки')),60000);
  function finish(error,result){if(settled)return;settled=true;clearTimeout(timeout);worker.terminate().catch(()=>{});error?reject(error):resolve(result)}
  worker.once('message',m=>finish(m.error?new Error(m.error):null,m.result));worker.once('error',e=>finish(e));worker.once('exit',code=>{if(!settled)finish(new Error(`Поиск завершился с кодом ${code}`))});
 });
}
function startExhaustive(island,{initialPlan=null,onProgress=()=>{}}={}){
 const signal=new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),worker=new Worker(__filename,{workerData:{mode:'exhaustive',island,initialPlan,signal}});let settled=false;
 const done=new Promise((resolve,reject)=>{
  worker.on('message',m=>{if(m.progress){onProgress(m.progress);return;}if(settled)return;settled=true;worker.terminate().catch(()=>{});m.error?reject(new Error(m.error)):resolve(m.result);});
  worker.once('error',e=>{if(!settled){settled=true;reject(e)}});worker.once('exit',code=>{if(!settled){settled=true;reject(new Error(`Поиск завершился с кодом ${code}`))}});
 });
 return{done,cancel:()=>Atomics.store(new Int32Array(signal),0,1)};
}
module.exports={calculate,startExhaustive};
