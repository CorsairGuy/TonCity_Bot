'use strict';
// Список наград строится по свежему ответу игры.
function availableClaims(event,section){
  const claims=[];
  if(section==='calendar'&&event?.can_collect){
    for(const [index,window] of (Array.isArray(event.calendar)?event.calendar:[]).entries())if(!window.opened)claims.push({key:`window:${index+1}`,body:{kind:'window',day:index+1}});
  }
  if(section==='tasks'&&event?.can_collect){
    if(event.today?.finished&&!event.today?.light_claimed)claims.push({key:'day',body:{kind:'day',day:event.day}});
    if(event.due_earlier)claims.push({key:'earlier',body:{kind:'all',day:event.day}});
    for(const [taskIndex,task] of (Array.isArray(event.today?.tasks)?event.today.tasks:[]).entries()){
      const tiers=Array.isArray(task.tiers)?task.tiers:[];
      const index=tiers.findIndex(t=>!t.claimed),tier=tiers[index];
      if(tier&&typeof task.task==='string'&&Number(task.progress)>=Number(tier.required))claims.push({key:`task:${taskIndex}:${task.task}:${index}`,body:{kind:task.task,day:event.day}});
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
async function collectAccount(api,section,targets){
  let data=await api.get('/long-night/'),collected=0,skipped=0;
  for(const target of targets){
    const current=availableClaims(data,section).find(c=>c.key===target.key&&JSON.stringify(c.body)===JSON.stringify(target.body));
    if(!current){skipped++;continue;}
    try{await api.post('/long-night/claim',current.body);collected++;data=await api.get('/long-night/');}
    catch(e){e.collected=collected;throw e;}
  }
  return{collected,skipped,data};
}
module.exports={availableClaims,collectAccount};
