'use strict';
const logger=require('../../utils/logger');
const {logAction}=require('../../modules/cityActionLog');
const opRegistry=require('../lib/opRegistry');
const cityLive=require('../../utils/cityLive');
const{buildingsMap,reconstructYieldAt,renovationComponentsAt}=require('../cityStats');
const{syncCityResources}=require('../../utils/cityResources');

// Действия по городу (страница "Города" → "Карта" → редактор карты, см. client/src/pages/CityMap.tsx)
// — заменяет автоматику по эталонному плану (см. modules/progress.js). Только цели улучшений
// сохраняются (city_upgrade_target) — их читает уже существующий цикл ожидания строителей.
// Строительство/перемещение/снос/реконструкция/реновация — разовые живые действия, клетку выбирает
// пользователь кликом на реальной карте аккаунта, никуда не сохраняются.
//
// Игровые эндпоинты (POST /progress/, единый payload-массив) подтверждены реверсом бандла игры:
//   build:        [{type:'build',id,x,y}]      (уже используется modules/progress.js для upgrade)
//   move:         [{type:'move',x,y,to:{x,y}}]
//   demolish:     [{type:'destroy',id,x,y}]     — внутриигровой тип "destroy", не "demolish"
//   reconstruct:  [{type:'reconstruct',id,x,y}] — тратит предмет "component" (components_required шт.),
//                 сбрасывает здание на 1 уровень взамен на мастерпланы. Доступно при
//                 is_reconstructible && required_lvl!=null && level>=required_lvl (клиент игры,
//                 BuildingMenu: be = is_reconstructible && !isUnderConstruction && level>=required_lvl && enoughComponents)
//   renovate:     [{type:'renovate',id,x,y}]    — тратит предмет "masterplan" (masterplans_num шт.),
//                 эволюционирует здание в next_id (следующий звёздный тир). Доступно при
//                 is_renovatable && next_id!=null && required_lvl!=null && level>=required_lvl (клиент игры,
//                 BuildingMenu: pe = is_renovatable && next_id!==null && !isUnderConstruction && level>=required_lvl && enoughMasterplans)
// Наличие нужного количества component/masterplan НЕ проверяем на сервере бота — редактор карты
// фильтрует только структурную применимость (флаг + уровень), нехватку материалов вернёт сама игра.
module.exports=function(app,ctx){
  const{makeApiForAccount}=ctx;

  async function findAccountByName(name){
    const{Account}=require('../../db/index');
    const acc=await Account.findOne({where:{name}});
    if(!acc?.access_token)throw Object.assign(new Error('Аккаунт не найден'),{status:404});
    return acc;
  }

  // синхронизация снимка карты после разового действия — просто перечитать /progress/ и
  // сохранить, БЕЗ запуска цикла улучшений (это делает отдельный фоновый процесс)
  async function resyncSnapshot(api,name,knownSections){
    try{
      const{CitySnapshot}=require('../../db/index');
      const prog=await api.get('/progress/');
      const buildings=Array.isArray(prog?.progress?.data?.buildings)?prog.progress.data.buildings:[];
      // список секций пишем ТОЛЬКО если игра его дала: "[]" означало бы «всё заперто» и карта
      // нарисовала бы замки на всём городе (см. progress.js unlockedSectionsOf)
      const rawSections=prog?.progress?.unlocked_sections;
      // Секции только открываются: ответ POST не должен скрыть секцию из более свежего GET.
      const unlockedSections=Array.isArray(knownSections)
        ?[...new Set([...(Array.isArray(rawSections)?rawSections:[]),...knownSections])]
        :(Array.isArray(rawSections)?rawSections:null);
      const row={account:name,buildings:JSON.stringify(buildings),updated_at:new Date()};
      if(unlockedSections)row.unlocked_sections=JSON.stringify(unlockedSections);
      await CitySnapshot.upsert(row,{conflictFields:['account']});
      logger.info(`[${name}] [city-strategy] снимок: построек ${buildings.length}, секций ${unlockedSections?unlockedSections.length:'игра не прислала список'}`);
      cityLive.broadcast(name,buildings,unlockedSections);
      return{buildings,unlockedSections};
    }catch(e){
      logger.warn(`[${name}] [city-strategy] resync: ${e.message}`);
      // Открытие секции уже состоялось: сохраняем его ответ, даже если последующий GET упал.
      if(Array.isArray(knownSections))try{
        const{CitySnapshot}=require('../../db/index');
        const saved=await CitySnapshot.findOne({where:{account:name}});
        let previous;try{previous=saved?.unlocked_sections?JSON.parse(saved.unlocked_sections):null;}catch{}
        const unlockedSections=[...new Set([...(Array.isArray(previous)?previous:[]),...knownSections])];
        await CitySnapshot.update({unlocked_sections:JSON.stringify(unlockedSections),updated_at:new Date()},{where:{account:name}});
        if(saved){
          const buildings=saved.buildings?JSON.parse(saved.buildings):[];
          cityLive.broadcast(name,buildings,unlockedSections);
          return{buildings,unlockedSections};
        }
      }catch(saveError){logger.warn(`[${name}] [city-strategy] секции не сохранены: ${saveError.message}`);}
      return null;
    }
  }

  // живые обновления построек (SSE) — без поллинга: подключается к cityLive.broadcast, который
  // уже вызывается на каждой записи CitySnapshot (фоновый цикл прокачки + ручные действия ниже).
  app.get('/api/city-strategy/:account/live-stream',(req,res)=>{
    res.setHeader('Content-Type','text/event-stream');
    res.setHeader('Cache-Control','no-cache');
    res.setHeader('Connection','keep-alive');
    res.setHeader('X-Accel-Buffering','no');
    cityLive.subscribe(req.params.account,res);
    req.on('close',()=>{cityLive.unsubscribe(req.params.account,res);});
  });

  // ручное обновление карты с живой игры (кнопка "Обновить" на странице карты города) — в отличие
  // от api.city() (читает кэш CitySnapshot из БД), реально дёргает /progress/ прямо сейчас
  app.post('/api/city-strategy/:account/refresh',async(req,res)=>{
    try{
      const result=await opRegistry.run(`cityRefresh:${req.params.account}`,async()=>{
        const acc=await findAccountByName(req.params.account);
        const api=await makeApiForAccount(acc.id,{noLock:true});
        const result=await resyncSnapshot(api,acc.name);
        if(result===null)return{status:500,body:{ok:false,error:'Не удалось получить данные с игры'}};
        // заодно — условия построек и бонусы гильдии в БД (панель берёт их оттуда)
        const live=require('../../utils/cityLiveData');
        await live.syncBuildCriteria(api,acc.name).catch(e=>logger.warn(`[${acc.name}] [refresh] критерии построек: ${e.message}`));
        await live.syncGuildBenefits(api,acc.name).catch(e=>logger.warn(`[${acc.name}] [refresh] бонусы гильдии: ${e.message}`));
        try{
          const diversity=await api.get('/progress/diversity');
          await require('../../modules/townhall').saveDiversity(acc.name,diversity);
        }catch(e){logger.warn(`[${acc.name}] [refresh] разнообразие: ${e.message}`);}

        return{status:200,body:{ok:true,buildings:result.buildings,unlockedSections:result.unlockedSections}};
      });
      res.status(result.status).json(result.body);
    }catch(e){res.status(e.status||500).json({ok:false,error:e.message});}
  });

  // запас компонентов/мастерпланов (вкладки "Реконструкция"/"Реновация") — ПОЛНОСТЬЮ из БД
  // (Inventory, синхронизируется modules/inventory.js раз в день), без единого живого запроса.
  // id=13 "Компонент" (тратится на реконструкцию), id=12 "Мастерплан" (тратится на реновацию,
  // выдаётся за реконструкцию) — см. config/items.json.
  app.get('/api/city-strategy/:account/resources',async(req,res)=>{
    try{
      const{Inventory}=require('../../db/index');
      const rows=await Inventory.findAll({where:{account:req.params.account,name:['12','13','43']}});
      const byName=Object.fromEntries(rows.map(r=>[r.name,Number(r.marketable||0)+Number(r.locked||0)]));
      res.json({ok:true,components:byName['13']||0,masterplans:byName['12']||0,keys:byName['43']||0});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // скидки/бонусы гильдии — сверено с бандлом игры (composable "benefits"):
  // buildingPurchaseDiscount = 1-(building_purchases_discount||0) — постройка, применяется ОТДЕЛЬНО
  // от скидки политик (Gc().buildCostMultiplier), обе перемножаются на итоговую цену;
  // upgradeDiscount = 1-(upgrades_discount||0) — улучшение, аналогично перемножается с
  // Gc().upgradeCostMultiplier (см. modules/progress.js loadPolicyEffects); income_boost — доход
  // города ×(1+income_boost), ПОСЛЕДНИЙ множитель по порядку (см. cityStats.js computeCityStats,
  // reference_game_formulas.md — строка "Бонус гильдии" на экране "Обзор доходов" в самой игре)
  app.get('/api/city-strategy/:account/guild-benefits',async(req,res)=>{
    try{
      // из БД (GuildSnapshot.benefits), игру не трогает — см. utils/cityLiveData.js
      const b=await require('../../utils/cityLiveData').loadGuildBenefits(req.params.account);
      res.json({
        ok:true,
        building_purchases_discount:Number(b?.building_purchases_discount||0),
        upgrades_discount:Number(b?.upgrades_discount||0),
        income_boost:Number(b?.income_boost||0),
      });
    }catch(e){res.status(e.status||500).json({ok:false,error:e.message});}
  });

  // бонус "Разнообразие" (строка "Разнообразие +N%" на экране "Обзор доходов" в игре) — ПОЛНОСТЬЮ
  // из БД, без единого живого запроса: /progress/diversity уже опрашивается в modules/townhall.js
  // (страница "Ратуша" → "Разнообразие") на своём обычном цикле и складывается в TownhallDiversity —
  // income_bonus просто дополнительное поле того же снимка. income_bonus — сырое число (0.1 = +10%).
  app.get('/api/city-strategy/:account/diversity',async(req,res)=>{
    try{
      const{TownhallDiversity}=require('../../db/index');
      const row=await TownhallDiversity.findOne({where:{account:req.params.account}});
      res.json({ok:true,income_bonus:row?.income_bonus??0});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // критерии доступности построек — живой эндпоинт игры (GET /buildings/criteria, найден в бандле:
  // маршрут buildings.criteria в общей карте эндпоинтов), отдаёт настоящее условие покупки для
  // каждого здания (напр. нужное население) — вместо того чтобы угадывать пороги в своём статичном
  // config/buildings.txt.
  app.get('/api/city-strategy/:account/build-criteria',async(req,res)=>{
    try{
      // из БД: пишет цикл прокачки города и «Обновить» — см. utils/cityLiveData.js
      res.json({ok:true,criteria:await require('../../utils/cityLiveData').loadBuildCriteria(req.params.account)});
    }catch(e){res.status(e.status||500).json({ok:false,error:e.message});}
  });

  // Планы лежат построчно (строка = клетка), см. db/cityPlans.js. Форма ответа осталась прежней
  // (targets/queue/reconstructPlan), поэтому фронтенд не менялся.
  app.get('/api/city-strategy/:account',async(req,res)=>{
    try{
      const mod=require('../../db/cityPlans');
      const[plans,builds]=await Promise.all([mod.loadPlans(req.params.account),mod.loadBuildPlans(req.params.account)]);
      res.json({ok:true,...plans,buildPlan:builds[req.params.account]||[]});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // ручная приоритетная очередь улучшений (вкладка "Улучшение") — разбирается строителями ПЕРЕД
  // личным планом (targets) и общим планом по семействам, см. modules/progress.js
  app.post('/api/city-strategy/:account/queue',async(req,res)=>{
    try{
      const queue=Array.isArray(req.body?.queue)?req.body.queue:[];
      await require('../../db/cityPlans').saveQueue(req.params.account,queue);
      try{
        const acc=await findAccountByName(req.params.account);
        const api=await makeApiForAccount(acc.id,{noLock:true});
        await resyncSnapshot(api,req.params.account);
      }catch(_){}
      require('../../utils/cityWake').wake(req.params.account);
      res.json({ok:true});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // запланированные реконструкции (вкладка "Реконструкция" → "Запланировать") — фоновый цикл
  // (modules/progress.js runPendingReconstructions) сам отправит реконструкцию, как только здание
  // достигнет required_lvl и не будет занято стройкой — пользователю не нужно возвращаться руками.
  app.post('/api/city-strategy/:account/reconstruct-plan',async(req,res)=>{
    try{
      const plan=Array.isArray(req.body?.plan)?req.body.plan:[];
      await require('../../db/cityPlans').saveReconstruct(req.params.account,plan);
      require('../../utils/cityWake').wake(req.params.account);
      res.json({ok:true});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // ── Ускорители (вкладка "Ускорители") — ПОЛНОСТЬЮ из БД, без единого живого запроса. Время
  // окончания (booster_active_until) пишем САМИ при активации (см. web/routes/cityStrategy.js
  // POST .../activate и modules/boosterAutomation.js) — из end_time ответа игры на
  // POST /boosters/activate, поэтому знаем его точно без опроса /boosters/active. Если
  // active_until уже в прошлом — считаем тип неактивным, даже если старый счётчик
  // booster_currently_active в БД (обновляется раз в день синком инвентаря) ещё не в курсе.
  app.get('/api/city-strategy/:account/boosters',async(req,res)=>{
    try{
      const{Inventory,BoosterAutomation}=require('../../db/index');
      const fs=require('fs'),path=require('path');
      const itemsPath=path.join(process.cwd(),'config','items.json');
      const items=fs.existsSync(itemsPath)?JSON.parse(fs.readFileSync(itemsPath,'utf8')):{};
      const[rows,settings]=await Promise.all([
        Inventory.findAll({where:{account:req.params.account,type:'booster'}}),
        BoosterAutomation.findAll({where:{account:req.params.account}}),
      ]);
      const now=Date.now();
      // активные инстансы по типам: из последнего живого ответа игры (utils/activeBoosters) — там
      // есть и тип, которого уже нет на складе (последний экземпляр ушёл при активации). Пока
      // ответа в памяти нет (сразу после перезапуска) — из Inventory, как раньше.
      const mem=require('../../utils/activeBoosters').get(req.params.account);
      const endsOf=new Map();
      if(mem){
        for(const[id,arr]of mem.ends){const alive=arr.filter(t=>t>now);if(alive.length)endsOf.set(id,alive);}
      }else{
        for(const r of rows){
          const until=r.booster_active_until?new Date(r.booster_active_until).getTime():0;
          if(until>now)endsOf.set(r.name,Array(Math.max(1,r.booster_currently_active??0)).fill(until));
        }
      }
      let activeTypeName=null;
      for(const[id]of endsOf){activeTypeName=id;break;}
      const limitOf=new Map(rows.map(r=>[r.name,r.booster_active_limit??0]));
      // активные — отдельным списком: склад показывает только то, что на складе есть
      const active=[...endsOf].map(([id,arr])=>({
        name:id,
        label:items[id]?.name||id,
        active_limit:limitOf.get(id)??0,
        currently_active:arr.length,
        ends_at:Math.max(...arr),
      }));
      const autoMap=new Map(settings.map(s=>[s.booster_name,!!s.enabled]));
      const posMap=new Map(settings.map(s=>[s.booster_name,s.queue_pos]));
      const boosters=rows.map(r=>{
        const alive=endsOf.get(r.name)||[];
        return{
          name:r.name,
          label:items[r.name]?.name||r.name,
          // ВАЖНО: считаем и soulbound-экземпляры (locked). Ускоритель, полученный за билеты
          // события, приходит непродаваемым — marketable=0, locked=1, — и панель показывала
          // «В наличии: 0», не давая поставить его в очередь, хотя активировать его можно.
          available:(r.marketable??0)+(r.locked??0),
          active_limit:r.booster_active_limit??0,
          currently_active:alive.length,
          ends_at:alive.length?Math.max(...alive):null,
          blocked_by_other:activeTypeName!=null&&activeTypeName!==r.name,
          auto:autoMap.get(r.name)??false,
          queue_pos:posMap.get(r.name)??null,
        };
      });
      // очередь активации: строка = ОДИН экземпляр, повторы одного типа разрешены
      const{BoosterQueue}=require('../../db/index');
      const qrows=await BoosterQueue.findAll({where:{account:req.params.account},order:[['pos','ASC'],['id','ASC']]});
      const queue=qrows.map(q=>({id:q.id,name:q.booster_name,label:items[q.booster_name]?.name||q.booster_name}));
      res.json({ok:true,boosters,active,queue});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // ручная сверка с игрой (кнопка "Проверить" на вкладке) — единственное место, где раздел вообще
  // делает живой GET /boosters/active: фоновый цикл (modules/boosterAutomation.js) его больше не
  // опрашивает на таймере, только эта кнопка — на случай если игрок активировал ускоритель
  // напрямую в игре, а не через бота, и БД про это ещё не знает. Перед сверкой перечитывает и склад
  // (/storage/allitemdata → Inventory): ускорители, полученные после ежедневной синхронизации
  // (квест, событие, покупка), сразу появляются в списке вкладки, а израсходованные — пропадают.
  app.post('/api/city-strategy/:account/boosters/check',async(req,res)=>{
    try{
      let added=0;
      await opRegistry.run(`boostersCheck:${req.params.account}`,async()=>{
        const acc=await findAccountByName(req.params.account);
        const api=await makeApiForAccount(acc.id,{noLock:true});
        const{getEndsByType}=require('../../modules/boosterAutomation');
        const{Inventory}=require('../../db/index');
        const before=new Set((await Inventory.findAll({where:{account:acc.name,type:'booster'},attributes:['name']})).map(r=>r.name));
        await require('../../modules/inventory').runInventory(api,acc.name,{rethrow:true});
        const[endsByType,rows]=await Promise.all([
          getEndsByType(api,acc.name),
          Inventory.findAll({where:{account:acc.name,type:'booster'}}),
        ]);
        added=rows.filter(r=>!before.has(r.name)).length;
        for(const row of rows){
          const ends=endsByType.get(row.name)||[];
          await row.update({
            booster_currently_active:ends.length,
            booster_active_until:ends.length?new Date(Math.max(...ends)):null,
          });
        }
      });
      res.json({ok:true,added});
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });

  // автоактивация ("всегда держать активным") — фоновый цикл см. modules/boosterAutomation.js
  app.post('/api/city-strategy/:account/boosters/:name/auto',async(req,res)=>{
    try{
      const{BoosterAutomation}=require('../../db/index');
      const enabled=!!req.body?.enabled;
      await BoosterAutomation.upsert({account:req.params.account,booster_name:req.params.name,enabled:enabled?1:0,updated_at:new Date()},{conflictFields:['account','booster_name']});
      res.json({ok:true});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // Очередь активации: сохраняем ВЕСЬ порядок разом (массив имён ускорителей). Попадание в очередь
  // = включённая автоактивация (enabled), позиция = индекс в массиве; всё, чего в массиве нет,
  // из очереди выбывает (enabled=0). Такой «полный снимок» проще частичных правок: фронт всегда
  // шлёт то, что видит пользователь, и рассинхрону взяться неоткуда.
  app.put('/api/city-strategy/:account/boosters/queue',async(req,res)=>{
    try{
      const{BoosterQueue}=require('../../db/index');
      const order=Array.isArray(req.body?.order)?req.body.order.map(String):null;
      if(!order)return res.status(400).json({ok:false,error:'order (массив имён ускорителей) обязателен'});
      const account=req.params.account;
      // Полный снимок: удаляем всё и пишем заново по индексу. Повторы одного типа — норма (одно
      // нажатие «В очередь» = +1 экземпляр), поэтому апсертить по имени нельзя, только пересоздавать.
      await BoosterQueue.destroy({where:{account}});
      const now=new Date();
      for(let i=0;i<order.length;i++){
        await BoosterQueue.create({account,booster_name:order[i],pos:i,created_at:now});
      }
      // будим цикл: очередь могла измениться так, что активировать надо прямо сейчас
      try{require('../../utils/cityWake').wake(account);}catch(_){}
      res.json({ok:true});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // ручная активация — правило "currently_active<active_limit" сверено с бандлом игры
  // (chunks/storage1.js: кнопка "Активировать" задизейблена при обратном условии), сервер её тоже
  // применит сам, фронт лишь заранее отражает то же правило. После активации — resyncSnapshot
  // (активация меняет end у текущих строек НА СТОРОНЕ ИГРЫ, см. Ht().updateConstructionTimesForBooster()
  // в бандле), затем будим фоновый цикл улучшений, чтобы он пересчитал время следующего
  // пробуждения с учётом нового ускорения (иначе он проспал бы до старого, уже неактуального end).
  app.post('/api/city-strategy/:account/boosters/:name/activate',async(req,res)=>{
    try{
      const acc=await findAccountByName(req.params.account);
      const api=await makeApiForAccount(acc.id,{noLock:true});
      const r=await api.post('/boosters/activate',{id:Number(req.params.name)});
      await resyncSnapshot(api,acc.name);
      // оптимистично отражаем расход и время окончания в БД сразу (не отдельный опрос — часть
      // самой активации, end_time — прямо из ответа игры); точные числа всё равно перезапишет
      // очередной суточный runInventory
      try{
        const{Inventory}=require('../../db/index');
        const row=await Inventory.findOne({where:{account:acc.name,name:req.params.name}});
        if(row){
          const nextActive=(row.booster_currently_active??0)+1;
          const endMs=r?.end_time?new Date(r.end_time).getTime():null;
          const prevUntil=row.booster_active_until?new Date(row.booster_active_until).getTime():0;
          // списываем сначала свободный экземпляр, а если их нет — непродаваемый (soulbound):
          // событийные ускорители приходят именно такими (см. boosterAutomation.spendOne)
          const free=row.marketable??0;
          await row.update({
            booster_currently_active:row.booster_active_limit!=null?Math.min(nextActive,row.booster_active_limit):nextActive,
            ...(free>0?{marketable:free-1}:{locked:Math.max(0,(row.locked??0)-1)}),
            booster_active_until:endMs?new Date(Math.max(endMs,prevUntil)):row.booster_active_until,
          });
        }
      }catch(_){}
      // активные — живым ответом игры (ручная активация редкая): вкладка увидит этот тип, даже
      // если это был последний экземпляр и строка склада уйдёт на ближайшей синхронизации
      await require('../../modules/boosterAutomation').getEndsByType(api,acc.name).catch(()=>{});
      await logAction(acc.name,'booster_activate',{building_id:req.params.name});
      require('../../utils/cityWake').wake(acc.name);
      res.json({ok:true});
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });

  // отложенная стройка (общая карта, «Строительство»): add — здания, на которые городу пока не
  // хватает монет, бот построит их сам (modules/progress.js runPendingBuilds); remove — снять клетки
  app.post('/api/city-strategy/:account/build-plan',async(req,res)=>{
    try{
      const p=require('../../db/cityPlans');
      if(Array.isArray(req.body?.remove))await p.removeBuildPlan(req.params.account,req.body.remove);
      if(Array.isArray(req.body?.add)&&req.body.add.length){
        await p.addBuildPlan(req.params.account,req.body.add);
        require('../../utils/cityWake').wake(req.params.account);
      }
      res.json({ok:true});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // общий лог всех городов (общая карта, вкладка «Лог» издалека)
  app.get('/api/city-action-log',async(req,res)=>{
    try{
      const{CityActionLog}=require('../../db/index');
      const limit=Math.min(500,Math.max(1,Number(req.query.limit)||300));
      const rows=await CityActionLog.findAll({order:[['created_at','DESC']],limit});
      res.json({ok:true,rows});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // ── Лог действий по городу (вкладка "Лог") — запрос уже написан так, что без WHERE account он
  // станет общим логом всех аккаунтов разом (задел на будущее из плана).
  app.get('/api/city-strategy/:account/action-log',async(req,res)=>{
    try{
      const{CityActionLog}=require('../../db/index');
      const limit=Math.min(500,Math.max(1,Number(req.query.limit)||200));
      const rows=await CityActionLog.findAll({where:{account:req.params.account},order:[['created_at','DESC']],limit});
      res.json({ok:true,rows});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // ── Прогноз (вкладка "Прогноз") — единственный живой запрос всего раздела: нужны актуальные
  // end/level/coins/builders для честной симуляции, дальше — чистая функция simulateFutureActions
  // (modules/progress.js), переиспользующая ТУ ЖЕ логику выбора целей, что реальный бот.
  app.get('/api/city-strategy/:account/forecast',async(req,res)=>{
    try{
      const acc=await findAccountByName(req.params.account);
      const api=await makeApiForAccount(acc.id,{noLock:true});
      // Каталог берём локальный: он обновляется кнопкой «Обновить», а не при каждом открытии
      // прогноза (см. utils/buildingCatalog.js). Страховка на случай отсутствия файла.
      await require('../../utils/buildingCatalog').ensureExists(api).catch(()=>{});
      const{computeCityStats}=require('../cityStats');
      const{loadStrategy,loadGlobalPlan,loadGuildBonuses,loadPolicyEffects,loadConstructionBoostMods,loadBoosterTimeline,measureActualVsPredicted,upgradeBuildingsMap,simulateFutureActions}=require('../../modules/progress');
      const prog=await api.get('/progress/');
      const data=prog?.progress?.data||{};
      const current=Array.isArray(data.buildings)?data.buildings:[];
      const coins=data.coins||0;
      const catalog=require('../../utils/buildingCatalog');
      const buildingsMap=catalog.ensureAccountCatalog?await catalog.ensureAccountCatalog(api,acc.name,current.map(b=>b.id),upgradeBuildingsMap()):upgradeBuildingsMap();
      const[{discount,additionalBuilder,reducedUpgradeTimes},{builderBonus:policyBuilderBonus,upgradeCostMultiplier,constructionTimeMultiplier},{targets,queue},globalPlan,booster,boosterTimeline,upgradeCap]=await Promise.all([
        loadGuildBonuses(api),loadPolicyEffects(api),loadStrategy(acc.name),loadGlobalPlan(),loadConstructionBoostMods(api,acc.name),loadBoosterTimeline(api,acc.name),require('../../utils/cityUpgradeCap').getCityUpgradeCap(),
      ]);
      const builders=(prog?.progress?.builders||1)+additionalBuilder+policyBuilderBonus;
      const stats=computeCityStats(current,buildingsMap);
      const cityProfitPerHour=stats?.profit||0; // прибыль/час — та же величина, что везде в проекте
      // реальные бонусы на время улучшения — гильдийский (бонус от столицы) + политика + ускорители.
      // boosterTimeline — ВСЯ очередь активации (текущий буст + запланированные, каждый со своим
      // множителем и длительностью, см. loadBoosterTimeline). Если очереди нет, остаётся прежнее
      // поведение: одно окно текущего ускорителя с автопродлением (loadConstructionBoostMods) —
      // передавать оба сразу нельзя, иначе один и тот же запас посчитается дважды.
      // ДИАГНОСТИКА, а не поправка: сверяем нашу формулу с фактическими start/end идущих строек.
      // Автоматически домножать на это нельзя — стройки под ускорителем дают те же отклонения,
      // что и ивентовый бонус, и разделить их задним числом нечем (см. measureActualVsPredicted).
      const actualVsPredicted=measureActualVsPredicted(current,buildingsMap,{reducedUpgradeTimes,constructionTimeMultiplier},boosterTimeline);
      const durationMods=boosterTimeline
        ?{reducedUpgradeTimes,constructionTimeMultiplier,boosterTimeline,upgradeCapSec:upgradeCap.seconds}
        :{reducedUpgradeTimes,constructionTimeMultiplier,booster,upgradeCapSec:upgradeCap.seconds};
      const events=simulateFutureActions(current,queue,targets,globalPlan,buildingsMap,discount,upgradeCostMultiplier,builders,coins,cityProfitPerHour,durationMods);
      // отдаём и сами модификаторы: без них прогноз — чёрный ящик, и расхождение с игрой не с чем
      // сверить. boosterTimeline — окна ускорителей, mods — гильдийское сокращение и множитель политик
      res.json({ok:true,events,boosterTimeline:boosterTimeline||null,mods:{reducedUpgradeTimes,constructionTimeMultiplier},upgradeCap,actualVsPredicted});
    }catch(e){res.status(e.status||500).json({ok:false,error:e.message});}
  });

  // общий (глобальный) план улучшений по семействам зданий (страница "Общий план улучшений") — не
  // привязан к аккаунту, читает modules/progress.js resolveEffectiveTargets
  app.get('/api/global-upgrade-plan',async(req,res)=>{
    try{
      const{GlobalUpgradePlan}=require('../../db/index');
      const rows=await GlobalUpgradePlan.findAll();
      res.json({ok:true,plan:rows.map(r=>({family_id:r.family_id,target_level:r.target_level}))});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  app.post('/api/global-upgrade-plan',async(req,res)=>{
    try{
      const{GlobalUpgradePlan,Account}=require('../../db/index');
      const plan=Array.isArray(req.body?.plan)?req.body.plan:[];
      const clean=plan
        .filter(p=>p&&p.family_id&&Number(p.target_level)>0)
        .map(p=>({family_id:String(p.family_id),target_level:Math.floor(Number(p.target_level))}));
      await GlobalUpgradePlan.destroy({where:{}});
      if(clean.length)await GlobalUpgradePlan.bulkCreate(clean.map(p=>({...p,updated_at:new Date()})));
      // правило может коснуться любого города — будим все активные циклы апгрейда, а не один аккаунт
      try{
        const accounts=await Account.findAll();
        const{wake}=require('../../utils/cityWake');
        for(const a of accounts)wake(a.name);
      }catch(_){}
      res.json({ok:true});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  app.post('/api/city-strategy/:account',async(req,res)=>{
    try{
      const targets=Array.isArray(req.body?.targets)?req.body.targets:[];
      await require('../../db/cityPlans').saveTargets(req.params.account,targets);
      // сразу подтягиваем актуальную карту построек с живой игры — иначе таблица городов и карта
      // ещё какое-то время показывали бы старый снимок, дожидаясь планового цикла бота
      try{
        const acc=await findAccountByName(req.params.account);
        const api=await makeApiForAccount(acc.id,{noLock:true});
        await resyncSnapshot(api,req.params.account);
      }catch(_){}
      // будим фоновый цикл прокачки этого аккаунта, если он сейчас спит в ожидании (см.
      // index.js cityUpgradeLoop) — иначе новая цель могла бы ждать применения до 6ч
      require('../../utils/cityWake').wake(req.params.account);
      res.json({ok:true});
    }catch(e){res.status(500).json({ok:false,error:e.message});}
  });

  // ── Строительство: разово, клетку выбирает пользователь кликом на карте (позиция сама по себе
  // ни на что не влияет, см. cityStats.js — но раз есть полноценный редактор карты, пусть строит
  // где укажут, а не куда попало автоподбором).
  app.post('/api/city-actions/:account/build',async(req,res)=>{
    try{
      const{family_id,x,y}=req.body||{};
      if(!family_id)return res.status(400).json({ok:false,error:'family_id обязателен'});
      if(x==null||y==null)return res.status(400).json({ok:false,error:'x и y обязательны'});
      const acc=await findAccountByName(req.params.account);
      const api=await makeApiForAccount(acc.id,{noLock:true});
      const prog=await api.get('/progress/').catch(()=>null);
      const current=Array.isArray(prog?.progress?.data?.buildings)?prog.progress.data.buildings:[];
      if(current.some(b=>Number(b.x)===Number(x)&&Number(b.y)===Number(y)))
        return res.status(400).json({ok:false,error:'Клетка уже занята'});
      const r=await api.post('/progress/',[{type:'build',id:family_id,x:Number(x),y:Number(y)}]);
      await resyncSnapshot(api,acc.name);
      if(r?.coins!==undefined)await logAction(acc.name,'build',{x:Number(x),y:Number(y),building_id:family_id});
      require('../../utils/cityWake').wake(acc.name);
      res.json({ok:r?.coins!==undefined});
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });

  // ── Перемещение: разово. Цель улучшения привязана к клетке (см. db/cityPlans.js) — если на
  // перемещаемой клетке была цель, переносим её координату вместе со зданием, иначе она стала бы
  // указывать в пустоту.
  app.post('/api/city-actions/:account/move',async(req,res)=>{
    try{
      const{from,to}=req.body||{};
      if(!from||!to)return res.status(400).json({ok:false,error:'from и to обязательны'});
      const acc=await findAccountByName(req.params.account);
      return await require('../../utils/cityMutation').run(acc.name,async()=>{
        const api=await makeApiForAccount(acc.id,{noLock:true});
        require('../../utils/cityMutation').changed(acc.name);
        try{
        const r=await api.post('/progress/',[{type:'move',x:Number(from.x),y:Number(from.y),to:{x:Number(to.x),y:Number(to.y)}}]);
        if(r?.coins!==undefined){
          // Переносим планы до сетевого resync: цикл не должен видеть старые цели на новой карте.
          // Ошибку БД нельзя выдавать за успешный перенос. Повторный POST перемещения не выполняем.
          try{
            await require('../../db/cityPlans').moveCell(acc.name,{x:from.x,y:from.y},{x:to.x,y:to.y});
          }catch(e){
            await resyncSnapshot(api,acc.name);
            logger.error(`[${acc.name}] [city-strategy] здание перемещено, планы не перенесены: ${e.message}`);
            return res.status(500).json({ok:false,error:'Здание перемещено, но не удалось перенести цели и очередь. Проверьте план улучшений; не повторяйте перемещение.'});
          }
          await logAction(acc.name,'move',{x:Number(to.x),y:Number(to.y),from_x:Number(from.x),from_y:Number(from.y)});
        }
        await resyncSnapshot(api,acc.name);
        require('../../utils/cityWake').wake(acc.name);
        res.json({ok:r?.coins!==undefined});
        }finally{require('../../utils/cityMutation').changed(acc.name);}
      });
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });

  // ── Снос: разово (внутриигровой тип действия — "destroy"). id берём из живого состояния по
  // (x,y), а не у пользователя — снос всегда конкретного экземпляра, его id клиент игры тоже
  // читает из уже загруженного здания, не запрашивает отдельно.
  app.post('/api/city-actions/:account/demolish',async(req,res)=>{
    try{
      const{x,y}=req.body||{};
      if(x==null||y==null)return res.status(400).json({ok:false,error:'x и y обязательны'});
      const acc=await findAccountByName(req.params.account);
      const api=await makeApiForAccount(acc.id,{noLock:true});
      const prog=await api.get('/progress/').catch(()=>null);
      const current=Array.isArray(prog?.progress?.data?.buildings)?prog.progress.data.buildings:[];
      const target=current.find(b=>Number(b.x)===Number(x)&&Number(b.y)===Number(y));
      if(!target)return res.status(400).json({ok:false,error:'На этой клетке нет здания'});
      const r=await api.post('/progress/',[{type:'destroy',id:target.id,x:Number(x),y:Number(y)}]);
      await resyncSnapshot(api,acc.name);
      if(r?.coins!==undefined)await logAction(acc.name,'demolish',{x:Number(x),y:Number(y),building_id:target.id,level_from:Number(target.level||0)});
      require('../../utils/cityWake').wake(acc.name);
      res.json({ok:r?.coins!==undefined});
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });

  // ── Реконструкция: разово. Тратит "component", сбрасывает здание на 1 уровень, даёт мастерпланы.
  app.post('/api/city-actions/:account/reconstruct',async(req,res)=>{
    try{
      const{x,y}=req.body||{};
      if(x==null||y==null)return res.status(400).json({ok:false,error:'x и y обязательны'});
      const acc=await findAccountByName(req.params.account);
      const api=await makeApiForAccount(acc.id,{noLock:true});
      const prog=await api.get('/progress/').catch(()=>null);
      const current=Array.isArray(prog?.progress?.data?.buildings)?prog.progress.data.buildings:[];
      const target=current.find(b=>Number(b.x)===Number(x)&&Number(b.y)===Number(y));
      if(!target)return res.status(400).json({ok:false,error:'На этой клетке нет здания'});
      const info=buildingsMap().get(target.id);
      if(!info?.is_reconstructible||info.required_lvl==null||Number(target.level||0)<info.required_lvl||target.end&&Date.parse(target.end)>Date.now())return res.status(400).json({ok:false,error:'Здание не готово к реконструкции'});
      const output=reconstructYieldAt(info,Number(target.level)||0);
      const resources=await syncCityResources(api,acc.name);
      if(resources.components<output.components)return res.status(400).json({ok:false,error:`Нужно ${output.components} компонентов, доступно ${resources.components}`});
      const r=await api.post('/progress/',[{type:'reconstruct',id:target.id,x:Number(x),y:Number(y)}]);
      await resyncSnapshot(api,acc.name);
      await syncCityResources(api,acc.name).catch(e=>logger.warn(`[${acc.name}] [reconstruct] ресурсы после действия: ${e.message}`));
      // если эта же клетка стояла в запланированных реконструкциях — она уже выполнена вручную,
      // убираем из плана, чтобы фоновый цикл не попытался повторить её ещё раз
      if(r?.coins!==undefined){
        await logAction(acc.name,'reconstruct',{x:Number(x),y:Number(y),building_id:target.id,level_from:Number(target.level||0),detail:JSON.stringify({components_spent:output.components,masterplans_gained:output.masterplans})});
        // клетка уже реконструирована руками — убираем ЕЁ строку из плана, остальные не трогаем
        try{await require('../../db/cityPlans').removeReconstruct(acc.name,[{x,y}]);}catch(_){}
      }
      require('../../utils/cityWake').wake(acc.name);
      res.json({ok:r?.coins!==undefined});
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });

  // ── Реновация: разово. Тратит "masterplan", эволюционирует здание в next_id.
  app.post('/api/city-actions/:account/renovate',async(req,res)=>{
    try{
      const{x,y}=req.body||{};
      if(x==null||y==null)return res.status(400).json({ok:false,error:'x и y обязательны'});
      const acc=await findAccountByName(req.params.account);
      const api=await makeApiForAccount(acc.id,{noLock:true});
      const prog=await api.get('/progress/').catch(()=>null);
      const current=Array.isArray(prog?.progress?.data?.buildings)?prog.progress.data.buildings:[];
      const target=current.find(b=>Number(b.x)===Number(x)&&Number(b.y)===Number(y));
      if(!target)return res.status(400).json({ok:false,error:'На этой клетке нет здания'});
      const info=buildingsMap().get(target.id);
      if(!info?.is_renovatable||!info.next_id||info.required_lvl==null||Number(target.level||0)<info.required_lvl||target.end&&Date.parse(target.end)>Date.now())return res.status(400).json({ok:false,error:'Здание не готово к реновации'});
      const resources=await syncCityResources(api,acc.name);
      const cost=info.masterplans_num??0,returned=renovationComponentsAt(info,Number(target.level)||0);
      if(resources.masterplans<cost)return res.status(400).json({ok:false,error:`Нужно ${cost} мастерпланов, доступно ${resources.masterplans}`});
      const r=await api.post('/progress/',[{type:'renovate',id:target.id,x:Number(x),y:Number(y)}]);
      await resyncSnapshot(api,acc.name);
      await syncCityResources(api,acc.name).catch(e=>logger.warn(`[${acc.name}] [renovate] ресурсы после действия: ${e.message}`));
      if(r?.coins!==undefined)await logAction(acc.name,'renovate',{x:Number(x),y:Number(y),building_id:target.id,level_from:Number(target.level||0),detail:JSON.stringify({masterplans_spent:cost,components_gained:returned})});
      require('../../utils/cityWake').wake(acc.name);
      res.json({ok:r?.coins!==undefined});
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });

  // ── Разблокировка закрытой секции карты: разово, ОТДЕЛЬНЫЙ игровой эндпоинт (НЕ общий /progress/
  // массив-экшенов, в отличие от всех действий выше) — сверено реверсом бандла игры 22.07.2026:
  // POST /progress/unlock-section {section_id}, ответ {success,unlocked_sections,coins_spent,
  // crystals_spent}. Список секций (id/координаты/adjacentSections/unlockCost) статический —
  // config/city_sections.json, отдаётся фронту через /api/sections (см. plans.js); список УЖЕ
  // разблокированных секций по аккаунту — CitySnapshot.unlocked_sections, само поле игра отдаёт
  // прямо в /progress/ (см. modules/progress.js), отдельного live-запроса на чтение не нужно.
  // Проверку "хватает ли денег"/"смежна ли с открытой зоной" бот НЕ делает — вернёт сама игра.
  app.post('/api/city-actions/:account/unlock-section',async(req,res)=>{
    try{
      const{section_id,confirmed_keys}=req.body||{};
      if(!section_id)return res.status(400).json({ok:false,error:'section_id обязателен'});
      const sections=JSON.parse(require('fs').readFileSync(require('path').join(process.cwd(),'config','city_sections.json'),'utf8'));
      const section=sections.find(s=>s.id===section_id);
      if(!section)return res.status(400).json({ok:false,error:'Неизвестная секция карты'});
      if(section.unlockCost?.keys&&confirmed_keys!==section.unlockCost.keys)return res.status(400).json({ok:false,error:'Подтвердите точное количество ключей для секции'});
      const result=await opRegistry.run(`cityUnlock:${req.params.account}:${section_id}`,async()=>{
        const acc=await findAccountByName(req.params.account);
        const api=await makeApiForAccount(acc.id,{noLock:true});
        const r=await api.post('/progress/unlock-section',{section_id});
        if(!r?.success)throw Object.assign(new Error(r?.message||'Не удалось разблокировать секцию'),{status:400});
        await resyncSnapshot(api,acc.name,r.unlocked_sections);
        // После успешной мутации ошибка обновления склада не должна маскировать успех и провоцировать повтор.
        if(r.keys_spent)await require('../../modules/inventory').runInventory(api,acc.name).catch(e=>logger.warn(`[${acc.name}] [unlock] склад: ${e.message}`));
        await logAction(acc.name,'unlock_section',{detail:JSON.stringify({section_id,coins_spent:r.coins_spent,crystals_spent:r.crystals_spent,keys_spent:r.keys_spent})});
        require('../../utils/cityWake').wake(acc.name);
        return{ok:true,unlockedSections:r.unlocked_sections};
      });
      res.json(result);
    }catch(e){res.status(e.status||500).json({ok:false,error:e?.response?.data?.error||e.message});}
  });
};
