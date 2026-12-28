'use strict';
// Текущий общий потолок находится в публичном клиенте игры, а не в /progress/.
// Читаем только объявление константы, на которую ссылается getBaseUpgradeDuration;
// бандл никогда не исполняется. Персональный max_construction_seconds имеет приоритет.
const axios=require('axios');
const BASE='https://game.toncity.io',TTL=15*60*1000,RETRY=60*1000;
let cached=null,checkedAt=0,inFlight=null;
function parseUpgradeCap(source){
  const methods=[...source.matchAll(/getBaseUpgradeDuration\([^)]*\)\s*\{/g)];
  const names=new Set();
  for(const method of methods){
    const body=source.slice(method.index,method.index+600);
    const m=body.match(/this\.maxConstructionSeconds\s*\?[\s\S]{1,160}?:\s*([\w$]+)\s*[,;]/);
    if(m)names.add(m[1]);
  }
  if(names.size!==1)throw Error('Не найдена константа времени улучшения города');
  const name=[...names][0].replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const rx=new RegExp('(?:\\b(?:const|let|var)\\s+|,)\\s*'+name+'\\s*=\\s*[\\w$]+\\.fromObject\\(\\{\\s*(seconds|minutes|hours|days)\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*\\}\\)','g');
  const found=[...source.matchAll(rx)];
  if(found.length!==1)throw Error('Не удалось однозначно определить потолок улучшения');
  const sec=Number(found[0][2])*({seconds:1,minutes:60,hours:3600,days:86400})[found[0][1]];
  if(!Number.isFinite(sec)||sec<60||sec>7*86400)throw Error('Некорректный потолок улучшения');
  return sec;
}
async function getCityUpgradeCap(){
  const override=Number(process.env.CITY_UPGRADE_CAP_SEC);
  if(Number.isFinite(override)&&override>0)return{seconds:override,source:'override',stale:false};
  if(checkedAt&&Date.now()-checkedAt<(cached?.stale?RETRY:TTL))return cached;
  if(inFlight)return inFlight;
  inFlight=(async()=>{
    try{
      const opts={timeout:10000,maxContentLength:16*1024*1024,responseType:'text',headers:{'User-Agent':'Mozilla/5.0'}};
      const html=(await axios.get(BASE+'/',opts)).data;
      const entry=String(html).match(/_nuxt\/js\/(entry-[A-Za-z0-9_-]+\.js)/)?.[1];
      if(!entry)throw Error('В странице игры не найден адрес бандла');
      if(cached?.entry===entry&&cached.source==='game')cached={...cached,stale:false};
      else{
        const source=(await axios.get(BASE+'/_nuxt/js/'+entry,opts)).data;
        cached={seconds:parseUpgradeCap(String(source)),source:'game',stale:false,entry};
      }
    }catch(e){
      cached=cached?.source==='game'?{...cached,stale:true}:{seconds:86400,source:'fallback',stale:true};
      require('./logger').warn(`[forecast] Не удалось определить потолок времени из игры: ${e.message}`);
    }
    checkedAt=Date.now();return cached;
  })().finally(()=>{inFlight=null});
  return inFlight;
}
module.exports={getCityUpgradeCap,parseUpgradeCap};
