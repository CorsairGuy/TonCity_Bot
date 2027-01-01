export type Recipient={key:string;name:string;priority:number;accountId?:number;playerId?:string|number;quantity?:number};
export function addRecipient(selected:Recipient[],item:Recipient,limit:number):Recipient[]{
 const existing=selected.findIndex(x=>x.key===item.key);if(existing>=0){if(item.priority<=selected[existing].priority)return selected;return selected.map((x,i)=>i===existing?{...x,...item,quantity:x.quantity}:x);}
 if(limit<=0)return selected;if(selected.length<limit)return [...selected,item];
 let index=-1;for(let i=selected.length-1;i>=0;i--)if(selected[i].priority<item.priority){index=i;break;}
 return index<0?selected:[...selected.slice(0,index),...selected.slice(index+1),item];
}
export function distributeRecipients(senders:{id:number}[],selected:Recipient[],allowed:(sender:number,target:Recipient)=>boolean=()=>true):Record<number,string>{
 const result:Record<number,string>={},ranked=[...selected].sort((a,b)=>b.priority-a.priority),matched=new Map<number,Recipient>();
 function assign(target:Recipient,seen:Set<number>):boolean{for(const sender of senders){if(sender.id===target.accountId||seen.has(sender.id)||!allowed(sender.id,target))continue;seen.add(sender.id);const old=matched.get(sender.id);if(!old||assign(old,seen)){matched.set(sender.id,target);return true;}}return false;}
 // Число назначений задаёт пользователь; сначала распределяем приоритетных получателей.
 for(const target of ranked){const cap=Number(target.quantity);if(!Number.isFinite(cap)||cap<1)continue;for(let i=0;i<Math.min(Math.floor(cap),senders.length);i++)assign(target,new Set());}
 for(const [sender,target] of matched)result[sender]=target.key;return result;
}
