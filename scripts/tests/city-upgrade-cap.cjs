'use strict';
const assert=require('node:assert/strict'),Module=require('node:module');
const original=Module._load,originalNow=Date.now;
let now=Date.now(),entry='entry-abcdefgh-12345.js',hours=12,gets=[],failed=false;
const bundle=n=>`const ceiling=X.fromObject({hours:${n}});class Building{getBaseUpgradeDuration(n=this.level){const cap=this.maxConstructionSeconds?X.fromObject({seconds:this.maxConstructionSeconds}):ceiling,i=0;return cap}}`;
Module._load=function(id,parent,...rest){if(id==='axios')return{get:async url=>{gets.push(url);if(failed)throw Error('offline');return{data:url.endsWith('/')?`<script src="/_nuxt/js/${entry}"></script>`:bundle(hours)}}};if(id==='./logger')return{warn(){}};return original.call(this,id,parent,...rest)};
Date.now=()=>now;
const{parseUpgradeCap,getCityUpgradeCap}=require('../../src/utils/cityUpgradeCap');
const{upgradeDuration,effectiveUpgradeDuration}=require('../../src/web/cityStats');
(async()=>{
 assert.equal(parseUpgradeCap(bundle(12)),43200);assert.equal(parseUpgradeCap(bundle(24)),86400);assert.throws(()=>parseUpgradeCap('no city method'));
 const [a,b]=await Promise.all([getCityUpgradeCap(),getCityUpgradeCap()]);assert.equal(a.seconds,43200);assert.equal(b.seconds,43200);assert.equal(gets.length,2,'параллельные прогнозы делят один запрос бандла');
 const info={construction_increment:60,max_construction_seconds:null};assert.equal(upgradeDuration(info,20,now,a.seconds),43200);assert.equal(upgradeDuration({...info,max_construction_seconds:7200},20,now,a.seconds),7200);assert.equal(upgradeDuration(info,5,now,a.seconds),480);
 assert.equal(effectiveUpgradeDuration(info,20,{upgradeCapSec:a.seconds,reducedUpgradeTimes:.1,constructionTimeMultiplier:.8,booster:{multiplier:2,endsAt:now+86400000}},now),15552);
 now+=16*60*1000;entry='entry-ijklmnop-12346.js';hours=24;const later=await getCityUpgradeCap();assert.equal(later.seconds,86400);assert.equal(upgradeDuration(info,20,now,later.seconds),86400);
 now+=16*60*1000;failed=true;const stale=await getCityUpgradeCap();assert.equal(stale.seconds,86400);assert.equal(stale.stale,true);assert.equal(stale.source,'game');
 delete require.cache[require.resolve('../../src/utils/cityUpgradeCap')];const initial=await require('../../src/utils/cityUpgradeCap').getCityUpgradeCap();assert.deepEqual(initial,{seconds:86400,source:'fallback',stale:true});
 console.log('PASS city upgrade cap: current bundle, event end, per-building limit, boosters, coalescing and offline fallback');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{Date.now=originalNow;Module._load=original});
