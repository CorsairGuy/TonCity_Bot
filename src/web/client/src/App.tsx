import { useState, useCallback, useEffect, useRef, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api } from './api';
import { Box, IconButton, Spinner } from '@primer/react';
import { ThreeBarsIcon, XIcon } from '@primer/octicons-react';
import { OverlayScrollbarsComponent } from 'overlayscrollbars-react';
import { LoginGate } from './components/LoginGate';
import { MaintenanceBanner } from './components/MaintenanceBanner';
import { OfflineBanner } from './components/OfflineBanner';
import { VersionBadge } from './components/VersionBadge';
import { startBuildWatcher } from './hooks/useBuildWatcher';
import { PageErrorBoundary } from './components/PageErrorBoundary';

// Страницы грузятся лениво, каждая — своим чанком. Раньше все они лежали в одном бандле
// (~714 kB), который целиком парсился до первого кадра, хотя за раз открыта ровно одна
// страница. Теперь при входе скачивается только оболочка и нужный роут, остальное
// подтягивается по мере перехода (и заранее кладётся в кэш service worker'ом).
const Accounts = lazy(() => import('./pages/Accounts').then(m => ({ default: m.Accounts })));
const Inventory = lazy(() => import('./pages/Inventory').then(m => ({ default: m.Inventory })));
const Policies = lazy(() => import('./pages/Policies').then(m => ({ default: m.Policies })));
const LongNightWorld = lazy(() => import('./pages/LongNightWorld').then(m => ({ default: m.LongNightWorld })));
const LongNight = lazy(() => import('./pages/LongNight').then(m => ({ default: m.LongNight })));
const LongNightActivities = lazy(() => import('./pages/LongNightActivities').then(m => ({ default: m.LongNightActivities })));
const LongNightShop = lazy(() => import('./pages/LongNightShop').then(m => ({ default: m.LongNightShop })));
const LongNightFishing = lazy(() => import('./pages/LongNightFishing').then(m => ({ default: m.LongNightFishing })));
const LongNightPuzzles = lazy(() => import('./pages/LongNightPuzzles').then(m => ({ default: m.LongNightPuzzles })));
const Fortune = lazy(() => import('./pages/Fortune').then(m => ({ default: m.Fortune })));
const Daily = lazy(() => import('./pages/Daily').then(m => ({ default: m.Daily })));
const DailyAds = lazy(() => import('./pages/DailyAds').then(m => ({ default: m.DailyAds })));
const Reserve = lazy(() => import('./pages/Reserve').then(m => ({ default: m.Reserve })));
const Wordle = lazy(() => import('./pages/Wordle').then(m => ({ default: m.Wordle })));
const Minesweeper = lazy(() => import('./pages/Minesweeper').then(m => ({ default: m.Minesweeper })));
const Sudoku = lazy(() => import('./pages/Sudoku').then(m => ({ default: m.Sudoku })));
const Quiz = lazy(() => import('./pages/Quiz').then(m => ({ default: m.Quiz })));
const Game2048 = lazy(() => import('./pages/Game2048').then(m => ({ default: m.Game2048 })));
const MarketStats = lazy(() => import('./pages/MarketStats').then(m => ({ default: m.MarketStats })));
const MarketListings = lazy(() => import('./pages/MarketDeals').then(m => ({ default: m.MarketListings })));
const MarketPurchases = lazy(() => import('./pages/MarketDeals').then(m => ({ default: m.MarketPurchases })));
const MarketSales = lazy(() => import('./pages/MarketDeals').then(m => ({ default: m.MarketSales })));
const MarketLots = lazy(() => import('./pages/MarketLots').then(m => ({ default: m.MarketLots })));
const Journey = lazy(() => import('./pages/Journey').then(m => ({ default: m.Journey })));
const Achievements = lazy(() => import('./pages/Achievements').then(m => ({ default: m.Achievements })));
const Promocodes = lazy(() => import('./pages/Promocodes').then(m => ({ default: m.Promocodes })));
const Mid = lazy(() => import('./pages/Mid').then(m => ({ default: m.Mid })));
const Builders = lazy(() => import('./pages/Builders').then(m => ({ default: m.Builders })));
const Loyalty = lazy(() => import('./pages/Loyalty').then(m => ({ default: m.Loyalty })));
const Guilds = lazy(() => import('./pages/Guilds').then(m => ({ default: m.Guilds })));
const Championships = lazy(() => import('./pages/Championships').then(m => ({ default: m.Championships })));
const Quests = lazy(() => import('./pages/Quests').then(m => ({ default: m.Quests })));
const QuestTiers = lazy(() => import('./pages/QuestTiers').then(m => ({ default: m.QuestTiers })));
const Auditorium = lazy(() => import('./pages/Auditorium').then(m => ({ default: m.Auditorium })));
const GuildChat = lazy(() => import('./pages/GuildChat').then(m => ({ default: m.GuildChat })));
const Notifications = lazy(() => import('./pages/Notifications').then(m => ({ default: m.Notifications })));
const MarketOffers = lazy(() => import('./pages/MarketOffers').then(m => ({ default: m.MarketOffers })));
const Factory = lazy(() => import('./pages/Factory').then(m => ({ default: m.Factory })));
const Capitals = lazy(() => import('./pages/Capitals').then(m => ({ default: m.Capitals })));
const CityWorld = lazy(() => import('./pages/CityWorld').then(m => ({ default: m.CityWorld })));
const CityMap = lazy(() => import('./pages/CityMap').then(m => ({ default: m.CityMap })));
const ShopBoosters = lazy(() => import('./pages/ShopBoosters').then(m => ({ default: m.ShopBoosters })));
const ShopPacks = lazy(() => import('./pages/ShopPacks').then(m => ({ default: m.ShopPacks })));
const ShopPolicies = lazy(() => import('./pages/ShopPolicies').then(m => ({ default: m.ShopPolicies })));
const ThDistribution = lazy(() => import('./pages/ThDistribution').then(m => ({ default: m.ThDistribution })));
const ThPolicy = lazy(() => import('./pages/ThPolicy').then(m => ({ default: m.ThPolicy })));
const ThDiversity = lazy(() => import('./pages/ThDiversity').then(m => ({ default: m.ThDiversity })));
const CivicDraw = lazy(() => import('./pages/CivicDraw').then(m => ({ default: m.CivicDraw })));
const SatoshiTower = lazy(() => import('./pages/SatoshiTower').then(m => ({ default: m.SatoshiTower })));
const GlobalUpgradePlan = lazy(() => import('./pages/GlobalUpgradePlan').then(m => ({ default: m.GlobalUpgradePlan })));
const GlobalCapitalUpgradePlan = lazy(() => import('./pages/GlobalCapitalUpgradePlan').then(m => ({ default: m.GlobalCapitalUpgradePlan })));
// Годовщина — раздел жил на время события «Летний карнавал» (10-23.08.2026). Событие кончилось,
// поэтому пункты меню скрыты, но страницы, маршруты и серверные ручки на месте: вернуть раздел
// на следующий такой ивент = поставить флаг обратно в true.
const ANNIVERSARY_EVENT = false;
const AnniversaryOffer = lazy(() => import('./pages/AnniversaryOffer').then(m => ({ default: m.AnniversaryOffer })));
const AnniversaryCarnival = lazy(() => import('./pages/AnniversaryCarnival').then(m => ({ default: m.AnniversaryCarnival })));
const AnniversaryRoad = lazy(() => import('./pages/AnniversaryRoad').then(m => ({ default: m.AnniversaryRoad })));
const AnniversaryVault = lazy(() => import('./pages/AnniversaryVault').then(m => ({ default: m.AnniversaryVault })));
const AnniversaryMidway = lazy(() => import('./pages/AnniversaryMidway').then(m => ({ default: m.AnniversaryMidway })));
const ShopTickets = lazy(() => import('./pages/ShopTickets').then(m => ({ default: m.ShopTickets })));
const GreatestMayors = lazy(() => import('./pages/GreatestMayors').then(m => ({ default: m.GreatestMayors })));
const PlayerCity = lazy(() => import('./pages/PlayerCity').then(m => ({ default: m.PlayerCity })));
const MyRanks = lazy(() => import('./pages/MyRanks').then(m => ({ default: m.MyRanks })));
const Leagues = lazy(() => import('./pages/Leagues').then(m => ({ default: m.Leagues })));
const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })));
const Logs = lazy(() => import('./pages/Logs').then(m => ({ default: m.Logs })));

import {
  PersonIcon, PackageIcon, DatabaseIcon, GraphIcon, StarIcon, SyncIcon,
  LightBulbIcon, CommentIcon, RocketIcon, TrophyIcon, TagIcon, ToolsIcon,
  GlobeIcon, OrganizationIcon, HomeIcon, LocationIcon, PeopleIcon, CpuIcon, BellIcon, CommentDiscussionIcon,
  PlayIcon,
  HeartIcon, CalendarIcon, MegaphoneIcon, ZapIcon, GiftIcon, FileIcon,
  GearIcon, ChecklistIcon, LawIcon, BookmarkIcon,
  StackIcon, NorthStarIcon, FlagIcon, DiamondIcon, ChevronDownIcon,
  CreditCardIcon, PulseIcon,
} from '@primer/octicons-react';

// ── localStorage helpers ──────────────────────────────────────────────────────

const LS_KEY = 'nav-open-groups';


// Пока грузится чанк страницы — тот же спиннер, что и при загрузке данных внутри страниц,
// по центру области контента (без него при переходе был бы пустой экран).
function PageFallback() {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 'calc(100vh - var(--header-h))' }}>
      <Spinner />
    </Box>
  );
}

function loadOpenGroups(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(LS_KEY) ?? '[]')); }
  catch { return new Set(); }
}
// localStorage — только быстрый локальный кэш (мгновенно доступен до первого ответа сервера, без
// "мигания" закрытыми группами при загрузке). Источник истины — config.ui.navOpenGroups на сервере:
// у iOS Safari для standalone-PWA (добавлено на главный экран) есть известное ограничение ITP —
// localStorage может очищаться после ~недели, если приложением не пользовались (подтверждено
// пользователем: сброс воспроизводится именно после долгого простоя, не при обычном перезапуске).
// Серверная копия этому не подвержена — читается заново при каждом открытии панели.
function saveOpenGroups(s: Set<string>) {
  try { localStorage.setItem(LS_KEY, JSON.stringify([...s])); } catch { /* */ }
  api.saveConfig({ ui: { navOpenGroups: [...s] } }).catch(() => { /* офлайн — переживём, localStorage уже сохранён */ });
}

// page → group mapping (same as original)
const PAGE_GROUP: Record<string, string> = {
  'long-night-fishing':'long-night', 'long-night-gifts':'long-night', 'long-night-offers':'long-night', 'long-night-puzzles':'long-night', 'long-night-calendar':'long-night', 'long-night-tasks':'long-night', 'long-night-rewards':'long-night', 'long-night-shop':'long-night', 'long-night-island':'long-night',
  inventory: 'storage', policies: 'storage',
  reserve: 'reserve',
  fortune: 'fortune', 'fortune-grand': 'fortune',
  wordle: 'fortress', minesweeper: 'fortress', sudoku: 'fortress', quiz: 'fortress', game2048: 'fortress',
  journey: 'profile', achievements: 'profile', promocodes: 'profile',
  'daily': 'tasks', 'daily-ads': 'tasks',
  'th-distribution': 'townhall', 'th-policy': 'townhall', 'th-diversity': 'townhall', 'civic-draw': 'townhall',
  'shop-boosters': 'shop', 'shop-packs': 'shop', 'shop-policies': 'shop',
  'market-stats': 'market', 'market-listings': 'market', 'market-purchases': 'market', 'market-sales': 'market', 'market-lots': 'market', 'market-offers': 'market',
  loyalty: 'missions', quests: 'missions', questTiers: 'missions',
  'anniversary-offer': 'anniversary', 'anniversary-carnival': 'anniversary',
  'anniversary-road': 'anniversary', 'anniversary-vault': 'anniversary', 'shop-tickets': 'anniversary',
  'anniversary-midway': 'anniversary',
  'greatest-mayors': 'rating', leagues: 'rating', 'my-ranks': 'rating',
};

// ── sidebar nav component ─────────────────────────────────────────────────────

// Страницы без своего пункта меню подсвечивают родителя: карта — «Города» или «Столицы»,
// чужой город — раздел рейтинга, откуда пришли, общие планы — свой список.
function navPage(pathname: string, search: string): string {
  const p = pathname.replace('/', '');
  const q = new URLSearchParams(search);
  if (p === 'city-map') return q.get('type') === 'capital' ? 'capitals' : 'city';
  if (p === 'player-city') return q.get('from') === 'leagues' ? 'leagues' : 'greatest-mayors';
  if (p === 'global-upgrade-plan') return 'city';
  if (p === 'global-capital-upgrade-plan') return 'capitals';
  return p;
}

function SidebarNav({ open, onClose }: { open: boolean; onClose: () => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const current = navPage(location.pathname, location.search);

  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const saved = loadOpenGroups();
    const grp = PAGE_GROUP[current];
    if (grp) saved.add(grp);
    return saved;
  });

  // догружаем серверную копию один раз при монтировании — на случай если локальный кэш очищен
  // (iOS ITP, см. комментарий у saveOpenGroups) или это вообще новое устройство/браузер.
  // Сравниваем именно с localStorage-снимком на момент запроса (а не с текущим openGroups в
  // замыкании) — если пользователь уже успел кликнуть по группе, пока шёл запрос, свежий локальный
  // клик не должен быть затёрт устаревшим серверным ответом.
  useEffect(() => {
    let cancelled = false;
    api.config().then(r => {
      if (cancelled || !r.ok) return;
      const serverGroups = r.settings.ui?.navOpenGroups;
      if (!Array.isArray(serverGroups)) return;
      const localSnapshot = loadOpenGroups();
      const same = serverGroups.length === localSnapshot.size && serverGroups.every(g => localSnapshot.has(g));
      if (same) return;
      const next = new Set(serverGroups);
      const grp = PAGE_GROUP[current];
      if (grp) next.add(grp);
      setOpenGroups(next);
      try { localStorage.setItem(LS_KEY, JSON.stringify(serverGroups)); } catch { /* */ }
    }).catch(() => { /* нет сети/сервера — остаёмся на локальном кэше */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // переход на страницу из закрытой группы (например, в чужой город из рейтинга) раскрывает её
  useEffect(() => {
    const grp = PAGE_GROUP[current];
    if (grp) setOpenGroups(prev => prev.has(grp) ? prev : new Set(prev).add(grp));
  }, [current]);

  const toggleGroup = useCallback((id: string) => {
    setOpenGroups(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      saveOpenGroups(next);
      return next;
    });
  }, []);

  const go = (page: string) => { navigate('/' + page); onClose(); }; // на мобиле закрываем меню после перехода
  const Icon = ({ ic: Ic }: { ic: React.ElementType }) => <Ic className="nav-icon" />;
  const item = (page: string, label: string, Ic: React.ElementType, disabled = false) => (
    <button key={page} className={'nav-item' + (current === page ? ' active' : '')} disabled={disabled} title={disabled ? 'Пока недоступно' : undefined} onClick={() => go(page)}>
      <Icon ic={Ic} />
      {label}
    </button>
  );
  const group = (id: string, label: string, Ic: React.ElementType, children: React.ReactNode) => {
    const open = openGroups.has(id);
    const hasActive = Object.entries(PAGE_GROUP).some(([p, g]) => g === id && p === current);
    return (
      <div key={id} className={'nav-group' + (open ? ' open' : '')} id={'ng-' + id}>
        <button className={'nav-group-head' + (!open && hasActive ? ' has-active-child' : '')} onClick={() => toggleGroup(id)}>
          <Icon ic={Ic} />
          {label}
          <ChevronDownIcon className="nav-arrow" />
        </button>
        <div className="nav-sub">{children}</div>
      </div>
    );
  };

  return (
    <nav className={'sidebar' + (open ? ' open' : '')}>
      {/* шапка меню только для мобильного оверлея (на десктопе скрыта через CSS). Крестик — ПЕРВЫМ,
          на месте бургера в топбаре (см. .sidebar-mobile-head в global.css). */}
      <div className="sidebar-mobile-head">
        <IconButton icon={XIcon} aria-label="Закрыть меню" variant="invisible" onClick={onClose} />
        <span className="header-logo">TON City</span>
      </div>
      <OverlayScrollbarsComponent className="nav" options={{ scrollbars: { autoHide: 'leave', autoHideDelay: 800 } }} style={{ flex: 1, minHeight: 0, padding: 8 }}>
        {group('long-night', 'Долгая ночь', GiftIcon, <>
          {item('long-night-calendar','Календарь',CalendarIcon)}
          {item('long-night-tasks','Задания',ChecklistIcon)}
          {item('long-night-rewards','Награды',StarIcon)}
          {item('long-night-shop','Магазин',TagIcon)}
          {item('long-night-island','Остров',HomeIcon)}
          {item('long-night-puzzles','Головоломки',LightBulbIcon)}
          {item('long-night-gifts','Подарки',GiftIcon)}
          {item('long-night-offers','Предложения',TagIcon)}
          {item('long-night-fishing','Рыбалка',GraphIcon)}
          {item('long-night-ornaments','Ёлочные шары',StarIcon,true)}
          {item('long-night-duels','Зимние дуэли',TrophyIcon,true)}
        </>)}

        {item('accounts',    'Аккаунты',           PersonIcon)}

        {/* Годовщина — показывается только пока идёт событие, см. ANNIVERSARY_EVENT выше */}
        {ANNIVERSARY_EVENT && group('anniversary', 'Годовщина', GiftIcon,
          <>
            {item('anniversary-offer',    'Предложение дня', StarIcon)}
            {item('anniversary-carnival', 'Летний карнавал', ChecklistIcon)}
            {item('anniversary-road',     'Дорога наград',   NorthStarIcon)}
            {item('anniversary-vault',    'Хранилище призов', StarIcon)}
            {item('anniversary-midway',   'Карнавальная аллея', PlayIcon)}
            {item('shop-tickets',         'Магазин билетов', TagIcon)}
          </>
        )}

        {group('storage', 'Хранилище', PackageIcon,
          <>
            {item('inventory', 'Предметы', PackageIcon)}
            {item('policies',  'Политики', LawIcon)}
          </>
        )}

        {group('tasks', 'Задания', ChecklistIcon,
          <>
            {item('daily',     'Ежедневная награда',    CalendarIcon)}
            {item('daily-ads', 'Ежедневная реклама', MegaphoneIcon)}
          </>
        )}

        {group('reserve', 'Федеральный Резерв', DatabaseIcon,
          <>{item('reserve', 'Стейкинг', StackIcon)}</>
        )}

        {group('fortune', 'Павильон удачи', StarIcon,
          <>{item('fortune', 'Колесо дня', SyncIcon)}{item('fortune-grand', 'Большое колесо', StarIcon)}</>
        )}

        {group('fortress', 'Оплот Мудрости', LightBulbIcon,
          <>
            {item('wordle',      'Вордли', CommentIcon)}
            {item('minesweeper', 'Сапёр',  FlagIcon)}
            {item('sudoku',      'Судоку', StackIcon)}
            {item('quiz',        'Викторина', CommentIcon)}
            {item('game2048',    '2048', DiamondIcon)}
          </>
        )}

        {group('profile', 'Профиль', PersonIcon,
          <>
            {item('journey',      'Путь Мэра',    RocketIcon)}
            {item('achievements', 'Достижения',   TrophyIcon)}
            {item('promocodes',   'Промокоды',    TagIcon)}
          </>
        )}

        {item('builders',    'Строители',          ToolsIcon)}
        {item('mid',         'МИД',                GlobeIcon)}
        {item('guilds',      'Гильдии',            OrganizationIcon)}
        {item('championships', 'Чемпионаты',          TrophyIcon)}

        {group('missions', 'Сфера миссий', NorthStarIcon,
          <>
            {item('loyalty',    'Дорога верности', HeartIcon)}
            {item('quests',     'Квесты',          ChecklistIcon)}
            {item('questTiers', 'Уровни квестов',  ChecklistIcon)}
          </>
        )}

        {item('capitals',    'Столицы',            DiamondIcon)}
        {item('city',        'Города',             LocationIcon)}
        {group('rating', 'Рейтинг', TrophyIcon,
          <>
            {item('greatest-mayors', 'Величайшие мэры', TrophyIcon)}
            {item('leagues',         'Лиги',            StackIcon)}
            {item('my-ranks',        'Мои аккаунты',    PersonIcon)}
          </>
        )}

        {item('auditorium',  'Аудиториум',         PeopleIcon)}
        {item('techfactory', 'Фабрика',            CpuIcon)}
        {item('guild-chat',    'Чаты',             CommentDiscussionIcon)}

        {group('townhall', 'Мэрия', HomeIcon,
          <>
            {item('th-distribution', 'Распределение',     GraphIcon)}
            {item('th-policy',       'Библиотека политик', LawIcon)}
            {item('th-diversity',    'Разнообразие',      BookmarkIcon)}
            {item('civic-draw',      'Городской розыгрыш', GiftIcon)}
          </>
        )}

        {group('shop', 'Магазин', GiftIcon,
          <>
            {item('shop-boosters', 'Ускорители', ZapIcon)}
            {item('shop-packs',    'Наборы',     PackageIcon)}
            {item('shop-policies', 'Политики',   LawIcon)}
          </>
        )}

        {group('market', 'Центральный рынок', CreditCardIcon,
          <>
            {item('market-lots',      'Офферы',      TagIcon)}
            {item('market-listings',  'Листинги',   StackIcon)}
            {item('market-stats',     'Статистика', GraphIcon)}
            {item('market-purchases', 'Покупки',    PackageIcon)}
            {item('market-sales',     'Продажи',    DiamondIcon)}
            {item('market-offers',    'Предложения', CommentDiscussionIcon)}
          </>
        )}

        {item('satoshi', 'Башня Сатоши', PulseIcon)}

        {/* разделитель как у блока версии внизу: тот же цвет border.muted */}
        <Box sx={{ height: 1, m: 2, bg: 'border.muted' }} />
        {item('logs',     'Логи',       FileIcon)}
        {item('settings', 'Настройки',  GearIcon)}
        <VersionBadge />
      </OverlayScrollbarsComponent>
    </nav>
  );
}

// ── app ───────────────────────────────────────────────────────────────────────

// последняя открытая страница (чтобы PWA при открытии возвращал туда же, а не всегда на "Аккаунты")
const LAST_PAGE_KEY = 'tc-last-page';
function loadLastPage(): string {
  try { return localStorage.getItem(LAST_PAGE_KEY) || '/accounts'; } catch { return '/accounts'; }
}

export default function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  // закрываем меню при смене маршрута (на случай навигации не через клик по пункту) и блокируем
  // прокрутку фона, пока открыт полноэкранный оверлей меню
  useEffect(() => { setMenuOpen(false); }, [location.pathname]);
  // бот перезапустился на новой версии — перезагружаем панель на любой странице (событие build от
  // бота, см. hooks/useBuildWatcher)
  useEffect(() => { startBuildWatcher(); }, []);
  // запоминаем каждую реальную страницу (кроме "/", это transient-редирект, а не контент) — читает
  // loadLastPage() ниже при следующем открытии PWA. Невалидный/удалённый путь не страшен: маршрут
  // "*" ниже сам уводит на /accounts.
  // ВАЖНО: сохраняем pathname+search, а НЕ только pathname — карта конкретного города/столицы
  // (/city-map) выбирает аккаунт из query-параметра (?account=...&type=), а не из пути (см.
  // CityMap.tsx). Без search при возврате подставлялся дефолтный аккаунт (первый по алфавиту),
  // а не тот, что реально был открыт.
  useEffect(() => {
    if (location.pathname === '/') return;
    try { localStorage.setItem(LAST_PAGE_KEY, location.pathname + location.search); } catch { /* */ }
  }, [location.pathname, location.search]);
  useEffect(() => {
    document.body.classList.toggle('menu-open', menuOpen);
    return () => document.body.classList.remove('menu-open');
  }, [menuOpen]);

  return (
    <LoginGate>
      {/* мобильный топбар с бургером — виден только на узких экранах (CSS), на десктопе скрыт */}
      <div className="mobile-topbar">
        <div className="mobile-topbar-left">
          <IconButton icon={ThreeBarsIcon} aria-label="Меню" variant="invisible"
            onClick={e => { setMenuOpen(true); e.currentTarget.blur(); /* иначе подсказка «Меню» висит после закрытия */ }} />
          <span className="header-logo">TON City</span>
        </div>
      </div>
      <div className={'menu-overlay' + (menuOpen ? ' show' : '')} onClick={() => setMenuOpen(false)} />
      <SidebarNav open={menuOpen} onClose={() => setMenuOpen(false)} />
      <main className="main">
        {/* баннеры в потоке страницы, а не поверх неё: фиксированный баннер закрывал бургер и шапку */}
        <OfflineBanner />
        <MaintenanceBanner />
        {/* ошибка страницы (в т.ч. протухший lazy-чанк после пересборки) не должна гасить всё
            приложение до чёрного экрана — см. PageErrorBoundary */}
        <PageErrorBoundary>
        <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/"                element={<Navigate to={loadLastPage()} replace />} />
          <Route path="/accounts"        element={<Accounts />} />
          <Route path="/inventory"       element={<Inventory />} />
          <Route path="/policies"        element={<Policies />} />
          <Route path="/fortune" element={<Fortune key="daily" wheel="daily" />} />
          <Route path="/fortune-grand" element={<Fortune key="grand" wheel="grand" />} />
          <Route path="/daily"           element={<Daily />} />
          <Route path="/daily-ads"       element={<DailyAds />} />
          <Route path="/dailyads"        element={<DailyAds />} />
          <Route path="/reserve"         element={<Reserve />} />
          <Route path="/wordle"          element={<Wordle />} />
          <Route path="/minesweeper"     element={<Minesweeper />} />
          <Route path="/sudoku"          element={<Sudoku />} />
          <Route path="/quiz"            element={<Quiz />} />
          <Route path="/game2048"        element={<Game2048 />} />
          <Route path="/journey"         element={<Journey />} />
          <Route path="/achievements"    element={<Achievements />} />
          <Route path="/promocodes"      element={<Promocodes />} />
          <Route path="/mid"             element={<Mid />} />
          <Route path="/builders"        element={<Builders />} />
          <Route path="/loyalty"         element={<Loyalty />} />
          <Route path="/guilds"          element={<Guilds />} />
          <Route path="/championships"   element={<Championships />} />
          <Route path="/quests"          element={<Quests />} />
          <Route path="/questTiers"      element={<QuestTiers />} />
          <Route path="/capitals"        element={<Capitals />} />
          <Route path="/greatest-mayors" element={<GreatestMayors />} />
          <Route path="/my-ranks"        element={<MyRanks />} />
          <Route path="/leagues"         element={<Leagues />} />
          <Route path="/player-city"     element={<PlayerCity />} />
          <Route path="/city"            element={<CityWorld />} />
          <Route path="/city-map"        element={<CityMap />} />
          <Route path="/global-upgrade-plan" element={<GlobalUpgradePlan />} />
          <Route path="/global-capital-upgrade-plan" element={<GlobalCapitalUpgradePlan />} />
          <Route path="/shop-boosters"   element={<ShopBoosters />} />
          <Route path="/shop-packs"      element={<ShopPacks />} />
          <Route path="/shop-policies"   element={<ShopPolicies />} />
          <Route path="/market-lots"     element={<MarketLots />} />
          <Route path="/market-stats"    element={<MarketStats />} />
          <Route path="/market-listings" element={<MarketListings />} />
          <Route path="/market-purchases" element={<MarketPurchases />} />
          <Route path="/market-sales"    element={<MarketSales />} />
          <Route path="/market-offers"   element={<MarketOffers />} />
          <Route path="/satoshi"         element={<SatoshiTower />} />
          <Route path="/th-distribution" element={<ThDistribution />} />
          <Route path="/th-policy"       element={<ThPolicy />} />
          <Route path="/th-diversity"    element={<ThDiversity />} />
          <Route path="/civic-draw"      element={<CivicDraw />} />
          <Route path="/long-night-calendar" element={<LongNight section="calendar" />} />
          <Route path="/long-night-tasks" element={<LongNight section="tasks" />} />
          <Route path="/long-night-rewards" element={<LongNight section="rewards" />} />
          <Route path="/long-night-shop" element={<LongNightShop />} />
          <Route path="/long-night-island" element={<LongNightWorld />} />
          <Route path="/long-night-gifts" element={<LongNightActivities section="gifts" />} />
          <Route path="/long-night-offers" element={<LongNightActivities section="offers" />} />
          <Route path="/long-night-fishing" element={<LongNightFishing />} />
          <Route path="/long-night-puzzles" element={<LongNightPuzzles />} />
          <Route path="/anniversary-offer"    element={<AnniversaryOffer />} />
          <Route path="/anniversary-carnival" element={<AnniversaryCarnival />} />
          <Route path="/anniversary-road"     element={<AnniversaryRoad />} />
          <Route path="/anniversary-vault"    element={<AnniversaryVault />} />
          <Route path="/anniversary-midway"   element={<AnniversaryMidway />} />
          <Route path="/shop-tickets"         element={<ShopTickets />} />
          <Route path="/settings"        element={<Settings />} />
          <Route path="/logs"            element={<Logs />} />
          <Route path="/auditorium"      element={<Auditorium />} />
          <Route path="/techfactory"     element={<Factory />} />
          <Route path="/notifications"   element={<Notifications />} />
          <Route path="/guild-chat"      element={<GuildChat />} />
          <Route path="*"                element={<Navigate to="/accounts" replace />} />
        </Routes>
        </Suspense>
        </PageErrorBoundary>
      </main>
    </LoginGate>
  );
}
