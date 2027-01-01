import { energyRuns } from '../cityEnergy';
import energyLand from '../data/district-d2-energy.json';
import { districtCoordsFor } from '../cityDistricts';
import { loadSky, paintSky, skyAvg, type SkyIsland } from './mapSky';
import { D1_ISLAND_SPRITES, D2_ISLAND_SPRITES, MAIN_ISLAND_SPRITES, d1IslandRects, d2IslandRects, mainIslandRects, islandClipRect } from '../cityIsland';
import { upgradeDuration } from '../cityStats';
import type { CityDistrict } from '../cityDistricts';
import { useEffect, useRef, useCallback, useMemo, useState } from 'react';
import { Box } from '@primer/react';
import type { MapBuilding, CityStrategyTarget, CityStrategyQueueItem, BuildingDef, GlobalUpgradeRule, MapSection } from '../api';
import winterRoadSpriteData from '../data/winter-road-sprites.json';
import longNightSpriteData from '../data/long-night-sprites.json';
import cityCoordsData from '../data/city-coords.json';
import capitalCoordsData from '../data/capital-coords.json';
import cityRoadMapData from '../data/road-map.json';
import capitalRoadMapData from '../data/capital-road-map.json';
import { getPreparedSprite, pickMip, requestSprite, onSpritesReady, spriteSettled, atlasFetched } from './mapSprites';
import { MapLoader, DATA_SHARE } from './MapLoader';
import { startFpsCounter, type FpsCounter } from './fpsCounter';
import {
  type DayNightMode, type Phase, ensureNight, hourFor, stepOf, phaseAt, setPhase, shownPhase, nightBusy, onNightChange,
  wantGraded, gradedSprite, litMask, hasWindows, lampsOf, drawBuildingLights, ROAD_LIGHTS, nightMetaSettled,
} from './mapNight';

// Рендер — из CityMapCanvas.tsx (реальная карта аккаунта, спрайты, badges). Hover-подсветка клетки,
// drag-select прямоугольником ("кисть") и математика сетки — из MapEditor.tsx. ЛКМ-drag в режимах,
// где массовый выбор уместен (upgrade/build/demolish/reconstruct/renovate — не move, там нужна
// точная пара кликов), выделяет прямоугольник и на mouseup вызывает onPick для каждой валидной
// клетки внутри — parent (CityMap.tsx) сам решает что делать с каждой (добавить в очередь/цель).
// Панорамирование — ПКМ-drag всегда, и ЛКМ-drag в режимах без кисти (view/move), как в MapEditor.

const BATCHABLE: CityActionMode[] = ['upgrade', 'queue', 'build', 'demolish', 'reconstruct', 'renovate'];

// Сетка карты (полный список клеток — лес/дороги/пустые) и road-map (какой тайл-спрайт на какой
// клетке) — статические данные разметки карты, никогда не регенерируются скриптом (в отличие от
// sprite-map.json — тот качается заново download-sprites.js при обновлении игры, поэтому ЕГО
// продолжаем грузить через /sprites/sprite-map.json, а не бандлим). Импортируем прямо в JS-бандл
// вместо fetch('/api/coords') — так вся сетка доступна СИНХРОННО с первым рендером компонента, без
// какой-либо гонки/мелькания "обрезок → полная карта" при ожидании ответа сервера.
const COORDS: Record<'city' | 'capital', { x: number; y: number }[]> = {
  city: cityCoordsData as { x: number; y: number }[],
  capital: capitalCoordsData as { x: number; y: number }[],
};
const ROAD_MAP: Record<'city' | 'capital', Record<string, { asset: string; big?: boolean }>> = {
  city: cityRoadMapData as Record<string, { asset: string; big?: boolean }>,
  capital: capitalRoadMapData as Record<string, { asset: string; big?: boolean }>,
};

// sprite-map.json остаётся живым fetch (регенерируется scripts/download-sprites.js при обновлении
// игры) — кэшируем на уровне модуля просто чтобы не дёргать его повторно при каждом открытии карты
// в рамках одной сессии.
let spriteMapCache: Record<string, { pngUrl: string; frame: { x: number; y: number; w: number; h: number } }> | null = null;

const TW = 90;
const TH = Math.round(TW * 434 / 753); // 52
const MIN_SCALE = 0.3, MAX_SCALE = 2;
// инерция пана из игры (pixi-viewport decelerate, параметры по умолчанию): доля скорости, остающаяся
// через 16 мс, и скорость (px/мс), ниже которой карта останавливается
const INERTIA_FRICTION = 0.98, INERTIA_MIN = 0.01;

// Отрисовка рассчитана на 60 кадров/с при быстром свайпе на любом устройстве: неподвижная часть
// карты (земля, дороги, здания, бейджи уровней) рисуется кусками CHUNK×CHUNK device-px, и каждый
// кусок — отдельный <canvas> в DOM внутри слоя-контейнера. Пан и зум двигают только CSS-transform
// контейнера: сдвиг готовых кусков делает композитор браузера на видеокарте, без перерисовки
// canvas и без работы главного потока. Поверх — прозрачный canvas «живого» слоя (прогресс стройки,
// подсветка, кисть), он перерисовывается, только когда на нём что-то есть.
// Куски рисуются в масштабе layerR (device-px на мировой px); пока идёт зум, контейнер просто
// масштабируется, а через ZOOM_SETTLE_MS после последнего шага зума куски перерисовываются в
// точном масштабе (до готовности под ними остаётся контейнер прежнего масштаба). Недостающие
// куски дорисовываются в пределах бюджета кадра (FRAME_BUDGET_MS), при свободном времени —
// заранее по кольцу вокруг экрана.
const CHUNK = 512;
const FRAME_BUDGET_MS = 6;
// время кусков на видеокарте JS-таймером не видно (отрисовка уходит в GPU асинхронно), поэтому
// бюджет ограничен ещё и числом кусков за кадр: видимых — до 3, заранее по кольцу — 1
const MAX_VISIBLE_CHUNKS_PER_FRAME = 3;
const MAX_RING_CHUNKS_PER_FRAME = 1;
const ZOOM_SETTLE_MS = 180;
// фон карты: куски непрозрачные (alpha:false) — композитору не нужно смешивать их с подложкой
// упрощение на дальнем зуме (ширина клетки на экране, device-px): мельче BADGE_PX — без бейджей
// уровней, пятен света фонарей и отсвета окон; мельче COARSE_PX — каждый город одной готовой картинкой
// (карта всех городов, см. Props.world)
const BADGE_PX = 34;
const COARSE_PX = 16;
// разрешение картинки города: ширина клетки в ней, device-px
const COARSE_TILE = 22;

function deviceDpr(): number {
  return Math.min(3, Math.max(1, window.devicePixelRatio || 1));
}

// Плотность пикселей всегда настоящая. Динамическое снижение разрешения при просадках убрано:
// пан и зум теперь делает композитор, а пониженная плотность заметно мылила карту.
function getDpr(): number {
  return deviceDpr();
}

// z — слой при ночной отрисовке куска (см. renderChunk): 0 — плоская земля (пустые клетки, дороги), 1 —
// здания, лес и фонари, 2 — бейджи поверх тонирования. Днём всё рисуется одним проходом по порядку списка
// тайл окружения выше плоского (434 px в кадре 753) — с деревьями, см. buildDrawList
const TALL_TILE_H = 445;
// сила отсвета горящих окон на площадку под зданием
const SPILL = 1.4;
// c — номер города на карте всех городов (для его картинки на дальнем зуме)
interface DrawItem { x0: number; y0: number; x1: number; y1: number; z?: 0 | 1 | 2; c?: number; draw: (ctx: CanvasRenderingContext2D, r: number) => void }
// кусок — свой <canvas> в DOM-контейнере своего масштаба
interface Chunk { el: HTMLCanvasElement; ver: number }
// карта всех городов: сетка, дороги и закрытые секции уже в общих координатах
export interface WorldLayout {
  kind?: 'long-night';
  litCells?: Set<string>;
  coordsList: { x: number; y: number }[]; roadMap: Record<string, { asset: string; big?: boolean }>; lockedCells: Map<string, string>;
  cityAt: (gx: number, gy: number) => number;
  regions: { gx: number; gy: number; span: number; hidden?: boolean }[];   // квадрат каждого города в сетке, по номеру города
}
export interface MapCamera { gx: number; gy: number; tile: number; key: number; animate?: boolean }
export interface MapView { cx: number; cy: number; tile: number; W: number; H: number }
export interface CellFill { key: string; fill: string; stroke?: string }
export interface RegionFill { gx: number; gy: number; span: number; fill: string }
// заливка «город в тени»: цвет земли текущего времени суток — ночью город темнеет, а не белеет
export const REGION_FADE = 'fade';

// мягкие пятна света ночью: на земле под фонарём и плафон фонаря
const glows: Record<string, HTMLCanvasElement> = {};
function glowSprite(kind: 'ground' | 'bulb'): HTMLCanvasElement {
  let c = glows[kind];
  if (c) return c;
  const n = kind === 'ground' ? 64 : 32;
  c = document.createElement('canvas'); c.width = n; c.height = n;
  const x = c.getContext('2d')!, g = x.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  if (kind === 'ground') { g.addColorStop(0, 'rgba(255,190,110,1)'); g.addColorStop(1, 'rgba(255,170,90,0)'); }
  else { g.addColorStop(0, 'rgba(255,240,200,1)'); g.addColorStop(0.35, 'rgba(255,220,150,.8)'); g.addColorStop(1, 'rgba(255,200,120,0)'); }
  x.fillStyle = g; x.fillRect(0, 0, n, n);
  glows[kind] = c;
  return c;
}

// общий черновой холст для пятен света фонарей (см. paintNight): очищается при каждой выдаче
let glowCtx: CanvasRenderingContext2D | null = null;
function glowLayer(w: number, h: number): CanvasRenderingContext2D {
  if (!glowCtx) glowCtx = document.createElement('canvas').getContext('2d')!;
  const c = glowCtx.canvas;
  if (c.width < w || c.height < h) { c.width = Math.max(c.width, w); c.height = Math.max(c.height, h); }
  glowCtx.setTransform(1, 0, 0, 1, 0, 0);
  glowCtx.globalCompositeOperation = 'source-over';
  glowCtx.clearRect(0, 0, w, h);
  return glowCtx;
}

function releaseChunk(ch: Chunk) {
  ch.el.remove();
  ch.el.width = 0; ch.el.height = 0;
}

const MAP_CAT_COLORS: Record<string, { fill: string; stroke: string }> = {
  COM: { fill: 'rgba(0,152,234,.35)',   stroke: 'rgba(0,152,234,.85)' },
  RES: { fill: 'rgba(137,87,229,.35)',  stroke: 'rgba(137,87,229,.85)' },
  SER: { fill: 'rgba(46,160,67,.35)',   stroke: 'rgba(46,160,67,.85)' },
  SPE: { fill: 'rgba(198,144,38,.35)',  stroke: 'rgba(198,144,38,.85)' },
  CAP: { fill: 'rgba(38,198,218,.35)',  stroke: 'rgba(38,198,218,.85)' },
  DEC: { fill: 'rgba(84,93,104,.25)',   stroke: 'rgba(120,130,140,.6)' },
  BEN: { fill: 'rgba(46,160,67,.35)',   stroke: 'rgba(46,160,67,.85)' },
};

function buildingCat(id: string): string {
  if (id.startsWith('CAP_')) { const m = id.slice(4).match(/^([A-Z]+)_/); return m ? m[1] : ''; }
  const m = id.match(/^([A-Z]+)_/);
  return m ? m[1] : '';
}
function buildingLabel(id: string): string {
  return id.replace(/\.png$/i, '').replace(/^[A-Z]+_(?:[A-Z]+_)?/, '').replace(/_/g, ' ');
}

// время улучшения — та же формула, что и upgradeDuration() в web/cityStats.js (сверена с бандлом
// игры: getBaseUpgradeDuration городского здания), нужна клиенту для живого прогресс-бара стройки,
// т.к. игра не отдаёт время НАЧАЛА стройки — только b.end (время окончания)
// Потолок временный: на «Летний карнавал» (10-23.08.2026) игра урезала его с 24ч до 12ч —
// см. подробный комментарий у upgradeTimeCapSec() в web/cityStats.js. Столиц это не касается.
const UPGRADE_TIME_CAP_SEC = 86400;
const EVENT_UPGRADE_TIME_CAP_SEC = 43200;
const EVENT_CAP_FROM_MS = Date.UTC(2026, 7, 10);
const EVENT_CAP_TO_MS = Date.UTC(2026, 7, 24);
function upgradeTimeCapSec(nowMs = Date.now()): number {
  return (nowMs >= EVENT_CAP_FROM_MS && nowMs < EVENT_CAP_TO_MS) ? EVENT_UPGRADE_TIME_CAP_SEC : UPGRADE_TIME_CAP_SEC;
}
function upgradeDurationSec(incSec: number, level: number, info?: BuildingDef): number {
  if (info?.max_construction_seconds) return upgradeDuration(info, level);
  if (!incSec) return 0;
  const cap = upgradeTimeCapSec();
  const capLevel = Math.floor(Math.log2(cap / incSec)) + 2;
  return level > capLevel ? cap : incSec * Math.pow(2, level - 2);
}
function fmtTimeLeft(ms: number): string {
  if (ms <= 0) return '0м';
  const totalMin = Math.ceil(ms / 60000);
  const h = Math.floor(totalMin / 60), m = totalMin % 60;
  return h > 0 ? `${h}ч ${m}м` : `${m}м`;
}
function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if ((ctx as any).roundRect) (ctx as any).roundRect(x, y, w, h, rr);
  else ctx.rect(x, y, w, h);
}

// какой спрайт игра подставляет вместо здания на время стройки — сверено с бандлом
// (setLevelUpTimeout: setAsset(aF()|lF()|i_e()) при isUnderConstruction). Не "картинка на каждое
// здание своя" — на самом деле всего 3 общих спрайта: обычный, увеличенный (для высоких зданий из
// списка ниже) и "фундамент" (только для нескольких построек столицы).
const CITY_TALL_CONSTRUCTION_IDS = new Set([
  'RES_seaside_condominiums.png', 'RES_celestial_spire.png', 'RES_crystal_aurora.png', 'RES_nova_nexus.png',
  'RES_skyscraper.png', 'RES_utopia_megacomplex.png', 'RES_crystal_aurora_1_star.png', 'RES_crystal_aurora_2_star.png',
  'RES_crystal_aurora_3_star.png', 'RES_nova_nexus_1_star.png', 'RES_nova_nexus_2_star.png', 'RES_nova_nexus_3_star.png',
  'COM_grand_arcanum.png', 'COM_empyrean_exchange.png', 'COM_casino_resort.png', 'COM_grand_arcanum_1_star.png',
  'COM_grand_arcanum_2_star.png', 'COM_grand_arcanum_3_star.png',
]);
const CAPITAL_FOUNDATION_IDS = new Set([
  'CAP_BEN_treasury_hall.png', 'CAP_BEN_commerce_hall.png', 'CAP_BEN_prosperity_tower.png',
  'CAP_BEN_resource_barn.png', 'CAP_BEN_clock_tower.png', 'CAP_BEN_trade_center.png',
]);
const CAPITAL_TALL_CONSTRUCTION_IDS = new Set(['CAP_COM_finance_center.png', 'CAP_guild_headquarters.png']);

export function constructionSpriteId(id: string, type: 'city' | 'capital'): string {
  if (type === 'capital') {
    if (CAPITAL_FOUNDATION_IDS.has(id)) return 'CAP_level0.png';
    if (CAPITAL_TALL_CONSTRUCTION_IDS.has(id)) return 'construction2.png';
    return 'construction.png';
  }
  if (/^(RES_(lantern_quarter|spectrum_towers|daybreak_ring)|COM_(neon_bazaar|photon_loom|mirage_exchange)|SER_grand_prism)\.png$/.test(id)) return /lantern_quarter|neon_bazaar/.test(id) ? 'd2/D2_construction.png' : 'd2/D2_construction_tall.png';
  if (/^(RES_(rootweave|bough_towers|worldtree)|COM_(bloom_market|amber_vault|eden_consortium)|SER_heartwood)\.png$/.test(id)) return /rootweave|bloom_market/.test(id) ? 'd1/D1_construction.png' : 'd1/D1_construction_tall.png';
  return CITY_TALL_CONSTRUCTION_IDS.has(id) ? 'construction2.png' : 'construction.png';
}

export type CityActionMode = 'view' | 'upgrade' | 'queue' | 'build' | 'move' | 'demolish' | 'reconstruct' | 'renovate' | 'boosters' | 'log' | 'forecast' | 'skip';

// режимы, где здания, недоступные для действия (не входят в validSet), затеняются на карте —
// видны только реально подходящие кандидаты (сверено с "Реконструкция"/"Реновация", теперь и
// "Улучшение"/"План" по тому же принципу)
const DIM_INAPPLICABLE_MODES = new Set<CityActionMode>(['reconstruct', 'renovate', 'queue', 'upgrade', 'skip']);

interface Props {
  district?: CityDistrict;
  buildings: MapBuilding[];
  type: 'city' | 'capital';
  // идентификатор конкретной карты (имя аккаунта у города / guild_title у столицы) — нужен, чтобы
  // отличить "переключились на другую карту" (тогда зум/пан сбрасываем и центрируем заново) от
  // "пришло живое обновление данных этой же карты" (SSE после завершения стройки и т.п. — зум/пан
  // должны остаться как есть, см. baseline-баг: зум сбрасывался при каждом обновлении)
  mapKey: string;
  mode: CityActionMode;
  validSet: Set<string>;   // "x_y" — клетки, кликабельные в текущем режиме
  pickedSet: Set<string>;  // "x_y" — уже выбранные в текущем действии (устойчивая подсветка)
  targets: CityStrategyTarget[]; // цели улучшений (личный план) — для бейджа "12-25"
  queue: CityStrategyQueueItem[]; // ручная приоритетная очередь — для бейджа "Q1 12"
  // общий план по семействам (точный id здания, см. resolveEffectiveTargets/resolveEffectiveCapitalTargets
  // на бэкенде) — используется бейджем ТОЛЬКО если для клетки нет личной цели, тот же приоритет,
  // что применяет реальный бот: очередь → личный план → общий план
  globalPlan: GlobalUpgradeRule[];
  catalog: BuildingDef[]; // каталог зданий — для construction_increment (прогресс-бар стройки)
  onPick: (gx: number, gy: number) => void;
  // закрытые секции карты (только у города, см. config/city_sections.json) — sections: статический
  // каталог, unlockedSections: что уже открыто у ЭТОГО аккаунта (прямо из /progress/, см. progress.js).
  // Клик по клетке закрытой секции ВСЕГДА (в любом режиме, включая "Просмотр") запускает
  // onUnlockCell вместо обычного onPick — сама секция ещё не является полем боя для build/upgrade.
  sections?: MapSection[];
  unlockedSections?: string[];
  onUnlockCell?: (sectionId: string) => void;
  // "x_y" — клетки, которые нужно выделить поверх затемнения (наведение на строку «Плана»). Неподвижный
  // слой при этом не перерисовывается: сверху плавно проявляется полупрозрачная пелена цвета фона,
  // а выделенные клетки дорисовываются над ней на отдельном canvas — без мигания кусков карты
  focusSet?: Set<string> | null;
  // смена суток (только город — у столицы ночной разметки нет): по часам устройства, всегда день или
  // всегда ночь. По умолчанию — день, карта рисуется как раньше
  dayNight?: DayNightMode;
  // зум наружу дальше самого мелкого масштаба — уход на общую карту всех городов (pages/CityWorld.tsx)
  onZoomOut?: () => void;
  // ── карта всех городов (pages/CityWorld.tsx): все входы — в общих координатах сетки ──
  world?: WorldLayout;
  minScale?: number;
  camera?: MapCamera | null;            // поставить клетку в центр экрана с шириной клетки tile (новый key — новый наезд)
  onCameraCancel?: () => void;         // ручной ввод прервал программный наезд
  loadTimeoutMs?: number;              // предел ожидания атласов перед показом частичной карты
  externalLoader?: boolean;           // страница накрывает карту своим стартовым лоадером
  onLoadState?: (state: MapLoadState | null) => void; // null — первый видимый кадр уже отрисован
  onView?: (v: MapView) => void;        // центр экрана в клетках сетки и ширина клетки, после каждого сдвига
  fills?: CellFill[];                   // заливка клеток поверх карты
  regions?: RegionFill[];               // заливка квадратов span×span клеток (город целиком)
  onTap?: (gx: number, gy: number) => void;   // клик, который не стал действием (Просмотр и клетки вне validSet)
  onHoverCell?: (gx: number | null, gy: number | null) => void;
}

// Бейдж: текущий уровень, уровень после ручной очереди и более высокая эффективная цель.
// Индексы собираются один раз, а не поиском по общим очередям/планам для каждого здания мира.
// Первый личный target важнее первого общего правила по точному id — как прежние find().
function buildMapLabels(buildings: MapBuilding[], type: 'city' | 'capital', queue: CityStrategyQueueItem[], targets: CityStrategyTarget[], globalPlan: GlobalUpgradeRule[]): Map<string, string | null> {
  const queued = new Map<string, number>(), personal = new Map<string, CityStrategyTarget>(), global = new Map<string, GlobalUpgradeRule>();
  for (const q of queue) { const k = `${q.x}_${q.y}`; queued.set(k, (queued.get(k) ?? 0) + 1); }
  for (const t of targets) { const k = `${t.x}_${t.y}`; if (!personal.has(k)) personal.set(k, t); }
  for (const g of globalPlan) if (!global.has(g.family_id)) global.set(g.family_id, g);
  const labels = new Map<string, string | null>();
  for (const b of buildings) {
    const k = `${b.x}_${b.y}`;
    if (!b.level) { labels.set(k, null); continue; }
    const upgradable = type === 'capital' ? (b as any).is_upgradable === true : !b.id.startsWith('SPE_');
    if (!upgradable) { labels.set(k, null); continue; }
    const levels = [b.level], count = queued.get(k) ?? 0;
    if (count > 0) levels.push(b.level + count);
    const target = personal.get(k)?.target_level ?? global.get(b.id)?.target_level;
    if (target && target > levels[levels.length - 1]) levels.push(target);
    labels.set(k, levels.join('-'));
  }
  return labels;
}
function sameMapLabels(a: Map<string, string | null>, b: Map<string, string | null>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of b) if (!a.has(k) || a.get(k) !== v) return false;
  return true;
}

// сколько карта ждёт ночной набор спрайтов, прежде чем рисовать без него
const NIGHT_HOLD_MAX_MS = 4000;
// как часто сверяться с часами: свет в окнах и ступень суток
const NIGHT_TICK_MS = 20000;
// дольше карта загрузку не ждёт: показывается как есть, недостающее дорисуется само
const LOAD_MAX_MS = 60000;

export interface MapLoadState { pct: number; text: string }

// Лоадер поверх карты, пока она не загружена целиком. Ход загрузки опрашивает сам (tick), чтобы
// частые обновления шкалы не перерисовывали всю карту; tick вернул null — карта готова, лоадер гаснет.
function MapLoadOverlay({ tick, runKey, onState, external = false }: { tick: () => MapLoadState | null; runKey: string; onState?: (state: MapLoadState | null) => void; external?: boolean }) {
  const stateCallback = useRef(onState); stateCallback.current = onState;
  const [p, setP] = useState<MapLoadState | null>(() => tick());
  useEffect(() => {
    const step = () => {
      const n = tick();
      stateCallback.current?.(n);
      setP(prev => (prev && n && prev.pct === n.pct && prev.text === n.text ? prev : n));
      return n;
    };
    if (!step()) return undefined;
    const id = setInterval(() => { if (!step()) clearInterval(id); }, 100);
    return () => clearInterval(id);
  }, [tick, runKey]);
  return (
    <Box sx={{
      position: 'absolute', inset: 0, zIndex: 2, bg: 'canvas.default', display: external ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center',
      opacity: p ? 1 : 0, pointerEvents: p ? 'auto' : 'none', transition: 'opacity 200ms ease',
    }}>
      <MapLoader pct={p?.pct ?? 1} text={p?.text ?? ''} />
    </Box>
  );
}

export function CityActionsCanvas({ district = 'main', buildings, type, mapKey, mode, validSet, pickedSet, targets, queue, globalPlan, catalog, onPick, sections, unlockedSections, onUnlockCell, focusSet, dayNight = 'day', onZoomOut, world, minScale, camera, onView, onLoadState, externalLoader, loadTimeoutMs = LOAD_MAX_MS, onCameraCancel, fills, regions, onTap, onHoverCell }: Props) {
  const onZoomOutRef = useRef(onZoomOut);
  onZoomOutRef.current = onZoomOut;
  const cb = useRef({ onView, onTap, onHoverCell, onCameraCancel });
  cb.current = { onView, onTap, onHoverCell, onCameraCancel };
  const MIN = minScale ?? MIN_SCALE;
  const minRef = useRef(MIN);
  minRef.current = MIN;
  // "x_y" клетки закрытой секции → id секции — только город, только пока секция не в unlockedSections
  const lockedCells = useMemo(() => {
    const m = new Map<string, string>();
    // unlockedSections не передали (снимок ещё без этих данных) — замков не рисуем вовсе,
    // иначе весь город выглядит запертым
    if (world) return world.lockedCells;
    if (type !== 'city' || !sections?.length || !unlockedSections) return m;
    const unlocked = new Set(unlockedSections);
    for (const sec of sections) {
      if (unlocked.has(sec.id)) continue;
      for (const c of sec.coordinates) m.set(`${c.x}_${c.y}`, sec.id);
    }
    return m;
  }, [type, sections, unlockedSections, world]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const energyCanvasRef = useRef<HTMLCanvasElement>(null);
  const layersRef = useRef<HTMLDivElement>(null);
  const fpsRef = useRef<HTMLCanvasElement>(null);
  const focusWrapRef = useRef<HTMLDivElement>(null);
  const focusCanvasRef = useRef<HTMLCanvasElement>(null);
  const focusVeilRef = useRef<HTMLDivElement>(null);
  const fpsCtl = useRef<FpsCounter | null>(null);
  // какую карту (тип+ключ) уже центрировали — сбрасывается только при реальном переключении карты,
  // не при каждом обновлении данных той же карты (см. Props.mapKey)
  const centeredForRef = useRef<string | null>(null);

  const state = useRef({
    spriteMap: (spriteMapCache || {}) as Record<string, { pngUrl: string; frame: { x: number; y: number; w: number; h: number } }>,
    dpr: 1,
    // слой неподвижной карты: draw-list в порядке художника, версия содержимого (любая смена зданий/
    // режима/спрайтов увеличивает ver — куски старой версии ещё рисуются, пока не перерисованы),
    // кэш кусков (Map в порядке последнего использования — LRU) и пул освободившихся canvas
    drawList: [] as DrawItem[],
    listDirty: true,
    world: { x0: 0, y0: 0, x1: 0, y1: 0 },
    ver: 1,
    nextEndMs: Infinity,
    // здания, которые сейчас строятся (живой слой рисует только их — не перебирать все здания карты в кадре)
    underway: [] as MapBuilding[],
    layerR: 0,
    chunks: new Map<string, Chunk>(),
    // контейнеры кусков по масштабу: текущий (layerR) и, пока он не дорисован, прежний
    layers: new Map<number, HTMLDivElement>(),
    // на живом слое сейчас что-то нарисовано — его нужно перерисовать (или очистить) при сдвиге
    overlayUsed: false,
    zoomTimer: null as ReturnType<typeof setTimeout> | null,
    // подписи бейджей — пересчёт только при смене зданий/целей/очереди/плана
    labels: new Map<string, string | null>(),
    labelsDirty: true,
    roadMap: ROAD_MAP[type],
    bmap: {} as Record<string, MapBuilding>,
    x0: 0, y0: 0, cols: 0, rows: 0,
    coords: new Set<string>(COORDS[type].map(c => `${c.x}_${c.y}`)),
    // тот же набор клеток карты, что coords выше, но в исходном {x,y} виде — нужен computeBounds,
    // чтобы граница карты всегда охватывала ВСЮ сетку (лес/дороги), а не только клетки с постройками.
    // Статический импорт (см. COORDS выше) — доступен сразу, без fetch, поэтому границы можно
    // посчитать уже на первом рендере, без промежуточного "обрезанного" кадра.
    coordsList: COORDS[type],
    lockedCells: new Map<string, string>(),
    ox: 0, oy: 0, scale: 1,
    needsCenter: true,
    rafId: null as number | null,
    liveTimer: null as ReturnType<typeof setTimeout> | null,
    dragging: false, dx: 0, dy: 0,
    // Совместимые mouse-события после touch не должны повторно выбирать клетку.
    ignoreMouseUntil: 0,
    hoverTile: null as { col: number; row: number; gx: number; gy: number } | null,
    // отдельный, ВСЕГДА активный hover (не зависит от режима/validSet, в отличие от hoverTile выше,
    // который используется только кистью выбора) — нужен только чтобы при наведении на строящееся
    // здание подменить текст бейджа на оставшееся время
    badgeHoverGx: null as number | null,
    badgeHoverGy: null as number | null,
    selStart: null as { col: number; row: number; gx: number; gy: number } | null,
    selCur: null as { col: number; row: number; gx: number; gy: number } | null,
    selDragging: false,
    // pinch-to-zoom + двупальцевый пан (тачскрин) — расстояние/средняя точка между двумя пальцами с
    // прошлого touchmove, чтобы считать приращения покадрово (как у колеса мыши, только источник —
    // не delta, а изменение dist/mid между кадрами)
    pinchDist: null as number | null,
    pinchOut: 1, // насколько ещё сжали пальцы, упёршись в самый мелкий масштаб

    pinchMidX: null as number | null,
    pinchMidY: null as number | null,
    mode: 'view' as CityActionMode,
    validSet: new Set<string>(),
    pickedSet: new Set<string>(),
    targets: [] as CityStrategyTarget[],
    queue: [] as CityStrategyQueueItem[],
    globalPlan: [] as GlobalUpgradeRule[],
    blist: [] as MapBuilding[],
    type: 'city' as 'city' | 'capital',
    catalog: [] as BuildingDef[],
    // выделение поверх пелены: пока пелена гаснет, рисуется последнее непустое выделение
    focusShown: null as Set<string> | null,
    // смена суток: nightOn — режим не «всегда день» и это город; ph — ступень, под которую перекрашены
    // спрайты (null — день, карта рисуется как раньше); lit — горящие группы квартир по клеткам;
    // itemBox — мировой bbox здания (какие куски перерисовать, когда в нём зажглось или погасло окно);
    // dirty — такие куски, они перерисовываются, только пока карту не тянут; lampGlows — пятна света
    // фонарей на земле; nightHold — карта ждёт ночной набор и пока не рисует новые куски
    nightOn: false,
    // небо за картой (mapSky.ts): средний цвет — фон до загрузки облаков и пелена; острова — их тени
    sky: skyAvg(null),
    skyIslands: [] as SkyIsland[],
    dayNight: 'day' as DayNightMode,
    ph: null as Phase | null,
    lit: new Map<string, number>(),
    itemBox: new Map<string, { x0: number; y0: number; x1: number; y1: number }>(),
    dirty: new Set<string>(),
    lampGlows: [] as { x: number; y: number }[],
    spill: [] as { x: number; y: number; key: string }[], // клетки зданий: отсвет окон на площадку
    roadCells: [] as { x: number; y: number }[],
    nightHold: false,
    nightHoldTimer: null as ReturnType<typeof setTimeout> | null,
    // загрузка карты: пока loading, куски не рисуются (поверх — лоадер); loadReady — всё нужное готово,
    // следующий кадр рисует все видимые куски разом и снимает loading. wantKeys — все спрайты карты
    // (id, ширина нарезки, атлас) из последней сборки draw-list
    loadKey: '',
    layerMapKey: '',
    loading: true,
    loadReady: false,
    loadStart: 0,
    loadPct: 0,
    spriteMapState: (spriteMapCache ? 'ready' : 'loading') as 'loading' | 'ready' | 'failed',
    wantKeys: [] as { id: string; tw: number; url: string }[],
    // карта всех городов
    cityAt: null as ((gx: number, gy: number) => number) | null,
    regions: [] as { gx: number; gy: number; span: number; hidden?: boolean }[],
    cityParts: [] as any[],
    fullList: true,
    underForest: new Set<string>(),
    underForestFor: null as unknown,
    underForestNight: false,
    cityBox: new Map<number, { x0: number; y0: number; x1: number; y1: number }>(),
    coarseImg: new Map<number, { el: HTMLCanvasElement; ver: number }>(),
    coarseDirty: new Set<number>(),
    camKey: -1,
    // инерция пана как в игре (плагин decelerate из pixi-viewport): pan — последние положения карты
    // при протяжке, inertia — скорость в px/мс после отпускания и время с отпускания
    pan: [] as { x: number; y: number; t: number }[],
    inertia: null as { vx: number; vy: number; since: number; last: number } | null,
    anim: null as { from: { cx: number; cy: number; tile: number }; to: { cx: number; cy: number; tile: number }; t0: number } | null,
    lastView: '',
    lastCenter: null as { cx: number; cy: number; tile: number } | null,
    fillPaths: [] as { fill: string; stroke?: string; path: Path2D }[],
    regionPaths: [] as { fill: string; path: Path2D }[],
    district,
    groundSprite: 'empty.png',
    hoverGx: null as number | null, hoverGy: null as number | null,
  });
  state.current.district = district;
  state.current.groundSprite = district === 'd2' ? 'd2/D2_empty.png' : district === 'd1' ? 'd1/D1_empty.png' : 'empty.png';
  state.current.mode = mode;
  state.current.validSet = validSet;
  state.current.lockedCells = lockedCells;
  state.current.pickedSet = pickedSet;
  state.current.targets = targets;
  state.current.queue = queue;
  state.current.globalPlan = globalPlan;
  state.current.catalog = catalog;
  // ВАЖНО: buildings/type тоже зеркалятся в ref, не только читаются из пропа напрямую — redraw()
  // вызывается через requestRedraw (useCallback с пустыми deps, замороженный на первом рендере),
  // поэтому любая переменная, читаемая внутри redraw() напрямую из замыкания (а не из state.current),
  // навсегда остаётся значением ПЕРВОГО рендера. Раньше badge-проход читал buildings из замыкания —
  // после переноса/сноса здания бейдж продолжал рисоваться на старом месте, хотя тайл/спрайт (через
  // s.bmap, уже реф) обновлялся верно. Тот же паттерн уже эталонно применён в MapEditor.tsx, где
  // здания вообще хранятся только в реф-поле, а не как проп.
  state.current.blist = buildings;
  const worldRef = useRef(world); worldRef.current = world;
  state.current.cityAt = world?.cityAt ?? null;
  state.current.regions = world?.regions ?? [];
  const camRef = useRef(camera);
  camRef.current = camera;
  state.current.type = type;
  // другая карта — снова ждём её полной загрузки под лоадером
  const loadKey = `${type}:${mapKey}`;
  if (state.current.loadKey !== loadKey) {
    Object.assign(state.current, { loadKey, loading: true, loadReady: false, loadStart: performance.now(), loadPct: 0 });
  }

  const requestRedraw = useCallback(() => {
    const s = state.current;
    if (s.rafId) return;
    s.rafId = requestAnimationFrame(() => { s.rafId = null; redraw(); });
  }, []);

  // Команда камеры должна заказать кадр сама: без этого неподвижная карта ждала
  // очередного секундного тика стройки, поэтому задержка клика зависела от момента нажатия.
  useEffect(() => { requestRedraw(); }, [camera, requestRedraw]);

  function isoToScreen(col: number, row: number) {
    const { rows } = state.current;
    return { x: (col - row + (rows - 1)) * TW / 2, y: (col + row) * TH / 2 };
  }

  function screenToGrid(cx: number, cy: number) {
    const s = state.current;
    const wx = (cx - s.ox) / s.scale, wy = (cy - s.oy) / s.scale;
    const a = wx * 2 / TW - s.rows;
    const b = wy * 2 / TH - 1;
    const col = Math.round((a + b) / 2);
    const row = Math.round((b - a) / 2);
    return { col, row, gx: s.x0 + col, gy: s.y0 + row };
  }

  function computeBounds(blds: MapBuilding[], coordsList: { x: number; y: number }[]) {
    let xMin = 999, xMax = -999, yMin = 999, yMax = -999;
    const src = [...blds, ...coordsList];
    for (const b of src) {
      const x = +b.x, y = +b.y;
      if (x < xMin) xMin = x; if (x > xMax) xMax = x;
      if (y < yMin) yMin = y; if (y > yMax) yMax = y;
    }
    if (!src.length) { xMin = 0; xMax = 10; yMin = 0; yMax = 10; }
    const pad = 3;
    const s = state.current;
    s.x0 = xMin - pad; s.y0 = yMin - pad;
    s.cols = xMax + pad - s.x0 + 1; s.rows = yMax + pad - s.y0 + 1;
  }

  function rebuildBmap() {
    const s = state.current;
    s.bmap = {};
    for (const b of buildings) s.bmap[`${b.x}_${b.y}`] = b;
  }

  function centerOnBuildings() {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    const s = state.current;
    // (cols+rows-2)*TW/2 — расстояние между угловыми точками ромба сетки, но каждый тайл рисуется
    // шириной TW (см. drawTile), поэтому реальный пиксельный охват карты на один TW/TH больше —
    // без этого центр съезжал влево на TW/2, из-за чего слева и справа было по-разному пусто
    const totalW = (s.cols + s.rows - 2) * TW / 2 + TW;
    const totalH = (s.cols + s.rows - 2) * TH / 2 + TH;
    s.scale = Math.max(minRef.current, Math.min(MAX_SCALE, Math.min(W / totalW, H / totalH) * 0.88));
    s.ox = W / 2 - totalW / 2 * s.scale;
    s.oy = H / 2 - totalH / 2 * s.scale;
  }

  // центр экрана в клетках сетки (дробных) и ширина клетки на экране
  function viewCenter(W: number, H: number) {
    const s = state.current;
    const wx = (W / 2 - s.ox) / s.scale, wy = (H / 2 - s.oy) / s.scale;
    const a = (wx - TW / 2) * 2 / TW - (s.rows - 1), b = (wy - TH / 2) * 2 / TH;
    return { cx: s.x0 + (a + b) / 2, cy: s.y0 + (b - a) / 2, tile: TW * s.scale };
  }
  // поставить клетку (cx,cy) сетки в центр экрана с шириной клетки tile
  function lookAt(cx: number, cy: number, tile: number, W: number, H: number) {
    const s = state.current;
    s.scale = Math.max(minRef.current, Math.min(MAX_SCALE, tile / TW));
    const col = cx - s.x0, row = cy - s.y0;
    const X = (col - row + (s.rows - 1)) * TW / 2 + TW / 2, Y = (col + row) * TH / 2 + TH / 2;
    s.ox = W / 2 - X * s.scale;
    s.oy = H / 2 - Y * s.scale;
  }

  function clampPan() {
    const wrap = wrapRef.current; if (!wrap) return;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    const s = state.current;
    const mapW = (s.cols + s.rows - 1) * TW / 2 * s.scale;
    const mapH = (s.cols + s.rows - 1) * TH / 2 * s.scale;
    const m = 120;
    s.ox = Math.min(s.ox, W - m); s.ox = Math.max(s.ox, m - mapW);
    s.oy = Math.min(s.oy, H - m); s.oy = Math.max(s.oy, m - mapH);
  }

  // Инерция — точная копия decelerate из pixi-viewport, которым карта игры двигается с параметрами
  // по умолчанию (friction 0.98 за кадр в 16 мс, minSpeed 0.01 px/мс): скорость берётся по самой старой
  // точке протяжки за последние 100 мс, затем гаснет по экспоненте; путь за кадр — интеграл скорости,
  // поэтому от частоты кадров не зависит
  function panSample() {
    const s = state.current;
    s.pan.push({ x: s.ox, y: s.oy, t: performance.now() });
    if (s.pan.length > 60) s.pan.splice(0, 30);
  }
  function startInertia() {
    const s = state.current, now = performance.now();
    const p = s.pan.find(q => q.t >= now - 100);
    s.pan = [];
    if (!p || now - p.t <= 0) return;
    const vx = (s.ox - p.x) / (now - p.t), vy = (s.oy - p.y) / (now - p.t);
    if (Math.abs(vx) < INERTIA_MIN && Math.abs(vy) < INERTIA_MIN) return;
    s.inertia = { vx, vy, since: 0, last: now };
    requestRedraw();
  }
  function stepInertia() {
    const s = state.current, it = s.inertia; if (!it) return;
    const now = performance.now(), dt = Math.min(now - it.last, 100);
    it.last = now;
    const f = INERTIA_FRICTION, ln = Math.log(f), k = Math.pow(f, (it.since + dt) / 16) - Math.pow(f, it.since / 16);
    const ox = s.ox + it.vx * 16 / ln * k, oy = s.oy + it.vy * 16 / ln * k;
    s.ox = ox; s.oy = oy;
    clampPan();
    // упёрлись в край — по этой оси дальше не катимся
    if (s.ox !== ox) it.vx = 0;
    if (s.oy !== oy) it.vy = 0;
    it.vx *= Math.pow(f, dt / 16); it.vy *= Math.pow(f, dt / 16);
    it.since += dt;
    if (Math.abs(it.vx) < INERTIA_MIN && Math.abs(it.vy) < INERTIA_MIN) s.inertia = null;
    else requestRedraw();
  }

  // ширина спрайта под максимальный зум этого экрана: на MAX_SCALE пиксель спрайта = пиксель экрана
  function spriteTargetW(drawW: number): number {
    return Math.ceil(drawW * MAX_SCALE * deviceDpr());
  }

  // рисует подготовленный спрайт (см. mapSprites.ts); false — ещё не готов, нужна заглушка
  function drawSprite(ctx: CanvasRenderingContext2D, id: string, drawW: number, r: number, dx: number, dy: number, dw: number, dh: number): boolean {
    const s = state.current;
    const info = s.spriteMap[id];
    if (!info) return false;
    const tw = spriteTargetW(drawW);
    if (s.ph) {
      // ночью — только перекрашенный под ступень суток; пока его нет, заглушка, как у неготового спрайта
      const g = gradedSprite(id, tw);
      if (!g) { wantGraded(id, tw); if (!getPreparedSprite(id, tw)) requestSprite(id, info, tw); return false; }
      ctx.drawImage(pickMip(g, dw * r), dx, dy, dw, dh);
      return true;
    }
    const sp = getPreparedSprite(id, tw);
    if (!sp) { requestSprite(id, info, tw); return false; }
    ctx.drawImage(pickMip(sp, dw * r), dx, dy, dw, dh);
    return true;
  }

  // draw-list неподвижного слоя: те же три вида клеток и тот же порядок художника (по диагоналям),
  // что раньше рисовались прямо в кадре. У каждого элемента — мировой bbox, по нему кусок берёт
  // только пересекающиеся с ним клетки.
  // одна часть draw-list: весь город или вся карта. Карта всех городов собирает список по городам и
  // пересобирает только изменившиеся (клик в одном городе не трогает остальные шестьдесят)
  interface Part {
    sig: string; items: DrawItem[]; want: [string, number][]; itemBox: Map<string, { x0: number; y0: number; x1: number; y1: number }>;
    lampGlows: { x: number; y: number }[]; spill: { x: number; y: number; key: string }[]; roadCells: { x: number; y: number }[]; nextEnd: number;
    box: { x0: number; y0: number; x1: number; y1: number } | null;
    cullBox?: { x0: number; y0: number; x1: number; y1: number } | null;
  }
  const newPart = (sig: string): Part => ({ sig, items: [], want: [], itemBox: new Map(), lampGlows: [], spill: [], roadCells: [], nextEnd: Infinity, box: null });

  function buildDrawList() {
    const s = state.current, world = worldRef.current;
    const nowMs = Date.now();
    // клетки под большими деревьями леса — фонарей там нет. Спрайт 2×2 стоит низом на клетке x+1,y
    // (см. env.big ниже), то есть занимает x..x+1 и y-1..y; дорога рядом с лесом сюда не попадает
    if (s.underForestFor !== s.roadMap || s.underForestNight !== s.nightOn) {
      s.underForestFor = s.roadMap; s.underForestNight = s.nightOn;
      s.underForest = new Set<string>();
      if (s.nightOn) for (const [k, v] of Object.entries(s.roadMap)) {
        if (!v.big) continue;
        const i = k.indexOf('_'), x = +k.slice(0, i), y = +k.slice(i + 1);
        for (const [ax, ay] of [[0, 0], [1, 0], [0, -1], [1, -1]]) s.underForest.add(`${x + ax}_${y + ay}`);
      }
    }
    const underForest = s.underForest;
    const emitIsland = (P: Part, gx: number, gy: number, c?: number) => {
      if (s.type !== 'city') return;
      if (world?.kind === 'long-night') {
        const origin=isoToScreen(gx+5-s.x0,gy+5-s.y0);
        const x=origin.x+TW/2-1992.5*TW/376, y=origin.y+TH/2-1328*TH/217.08;
        const w=3985*TW/376, h=2789*TH/217.08;
        for(const id of ['ln_ground_0','ln_ground_1']){
          P.want.push([id,w]);
          P.items.push({x0:x,y0:y,x1:x+w,y1:y+h,c,z:0,draw:(ctx,r)=>{drawSprite(ctx,id,w,r,x,y,w,h)}});
        }
        return;
      }
      const origin = isoToScreen(gx - s.x0, gy - s.y0);
      for (const box of (s.district === 'd2' ? d2IslandRects : s.district === 'd1' ? d1IslandRects : mainIslandRects)(origin.x, origin.y, TW, TH)) {
        const w = box.x1 - box.x0, h = box.y1 - box.y0;
        P.want.push([box.id, w]);
        P.items.push({ ...box, c, z: 0, draw: (ctx, r) => {
          const clip = islandClipRect(box.core, ctx.getTransform());
          ctx.save(); ctx.beginPath(); ctx.rect(clip.x0, clip.y0, clip.x1 - clip.x0, clip.y1 - clip.y0); ctx.clip();
          drawSprite(ctx, box.id, w, r, box.x0, box.y0, w, h);
          ctx.restore();
        } });
      }
    };
    const emit = (P: Part, col: number, row: number, c?: number) => {
      const items = P.items, want = P.want, first = items.length;
      const gx = s.x0 + col, gy = s.y0 + row;
      const { x: sx, y: sy } = isoToScreen(col, row);
      const b = s.bmap[`${gx}_${gy}`];
      const valid = s.coords.size === 0 || s.coords.has(`${gx}_${gy}`);
      const lockedSectionId = s.lockedCells.get(`${gx}_${gy}`);
      // Подсветка клетки приходит из состояния игры и лежит под постройками.
      if (world?.kind === 'long-night' && world.litCells?.has(`${gx}_${gy}`)) {
        items.push({x0:sx,y0:sy,x1:sx+TW,y1:sy+TH,z:0,draw:ctx=>{ctx.save();ctx.shadowColor='rgba(255,220,140,.65)';ctx.shadowBlur=TW*.12;drawTile(ctx,sx,sy,'rgba(255,245,219,.96)','rgba(157,157,150,.7)');ctx.restore()}});
      }
      if (lockedSectionId) {
        // закрытая секция — тёмный тайл с замком вместо обычной травы/построек (там их и не может
        // быть, пока секция не открыта); клик по клетке ловится отдельно, см. onMouseUp/onTouchEnd
        items.push({ x0: sx, y0: sy, x1: sx + TW, y1: sy + TH, z: 0, draw: ctx => drawTile(ctx, sx, sy, 'rgba(8,8,12,.62)', 'rgba(255,255,255,.15)', '🔒') });
      } else if (b) {
        const cat = buildingCat(b.id);
        const cc = MAP_CAT_COLORS[cat] || { fill: 'rgba(100,100,100,.3)', stroke: 'rgba(150,150,150,.6)' };
        // здание в процессе стройки/улучшения — игра подменяет тайл на один из общих спрайтов
        // стройки (не рисует своё готовое здание), см. constructionSpriteId — сверено с бандлом
        const endMs = b.end ? new Date(b.end).getTime() : 0;
        const underConstruction = endMs > nowMs;
        if (underConstruction && endMs < P.nextEnd) P.nextEnd = endMs;
        const spriteId = underConstruction ? constructionSpriteId(b.id, s.type) : b.id;
        const sp = s.spriteMap[spriteId];
        // в режимах "Реконструкция"/"Реновация"/"Улучшение"/"План" прячем (сильно затемняем) здания,
        // к которым действие неприменимо — так на карте видны только реально подходящие кандидаты,
        // не нужно самому вычислять required_lvl/is_reconstructible/занятость стройкой на глаз
        const hideAsInapplicable = DIM_INAPPLICABLE_MODES.has(s.mode) && !s.validSet.has(`${gx}_${gy}`);
        // В атласе построек события meta.scale=1.5: 565 пикселей исходника дают
        // 565/1.5 игровых единиц. У пруда отдельный атлас с meta.scale=1.
        const RS = 1.025;
        const dw = world?.kind === 'long-night'
          ? TW * (spriteId.startsWith('ln_pond_') ? 753 / 376.5 : 565 / 1.5 / 376.5)
          : TW * RS;
        const dh = sp ? sp.frame.h * dw / 753 : TH;
        const pondShift = spriteId === 'ln_pond_x' ? TW/4 : spriteId === 'ln_pond_y' ? -TW/4 : 0;
        const dx = sx - (dw - TW) / 2 + pondShift, dy = sy + TH - dh + (pondShift ? TH/4 : 0);
        want.push([spriteId, dw]);
        const key = `${gx}_${gy}`;
        // Ночные окна и огни острова — отдельный прозрачный слой поверх тонированного здания.
        const treeLight = spriteId.match(/^ln_great_tree_lit_([0-3])$/);
        const suffix = spriteId === 'ln_lantern' ? '__Glow' : spriteId === 'ln_bakery' || spriteId === 'ln_decor_campfire' || spriteId === 'ln_decor_snowlight' ? '__Fire' : spriteId === 'ln_decor_fir' ? '__Lights' :
          spriteId === 'ln_b_rink' || spriteId === 'ln_b_bandstand' ? '__Lights' : '__Windows';
        const eventLight = world?.kind === 'long-night' && (treeLight || spriteId === 'ln_lantern' || world.litCells?.has(key))
          ? (treeLight ? `ln_great_tree_glow_${treeLight[1]}` : `${spriteId}${suffix}`) : '';
        if (s.nightOn && eventLight && s.spriteMap[eventLight]) want.push([eventLight, dw]);
        const box = { x0: Math.min(sx, dx), y0: Math.min(sy, dy), x1: Math.max(sx + TW, dx + dw), y1: sy + TH };
        if (!underConstruction) P.itemBox.set(key, box);
        // ночью площадка вырезана из спрайта здания (см. padMask в mapNight.ts): под здание кладётся
        // пустая клетка-мостовая, и свет фонарей и окон ложится на неё так же, как на дорогу
        const empSp = s.spriteMap[s.groundSprite];
        if (ROAD_LIGHTS && s.nightOn && s.type === 'city' && empSp) {
          const gh = empSp.frame.h * TW / 753 * RS, gy = sy + TH - gh;
          want.push([s.groundSprite, dw]);
          items.push({ x0: dx, y0: gy, x1: dx + dw, y1: gy + gh, z: 0, draw: (ctx, r) => { drawSprite(ctx, s.groundSprite, dw, r, dx, gy, dw, gh); } });
          P.roadCells.push({ x: sx, y: sy });
          if (!underConstruction) P.spill.push({ x: sx + TW / 2, y: sy + TH * 0.72, key });
        }
        items.push({ ...box, draw: (ctx, r) => {
          if (hideAsInapplicable) ctx.globalAlpha = 0.12;
          const ok = drawSprite(ctx, spriteId, dw, r, dx, dy, dw, dh);
          if (!ok) drawTile(ctx, sx, sy, cc.fill, cc.stroke, buildingLabel(b.id));
          if (hideAsInapplicable) ctx.globalAlpha = 1;
          // ночью — горящие окна и подсветка поверх перекрашенного спрайта
          else if (ok && s.ph && !underConstruction) {
            drawBuildingLights(ctx, s.ph, spriteId, s.lit.get(key) ?? 0, spriteTargetW(dw), r, dx, dy, dw, dh);
            if (eventLight && s.ph.lamps > 0) {
              const glow = getPreparedSprite(eventLight, spriteTargetW(dw));
              if (glow) { ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = s.ph.lamps; ctx.drawImage(pickMip(glow, dw * r), dx, dy, dw, dh); ctx.restore(); }
            }
          }
        } });
      } else if (valid && world?.kind !== 'long-night') {
        const empSp = s.spriteMap[s.groundSprite];
        const RS = 1.025, dw = TW * RS;
        const dh0 = empSp ? empSp.frame.h * TW / 753 : TH, dh = dh0 * RS;
        const dx = sx - (dw - TW) / 2, dy = sy + TH - dh + (dh - dh0) / 2;
        want.push([s.groundSprite, dw]);
        if (s.nightOn) P.roadCells.push({ x: sx, y: sy });
        items.push({ x0: Math.min(sx, dx), y0: Math.min(sy, dy), x1: Math.max(sx + TW, dx + dw), y1: Math.max(sy + TH, dy + dh), z: 0, draw: (ctx, r) => {
          if (!drawSprite(ctx, s.groundSprite, dw, r, dx, dy, dw, dh)) drawTile(ctx, sx, sy, 'rgba(255,255,255,.06)', 'rgba(255,255,255,.18)');
        } });
      } else {
        const rawEnv0 = s.roadMap[`${gx}_${gy}`] || null;
        // В зимнем атласе лес уже является частью острова. Старые деревья перекрывают его.
        const rawEnv = type === 'city' && district === 'main' && rawEnv0?.asset.startsWith('forest') ? null : rawEnv0;
        const winterId = rawEnv && type === 'city' && district === 'main' ? `winter_${rawEnv.asset}` : '';
        const env = rawEnv && s.spriteMap[winterId] ? {...rawEnv, asset:winterId} : rawEnv;
        const envSp = env ? s.spriteMap[env.asset] : null;
        if (env && envSp) {
          const f = envSp.frame;
          if (env.big) {
            const dw = Math.round(TW * 2), dh = Math.round(f.h * TW / 753 * 2);
            const dx = Math.round(sx), dy = Math.round(sy + 3 * TH / 2 - dh);
            want.push([env.asset, dw]);
            items.push({ x0: dx, y0: dy, x1: dx + dw, y1: dy + dh, draw: (ctx, r) => { drawSprite(ctx, env.asset, dw, r, dx, dy, dw, dh); } });
          } else {
            const RS = 1.05, dh0 = f.h * TW / 753;
            const dw = TW * RS, dh = dh0 * RS;
            const dx = sx - (dw - TW) / 2, dy = sy + TH - dh + (dh - dh0) / 2;
            want.push([env.asset, dw]);
            items.push({ x0: dx, y0: dy, x1: dx + dw, y1: dy + dh, z: 0, draw: (ctx, r) => { drawSprite(ctx, env.asset, dw, r, dx, dy, dw, dh); } });
            // клетка дороги — свет фонарей ложится только на такие клетки (асфальт и тротуары)
            if (s.nightOn) P.roadCells.push({ x: sx, y: sy });
            // ночью плоские тайлы рисуются нижним проходом раньше зданий, а деревья у дороги торчат над
            // клеткой: здание сзади их перекрыло бы. Часть выше верхних кромок клетки рисуется ещё раз
            // вместе со зданиями, в порядке художника, как днём
            if (s.nightOn && f.h > TALL_TILE_H) items.push({ x0: dx, y0: dy, x1: dx + dw, y1: sy + TH / 2, draw: (ctx, r) => {
              ctx.save();
              ctx.beginPath();
              ctx.moveTo(dx, dy); ctx.lineTo(dx + dw, dy); ctx.lineTo(dx + dw, sy + TH / 2); ctx.lineTo(sx + TW, sy + TH / 2);
              ctx.lineTo(sx + TW / 2, sy); ctx.lineTo(sx, sy + TH / 2); ctx.lineTo(dx, sy + TH / 2); ctx.closePath();
              ctx.clip();
              drawSprite(ctx, env.asset, dw, r, dx, dy, dw, dh);
              ctx.restore();
            } });
            // фонари на тротуарах вдоль бордюра
            if (ROAD_LIGHTS && s.nightOn && !underForest.has(`${gx}_${gy}`)) lampsOf(env.asset).forEach(([lx, ly]) => {
              const x = dx + lx * dw, y = dy + ly * dh;
              P.lampGlows.push({ x, y });
              items.push({ x0: x - TW * 0.5, y0: y - TH * 1.2, x1: x + TW * 0.5, y1: y + TH * 0.6, draw: ctx => drawLampPost(ctx, x, y) });
            });
          }
        }
      }
      if (c != null) for (let i = first; i < items.length; i++) items[i].c = c;
    };
    // бейджи уровней — тоже неподвижный слой, поверх всех зданий (после них в порядке художника).
    // Бейдж стройки с живым прогрессом рисуется в живом слое, см. redraw
    const fsz = Math.max(8, Math.round(TW * 0.13));
    const mctx = probeCtx();
    mctx.font = `bold ${fsz}px sans-serif`;
    const badgesOf = (P: Part, list: MapBuilding[], c?: number) => {
      for (const b of list) {
        const col = b.x - s.x0, row = b.y - s.y0;
        if (col < 0 || col >= s.cols || row < 0 || row >= s.rows) continue;
        if (DIM_INAPPLICABLE_MODES.has(s.mode) && !s.validSet.has(`${b.x}_${b.y}`)) continue;
        const endMs = b.end ? new Date(b.end).getTime() : 0;
        if (endMs > nowMs) continue;
        const label = s.labels.get(`${b.x}_${b.y}`);
        if (!label) continue;
        const { x: sx, y: sy } = isoToScreen(col, row);
        const bx = sx + TW / 2, by = sy + TH / 2;
        const hw = Math.max(mctx.measureText(label).width + 8, fsz + 6) / 2 + 8, hh = (fsz + 5) / 2 + 8; // +8 — тень
        P.items.push({ x0: bx - hw, y0: by - hh, x1: bx + hw, y1: by + hh, z: 2, c, draw: ctx => drawLevelBadge(ctx, bx, by, label, fsz) });
      }
    };
    const boxOf = (items: DrawItem[], badges = false) => {
      let bx: Part['box'] = null;
      for (const it of items) {
        if (it.z === 2 && !badges) continue;
        if (!bx) bx = { x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1 };
        else { if (it.x0 < bx.x0) bx.x0 = it.x0; if (it.y0 < bx.y0) bx.y0 = it.y0; if (it.x1 > bx.x1) bx.x1 = it.x1; if (it.y1 > bx.y1) bx.y1 = it.y1; }
      }
      return bx;
    };

    let parts: Part[];
    const changed: { c: number; old: Part['box']; box: Part['box'] }[] = [];
    const regions = s.regions;
    // острова, чьи тени лежат на облаках: мировой прямоугольник всей картинки острова
    s.skyIslands = s.type !== 'city' ? [] : (s.cityAt && regions.length ? regions.filter(rg => !rg.hidden).map(rg => [rg.gx, rg.gy]) : [[0, 0]]).map(([gx, gy]) => {
      const o = isoToScreen(gx - s.x0, gy - s.y0), kind = s.district === 'd1' ? 'd1' as const : 'main' as const;
      const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, kind };
      for (const r of (s.district === 'd2' ? d2IslandRects : kind === 'd1' ? d1IslandRects : mainIslandRects)(o.x, o.y, TW, TH)) {
        if (r.x0 < b.x0) b.x0 = r.x0; if (r.y0 < b.y0) b.y0 = r.y0; if (r.x1 > b.x1) b.x1 = r.x1; if (r.y1 > b.y1) b.y1 = r.y1;
      }
      return b;
    });
    if (s.cityAt && regions.length) {
      // подпись города: постройки, подписи бейджей и затенение — что меняет его элементы
      const dim = DIM_INAPPLICABLE_MODES.has(s.mode);
      const byCity: MapBuilding[][] = regions.map(() => []);
      for (const b of s.blist) { const c = s.cityAt(b.x, b.y); if (c >= 0 && c < byCity.length) byCity[c].push(b); }
      const full = s.fullList || s.cityParts.length !== regions.length;
      const glob = `${s.district}|${s.mode}|${s.nightOn}|${Object.keys(s.spriteMap).length}|${s.dpr}`;
      parts = regions.map((rg, c) => {
        const list = byCity[c];
        let sig = glob;
        for (const b of list) { const k = `${b.x}_${b.y}`; sig += `;${k},${b.id},${b.level},${b.end ?? ''},${s.labels.get(k) ?? ''}${dim ? (s.validSet.has(k) ? 'v' : 'n') : ''}`; }
        const prev = s.cityParts[c];
        if (!full && prev && prev.sig === sig) return prev;
        const P = newPart(sig);
        if (!rg.hidden) emitIsland(P, rg.gx, rg.gy, c);
        for (let d = 0; !rg.hidden && d <= 2 * (rg.span - 1); d++) for (let i = 0; i <= d; i++) {
          const j = d - i;
          if (i >= rg.span || j >= rg.span) continue;
          emit(P, rg.gx + i - s.x0, rg.gy + j - s.y0, c);
        }
        badgesOf(P, list, c);
        P.box = boxOf(P.items);
        P.cullBox = boxOf(P.items, true);
        if (!full) changed.push({ c, old: prev?.box ?? null, box: P.box });
        return P;
      });
      s.cityParts = parts;
    } else {
      const P = newPart('');
      emitIsland(P, 0, 0);
      for (let d = 0; d <= (s.cols - 1) + (s.rows - 1); d++) {
        for (let col = 0; col <= d; col++) {
          const row = d - col;
          if (col >= s.cols || row >= s.rows) continue;
          emit(P, col, row);
        }
      }
      badgesOf(P, s.blist);
      parts = [P];
    }
    s.fullList = false;
    const items: DrawItem[] = parts.length === 1 ? parts[0].items : ([] as DrawItem[]).concat(...parts.map(p => p.items));
    let nextEnd = Infinity;
    s.itemBox = new Map(); s.lampGlows = []; s.spill = []; s.roadCells = [];
    for (const P of parts) {
      for (const [k, v] of P.itemBox) s.itemBox.set(k, v);
      if (P.lampGlows.length) s.lampGlows.push(...P.lampGlows);
      if (P.spill.length) s.spill.push(...P.spill);
      if (P.roadCells.length) s.roadCells.push(...P.roadCells);
      if (P.nextEnd < nextEnd) nextEnd = P.nextEnd;
    }
    // изменился только один город — перерисовываются только его куски и его картинка, остальные остаются
    if (changed.length) {
      for (const ch of changed) {
        s.coarseDirty.add(ch.c);
        for (const bx of [ch.old, ch.box]) {
          if (!bx) continue;
          for (const lr of s.layers.keys()) {
            const cw = CHUNK / lr;
            for (let cy = Math.floor(bx.y0 / cw); cy <= Math.floor(bx.y1 / cw); cy++)
              for (let cx = Math.floor(bx.x0 / cw); cx <= Math.floor(bx.x1 / cw); cx++) {
                const key = `${lr}:${cx}:${cy}`, chk = s.chunks.get(key);
                if (chk) chk.ver = -1;
              }
          }
        }
      }
    }

    const w = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const it of items) {
      if (it.x0 < w.x0) w.x0 = it.x0; if (it.y0 < w.y0) w.y0 = it.y0;
      if (it.x1 > w.x1) w.x1 = it.x1; if (it.y1 > w.y1) w.y1 = it.y1;
    }
    if (!items.length) { w.x0 = w.y0 = 0; w.x1 = w.y1 = 1; }
    // рамки городов для их картинок на дальнем зуме (без бейджей — их там нет)
    s.cityBox = new Map();
    if (s.cityAt) parts.forEach((P, c) => { if (P.box) s.cityBox.set(c, P.box); });
    s.drawList = items;
    s.world = w;
    s.nextEndMs = nextEnd;
    s.underway = s.blist.filter(b => b.end && new Date(b.end).getTime() > nowMs);
    s.listDirty = false;
    // сразу ставим в очередь подготовку всех спрайтов карты, не дожидаясь, пока до них доскроллят
    const seen = new Set<string>();
    s.wantKeys = [];
    const want = new Map<string, number>();
    for (const P of parts) for (const [id, drawW] of P.want) want.set(`${id}@${drawW}`, drawW);
    for (const [key, drawW] of want) {
      const id = key.slice(0, key.lastIndexOf('@'));
      const info = s.spriteMap[id];
      if (!info) continue;
      const tw = spriteTargetW(drawW);
      requestSprite(id, info, tw);
      if (s.nightOn) wantGraded(id, tw);
      const k = `${id}@${tw}`;
      if (!seen.has(k)) { seen.add(k); s.wantKeys.push({ id, tw, url: info.pngUrl }); }
    }
  }

  // ── смена суток ──
  // столб и плафон фонаря (днём фонарей на карте нет)
  function drawLampPost(ctx: CanvasRenderingContext2D, x: number, y: number) {
    const ph = state.current.ph;
    if (!ph) return;
    // невысокий тонкий столб и маленький тусклый плафон — не спорят со светом окон
    const hp = TH * 0.4, b = TW * 0.075;
    ctx.strokeStyle = `rgba(${Math.round(70 * ph.S[0] / 255)},${Math.round(74 * ph.S[1] / 255)},${Math.round(84 * ph.S[2] / 255)},.55)`;
    ctx.lineWidth = 0.5;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - hp); ctx.stroke();
    if (ph.lamps > 0.01) {
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.6 * ph.lamps;
      ctx.drawImage(glowSprite('bulb'), x - b / 2, y - hp - b / 2, b, b);
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    }
  }

  // Сначала отсекаем целые города: стоимость куска не зависит от числа зданий за экраном.
  // Порядок частей и элементов сохраняется — перекрытия спрайтов остаются прежними.
  function itemsIn(wx0: number, wy0: number, wx1: number, wy1: number, city?: number): DrawItem[] {
    const s = state.current;
    if (!s.cityAt) return s.drawList;
    if (city != null) return s.cityParts[city]?.items ?? [];
    const items: DrawItem[] = [];
    for (const P of s.cityParts) {
      const b = P.cullBox ?? P.box;
      if (!b || b.x1 < wx0 || b.x0 > wx1 || b.y1 < wy0 || b.y0 > wy1) continue;
      items.push(...P.items);
    }
    return items;
  }

  // ночной проход куска: земля, пятна света фонарей, здания с окнами, тонирование стороны солнца и
  // дымки у горизонта, бейджи поверх
  function paintNight(ctx: CanvasRenderingContext2D, r: number, ph: Phase, wx0: number, wy0: number, wx1: number, wy1: number, city?: number) {
    const s = state.current;
    const hit = (it: { x0: number; y0: number; x1: number; y1: number; c?: number }) => !(it.x1 < wx0 || it.x0 > wx1 || it.y1 < wy0 || it.y0 > wy1) && (city == null || it.c === city);
    const badges = r * TW >= BADGE_PX;
    const items = itemsIn(wx0, wy0, wx1, wy1, city);
    for (const it of items) if (it.z === 0 && hit(it)) it.draw(ctx, r);
    if (ph.lamps > 0.01 && s.lampGlows.length) {
      // пятна света — только на земле (дороги, пустые клетки, площадки под зданиями)
      ctx.save();
      ctx.beginPath();
      for (const c of s.roadCells) {
        if (c.x + TW < wx0 || c.x > wx1 || c.y + TH < wy0 || c.y > wy1) continue;
        ctx.moveTo(c.x + TW / 2, c.y); ctx.lineTo(c.x + TW, c.y + TH / 2); ctx.lineTo(c.x + TW / 2, c.y + TH); ctx.lineTo(c.x, c.y + TH / 2); ctx.closePath();
      }
      ctx.clip();
      // пятна сначала собираются на отдельном холсте режимом 'screen', а не суммой: где рядом стоят
      // несколько фонарей (углы перекрёстков), свет плавно сливается, а не складывается в пересвет
      const cv = ctx.canvas, gl = glowLayer(cv.width, cv.height);
      gl.setTransform(ctx.getTransform());
      gl.globalCompositeOperation = 'screen';
      const gw = TW * 0.9, gh = gw * 0.58, g = glowSprite('ground');
      for (const l of s.lampGlows) {
        if (l.x + gw / 2 < wx0 || l.x - gw / 2 > wx1 || l.y + gh / 2 < wy0 || l.y - gh / 2 > wy1) continue;
        gl.drawImage(g, l.x - gw / 2, l.y - gh / 2, gw, gh);
      }
      // отсвет окон на площадку у здания: чем больше квартир горит, тем ярче
      const sw = TW * 1.1, sh = sw * 0.58;
      for (const c of s.spill) {
        if (c.x + sw / 2 < wx0 || c.x - sw / 2 > wx1 || c.y + sh / 2 < wy0 || c.y - sh / 2 > wy1) continue;
        let m = s.lit.get(c.key) ?? 0, n = 0;
        while (m) { n += m & 1; m >>= 1; }
        if (!n) continue;
        gl.globalAlpha = Math.min(1, SPILL * (0.4 + 0.6 * n / 8));
        gl.drawImage(g, c.x - sw / 2, c.y - sh / 2, sw, sh);
      }
      gl.globalAlpha = 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.45 * ph.lamps;
      ctx.drawImage(gl.canvas, 0, 0, cv.width, cv.height, 0, 0, cv.width, cv.height);
      ctx.restore();
    }
    for (const it of items) if ((it.z ?? 1) === 1 && hit(it)) it.draw(ctx, r);
    const w = s.world;
    // сторона солнца: освещённый край карты теплее и светлее, противоположный холоднее
    if (ph.sunA > 0.02) {
      const g = ctx.createLinearGradient(w.x0, w.y0, w.x1, w.y0 + (w.x1 - w.x0) * 0.3), a = ph.sunA;
      const warm = ph.sun > 0 ? `rgba(255,190,150,${a})` : `rgba(255,150,60,${a})`, cool = `rgba(60,70,170,${a * 0.75})`;
      g.addColorStop(0, ph.sun < 0 ? warm : cool); g.addColorStop(1, ph.sun < 0 ? cool : warm);
      ctx.globalCompositeOperation = 'soft-light'; ctx.fillStyle = g; ctx.fillRect(wx0, wy0, wx1 - wx0, wy1 - wy0);
      ctx.globalCompositeOperation = 'source-over';
    }
    // дымка у горизонта (верх карты дальше от зрителя): утром гуще
    if (ph.mist > 0.02) {
      const g = ctx.createLinearGradient(0, w.y0, 0, w.y0 + (w.y1 - w.y0) * 0.75);
      const c = ph.sun > 0 ? '255,226,222' : '255,180,150';
      g.addColorStop(0, `rgba(${c},${0.42 * ph.mist})`); g.addColorStop(1, `rgba(${c},0)`);
      ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = g; ctx.fillRect(wx0, wy0, wx1 - wx0, wy1 - wy0);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (badges) for (const it of items) if (it.z === 2 && hit(it)) it.draw(ctx, r);
  }

  // картинка города для дальнего зума: те же элементы неподвижного слоя, только этого города
  function renderCoarse(c: number) {
    const s = state.current, box = s.cityBox.get(c);
    if (!box) return;
    const rc = COARSE_TILE / TW;
    const old = s.coarseImg.get(c);
    const el = old?.el ?? document.createElement('canvas');
    const w = Math.ceil((box.x1 - box.x0) * rc), h = Math.ceil((box.y1 - box.y0) * rc);
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    const ctx = el.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'low';
    ctx.setTransform(rc, 0, 0, rc, -box.x0 * rc, -box.y0 * rc);
    if (s.ph) paintNight(ctx, rc, s.ph, box.x0, box.y0, box.x1, box.y1, c);
    else for (const it of itemsIn(box.x0, box.y0, box.x1, box.y1, c)) if (it.z !== 2) it.draw(ctx, rc);
    s.coarseImg.set(c, { el, ver: s.ver });
    s.coarseDirty.delete(c);
  }

  // какие группы квартир горят в час hour; markDirty — пометить куски зданий, где что-то поменялось
  function updateLit(hour: number, markDirty: boolean): boolean {
    const s = state.current;
    const cw = CHUNK / (s.layerR || 1);
    let changed = false;
    for (const b of s.blist) {
      const key = `${b.x}_${b.y}`, box = s.itemBox.get(key);
      if (!box || !hasWindows(b.id)) continue;
      const m = litMask(key, hour);
      if (s.lit.get(key) === m) continue;
      s.lit.set(key, m);
      changed = true;
      if (!markDirty || !s.layerR || !s.ph) continue;
      if (s.cityAt) s.coarseDirty.add(s.cityAt(b.x, b.y));
      for (let cy = Math.floor(box.y0 / cw); cy <= Math.floor(box.y1 / cw); cy++)
        for (let cx = Math.floor(box.x0 / cw); cx <= Math.floor(box.x1 / cw); cx++) s.dirty.add(`${s.layerR}:${cx}:${cy}`);
    }
    return changed;
  }

  // сверка с часами: ступень суток (перекраска спрайтов идёт в фоне) и свет в окнах
  function nightTick() {
    const s = state.current;
    if (!s.nightOn) return;
    if (updateSky()) { applyGround(); s.listDirty = true; s.fullList = true; invalidateLayer(); }
    const hour = hourFor(s.dayNight), ph = phaseAt(stepOf(hour));
    setPhase(ph);
    // ночной набор ещё не готов — новые куски не рисуем (на экране остаются прежние), пока не будет
    if (!ph.isDay && !s.ph && nightBusy() && !s.nightHold) {
      s.nightHold = true;
      if (s.nightHoldTimer) clearTimeout(s.nightHoldTimer);
      s.nightHoldTimer = setTimeout(() => { s.nightHoldTimer = null; s.nightHold = false; requestRedraw(); }, NIGHT_HOLD_MAX_MS);
    }
    if (updateLit(hour, true)) requestRedraw();
  }

  // средний цвет неба под текущую ступень суток
  function updateSky(): boolean {
    const s = state.current, c = skyAvg(s.ph);
    if (c === s.sky) return false;
    s.sky = c; return true;
  }
  function applyGround() {
    updateSky();
    const bg = state.current.sky;
    if (wrapRef.current) wrapRef.current.style.background = bg;
    if (focusVeilRef.current) focusVeilRef.current.style.background = bg;
  }

  // служебный контекст 1×1 — только для measureText при сборке картинок бейджей
  let probe: CanvasRenderingContext2D | null = null;
  function probeCtx(): CanvasRenderingContext2D {
    if (!probe) { const c = document.createElement('canvas'); c.width = 1; c.height = 1; probe = c.getContext('2d')!; }
    return probe;
  }

  // draw-list устарел. full — вся карта (режим ночи, спрайты, плотность); иначе на карте всех городов
  // пересоберутся только изменившиеся города, и перерисуются только их куски
  function listChanged(full: boolean) {
    const s = state.current;
    s.listDirty = true;
    if (full || !s.cityAt) { s.fullList = true; s.ver++; }
    requestRedraw();
  }

  function invalidateLayer() {
    state.current.ver++;
    requestRedraw();
  }

  // контейнер кусков масштаба r: кусок (cx,cy) стоит в нём на (cx,cy)·CHUNK/dpr css-px, а сам
  // контейнер сдвигается и масштабируется CSS-transform'ом
  function layerFor(r: number): HTMLDivElement {
    const s = state.current;
    let el = s.layers.get(r);
    if (!el) {
      el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform;pointer-events:none';
      const host = layersRef.current!;
      // текущий масштаб всегда сверху: новые контейнеры добавляются в конец
      host.appendChild(el);
      s.layers.set(r, el);
    }
    return el;
  }

  function dropLayer(r: number) {
    const s = state.current;
    for (const [k, ch] of s.chunks) if (k.startsWith(`${r}:`)) { releaseChunk(ch); s.chunks.delete(k); }
    s.layers.get(r)?.remove();
    s.layers.delete(r);
  }

  function renderChunk(r: number, cx: number, cy: number, reuse?: Chunk): Chunk {
    const s = state.current;
    let el = reuse?.el;
    if (!el) {
      el = document.createElement('canvas');
      el.width = CHUNK; el.height = CHUNK;
      const css = CHUNK / s.dpr;
      el.style.cssText = `position:absolute;display:block;left:${cx * css}px;top:${cy * css}px;width:${css}px;height:${css}px`;
      layerFor(r).appendChild(el);
    }
    const ctx = el.getContext('2d', { alpha: false })!;
    // 'low' = обычная билинейная выборка: нужный mip-уровень уже выбран (сжатие не больше 2:1), а
    // 'high' заставляет GPU строить свои mip-цепочки для каждого спрайта при каждой отрисовке куска
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'low';
    const cw = CHUNK / r;
    // запас 2 мировых px: обводка тайла и сглаживание краёв спрайта выходят за bbox на полпикселя
    const wx0 = cx * cw - 2, wy0 = cy * cw - 2, wx1 = (cx + 1) * cw + 2, wy1 = (cy + 1) * cw + 2;
    ctx.setTransform(r, 0, 0, r, -cx * CHUNK, -cy * CHUNK);
    paintSky(ctx, wx0, wy0, wx1, wy1, s.skyIslands, s.ph);
    s.dirty.delete(`${r}:${cx}:${cy}`);
    // дальний зум карты всех городов: каждый город — готовой картинкой; какой ещё нет, кусок дорисуется позже
    if (isCoarse(r)) {
      let ready = true;
      for (const [c, box] of s.cityBox) {
        if (box.x1 < wx0 || box.x0 > wx1 || box.y1 < wy0 || box.y0 > wy1) continue;
        const img = s.coarseImg.get(c);
        if (!img) { ready = false; continue; }
        ctx.drawImage(img.el, box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
      }
      return { el, ver: ready ? s.ver : -1 };
    }
    if (s.ph) { paintNight(ctx, r, s.ph, wx0, wy0, wx1, wy1); return { el, ver: s.ver }; }
    const badges = r * TW >= BADGE_PX;
    for (const it of itemsIn(wx0, wy0, wx1, wy1)) {
      if (it.x1 < wx0 || it.x0 > wx1 || it.y1 < wy0 || it.y0 > wy1) continue;
      if (it.z === 2 && !badges) continue;
      it.draw(ctx, r);
    }
    return { el, ver: s.ver };
  }

  function isCoarse(r: number) { return !!state.current.cityAt && r * TW < COARSE_PX; }

  function evictChunks(limit: number) {
    const s = state.current;
    while (s.chunks.size > limit) {
      const [k, ch] = s.chunks.entries().next().value as [string, Chunk];
      s.chunks.delete(k);
      releaseChunk(ch);
    }
  }

  // неподвижный слой: ставит transform контейнерам и дорисовывает недостающие куски в бюджете кадра.
  // true — остались недорисованные куски, нужен ещё кадр
  function syncLayer(W: number, H: number): boolean {
    const s = state.current;
    const desired = s.scale * s.dpr;
    const t0 = performance.now();
    const r = s.layerR;
    // контейнер текущего масштаба создаётся ДО расстановки transform: иначе новый контейнер после
    // зума живёт кадр без transform и его куски мелькают не на своём месте
    layerFor(r);
    // контейнеры: translate(ox,oy) scale(desired/r) — до 1:1 к экрану, когда r === desired
    for (const [lr, el] of s.layers) {
      // Одна дробная позиция с focus/overlay, включая хвост инерции и покой.
      // Округление здесь превращает медленное движение в однопиксельные скачки.
      const tf = `translate(${s.ox}px,${s.oy}px) scale(${desired / lr})`;
      if (el.dataset.tf !== tf) { el.dataset.tf = tf; el.style.transform = tf; }
    }
    // ночной набор спрайтов ещё готовится — на экране остаются прежние куски
    if (s.nightHold) return false;
    // карта ещё грузится — куски не рисуем вовсе (поверх лоадер), время главного потока — нарезке спрайтов
    if (s.loading && !s.loadReady) return false;
    // куски, где зажглись или погасли окна, перерисовываются, только пока карту не тянут и не зумят:
    // на это время они копятся
    const allowDirty = !s.dragging && !s.inertia && s.pinchDist == null && !s.zoomTimer;
    const isDirty = (key: string) => allowDirty && s.dirty.size > 0 && s.dirty.has(key);
    // видимая область в мировых координатах — вся, без обрезки по карте: за краем карты тоже небо с облаками
    const vx0 = -s.ox / s.scale, vy0 = -s.oy / s.scale;
    const vx1 = (W - s.ox) / s.scale, vy1 = (H - s.oy) / s.scale;
    if (vx1 <= vx0 || vy1 <= vy0) { s.loading = false; return false; }
    const cw = CHUNK / r;
    const range = (ring: number) => ({
      cx0: Math.floor(vx0 / cw) - ring, cx1: Math.floor(vx1 / cw) + ring,
      cy0: Math.floor(vy0 / cw) - ring, cy1: Math.floor(vy1 / cw) + ring,
    });

    const vr = range(0);
    // картинки видимых городов: устаревшие и с погасшими/зажёгшимися окнами — в пределах бюджета кадра
    if (isCoarse(r)) {
      let made = 0;
      const vis = { x0: vr.cx0 * cw, y0: vr.cy0 * cw, x1: (vr.cx1 + 1) * cw, y1: (vr.cy1 + 1) * cw };
      for (const [c, box] of s.cityBox) {
        if (box.x1 < vis.x0 || box.x0 > vis.x1 || box.y1 < vis.y0 || box.y0 > vis.y1) continue;
        const img = s.coarseImg.get(c);
        if (img && img.ver === s.ver && !(allowDirty && s.coarseDirty.has(c))) continue;
        if (!s.loading && made > 0 && performance.now() - t0 > FRAME_BUDGET_MS) break;
        const hadOld = !!img;
        renderCoarse(c); made++;
        // город перерисован — куски с ним устарели
        if (hadOld) {
          for (let cy = Math.floor(box.y0 / cw); cy <= Math.floor(box.y1 / cw); cy++)
            for (let cx = Math.floor(box.x0 / cw); cx <= Math.floor(box.x1 / cw); cx++) { const ch = s.chunks.get(`${r}:${cx}:${cy}`); if (ch) ch.ver = -1; }
        }
      }
    }
    const need: { cx: number; cy: number; d: number }[] = [];
    let anyMissing = false;
    const ccx = (vr.cx0 + vr.cx1) / 2, ccy = (vr.cy0 + vr.cy1) / 2;
    for (let cy = vr.cy0; cy <= vr.cy1; cy++) for (let cx = vr.cx0; cx <= vr.cx1; cx++) {
      const key = `${r}:${cx}:${cy}`;
      const ch = s.chunks.get(key);
      if (!ch) anyMissing = true;
      else { s.chunks.delete(key); s.chunks.set(key, ch); } // отметка использования для LRU
      if (!ch || ch.ver !== s.ver || isDirty(key)) need.push({ cx, cy, d: Math.hypot(cx - ccx, cy - ccy) });
    }
    // недостающие и устаревшие видимые куски — от центра экрана, в пределах бюджета кадра
    need.sort((a, b) => a.d - b.d);
    let done = 0;
    for (const n of need) {
      // под лоадером видимые куски рисуются все сразу: карта появляется целиком, без дорисовки на глазах
      if (!s.loading && done > 0 && (performance.now() - t0 > FRAME_BUDGET_MS || done >= MAX_VISIBLE_CHUNKS_PER_FRAME)) break;
      const key = `${r}:${n.cx}:${n.cy}`;
      const old = s.chunks.get(key);
      s.chunks.delete(key); s.chunks.set(key, renderChunk(r, n.cx, n.cy, old));
      done++;
    }
    let pending = done < need.length;
    s.loading = false;
    // все видимые куски текущего масштаба есть — контейнеры прежних масштабов больше не нужны
    if (!anyMissing || !pending) {
      for (const lr of [...s.layers.keys()]) if (lr !== r) dropLayer(lr);
    }
    // время осталось — заранее готовим кольцо кусков вокруг экрана, чтобы быстрый свайп не упирался
    // в отрисовку
    if (!pending) {
      let ringLeft = MAX_RING_CHUNKS_PER_FRAME;
      const rr = range(1);
      outer: for (let cy = rr.cy0; cy <= rr.cy1; cy++) for (let cx = rr.cx0; cx <= rr.cx1; cx++) {
        if ((cx + 1) * cw < s.world.x0 || cx * cw > s.world.x1 || (cy + 1) * cw < s.world.y0 || cy * cw > s.world.y1) continue;
        const key = `${r}:${cx}:${cy}`;
        const old = s.chunks.get(key);
        if (old && old.ver === s.ver && !isDirty(key)) continue;
        if (ringLeft <= 0 || performance.now() - t0 > FRAME_BUDGET_MS) { pending = true; break outer; }
        s.chunks.delete(key); s.chunks.set(key, renderChunk(r, cx, cy, old));
        ringLeft--;
      }
    }
    const visible = (vr.cx1 - vr.cx0 + 1) * (vr.cy1 - vr.cy0 + 1);
    evictChunks(Math.max(24, visible * 3));
    // отложенные из-за пана окна: когда отпустят, их нужно дорисовать — без этого кадр не запросится
    if (!allowDirty && s.dirty.size) {
      for (let cy = vr.cy0; cy <= vr.cy1; cy++) for (let cx = vr.cx0; cx <= vr.cx1; cx++) if (s.dirty.has(`${r}:${cx}:${cy}`)) return true;
    }
    return pending;
  }

  // подписи бейджей для всех зданий — badgeFor раньше считался на каждое здание в каждом кадре
  function rebuildLabels(): boolean {
    const s = state.current;
    const labels = buildMapLabels(s.blist, s.type, s.queue, s.targets, s.globalPlan);
    s.labelsDirty = false;
    if (sameMapLabels(s.labels, labels)) return false;
    s.labels = labels;
    return true;
  }

  function drawTile(ctx: CanvasRenderingContext2D, sx: number, sy: number, fill: string, stroke: string, label?: string | null) {
    const hw = TW / 2, hh = TH / 2;
    ctx.beginPath();
    ctx.moveTo(sx + hw, sy); ctx.lineTo(sx + TW, sy + hh);
    ctx.lineTo(sx + hw, sy + TH); ctx.lineTo(sx, sy + hh);
    ctx.closePath();
    ctx.fillStyle = fill; ctx.fill();
    ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke();
    if (label) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sx + hw, sy); ctx.lineTo(sx + TW, sy + hh);
      ctx.lineTo(sx + hw, sy + TH); ctx.lineTo(sx, sy + hh);
      ctx.closePath(); ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.font = `bold ${Math.max(7, Math.round(TW * 0.115))}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label, sx + hw, sy + hh, TW - 6);
      ctx.restore();
    }
  }

  // обычный бейдж уровня (здание сейчас не строится) — плашка строго по центру тайла (bx,by уже
  // центр диаманта тайла, см. вызов ниже). textBaseline 'middle' у canvas центрирует по метрикам
  // ШРИФТА (em-box), а не по фактическим глифам — для цифр без нижних выносных элементов это
  // визуально "топит" текст ниже центра; ручной расчёт через actualBoundingBoxAscent/Descent
  // центрирует именно по РЕАЛЬНО нарисованным пикселям глифов, поэтому вернул его.
  function drawLevelBadge(ctx: CanvasRenderingContext2D, bx: number, by: number, label: string, fsz: number) {
    ctx.font = `bold ${fsz}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(label);
    const bw = Math.max(m.width + 8, fsz + 6), bh = fsz + 5, r = bh / 2;
    const textCenterY = by + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 5; ctx.shadowOffsetY = 1;
    ctx.fillStyle = 'rgba(15,15,20,0.82)';
    roundRectPath(ctx, bx - bw / 2, by - bh / 2, bw, bh, r);
    ctx.fill(); ctx.restore();
    ctx.fillStyle = '#fff';
    ctx.fillText(label, bx, textCenterY);
  }

  // бейдж стройки — тот же чёрный фон и та же плашка, что и обычный уровень (drawLevelBadge), но
  // сам фон заполняется прогрессом слева направо (заливка БЕЗ скруглений — прямоугольник, в отличие
  // от скруглённой плашки вокруг). Текст — цепочка уровней, как обычно; при наведении на этот тайл
  // (badgeHoverGx/Gy) подменяется на оставшееся время.
  function drawProgressBadge(ctx: CanvasRenderingContext2D, bx: number, by: number, label: string, fsz: number, progress: number, timeLeft: string, hovered: boolean) {
    const displayText = hovered ? timeLeft : label;
    ctx.font = `bold ${fsz}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    // ширина плашки — под ОБА возможных текста разом, чтобы при наведении плашка не "прыгала"
    const wLabel = ctx.measureText(label).width, wTime = ctx.measureText(timeLeft).width;
    const bw = Math.max(Math.max(wLabel, wTime) + 8, fsz + 6), bh = fsz + 5, r = bh / 2;
    const x0 = bx - bw / 2, y0 = by - bh / 2;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 5; ctx.shadowOffsetY = 1;
    ctx.fillStyle = 'rgba(15,15,20,0.82)'; // тот же чёрный фон, что и у обычного бейджа
    roundRectPath(ctx, x0, y0, bw, bh, r);
    ctx.fill();
    ctx.restore();

    if (progress > 0) {
      ctx.save();
      roundRectPath(ctx, x0, y0, bw, bh, r); ctx.clip(); // не даём прямоугольной заливке вылезти за скруглённые углы плашки
      ctx.fillStyle = 'rgba(46,225,90,0.92)'; // ярче — прежняя заливка (0.55 альфа) была почти не видна на тёмном фоне
      ctx.fillRect(x0, y0, bw * Math.min(1, progress), bh); // без скруглений — реальный % прогресса
      ctx.restore();
    }

    // центрируем по РЕАЛЬНЫМ пикселям текущего displayText (не label) — при подмене на время при
    // наведении шрифт/метрики те же, но пересчитываем на случай другой высоты глифов
    const m = ctx.measureText(displayText);
    const textCenterY = by + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.fillStyle = '#fff';
    ctx.fillText(displayText, bx, textCenterY);
  }

  // выделенные клетки поверх пелены: спрайт и бейдж — те же, что в неподвижном слое, в порядке художника
  function drawFocus(W: number, H: number, dpr: number, k: number) {
    const s = state.current, fc = focusCanvasRef.current;
    if (!fc || !s.focusShown) return;
    const Wd = Math.round(W * dpr), Hd = Math.round(H * dpr);
    if (fc.width !== Wd || fc.height !== Hd) { fc.width = Wd; fc.height = Hd; fc.style.width = `${W}px`; fc.style.height = `${H}px`; }
    const ctx = fc.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, Wd, Hd);
    ctx.setTransform(k, 0, 0, k, s.ox * dpr, s.oy * dpr);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'low';
    const nowMs = Date.now(), fsz = Math.max(8, Math.round(TW * 0.13));
    const list = [...s.focusShown].map(key => s.bmap[key]).filter((b): b is MapBuilding => !!b)
      .map(b => ({ b, col: b.x - s.x0, row: b.y - s.y0 }))
      .filter(t => t.col >= 0 && t.col < s.cols && t.row >= 0 && t.row < s.rows)
      .sort((a, b) => (a.col + a.row) - (b.col + b.row) || a.col - b.col);
    for (const { b, col, row } of list) {
      const { x: sx, y: sy } = isoToScreen(col, row);
      const endMs = b.end ? new Date(b.end).getTime() : 0;
      const spriteId = endMs > nowMs ? constructionSpriteId(b.id, s.type) : b.id;
      const sp = s.spriteMap[spriteId];
      const RS = 1.025, dw = TW * RS, dh = sp ? sp.frame.h * TW / 753 * RS : TH;
      if (!drawSprite(ctx, spriteId, dw, k, sx - (dw - TW) / 2, sy + TH - dh, dw, dh)) {
        const cc = MAP_CAT_COLORS[buildingCat(b.id)] || { fill: 'rgba(100,100,100,.3)', stroke: 'rgba(150,150,150,.6)' };
        drawTile(ctx, sx, sy, cc.fill, cc.stroke, buildingLabel(b.id));
      }
    }
    for (const { b, col, row } of list) {
      const label = s.labels.get(`${b.x}_${b.y}`);
      if (!label) continue;
      const { x: sx, y: sy } = isoToScreen(col, row);
      const bx = sx + TW / 2, by = sy + TH / 2;
      const endMs = b.end ? new Date(b.end).getTime() : 0;
      if (endMs > nowMs) {
        const durationMs = b.start ? endMs - new Date(b.start).getTime() : upgradeDurationSec(s.catalog.find(c => c.id === b.id)?.construction_increment || 0, b.level || 1, s.catalog.find(c => c.id === b.id)) * 1000;
        const progress = durationMs > 0 ? Math.min(1, Math.max(0, 1 - (endMs - nowMs) / durationMs)) : 0;
        drawProgressBadge(ctx, bx, by, label, fsz, progress, fmtTimeLeft(endMs - nowMs), false);
      } else drawLevelBadge(ctx, bx, by, label, fsz);
    }
  }

  function redraw() {
    const wrap = wrapRef.current, canvas = canvasRef.current;
    if (!wrap || !canvas || !layersRef.current) return;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    const s = state.current;
    // куски и живой слой — в физических пикселях экрана (с поправкой на ступень разрешения)
    const dpr = getDpr();
    if (dpr !== s.dpr) {
      s.dpr = dpr; s.listDirty = true; s.fullList = true; s.ver++;
      for (const lr of [...s.layers.keys()]) dropLayer(lr);
      s.layerR = 0;
    }
    const Wd = Math.round(W * dpr), Hd = Math.round(H * dpr);
    if (canvas.width !== Wd || canvas.height !== Hd) {
      canvas.width = Wd; canvas.height = Hd;
      canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
      s.needsCenter = true; s.overlayUsed = true;
    }
    if (!s.cols || !s.rows) return;
    const cam = camRef.current;
    if (cam && cam.key !== s.camKey) {
      s.camKey = cam.key; s.needsCenter = false;
      if (cam.animate && s.lastCenter) s.anim = { from: viewCenter(W, H), to: { cx: cam.gx, cy: cam.gy, tile: cam.tile }, t0: performance.now() };
      else { s.anim = null; lookAt(cam.gx, cam.gy, cam.tile, W, H); }
    }
    if (s.needsCenter && W > 0 && H > 0) {
      // карта всех городов при смене размера остаётся на том же месте
      if (cam && s.lastCenter) lookAt(s.lastCenter.cx, s.lastCenter.cy, s.lastCenter.tile, W, H);
      else centerOnBuildings();
      s.needsCenter = false;
    }
    if (s.inertia) stepInertia();
    if (s.anim) {
      const p = Math.min(1, (performance.now() - s.anim.t0) / 320), e = 1 - Math.pow(1 - p, 3), f = s.anim.from, t = s.anim.to;
      lookAt(f.cx + (t.cx - f.cx) * e, f.cy + (t.cy - f.cy) * e, f.tile * Math.pow(t.tile / f.tile, e), W, H);
      if (p >= 1) s.anim = null;
      requestRedraw();
    }
    if (cb.current.onView) {
      const v = viewCenter(W, H);
      s.lastCenter = v;
      const sig = `${v.cx.toFixed(2)}|${v.cy.toFixed(2)}|${v.tile.toFixed(2)}|${W}|${H}`;
      if (sig !== s.lastView) { s.lastView = sig; cb.current.onView({ ...v, W, H }); }
    }
    fpsCtl.current?.frame();
    // стоящая карта перерисовывается раз в секунду: идут отсчёты стройки (тексту минут чаще не нужно),
    // и счётчик кадров честно показывает 1. Пока карта рисуется чаще, тик сбрасывается каждым кадром
    if (s.liveTimer) clearTimeout(s.liveTimer);
    s.liveTimer = setTimeout(() => { s.liveTimer = null; redraw(); }, 1000);

    // стройка закончилась по времени — здание снова рисуется своим спрайтом и обычным бейджем
    if (Date.now() >= s.nextEndMs) listChanged(false);
    if (s.labelsDirty && rebuildLabels()) listChanged(false);
    if (s.listDirty) buildDrawList();

    // масштаб кусков: сразу точный при первом кадре и при большом скачке зума, иначе — после паузы
    const desired = s.scale * dpr;
    if (!s.layerR) s.layerR = desired;
    else if (s.layerR !== desired) {
      const k = desired / s.layerR;
      if (!s.anim && (k < 0.5 || k > 1.6)) s.layerR = desired;
      if (s.zoomTimer) clearTimeout(s.zoomTimer);
      s.zoomTimer = setTimeout(() => {
        s.zoomTimer = null;
        const want = s.scale * s.dpr;
        if (s.layerR !== want) { s.layerR = want; requestRedraw(); }
      }, ZOOM_SETTLE_MS);
    }

    // проход 1 — неподвижный слой: только transform контейнеров и недостающие куски
    const layerPending = syncLayer(W, H);
    drawFocus(W, H, dpr, desired);

    // живой слой: прогресс стройки, выбранные клетки, кисть, наведение. Пусто сейчас и было пусто —
    // canvas не трогаем вовсе
    const nowMs = Date.now();
    const building = s.underway.some(b => b.end && new Date(b.end).getTime() > nowMs && s.labels.get(`${b.x}_${b.y}`) != null);
    const overlayNeeded = building || s.fillPaths.length > 0 || s.regionPaths.length > 0 || s.pickedSet.size > 0 || (s.selDragging && !!s.selCur) || (!!s.hoverTile && s.mode !== 'view');
    if (!overlayNeeded && !s.overlayUsed) {
      if (layerPending) requestRedraw();
      return;
    }
    s.overlayUsed = overlayNeeded;
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, Wd, Hd);

    ctx.save();
    ctx.setTransform(desired, 0, 0, desired, s.ox * dpr, s.oy * dpr);
    // видимая область в мировых координатах — бейджи за экраном не рисуем
    const vx0 = -s.ox / s.scale - TW, vy0 = -s.oy / s.scale - TH;
    const vx1 = (W - s.ox) / s.scale + TW, vy1 = (H - s.oy) / s.scale + TH;

    // проход 1.5 — заливки карты всех городов: города целиком, затем клетки
    for (const p of s.regionPaths) {
      if (p.fill === REGION_FADE) { ctx.globalAlpha = 0.62; ctx.fillStyle = s.sky; ctx.fill(p.path); ctx.globalAlpha = 1; }
      else { ctx.fillStyle = p.fill; ctx.fill(p.path); }
    }
    for (const p of s.fillPaths) {
      ctx.fillStyle = p.fill; ctx.fill(p.path);
      if (p.stroke && TW * s.scale >= 8) { ctx.strokeStyle = p.stroke; ctx.lineWidth = 1 / s.scale; ctx.stroke(p.path); }
    }

    // проход 2 — живой прогресс-бар стройки для зданий, у которых b.end ещё в будущем (обычные
    // бейджи уровней — в неподвижном слое, см. buildDrawList)
    const fsz = Math.max(8, Math.round(TW * 0.13));
    if (TW * desired >= BADGE_PX) for (const b of s.underway) {
      const col = b.x - s.x0, row = b.y - s.y0;
      if (col < 0 || col >= s.cols || row < 0 || row >= s.rows) continue;
      // не рисуем бейдж уровня поверх здания, спрятанного как неприменимое к текущему действию
      if (DIM_INAPPLICABLE_MODES.has(s.mode) && !s.validSet.has(`${b.x}_${b.y}`)) continue;
      const { x: sx, y: sy } = isoToScreen(col, row);
      const bx = sx + TW / 2, by = sy + TH / 2;
      const endMs = b.end ? new Date(b.end).getTime() : 0;
      if (bx < vx0 || bx > vx1 || by < vy0 || by > vy1) continue;
      if (endMs > nowMs) {
        const label = s.labels.get(`${b.x}_${b.y}`) ?? null;
        if (label == null) continue; // здание нельзя улучшить (special) — прогресс не рисуем
        // start — реальное время начала стройки, отдаёт сама игра (см. api.ts MapBuilding.start,
        // подтверждено бандлом: deserialize() читает n.start наравне с n.end). Работает для ЛЮБого
        // улучшения — и запущенного ботом, и напрямую в игре — duration=end-start точно, без формул
        // и без знания о бустах ускорения вообще. Формула — только запасной вариант, если start вдруг
        // не пришёл (старый снимок до этого добавления, либо сбой на стороне игры)
        let durationMs: number;
        if (b.start) {
          durationMs = endMs - new Date(b.start).getTime();
        } else {
          const info = s.catalog.find(c => c.id === b.id);
          durationMs = upgradeDurationSec(info?.construction_increment || 0, b.level || 1, info) * 1000;
        }
        const progress = durationMs > 0 ? Math.min(1, Math.max(0, 1 - (endMs - nowMs) / durationMs)) : 0;
        const hovered = s.badgeHoverGx === b.x && s.badgeHoverGy === b.y;
        drawProgressBadge(ctx, bx, by, label, fsz, progress, fmtTimeLeft(endMs - nowMs), hovered);
      }
    }

    // проход 3 — устойчивая подсветка уже выбранных клеток (move-from и т.п.), зелёная, без пульсации
    if (s.pickedSet.size) {
      const hw = TW / 2, hh = TH / 2;
      for (const key of s.pickedSet) {
        const i = key.indexOf('_');
        const gx = parseInt(key.slice(0, i)), gy = parseInt(key.slice(i + 1));
        const col = gx - s.x0, row = gy - s.y0;
        if (col < 0 || col >= s.cols || row < 0 || row >= s.rows) continue;
        const { x: sx, y: sy } = isoToScreen(col, row);
        ctx.beginPath();
        ctx.moveTo(sx + hw, sy); ctx.lineTo(sx + TW, sy + hh);
        ctx.lineTo(sx + hw, sy + TH); ctx.lineTo(sx, sy + hh);
        ctx.closePath();
        ctx.fillStyle = 'rgba(46,160,67,.32)'; ctx.fill();
        ctx.strokeStyle = 'rgba(46,160,67,.95)'; ctx.lineWidth = 2; ctx.stroke();
      }
    }

    // проход 3.5 — прямоугольник кисти во время drag-select (пульсирующая заливка + обводка клеток,
    // попадающих в validSet — как selection-rect в MapEditor.tsx, только критерий не coords, а validSet)
    if (s.selDragging && s.selCur && s.selStart) {
      const c1 = Math.min(s.selStart.col, s.selCur.col), c2 = Math.max(s.selStart.col, s.selCur.col);
      const r1 = Math.min(s.selStart.row, s.selCur.row), r2 = Math.max(s.selStart.row, s.selCur.row);
      const hw = TW / 2, hh = TH / 2;
      const pulse = 0.55 + 0.35 * Math.sin(Date.now() / 180);
      const isErase = s.mode === 'demolish';
      const rgb = isErase ? '229,83,75' : '0,152,234';
      const sel = new Set<string>();
      for (let col = c1; col <= c2; col++) {
        for (let row = r1; row <= r2; row++) {
          const gx = s.x0 + col, gy = s.y0 + row;
          if (s.validSet.has(`${gx}_${gy}`)) sel.add(`${col}_${row}`);
        }
      }
      ctx.fillStyle = `rgba(${rgb},${pulse * 0.22})`;
      for (const k of sel) {
        const [col, row] = k.split('_').map(Number);
        const { x: sx, y: sy } = isoToScreen(col, row);
        ctx.beginPath();
        ctx.moveTo(sx + hw, sy); ctx.lineTo(sx + TW, sy + hh);
        ctx.lineTo(sx + hw, sy + TH); ctx.lineTo(sx, sy + hh);
        ctx.closePath(); ctx.fill();
      }
      const lw = 2 / s.scale;
      for (const k of sel) {
        const [col, row] = k.split('_').map(Number);
        const { x: sx, y: sy } = isoToScreen(col, row);
        const edges: [boolean, number, number, number, number][] = [
          [!sel.has(`${col}_${row - 1}`), sx + hw, sy, sx + TW, sy + hh],
          [!sel.has(`${col + 1}_${row}`), sx + TW, sy + hh, sx + hw, sy + TH],
          [!sel.has(`${col}_${row + 1}`), sx + hw, sy + TH, sx, sy + hh],
          [!sel.has(`${col - 1}_${row}`), sx, sy + hh, sx + hw, sy],
        ];
        ctx.strokeStyle = `rgba(${rgb},${0.6 + pulse * 0.4})`; ctx.lineWidth = lw;
        for (const [draw, x1, y1, x2, y2] of edges) {
          if (!draw) continue;
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        }
      }
      s.rafId = requestAnimationFrame(() => { s.rafId = null; if (s.selDragging) redraw(); });
    }

    // проход 4 — pulsing hover текущей клетки (синяя обычно, красная в режиме сноса — как ластик в MapEditor)
    if (s.hoverTile && s.mode !== 'view' && !s.selDragging) {
      const { col, row } = s.hoverTile;
      const { x: hsx, y: hsy } = isoToScreen(col, row);
      const isErase = s.mode === 'demolish';
      const pulse = 0.55 + 0.35 * Math.sin(Date.now() / 180);
      const hw = TW / 2, hh = TH / 2;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(hsx + hw, hsy - 4); ctx.lineTo(hsx + TW + 4, hsy + hh);
      ctx.lineTo(hsx + hw, hsy + TH + 4); ctx.lineTo(hsx - 4, hsy + hh);
      ctx.closePath();
      ctx.fillStyle = isErase ? `rgba(229,83,75,${pulse * 0.18})` : `rgba(0,152,234,${pulse * 0.18})`;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(hsx + hw, hsy); ctx.lineTo(hsx + TW, hsy + hh);
      ctx.lineTo(hsx + hw, hsy + TH); ctx.lineTo(hsx, hsy + hh);
      ctx.closePath();
      ctx.fillStyle = isErase ? `rgba(229,83,75,${pulse * 0.25})` : `rgba(0,152,234,${pulse * 0.25})`;
      ctx.fill();
      ctx.strokeStyle = isErase ? `rgba(229,83,75,${0.6 + pulse * 0.4})` : `rgba(0,152,234,${0.6 + pulse * 0.4})`;
      ctx.lineWidth = 2; ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(hsx + hw, hsy + 4); ctx.lineTo(hsx + TW - 4, hsy + hh);
      ctx.lineTo(hsx + hw, hsy + TH - 4); ctx.lineTo(hsx + 4, hsy + hh);
      ctx.closePath();
      ctx.strokeStyle = isErase ? `rgba(255,120,120,${pulse * 0.4})` : `rgba(80,200,255,${pulse * 0.4})`;
      ctx.lineWidth = 1; ctx.stroke();
      ctx.restore();

      s.rafId = requestAnimationFrame(() => { s.rafId = null; if (s.hoverTile) redraw(); });
    }

    ctx.restore();

    // куски, не успевшие в бюджет кадра, дорисовываются в следующих кадрах
    if (layerPending) requestRedraw();
  }

  useEffect(() => {
    const s = state.current;
    // готовые спрайты — перерисовать куски (старые остаются на экране, пока не перерисованы)
    const off = onSpritesReady(() => invalidateLayer());
    return () => {
      off();
      if (s.liveTimer) clearTimeout(s.liveTimer);
      // id обнуляется: иначе после повторного монтирования (StrictMode в разработке) кадры больше не заказываются
      if (s.rafId) cancelAnimationFrame(s.rafId);
      s.rafId = null; s.liveTimer = null;
      if (s.zoomTimer) clearTimeout(s.zoomTimer);
      s.zoomTimer = null;
      for (const lr of [...s.layers.keys()]) dropLayer(lr);
    };
  }, []);

  // смена суток: ступень и свет в окнах сверяются с часами раз в NIGHT_TICK_MS; готовый набор
  // перекрашенных спрайтов (или ночные слои) — перерисовка всей карты
  useEffect(() => {
    const s = state.current;
    s.dayNight = dayNight;
    s.nightOn = dayNight !== 'day';
    const off = onNightChange(() => {
      s.ph = s.nightOn ? shownPhase() : null;
      if (s.nightHold && !nightBusy()) {
        s.nightHold = false;
        if (s.nightHoldTimer) { clearTimeout(s.nightHoldTimer); s.nightHoldTimer = null; }
      }
      if (s.nightOn) updateLit(hourFor(s.dayNight), false);
      applyGround();
      s.listDirty = true; s.fullList = true; invalidateLayer();
    });
    let timer: ReturnType<typeof setInterval> | null = null;
    if (s.nightOn) {
      void ensureNight();
      // набор с прошлого открытия карты ещё жив — рисуем им сразу
      s.ph = shownPhase();
      applyGround();
      nightTick();
      timer = setInterval(nightTick, NIGHT_TICK_MS);
    } else {
      // всегда день: перекрашенные наборы больше не нужны
      setPhase(phaseAt(stepOf(hourFor('day'))));
      s.ph = null; s.nightHold = false;
      applyGround();
    }
    s.listDirty = true; s.fullList = true; invalidateLayer();
    return () => {
      off();
      if (timer) clearInterval(timer);
      if (s.nightHoldTimer) { clearTimeout(s.nightHoldTimer); s.nightHoldTimer = null; }
    };
  }, [dayNight, type]);

  // облака неба грузятся один раз на страницу; пришли — куски перерисовываются уже с ними
  useEffect(() => { let alive = true; loadSky(() => { if (alive) invalidateLayer(); }); return () => { alive = false; }; }, []);

  useEffect(() => {
    const c = fpsRef.current;
    if (!c) return undefined;
    const ctl = startFpsCounter(c);
    fpsCtl.current = ctl;
    return () => { ctl.stop(); fpsCtl.current = null; };
  }, []);

  // roadMap/coords — статические импортированные данные (см. COORDS/ROAD_MAP выше), доступны
  // синхронно уже в самом первом рендере через инициализатор state.current; этот эффект нужен
  // только чтобы пересинхронизировать их, если проп type реально меняется (city<->capital) без
  // полного размонтирования компонента. spriteMap — единственное, что всё ещё грузится живым fetch
  // (регенерируется download-sprites.js при обновлении игры), кэшируем на уровне модуля.
  useEffect(() => {
    const s = state.current;
    // Другая карта имеет другие границы: старые DOM-куски вне новых границ
    // иначе остаются видимыми (например, фрагмент main под островом D1).
    if (s.layerMapKey !== loadKey) {
      for (const r of [...s.layers.keys()]) dropLayer(r);
      s.coarseImg.clear(); s.coarseDirty.clear(); s.cityParts = [];
      s.layerMapKey = loadKey;
    }
    s.roadMap = world?.roadMap ?? ROAD_MAP[type];
    s.coordsList = world?.coordsList ?? COORDS[type];
    s.coords = new Set(s.coordsList.map(c => `${c.x}_${c.y}`));
    s.listDirty = true; s.fullList = true; s.ver++;
    if (Object.keys(s.spriteMap).length === 0) {
      if (spriteMapCache) {
        s.spriteMap = spriteMapCache;
        s.listDirty = true; s.fullList = true; invalidateLayer();
      } else {
        fetch('/sprites/sprite-map.json').then(r => r.json()).then(sm => {
          const map: typeof s.spriteMap = { ...D1_ISLAND_SPRITES, ...D2_ISLAND_SPRITES, ...MAIN_ISLAND_SPRITES };
          for (const [id, info] of Object.entries(sm as Record<string, { atlas: string; frame: any }>)) {
            map[id] = { pngUrl: '/sprites/' + info.atlas, frame: info.frame };
          }
          for (const [id, info] of Object.entries(winterRoadSpriteData)) map[id] = { pngUrl: '/sprites/' + info.atlas, frame: info.frame };
          for (const [id, info] of Object.entries(longNightSpriteData)) map[id] = { pngUrl: '/sprites/' + info.atlas, frame: info.frame };
          spriteMapCache = map;
          s.spriteMap = map;
          s.spriteMapState = 'ready';
          s.listDirty = true; s.fullList = true; invalidateLayer();
        }).catch(() => { s.spriteMapState = 'failed'; }); // без карты спрайтов — плитки-заглушки
      }
    }
  }, [type, mapKey, requestRedraw, world]);

  // данные карты (постройки) — центрируем ЗАНОВО только когда реально переключились на другую карту
  // (другой аккаунт/гильдия, либо city<->capital, см. mapKey), НЕ на каждое обновление buildings —
  // иначе зум/пан сбрасывались бы при любом живом обновлении (завершение стройки и т.п.)
  useEffect(() => {
    const s = state.current;
    rebuildBmap();
    const key = `${type}:${mapKey}`;
    // ВТОРОЙ аргумент computeBounds — полный список клеток карты (лес/дороги/пустые), не только
    // постройки: без него граница карты (и, следом, зум/центрирование) подгонялась только под сами
    // здания — при малом числе построек или 0 (пустой город) карта оказывалась обрезана по краям.
    // s.coordsList — статический импорт (см. COORDS выше), уже доступен на первом рендере, поэтому
    // границы считаются верно сразу, без промежуточного "обрезанного" кадра и без гонки с fetch.
    computeBounds(buildings, s.coordsList);
    if (centeredForRef.current !== key) {
      centeredForRef.current = key;
      s.needsCenter = true;
    }

    // спрайты (в т.ч. общие спрайты стройки) заказываются при сборке draw-list, см. buildDrawList
    s.labelsDirty = true; listChanged(false);

    let attempts = 0;
    const waitCenter = () => {
      const wrap = wrapRef.current;
      if (wrap && wrap.clientWidth > 0) { requestRedraw(); }
      else if (attempts++ < 30) setTimeout(waitCenter, 16);
    };
    waitCenter();
  }, [buildings, type, mapKey, world]);

  // режим и valid-set меняют затемнение зданий — это неподвижный слой; picked-set и цели/очередь/
  // план — только подсветку и бейджи поверх него
  useEffect(() => { listChanged(false); }, [mode]);
  // В Просмотре/Прогнозе/Логе validSet нужен вводу, но не меняет неподвижную картинку.
  useEffect(() => { if (DIM_INAPPLICABLE_MODES.has(mode)) listChanged(false); }, [mode, validSet]);
  useEffect(() => { listChanged(true); }, [lockedCells]);
  useEffect(() => { requestRedraw(); }, [pickedSet, requestRedraw]);
  useEffect(() => { state.current.labelsDirty = true; requestRedraw(); }, [targets, queue, globalPlan, requestRedraw]);
  // пелена: проявляется сразу, а гаснет с задержкой — переход между соседними строками «Плана» её не трогает
  useEffect(() => {
    const el = focusWrapRef.current; if (!el) return;
    const on = !!focusSet && focusSet.size > 0;
    if (on) state.current.focusShown = focusSet;
    el.style.transitionDelay = on ? '0ms' : '120ms';
    el.style.opacity = on ? '1' : '0';
    requestRedraw();
  }, [focusSet, requestRedraw]);

  // ромб из span×span клеток в путь (заливки городов и клеток)
  function diamond(p: Path2D, gx: number, gy: number, span: number) {
    const s = state.current, col = gx - s.x0, row = gy - s.y0;
    const t = isoToScreen(col, row), r = isoToScreen(col + span - 1, row), b = isoToScreen(col + span - 1, row + span - 1), l = isoToScreen(col, row + span - 1);
    p.moveTo(t.x + TW / 2, t.y); p.lineTo(r.x + TW, r.y + TH / 2); p.lineTo(b.x + TW / 2, b.y + TH); p.lineTo(l.x, l.y + TH / 2); p.closePath();
  }

  // заливки клеток и городов собираются в пути по цвету — кадр рисует их одной командой на цвет
  useEffect(() => {
    const s = state.current;
    const fp = new Map<string, { fill: string; stroke?: string; path: Path2D }>();
    for (const f of fills ?? []) {
      const i = f.key.indexOf('_'), gx = +f.key.slice(0, i), gy = +f.key.slice(i + 1);
      const k = `${f.fill}|${f.stroke ?? ''}`;
      let e = fp.get(k);
      if (!e) fp.set(k, e = { fill: f.fill, stroke: f.stroke, path: new Path2D() });
      diamond(e.path, gx, gy, 1);
    }
    s.fillPaths = [...fp.values()];
    const rp = new Map<string, Path2D>();
    for (const r of regions ?? []) { let p = rp.get(r.fill); if (!p) rp.set(r.fill, p = new Path2D()); diamond(p, r.gx, r.gy, r.span); }
    s.regionPaths = [...rp].map(([fill, path]) => ({ fill, path }));
    s.overlayUsed = true;
    requestRedraw();
  }, [fills, regions, buildings, requestRedraw]);

  useEffect(() => {
    const wrap = wrapRef.current; if (!wrap) return;
    const ro = new ResizeObserver(() => { state.current.needsCenter = true; requestRedraw(); });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  // pan/zoom + hover + click
  useEffect(() => {
    const wrap = wrapRef.current, canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const s = state.current;
    // После смены обработчика старый жест отменён cleanup: убираем его живую подсветку.
    requestRedraw();

    const cancelCamera = () => {
      s.inertia = null; s.pan = [];
      const cam = camRef.current;
      // Отменяем и наезд, который уже запрошен, но ещё не попал в первый кадр.
      if (!s.anim && (!cam || cam.key === s.camKey)) return;
      s.anim = null;
      if (cam) s.camKey = cam.key;
      cb.current.onCameraCancel?.();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (s.loading || e.deltaY === 0) return;
      cancelCamera();
      const rect = wrap.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      // уже на самом мелком масштабе и крутят наружу — дальше только общая карта
      if (e.deltaY > 0 && s.scale <= minRef.current * 1.001 && onZoomOutRef.current) { onZoomOutRef.current(); return; }
      const newScale = Math.max(minRef.current, Math.min(MAX_SCALE, s.scale * factor));
      s.ox = mx + (s.ox - mx) * (newScale / s.scale);
      s.oy = my + (s.oy - my) * (newScale / s.scale);
      s.scale = newScale;
      clampPan();
      requestRedraw();
    };

    let downX = 0, downY = 0, moved = false, downOnMap = false, touchOnMap = false, touchSuppressed = false;
    const isBatch = () => BATCHABLE.includes(s.mode);
    // mousemove/mouseup слушаются на window (чтобы пан и кисть не обрывались за краем карты), поэтому
    // наведение и клик считаем «по карте», только если курсор над самой картой, а не над тем, что
    // лежит поверх неё (палитра инструментов внизу, её подсказки), и если нажатие началось на карте
    const overMap = (e: MouseEvent) => e.target instanceof Node && wrap.contains(e.target);
    const onMouseDown = (e: MouseEvent) => {
      if (s.loading || performance.now() < s.ignoreMouseUntil) return;
      cancelCamera();
      downOnMap = true;
      if (e.button === 2 || !isBatch()) {
        s.dragging = true; moved = false;
        downX = e.clientX; downY = e.clientY;
        s.dx = e.clientX - s.ox; s.dy = e.clientY - s.oy;
      } else if (e.button === 0) {
        const rect = wrap.getBoundingClientRect();
        s.selStart = screenToGrid(e.clientX - rect.left, e.clientY - rect.top);
        s.selCur = null; s.selDragging = false;
      }
    };
    const onMouseMove = (e: MouseEvent) => {
      // Лоадер находится внутри wrap: события над ним доходят до window, но это ещё не карта.
      // Не выбираем скрытые города и не запускаем предзагрузку их панелей под заставкой.
      if (s.loading || performance.now() < s.ignoreMouseUntil) return;
      if (s.dragging) {
        if (Math.abs(e.clientX - downX) > 3 || Math.abs(e.clientY - downY) > 3) moved = true;
        s.ox = e.clientX - s.dx; s.oy = e.clientY - s.dy;
        clampPan(); panSample(); requestRedraw();
      } else if (s.selStart) {
        const rect = wrap.getBoundingClientRect();
        const t = screenToGrid(e.clientX - rect.left, e.clientY - rect.top);
        const moved2 = !s.selCur || t.col !== s.selCur.col || t.row !== s.selCur.row;
        if (moved2) {
          if (!s.selDragging && (t.col !== s.selStart.col || t.row !== s.selStart.row)) s.selDragging = true;
          s.selCur = t;
          if (s.selDragging) requestRedraw();
        }
      }
      if (s.mode !== 'view' && !s.selDragging) {
        const rect = wrap.getBoundingClientRect();
        if (overMap(e) && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const t = screenToGrid(e.clientX - rect.left, e.clientY - rect.top);
          const valid = t.col >= 0 && t.col < s.cols && t.row >= 0 && t.row < s.rows && s.validSet.has(`${t.gx}_${t.gy}`);
          const changed = !s.hoverTile || s.hoverTile.gx !== t.gx || s.hoverTile.gy !== t.gy;
          const next = valid ? t : null;
          if (changed || (!s.hoverTile) !== (!next)) { s.hoverTile = next; requestRedraw(); }
        } else if (s.hoverTile) { s.hoverTile = null; requestRedraw(); }
      } else if (s.selDragging && s.hoverTile) { s.hoverTile = null; requestRedraw(); }

      // hover для подмены текста бейджа стройки на время до конца — работает всегда, в т.ч. в
      // режиме "Просмотр", не завязан на validSet
      if (!s.dragging && !s.selDragging) {
        const rect = wrap.getBoundingClientRect();
        if (overMap(e) && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const t = screenToGrid(e.clientX - rect.left, e.clientY - rect.top);
          const inBounds = t.col >= 0 && t.col < s.cols && t.row >= 0 && t.row < s.rows;
          const gx = inBounds ? t.gx : null, gy = inBounds ? t.gy : null;
          if (s.badgeHoverGx !== gx || s.badgeHoverGy !== gy) { s.badgeHoverGx = gx; s.badgeHoverGy = gy; requestRedraw(); }
          if (s.hoverGx !== t.gx || s.hoverGy !== t.gy) { s.hoverGx = t.gx; s.hoverGy = t.gy; cb.current.onHoverCell?.(t.gx, t.gy); }
        } else if (s.badgeHoverGx !== null || s.badgeHoverGy !== null) { s.badgeHoverGx = null; s.badgeHoverGy = null; requestRedraw(); }
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (s.dragging && moved) startInertia();
      s.dragging = false;
      if (s.loading || performance.now() < s.ignoreMouseUntil) { downOnMap = false; return; }
      if (!downOnMap) return;
      downOnMap = false;
      if (s.selStart && e.button === 0) {
        const t1 = s.selStart, t2 = s.selCur ?? s.selStart;
        const c1 = Math.min(t1.col, t2.col), c2 = Math.max(t1.col, t2.col);
        const r1 = Math.min(t1.row, t2.row), r2 = Math.max(t1.row, t2.row);
        const picks: { x: number; y: number }[] = [];
        for (let col = c1; col <= c2; col++) {
          for (let row = r1; row <= r2; row++) {
            const gx = s.x0 + col, gy = s.y0 + row;
            if (s.validSet.has(`${gx}_${gy}`)) picks.push({ x: gx, y: gy });
          }
        }
        for (const p of picks) onPick(p.x, p.y);
        // кисть без протяжки — обычный клик: закрытая секция или клик мимо действий
        if (!picks.length && !s.selDragging) {
          const sectionId = s.lockedCells.get(`${t1.gx}_${t1.gy}`);
          if (sectionId) onUnlockCell?.(sectionId); else cb.current.onTap?.(t1.gx, t1.gy);
        }
        s.selStart = null; s.selCur = null; s.selDragging = false;
        requestRedraw();
      } else if (!moved && e.button === 0 && overMap(e)) {
        const rect = wrap.getBoundingClientRect();
        const t = screenToGrid(e.clientX - rect.left, e.clientY - rect.top);
        const key = `${t.gx}_${t.gy}`;
        // клик по закрытой секции — ВСЕГДА (в любом режиме, включая "Просмотр") предложение
        // разблокировать, вместо обычного onPick (действия build/upgrade/etc там не применимы)
        const sectionId = s.lockedCells.get(key);
        if (sectionId) onUnlockCell?.(sectionId);
        else if (s.mode !== 'view' && s.validSet.has(key)) onPick(t.gx, t.gy);
        else cb.current.onTap?.(t.gx, t.gy);
      }
    };
    const onLeave = () => {
      if (s.hoverGx !== null) { s.hoverGx = null; s.hoverGy = null; cb.current.onHoverCell?.(null, null); }
      if (s.hoverTile) { s.hoverTile = null; requestRedraw(); }
      if (s.badgeHoverGx !== null || s.badgeHoverGy !== null) { s.badgeHoverGx = null; s.badgeHoverGy = null; requestRedraw(); }
    };
    const onCtxMenu = (e: Event) => e.preventDefault();

    // ── тачскрин: тот же набор жестов, что и мышью — один палец панорамирует (в режиме "Просмотр"/
    // "Перемещение") или тянет кисть выбора (в batch-режимах — Улучшение/План/Строительство/Снос/
    // Реконструкция/Реновация), два пальца — pinch-to-zoom. preventDefault везде, иначе браузер сам
    // начинает скроллить/зумить страницу вместо канваса.
    const touchDist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const touchMid = (t: TouchList, rect: DOMRect) => ({
      x: (t[0].clientX + t[1].clientX) / 2 - rect.left,
      y: (t[0].clientY + t[1].clientY) / 2 - rect.top,
    });
    const onTouchStart = (e: TouchEvent) => {
      s.ignoreMouseUntil = performance.now() + 750;
      if (s.loading) { touchOnMap = false; e.preventDefault(); return; }
      if (!touchOnMap) { touchSuppressed = false; moved = false; }
      touchOnMap = true;
      cancelCamera();
      if (e.touches.length >= 2) {
        e.preventDefault();
        touchSuppressed = true; moved = true;
        s.dragging = false; s.selStart = null; s.selCur = null; s.selDragging = false;
        if (e.touches.length !== 2) { s.pinchDist = null; return; }
        s.pinchDist = touchDist(e.touches);
        const rect = wrap.getBoundingClientRect();
        const mid = touchMid(e.touches, rect);
        s.pinchMidX = mid.x; s.pinchMidY = mid.y;
      } else if (e.touches.length === 1) {
        e.preventDefault();
        if (touchSuppressed) return;
        const t0 = e.touches[0];
        if (isBatch()) {
          const rect = wrap.getBoundingClientRect();
          s.selStart = screenToGrid(t0.clientX - rect.left, t0.clientY - rect.top);
          s.selCur = null; s.selDragging = false;
        } else {
          s.dragging = true; moved = false;
          downX = t0.clientX; downY = t0.clientY;
          s.dx = t0.clientX - s.ox; s.dy = t0.clientY - s.oy;
        }
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (s.loading || !touchOnMap) { e.preventDefault(); return; }
      if (e.touches.length === 2 && s.pinchDist != null) {
        e.preventDefault();
        const rect = wrap.getBoundingClientRect();
        const dist = touchDist(e.touches), mid = touchMid(e.touches, rect);
        const factor = dist / s.pinchDist;
        // упёрлись в самый мелкий масштаб и продолжают сводить пальцы — уход на общую карту
        s.pinchOut = s.scale <= minRef.current * 1.001 && factor < 1 ? s.pinchOut * factor : 1;
        if (s.pinchOut < 0.75 && onZoomOutRef.current) { s.pinchDist = null; s.pinchOut = 1; onZoomOutRef.current(); return; }
        const newScale = Math.max(minRef.current, Math.min(MAX_SCALE, s.scale * factor));
        // зум, привязанный к текущей средней точке двух пальцев (она не "уезжает" на экране)
        s.ox = mid.x + (s.ox - mid.x) * (newScale / s.scale);
        s.oy = mid.y + (s.oy - mid.y) * (newScale / s.scale);
        s.scale = newScale;
        // плюс пан — если сама средняя точка сдвинулась между кадрами (два пальца двигаются вместе,
        // не только сближаются/расходятся) — это и есть двупальцевое перемещение карты, нужное в
        // batch-режимах, где один палец занят кистью выбора
        if (s.pinchMidX != null && s.pinchMidY != null) {
          s.ox += mid.x - s.pinchMidX;
          s.oy += mid.y - s.pinchMidY;
        }
        s.pinchDist = dist;
        s.pinchMidX = mid.x; s.pinchMidY = mid.y;
        clampPan();
        requestRedraw();
        return;
      }
      if (e.touches.length !== 1 || touchSuppressed) return;
      e.preventDefault();
      const t0 = e.touches[0];
      if (s.dragging) {
        if (Math.abs(t0.clientX - downX) > 3 || Math.abs(t0.clientY - downY) > 3) moved = true;
        s.ox = t0.clientX - s.dx; s.oy = t0.clientY - s.dy;
        clampPan(); panSample(); requestRedraw();
      } else if (s.selStart) {
        const rect = wrap.getBoundingClientRect();
        const t = screenToGrid(t0.clientX - rect.left, t0.clientY - rect.top);
        const moved2 = !s.selCur || t.col !== s.selCur.col || t.row !== s.selCur.row;
        if (moved2) {
          if (!s.selDragging && (t.col !== s.selStart.col || t.row !== s.selStart.row)) s.selDragging = true;
          s.selCur = t;
          if (s.selDragging) requestRedraw();
        }
      }
      // тот же бейдж-hover, что и у мыши — держишь палец на строящемся здании, видишь время до конца
      const rect = wrap.getBoundingClientRect();
      const t = screenToGrid(t0.clientX - rect.left, t0.clientY - rect.top);
      const inBounds = t.col >= 0 && t.col < s.cols && t.row >= 0 && t.row < s.rows;
      const gx = inBounds ? t.gx : null, gy = inBounds ? t.gy : null;
      if (s.badgeHoverGx !== gx || s.badgeHoverGy !== gy) { s.badgeHoverGx = gx; s.badgeHoverGy = gy; requestRedraw(); }
    };
    const resetTouch = () => {
      touchOnMap = false;
      s.pinchDist = null; s.pinchMidX = null; s.pinchMidY = null; s.pinchOut = 1;
      s.dragging = false;
      s.selStart = null; s.selCur = null; s.selDragging = false;
      s.badgeHoverGx = null; s.badgeHoverGy = null;
      requestRedraw();
    };
    const onTouchCancel = () => {
      s.ignoreMouseUntil = performance.now() + 750;
      touchSuppressed = true; moved = true; downOnMap = false;
      resetTouch();
    };
    const onTouchEnd = (e: TouchEvent) => {
      s.ignoreMouseUntil = performance.now() + 750;
      if (s.loading || !touchOnMap) { touchOnMap = false; return; }
      if (e.touches.length > 0) { s.pinchDist = null; s.pinchMidX = null; s.pinchMidY = null; return; }
      // Вся последовательность multi-touch — только камера, последний палец не становится тапом.
      if (touchSuppressed) { resetTouch(); return; }
      s.pinchDist = null; s.pinchMidX = null; s.pinchMidY = null;
      if (s.dragging && moved) startInertia();
      s.dragging = false;
      if (s.selStart) {
        const t1 = s.selStart, t2 = s.selCur ?? s.selStart;
        const c1 = Math.min(t1.col, t2.col), c2 = Math.max(t1.col, t2.col);
        const r1 = Math.min(t1.row, t2.row), r2 = Math.max(t1.row, t2.row);
        const picks: { x: number; y: number }[] = [];
        for (let col = c1; col <= c2; col++) {
          for (let row = r1; row <= r2; row++) {
            const gx = s.x0 + col, gy = s.y0 + row;
            if (s.validSet.has(`${gx}_${gy}`)) picks.push({ x: gx, y: gy });
          }
        }
        for (const p of picks) onPick(p.x, p.y);
        // кисть без протяжки — обычный клик: закрытая секция или клик мимо действий
        if (!picks.length && !s.selDragging) {
          const sectionId = s.lockedCells.get(`${t1.gx}_${t1.gy}`);
          if (sectionId) onUnlockCell?.(sectionId); else cb.current.onTap?.(t1.gx, t1.gy);
        }
        s.selStart = null; s.selCur = null; s.selDragging = false;
      } else if (!moved && e.changedTouches.length) {
        const rect = wrap.getBoundingClientRect();
        const ct = e.changedTouches[0];
        const t = screenToGrid(ct.clientX - rect.left, ct.clientY - rect.top);
        const key = `${t.gx}_${t.gy}`;
        const sectionId = s.lockedCells.get(key);
        if (sectionId) onUnlockCell?.(sectionId);
        else if (s.mode !== 'view' && s.validSet.has(key)) onPick(t.gx, t.gy);
        else cb.current.onTap?.(t.gx, t.gy);
      }
      touchOnMap = false;
      s.badgeHoverGx = null; s.badgeHoverGy = null;
      requestRedraw();
    };

    wrap.addEventListener('wheel', onWheel, { passive: false });
    wrap.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    wrap.addEventListener('mouseleave', onLeave);
    wrap.addEventListener('contextmenu', onCtxMenu);
    wrap.addEventListener('touchstart', onTouchStart, { passive: false });
    wrap.addEventListener('touchmove', onTouchMove, { passive: false });
    wrap.addEventListener('touchend', onTouchEnd, { passive: false });
    wrap.addEventListener('touchcancel', onTouchCancel, { passive: false });

    return () => {
      wrap.removeEventListener('wheel', onWheel);
      wrap.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      wrap.removeEventListener('mouseleave', onLeave);
      wrap.removeEventListener('contextmenu', onCtxMenu);
      wrap.removeEventListener('touchstart', onTouchStart);
      wrap.removeEventListener('touchmove', onTouchMove);
      wrap.removeEventListener('touchend', onTouchEnd);
      wrap.removeEventListener('touchcancel', onTouchCancel);
      // SSE или смена инструмента могут заменить обработчик посреди жеста. Его старые
      // координаты не должны остаться в ref и продолжить пан/кисть уже в новом обработчике.
      if (touchOnMap) s.ignoreMouseUntil = performance.now() + 750;
      touchOnMap = false; touchSuppressed = true; downOnMap = false; moved = true;
      s.dragging = false;
      s.pinchDist = null; s.pinchMidX = null; s.pinchMidY = null; s.pinchOut = 1;
      s.selStart = null; s.selCur = null; s.selDragging = false;
      s.hoverTile = null; s.badgeHoverGx = null; s.badgeHoverGy = null;
      s.overlayUsed = true;
    };
  }, [onPick, requestRedraw, onUnlockCell]);

  // ход загрузки карты для лоадера (опрашивается раз в 100 мс, пока карта грузится). Шкала: данные
  // страницы — уже позади (DATA_SHARE), дальше атласы, нарезка спрайтов и, если сейчас ночь, перекраска
  // спрайтов под ночь. Всё готово — loadReady и кадр: он нарисует видимые куски разом и снимет loading
  const loadTick = useCallback((): MapLoadState | null => {
    const s = state.current;
    if (!s.loading) return null;
    if (s.loadReady) return { pct: 1, text: 'Отрисовка…' };
    const timeout = performance.now() - s.loadStart > loadTimeoutMs;
    const at = (x: number) => DATA_SHARE + (1 - DATA_SHARE) * x;
    // спрайты карты ещё не известны: нет sprite-map.json или draw-list ещё ни разу не собран
    if ((s.spriteMapState === 'loading' || (s.listDirty && !s.wantKeys.length)) && !timeout) return { pct: at(0), text: 'Карта спрайтов…' };
    const keys = s.wantKeys, n = keys.length;
    let ready = 0;
    const atlasOk = new Map<string, boolean>(); // атлас → все его кадры уже готовы
    for (const k of keys) {
      const ok = spriteSettled(k.id, k.tw);
      if (ok) ready++;
      atlasOk.set(k.url, (atlasOk.get(k.url) ?? true) && ok);
    }
    let atl = 0;
    for (const [url, ok] of atlasOk) if (ok || atlasFetched(url)) atl++;
    const na = atlasOk.size, frac = (a: number, b: number) => (b ? a / b : 1);
    const nightNeeded = s.nightOn && !phaseAt(stepOf(hourFor(s.dayNight))).isDay;
    let graded = 0, nightDone = true;
    if (nightNeeded) {
      for (const k of keys) if (gradedSprite(k.id, k.tw)) graded++;
      nightDone = !!s.ph && (graded === n || (ready === n && nightMetaSettled() && !nightBusy()));
    }
    if ((ready === n && nightDone) || timeout) {
      s.loadReady = true;
      requestRedraw();
      return { pct: 1, text: 'Отрисовка…' };
    }
    const pct = nightNeeded
      ? 0.45 * frac(atl, na) + 0.35 * frac(ready, n) + 0.05 * (nightMetaSettled() ? 1 : 0) + 0.15 * frac(graded, n)
      : 0.55 * frac(atl, na) + 0.45 * frac(ready, n);
    const text = ready < n ? `Атласы ${atl} / ${na} · спрайты ${ready} / ${n}` : `Ночная подсветка ${graded} / ${n}`;
    // шкала не откатывается назад, если пересборка draw-list добавила спрайтов
    s.loadPct = Math.max(s.loadPct, at(pct));
    return { pct: s.loadPct, text };
  }, [requestRedraw, loadTimeoutMs]);

  // Анимация отделена от кэшированных кусков карты: кадры не пересобирают здания и карту.
  useEffect(() => {
    if (district !== 'd2') return;
    const canvas=energyCanvasRef.current, wrap=wrapRef.current;
    if (!canvas || !wrap) return;
    const localPlots=new Set(districtCoordsFor('d2').map(p => `${p.x-2000},${p.y}`));
    const regions=world?.regions ?? [{gx:2000,gy:0,span:22}];
    const networks=regions.flatMap(region => {
      const core=[...localPlots].filter(k => { const [x,y]=k.split(',').map(Number); return x>=3&&x<=9&&y>=3&&y<=9; });
      if (core.length && core.every(k => {const [x,y]=k.split(',').map(Number);return lockedCells.has(`${region.gx+x}_${region.gy+y}`)})) return [];
      const splitters=buildings.filter(b => b.id==='SER_grand_prism.png' && b.x>=region.gx && b.x<region.gx+13 && b.y>=region.gy && b.y<region.gy+13).map(b=>({x:b.x-region.gx,y:b.y-region.gy}));
      const runs=energyRuns(splitters,localPlots);
      const reached=[...localPlots].flatMap(key=>{
        const [x,y]=key.split(',').map(Number);let axes=0, distance=Infinity;
        for(const run of runs){
          const along=run.dx ? (x-run.x)*run.dx : (y-run.y)*run.dy;
          if((run.dx ? y===run.y : x===run.x) && along>0 && along<=run.length){axes|=run.dx?1:2;distance=Math.min(distance,run.distance+along-.5)}
        }
        return axes?[{x,y,axes,distance}]:[];
      });
      return [{region,runs,reached}];
    });
    const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf=0,last=0;
    const draw=(now:number) => {
      if(now-last<(reduced?150:32)){raf=requestAnimationFrame(draw);return} last=now;
      const w=wrap.clientWidth,h=wrap.clientHeight,dpr=Math.min(window.devicePixelRatio || 1,2);
      if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);canvas.style.width=`${w}px`;canvas.style.height=`${h}px`}
      const ctx=canvas.getContext('2d'); if(!ctx)return;
      ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);
      const s=state.current;ctx.setTransform(s.scale*dpr,0,0,s.scale*dpr,s.ox*dpr,s.oy*dpr);
      const travel=reduced?0:((now/1000)%12)*2+0.6*Math.sin(4*Math.PI*((now/1000)%12)/12);
      const point=(x:number,y:number)=>{const p=isoToScreen(x-s.x0,y-s.y0);return {x:p.x+TW/2,y:p.y+TH/2}};
      for(const {region,runs,reached} of networks){
        const center=point(region.gx+6,region.gy+6), screenX=s.ox+center.x*s.scale, screenY=s.oy+center.y*s.scale;
        const radius=7*TW*s.scale;
        if(screenX+radius<0 || screenX-radius>w || screenY+radius<0 || screenY-radius>h) continue;
        for(const run of runs){
        const source=run.x===6&&run.y===6, start=source ? .44 : .27;
        for(let t=start;t<run.length;t+=.1){
          const end=Math.min(run.length,t+.1),mid=(t+end)/2,x=run.x+run.dx*mid,y=run.y+run.dy*mid;
          if(localPlots.has(`${Math.round(x)},${Math.round(y)}`))continue;
          const intervals=run.dx?energyLand.rows[run.y]:energyLand.columns[run.x],value=run.dx?x:y;
          if(!intervals?.some(([a,b])=>value>=a&&value<=b))continue;
          const a=point(region.gx+run.x+run.dx*t,region.gy+run.y+run.dy*t), b=point(region.gx+run.x+run.dx*end,region.gy+run.y+run.dy*end);
          const behind=(travel-(run.distance+mid)+48)%24, glow=Math.exp(-behind/1.428);
          ctx.lineCap='round';ctx.lineWidth=TW*.045;ctx.strokeStyle=`rgba(92,214,255,${.2+.65*glow})`;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
          if(glow>.1){ctx.lineWidth=TW*.014;ctx.strokeStyle=`rgba(223,251,255,${Math.min(.9,glow)})`;ctx.stroke()}
        }
      }
      for(const tile of reached){
        const p=isoToScreen(region.gx+tile.x-s.x0,region.gy+tile.y-s.y0);
        const behind=(travel-tile.distance+48)%24, glow=Math.exp(-behind/2.142), both=tile.axes===3;
        ctx.lineWidth=TW*.025;ctx.lineJoin='round';ctx.strokeStyle=both?`rgba(255,215,100,${.22+.65*glow})`:`rgba(130,234,255,${.22+.65*glow})`;
        ctx.beginPath();ctx.moveTo(p.x+TW/2,p.y);ctx.lineTo(p.x+TW,p.y+TH/2);ctx.lineTo(p.x+TW/2,p.y+TH);ctx.lineTo(p.x,p.y+TH/2);ctx.closePath();ctx.stroke();
        // Подпись относится к жилым и коммерческим зданиям на открытой клетке;
        // на общем отдалённом плане она скрыта, чтобы текст не сливался.
        if (TW*s.scale>=24 && !lockedCells.has(`${region.gx+tile.x}_${region.gy+tile.y}`)) {
          const label=both?'+50%':'+25%', x=p.x+TW/2, y=p.y+TH*.84;
          ctx.font=`bold ${TW*.15}px system-ui, sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';
          const width=ctx.measureText(label).width+TW*.11, height=TW*.19;
          ctx.fillStyle='rgba(9,24,44,.86)';ctx.beginPath();ctx.roundRect(x-width/2,y-height/2,width,height,height*.25);ctx.fill();
          ctx.fillStyle=both?'#ffd36b':'#9deeff';ctx.fillText(label,x,y);
        }
      }}
      raf=requestAnimationFrame(draw);
    };
    raf=requestAnimationFrame(draw);
    return ()=>cancelAnimationFrame(raf);
  }, [district, world, buildings, lockedCells]);

  const cursor = mode !== 'view' ? 'crosshair' : 'grab';

  return (
    <div ref={wrapRef} style={{ flex: 1, position: 'relative', overflow: 'hidden', cursor, background: state.current.sky, border: '1px solid var(--border)', touchAction: 'none' }}>
      <div ref={layersRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }} />
      <canvas ref={energyCanvasRef} style={{ display: district === 'd2' ? 'block' : 'none', position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} />
      <canvas ref={canvasRef} style={{ display: 'block', position: 'absolute', left: 0, top: 0 }} />
      <div ref={focusWrapRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0, transition: 'opacity 180ms ease' }}
        onTransitionEnd={() => { if (focusWrapRef.current?.style.opacity === '0') state.current.focusShown = null; }}>
        <div ref={focusVeilRef} style={{ position: 'absolute', inset: 0, background: state.current.sky, opacity: 0.88 }} />
        <canvas ref={focusCanvasRef} style={{ display: 'block', position: 'absolute', left: 0, top: 0 }} />
      </div>
      <canvas ref={fpsRef} />
      <MapLoadOverlay tick={loadTick} runKey={loadKey} onState={onLoadState} external={externalLoader} />
    </div>
  );
}
