'use strict';
const logger=require('../utils/logger');
const {globalLock}=require('../utils/lock');
const {sleep}=require('../utils/helpers');
const {FortuneLog}=require('../db/index');
const {fortuneReward}=require('./fortuneReward');
async function runFortune(api,name){
  try{
    const r=await api.get('/fortune-pavilion/');
    const d=r?.daily;
    if(!d||!Number.isFinite(d.spins)||!Number.isFinite(d.made)||d.spins<=d.made||d.price!==0){logger.info(`[${name}] [fortune] can_draw=false, skip`);return;}
    let result;
    await globalLock.run(async()=>{
      await sleep(300);
      result=await api.post('/fortune-pavilion/spin',{wheel:'daily',price:0});
      logger.info(`[${name}] [fortune] spin done`);
    });
    await FortuneLog.create({account:name,spun_at:new Date(),reward:result?JSON.stringify(fortuneReward(r,result)):null});
  }catch(e){
    if(e?.noBuilding){logger.info(`[${name}] [fortune] нет Павильона удачи — пропуск`);return;}
    logger.error(`[${name}] [fortune]: ${e.message}`);
  }
}
module.exports={runFortune};
