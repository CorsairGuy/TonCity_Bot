'use strict';
// Пакет — один явный выбор игрока, каждый POST выполняется ровно один раз.
function parse(body){
  const accountId=Number(body?.account_id),requestId=body?.request_id;
  if(!Number.isSafeInteger(accountId)||accountId<=0||typeof requestId!=='string'||!/^[\w-]{8,80}$/.test(requestId))throw new Error('Неверный аккаунт или идентификатор покупки');
  if(!Array.isArray(body.offers)||!body.offers.length||body.offers.length>100)throw new Error('Выберите от 1 до 100 лотов');
  const seen=new Set(),offers=body.offers.map(o=>{
    const id=Number(o.id),item_id=Number(o.item_id),market_id=Number(o.market_id),price=Number(o.price);
    if(!Number.isSafeInteger(id)||id<=0||seen.has(id)||!Number.isSafeInteger(item_id)||item_id<0||!Number.isSafeInteger(market_id)||market_id<0||o.price==null||!Number.isFinite(price)||price<0||!['crystals','ton'].includes(o.currency)||typeof o.item_rarity!=='string'||typeof o.item_category!=='string')throw new Error('Неверные данные или повтор лота');
    seen.add(id);return{id,item_id,market_id,price,currency:o.currency,item_rarity:o.item_rarity,item_category:o.item_category,available_at:o.available_at||null};
  });
  return{accountId,requestId,offers};
}
function verify(actual,expected,mine,allowEscrow=false){
  if(!actual||actual.id==null||actual.item_id==null||actual.market_id==null||Number(actual.id)!==expected.id||Number(actual.item_id)!==expected.item_id||Number(actual.market_id)!==expected.market_id||actual.item_category!==expected.item_category||actual.item_rarity!==expected.item_rarity)throw new Error('Предмет лота изменился; обновите витрину');
  if(mine.has(expected.id)||actual.your_offer===true)throw new Error('Лоты своих аккаунтов покупать нельзя');
  if((actual.market_type??'direct')!=='direct'||actual.status!=='active'||actual.sold_at||(actual.can_buy===false&&!(allowEscrow&&actual.available_at&&Date.parse(actual.available_at)>Date.now())))throw new Error('Лот недоступен для прямой покупки');
  if(actual.available_at&&(!Number.isFinite(Date.parse(actual.available_at))||(!allowEscrow&&Date.parse(actual.available_at)>Date.now())))throw new Error('Эскроу-лот ещё не открылся');
  if(actual.ends_at&&(!Number.isFinite(Date.parse(actual.ends_at))||Date.parse(actual.ends_at)<=Date.now()))throw new Error('Срок лота истёк');
  const price=Number(actual.display_price);
  if(actual.display_price==null||actual.listing_currency!==expected.currency||!Number.isFinite(price)||price<0||price>expected.price)throw new Error('Цена или валюта лота изменилась; обновите витрину');
}
function createBuyer({db,makeApiForAccount,marketAccess,opRegistry,scheduleSnipe}){
  const operations=new Map(),busy=new Set();
  return async function buy(body){
    const p=parse(body),key=p.accountId+':'+p.requestId,fingerprint=JSON.stringify(p.offers);
    const prior=operations.get(key);
    if(prior){if(prior.fingerprint!==fingerprint)throw new Error('Идентификатор покупки уже использован для другого набора');return prior.promise;}
    if(busy.has(p.accountId))throw new Error('Покупка этим аккаунтом уже выполняется');
    for(const[k,v]of operations)if(v.finished&&Date.now()-v.finished>900000)operations.delete(k);
    if(operations.size>=200)throw new Error('Слишком много покупок; повторите позже');
    busy.add(p.accountId);
    const entry={fingerprint,promise:null,finished:0};
    // Promise.resolve откладывает выполнение: запись idempotency появляется до первого await.
    entry.promise=Promise.resolve().then(()=>opRegistry.run('marketBulkBuy:'+key,async()=>{
      const acc=await db.Account.findByPk(p.accountId);
      if(!acc||!acc.access_token||acc.access_token==='placeholder')throw new Error('Аккаунт недоступен');
      if(!marketAccess.usable(acc,await marketAccess.map()))throw new Error('У аккаунта нет доступного рынка');
      const mine=new Set((await db.MarketListing.findAll({attributes:['listing_id']})).map(r=>Number(r.listing_id)));
      const api=await makeApiForAccount(acc.id,{noLock:true}),results=[];
      let attempted=false,uncertain=false,balance=null,tonBalance=null,refreshError;
      for(const offer of p.offers){
        if(uncertain){results.push({offer_id:offer.id,ok:false,skipped:true,error:'Пакет остановлен: результат предыдущей покупки неизвестен'});continue;}
        let posted=false;
        try{
          const detail=await api.get('/market/direct/'+offer.id);
          const actual=detail?.offer||detail;
          const escrow=!!offer.available_at&&Date.parse(offer.available_at)>Date.now();
          verify(actual,offer,mine,escrow);
          if(escrow&&(!actual.available_at||Date.parse(actual.available_at)!==Date.parse(offer.available_at)))throw new Error('Время открытия лота изменилось; обновите витрину');
          // Сверяем локальные листинги ещё раз: лот мог появиться у другого нашего аккаунта уже во время пакета.
          if(await db.MarketListing.findOne({where:{listing_id:offer.id},attributes:['listing_id']}))throw new Error('Лоты своих аккаунтов покупать нельзя');
          if(escrow){await scheduleSnipe(acc,offer);results.push({offer_id:offer.id,ok:true,scheduled:true});continue;}
          posted=true;attempted=true;
          await api.post('/market/direct/buy',{offer_id:offer.id});
          results.push({offer_id:offer.id,ok:true});
        }catch(e){
          // При обрыве нельзя доказать отказ. Не повторяем POST и не продолжаем тратить деньги.
          const unknown=posted&&!(e.status||e.response?.status||e.cause?.response?.status);
          if(unknown)uncertain=true;
          results.push({offer_id:offer.id,ok:false,uncertain:unknown,error:unknown?'Нет ответа игры: покупка могла выполниться. Проверьте покупки перед новой попыткой':e.message});
        }
      }
      if(attempted){
        try{
          const prog=await api.get('/progress/'),d=prog?.progress?.data;
          if(d?.crystals==null)throw new Error('Игра не вернула баланс');
          const upd={crystals:d.crystals};if(d.coins!=null)upd.balance=d.coins;
          await db.Account.update(upd,{where:{id:acc.id}});balance=upd;
        }catch(e){refreshError='Баланс не обновлён: '+e.message;}
      }
      if(attempted&&p.offers.some(o=>o.currency==='ton')){
        try{
          const wallet=await api.get('/market/toncoin/balance');
          if(wallet?.nanotons_amount==null)throw new Error('Игра не вернула баланс GRAM');
          tonBalance=Number(wallet.nanotons_amount)/1e9;
        }catch(e){refreshError=[refreshError,'Баланс GRAM не обновлён: '+e.message].filter(Boolean).join('; ');}
      }
      return{ok:true,account_id:acc.id,name:acc.name,results,balance,ton_balance:tonBalance,refresh_error:refreshError};
    })).finally(()=>{busy.delete(p.accountId);entry.finished=Date.now();});
    operations.set(key,entry);
    return entry.promise;
  };
}
module.exports={parse,verify,createBuyer};
