'use strict';
// Проверяем состояние до действия: игра принимает цену заброса и текущую глубину.
function catchKey(value){return JSON.stringify([value?.item_id??null,value?.amount??null,!!value?.crystals,!!value?.golden]);}
function validateAction(state,action,body){
 if(!state||typeof state!=='object'||!Array.isArray(state.depths))throw Error('Игра вернула некорректное состояние рыбалки');
 if(action==='cast'){
  if(!state.running||state.hook||!Number.isInteger(state.casts_left)||state.casts_left<1||!Number.isFinite(state.price)||state.price<0||body.price!==state.price)throw Error('Заброс недоступен или его цена изменилась; обновите данные');
  return {price:state.price};
 }
 if(action==='deeper'||action==='keep'){
  const hook=state.hook;if(!hook||!Number.isInteger(hook.depth)||hook.depth<1||hook.depth>state.depths.length||hook.depth!==body.depth||!body.catch||!hook.catch||catchKey(hook.catch)!==catchKey(body.catch))throw Error('Улов изменился или уже забран; обновите данные');
  if(action==='deeper'&&hook.depth>=state.depths.length)throw Error('Достигнута последняя глубина');
  return {depth:hook.depth};
 }
 if(action==='pearls'){
  const enough=!state.pearls_traded&&Number(state.pearls)>=Number(state.pearls_needed)&&Number(state.pearls_needed)>0;
  const spare=!state.running&&!enough&&Number(state.pearls)>0;
  if(!enough&&!spare)throw Error('Обмен жемчужин недоступен');return undefined;
 }
 throw Error('Неизвестное действие рыбалки');
}
function changedAfter(state,action,next){
 if(!state||!next)return false;
 if(action==='cast')return Number(next.casts_left)<Number(state.casts_left)||(!state.hook&&!!next.hook);
 if(action==='deeper'||action==='keep'){const a=state.hook,b=next.hook;return !!a&&(!b||a.depth!==b.depth||catchKey(a.catch)!==catchKey(b.catch));}
 if(action==='pearls')return Number(next.pearls)<Number(state.pearls)||(!state.pearls_traded&&!!next.pearls_traded);
 return false;
}
module.exports={catchKey,validateAction,changedAfter};
