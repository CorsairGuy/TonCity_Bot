'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'gift-history-'));process.chdir(root);
const history=require('../../src/modules/longNightGiftHistory');
history.record(1,{id:123,name:'Игрок'},{gap_days:3,ends_in_seconds:3600},{sent:true,now:100000});
let [item]=history.list();assert.equal(item.senderId,1);assert.equal(item.recipientId,'123');assert.equal(item.againInDays,3);assert.equal(item.verifiedUntil,3700000);assert.equal(item.sentAt,100000);
history.record(1,{id:123,name:'Игрок'},{gap_days:3,ends_in_seconds:1800},{againDays:2,now:1900000});[item]=history.list();assert.equal(item.sentAt,100000);assert.equal(item.againInDays,2);assert.equal(item.verifiedUntil,3700000);
assert(fs.existsSync(path.join(root,'config','long-night-gift-history.json')));fs.rmSync(root,{recursive:true,force:true});console.log('PASS gift history persists per sender and recipient with verified cooldown');
