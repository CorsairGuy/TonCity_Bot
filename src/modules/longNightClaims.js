'use strict';
// Список наград строится по свежему ответу игры, без покупок и открытия календаря.
function availableClaims(event,section){
  const claims=[];
  if(section==='tasks'&&event?.can_collect){
    if(event.today?.finished&&!event.today?.light_claimed)claims.push({key:'day',body:{kind:'day',day:event.day}});
    if(event.due_earlier)claims.push({key:'earlier',body:{kind:'all',day:event.day}});
    for(const task of Array.isArray(event.today?.tasks)?event.today.tasks:[]){
      const tiers=Array.isArray(task.tiers)?task.tiers:[];
      const index=tiers.findIndex(t=>!t.claimed),tier=tiers[index];
      if(tier&&typeof task.task==='string'&&Number(task.progress)>=Number(tier.required))claims.push({key:`task:${task.task}:${index}`,body:{kind:task.task,day:event.day}});
    }
  }
  if(section==='rewards'){
    for(const [index,step] of (Array.isArray(event?.lights_steps)?event.lights_steps:[]).entries()){
      if(!step.claimed&&event.can_collect&&Number(event.lights)>=Number(step.lights))claims.push({key:`lights:${index}`,body:{kind:'lights',tier:step.lights}});
    }
    for(const [index,step] of (Array.isArray(event?.road?.stages)?event.road.stages:[]).entries()){
      if(!step.claimed&&Number(event.road.realm_coins)>=Number(step.realm_goal)&&Number(event.road.coins)>=Number(step.goal))claims.push({key:`road:${index}`,body:{kind:'road',tier:index+1}});
    }
  }
  return claims;
}
async function collectAccount(api,section){
  let data=await api.get('/long-night/'),collected=0;
  const attempted=new Set();
  while(true){
    const next=availableClaims(data,section).find(c=>!attempted.has(c.key));
    if(!next)return{collected,data};
    // Не повторяем запрос, даже если игра вернула устаревшее состояние после сбора.
    attempted.add(next.key);
    try{await api.post('/long-night/claim',next.body);collected++;data=await api.get('/long-night/');}
    catch(e){e.collected=collected;throw e;}
  }
}
module.exports={availableClaims,collectAccount};
