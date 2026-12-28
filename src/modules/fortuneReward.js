'use strict';
// Текущий API отдаёт ключ приза; его описание находится в доске до вращения.
function fortuneReward(state,result,wheel='daily'){
  const prize=state?.[wheel]?.board?.find(p=>p.key===result?.prize);
  if(!prize)return result||null;
  if(prize.item_id!=null)return {type:'item',item_id:prize.item_id,amount:prize.amount??1,prize:result.prize};
  if(prize.crystals!=null)return {type:'crystals',amount:prize.crystals,prize:result.prize};
  if(result.coins!=null)return {type:'coins',amount:result.coins,prize:result.prize};
  return {...prize,prize:result.prize};
}
module.exports={fortuneReward};
