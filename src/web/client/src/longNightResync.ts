// Повторяем только чтение; изменяющий запрос после обрыва не отправляется повторно.
export async function resyncEvent(id:number,section:'event'|'shop'|'puzzles'|'gifts'|'offers'|'island'){
 let last:unknown;
 for(let attempt=0;attempt<3;attempt++){
  if(attempt)await new Promise(resolve=>setTimeout(resolve,2000*attempt));
  try{const response=await fetch(`/api/long-night/${id}/${section}?force=1`),result=await response.json();if(!response.ok||!result.ok)throw Error(result.error||`HTTP ${response.status}`);return result;}
  catch(e){last=e;}
 }
 throw last;
}
