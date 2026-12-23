'use strict';
const assert=require('node:assert/strict');
const{parse,verify,createBuyer}=require('../../src/web/lib/marketBulkBuy');
const opRegistry=require('../../src/web/lib/opRegistry');
const offer=(id,patch={})=>({id,market_id:1,item_id:9,item_category:'pack',item_rarity:'epic',listing_currency:'crystals',display_price:20,status:'active',market_type:'direct',...patch});
const expected=o=>({id:o.id,market_id:o.market_id,item_id:o.item_id,item_category:o.item_category,item_rarity:o.item_rarity,currency:o.listing_currency,price:o.display_price,available_at:o.available_at});
const body=(offers,request_id='request-123')=>({account_id:1,request_id,offers:offers.map(expected)});
function fixture({own=[],fresh={},errors={},gate}={}){
 const posts=[],gets=[],updates=[],scheduled=[];
 const api={get:async p=>{gets.push(p);if(p==='/progress/')return{progress:{data:{crystals:80,coins:100}}};if(p==='/market/toncoin/balance')return{nanotons_amount:2000000000};const id=Number(p.split('/').pop());if(gate)await gate;return fresh[id]??offer(id);},post:async(p,b)=>{posts.push([p,b]);if(errors[b.offer_id])throw errors[b.offer_id];return{};}};
 const db={Account:{findByPk:async()=>({id:1,name:'A',special_buildings:'market',access_token:'fixture'}),update:async(...a)=>updates.push(a)},MarketListing:{findAll:async()=>own.map(listing_id=>({listing_id})),findOne:async({where})=>own.includes(where.listing_id)?{listing_id:where.listing_id}:null}};
 return{buy:createBuyer({db,makeApiForAccount:async()=>api,marketAccess:{map:async()=>new Map(),usable:()=>true},opRegistry,scheduleSnipe:async(a,o)=>scheduled.push([a.id,o.id,o.available_at])}),posts,gets,updates,scheduled};
}
(async()=>{
 assert.throws(()=>parse(body([offer(1),offer(1)])),/повтор/);assert.throws(()=>parse({...body([offer(1)]),account_id:0}));assert.throws(()=>parse(body(Array.from({length:101},(_,i)=>offer(i+1)))));
 for(const patch of [{display_price:null},{item_id:null},{item_id:10},{item_rarity:'mythic'},{item_category:'booster'},{market_id:2},{display_price:21},{listing_currency:'ton'},{market_type:'auction'},{market_type:'negotiation'},{status:'sold'},{your_offer:true},{can_buy:false},{available_at:new Date(Date.now()+60000).toISOString()},{ends_at:new Date(1).toISOString()}])assert.throws(()=>verify(offer(1,patch),expected(offer(1)),new Set()));
 verify(offer(1,{display_price:19}),expected(offer(1)),new Set());assert.throws(()=>verify(offer(1),expected(offer(1)),new Set([1])),/своих/);
 let f=fixture({own:[1],fresh:{2:offer(2,{item_id:10}),3:offer(3,{display_price:21}),4:offer(4,{display_price:19})}});
 let r=await f.buy(body([offer(1),offer(2),offer(3),offer(4)]));assert.equal(r.results.filter(x=>x.ok).length,1);assert.deepEqual(f.posts,[['/market/direct/buy',{offer_id:4}]]);assert.equal(f.updates.length,1);assert.equal(r.balance.crystals,80);
 // Потерянный ответ: не повторяем мутацию, оставшиеся лоты не трогаем, баланс перечитываем.
 f=fixture({errors:{1:new Error('timeout')}});r=await f.buy(body([offer(1),offer(2)]));assert(r.results[0].uncertain);assert(r.results[1].skipped);assert.equal(f.posts.length,1);assert(f.gets.includes('/progress/'));
 // Ответ с отказом — пакет продолжает проверять другие лоты, не повторяя отказанный POST.
 f=fixture({errors:{1:Object.assign(new Error('limit'),{status:400,cause:{response:{status:400}}})}});r=await f.buy(body([offer(1),offer(2)]));assert.equal(f.posts.length,2);assert.equal(r.results[1].ok,true);
 // Конкурентный dblclick и повтор того же HTTP после завершения дают один пакет.
 let release;const gate=new Promise(r=>release=r);f=fixture({gate});const b=body([offer(1)]),p1=f.buy(b),p2=f.buy(b);await assert.rejects(f.buy(body([offer(2)],'request-diff')),/уже выполняется/);release();await Promise.all([p1,p2]);await f.buy(b);assert.equal(f.posts.length,1);await assert.rejects(f.buy(body([offer(2)])),/другого набора/);
 // GRAM тоже перечитывается после покупки, не вычитается локально.
 f=fixture({fresh:{1:offer(1,{listing_currency:'ton',display_price:1})}});r=await f.buy(body([offer(1,{listing_currency:'ton',display_price:1})]));assert.equal(r.ton_balance,2);assert(f.gets.includes('/market/toncoin/balance'));
 const future=new Date(Date.now()+3600000).toISOString(),esc=offer(8,{available_at:future,can_buy:false});
 f=fixture({fresh:{8:esc}});r=await f.buy(body([offer(7),esc]));assert.equal(f.posts.length,1);assert.deepEqual(f.scheduled,[[1,8,future]]);assert(r.results[1].scheduled);
 f=fixture({own:[8],fresh:{8:esc}});r=await f.buy(body([esc]));assert.equal(f.scheduled.length,0);assert.equal(r.results[0].ok,false);
 f=fixture({fresh:{8:{...esc,available_at:new Date(Date.now()+7200000).toISOString()}}});r=await f.buy(body([esc]));assert.equal(f.scheduled.length,0);assert.equal(r.results[0].ok,false);
 console.log('PASS market bulk: ownership, identities, price/currency caps, unsupported types, expiry, partial results, timeout stop/no POST retries, idempotency, fresh balances');
})().catch(e=>{console.error(e);process.exitCode=1;});
