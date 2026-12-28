'use strict';
const path=require('path');
const fs=require('fs');
const logger=require('../../utils/logger');
const opRegistry=require('../lib/opRegistry');
const{fortuneReward}=require('../../modules/fortuneReward');

module.exports=function(app,ctx){
  const{apiForAcc,midErr}=ctx;

  app.get('/api/fortune-log',async(req,res)=>{
    try{
      const{FortuneLog}=require('../../db/index');
      const{Op}=require('sequelize');
      // Границы суток — строго в UTC: суточные циклы бота живут по UTC (sleepUntilUtcMidnight,
      // isDifferentDay, ключи вида toISOString().slice(0,10)), и раньше setHours брал их по
      // локальной зоне процесса — на машине с TZ != UTC день в этой выборке съезжал на несколько
      // часов и колесо «за сегодня» показывало часть вчерашних вращений.
      const wheel=req.query.wheel==='grand'?'grand':'daily';
      const date=req.query.date;// YYYY-MM-DD, default today (UTC)
      const day=(date?String(date):new Date().toISOString()).slice(0,10);
      const start=new Date(`${day}T00:00:00.000Z`);
      const end=new Date(`${day}T23:59:59.999Z`);
      const rows=await FortuneLog.findAll({where:{spun_at:{[Op.between]:[start,end]}},order:[['spun_at','ASC']]});
      res.json({ok:true,rows:rows.map(r=>({id:r.id,account:r.account,spun_at:r.spun_at,reward:r.reward?JSON.parse(r.reward):null})).filter(r=>(r.reward?.wheel||'daily')===wheel)});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  const toStatus=(state,wheel='daily')=>{
    const d=state?.[wheel];
    if(!d||!Number.isFinite(d.price)||!Number.isFinite(d.spins)||!Number.isFinite(d.made))throw new Error('Неизвестный формат состояния колеса');
    return {can_draw:d.spins>d.made,cost:d.price,spins_made:d.made};
  };
  const fortuneToday=()=>new Date().toISOString().slice(0,10);
  async function saveFortuneStatus(accId,accName,cd,crystals,wheel='daily'){
    try{
      const{FortuneStatus,seq}=require('../../db/index');
      if(wheel==='grand'){
        const data={account:accName,...cd,crystals:crystals??0,status_date:fortuneToday()};
        await seq.query('INSERT INTO game_extra_cache (account_id,kind,ref,data,updated_at) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data),updated_at=VALUES(updated_at)',{replacements:[accId,'fortune_status',wheel,JSON.stringify(data),new Date()]});
        return;
      }
      await FortuneStatus.upsert({account_id:accId,account:accName,can_draw:cd?.can_draw?1:0,cost:cd?.cost??0,spins_made:cd?.spins_made??0,crystals:crystals??0,status_date:fortuneToday(),updated_at:new Date()},{conflictFields:['account_id']});
    }catch(_){}
  }

  async function saveFortuneState(acc,state,crystals){
    for(const wheel of ['daily','grand']){
      let cd;
      try{cd=toStatus(state,wheel);}catch(_){continue;}
      await saveFortuneStatus(acc.id,acc.name,cd,crystals,wheel);
    }
  }

  // сохранённый статус из БД (без обращения к игре) — для отображения при загрузке страницы
  app.get('/api/fortune/status',async(req,res)=>{
    try{
      if(req.query.wheel==='grand'){
        const{seq}=require('../../db/index');
        const{QueryTypes}=require('sequelize');
        const rows=await seq.query('SELECT account_id,data,updated_at FROM game_extra_cache WHERE kind=? AND ref=?',{replacements:['fortune_status','grand'],type:QueryTypes.SELECT});
        const results=[];
        for(const row of rows){
          try{
            const d=JSON.parse(row.data);
            if(d.status_date===fortuneToday()&&typeof d.can_draw==='boolean'&&Number.isFinite(d.cost)&&Number.isFinite(d.spins_made))results.push({id:row.account_id,name:d.account,ok:true,can_draw:d.can_draw,cost:d.cost,spins_made:d.spins_made,crystals:Number(d.crystals)||0});
          }catch(_){}
        }
        return res.json({ok:true,results});
      }
      const{FortuneStatus}=require('../../db/index');
      const rows=await FortuneStatus.findAll();
      const t=fortuneToday();
      const results=rows.filter(r=>r.status_date===t).map(r=>({id:r.account_id,name:r.account,ok:true,can_draw:!!r.can_draw,cost:r.cost,spins_made:r.spins_made,crystals:parseFloat(r.crystals)||0}));
      res.json({ok:true,results});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  app.get('/api/fortune/can-draw-all',async(req,res)=>{
    try{
      const wheel=req.query.wheel==='grand'?'grand':'daily';
      const results=await opRegistry.run('fortuneCanDrawAll:'+wheel,async()=>{
        const{Account}=require('../../db/index');
        const all=await Account.findAll({order:[['id','ASC']]});
        // только аккаунты с Павильоном удачи на карте (наличие из /progress/ в special_buildings)
        const accs=all.filter(a=>String(a.special_buildings||'').split(',').includes('fortune'));
        return Promise.all(accs.map(async acc=>{
          if(!acc.access_token)return{id:acc.id,name:acc.name,ok:false,error:'no token',can_draw:false,cost:0,spins_made:0,crystals:parseFloat(acc.crystals)||0};
          try{
            const gameApi=apiForAcc(acc);
            const state=await gameApi.get('/fortune-pavilion/');
            const cd=toStatus(state,wheel);
            const crystals=parseFloat(acc.crystals)||0;
            await saveFortuneState(acc,state,crystals);
            return{id:acc.id,name:acc.name,ok:true,can_draw:cd?.can_draw??false,cost:cd?.cost??0,spins_made:cd?.spins_made??0,crystals};
          }catch(e){return{id:acc.id,name:acc.name,ok:false,error:String(e.message),can_draw:false,cost:0,spins_made:0,crystals:parseFloat(acc.crystals)||0};}
        }));
      });
      res.json({ok:true,results});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  app.post('/api/fortune/spin',async(req,res)=>{
    try{
      const{account_id,expected_cost}=req.body||{};
      const wheel=req.body?.wheel==='grand'?'grand':'daily';
      if(!account_id)return res.status(400).json({ok:false,error:'account_id обязателен'});
      const{Account,FortuneLog}=require('../../db/index');
      const acc=await Account.findByPk(account_id);
      if(!acc?.access_token)return res.status(404).json({ok:false,error:'Аккаунт не найден'});
      const ApiClient=require('../../api/client');
      const gameApi=apiForAcc(acc);
      const spins=[];
      let crystalsSpent=0;
      const accCrystals=parseFloat(acc.crystals)||0;
      // один прокрут за нажатие (не цикл — иначе крутит и платные подряд)
      const state=await gameApi.get('/fortune-pavilion/');
      const cd=toStatus(state,wheel);
      if(cd?.can_draw){
        const cost=cd.cost;
        if(cost>0&&expected_cost!==cost)return res.status(409).json({ok:false,error:'Цена изменилась или не подтверждена. Обновите статус.'});
        if(!(cost>0&&accCrystals<cost)){
          const type=cost>0?'paid':'free';
          const result=await gameApi.post('/fortune-pavilion/spin',{wheel,price:cost});
          await FortuneLog.create({account:acc.name,spun_at:new Date(),reward:result?JSON.stringify({...fortuneReward(state,result,wheel),wheel}):null});
          if(cost>0)crystalsSpent+=cost;
          spins.push({type,cost,reward:result});
        }
      }
      if(crystalsSpent>0)await acc.update({crystals:Math.max(0,accCrystals-crystalsSpent)});
      const finalState=await gameApi.get('/fortune-pavilion/');
      const finalCd=toStatus(finalState,wheel);
      await saveFortuneState(acc,finalState,Math.max(0,accCrystals-crystalsSpent));
      res.json({ok:true,spins:spins.length,crystals_spent:crystalsSpent,results:spins,can_draw:finalCd,crystals_remaining:Math.max(0,accCrystals-crystalsSpent)});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });

  app.post('/api/fortune/spin-all',async(req,res)=>{
    try{
      const{Account,FortuneLog}=require('../../db/index');
      const wheel=req.body?.wheel==='grand'?'grand':'daily';
      const ApiClient=require('../../api/client');
      const all=await Account.findAll({order:[['id','ASC']]});
      // только аккаунты с Павильоном удачи
      const accs=all.filter(a=>String(a.special_buildings||'').split(',').includes('fortune'));
      const results=[];
      for(const acc of accs){
        if(!acc.access_token){results.push({name:acc.name,ok:false,error:'no token'});continue;}
        try{
          const gameApi=apiForAcc(acc);
          const spins=[];
          let crystalsSpent=0;
          const accCrystals=parseFloat(acc.crystals)||0;
          // один прокрут на аккаунт за нажатие
          const state=await gameApi.get('/fortune-pavilion/');
          const cd=toStatus(state,wheel);
          if(cd?.can_draw&&Number.isFinite(req.body?.expected_costs?.[acc.id])&&req.body.expected_costs[acc.id]===cd.cost){
            const cost=cd.cost;
            if(!(cost>0&&accCrystals<cost)){
              const type=cost>0?'paid':'free';
              const result=await gameApi.post('/fortune-pavilion/spin',{wheel,price:cost});
              await FortuneLog.create({account:acc.name,spun_at:new Date(),reward:result?JSON.stringify({...fortuneReward(state,result,wheel),wheel}):null});
              if(cost>0)crystalsSpent+=cost;
              const r=fortuneReward(state,result,wheel);
              spins.push({type,cost,reward:r});
            }
          }
          if(crystalsSpent>0)await acc.update({crystals:Math.max(0,accCrystals-crystalsSpent)});
          // сохраняем актуальный статус (после прокрута перезапрашиваем, иначе берём исходный)
          const finalState=spins.length?await gameApi.get('/fortune-pavilion/').catch(()=>null):state;
          if(finalState)await saveFortuneState(acc,finalState,Math.max(0,accCrystals-crystalsSpent));
          results.push({name:acc.name,ok:true,spins:spins.length,crystals_spent:crystalsSpent,reward:spins[0]?.reward});
        }catch(e){results.push({name:acc.name,ok:false,error:midErr(e)});}
      }
      res.json({ok:true,results});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });
};
