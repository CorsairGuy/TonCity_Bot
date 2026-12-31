'use strict';
const assert=require('node:assert/strict'),handlers={},calls=[];
const jwt=id=>'header.'+Buffer.from(JSON.stringify({tg_uid:id})).toString('base64url')+'.signature';
let target={access_token:jwt(22)},players=[{id:22,name:'test'}];
require.cache[require.resolve('../../src/db/index')]={id:require.resolve('../../src/db/index'),filename:require.resolve('../../src/db/index'),loaded:true,exports:{Account:{findByPk:async()=>target,findAll:async()=>[{id:2,name:'Аккаунт',access_token:jwt(22)},{id:3,name:'Без токена',access_token:null}]}}};
let offers={day:5,offer:{bought:false,price:{coins:100}},bought:1,steps:[{offers:1,claimed:false}]};
const api={get:async p=>{calls.push(['get',p]);if(p.startsWith('/long-night/gifts/players'))return players;if(p==='/long-night/offers')return offers;if(p==='/long-night/gifts')return{waiting:[],opens_left:0};throw Error(p)},post:async(p,b)=>{calls.push(['post',p,b]);return{snowflakes:10}}};
require('../../src/web/routes/longNight')({get:(p,f)=>handlers['GET '+p]=f,post:(p,f)=>handlers['POST '+p]=f},{makeApiForAccount:async()=>api,midErr:e=>e.message});
async function call(method,path,body={},query={}){let code=200,json;await handlers[method+' '+path]({params:{accountId:'1'},body,query},{status(n){code=n;return this},json(x){json=x;return this}});return{code,json}}
(async()=>{
 let all=await call('GET','/api/long-night/gift-recipients');assert.deepEqual(all.json.data,[{id:2,name:'Аккаунт',playerId:'22'}]);
 let r=await call('GET','/api/long-night/:accountId/gift-players',{}, {search:'a b'});assert.equal(r.json.data[0].id,22);assert.equal(calls[0][1],'/long-night/gifts/players?search=a%20b');
 r=await call('POST','/api/long-night/:accountId/gift-action',{action:'give',id:22});assert.equal(r.json.ok,true);assert.deepEqual(calls.find(c=>c[1]==='/long-night/gifts/give')[2],{to:22});
 r=await call('POST','/api/long-night/:accountId/gift-action',{action:'open',id:33});assert.equal(r.json.ok,true);assert.deepEqual(calls.find(c=>c[1]==='/long-night/gifts/open')[2],{id:33});
 r=await call('POST','/api/long-night/:accountId/gift-own-account',{target_account_id:2});assert.equal(r.json.ok,true);assert(calls.some(c=>c[1]==='/long-night/gifts/players?search=22'));assert.deepEqual(calls.filter(c=>c[1]==='/long-night/gifts/give').at(-1)[2],{to:22});
 let sent=calls.filter(c=>c[1]==='/long-night/gifts/give').length;players=[{id:23,name:'wrong'}];r=await call('POST','/api/long-night/:accountId/gift-own-account',{target_account_id:2});assert.equal(r.code,409);assert.equal(calls.filter(c=>c[1]==='/long-night/gifts/give').length,sent);
 players=[{id:22,again_in_days:2}];r=await call('POST','/api/long-night/:accountId/gift-own-account',{target_account_id:2});assert.equal(r.code,409);assert.equal(calls.filter(c=>c[1]==='/long-night/gifts/give').length,sent);
 target={access_token:'broken'};r=await call('POST','/api/long-night/:accountId/gift-own-account',{target_account_id:2});assert.equal(r.code,409);
 r=await call('POST','/api/long-night/:accountId/gift-own-account',{target_account_id:1});assert.equal(r.code,400);
 players=[{id:22,name:'test'}];r=await call('POST','/api/long-night/:accountId/gift-player-give',{id:22});assert.equal(r.code,200);assert.deepEqual(calls.filter(c=>c[1]==='/long-night/gifts/give').at(-1)[2],{to:22});
 sent=calls.filter(c=>c[1]==='/long-night/gifts/give').length;players=[{id:22,again_in_days:1}];r=await call('POST','/api/long-night/:accountId/gift-player-give',{id:22});assert.equal(r.code,409);assert.equal(calls.filter(c=>c[1]==='/long-night/gifts/give').length,sent);
 players=[{id:23}];r=await call('POST','/api/long-night/:accountId/gift-player-give',{id:22});assert.equal(r.code,409);
 r=await call('POST','/api/long-night/:accountId/offer-buy',{day:5,price:{coins:99}});assert.equal(r.code,409);assert(!calls.some(c=>c[1]==='/long-night/offers/buy'));
 r=await call('POST','/api/long-night/:accountId/offer-buy',{day:5,price:{coins:100}});assert.equal(r.json.ok,true);assert.deepEqual(calls.find(c=>c[1]==='/long-night/offers/buy')[2],{day:5});
 r=await call('POST','/api/long-night/:accountId/offer-claim',{tier:1});assert.equal(r.json.ok,true);assert.deepEqual(calls.find(c=>c[1]==='/long-night/claim')[2],{kind:'offers',tier:1});
 offers.offer.price={stars:1};r=await call('POST','/api/long-night/:accountId/offer-buy',{day:5,price:{stars:1}});assert.equal(r.code,409);
 console.log('PASS long night gifts and offers');
})().catch(e=>{console.error(e);process.exitCode=1});
