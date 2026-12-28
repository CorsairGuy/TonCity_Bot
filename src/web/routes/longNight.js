'use strict';
module.exports=function(app,{makeApiForAccount,midErr}){
  const paths={event:'/long-night/',shop:'/long-night/shop',island:'/long-night/island',rating:'/long-night/island/leaderboard'};
  // Повторное открытие страницы делит уже выполняемый GET острова, а не ставит второй запрос в общую очередь.
  const islandReads=new Map();
  async function readIsland(accountId){
    let pending=islandReads.get(accountId);
    if(!pending){pending=(async()=>{const api=await makeApiForAccount(accountId);return api.get(paths.island)})();islandReads.set(accountId,pending);}
    try{return await pending}finally{if(islandReads.get(accountId)===pending)islandReads.delete(accountId)}
  }
  app.get('/api/long-night/:accountId/:section',async(req,res)=>{
    try{const path=paths[req.params.section];if(!path)return res.status(400).json({ok:false,error:'Неизвестный раздел'});
      const data=req.params.section==='island'?await readIsland(req.params.accountId):await (await makeApiForAccount(req.params.accountId)).get(path);
      const claims=req.params.section==='event'?Object.fromEntries(['tasks','rewards'].map(section=>[section,require('../../modules/longNightClaims').availableClaims(data,section)])):undefined;
      res.json({ok:true,data,claims});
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
  app.post('/api/long-night/:accountId/claim',async(req,res)=>{
    try{const b=req.body||{};if(!['window','day','all','lights','road'].includes(b.kind)&&!(/^[a-z][a-z0-9_]{0,80}$/.test(b.kind||'')))return res.status(400).json({ok:false,error:'Некорректная награда'});
      const api=await makeApiForAccount(req.params.accountId);const result=await api.post('/long-night/claim',b);res.json({ok:true,result});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
    finally{islandReads.delete(req.params.accountId);}
  });
  app.post('/api/long-night/:accountId/island/:action',async(req,res)=>{
    const action=req.params.action;
    if(!['collect','upgrade-tree','build','settle','move','upgrade','santa'].includes(action))return res.status(400).json({ok:false,error:'Неизвестное действие'});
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
