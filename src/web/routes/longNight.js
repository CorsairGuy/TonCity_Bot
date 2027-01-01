'use strict';
module.exports=function(app,{makeApiForAccount,midErr}){
  const backgroundHandlers=new Map();
  const registerBackgroundAction=(path,handler)=>{backgroundHandlers.set(path,handler);app.post(path,handler)};
  const paths={event:'/long-night/',shop:'/long-night/shop',island:'/long-night/island',rating:'/long-night/island/leaderboard',puzzles:'/long-night/puzzles',fishing:'/long-night/fishing',gifts:'/long-night/gifts',offers:'/long-night/offers'};
  // Данные разделов общие между вкладками: свежий повторный вход не повторяет GET в игру.
  const sectionCache=new Map(),sectionPending=new Map(),ttl=90_000;
  const cacheKey=(id,section)=>`${id}:${section}`;
  function invalidateSections(id){for(const key of sectionCache.keys())if(!id||key.startsWith(`${id}:`))sectionCache.delete(key);for(const key of sectionPending.keys())if(!id||key.startsWith(`${id}:`))sectionPending.delete(key);}
  if(typeof app.use==='function')app.use('/api/long-night',(req,res,next)=>{if(req.method==='POST'){const m=req.path.match(/^\/(\d+)\//),id=m?.[1];invalidateSections(id);res.on('finish',()=>invalidateSections(id));}next()});
  async function readSection(id,section,force){
    const key=cacheKey(id,section),old=sectionCache.get(key);if(!force&&old&&old.expires>Date.now())return old.data;
    if(sectionPending.has(key))return sectionPending.get(key);
    const work=(async()=>{const data=await (await makeApiForAccount(id)).get(paths[section]);const seconds=data?.phase_ends_in_seconds??data?.ends_in_seconds,valid=Number.isFinite(seconds)&&seconds>=0?Math.min(ttl,seconds*1000):ttl;if(sectionPending.get(key)===work)sectionCache.set(key,{data,expires:Date.now()+valid});return data})();sectionPending.set(key,work);
    try{return await work}finally{if(sectionPending.get(key)===work)sectionPending.delete(key)}
  }
  const puzzleCache=async(id,day)=>{
    const{seq}=require('../../db/index');
    const rows=await seq.query('SELECT data FROM game_extra_cache WHERE account_id=? AND kind=? AND ref=? LIMIT 1',{replacements:[id,'long_night_puzzles',String(day)],type:require('sequelize').QueryTypes.SELECT});
    if(!rows.length)return null;
    try{const data=JSON.parse(rows[0].data);return data.expiresAt>Date.now()?data:null}catch(_){return null}
  };
  const savePuzzleCache=async(id,day,data)=>{const{seq}=require('../../db/index');await seq.query('INSERT INTO game_extra_cache (account_id,kind,ref,data,updated_at) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data),updated_at=VALUES(updated_at)',{replacements:[id,'long_night_puzzles',String(day),JSON.stringify(data),new Date()]});};
  // Повторное открытие страницы делит уже выполняемый GET острова, а не ставит второй запрос в общую очередь.
  const islandReads=new Map();
  async function readIsland(accountId){
    let pending=islandReads.get(accountId);
    if(!pending){pending=(async()=>{const api=await makeApiForAccount(accountId);return api.get(paths.island)})();islandReads.set(accountId,pending);}
    try{return await pending}finally{if(islandReads.get(accountId)===pending)islandReads.delete(accountId)}
  }
  async function automationAccounts(){const{Account}=require('../../db/index'),accounts=await Account.findAll({attributes:['id','access_token']});return accounts.filter(a=>a.access_token&&a.access_token!=='placeholder').map(a=>Number(a.id));}
  app.get('/api/long-night/automation',async(req,res)=>{
    try{const auto=require('../../modules/longNightAuto'),ids=await automationAccounts();res.json({ok:true,accounts:[...auto.selectedIds(ids)],status:auto.getStatus()});}catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/automation',async(req,res)=>{
    const ids=req.body?.accounts;if(!Array.isArray(ids)||ids.length>5000||ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length)return res.status(400).json({ok:false,error:'Некорректный список аккаунтов'});
    try{const all=await automationAccounts(),valid=new Set(all);if(ids.some(id=>!valid.has(id)))return res.status(400).json({ok:false,error:'Аккаунт недоступен'});
      const config=require('../../config'),auto=require('../../modules/longNightAuto'),previous=auto.selectedIds(all);for(const id of ids)if(!previous.has(id))auto.reset(id);
      const settings=config.loadSettings();settings.longNightAuto={disabledAccounts:[...(settings.longNightAuto?.disabledAccounts||[]).filter(id=>!valid.has(id)),...all.filter(id=>!ids.includes(id))]};config.saveSettings(settings);res.json({ok:true,accounts:ids});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/automation',async(req,res)=>{
    const id=Number(req.params.accountId),enabled=req.body?.enabled;if(!Number.isSafeInteger(id)||id<1||typeof enabled!=='boolean')return res.status(400).json({ok:false,error:'Некорректные настройки'});
    try{const all=await automationAccounts();if(!all.includes(id))return res.status(404).json({ok:false,error:'Аккаунт недоступен'});
      const config=require('../../config'),auto=require('../../modules/longNightAuto'),previous=auto.selectedIds(all);if(enabled&&!previous.has(id))auto.reset(id);if(enabled)previous.add(id);else previous.delete(id);
      const settings=config.loadSettings();settings.longNightAuto={disabledAccounts:[...(settings.longNightAuto?.disabledAccounts||[]).filter(n=>!all.includes(n)),...all.filter(n=>!previous.has(n))]};config.saveSettings(settings);res.json({ok:true,accounts:[...previous]});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  const giftHistory=require('../../modules/longNightGiftHistory');
  const saveGift=(sender,player,state,options)=>{try{giftHistory.record(sender,player,state,options);return true}catch(e){console.error('Gift history:',e.message);return false}};
  app.get('/api/long-night/gift-history',async(req,res)=>{try{res.json({ok:true,data:giftHistory.list()})}catch(e){res.status(500).json({ok:false,error:midErr(e)})}});
  app.get('/api/long-night/gift-recipients',async(req,res)=>{
    try{const{Account}=require('../../db/index'),accounts=await Account.findAll({attributes:['id','name','access_token'],order:[['id','ASC']]});
      const data=accounts.filter(a=>a.access_token&&a.access_token!=='placeholder').map(a=>{let uid=null;try{const value=JSON.parse(Buffer.from(a.access_token.split('.')[1],'base64url').toString('utf8')).tg_uid;if(value&&/^\d+$/.test(String(value)))uid=String(value)}catch(_){}return{id:a.id,name:a.name,playerId:uid}});res.json({ok:true,data});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.get('/api/long-night/:accountId/gift-players',async(req,res)=>{
    try{const search=String(req.query.search||'').trim();if(search.length>80)return res.status(400).json({ok:false,error:'Слишком длинный поиск'});
      const api=await makeApiForAccount(req.params.accountId);res.json({ok:true,data:await api.get('/long-night/gifts/players?search='+encodeURIComponent(search))});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  // Один пользовательский запуск выполняет попытки дня выбранных аккаунтов и не повторяется завтра.
  let fishingJob=null;
  app.get('/api/long-night/fishing-auto/status',async(req,res)=>{const saved=require('../../config').loadSettings()?.longNightFishingAuto;res.json({ok:true,job:fishingJob,preferences:saved?{depths:saved.depths,rewards:saved.rewards}:null});});
  app.post('/api/long-night/fishing-auto/stop',async(req,res)=>{if(fishingJob?.running)fishingJob.cancelled=true;res.json({ok:true,job:fishingJob});});
  app.post('/api/long-night/fishing-auto/start',async(req,res)=>{
    const ids=req.body?.accounts;if(!Array.isArray(ids)||!ids.length||ids.length>5000||ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length)return res.status(400).json({ok:false,error:'Выберите доступные аккаунты'});
    if(fishingJob?.running)return res.status(409).json({ok:false,error:'Авторыбалка уже выполняется'});
    let settings;try{settings=require('../../modules/longNightFishingAuto').validateOptions({depths:req.body?.depths,rewards:req.body?.rewards,match:'either',paid:true,budget:null});}catch(e){return res.status(400).json({ok:false,error:e.message});}
    try{const{Account}=require('../../db/index'),accounts=await Account.findAll({attributes:['id','name','access_token']});const valid=new Map(accounts.filter(a=>a.access_token&&a.access_token!=='placeholder').map(a=>[Number(a.id),a]));if(ids.some(id=>!valid.has(id)))return res.status(400).json({ok:false,error:'Аккаунт недоступен'});
      if(fishingJob?.running)return res.status(409).json({ok:false,error:'Авторыбалка уже выполняется'});
      const config=require('../../config'),saved=config.loadSettings();saved.longNightFishingAuto={depths:settings.depths,rewards:settings.rewards};config.saveSettings(saved);
      const job=fishingJob={id:Date.now(),running:true,cancelled:false,startedAt:Date.now(),settings,rows:ids.map(id=>({id,name:valid.get(id).name,status:'waiting',spent:0,casts:0,kept:0,rewards:[]}))};res.json({ok:true,job});
      void (async()=>{let cursor=0;const ops=require('../lib/opRegistry'),{runAutomaticFishing}=require('../../modules/longNightFishingAuto');
       async function worker(){for(;;){const index=cursor++;if(index>=job.rows.length)return;const row=job.rows[index];if(job.cancelled){row.status='cancelled';row.reason='Остановлено пользователем';continue;}
        try{const api=await makeApiForAccount(row.id),key='longNightFishing:'+row.id;if(ops.statusOf([key])[key]){row.status='error';row.reason='Другое действие рыбалки уже выполняется';continue;}row.status='running';
         const result=await ops.run(key,()=>runAutomaticFishing(api,settings,{cancelled:()=>job.cancelled,onUpdate:update=>{Object.assign(row,update);invalidateSections(String(row.id));}}));
         Object.assign(row,result,{status:result.uncertain?'error':job.cancelled?'cancelled':'done'});invalidateSections(String(row.id));
        }catch(e){row.status='error';row.reason=midErr(e);invalidateSections(String(row.id));}
       }}
       try{await Promise.all(Array.from({length:Math.min(3,job.rows.length)},()=>worker()));}finally{job.running=false;job.finishedAt=Date.now();}
      })().catch(()=>{job.running=false;job.error='Авторыбалка остановилась из-за ошибки';});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  const backgroundJobs=new Map();
  app.get('/api/long-night/background/status',async(req,res)=>{const section=String(req.query?.section||'');res.json({ok:true,job:backgroundJobs.get(section)||null});});
  app.post('/api/long-night/background/stop',async(req,res)=>{const job=backgroundJobs.get(req.body?.section);if(job?.running)job.cancelled=true;res.json({ok:true,job:job||null});});
  app.post('/api/long-night/background/start',async(req,res)=>{
    const {section,plans}=req.body||{},allowed={puzzles:['skating','sleigh'],shop:['buy'],offers:['offer-buy','offer-claim'],gifts:['gift-open','gift-own-account','gift-player-give'],fishing:['cast','deeper','keep','pearls'],calendar:['claim'],tasks:['claim'],rewards:['claim']};
    if(!Object.prototype.hasOwnProperty.call(allowed,section)||!Array.isArray(plans)||!plans.length||plans.length>5000||plans.some(p=>!Number.isSafeInteger(p?.id)||p.id<1||!Array.isArray(p.steps)||!p.steps.length||p.steps.length>100||p.steps.some(step=>!step||!allowed[section].includes(step.action)||!step.body||typeof step.body!=='object'||Array.isArray(step.body)))||new Set(plans.map(p=>p.id)).size!==plans.length)return res.status(400).json({ok:false,error:'Некорректный план фонового действия'});
    if(backgroundJobs.get(section)?.running)return res.status(409).json({ok:false,error:'Фоновое действие этого раздела уже выполняется'});
    try{const{Account}=require('../../db/index'),accounts=await Account.findAll({attributes:['id','name','access_token']});const valid=new Map(accounts.filter(a=>a.access_token&&a.access_token!=='placeholder').map(a=>[Number(a.id),a]));if(plans.some(p=>!valid.has(p.id)))return res.status(400).json({ok:false,error:'Аккаунт недоступен'});
      if(backgroundJobs.get(section)?.running)return res.status(409).json({ok:false,error:'Фоновое действие этого раздела уже выполняется'});
      const job={id:Date.now(),section,running:true,cancelled:false,startedAt:Date.now(),rows:plans.map(p=>({id:p.id,name:valid.get(p.id).name,status:'waiting',completed:0,total:p.steps.length,results:[]}))};backgroundJobs.set(section,job);res.json({ok:true,job});
      void (async()=>{let cursor=0;
       async function invoke(path,params,body){let code=200,payload;const response={status(n){code=n;return this},json(value){payload=value;return this}};await backgroundHandlers.get(path)({params,body,query:{}},response);if(code>=400||!payload?.ok)throw Error(payload?.error||`HTTP ${code}`);return payload;}
       async function worker(){for(;;){const index=cursor++;if(index>=plans.length)return;const plan=plans[index],row=job.rows[index];if(job.cancelled){row.status='cancelled';continue;}row.status='running';
        for(const step of plan.steps){if(job.cancelled){row.status='cancelled';break;}try{
         const params={accountId:String(plan.id)},body=structuredClone(step.body);let path;
         if(section==='puzzles'){path='/api/long-night/:accountId/puzzles/:type';params.type=step.action;}
         else if(section==='fishing'){path='/api/long-night/:accountId/fishing/:action';params.action=step.action;}
         else if(['calendar','tasks','rewards'].includes(section)){const api=await makeApiForAccount(plan.id),fresh=await api.get(paths.event),available=require('../../modules/longNightClaims').availableClaims(fresh,section);if(!available.some(c=>c.key===body.key&&JSON.stringify(c.body)===JSON.stringify(body.claim)))continue;path='/api/long-night/:accountId/claim';Object.assign(body,body.claim);delete body.key;delete body.claim;}
         else if(step.action==='gift-open'){
          path='/api/long-night/:accountId/gift-action';const api=await makeApiForAccount(plan.id),fresh=await api.get(paths.gifts);
          if((!Number.isFinite(Number(fresh?.opens_left))||Number(fresh.opens_left)<1)||!Array.isArray(fresh?.waiting)||!fresh.waiting.some(g=>String(g.id)===String(body.id)))throw Error('Подарок уже недоступен или дневной лимит исчерпан');body.action='open';
         }else path=step.action==='buy'?'/api/long-night/:accountId/buy':`/api/long-night/:accountId/${step.action}`;
         invalidateSections(String(plan.id));const result=await invoke(path,params,body);invalidateSections(String(plan.id));row.completed++;row.results.push({action:step.action,result:result.result??result.data?.result??null,earned:result.earned??null,exchange:result.exchange??null,resynced:!!result.resynced});
        }catch(e){row.status='error';row.error=midErr(e);invalidateSections(String(plan.id));try{const api=await makeApiForAccount(plan.id);row.data=await api.get(paths[section]||paths.event);row.resynced=true;}catch(_){}break;}}
        if(row.status==='running')row.status='done';
       }}
       try{await Promise.all(Array.from({length:Math.min(3,plans.length)},()=>worker()));}finally{job.running=false;job.finishedAt=Date.now();}
      })().catch(e=>{job.running=false;job.error=midErr(e)});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.get('/api/long-night/:accountId/:section',async(req,res)=>{
    try{const path=paths[req.params.section];if(!path)return res.status(400).json({ok:false,error:'Неизвестный раздел'});
      const data=req.params.section==='island'?await readIsland(req.params.accountId):await readSection(req.params.accountId,req.params.section,req.query?.force==='1');
      if(req.params.section==='gifts')try{giftHistory.current(req.params.accountId,data)}catch(e){console.error('Gift history:',e.message)}
      const claims=req.params.section==='event'?Object.fromEntries(['calendar','tasks','rewards'].map(section=>[section,require('../../modules/longNightClaims').availableClaims(data,section)])):undefined;
      const rewards=req.params.section==='puzzles'?await puzzleCache(req.params.accountId,data.day).catch(()=>null):undefined;
      res.json({ok:true,data,claims,rewards});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  registerBackgroundAction('/api/long-night/:accountId/fishing/:action',async(req,res)=>{
    const action=req.params.action;if(!['cast','deeper','keep','pearls'].includes(action))return res.status(400).json({ok:false,error:'Неизвестное действие рыбалки'});
    const ops=require('../lib/opRegistry'),key='longNightFishing:'+req.params.accountId;if(ops.statusOf([key])[key])return res.status(409).json({ok:false,error:'Действие рыбалки уже выполняется'});
    try{const data=await ops.run(key,async()=>{const api=await makeApiForAccount(req.params.accountId),state=await api.get(paths.fishing);let body;
      try{body=require('../../modules/longNightFishing').validateAction(state,action,req.body||{})}catch(e){e.status=409;throw e;}
      // Рыбалка возвращает состояние, обмен жемчужин — только награды.
      let result;try{result=await api.post('/long-night/fishing/'+action,body)}catch(error){
        let observed;try{observed=await api.get(paths.fishing)}catch(_){}
        if(require('../../modules/longNightFishing').changedAfter(state,action,observed))return{data:observed,resynced:true,notice:'Ответ игры потерян; состояние перечитано. Проверьте полученную награду.'};
        error.status=409;error.message='Ответ игры не получен или действие не подтверждено; обновите данные перед повтором';throw error;
      }
      if(action!=='pearls'){
        if(result&&Array.isArray(result.depths))return{data:result};
        let observed;try{observed=await api.get(paths.fishing)}catch(_){}
        if(require('../../modules/longNightFishing').changedAfter(state,action,observed))return{data:observed,resynced:true,notice:'Игра вернула неполный ответ; состояние перечитано. Проверьте награду.'};
        const error=new Error('Игра не подтвердила действие; обновите данные перед повтором');error.status=409;throw error;
      }
      let updated=null;try{updated=await api.get(paths.fishing)}catch(_){}return{data:updated,exchange:result};
    });invalidateSections(req.params.accountId);res.json({ok:true,...data});}catch(e){invalidateSections(req.params.accountId);res.status(e.status||500).json({ok:false,error:midErr(e)});}
  });
  async function giveGift(api,sender,id){
    const players=await api.get('/long-night/gifts/players?search='+encodeURIComponent(String(id)));
    const player=Array.isArray(players)?players.find(p=>String(p.id)===String(id)):null;
    if(!player){const e=new Error('Игра не нашла получателя');e.status=409;throw e;}
    if(Number(player.again_in_days)>0){let state;try{state=await api.get(paths.gifts)}catch(_){}saveGift(sender,player,state,{againDays:player.again_in_days});const e=new Error(`Повторный подарок доступен через ${player.again_in_days} дн.`);e.status=409;throw e;}
    let result,data=null,resynced=false;
    try{result=await api.post('/long-night/gifts/give',{to:player.id})}catch(error){
      try{data=await api.get(paths.gifts)}catch(_){}
      if(String(data?.given?.id)!==String(player.id)){const e=new Error('Отправка не подтверждена; обновите данные перед повтором');e.status=409;throw e;}
      resynced=true;
    }
    if(!data)try{data=await api.get(paths.gifts)}catch(_){}
    const historySaved=saveGift(sender,player,data,{sent:true});return{result,data,resynced,historySaved};
  }
  registerBackgroundAction('/api/long-night/:accountId/gift-action',async(req,res)=>{
    const {action,id}=req.body||{};if(!['give','open'].includes(action)||!(typeof id==='string'||Number.isSafeInteger(id))||!String(id).length||String(id).length>100)return res.status(400).json({ok:false,error:'Некорректный подарок'});
    try{const api=await makeApiForAccount(req.params.accountId);if(action==='give')return res.json({ok:true,...await giveGift(api,req.params.accountId,id)});
      const result=await api.post('/long-night/gifts/open',{id});let data=null;try{data=await api.get(paths.gifts)}catch(_){}res.json({ok:true,result,data});
    }catch(e){res.status(e.status||500).json({ok:false,error:midErr(e)});}
  });
  registerBackgroundAction('/api/long-night/:accountId/gift-own-account',async(req,res)=>{
    const sender=Number(req.params.accountId),targetId=req.body?.target_account_id;
    if(!Number.isSafeInteger(sender)||!Number.isSafeInteger(targetId)||sender<=0||targetId<=0||sender===targetId)return res.status(400).json({ok:false,error:'Выберите другой аккаунт'});
    try{const{Account}=require('../../db/index'),target=await Account.findByPk(targetId);if(!target?.access_token||target.access_token==='placeholder')return res.status(404).json({ok:false,error:'У получателя нет токена'});
      let uid;try{uid=JSON.parse(Buffer.from(target.access_token.split('.')[1],'base64url').toString('utf8')).tg_uid}catch(_){}
      if(!uid||!/^\d+$/.test(String(uid)))return res.status(409).json({ok:false,error:'Не удалось определить игровой ID получателя; обновите токен аккаунта'});
      const api=await makeApiForAccount(sender);res.json({ok:true,...await giveGift(api,sender,uid)});
    }catch(e){res.status(e.status||500).json({ok:false,error:midErr(e)});}
  });
  registerBackgroundAction('/api/long-night/:accountId/gift-player-give',async(req,res)=>{
    const id=req.body?.id;if(!(typeof id==='string'&&/^\d+$/.test(id))&&!(Number.isSafeInteger(id)&&id>0))return res.status(400).json({ok:false,error:'Некорректный игровой ID'});
    try{const api=await makeApiForAccount(req.params.accountId);res.json({ok:true,...await giveGift(api,req.params.accountId,id)});}catch(e){res.status(e.status||500).json({ok:false,error:midErr(e)});}
  });
  registerBackgroundAction('/api/long-night/:accountId/offer-buy',async(req,res)=>{
    const {day,price}=req.body||{};if(!Number.isInteger(day)||!price||typeof price!=='object')return res.status(400).json({ok:false,error:'Некорректное предложение'});
    try{const api=await makeApiForAccount(req.params.accountId),state=await api.get(paths.offers),offer=state?.offer,current=offer?.price;
      if(state?.day!==day||!offer||offer.bought||!current||current.stars||current.nanotons||(!current.coins&&!current.crystals)||JSON.stringify(current)!==JSON.stringify(price))return res.status(409).json({ok:false,error:'Предложение изменилось или оплата недоступна; обновите данные'});
      const result=await api.post('/long-night/offers/buy',{day});let data=null;try{data=await api.get(paths.offers)}catch(_){}res.json({ok:true,result,data});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  registerBackgroundAction('/api/long-night/:accountId/offer-claim',async(req,res)=>{
    const tier=req.body?.tier;if(!Number.isInteger(tier)||tier<=0)return res.status(400).json({ok:false,error:'Некорректная награда'});
    try{const api=await makeApiForAccount(req.params.accountId),state=await api.get(paths.offers),step=state?.steps?.find(x=>x.offers===tier&&!x.claimed&&state.bought>=x.offers);if(!step)return res.status(409).json({ok:false,error:'Награда недоступна; обновите данные'});
      const result=await api.post('/long-night/claim',{kind:'offers',tier});let data=null;try{data=await api.get(paths.offers)}catch(_){}res.json({ok:true,result,data});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/collect-all',async(req,res)=>{
    const{section,plans}=req.body||{};
    if(!['tasks','rewards'].includes(section)||!Array.isArray(plans)||plans.some(p=>!Number.isInteger(p?.id)||!Array.isArray(p.claims)||p.claims.some(c=>typeof c?.key!=='string'||!c.body||typeof c.body!=='object'))||new Set(plans.map(p=>p.id)).size!==plans.length)return res.status(400).json({ok:false,error:'Некорректный список наград'});
    try{
      const opRegistry=require('../lib/opRegistry');
      const opKey='longNightCollectAll:'+section;
      if(opRegistry.statusOf([opKey])[opKey])return res.status(409).json({ok:false,error:'Сбор уже выполняется'});
      const results=await opRegistry.run(opKey,async()=>{
        const{Account}=require('../../db/index');
        const{availableClaims,collectAccount}=require('../../modules/longNightClaims');
        const accounts=await Account.findAll({order:[['id','ASC']]});
        const byId=new Map(accounts.filter(a=>a.access_token&&a.access_token!=='placeholder').map(a=>[a.id,a]));
        const results=[];
        for(const plan of plans.filter(p=>p.claims.length)){
          const acc=byId.get(plan.id);
          if(!acc){results.push({id:plan.id,ok:false,collected:0,error:'Аккаунт недоступен'});continue;}
          try{
            const api=await makeApiForAccount(acc.id);
            const unique=[...new Map(plan.claims.map(c=>[c.key,c])).values()];
            const result=await collectAccount(api,section,unique);
            const claims=Object.fromEntries(['tasks','rewards'].map(s=>[s,availableClaims(result.data,s)]));
            results.push({id:acc.id,name:acc.name,ok:true,...result,claims});
          }catch(e){let data=null,claims;try{const api=await makeApiForAccount(acc.id);data=await api.get(paths.event);claims=Object.fromEntries(['tasks','rewards'].map(s=>[s,availableClaims(data,s)]));}catch(_){}results.push({id:acc.id,name:acc.name,ok:false,collected:e.collected||0,error:midErr(e),data,claims});}
        }
        return results;
      });
      res.json({ok:true,results});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  registerBackgroundAction('/api/long-night/:accountId/puzzles/:type',async(req,res)=>{
    const type=req.params.type;if(!['skating','sleigh'].includes(type))return res.status(400).json({ok:false,error:'Неизвестная головоломка'});
    const key='longNightPuzzle:'+req.params.accountId;const ops=require('../lib/opRegistry');
    if(ops.statusOf([key])[key])return res.status(409).json({ok:false,error:'Головоломка аккаунта уже решается'});
    try{
      const output=await ops.run(key,async()=>{
        const api=await makeApiForAccount(req.params.accountId);
        const state=await api.get('/long-night/puzzles');const game=state?.[type];
        if(!game?.board||!Number.isInteger(state.day)||!Number.isInteger(game.fewest))throw Error('Игра вернула некорректное поле головоломки');
        if(game.perfect)return{already:true,data:state,rewards:await puzzleCache(req.params.accountId,state.day).catch(()=>null)};
        const event=await api.get('/long-night/');if(event?.can_collect===false)throw Error('Награда недоступна: недостаточно населения города');
        const moves=require('../../modules/longNightPuzzles').solvePuzzle(type,game.board);
        if(moves.length!==game.fewest)throw Error(`Решение за ${moves.length} ходов не совпало с минимумом игры (${game.fewest})`);
        const result=await api.post('/long-night/puzzles/solve',{puzzle:'puzzle_'+type,day:state.day,moves});
        game.solved=true;game.perfect=true;
        let rewards=await puzzleCache(req.params.accountId,state.day).catch(()=>null);
        rewards=rewards||{expiresAt:Date.now()+Math.max(1,Number(state.ends_in_seconds)||86400)*1000,earned:{}};
        if(!rewards.earned||typeof rewards.earned!=='object')rewards.earned={};
        const earned=Number(result?.snowflakes);if(Number.isFinite(earned))rewards.earned[type]=(Number(rewards.earned[type])||0)+earned;
        let cacheError=false;try{await savePuzzleCache(req.params.accountId,state.day,rewards)}catch(_){cacheError=true;}
        return{data:state,rewards,earned:Number.isFinite(earned)?earned:null,cacheError};
      });
      res.json({ok:true,...output});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  registerBackgroundAction('/api/long-night/:accountId/claim',async(req,res)=>{
    try{const b=req.body||{};if(!['window','day','all','lights','road'].includes(b.kind)&&!(/^[a-z][a-z0-9_]{0,80}$/.test(b.kind||'')))return res.status(400).json({ok:false,error:'Некорректная награда'});
      const api=await makeApiForAccount(req.params.accountId);const result=await api.post('/long-night/claim',b);res.json({ok:true,result});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
    finally{islandReads.delete(req.params.accountId);}
  });
  // План привязан к актуальному снимку и аккаунту; повторное применение невозможно.
  const islandPlans=new Map();
  const islandLayoutKey=id=>'longNightLayout:'+id;
  function layoutFingerprint(d){return JSON.stringify({running:d.running,day:d.day,rate:d.rate,tree:d.tree?.rate,board:(d.board||[]).map(c=>[c.x,c.y,c.ground,!!c.lit]),pieces:(d.pieces||[]).map(p=>[p.kind,p.resident??null,p.level??null,p.x,p.y,p.rate??null,!!p.granted,!!p.lit])});}
  // Долгий перебор выполняется отдельно от блокировок острова. План всегда
  // привязан к исходному снимку и повторно сверяется перед применением.
  let exhaustiveJob=null,exhaustiveHandle=null;
  app.get('/api/long-night/island-layout/exhaustive/status',async(req,res)=>res.json({ok:true,job:exhaustiveJob}));
  app.post('/api/long-night/:accountId/island-layout/exhaustive/start',async(req,res)=>{
    const id=Number(req.params.accountId);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({ok:false,error:'Некорректный аккаунт'});
    if(exhaustiveJob?.running)return res.status(409).json({ok:false,error:'Полный перебор уже выполняется'});
    try{const island=await readIsland(String(id)),fingerprint=layoutFingerprint(island);if(exhaustiveJob?.running)return res.status(409).json({ok:false,error:'Полный перебор уже выполняется'});
      const saved=islandPlans.get(String(id)),initialPlan=saved?.fingerprint===fingerprint?saved.plan:null;
      const job=exhaustiveJob={id:Date.now(),accountId:id,running:true,stopping:false,startedAt:Date.now(),nodes:0,examined:0,pruned:0,bestRate:Number(island.rate)||0};
      const handle=exhaustiveHandle=require('../../modules/longNightLayoutWorker').startExhaustive(island,{initialPlan,onProgress:p=>{Object.assign(job,p)}});
      let checking=false;const monitor=setInterval(async()=>{if(!job.running||job.stopping||checking)return;checking=true;try{const current=await readIsland(String(id));if(job.running&&layoutFingerprint(current)!==fingerprint){job.stale=true;job.stopping=true;handle.cancel();}}catch(_){}finally{checking=false}},30000);monitor.unref?.();
      handle.done.then(plan=>{clearInterval(monitor);if(job.stale){Object.assign(job,{running:false,finishedAt:Date.now(),status:'stale',error:'Остров изменился во время перебора. Запустите поиск заново.'});return;}const token=require('node:crypto').randomUUID();islandPlans.set(String(id),{token,fingerprint,plan,expires:Date.now()+10*60*1000});Object.assign(job,{running:false,finishedAt:Date.now(),status:plan.cancelled?'stopped':'finished',examined:plan.examined,nodes:plan.searchNodes,pruned:plan.pruned,bestRate:plan.estimatedRate,plan:{accountId:id,token,...plan}});}).catch(e=>{clearInterval(monitor);Object.assign(job,{running:false,finishedAt:Date.now(),status:'error',error:midErr(e)});});
      res.json({ok:true,job});
    }catch(e){if(exhaustiveJob?.accountId===id&&exhaustiveJob.running)exhaustiveJob.running=false;res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/island-layout/exhaustive/stop',async(req,res)=>{
    const id=Number(req.params.accountId);if(!exhaustiveJob?.running||exhaustiveJob.accountId!==id)return res.status(409).json({ok:false,error:'Для этого острова нет запущенного перебора'});
    exhaustiveJob.stopping=true;exhaustiveHandle.cancel();res.json({ok:true,job:exhaustiveJob});
  });
  app.post('/api/long-night/:accountId/island-layout/optimize',async(req,res)=>{
    const id=req.params.accountId,ops=require('../lib/opRegistry'),key=islandLayoutKey(id);
    if(ops.statusOf([key])[key])return res.status(409).json({ok:false,error:'Расстановка уже рассчитывается или применяется'});
    try{const result=await ops.run(key,async()=>{
      const island=await readIsland(id),fingerprint=layoutFingerprint(island);
      const plan=await require('../../modules/longNightLayoutWorker').calculate(island);
      const token=require('node:crypto').randomUUID();islandPlans.set(id,{token,fingerprint,plan,expires:Date.now()+10*60*1000});
      return {token,...plan};
    });res.json({ok:true,...result});}catch(e){res.status(400).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/island-layout/apply',async(req,res)=>{
    const id=req.params.accountId,ops=require('../lib/opRegistry'),key=islandLayoutKey(id),saved=islandPlans.get(id);
    if(ops.statusOf([key])[key])return res.status(409).json({ok:false,error:'Расстановка уже рассчитывается или применяется'});
    if(!saved||saved.token!==req.body?.token||saved.expires<Date.now())return res.status(409).json({ok:false,error:'План устарел. Рассчитайте расстановку заново.'});
    islandPlans.delete(id);let completed=0;
    try{const result=await ops.run(key,async()=>{
      const api=await makeApiForAccount(id);let state=await api.get(paths.island);
      if(layoutFingerprint(state)!==saved.fingerprint)throw Error('Остров изменился после расчёта. Рассчитайте план заново.');
      let expected=state;
      for(const move of saved.plan.moves){
        state=await api.get(paths.island);
        if(layoutFingerprint(state)!==layoutFingerprint(expected))throw Error('Остров изменился во время перемещений. Выполнение остановлено.');
        const piece=state.pieces?.[move.piece],cell=state.board?.find(c=>c.x===move.to.x&&c.y===move.to.y);
        if(!piece||piece.kind!==move.kind||(piece.resident??null)!==move.resident||piece.x!==move.from.x||piece.y!==move.from.y||!cell||cell.ground!=='plot'||(piece.kind!=='lantern'&&!cell.lit)||state.pieces.some(p=>p.x===move.to.x&&p.y===move.to.y))throw Error('Следующее перемещение больше недоступно. Выполнение остановлено.');
        let returned;
        try{returned=await api.post('/long-night/island/move',{piece:move.piece,x:move.to.x,y:move.to.y});completed++;}
        catch(error){
          // Ответ мог потеряться после успешного хода. Не повторяем запрос и проверяем клетку.
          let observed;try{observed=await api.get(paths.island)}catch(_){throw Error('Игра не подтвердила результат перемещения. Обновите остров перед повтором.');}
          const moved=observed.pieces?.[move.piece];
          if(moved&&moved.kind===move.kind&&(moved.resident??null)===move.resident&&moved.x===move.to.x&&moved.y===move.to.y)completed++;
          throw Error('Перемещения остановлены после ошибки ответа игры. Обновите остров перед повтором.');
        }
        expected=returned?.pieces&&returned?.board?returned:await api.get(paths.island);
        const moved=expected.pieces?.[move.piece];
        if(!moved||moved.kind!==move.kind||(moved.resident??null)!==move.resident||moved.x!==move.to.x||moved.y!==move.to.y)throw Error('Игра не подтвердила перемещение. Выполнение остановлено.');
      }
      return {completed,data:expected,estimatedRate:saved.plan.estimatedRate};
    });res.json({ok:true,...result});}catch(e){res.status(409).json({ok:false,completed,error:midErr(e)});}
    finally{islandReads.delete(id);}
  });
  app.post('/api/long-night/:accountId/island/:action',async(req,res)=>{
    const ops=require('../lib/opRegistry'),lock=islandLayoutKey(req.params.accountId);if(ops.statusOf([lock])[lock])return res.status(409).json({ok:false,error:'На острове уже выполняется операция'});return ops.run(lock,async()=>{
    const action=req.params.action;
    if(!['collect','upgrade-tree','build','settle','move','upgrade','santa'].includes(action))return res.status(400).json({ok:false,error:'Неизвестное действие'});
    const layoutKey=islandLayoutKey(req.params.accountId);
    if(require('../lib/opRegistry').statusOf([layoutKey])[layoutKey])return res.status(409).json({ok:false,error:'Дождитесь завершения расстановки острова'});
    try{const api=await makeApiForAccount(req.params.accountId);const body={...(req.body||{})};
      if(['upgrade-tree','santa','build','upgrade','move','settle'].includes(action)){
        const island=await api.get('/long-night/island');
        if(action==='upgrade-tree'){
          const price=body.expected_cost;delete body.expected_cost;
          if(!Number.isFinite(price)||price<0||island?.tree?.upgrade_cost!==price||!island?.running||!Number.isFinite(island.day)||!Number.isFinite(island.tree.upgrade_day)||island.day<island.tree.upgrade_day)return res.status(409).json({ok:false,error:'Условия улучшения изменились. Обновите остров.'});
        }else if(action==='build'){
          const price=body.expected_cost;delete body.expected_cost;
          const building=island?.buildings?.find(x=>x.kind===body.kind),plot=island?.board?.find(x=>x.x===body.x&&x.y===body.y);
          if(!Number.isFinite(price)||price<0||building?.cost!==price||!Number.isFinite(island.day)||!Number.isFinite(building?.day)||building.day>island.day||!Array.isArray(island.pieces)||(Number.isFinite(building?.max)&&island.pieces.filter(x=>x.kind===body.kind).length>=building.max)||!plot||plot.ground!=='plot'||(body.kind!=='lantern'&&!plot.lit)||island.pieces?.some(x=>x.x===body.x&&x.y===body.y))return res.status(409).json({ok:false,error:'Условия строительства изменились. Обновите остров.'});
        }else if(action==='settle'){
          const plot=island?.board?.find(x=>x.x===body.x&&x.y===body.y);
          if(typeof body.resident!=='string'||!Array.isArray(island.residents)||!island.residents.some(x=>x.resident===body.resident)||!Array.isArray(island.pieces)||island.pieces.some(x=>x.resident===body.resident||x.x===body.x&&x.y===body.y)||!plot||plot.ground!=='plot'||!plot.lit)return res.status(409).json({ok:false,error:'Житель или клетка недоступны. Обновите остров.'});
        }else if(action==='upgrade'||action==='move'){
          const expected=body.expected_piece;delete body.expected_piece;const piece=island?.pieces?.[body.piece];
          if(!Number.isInteger(body.piece)||!piece||!expected||piece.x!==expected.x||piece.y!==expected.y||piece.kind!==expected.kind)return res.status(409).json({ok:false,error:'Постройка изменилась. Обновите остров.'});
          if(action==='upgrade'){
            const price=body.expected_cost;delete body.expected_cost;
            if(!Number.isFinite(price)||price<0||piece.upgrade_cost!==price)return res.status(409).json({ok:false,error:'Цена изменилась. Обновите остров.'});
          }else{
            const plot=island?.board?.find(x=>x.x===body.x&&x.y===body.y);
            if(!plot||plot.ground!=='plot'||(piece.kind!=='lantern'&&!plot.lit)||island.pieces.some(x=>x.x===body.x&&x.y===body.y))return res.status(409).json({ok:false,error:'Клетка недоступна. Обновите остров.'});
          }
        }else{
          const expected=body.expected_item;delete body.expected_item;
          const wish=body.wish,choice=island?.santa?.wishes?.[wish];
          if(!Number.isInteger(wish)||wish<0||!choice||choice.item_id!==expected||island.santa.granted||!Number.isFinite(island.gold)||!Number.isFinite(island.santa.windows)||island.gold<island.santa.windows)return res.status(409).json({ok:false,error:'Желание недоступно или изменилось. Обновите остров.'});
        }
      }
      const result=await api.post('/long-night/island/'+action,body);res.json({ok:true,result});}
    catch(e){res.status(500).json({ok:false,error:midErr(e)});}
    finally{islandReads.delete(req.params.accountId);}
    });
  });
  registerBackgroundAction('/api/long-night/:accountId/buy',async(req,res)=>{
    try{const {offer,amount,expected_price}=req.body||{};if(!(typeof offer==='string'&&/^[a-z0-9_]{1,80}$/.test(offer))||!Number.isSafeInteger(amount)||amount<1||!Number.isFinite(expected_price)||expected_price<0)return res.status(400).json({ok:false,error:'Некорректная покупка'});
      const api=await makeApiForAccount(req.params.accountId);const shop=await api.get('/long-night/shop');const item=shop?.offers?.find(x=>x.id===offer);
      if(!item||item.locked||!Number.isFinite(item.price)||item.price!==expected_price||!Number.isFinite(item.limit)||!Number.isFinite(item.bought)||amount>item.limit-item.bought||!Number.isFinite(shop.snowflakes)||amount*item.price>shop.snowflakes)return res.status(409).json({ok:false,error:'Цена, баланс или лимит изменились; обновите магазин'});
      let result;try{result=await api.post('/long-night/shop/buy',{offer,amount})}catch(error){
        let observed;try{observed=await api.get('/long-night/shop')}catch(_){}const updated=observed?.offers?.find(x=>x.id===offer);
        invalidateSections(req.params.accountId);if(updated&&Number(updated.bought)>=Number(item.bought)+amount)return res.json({ok:true,resynced:true,data:observed});
        return res.status(409).json({ok:false,error:'Ответ игры не получен или покупка не подтверждена; обновите магазин перед повтором'});
      }
      invalidateSections(req.params.accountId);res.json({ok:true,result});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
};
