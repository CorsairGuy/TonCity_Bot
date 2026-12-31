export type Recipient={key:string;name:string;priority:number;accountId?:number;playerId?:string|number;capacity?:number|null};
// Свободные открытия сегодня: ожидающие подарки уже занимают часть этого лимита.
export function giftCapacity(data:{opens_left?:unknown;waiting?:unknown}|undefined):number|null{
 if(!data||data.opens_left==null||!Array.isArray(data.waiting))return null;
 const left=Number(data.opens_left);return Number.isFinite(left)&&left>=0?Math.max(0,Math.floor(left)-data.waiting.length):null;
}
export function addRecipient(selected:Recipient[],item:Recipient,limit:number):Recipient[]{
 const existing=selected.findIndex(x=>x.key===item.key);if(existing>=0){if(item.priority<=selected[existing].priority)return selected;return selected.map((x,i)=>i===existing?{...x,...item}:x);}
 if(limit<=0)return selected;if(selected.length<limit)return [...selected,item];
 let index=-1;for(let i=selected.length-1;i>=0;i--)if(selected[i].priority<item.priority){index=i;break;}
 return index<0?selected:[...selected.slice(0,index),...selected.slice(index+1),item];
}
export function distributeRecipients(senders:{id:number}[],selected:Recipient[]):Record<number,string>{
 const result:Record<number,string>={},ranked=[...selected].sort((a,b)=>b.priority-a.priority),matched=new Map<number,Recipient>();
 function assign(target:Recipient,seen:Set<number>):boolean{for(const sender of senders){if(sender.id===target.accountId||seen.has(sender.id))continue;seen.add(sender.id);const old=matched.get(sender.id);if(!old||assign(old,seen)){matched.set(sender.id,target);return true;}}return false;}
 // Каждая свободная возможность открыть подарок — отдельное место. Сначала избранные.
 for(const target of ranked){const cap=Number(target.capacity);if(!Number.isFinite(cap)||cap<1)continue;for(let i=0;i<Math.min(Math.floor(cap),senders.length);i++)assign(target,new Set());}
 for(const [sender,target] of matched)result[sender]=target.key;return result;
}
