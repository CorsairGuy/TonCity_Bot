// Названия заданий события по русской локализации игры.
const names:Record<string,string>={
 spend_coins:'Потратьте монеты на здания в городе',
 win_minigames:'Побеждайте в мини-играх',
 collect_warmth:'Соберите тепло на своём острове',
 use_booster:'Используйте ускоритель',
 spin_wheel:'Крутите колесо Фортуны',
 open_pack:'Открывайте наборы',
 watch_ad:'Смотрите рекламу',
 market_trade:'Купите или продайте что-нибудь на рынке',
 guild_treasury:'Пополните казну Гильдии',
 guild_quest:'Выполните задание Гильдии',
 solve_puzzle:'Решите зимнюю головоломку',
 give_gift:'Подарите подарок',
 share_story:'Поделитесь историей',
 break_bauble:'Разбейте ёлочный шар',
 catch_fish:'Поймайте что-нибудь подо льдом',
 play_duel:'Сыграйте зимнюю дуэль',
 craft_policy:'Создайте политику',
 buy_building:'Купите здание',
 spend_snowflakes:'Потратьте снежинки',
};
export function longNightTaskName(task:unknown,name?:unknown):string{
 if(typeof task==='string'&&Object.prototype.hasOwnProperty.call(names,task))return names[task];
 const value=typeof name==='object'&&name!==null?(name as {ru?:unknown}).ru:name;
 return typeof value==='string'&&/[а-яё]/i.test(value)?value:'Задание (описание недоступно)';
}
