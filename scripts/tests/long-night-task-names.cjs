'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),Module=require('node:module'),ts=require('../../src/web/client/node_modules/typescript'),path=require('node:path').resolve(__dirname,'../../src/web/client/src/longNightTasks.ts');
const js=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,mod=new Module(path,module);mod.filename=path;mod.paths=module.paths;mod._compile(js,path);
const {longNightTaskName}=mod.exports;
for(const tag of ['spend_coins','win_minigames','collect_warmth','use_booster','spin_wheel','open_pack','watch_ad','market_trade','guild_treasury','guild_quest','solve_puzzle','give_gift','share_story','break_bauble','catch_fish','play_duel','craft_policy','buy_building','spend_snowflakes'])assert.match(longNightTaskName(tag),/[а-яё]/i,tag);
assert.equal(longNightTaskName('catch_fish'),'Поймайте что-нибудь подо льдом');assert.equal(longNightTaskName('new_task',{ru:'Новое задание'}),'Новое задание');assert.equal(longNightTaskName('new_task','new_task'),'Задание (описание недоступно)');assert.equal(longNightTaskName('constructor'),'Задание (описание недоступно)');
console.log('PASS winter event task labels and unknown fallback');
