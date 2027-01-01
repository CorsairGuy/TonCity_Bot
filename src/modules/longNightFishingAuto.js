'use strict';
const {catchKey,validateAction,changedAfter}=require('./longNightFishing');
// Правила задаются явно; совпадение проверяется по полной награде, включая количество.
function selectAction(state,options,spent=0){
 if(!state?.running)return{stop:'Событие недоступно'};
 if(state.hook){
  const hook=state.hook,depthSelected=options.depths.includes(hook.depth),key=catchKey(hook.catch),scoped=`${hook.depth}:${key}`;
  // Старые настройки с ключом без глубины продолжают работать до пересохранения.
  const rewardKey=options.rewards.includes(scoped)?scoped:options.rewards.includes(key)?key:null,rewardSelected=!!rewardKey;
  const matched=options.match==='both'?depthSelected&&rewardSelected:depthSelected||rewardSelected;
  if(matched||hook.depth>=state.depths.length)return{action:'keep',body:{depth:hook.depth,catch:hook.catch},targetDepth:depthSelected,targetReward:rewardSelected&&!depthSelected,targetRewardKey:!depthSelected?rewardKey:null};
  return{action:'deeper',body:{depth:hook.depth,catch:hook.catch}};
 }
 if(!Number.isInteger(state.casts_left)||state.casts_left<1)return{stop:'Забросы закончились'};
 if(!Number.isFinite(state.price)||state.price<0)return{stop:'Неизвестна цена заброса'};
 if(Number(state.snowflakes)<state.price)return{stop:'Недостаточно снежинок'};
 if(state.price>0&&(!options.paid||(options.budget!==null&&spent+state.price>options.budget)))return{stop:'Достигнут лимит платных забросов'};
 return{action:'cast',body:{price:state.price}};
}
function validateOptions(value){
 if(!value||!Array.isArray(value.depths)||value.depths.some(n=>!Number.isInteger(n)||n<1||n>50)||!Array.isArray(value.rewards)||value.rewards.some(x=>typeof x!=='string'||x.length>200)||!['either','both'].includes(value.match)||typeof value.paid!=='boolean'||(value.budget!==null&&(!Number.isSafeInteger(value.budget)||value.budget<0||value.budget>1e9)))throw Error('Некорректные настройки авторыбалки');
 if(!value.depths.length&&!value.rewards.length)throw Error('Выберите глубину или награду');
 if(value.rewards.some(key=>{const match=key.match(/^(\d+):/);return match&&value.depths.includes(Number(match[1]))}))throw Error('Нельзя отдельно выбирать награду выбранной глубины');
 if(value.match==='both'&&(!value.depths.length||!value.rewards.length))throw Error('Выберите хотя бы одну глубину и награду');
 return{depths:[...new Set(value.depths)],rewards:[...new Set(value.rewards)],match:value.match,paid:value.paid,budget:value.budget};
}
async function runAutomaticFishing(api,settings,{cancelled=()=>false,onUpdate=()=>{}}={}){
 const options=validateOptions(settings);let state=await api.get('/long-night/fishing'),spent=0,casts=0,kept=0,steps=0,rewards=[];
 const castQuota=Number.isInteger(state?.casts_left)?Math.max(0,state.casts_left):0,maxSteps=(castQuota+1)*((state?.depths?.length||0)+2)+5,resetSeconds=typeof state?.ends_in_seconds==='number'?state.ends_in_seconds:NaN,resetAt=Number.isFinite(resetSeconds)&&resetSeconds>=0?Date.now()+resetSeconds*1000:Infinity;
 while(!cancelled()&&steps<maxSteps){
  if(!Array.isArray(state?.depths)||options.depths.some(depth=>depth>state.depths.length))return{state,spent,casts,kept,steps,rewards,reason:'Выбранная глубина отсутствует в данных игры; проверьте состояние аккаунта'};
  if(Date.now()>=resetAt)return{state,spent,casts,kept,steps,rewards,reason:'Наступил новый игровой день; для новых попыток нужен новый запуск'};
  if(!state.hook&&casts>=castQuota)return{state,spent,casts,kept,steps,rewards,reason:'Забросы на момент запуска исчерпаны'};
  const choice=selectAction(state,options,spent);if(choice.stop)return{state,spent,casts,kept,steps,rewards,reason:choice.stop};
  const before=state,body=validateAction(before,choice.action,choice.body);let result;
  try{result=await api.post('/long-night/fishing/'+choice.action,body);}catch(error){
   let observed;try{observed=await api.get('/long-night/fishing')}catch(_){}
   const applied=changedAfter(before,choice.action,observed);if(applied){steps++;if(choice.action==='cast'){spent+=Number(before.price)||0;casts++;}if(choice.action==='keep')kept++;}
   return{state:observed??null,spent,casts,kept,steps,rewards,reason:applied?'Ответ потерян; действие подтверждено повторным чтением, проверьте награду. Автоигра остановлена':'Действие не подтверждено; автоигра остановлена после повторной проверки',uncertain:!applied};
  }
  if(!result||!Array.isArray(result.depths)||!changedAfter(before,choice.action,result)){
   let observed;try{observed=await api.get('/long-night/fishing')}catch(_){}
   const applied=changedAfter(before,choice.action,observed);if(applied){steps++;if(choice.action==='cast'){spent+=Number(before.price)||0;casts++;}if(choice.action==='keep')kept++;}
   return{state:observed??null,spent,casts,kept,steps,rewards,reason:applied?'Неполный ответ; действие подтверждено повторным чтением, проверьте награду. Автоигра остановлена':'Действие не подтверждено; автоигра остановлена после повторной проверки',uncertain:!applied};
  }
  state=result;steps++;if(choice.action==='cast'){casts++;spent+=Number(before.price)||0;}if(choice.action==='keep')kept++;
  if(choice.action==='keep'||result.result?.outcome==='snapped'){const prize=result.result?.catch??(choice.action==='keep'?before.hook?.catch:null);if(prize)rewards.push({catch:prize,depth:before.hook?.depth??null,outcome:result.result?.outcome??'kept',targetDepth:choice.action==='keep'&&!!choice.targetDepth,targetReward:choice.action==='keep'&&!!choice.targetReward,targetRewardKey:choice.action==='keep'?choice.targetRewardKey:null});}
  onUpdate({state,spent,casts,kept,steps,rewards:[...rewards]});
 }
 return{state,spent,casts,kept,steps,rewards,reason:cancelled()?'Остановлено пользователем':'Достигнут предел действий за один запуск'};
}
module.exports={selectAction,validateOptions,runAutomaticFishing};
