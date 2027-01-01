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
async function runAutomaticFishing(api,settings,{cancelled=()=>false,onUpdate=()=>{},wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 const options=validateOptions(settings);let state=null,spent=0,casts=0,kept=0,steps=0,rewards=[];
 async function readState(before,action){
  let observed=null;
  for(let attempt=0;attempt<4&&!cancelled();attempt++){
   if(attempt)await wait(2000);
   if(cancelled())break;
   try{const next=await api.get('/long-night/fishing');if(next&&Array.isArray(next.depths)){observed=next;if(!before||changedAfter(before,action,next))return{state:next,applied:!!before};}}catch(_){}
   onUpdate({state:observed,spent,casts,kept,steps,rewards:[...rewards],reason:'Перечитываем состояние после обрыва…'});
  }
  return{state:observed,applied:false};
 }
 const initial=await readState();state=initial.state;if(!state)return{state:null,spent,casts,kept,steps,rewards,reason:cancelled()?'Остановлено пользователем':'Не удалось прочитать состояние рыбалки после повторных попыток',uncertain:!cancelled()};
 function recordResult(before,choice,response,{fromRead=false}={}){
  const payload=response?.result,changedResult=!fromRead||JSON.stringify(payload??null)!==JSON.stringify(before.result??null);
  const outcome=changedResult?payload?.outcome:undefined,landed=!response?.hook&&!!payload&&changedResult&&outcome!=='bite'&&outcome!=='snapped';
  const depth=choice.action==='deeper'&&landed?(before.hook?.depth??0)+1:choice.action==='cast'&&landed?1:before.hook?.depth??null;
  if(choice.action!=='keep'&&!(outcome==='snapped'&&!response?.hook)&&!landed)return;
  const prize=(changedResult?payload?.catch:null)??(choice.action==='keep'?before.hook?.catch:null);if(!prize)return;
  const targetDepth=landed&&depth!=null&&options.depths.includes(depth),key=catchKey(prize),scoped=`${depth}:${key}`,rewardKey=landed?(options.rewards.includes(scoped)?scoped:options.rewards.includes(key)?key:null):null;
  rewards.push({catch:prize,depth,outcome:outcome??'kept',targetDepth:choice.action==='keep'?!!choice.targetDepth:!!targetDepth,targetReward:choice.action==='keep'?!!choice.targetReward:!!rewardKey&&!targetDepth,targetRewardKey:choice.action==='keep'?choice.targetRewardKey:targetDepth?null:rewardKey});
  if(landed&&choice.action!=='keep')kept++;
 }
 const castQuota=Number.isInteger(state?.casts_left)?Math.max(0,state.casts_left):0,maxSteps=(castQuota+1)*((state?.depths?.length||0)+2)+5,resetSeconds=typeof state?.ends_in_seconds==='number'?state.ends_in_seconds:NaN,resetAt=Number.isFinite(resetSeconds)&&resetSeconds>=0?Date.now()+resetSeconds*1000:Infinity;
 while(!cancelled()&&steps<maxSteps){
  if(!Array.isArray(state?.depths)||options.depths.some(depth=>depth>state.depths.length))return{state,spent,casts,kept,steps,rewards,reason:'Выбранная глубина отсутствует в данных игры; проверьте состояние аккаунта'};
  if(Date.now()>=resetAt)return{state,spent,casts,kept,steps,rewards,reason:'Наступил новый игровой день; для новых попыток нужен новый запуск'};
  if(!state.hook&&casts>=castQuota)return{state,spent,casts,kept,steps,rewards,reason:'Забросы на момент запуска исчерпаны'};
  const choice=selectAction(state,options,spent);if(choice.stop)return{state,spent,casts,kept,steps,rewards,reason:choice.stop};
  const before=state,body=validateAction(before,choice.action,choice.body);let result;
  try{result=await api.post('/long-night/fishing/'+choice.action,body);}catch(_){result=null;}
  if(!result||!Array.isArray(result.depths)||!changedAfter(before,choice.action,result)){
   onUpdate({state:before,spent,casts,kept,steps,rewards:[...rewards],reason:'Ответ не получен; перечитываем состояние игры…'});
   const synced=await readState(before,choice.action);
   if(!synced.applied)return{state:synced.state,spent,casts,kept,steps,rewards,reason:cancelled()?'Остановлено пользователем':'Результат действия не подтверждён после повторного чтения; автоматическая отправка остановлена до проверки состояния',uncertain:!cancelled()};
   state=synced.state;steps++;if(choice.action==='cast'){spent+=Number(before.price)||0;casts++;}if(choice.action==='keep')kept++;recordResult(before,choice,result?.result?{...state,result:result.result}:state,{fromRead:!result?.result});
   onUpdate({state,spent,casts,kept,steps,rewards:[...rewards],reason:'Состояние восстановлено; авторыбалка продолжается'});
   continue;
  }
  state=result;steps++;if(choice.action==='cast'){casts++;spent+=Number(before.price)||0;}if(choice.action==='keep')kept++;
  // В игре результат, отличный от bite и snapped, уже выдан в ответе: keep не нужен.
  recordResult(before,choice,result);
  onUpdate({state,spent,casts,kept,steps,rewards:[...rewards]});
 }
 return{state,spent,casts,kept,steps,rewards,reason:cancelled()?'Остановлено пользователем':'Достигнут предел действий за один запуск'};
}
module.exports={selectAction,validateOptions,runAutomaticFishing};
