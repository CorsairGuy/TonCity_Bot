'use strict';
// Общий мьютекс острова: сбор не пересекается с покупками и перестановкой.
const ops=require('../web/lib/opRegistry');
async function collectIsland(api,id){
 const key='longNightLayout:'+Number(id);
 while(ops.statusOf([key])[key]){try{await ops.run(key,()=>undefined)}catch(_){}}
 return ops.run(key,async()=>{
  const before=await api.get('/long-night/island');if(!before?.running||!(Number(before.stored)>0))return{collected:false};
  try{const data=await api.post('/long-night/island/collect',{});return{collected:true,data};}
  catch(error){let after;try{after=await api.get('/long-night/island')}catch(_){}
   const expected=Math.floor(Math.max(0,Number(before.stored)||0)*(1+Math.max(0,Number(before.fire)||0)*0.1));
   if(expected>0&&Number.isFinite(Number(after?.warmth))&&Number(after.warmth)+0.01>=Number(before.warmth)+expected)return{collected:true,data:after,resynced:true};
   throw Error('Сбор тепла не подтверждён после обрыва; повторять запрос нельзя до проверки состояния');
  }
 });
}
module.exports={collectIsland};
