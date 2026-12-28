'use strict';
module.exports=function(app,{makeApiForAccount,midErr}){
  const paths={event:'/long-night/',shop:'/long-night/shop',island:'/long-night/island',rating:'/long-night/island/leaderboard'};
  app.get('/api/long-night/:accountId/:section',async(req,res)=>{
    try{const path=paths[req.params.section];if(!path)return res.status(400).json({ok:false,error:'Неизвестный раздел'});
      const api=await makeApiForAccount(req.params.accountId);res.json({ok:true,data:await api.get(path)});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/claim',async(req,res)=>{
    try{const b=req.body||{};if(!['window','day','all','lights','road'].includes(b.kind)&&!(/^[a-z][a-z0-9_]{0,80}$/.test(b.kind||'')))return res.status(400).json({ok:false,error:'Некорректная награда'});
      const api=await makeApiForAccount(req.params.accountId);const result=await api.post('/long-night/claim',b);res.json({ok:true,result});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/island/:action',async(req,res)=>{
    const action=req.params.action;
    if(!['collect','upgrade-tree','build','settle','move','upgrade','santa'].includes(action))return res.status(400).json({ok:false,error:'Неизвестное действие'});
    try{const api=await makeApiForAccount(req.params.accountId);const result=await api.post('/long-night/island/'+action,req.body||{});res.json({ok:true,result});}
    catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
  app.post('/api/long-night/:accountId/buy',async(req,res)=>{
    try{const {offer,amount,expected_price}=req.body||{};if(!Number.isInteger(offer)||!Number.isInteger(amount)||amount<1)return res.status(400).json({ok:false,error:'Некорректная покупка'});
      const api=await makeApiForAccount(req.params.accountId);const shop=await api.get('/long-night/shop');const item=shop?.offers?.find(x=>x.id===offer);if(!item||item.locked||typeof item.price!=='number'||item.price!==expected_price)return res.status(409).json({ok:false,error:'Цена изменилась или недоступна; обновите магазин'});res.json({ok:true,result:await api.post('/long-night/shop/buy',{offer,amount})});
    }catch(e){res.status(500).json({ok:false,error:midErr(e)});}
  });
};
