'use strict';
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
if(!isMainThread){try{parentPort.postMessage({result:require('./longNightLayout').optimize(workerData)})}catch(e){parentPort.postMessage({error:e.message})}}
function calculate(island){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(__filename,{workerData:island});let settled=false;
  const timeout=setTimeout(()=>finish(new Error('Превышено время поиска расстановки')),60000);
  function finish(error,result){if(settled)return;settled=true;clearTimeout(timeout);worker.terminate().catch(()=>{});error?reject(error):resolve(result)}
  worker.once('message',m=>finish(m.error?new Error(m.error):null,m.result));worker.once('error',e=>finish(e));worker.once('exit',code=>{if(!settled)finish(new Error(`Поиск завершился с кодом ${code}`))});
 });
}
module.exports={calculate};
