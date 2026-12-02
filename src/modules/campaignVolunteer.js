'use strict';
async function inspect(api,guildId,campaignId){
  const membership=await api.get('/users/me/guild');
  if(String(membership?.guild?.id??'')!==String(guildId))return{eligible:false,reason:'Аккаунт не состоит в этой гильдии'};
  const overview=await api.get('/guild-campaigns/overview');
  if(!Array.isArray(overview?.ally_calls))throw new Error('Игра не вернула список запросов союзников');
  const call=overview.ally_calls.find(c=>String(c.campaign?.id)===String(campaignId));
  if(!call)return{eligible:false,reason:'Запрос помощи недоступен аккаунту'};
  if(call.my_status==='pending'||call.my_status==='approved')return{eligible:false,submitted:true,reason:call.my_status==='pending'?'Заявка уже отправлена':'Уже принят'};
  if(call.can_volunteer!==true)return{eligible:false,reason:call.volunteer_blocked_by||'Игра не разрешает участие'};
  return{eligible:true};
}
async function volunteer(api,guildId,campaignId){
  const before=await inspect(api,guildId,campaignId);if(!before.eligible)return{ok:false,...before};
  let error;try{await api.post('/guild-campaigns/volunteer',{campaign_id:campaignId});}catch(e){error=e;}
  try{const after=await inspect(api,guildId,campaignId);if(after.submitted)return{ok:true};return{ok:false,reason:error?.message||'Игра не подтвердила заявку'};}
  catch(_){return{ok:false,reason:'Результат неизвестен: проверьте кампанию перед повтором'};}
}
module.exports={inspect,volunteer};
