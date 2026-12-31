'use strict';
module.exports=function(app,{makeApiForAccount,midErr}){
  const paths={event:'/long-night/',shop:'/long-night/shop',island:'/long-night/island',rating:'/long-night/island/leaderboard',puzzles:'/long-night/puzzles',gifts:'/long-night/gifts',offers:'/long-night/offers'};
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
  app.get('/api/long-night/:accountId/:section',async(req,res)=>{
    try{const path=paths[req.params.section];if(!path)return res.status(400).json({ok:false,error:'Неизвестный раздел'});
      const data=req.params.section==='island'?await readIsland(req.params.accountId):await (await makeApiForAccount(req.params.accountId)).get(path);
      const claims=req.params.section==='event'?Object.fromEntries(['tasks','rewards'].map(section=>[section,require('../../modules/longNightClaims').availableClaims(data,section)])):undefined;
      const rewards=req.params.section==='puzzles'?await puzzleCache(req.params.accountId,data.day).catch(()=>null):undefined;
      res.json({ok:true,data,claims,rewards});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/gift-action',async(req,res)=>{
    const {action,id}=req.body||{};if(!['give','open'].includes(action)||!(typeof id==='string'||Number.isSafeInteger(id))||!String(id).length||String(id).length>100)return res.status(400).json({ok:false,error:'Некорректный подарок'});
    try{const api=await makeApiForAccount(req.params.accountId);const result=await api.post('/long-night/gifts/'+action,action==='give'?{to:id}:{id});
      let data=null;try{data=await api.get(paths.gifts)}catch(_){}res.json({ok:true,result,data});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  // Локальный id аккаунта не является игровым id. Проверяем игрока по tg_uid из токена
  // и по ответу поиска игры перед отправкой, чтобы подарок не ушёл другому игроку.
  app.post('/api/long-night/:accountId/gift-own-account',async(req,res)=>{
    const sender=Number(req.params.accountId),targetId=req.body?.target_account_id;
    if(!Number.isSafeInteger(sender)||!Number.isSafeInteger(targetId)||sender<=0||targetId<=0||sender===targetId)return res.status(400).json({ok:false,error:'Выберите другой аккаунт'});
    try{
      const{Account}=require('../../db/index'),target=await Account.findByPk(targetId);
      if(!target?.access_token||target.access_token==='placeholder')return res.status(404).json({ok:false,error:'У получателя нет токена'});
      let uid;try{uid=JSON.parse(Buffer.from(target.access_token.split('.')[1],'base64url').toString('utf8')).tg_uid}catch(_){}
      if(!uid||!/^\d+$/.test(String(uid)))return res.status(409).json({ok:false,error:'Не удалось определить игровой ID получателя; обновите токен аккаунта'});
      const api=await makeApiForAccount(sender),players=await api.get('/long-night/gifts/players?search='+encodeURIComponent(String(uid)));
      const player=Array.isArray(players)?players.find(p=>String(p.id)===String(uid)):null;
      if(!player)return res.status(409).json({ok:false,error:'Игра не нашла этот аккаунт среди получателей подарков'});
      if(Number(player.again_in_days)>0)return res.status(409).json({ok:false,error:`Этому игроку можно подарить снова через ${player.again_in_days} дн.`});
      const result=await api.post('/long-night/gifts/give',{to:player.id});let data=null;try{data=await api.get(paths.gifts)}catch(_){}res.json({ok:true,result,data});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/gift-player-give',async(req,res)=>{
    const id=req.body?.id;if(!(typeof id==='string'&&/^\d+$/.test(id))&&!(Number.isSafeInteger(id)&&id>0))return res.status(400).json({ok:false,error:'Некорректный игровой ID'});
    try{const api=await makeApiForAccount(req.params.accountId),players=await api.get('/long-night/gifts/players?search='+encodeURIComponent(String(id)));
      const player=Array.isArray(players)?players.find(p=>String(p.id)===String(id)):null;
      if(!player)return res.status(409).json({ok:false,error:'Игра не нашла получателя'});
      if(Number(player.again_in_days)>0)return res.status(409).json({ok:false,error:`Повторный подарок доступен через ${player.again_in_days} дн.`});
      const result=await api.post('/long-night/gifts/give',{to:player.id});let data=null;try{data=await api.get(paths.gifts)}catch(_){}res.json({ok:true,result,data});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/offer-buy',async(req,res)=>{
    const {day,price}=req.body||{};if(!Number.isInteger(day)||!price||typeof price!=='object')return res.status(400).json({ok:false,error:'Некорректное предложение'});
    try{const api=await makeApiForAccount(req.params.accountId),state=await api.get(paths.offers),offer=state?.offer,current=offer?.price;
      if(state?.day!==day||!offer||offer.bought||!current||current.stars||current.nanotons||(!current.coins&&!current.crystals)||JSON.stringify(current)!==JSON.stringify(price))return res.status(409).json({ok:false,error:'Предложение изменилось или оплата недоступна; обновите данные'});
      const result=await api.post('/long-night/offers/buy',{day});let data=null;try{data=await api.get(paths.offers)}catch(_){}res.json({ok:true,result,data});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/offer-claim',async(req,res)=>{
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
          }catch(e){results.push({id:acc.id,name:acc.name,ok:false,collected:e.collected||0,error:midErr(e)});}
        }
        return results;
      });
      res.json({ok:true,results});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/puzzles/:type',async(req,res)=>{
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
  app.post('/api/long-night/:accountId/claim',async(req,res)=>{
    try{const b=req.body||{};if(!['window','day','all','lights','road'].includes(b.kind)&&!(/^[a-z][a-z0-9_]{0,80}$/.test(b.kind||'')))return res.status(400).json({ok:false,error:'Некорректная награда'});
      const api=await makeApiForAccount(req.params.accountId);const result=await api.post('/long-night/claim',b);res.json({ok:true,result});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
    finally{islandReads.delete(req.params.accountId);}
  });
  // План привязан к актуальному снимку и аккаунту; повторное применение невозможно.
  const islandPlans=new Map();
  const islandLayoutKey=id=>'longNightLayout:'+id;
  function layoutFingerprint(d){return JSON.stringify({running:d.running,day:d.day,fire:d.fire,rate:d.rate,tree:d.tree?.rate,board:(d.board||[]).map(c=>[c.x,c.y,c.ground,!!c.lit]),pieces:(d.pieces||[]).map(p=>[p.kind,p.resident??null,p.level??null,p.x,p.y,p.rate??null,!!p.granted,!!p.lit])});}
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
          if(!Number.isFinite(price)||price<0||building?.cost!==price||!Number.isFinite(island.day)||!Number.isFinite(building?.day)||building.day>island.day||!Array.isArray(island.pieces)||(body.kind!=='lantern'&&island.pieces.some(x=>x.kind===body.kind))||!plot||plot.ground!=='plot'||(body.kind!=='lantern'&&!plot.lit)||island.pieces?.some(x=>x.x===body.x&&x.y===body.y))return res.status(409).json({ok:false,error:'Условия строительства изменились. Обновите остров.'});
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
  app.post('/api/long-night/:accountId/buy',async(req,res)=>{
    try{const {offer,amount,expected_price}=req.body||{};if(!Number.isInteger(offer)||!Number.isInteger(amount)||amount<1)return res.status(400).json({ok:false,error:'Некорректная покупка'});
      const api=await makeApiForAccount(req.params.accountId);const shop=await api.get('/long-night/shop');const item=shop?.offers?.find(x=>x.id===offer);if(!item||item.locked||typeof item.price!=='number'||item.price!==expected_price)return res.status(409).json({ok:false,error:'Цена изменилась или недоступна; обновите магазин'});res.json({ok:true,result:await api.post('/long-night/shop/buy',{offer,amount})});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
};
