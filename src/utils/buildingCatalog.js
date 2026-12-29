'use strict';
// Живой каталог городских зданий (цены/приросты) — берём его У ИГРЫ, а не из статичного
// config/buildings.txt.
//
// Зачем: цены в каталоге меняются событиями. На «Летнем карнавале» (10-23.08.2026) действует
// скидка −75% на постройку и улучшение города, и клиентская формула игры её НЕ содержит (в бандле
// у цены есть только множители политик buildCostMultiplier/upgradeCostMultiplier) — значит скидку
// отдаёт сервер прямо в каталоге. Пока мы считали по файлу, снятому до события, бот выбирал цели
// по ЧЕТЫРЕХКРАТНО завышенным ценам: «дорогое» улучшение казалось недоступным, а деньги копились
// впустую. Тот же класс проблемы, что с потолком времени улучшения (см. cityStats.upgradeTimeCapSec).
//
// Файл config/buildings.txt остаётся фолбэком: если игра недоступна, считаем по нему.
const fs=require('fs'),path=require('path');
const logger=require('./logger');

const LIVE_FILE=path.join(process.cwd(),'config','buildings-live.json');
const OBSERVED_FILE=path.join(process.cwd(),'config','buildings-observed.json');
const TTL_MS=6*60*60*1000;      // как часто переспрашивать игру
let inFlight=null,catalogRevision=0;

function liveAgeMs(){
  try{return Date.now()-fs.statSync(LIVE_FILE).mtimeMs;}catch(_){return Infinity;}
}
function liveFile(){return LIVE_FILE;}

// Ответы каталога могут различаться: сохраняем ранее увиденные записи отдельно от
// действующего каталога цен и доступности. Последний ответ имеет приоритет по совпадающим id.
function mergeObserved(...lists){
  const map=new Map();
  for(const list of lists)if(Array.isArray(list))for(const item of list)if(item&&typeof item.id==='string')map.set(item.id,item);
  return [...map.values()];
}
function readList(file){try{const data=JSON.parse(fs.readFileSync(file,'utf8'));return Array.isArray(data)?data:[];}catch(_){return[];}}
function statisticsFallback(live){
  const fallback=readList(path.join(process.cwd(),'config','buildings.txt'));
  const observed=readList(OBSERVED_FILE);
  const ids=new Set((Array.isArray(live)?live:[]).map(b=>b.id));
  return mergeObserved(fallback,observed).filter(b=>!ids.has(b.id));
}

// Ответ игры: либо массив зданий, либо {buildings:[...], factors:{...}} — принимаем оба вида и
// проверяем, что это действительно каталог (есть id и base_price), чтобы не затереть фолбэк мусором.
function extractList(raw){
  const list=Array.isArray(raw)?raw:(Array.isArray(raw?.buildings)?raw.buildings:null);
  if(!Array.isArray(list)||list.length<10)return null;
  const ok=list.filter(b=>b&&typeof b.id==='string'&&b.base_price!=null).length;
  return ok>=Math.floor(list.length*0.9)?list:null;
}

async function refresh(api){
  // ВАЖНО: путь именно со слэшем на конце — в бандле он такой (buildings:"/buildings/"), а на
  // '/buildings' игра отвечает 500. Из-за этой опечатки каталог не обновлялся НИ РАЗУ за весь
  // ивент (в логе только «не удалось обновить каталог»), и бот считал цены по статичному
  // config/buildings.txt — то есть ВЧЕТВЕРО выше реальных при скидке −75%. Отсюда «пропускает
  // улучшения, хотя монет хватает».
  const raw=await api.get('/buildings/');
  const list=extractList(raw);
  if(!list)throw new Error('ответ /buildings не похож на каталог зданий');
  // Не затираем повреждённый архив: его можно восстановить вручную.
  let previous=[];
  if(fs.existsSync(OBSERVED_FILE)){
    previous=JSON.parse(fs.readFileSync(OBSERVED_FILE,'utf8'));
    if(!Array.isArray(previous))throw new Error('повреждён архив каталога зданий');
  }
  const observed=mergeObserved(previous,readList(LIVE_FILE),list);
  fs.writeFileSync(OBSERVED_FILE,JSON.stringify(observed,null,1),'utf8');
  fs.writeFileSync(LIVE_FILE,JSON.stringify(list,null,1),'utf8');
  catalogRevision++;
  // Обновление одним аккаунтом заменило цены: старое объединение в памяти больше не актуально.
  fleet=null;fleetCheckedAt=0;fleetScanAt=0;fleetAttemptAt=0;
  require('../web/cityStats').invalidateBuildingsMap();
  const sample=list.find(b=>b.base_price>0);
  logger.info(`[buildings] каталог обновлён с игры: ${list.length} зданий (напр. ${sample?.id} = ${sample?.base_price})`);
  return list.length;
}

// Каталог обновляется кнопкой и автоматическим ensureFresh из цикла прокачки.

// ensureExists получает каталог при первом запуске без файла.

async function ensureExists(api){
  if(liveAgeMs()!==Infinity)return false;      // файл есть — ничего не делаем
  if(inFlight)return inFlight;
  inFlight=(async()=>{
    try{await refresh(api);return true;}
    catch(e){logger.warn(`[buildings] не удалось получить каталог: ${e.message}`);return false;}
    finally{inFlight=null;}
  })();
  return inFlight;
}

// Устаревшее авто-обновление по TTL. Оставлено для совместимости, но нигде не вызывается.
async function ensureFresh(api){
  if(liveAgeMs()<TTL_MS)return false;
  if(inFlight)return inFlight;
  inFlight=(async()=>{
    try{await refresh(api);return true;}
    catch(e){logger.warn(`[buildings] не удалось обновить каталог: ${e.message}`);return false;}
    finally{inFlight=null;}
  })();
  return inFlight;
}

// Жадное покрытие: выбираем город с наибольшим числом ещё не покрытых типов.
function chooseCoverage(snapshots,needed,excluded=new Set()){
  let best=null;
  for(const row of snapshots){
    if(excluded.has(row.account))continue;
    let buildings;try{buildings=Array.isArray(row.buildings)?row.buildings:JSON.parse(row.buildings||"[]");}catch(_){continue;}
    if(!Array.isArray(buildings))continue;
    const ids=[...new Set(buildings.map(b=>b?.id).filter(id=>typeof id==="string"&&needed.has(id)))];
    if(ids.length&&(!best||ids.length>best.ids.length||(ids.length===best.ids.length&&row.account<best.account)))best={account:row.account,ids};
  }
  return best;
}
async function refreshFleet(snapshots,available,apiFor){
  const rows=snapshots.filter(r=>available.has(r.account));
  const needed=new Set();
  for(const row of snapshots){let list;try{list=Array.isArray(row.buildings)?row.buildings:JSON.parse(row.buildings||"[]");}catch(_){continue;}if(Array.isArray(list))for(const b of list)if(typeof b?.id==="string")needed.add(b.id);}
  const allNeeded=new Set(needed),attempted=new Set(),results=[],collected=new Map(),conflicts=new Set();
  while(needed.size){
    const chosen=chooseCoverage(rows,needed,attempted);if(!chosen)break;
    attempted.add(chosen.account);
    try{const api=await apiFor(chosen.account);const list=extractList(await api.get("/buildings/"));if(!list)throw new Error("некорректный каталог");
      let covered=0;for(const b of list){if(!b||typeof b.id!=="string")continue;const prev=collected.get(b.id);if(prev&&Number(prev.base_price)!==Number(b.base_price)){conflicts.add(b.id);collected.delete(b.id);}else if(!conflicts.has(b.id))collected.set(b.id,b);if(needed.delete(b.id))covered++;}
      results.push({name:chosen.account,ok:true,received:list.length,covered});
    }catch(e){results.push({name:chosen.account,ok:false,error:e.message});}
  }
  if(collected.size){
    let old=[];if(fs.existsSync(OBSERVED_FILE)){old=JSON.parse(fs.readFileSync(OBSERVED_FILE,"utf8"));if(!Array.isArray(old))throw new Error("повреждён архив каталога зданий");}
    fs.writeFileSync(OBSERVED_FILE,JSON.stringify(mergeObserved(old,[...collected.values()]),null,1),"utf8");
    // Сохраняем проверенное объединение: первый ответ не содержит тиры остальных городов.
    fs.writeFileSync(LIVE_FILE,JSON.stringify([...collected.values()],null,1),"utf8");
    catalogRevision++;
    require("../web/cityStats").invalidateBuildingsMap();
  }
  return {results,buildings:[...collected.values()],needed:[...allNeeded],missing:[...needed],conflicts:[...conflicts]};
}
// Общий актуальный каталог: сбор выполняется один раз на все параллельные циклы.
let fleet=null,fleetPending=null,fleetCheckedAt=0,fleetScanAt=0,fleetAttemptAt=0;
async function ensureFleet(){
  if(fleetPending)return fleetPending;
  const now=Date.now();
  if(fleet&&now-fleetScanAt<60000)return fleet;
  if(!fleet&&now-fleetAttemptAt<60000)return null;
  fleetScanAt=now;fleetAttemptAt=now;
  fleetPending=(async()=>{
    try{
      const {CitySnapshot,Account}=require('../db/index');
      const [snapshots,accounts]=await Promise.all([CitySnapshot.findAll({attributes:['account','buildings']}),Account.findAll({attributes:['id','name','access_token']})]);
      const available=new Map(accounts.filter(a=>a.access_token).map(a=>[a.name,a]));
      if(!snapshots.length||!available.size)return fleet;
      if(fleet&&now-fleetCheckedAt<TTL_MS){
        const known=new Set(fleet.needed);let hasNew=false;
        for(const row of snapshots){let buildings;try{buildings=JSON.parse(row.buildings||'[]');}catch(_){continue;}if(Array.isArray(buildings)&&buildings.some(b=>typeof b?.id==='string'&&!known.has(b.id))){hasNew=true;break;}}
        if(!hasNew)return fleet;
      }
      fleetCheckedAt=now;
      const {apiForAcc}=require('../web/lib/api');
      const result=await refreshFleet(snapshots,available,async name=>apiForAcc(available.get(name)));
      if(result.buildings.length){fleet=result;logger.info('[buildings] общий каталог: '+result.buildings.length+' записей, запросов '+result.results.length+', не покрыто '+result.missing.length+', конфликтов цен '+result.conflicts.length);}
      return fleet;
    }catch(e){logger.warn('[buildings] сбор каталога: '+e.message);return fleet;}
    finally{fleetPending=null;}
  })();
  return fleetPending;
}
// Если общий каталог неполон или цена исключена из-за конфликта, спрашиваем владельца
// конкретного здания. Не добавляем старые цены из исторического справочника.
const personalCatalogs=new Map(),personalPending=new Map();
const PERSONAL_TTL_MS=6*60*60*1000,PERSONAL_RETRY_MS=60*1000;
async function ensureAccountCatalog(api,name,ids,baseMap){
  const base=new Map(baseMap),required=[...new Set(ids)].filter(id=>typeof id==='string'&&!id.startsWith('SPE_')&&(!base.has(id)||!(Number(base.get(id)?.base_price)>0)));
  for(const id of required)base.delete(id);
  if(!required.length)return base;
  const now=Date.now();let cached=personalCatalogs.get(name);
  const missing=()=>required.some(id=>!(Number(cached?.map.get(id)?.base_price)>0));
  if(!cached||cached.revision!==catalogRevision||now-cached.checkedAt>=(missing()?PERSONAL_RETRY_MS:PERSONAL_TTL_MS)){
    let pending=personalPending.get(name);
    if(!pending){
      const revision=catalogRevision;
      pending=(async()=>{
        try{
          const list=extractList(await api.get('/buildings/'));
          if(!list)throw Error('некорректный каталог');
          cached={map:new Map(list.map(b=>[b.id,b])),checkedAt:Date.now(),revision};
        }catch(e){
          // При сбое не выдаём устаревшие индивидуальные цены за текущие.
          cached={map:new Map(),checkedAt:Date.now(),revision};
          logger.warn(`[${name}] [buildings] не удалось получить личный каталог: ${e.message}`);
        }
        personalCatalogs.set(name,cached);
        return cached;
      })().finally(()=>personalPending.delete(name));
      personalPending.set(name,pending);
    }
    cached=await pending;
  }
  for(const id of required){const item=cached.map.get(id);if(item&&Number.isFinite(Number(item.base_price))&&Number(item.base_price)>0)base.set(id,item);}
  return base;
}
function fleetCatalog(){return fleet?.buildings||null;}
function publishFleet(result){if(result?.buildings?.length){fleet=result;fleetCheckedAt=Date.now();fleetScanAt=fleetCheckedAt;}}
module.exports={refresh,ensureExists,ensureFresh,liveFile,liveAgeMs,mergeObserved,statisticsFallback,chooseCoverage,refreshFleet,ensureFleet,fleetCatalog,publishFleet,ensureAccountCatalog};
