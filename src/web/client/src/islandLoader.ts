// Загрузка островов ограничена по параллельности: остальные страницы используют общий лимитер API.
export type IslandAccount = {id:number;name:string;hasToken?:boolean};
export type IslandResult<T> = {id:number;name:string;data:T|null;error?:string;loading?:boolean};
async function readJson(url:string,signal:AbortSignal,timeoutMs:number){
 if(signal.aborted)throw Error('Отменено');
 const controller=new AbortController();const abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});
 const timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{const response=await fetch(url,{signal:controller.signal});const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||`HTTP ${response.status}`);return data}
 catch(e){if(signal.aborted)throw e;if(controller.signal.aborted)throw Error('Превышено время ожидания');throw e}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort)}
}
export async function loadIslands<T>(signal:AbortSignal,onStart:(rows:IslandResult<T>[])=>void,onResult:(index:number,row:IslandResult<T>)=>void,timeoutMs=45000){
 const a=await readJson('/api/accounts',signal,timeoutMs);const accounts=(a.accounts as IslandAccount[]).filter(x=>x.hasToken);
 if(signal.aborted)return;
 const rows:IslandResult<T>[]=accounts.map(x=>({id:x.id,name:x.name,data:null,loading:true}));onStart(rows);
 let next=0;async function worker(){while(!signal.aborted){const i=next++;if(i>=accounts.length)return;const x=accounts[i];let row:IslandResult<T>;
 try{const r=await readJson(`/api/long-night/${x.id}/island`,signal,timeoutMs);if(!r.data||!Array.isArray(r.data.board))throw Error('Игра вернула некорректные данные острова');row={id:x.id,name:x.name,data:r.data}}
 catch(e){if(signal.aborted)return;row={id:x.id,name:x.name,data:null,error:e instanceof Error?e.message:String(e)}}
 if(!signal.aborted)onResult(i,row);
 }}
 await Promise.all(Array.from({length:Math.min(4,accounts.length)},()=>worker()));
}
