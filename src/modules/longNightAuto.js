'use strict';
// Авторазвитие опирается на свежий ответ игры и подтверждённую модель острова.
const fs=require('fs'),path=require('path');
const {prepare,supportsResident}=require('./longNightLayout');
const {calculate}=require('./longNightLayoutWorker');
const ops=require('../web/lib/opRegistry'),logger=require('../utils/logger');
const {loadSettings}=require('../config'),{sleep}=require('../utils/helpers');
const FILE=path.join(process.cwd(),'config','long-night-auto-state.json');
const status=new Map();let checkpoint;
function readCheckpoint(){if(checkpoint)return checkpoint;try{checkpoint=JSON.parse(fs.readFileSync(FILE,'utf8'));if(!checkpoint||typeof checkpoint!=='object'||Array.isArray(checkpoint))checkpoint={}}catch(_){checkpoint={}}return checkpoint;}
function saveCheckpoint(){fs.mkdirSync(path.dirname(FILE),{recursive:true});const tmp=FILE+'.tmp';fs.writeFileSync(tmp,JSON.stringify(readCheckpoint(),null,1));fs.renameSync(tmp,FILE);}
function reset(id){delete readCheckpoint()[String(id)];saveCheckpoint();status.delete(Number(id));}
function getStatus(){return Object.fromEntries(status);}
function enabled(id){const settings=loadSettings()?.longNightAuto||{},n=Number(id);if(Array.isArray(settings.disabledAccounts))return !settings.disabledAccounts.includes(n);if(Array.isArray(settings.accounts))return settings.accounts.includes(n);return true;}
function selectedIds(ids){const all=ids||require('../utils/accountLoops').listClients().map(c=>Number(c.account.id));return new Set(all.map(Number).filter(id=>Number.isSafeInteger(id)&&enabled(id)));}
function structuralKey(s){return JSON.stringify({running:!!s.running,tree:[!!s.tree?.upgraded,s.tree?.rate],board:(s.board||[]).map(c=>[c.x,c.y,c.ground,!!c.lit]),pieces:(s.pieces||[]).map(p=>[p.kind,p.resident??null,p.level??null]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),residents:(s.residents||[]).map(r=>r.resident).sort(),available:(s.buildings||[]).filter(b=>b.cost!=null&&Number(b.day)<=Number(s.day)).map(b=>[b.kind,b.cost,b.max??null]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))});}
function fingerprint(s){return JSON.stringify({key:structuralKey(s),rate:s.rate,fire:s.fire,pieces:(s.pieces||[]).map(p=>[p.kind,p.resident??null,p.level??null,p.x,p.y,p.rate,p.granted]),lit:(s.board||[]).map(c=>!!c.lit)});}
const at=(p,q)=>p.x===q.x&&p.y===q.y;
// Игра начисляет бонус огоньков при сборе и округляет итог вниз.
function collectableWarmth(state){const stored=Math.max(0,Number(state?.stored)||0),fire=Math.max(0,Number(state?.fire)||0);return Math.floor(stored*(1+fire*0.1));}
function effectiveRate(state){return Math.max(0,Number(state?.rate)||0)*(1+Math.max(0,Number(state?.fire)||0)*0.1);}
function chooseNext(state){
 if(!state?.running)return null;
 const model=prepare(state),pieces=model.pieces,free=model.plots.filter(p=>!model.current.some(q=>at(p,q))),details=model.details(model.current),current=model.score(model.current),warmth=Number(state.warmth);
 if(!Number.isFinite(warmth)||warmth<0)throw Error('Игра не вернула баланс тепла');
 const allWaiting=(state.residents||[]).map(r=>r.resident).filter(r=>r&&!pieces.some(p=>p.resident===r));
 const unknown=allWaiting.filter(name=>!supportsResident(name)),waiting=allWaiting.filter(supportsResident);
 // Бесплатный житель приносит тепло и до исполнения желания. Сначала ищем место,
 // сохраняющее уже исполненные желания, затем выбираем больше желаний и тепла.
 const positive=model.bases.filter(x=>x>0),guess=positive.length?Math.min(...positive)/Math.max(1,...pieces.filter(p=>p.kind==='cabin').map(p=>Number(p.level)||1)):0;
 const settlements=[];
 for(const resident of waiting)for(const p of free){const v=model.virtual('cabin',resident,p);if(v&&v.preserve)settlements.push({resident,p,v,rate:v.rate+v.ownFactor*guess});}
 settlements.sort((a,b)=>b.v.wishes-a.v.wishes||b.rate-a.rate);
 if(settlements.length){const best=settlements[0];return{action:'settle',body:{resident:best.resident,...best.p},description:`поселить ${best.resident}${best.v.ownGranted?'':' (желание пока не выполнено)'}`,cost:0,estimatedGain:Math.max(0,best.rate-current),estimated:true};}
 const candidates=[];
 for(const [index,p] of pieces.entries())if(p.kind==='cabin'&&Number.isFinite(p.upgrade_cost)&&p.upgrade_cost>=0&&Number.isFinite(p.rate)&&p.rate>0){
  const peers=pieces.map((q,i)=>({q,i})).filter(({q})=>q.kind==='cabin'&&Number(q.level)===Number(p.level)+1).map(({i})=>model.bases[i]).filter(x=>x>0);
  const next=peers.length&&peers.every(v=>Math.abs(v-peers[0])<1e-6)?peers[0]:null;
  const gain=next!=null?Math.max(0,(next-model.bases[index])*details[index].factor):p.rate/Math.max(1,Number(p.level)||1);
  if(gain>0)candidates.push({action:'upgrade',body:{piece:index},description:`улучшить ${p.resident}`,cost:p.upgrade_cost,estimatedGain:gain,estimated:next==null});
 }
 for(const building of unknown.length?[]:state.buildings||[]){
  if(!['bakery','rink','workshop','lantern'].includes(building.kind)||!Number.isFinite(building.cost)||building.cost<0||!Number.isFinite(building.day)||building.day>state.day)continue;
  const existing=pieces.filter(p=>p.kind===building.kind).length;if(Number.isFinite(building.max)&&existing>=building.max)continue;
  for(const p of free){const v=model.virtual(building.kind,null,p);if(!v||!v.preserve)continue;let gain=v.rate-current;
   // Фонарь нужен как инфраструктура, если для ожидающих жителей нет свободных освещённых клеток.
   const litFree=free.filter(cell=>model.lit(cell,model.current)).length;
   if(building.kind==='lantern'&&waiting.length>0&&v.litFree>litFree)gain=Math.max(gain,(v.litFree-litFree)*0.1);
   // Постройка может открыть условие ещё не заселённого жителя.
   const enable=(building.kind==='workshop'&&waiting.includes('toymaker'))||(building.kind==='bakery'&&waiting.includes('baker'))||(building.kind==='rink'&&waiting.includes('skater'));
   if(enable&&v.litFree>0)gain=Math.max(gain,0.1);
   if(gain>0.000001)candidates.push({action:'build',body:{kind:building.kind,...p},description:`построить ${building.kind}`,cost:building.cost,estimatedGain:gain,estimated:enable||building.kind==='lantern'});
  }
 }
 if(!state.tree?.upgraded&&Number.isFinite(state.tree?.upgrade_cost)&&state.tree.upgrade_cost>=0&&Number(state.day)>=Number(state.tree.upgrade_day)){
  const baseGain=Math.max(0,14-(Number(state.tree.rate)||0));let gain=baseGain;
  // Ёлка освещает ещё по одной клетке в четырёх направлениях. Оценим
  // лучший одиночный перенос на новые клетки, не теряя исполненные желания.
  const newlyLit=free.filter(p=>!model.lit(p,model.current)&&Math.abs(p.x)+Math.abs(p.y)<=2);
  if(newlyLit.length){try{
   const hypothetical={...state,tree:{...state.tree,upgraded:true,rate:14},rate:Number(state.rate)+baseGain,board:state.board.map(c=>({...c,lit:!!c.lit||Math.abs(c.x)+Math.abs(c.y)<=2}))};
   const upgraded=prepare(hypothetical),before=model.evaluate(model.current);
   for(let i=0;i<pieces.length;i++)for(const p of newlyLit){const pos=upgraded.current.map(q=>({...q}));pos[i]=p;const after=upgraded.evaluate(pos);if(after.wishes>=before.wishes&&Number.isFinite(after.rate))gain=Math.max(gain,after.rate-current);}
  }catch(_){/* Оценка света недоступна: учитываем подтверждённую выработку ёлки. */}}
  if(gain>0)candidates.push({action:'upgrade-tree',body:{},description:'улучшить ёлку',cost:state.tree.upgrade_cost,estimatedGain:gain,estimated:true});
 }
 const total=warmth+collectableWarmth(state),rate=effectiveRate(state);
 const efficiency=x=>{const wait=Math.max(0,x.cost-total);return (wait>0&&rate<=0)?Infinity:(wait?wait/rate:0)+x.cost/Math.max(x.estimatedGain,0.001)};
 candidates.sort((a,b)=>efficiency(a)-efficiency(b)||b.estimatedGain-a.estimatedGain);return candidates[0]||null;
}
function confirmed(before,after,action){if(!after||!Array.isArray(after.pieces))return false;if(action.action==='settle')return after.pieces.some(p=>p.resident===action.body.resident&&!before.pieces.some(q=>q.resident===p.resident));if(action.action==='build')return after.pieces.filter(p=>p.kind===action.body.kind).length===before.pieces.filter(p=>p.kind===action.body.kind).length+1;if(action.action==='upgrade-tree')return !!after.tree?.upgraded&&!before.tree?.upgraded;if(action.action==='upgrade'){const old=before.pieces[action.body.piece],now=after.pieces.find(p=>p.kind===old.kind&&p.resident===old.resident&&p.x===old.x&&p.y===old.y);return !!now&&Number(now.level)>Number(old.level)}return false;}
async function cycle(api,account,{isEnabled=enabled,calculatePlan=calculate}={}){
 const id=Number(account.id),key=String(id),saved=readCheckpoint()[key]||{};if(saved.blocked)throw Error('Авторазвитие остановлено после неподтверждённого действия. Выключите и заново включите его после проверки острова.');
 let state=await api.get('/long-night/island');if(!state?.running)return {actions:0,moves:0,reason:'Событие недоступно'};
 const note=(message,nextAt)=>{status.set(id,{message,at:Date.now(),nextAt});};let actions=0,moves=0,collected=0;
 async function mutate(action,body,before){
  if(!isEnabled(id))throw Error('Авторазвитие выключено');readCheckpoint()[key]={...saved,blocked:true};saveCheckpoint();let next,error;
  try{next=await api.post('/long-night/island/'+action,body)}catch(e){error=e;}
  if(error||!next?.pieces||!next?.board){
   let observed;try{observed=await api.get('/long-night/island')}catch(_){}
   const oldPiece=before.pieces?.[body.piece],newPiece=observed?.pieces?.[body.piece];
   const applied=action==='move'?!!oldPiece&&!!newPiece&&newPiece.kind===oldPiece.kind&&(newPiece.resident??null)===(oldPiece.resident??null)&&newPiece.x===body.x&&newPiece.y===body.y:
    action==='collect'?collectableWarmth(before)>0&&Number(observed?.warmth)+0.01>=Number(before.warmth)+collectableWarmth(before):confirmed(before,observed,{action,body});
   if(!applied)throw Error(`Игра не подтвердила ${action}; состояние перечитано, авторазвитие остановлено${error?`: ${error.message}`:''}`);
   next=observed;logger.warn(`[${account.name}] [long-night-auto] ответ ${action} потерян; действие подтверждено повторным чтением`);
  }
  readCheckpoint()[key]={...saved,blocked:false};saveCheckpoint();return next;
 }
 for(let n=0;n<4;n++){
  const action=chooseNext(state);if(!action)break;const fresh=await api.get('/long-night/island');if(fingerprint(fresh)!==fingerprint(state))throw Error('Остров изменился во время расчёта');
  const cash=Number(fresh.warmth),stored=Math.max(0,Number(fresh.stored)||0),rate=Math.max(0,Number(fresh.rate)||0),hours=Number(fresh.storage_hours),capacity=Number.isFinite(hours)&&hours>0?hours*rate:null;
  if(cash<action.cost){
   if(cash+collectableWarmth(fresh)>=action.cost||(capacity!=null&&stored>=capacity-0.01&&stored>0)){
    const after=await mutate('collect',{},fresh);if(!Number.isFinite(Number(after.warmth))||Number(after.warmth)+0.01<cash){readCheckpoint()[key]={...saved,blocked:true};saveCheckpoint();throw Error('Игра не подтвердила сбор тепла; авторазвитие остановлено')}state=after;collected++;if(Number(state.warmth)<action.cost)break;
   }else{state=fresh;break;}
  }else state=fresh;
  const before=state,next=await mutate(action.action,action.body,before);if(!confirmed(before,next,action)){readCheckpoint()[key]={...saved,blocked:true};saveCheckpoint();throw Error('Игра не подтвердила результат действия; авторазвитие остановлено')}
  state=next;actions++;logger.info(`[${account.name}] [long-night-auto] ${action.description}, цена ${action.cost}, прирост оценочно ${action.estimatedGain.toFixed(1)}/ч`);
 }
 const structural=structuralKey(state);if(structural!==saved.lastKey){
  const plan=await calculatePlan(state,{exactMs:500});const fresh=await api.get('/long-night/island');if(fingerprint(fresh)!==fingerprint(state))throw Error('Остров изменился после поиска расстановки');state=fresh;
  if(plan.moves.length&&(plan.improvement>0.1||plan.wishesAfter>plan.wishesBefore)){
   let expected=state;for(const move of plan.moves){const now=await api.get('/long-night/island');if(fingerprint(now)!==fingerprint(expected))throw Error('Остров изменился во время перестановки');const p=now.pieces[move.piece],cell=now.board.find(c=>c.x===move.to.x&&c.y===move.to.y);if(!p||p.kind!==move.kind||(p.resident??null)!==move.resident||p.x!==move.from.x||p.y!==move.from.y||!cell||cell.ground!=='plot'||(p.kind!=='lantern'&&!cell.lit)||now.pieces.some(q=>q.x===move.to.x&&q.y===move.to.y))throw Error('Перемещение больше недоступно');
    const next=await mutate('move',{piece:move.piece,x:move.to.x,y:move.to.y},now);const moved=next.pieces[move.piece];if(!moved||moved.x!==move.to.x||moved.y!==move.to.y){readCheckpoint()[key]={...saved,blocked:true};saveCheckpoint();throw Error('Игра не подтвердила перемещение; авторазвитие остановлено')}expected=next;moves++;
   }
   state=expected;if(Math.abs(Number(state.rate)-Number(plan.estimatedRate))>Math.max(.05,Math.abs(Number(plan.estimatedRate))*1e-6)){readCheckpoint()[key]={...saved,blocked:true};saveCheckpoint();throw Error('Игра рассчитала иное тепло; авторазвитие остановлено')}
  }
  readCheckpoint()[key]={lastKey:structuralKey(state),blocked:false};saveCheckpoint();
 }
 const next=chooseNext(state),available=(Number(state.warmth)||0)+collectableWarmth(state),rate=effectiveRate(state);let nextAt=null;
 if(next&&next.cost<=available)nextAt=Date.now()+1000;
 else if(next&&rate>0){const wait=Math.max(0,(next.cost-available)/rate*3600000),full=Number(state.full_in_seconds),untilFull=Number.isFinite(full)&&full>0?full*1000:5*60*1000;nextAt=Date.now()+Math.max(1000,Math.min(wait,untilFull));}
 const forecast=next?` · следующее: ${next.description}, ${Math.ceil(next.cost)} тепла`:'';
 const unsupported={bandstand:'эстрада',belfry:'колокольня',observatory:'обсерватория'},pending=(state.buildings||[]).filter(b=>unsupported[b.kind]&&Number.isFinite(b.cost)&&Number(b.day)<=Number(state.day)).map(b=>unsupported[b.kind]);
 const unknown=(state.residents||[]).map(r=>r.resident).filter(name=>name&&!supportsResident(name)&&!(state.pieces||[]).some(p=>p.resident===name));
 const message=`Тепло ${Number(state.rate).toFixed(1)}/ч · действий ${actions} · сборов ${collected} · перемещений ${moves}${forecast}${pending.length?` · пока не просчитаны: ${[...new Set(pending)].join(', ')}`:''}${unknown.length?` · не просчитаны жители: ${[...new Set(unknown)].join(', ')}; строительство ожидает проверки`:''}`;note(message,nextAt);return{actions,moves,collected,rate:state.rate,nextAt};
}
async function runLoop(){const due=new Map();while(true){const ids=selectedIds(),now=Date.now(),clients=require('../utils/accountLoops').listClients(),active=new Set(clients.map(c=>Number(c.account.id)));for(const id of due.keys())if(!ids.has(id)||!active.has(id))due.delete(id);for(const {api,account} of clients){const id=Number(account.id);if(!ids.has(id)||(due.get(id)||0)>now)continue;const key='longNightLayout:'+id;if(ops.statusOf([key])[key]){due.set(id,Date.now()+10000);continue;}try{const result=await ops.run(key,()=>cycle(api,account));due.set(id,Math.min(result.nextAt??Infinity,Date.now()+5*60*1000))}catch(e){const transient=/ECONNABORTED|ETIMEDOUT|ECONNRESET|нет ответа|timeout/i.test(`${e.code||''} ${e.message||''}`),nextAt=Date.now()+(transient?30000:5*60*1000);due.set(id,nextAt);status.set(id,{message:transient?'Игра не ответила; повторная проверка острова через 30 секунд':e.message,at:Date.now(),nextAt,error:true});logger.warn(`[${account.name}] [long-night-auto] ${e.message}`)}}const next=Math.min(Date.now()+60_000,...due.values());await sleep(Math.max(1000,next-Date.now()));}}
module.exports={chooseNext,structuralKey,fingerprint,cycle,runLoop,reset,getStatus,selectedIds,enabled,collectableWarmth,effectiveRate};
