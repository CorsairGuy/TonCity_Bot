'use strict';
// Токены не сохраняем: только пары аккаунтов, известная дата и проверенный игрой кулдаун.
const fs=require('fs'),path=require('path');const FILE=path.join(process.cwd(),'config','long-night-gift-history.json');let cache;
function read(){if(cache)return cache;try{const data=JSON.parse(fs.readFileSync(FILE,'utf8'));cache=data&&typeof data==='object'&&!Array.isArray(data)?data:{}}catch(_){cache={}}return cache;}
function save(){fs.mkdirSync(path.dirname(FILE),{recursive:true});const tmp=FILE+'.tmp';fs.writeFileSync(tmp,JSON.stringify(read()));fs.renameSync(tmp,FILE);}
function pair(sender,recipient){return `${Number(sender)}:${String(recipient)}`;}
function valid(sender,recipient){return Number.isSafeInteger(Number(sender))&&Number(sender)>0&&/^\d+$/.test(String(recipient));}
function record(sender,player,state,{sent=false,againDays=null,now=Date.now()}={}){
 if(!valid(sender,player?.id))return;const key=pair(sender,player.id),all=read(),old=all[key]||{},seconds=Number(state?.ends_in_seconds),gap=Number(state?.gap_days),days=againDays==null?(sent&&Number.isFinite(gap)?gap:null):Number(againDays);
 const reset=Number.isFinite(seconds)&&seconds>0?now+seconds*1000:null;const sentAt=sent?(old.resetAt&&reset&&Math.abs(old.resetAt-reset)<120000&&old.sentAt?old.sentAt:now):old.sentAt??null;
 all[key]={senderId:Number(sender),recipientId:String(player.id),recipientName:String(player.name||old.recipientName||`#${player.id}`),sentAt,gapDays:Number.isFinite(gap)&&gap>=0?gap:old.gapDays??null,againInDays:Number.isFinite(days)&&days>=0?days:null,checkedAt:now,verifiedUntil:days>0&&reset?reset:null,resetAt:reset};save();
}
function current(sender,state){if(!state?.given?.id)return;const now=Date.now(),old=read()[pair(sender,state.given.id)],reset=Number(state.ends_in_seconds)>0?now+Number(state.ends_in_seconds)*1000:null;if(old?.sentAt&&old.resetAt&&reset&&Math.abs(old.resetAt-reset)<120000)return;record(sender,state.given,state,{sent:true,now});}
function list(){return Object.values(read());}
module.exports={record,current,list};
