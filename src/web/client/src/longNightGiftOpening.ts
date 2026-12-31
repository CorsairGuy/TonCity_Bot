// Фиксируем только подарки, показанные пользователю, и не превышаем лимит аккаунта.
export type GiftState = {opens_left?: number; waiting?: {id?: string|number}[]};
export function availableGiftIds(data: GiftState | undefined): (string|number)[] {
 const limit=Number(data?.opens_left);
 if(!Number.isFinite(limit)||limit<1||!Array.isArray(data?.waiting))return [];
 const ids:(string|number)[]=[],seen=new Set<string>();
 for(const gift of data.waiting){const id=gift?.id;if(!(typeof id==='string'&&id.length>0)&&!(typeof id==='number'&&Number.isSafeInteger(id)))continue;if(seen.has(String(id)))continue;seen.add(String(id));ids.push(id);if(ids.length>=Math.floor(limit))break;}
 return ids;
}
