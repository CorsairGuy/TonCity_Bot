'use strict';
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
if(!isMainThread){try{
 const {optimize}=require('./longNightLayout'),started=Date.now(),seeds=[912734,347911,712409];let best=null,runs=0;
 for(const seed of seeds){if(runs&&Date.now()-started>30000)break;const result=optimize(workerData,{seed});runs++;if(!best||result.wishesAfter>best.wishesAfter||(result.wishesAfter===best.wishesAfter&&result.estimatedRate>best.estimatedRate))best=result;}
 parentPort.postMessage({result:{...best,searchRuns:runs}});
}catch(e){parentPort.postMessage({error:e.message})}}
function calculate(island){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(__filename,{workerData:island});let settled=false;
  const timeout=setTimeout(()=>finish(new Error('Превышено время поиска расстановки')),60000);
  function finish(error,result){if(settled)return;settled=true;clearTimeout(timeout);worker.terminate().catch(()=>{});error?reject(error):resolve(result)}
  worker.once('message',m=>finish(m.error?new Error(m.error):null,m.result));worker.once('error',e=>finish(e));worker.once('exit',code=>{if(!settled)finish(new Error(`Поиск завершился с кодом ${code}`))});
 });
}
module.exports={calculate};
