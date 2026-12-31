import { mainIslandRects, d1IslandRects, d2IslandRects } from '../cityIsland';
import { CITY_DISTRICTS, buildingDistrict, districtCoordsFor, districtRoadsFor, districtOf, districtOffset, projectDistrict, type CityDistrict } from '../cityDistricts';
import { memo, useState, useEffect, useMemo, useCallback, useRef, startTransition, type DragEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Box, Button, Flash, Heading, IconButton, Octicon, Text, TextInput } from '@primer/react';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, DotFillIcon, PlusIcon, SyncIcon, XIcon, ZapIcon } from '@primer/octicons-react';
import { api, type CityBoosterRow, type CityActiveBooster, type BuildingDef, type CityActionLogRow, type CityWorldRow, type ForecastEvent, type ForecastUpgradeCap, type GlobalUpgradeRule, type MapSection, type PolicyCabinet } from '../api';
import { CityActionsCanvas, REGION_FADE, type CityActionMode, type MapCamera, type MapView, type MapLoadState, type WorldLayout, type CellFill, type RegionFill } from '../components/CityActionsCanvas';
import { CityMapCity, CityHead, cityStatsFor, computePolicyMultiplier, buildingName, buildingCat, buildPriceAt, familyId, isCriteriaUnmet, criteriaReason, logLabel, cityCellSets, validCellsFor, type CityMapState, type CityCellSets } from './CityMapCity';
import { DayNightMenu } from '../components/DayNightMenu';
import { useMapDayNight } from '../hooks/useMapDayNight';
import {
  MapPalette, MapBrushLevel, MapIslandSwitch, PanelShell, StatsPanel, WalletTop, type Wallet, Row, Val, Caption, Empty, Thumb, BadgeThumb, Summary, Tile, SumLine, PlanBar, fillOf,
  SWAP, LogPanel, ForecastPanel, ForecastCapNote, QueuePanel, PendingList, DemolishPanel, ReconstructPanel, RenovatePanel, MasterplanBar, ItemIcon, Glyph, BuildItem, fmtUp, boosterCard, fmtTimeLeft, FooterButton, CancelButton, FILL_DONE, FILL_WIP, FILL_ATTENTION, type PanelMode,
} from './cityMapPanels';
import { MapPanelWindow } from '../components/MapPanelWindow';
import { CoinValue } from '../components/Icons';
import { upgradeStep, statsCatalog, type BuildingParam } from '../cityStats';
import { LoadError } from '../components/LoadError';
import { MapLoader, DATA_SHARE } from '../components/MapLoader';
import { useFlash } from '../hooks/useFlash';
import { useAsk } from '../hooks/useAsk';
import { useNarrow } from '../hooks/useNarrow';
import { useResumableRefresh } from '../hooks/useResumableRefresh';
import { knownItemName } from '../hooks/useItemCatalog';
import { onServerEvent } from '../serverEvents';
import { fmt } from '../utils';
import cityCoordsData from '../data/city-coords.json';
import cityRoadMapData from '../data/road-map.json';

const COORDS = cityCoordsData as { x: number; y: number }[];
const ROAD_MAP = cityRoadMapData as Record<string, { asset: string; big?: boolean }>;
// Города стоят сеткой: 22 клетки земли и прежний зазор в 3 клетки.
const SPAN = 22, STEP = 25;
const TH_K = 434 / 753;
// город шире этой доли экрана — сайдбар и шапка переходят к нему; уже LEAVE — обратно ко всем городам
const ENTER_SHARE = 0.5, LEAVE_SHARE = 0.42;
// город шире этой доли экрана (или под курсором дольше WARM_HOVER_MS) — его данные грузятся заранее, скрыто
const WARM_SHARE = 0.3, WARM_HOVER_MS = 250;
const FADE = REGION_FADE;
// клетки «Строительства»: монет хватает / стройка подождёт монет (жёлтый как у отложенной стройки, но светлее)
const CELL_OK = 'rgba(46,160,67,.32)', CELL_SHORT = 'rgba(212,167,44,.42)';
// заглушка на время загрузки города: видна, только пока в слоте нет ничего, кроме неё
const HIDE_WHEN_FILLED = { '&:not(:only-child)': { display: 'none' } } as const;
const ACTION_TABS = new Set<CityActionMode>(['build', 'move', 'demolish', 'reconstruct', 'renovate']);

// Панель присылает и цены, и остатки, и состояния кнопок. При этом геометрия мира часто
// прежняя: сохраняем её ссылки, чтобы эти обновления не пересобирали слои canvas.
function useStableMapRows<T extends object>(rows: T[]): T[] {
  const previous = useRef(rows);
  const old = previous.current;
  if (old.length !== rows.length || rows.some((row, i) => {
    const keys = Object.keys(row) as (keyof T)[];
    return keys.length !== Object.keys(old[i]).length || keys.some(k => row[k] !== old[i][k]);
  })) previous.current = rows;
  return previous.current;
}

// Публикация модели редактора обновляет карту, но не должна заново рисовать его же сайдбар.
const WorldCityEditor = memo(CityMapCity);
const WorldMapPalette = memo(MapPalette);

// Равные наборы клеток не должны сбрасывать кэши canvas при загрузке остатков/кнопок панели.
function useStableMapSet<T>(value: Set<T> | null): Set<T> | null {
  const previous = useRef(value), old = previous.current;
  if (old !== value && (!old || !value || old.size !== value.size || [...value].some(k => !old.has(k)))) previous.current = value;
  return previous.current;
}

// Просмотру хватает общего снимка; обновление города остаётся живым и возобновляемым.
function SnapshotCityHead({ onUpdated, ...props }: Omit<Parameters<typeof CityHead>[0], 'refreshing' | 'onRefresh'> & { onUpdated: () => Promise<void> }) {
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useResumableRefresh(`cityRefresh:${props.name}`, () => { void onUpdated(); });
  const refresh = async () => {
    setRefreshing(true); setError('');
    try {
      const result = await api.cityRefresh(props.name);
      if (result.ok) await onUpdated();
      else setError(result.error ?? 'Ошибка обновления');
    } catch (e) { setError(String(e)); } finally { setRefreshing(false); }
  };
  return <><CityHead {...props} refreshing={refreshing} onRefresh={refresh} />{error && <Flash variant="danger">{error}</Flash>}</>;
}

// Страница «Города»: одна карта всех городов на движке карты города (CityActionsCanvas), без отдельной
// страницы города. Издалека сайдбар показывает все города сразу, а когда город у центра экрана шире
// половины экрана (З1), шапка и сайдбар переходят к нему (CityMapCity без своей карты, через порталы), и
// всё, что умеет карта города, работает в его клетках. Зум непрерывный: карта та же, меняется только
// детализация (см. BADGE_PX/COARSE_PX в движке). Список городов обновляется сам: бот присылает свежие
// постройки событием city в общем потоке /api/events.

const isBuilding = (b: { end?: string | null }) => !!b.end && new Date(b.end).getTime() > Date.now();
const topBuilding = (r: CityWorldRow) => [...r.buildings].sort((a, b) => (Number(b.level) || 0) - (Number(a.level) || 0))[0]?.id;

// сводка всех городов (ни один город не выбран). Действия на карте работают на любом масштабе:
// клик или кисть по клеткам любых городов выполняет код карты города для каждого из них
const ACT = ' Кликните или проведите кистью по клеткам любых городов, хоть нескольких сразу: каждый город выполнит это по правилам своей карты, справа откроется его панель.';
// подсказка «Показателей» открытого города — та же, что у его панели
const HINT_VIEW = 'Цифры города по формулам игры: сейчас и после выполнения всех планов и очереди.';
const FAR_HINT: Partial<Record<PanelMode, string>> = {
  view: 'Все города по доходу. Порядок меняется перетаскиванием. Клик по городу на карте или в списке открывает его панель, приближение тоже.',
  upgrade: 'Издалека правится только общий план: клик или кисть по зданию ставит правило «этот тип зданий во всех городах — до уровня кисти» (уровень справа от дока). Личный план города — вблизи, когда открыт город.',
  queue: 'Ручные очереди улучшений всех городов. Каждый клик по зданию добавляет уровень в очередь его города.' + ACT,
  forecast: 'Что бот запустит в ближайшие трое суток во всех городах, одной лентой.',
  log: 'Последние действия во всех городах, и бота, и ручные.',
  build: 'Выберите здание в списке: пустые клетки всех городов, где его ещё можно построить, принимают его. Если монет не хватает, стройка подождёт их и бот построит сам.' + ACT,
  move: 'Кликните здание, затем пустую клетку того же города.' + ACT,
  demolish: 'Монеты за снос не возвращаются.' + ACT,
  reconstruct: 'Подсвечены здания, которые умеют реконструироваться: готовое отмечается к выполнению, неготовое встаёт в план.' + ACT,
  renovate: 'Подсвечены здания, готовые к реновации.' + ACT,
  boosters: 'Выберите ускоритель, затем кликайте города: каждый клик ставит один в конец очереди города. Города, где его нет на складе, погашены. В очередь ускорители уходят только по «Применить».',
};

export function CityWorld() {
  const narrow = useNarrow();
  const [params, setParams] = useSearchParams();
  const [district, setDistrict] = useState<CityDistrict>(() => params.get('district') === 'd2' ? 'd2' : params.get('district') === 'd1' ? 'd1' : 'main');
  const COORDS = useMemo(() => districtCoordsFor(district).map(p => ({ ...p, x: p.x - districtOffset(district) })), [district]);
  const ROAD_MAP = useMemo(() => districtRoadsFor(district), [district]);
  const navigate = useNavigate();
  const [mode, setMode] = useState<CityActionMode>('view');
  const modeRef = useRef(mode); modeRef.current = mode;
  const [dayNight, setDayNight] = useMapDayNight();
  const { flash, showFlash } = useFlash();
  const ask = useAsk();
  const [panelCollapsed, setPanelCollapsed] = useState(false);

  const [rows, setRows] = useState<CityWorldRow[]>([]);
  const [order, setOrder] = useState<string[]>([]);
  const [loadErr, setLoadErr] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [resourcesLoaded, setResourcesLoaded] = useState(false);
  const [dataPending, setDataPending] = useState(true);
  const [startupReady, setStartupReady] = useState(false);
  const [startupProgress, setStartupProgress] = useState<MapLoadState>({ pct: 0, text: 'Данные городов…' });
  const onMapLoadState = useCallback((state: MapLoadState | null) => {
    if (startupReady) return;
    if (state === null) setStartupReady(true);
    else setStartupProgress(prev => prev.pct === state.pct && prev.text === state.text ? prev : state);
  }, [startupReady]);
  const [catalog, setCatalog] = useState<BuildingDef[]>([]);
  const [statisticsFallback, setStatisticsFallback] = useState<BuildingDef[]>([]);
  const [cabinets, setCabinets] = useState<Record<string, PolicyCabinet | undefined>>({});
  const [globalPlan, setGlobalPlan] = useState<GlobalUpgradeRule[]>([]);
  const [sections, setSections] = useState<MapSection[]>([]);
  // общий план издалека — черновик: кисть и список правят его, «Сохранить» отправляет целиком
  const [planDraft, setPlanDraft] = useState<GlobalUpgradeRule[] | null>(null);
  const plan = planDraft ?? globalPlan;

  const reloadSnapshot = useCallback(async () => {
    const d = await api.cityWorld();
    if (!d.ok) throw new Error(d.error || 'города не загрузились');
    startTransition(() => { setRows(d.rows); setOrder(d.order ?? []); setLoadErr(''); setLoaded(true); });
  }, []);
  const load = useCallback(async () => {
    setDataPending(true); setLoadErr('');
    try {
      const [d, b, g, sec, pol] = await Promise.all([api.cityWorld(), api.buildingsList('city'), api.globalUpgradePlan(), api.sections(), api.policies()]);
      if (!d.ok) throw new Error(d.error || 'города не загрузились');
      if (!b.ok || !g.ok || !sec.ok || !pol.ok) throw new Error('Не удалось загрузить справочники карты');
      startTransition(() => {
        setRows(d.rows); setOrder(d.order ?? []); setCatalog(b.buildings); setStatisticsFallback(b.statistics_fallback ?? []); setGlobalPlan(g.plan); setSections(sec.sections);
        setCabinets(Object.fromEntries(Object.entries(pol.byAccount).map(([a, v]) => [a, v.cabinet])));
        setLoaded(true); setResourcesLoaded(true); setDataPending(false);
      });
    } catch (e) { setLoadErr(String(e)); setLoaded(true); setDataPending(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Пустая карта не монтирует Canvas: после данных раскрываем обычное пустое состояние.
  useEffect(() => {
    if (!dataPending && loaded && resourcesLoaded && !rows.length && !loadErr) setStartupReady(true);
  }, [dataPending, loaded, resourcesLoaded, rows.length, loadErr]);
  // живые постройки: бот шлёт свежий снимок города при каждом старте и конце стройки
  useEffect(() => onServerEvent<{ account: string; buildings: CityWorldRow['buildings']; unlockedSections?: string[]; queue?: CityWorldRow['queue'] }>('city', d => {
    setRows(prev => prev.map(r => r.account === d.account ? { ...r, buildings: d.buildings, ...(Array.isArray(d.unlockedSections) ? { unlockedSections: d.unlockedSections } : {}), ...(Array.isArray(d.queue) ? { queue: d.queue } : {}) } : r));
  }), []);

  const [refreshing, setRefreshing] = useResumableRefresh('refresh:city', () => load());
  const refreshAll = async () => {
    setRefreshing(true);
    try { await api.refresh('city'); await load(); showFlash('Обновлено', true); }
    catch (e) { showFlash(String(e), false); } finally { setRefreshing(false); }
  };

  // порядок: сначала перетащенные вручную (config.ui.cityOrder), остальные по доходу
  const cities = useMemo(() => {
    const pos = new Map(order.map((a, i) => [a, i]));
    return [...rows].sort((a, b) => {
      const pa = pos.get(a.account), pb = pos.get(b.account);
      if (pa != null || pb != null) return (pa ?? Infinity) - (pb ?? Infinity);
      return b.profit - a.profit || a.account.localeCompare(b.account, 'ru', { numeric: true });
    });
  }, [rows, order]);
  const saveOrder = (next: string[]) => {
    setOrder(next);
    api.saveConfig({ ui: { cityOrder: next } }).then(r => { if (!r.ok) showFlash('Порядок не сохранился', false); }).catch(() => showFlash('Порядок не сохранился', false));
  };
  const [drag, setDrag] = useState<number | null>(null);
  const [panelGroupDrag, setPanelGroupDrag] = useState<number | null>(null);
  const reorderCity = (from: number, to: number) => {
    const list = cities.map(c => c.account);
    const [x] = list.splice(from, 1); list.splice(to, 0, x);
    saveOrder(list);
  };

  const catMap = useMemo(() => new Map(catalog.map(b => [b.id, b])), [catalog, district]);
  const statsMap = useMemo(() => statsCatalog(catalog, statisticsFallback), [catalog, statisticsFallback]);
  // «Показатели» каждого города по снимку и данным из БД — при наведении и пока город грузится его не ждём
  const statsByCity = useMemo(() => new Map(catalog.length ? cities.map(r => [r.account,
    cityStatsFor(r.buildings, statsMap, cabinets[r.account], r.guild, r.diversity ?? 0, r.targets, r.queue, globalPlan)] as const) : []),
  [cities, statsMap, cabinets, globalPlan]);
  const labelFor = (id: string) => { const b = statsMap.get(id); return b ? buildingName(b) : id; };

  // ── раскладка: город i в общей сетке стоит со сдвигом (col·STEP, row·STEP) ──────────────────
  const cols = Math.max(1, Math.ceil(Math.sqrt(cities.length)));
  const offOf = useMemo(() => new Map(cities.map((c, i) => [c.account, { i, ox: (i % cols) * STEP, oy: Math.floor(i / cols) * STEP }])), [cities, cols]);
  const cityAtCell = useCallback((gx: number, gy: number) => {
    const c = Math.floor(gx / STEP), r = Math.floor(gy / STEP);
    if (gx - c * STEP >= SPAN || gy - r * STEP >= SPAN || c < 0 || r < 0 || c >= cols) return -1;
    const i = r * cols + c;
    return i < cities.length ? i : -1;
  }, [cols, cities.length]);
  // ближайший город к клетке: зазор между городами делится пополам между соседями
  const nearestCity = useCallback((gx: number, gy: number) => {
    const gap = (STEP - SPAN) / 2, rowsN = Math.ceil(cities.length / cols);
    const c = Math.floor((gx + gap) / STEP), r = Math.floor((gy + gap) / STEP);
    if (c < 0 || c >= cols || r < 0 || r >= rowsN || gx - c * STEP >= SPAN + gap || gy - r * STEP >= SPAN + gap) return -1;
    const i = r * cols + c;
    return i < cities.length ? i : -1;
  }, [cols, cities.length]);
  const layoutKey = district + cities.map(c => `${c.account}:${c.unlockedSections?.join(',') ?? '-'}`).join('|');
  const world = useMemo<WorldLayout>(() => {
    const coordsList: { x: number; y: number }[] = [], roadMap: WorldLayout['roadMap'] = {}, lockedCells = new Map<string, string>();
    for (const c of cities) {
      const o = offOf.get(c.account)!;
      for (const p of COORDS) coordsList.push({ x: p.x + o.ox, y: p.y + o.oy });
      for (const [k, v] of Object.entries(ROAD_MAP)) { const i = k.indexOf('_'); roadMap[`${+k.slice(0, i) + o.ox}_${+k.slice(i + 1) + o.oy}`] = v; }
      if (c.unlockedSections || district !== 'main') { const u = new Set(c.unlockedSections ?? []); for (const sec of sections) if ((sec.district ?? 'main') === district && !u.has(sec.id)) for (const p of sec.coordinates) lockedCells.set(`${p.x - districtOffset(district) + o.ox}_${p.y + o.oy}`, `${c.account}|${sec.id}`); }
    }
    const regions = cities.map(c => { const o = offOf.get(c.account)!; return { gx: o.ox, gy: o.oy, span: SPAN }; });
    return { coordsList, roadMap, lockedCells, cityAt: cityAtCell, regions };
  }, [layoutKey, sections, cityAtCell, district, COORDS, ROAD_MAP]);

  // ── города, открытые кодом карты города ───────────────────────────────────────────────────
  // Текущий город показывает свою шапку и панель; кроме него открыты (скрыто) города с черновиком
  // и те, куда клик или кисть уже ушли, пока город грузится. Каждый отдаёт наверх свои постройки с
  // превью и клетки для действий (CityMapState), клик по клетке выполняет код его города.
  const [cur, setCur] = useState<string | null>(null);
  const curRef = useRef<string | null>(null); curRef.current = cur;
  const movingRef = useRef<string | null>(null);   // город, где идёт перемещение: выбор города не меняется
  const curAuto = useRef(false);   // город выбран приближением — отдалились, и он уходит сам
  const choose = useCallback((a: string | null, auto: boolean) => { curAuto.current = auto; setCur(a); }, []);
  const [states, setStates] = useState<Record<string, CityMapState>>({});
  // состояние города копится в ref; в общую карту (перерисовка всей страницы и слоёв карты) идёт только
  // у открытых городов и фоном (startTransition) — пока город догружает вкладки, карта не подтормаживает
  const latestStates = useRef<Record<string, CityMapState>>({});
  const activeRef = useRef<Set<string>>(new Set());
  const onMap = useCallback((m: CityMapState) => {
    latestStates.current[m.account] = m;
    if (m.unlockedSections) setRows(p => {
      const row = p.find(r => r.account === m.account);
      if (!row) return p;
      // Открытия необратимы: запоздавшее состояние дочерней панели не запирает секцию из SSE.
      const unlockedSections = [...new Set([...(row.unlockedSections ?? []), ...m.unlockedSections!])];
      if (JSON.stringify(row.unlockedSections) === JSON.stringify(unlockedSections)) return p;
      return p.map(r => r === row ? { ...r, unlockedSections } : r);
    });
    if (activeRef.current.has(m.account)) startTransition(() => setStates(p => p[m.account] === m ? p : { ...p, [m.account]: m }));
  }, []);
  const [touched, setTouched] = useState<string[]>([]);
  // город, к которому идём (курсор или приближение): открыт скрыто, к выбору он уже загружен.
  // Один: ушли к другому — прежний закрывается (без кэша последних городов, решение 24.10.2026)
  const [warm, setWarm] = useState<string | null>(null);
  const mounted = useMemo(() => {
    const out = new Set<string>();
    // «Показатели» уже посчитаны из общего снимка: полный редактор и его запросы здесь лишние.
    if (cur && (mode !== 'view' || !statsByCity.has(cur))) out.add(cur);
    for (const a of touched) out.add(a);
    // «Очередь» издалека: города с ручной очередью открыты (скрыто) — цены, перестановка и сохранение их кодом
    if (mode === 'queue' && !cur) for (const r of rows) if (r.queue.length) out.add(r.account);
    for (const [a, st] of Object.entries(states)) if (st.draft) out.add(a);
    // onMap уже получил черновик, но родительский transition мог ещё не закоммититься.
    // После смены вкладки ждём подтверждения чистого view от редактора перед его закрытием.
    for (const [a, st] of Object.entries(latestStates.current)) if (st.draft || (mode === 'view' && st.mode !== 'view')) out.add(a);
    return [...out].filter(a => offOf.has(a));
  }, [cur, touched, states, offOf, mode, rows, statsByCity]);
  const mountedKey = mounted.join('|');
  activeRef.current = new Set(mounted);
  // город стал открытым (выбран, задет кистью) — его уже готовое состояние из предзагрузки идёт в карту сразу
  useEffect(() => {
    const add = mounted.filter(a => latestStates.current[a] && states[a] !== latestStates.current[a]);
    if (add.length) setStates(p => ({ ...p, ...Object.fromEntries(add.map(a => [a, latestStates.current[a]])) }));
  }, [mountedKey]);
  // предзагружаемый город только грузится: на карту и сводку его состояние не влияет, пока он не открыт
  const withWarm = mode !== 'view' && warm && offOf.has(warm) && !mounted.includes(warm) ? [...mounted, warm] : mounted;
  const withWarmKey = withWarm.join('|');
  // закрытый город больше не рисуется по своему старому состоянию
  useEffect(() => {
    const keep = new Set(withWarm);
    for (const k of Object.keys(latestStates.current)) if (!keep.has(k)) delete latestStates.current[k];
    setStates(p => Object.keys(p).every(a => keep.has(a)) ? p : Object.fromEntries(Object.entries(p).filter(([a]) => keep.has(a))));
  }, [withWarmKey]);
  const live = useCallback((a: string) => mounted.includes(a) ? states[a] : undefined, [mountedKey, states]);
  const curState = cur ? live(cur) : undefined;
  // черновик города сохранён или отменён — перечитать общий снимок (очереди, цели, отложенная стройка)
  const draftsRef = useRef(new Set<string>());
  useEffect(() => {
    const now = new Set(Object.entries(states).filter(([, st]) => st.draft).map(([a]) => a));
    const done = [...draftsRef.current].some(a => !now.has(a));
    draftsRef.current = now;
    if (done) load();
  }, [states]);

  // выбранное здание для стройки и уровень кисти — общие: кисть через несколько городов ставит одно и то же
  const [buildFamily, setBuildFamily] = useState('');
  const [addLevel, setAddLevel] = useState('20');
  const [reconStep, setReconStep] = useState(1);
  useEffect(() => { if (mode !== 'build') setBuildFamily(''); }, [mode]);
  const tool = useMemo(() => ({ buildFamily, setBuildFamily, addLevel, setAddLevel, reconStep, setReconStep }), [buildFamily, addLevel, reconStep]);
  const pickTool = JSON.stringify([district, mode, mode === 'build' ? buildFamily : '', mode === 'upgrade' ? addLevel : mode === 'reconstruct' ? reconStep : '']);
  const pickRevision = useRef({ tool: pickTool, value: 0 });
  if (pickRevision.current.tool !== pickTool) pickRevision.current = { tool: pickTool, value: pickRevision.current.value + 1 };

  // ── камера: первая расстановка, наезд на город по клику, «Все города» ─────────────────────────
  const mapBoxRef = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<MapCamera | null>(null);
  const camKey = useRef(0);
  const viewRef = useRef<MapView | null>(null);
  const boxSize = () => ({ W: mapBoxRef.current?.clientWidth || 1000, H: mapBoxRef.current?.clientHeight || 700 });
  const fitTile = () => {
    const { W, H } = boxSize(), rowsN = Math.max(1, Math.ceil(cities.length / cols));
    if (cities.length) {
      // В обзор целиком входят и земля, и скалы, а не только ромб игровой сетки.
      const boxes = (district === 'd2' ? d2IslandRects : district === 'd1' ? d1IslandRects : mainIslandRects)(0, 0, 1, TH_K);
      const local = { x0: Math.min(-(SPAN - 1) / 2, ...boxes.map(b => b.x0)), x1: Math.max((SPAN + 1) / 2, ...boxes.map(b => b.x1)),
        y0: -2, y1: Math.max(SPAN * TH_K, ...boxes.map(b => b.y1)) };
      const all = [...offOf.values()].map(o => ({ x: (o.ox - o.oy) / 2, y: (o.ox + o.oy) * TH_K / 2 }));
      const x0 = Math.min(...all.map(o => o.x + local.x0)), x1 = Math.max(...all.map(o => o.x + local.x1));
      const y0 = Math.min(...all.map(o => o.y + local.y0)), y1 = Math.max(...all.map(o => o.y + local.y1));
      const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
      return { tile: Math.max(2, Math.min(W / (x1 - x0), H / (y1 - y0)) * 0.92), cx: x + y / TH_K - 1, cy: -x + y / TH_K };
    }
    const wc = (cols - 1) * STEP + SPAN, wr = (rowsN - 1) * STEP + SPAN, half = (wc + wr) / 2;
    return { tile: Math.max(2, Math.min(W / half, H / (half * TH_K + 3)) * 0.92), cx: wc / 2 - 0.5, cy: wr / 2 - 0.5 };
  };
  const enterTile = () => boxSize().W * ENTER_SHARE / SPAN;
  const cityCenter = (account: string) => { const o = offOf.get(account), center = district === 'd2' ? 6 : district === 'd1' ? 5.5 : SPAN / 2 - 0.5; return o ? { cx: o.ox + center, cy: o.oy + center } : null; };
  const lookAll = (animate: boolean) => { const f = fitTile(); setCamera({ gx: f.cx, gy: f.cy, tile: f.tile, key: ++camKey.current, animate }); };
  const flyTo = (account: string) => {
    overviewFlight.current = false;
    const c = cityCenter(account);
    if (c) {
      cameraMoving.current = true;
      clearTimeout(viewTimer.current);
      // Наезд на уже центрированный город может не дать нового onView.
      viewTimer.current = setTimeout(() => settleView.current(), 140);
      setCamera({ gx: c.cx, gy: c.cy, tile: Math.max(enterTile() * 1.25, viewRef.current?.tile ?? 0), key: ++camKey.current, animate: true });
    }
  };
  const flyRef = useRef(flyTo); flyRef.current = flyTo;
  const zoomedIn = () => { const v = viewRef.current; return !!v && SPAN * v.tile / v.W >= LEAVE_SHARE; };
  // «Все города»: снять выбор; если город был крупно — отъехать ко всем
  const goAll = () => {
    clickedCity.current = null; choose(null, false);
    overviewFlight.current = zoomedIn();
    if (overviewFlight.current) lookAll(true);
  };
  const goAllRef = useRef(goAll); goAllRef.current = goAll;
  const editorBack = useCallback(() => goAllRef.current(), []);
  const selectPanel = useCallback((m: PanelMode) => { setPanelCollapsed(false); setMode(m); }, []);
  // первая расстановка: город из адреса (?account=) крупно, иначе все города
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current || !cities.length) return;
    placed.current = true;
    const a = params.get('account'), c = a ? cityCenter(a) : null;
    if (c) setCamera({ gx: c.cx, gy: c.cy, tile: boxSize().W * 0.8 / SPAN, key: ++camKey.current });
    else lookAll(false);
  }, [cities.length > 0]);

  // При смене района камера остаётся на выбранном аккаунте, но центрируется по геометрии нового острова.
  const previousDistrict = useRef(district);
  useEffect(() => {
    if (previousDistrict.current === district) return;
    previousDistrict.current = district;
    if (!placed.current) return;
    const center = curRef.current ? cityCenter(curRef.current) : null;
    if (center) setCamera({ gx: center.cx, gy: center.cy, tile: viewRef.current?.tile ?? boxSize().W * 0.8 / SPAN, key: ++camKey.current });
    else lookAll(false);
  }, [district]);

  // крупный план: текущим становится город у центра экрана (когда центр переезжает в другой город);
  // отдалились — город уходит: выбранный приближением при любом движении камеры, выбранный кликом —
  // когда камеру отдаляют (сдвиг карты на том же масштабе его не закрывает)
  const centreRef = useRef<string | null>(null);
  const shareRef = useRef(0);
  const viewTimer = useRef<ReturnType<typeof setTimeout>>();
  const cameraMoving = useRef(false);
  const clickedCity = useRef<string | null>(null);
  const overviewFlight = useRef(false);
  const settleView = useRef<(idle?: boolean) => void>(() => {});
  settleView.current = (idle = true) => {
    if (idle) { cameraMoving.current = false; overviewFlight.current = false; }
    const v = viewRef.current;
    if (!v) return;
    const share = SPAN * v.tile / v.W;
    const zoomingOut = share < shareRef.current - 1e-6;
    shareRef.current = share;
    if (modeRef.current !== 'view' && share >= WARM_SHARE) {
      const i = nearestCity(Math.round(v.cx), Math.round(v.cy));
      if (i >= 0) setWarm(cities[i].account);
    }
    if (clickedCity.current) {
      const a = clickedCity.current;
      clickedCity.current = null;
      const i = nearestCity(Math.round(v.cx), Math.round(v.cy));
      // Свайп мог прервать наезд, а пользователь — уже перейти к действию в другом городе.
      if (i >= 0 && cities[i].account === a && !movingRef.current && modeRef.current === 'view') {
        centreRef.current = a;
        choose(a, false);
        return;
      }
    }
    if (share >= ENTER_SHARE || (centreRef.current && share >= LEAVE_SHARE)) {
      const i = nearestCity(Math.round(v.cx), Math.round(v.cy));
      const a = i < 0 ? null : cities[i].account;
      if (a !== centreRef.current) { centreRef.current = a; if (a && a !== curRef.current && !movingRef.current) choose(a, true); }
    } else {
      centreRef.current = null;
      if ((curAuto.current || zoomingOut) && curRef.current && !movingRef.current) choose(null, false);
    }
  };
  const onView = useCallback((v: MapView) => {
    viewRef.current = v;
    cameraMoving.current = true;
    clearTimeout(viewTimer.current);
    // Готовые «Показатели» следуют за камерой сразу, без загрузки редактора и ожидания остановки.
    // Остальные вкладки и завершение наезда по клику выбираются после покоя камеры.
    if (modeRef.current === 'view' && !clickedCity.current && !overviewFlight.current) startTransition(() => settleView.current(false));
    viewTimer.current = setTimeout(() => settleView.current(), 140);
  }, []);
  useEffect(() => () => clearTimeout(viewTimer.current), []);
  // адрес помнит текущий город — ссылку можно открыть сразу на нём
  useEffect(() => {
    if (!placed.current) return;
    const c = params.get('account');
    if ((cur ?? null) !== c || (params.get('district') ?? 'main') !== district) setParams({ ...(cur ? { account: cur } : {}), ...(district !== 'main' ? { district } : {}) }, { replace: true });
  }, [cur, district]);

  // ── сводка всех городов: лог и прогноз одной лентой ─────────────────────────────────────────
  const [log, setLog] = useState<CityActionLogRow[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const loadLog = useCallback(() => {
    setLogLoading(true);
    api.cityActionLogAll().then(d => { if (d.ok) setLog(d.rows); else showFlash(d.error ?? 'Ошибка', false); }).finally(() => setLogLoading(false));
  }, []);

  // прогноз — живой запрос на город, поэтому по два города за раз и только когда вкладку открыли
  const [forecast, setForecast] = useState<(ForecastEvent & { account: string })[]>([]);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [forecastCap, setForecastCap] = useState<ForecastUpgradeCap | null>(null);
  const forecastRun = useRef(0);
  const forecastAccounts = JSON.stringify(cities.map(c => c.account).sort());
  const loadForecast = useCallback(async () => {
    const run = ++forecastRun.current;
    setForecastLoading(true);
    const names: string[] = JSON.parse(forecastAccounts), out: (ForecastEvent & { account: string })[] = [];
    let i = 0; let cap: ForecastUpgradeCap | null = null;
    const worker = async () => {
      while (i < names.length && forecastRun.current === run) {
        const a = names[i++];
        const d = await api.cityForecast(a).catch(() => null);
        if (d?.ok) { out.push(...d.events.map(e => ({ ...e, account: a }))); cap = d.upgradeCap ?? cap; }
      }
    };
    await Promise.all([worker(), worker()]);
    if (forecastRun.current !== run) return;
    setForecast(out.sort((a, b) => a.start - b.start));
    setForecastCap(cap);
    setForecastLoading(false);
  }, [forecastAccounts]);

  useEffect(() => {
    if (cur) return;
    if (mode === 'log') loadLog();
    else if (mode === 'forecast') {
      if (cities.length) loadForecast();
      else { setForecast([]); setForecastLoading(false); }
    }
    return () => { forecastRun.current++; };
  }, [mode, cur, loadForecast]);

  // ── реконструкция и реновация издалека: компоненты и мастерпланы каждого города (из БД)
  const [resources, setResources] = useState<Record<string, { components: number; masterplans: number }>>({});
  useEffect(() => {
    if ((mode !== 'reconstruct' && mode !== 'renovate') || cur || !cities.length) return;
    let alive = true;
    (async () => {
      const names = cities.map(c => c.account), out: typeof resources = {};
      let i = 0;
      const worker = async () => { while (i < names.length) { const a = names[i++]; const d = await api.cityResources(a).catch(() => null); if (d?.ok) out[a] = { components: d.components, masterplans: d.masterplans }; } };
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (alive) setResources(out);
    })();
    return () => { alive = false; };
  }, [mode, cur, cities.length > 0]);

  // ── ускорители издалека: склад и очередь каждого города из БД, клик по городу ставит выбранный в очередь
  const [boosters, setBoosters] = useState<Record<string, { stock: CityBoosterRow[]; queue: string[]; active: CityActiveBooster[] }>>({});
  const [boostersLoading, setBoostersLoading] = useState(false);
  const [boosterPick, setBoosterPick] = useState('');
  const [boosterAdd, setBoosterAdd] = useState<{ account: string; name: string }[]>([]);
  const [boosterSaving, setBoosterSaving] = useState(false);
  const boosterRetryBase = useRef(new Map<string, string[]>());
  useEffect(() => {
    const accounts = new Set(boosterAdd.map(b => b.account));
    for (const a of boosterRetryBase.current.keys()) if (!accounts.has(a)) boosterRetryBase.current.delete(a);
  }, [boosterAdd]);
  const loadBoosters = useCallback(async () => {
    setBoostersLoading(true);
    const names = cities.map(c => c.account), out: typeof boosters = {};
    let i = 0;
    const worker = async () => {
      while (i < names.length) {
        const a = names[i++];
        const d = await api.cityBoosters(a).catch(() => null);
        if (d?.ok) out[a] = { stock: d.boosters, queue: (d.queue ?? []).map(q => q.name), active: d.active ?? [] };
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    setBoosters(out);
    setBoostersLoading(false);
  }, [cities]);
  useEffect(() => { if (mode === 'boosters' && !cur && cities.length) loadBoosters(); }, [mode, cur, cities.length > 0]);
  const freeStock = (account: string, name: string) => {
    const v = boosters[account];
    const have = v?.stock.find(s => s.name === name)?.available ?? 0;
    return have - (v?.queue.filter(q => q === name).length ?? 0) - boosterAdd.filter(b => b.account === account && b.name === name).length;
  };
  const boosterDim = mode === 'boosters' && !cur && boosterPick ? new Set(cities.filter(r => freeStock(r.account, boosterPick) <= 0).map(r => r.account)) : null;
  const boosterLabel = (name: string) => { for (const v of Object.values(boosters)) { const b = v.stock.find(s => s.name === name); if (b) return b.label; } return knownItemName(Number(name)) ?? `Ускоритель #${name}`; };
  const applyBoosters = async () => {
    if (boosterSaving) return;
    setBoosterSaving(true);
    const additions = [...boosterAdd], saved = new Set<typeof additions[number]>();
    let fail = 0, error: string | undefined;
    try {
      for (const a of [...new Set(additions.map(b => b.account))]) {
        const picks = additions.filter(b => b.account === a);
        // Сохранение заменяет всю очередь. При обрыве повторяем тот же порядок, даже если
        // обновление склада уже увидело результат первого запроса: не добавляем буст дважды.
        const base = boosterRetryBase.current.get(a) ?? [...(boosters[a]?.queue ?? [])];
        boosterRetryBase.current.set(a, base);
        const order = [...base, ...picks.map(b => b.name)];
        const r = await api.saveBoosterQueue(a, order).catch(e => ({ ok: false, error: String(e) }));
        if (!r.ok) { fail++; error ??= r.error; continue; }
        for (const pick of picks) saved.add(pick);
        boosterRetryBase.current.delete(a);
        setBoosters(p => p[a] ? { ...p, [a]: { ...p[a], queue: order } } : p);
      }
      // Убираем именно сохранённые записи снимка; новые назначения во время запроса остаются.
      setBoosterAdd(p => p.filter(b => !saved.has(b)));
      showFlash(fail ? `Не сохранилось в ${fail} ${plural(fail, 'городе', 'городах', 'городах')}${error ? ` (${error})` : ''}. Назначения сохранены в черновике.` : 'Очереди ускорителей обновлены', !fail);
    } finally { setBoosterSaving(false); }
  };

  // ── всё для общей карты в общих координатах ─────────────────────────────────────────────────
  const shiftKey = (account: string, x: number, y: number) => { const o = offOf.get(account); return o && districtOf(x) === district ? `${x - districtOffset(district) + o.ox}_${y + o.oy}` : ''; };
  const shiftInto = (out: Set<string>, account: string, set: Iterable<string> | null | undefined) => {
    const o = offOf.get(account);
    if (!o || !set) return;
    for (const k of set) { const i = k.indexOf('_'), x = +k.slice(0, i); if (districtOf(x) === district) out.add(`${x - districtOffset(district) + o.ox}_${+k.slice(i + 1) + o.oy}`); }
  };
  const allBuildings = useStableMapRows(useMemo(() => cities.flatMap(c => {
    const o = offOf.get(c.account)!;
    return projectDistrict(live(c.account)?.buildings ?? c.buildings, district, o.ox, o.oy);
  }), [cities, offOf, live, district]));
  const allQueue = useStableMapRows(useMemo(() => cities.flatMap(c => {
    const o = offOf.get(c.account)!;
    return projectDistrict(live(c.account)?.queue ?? c.queue, district, o.ox, o.oy);
  }), [cities, offOf, live, district]));
  const allTargets = useStableMapRows(useMemo(() => cities.flatMap(c => {
    const o = offOf.get(c.account)!;
    return projectDistrict(live(c.account)?.targets ?? c.targets ?? [], district, o.ox, o.oy);
  }), [cities, offOf, live, district]));
  // клетки для действий: открытый город отдаёт свои, ещё не открытый считается той же функцией по
  // своему снимку (cityCellSets) — клик по ней откроет город, и выполнит его уже код карты города
  const coordKeys = useMemo(() => COORDS.map(c => `${c.x + districtOffset(district)}_${c.y}`), [COORDS, district]);
  const rowSets = useMemo(() => {
    const m = new Map<string, CityCellSets>();
    for (const c of cities) {
      const locked = new Set<string>();
      if (c.unlockedSections || district !== 'main') { const u = new Set(c.unlockedSections ?? []); for (const sec of sections) if (!u.has(sec.id)) for (const p of sec.coordinates) locked.add(`${p.x}_${p.y}`); }
      m.set(c.account, cityCellSets(c.buildings, catMap, coordKeys, locked, new Set((c.buildPlan ?? []).map(p => `${p.x}_${p.y}`))));
    }
    return m;
  }, [cities, catMap, sections, coordKeys, district]);
  // выбранное здание по лимиту уже не построить в этих городах: их клетки не принимают стройку и гаснут
  const famLimitHit = useCallback((r: CityWorldRow, id: string) => {
    const info = catMap.get(id);
    if (info?.limit == null) return false;
    const f = familyId(id);
    return (live(r.account)?.buildings ?? r.buildings).filter(b => familyId(b.id) === f).length >= info.limit;
  }, [catMap, live]);
  const cityBuildCriteria = useCallback((r: CityWorldRow) => live(r.account)?.buildCriteria ?? r.buildCriteria, [live]);
  const cityBuildPrice = useCallback((r: CityWorldRow, info: BuildingDef) => {
    const st = live(r.account);
    const mult = st?.buildMult ?? computePolicyMultiplier(cabinets[r.account], 'build_cost') * (1 - (r.guild?.building_purchases_discount ?? 0));
    return buildPriceAt(info, (st?.buildings ?? r.buildings).filter(b => familyId(b.id) === familyId(info.id)).length, mult);
  }, [live, cabinets]);
  // выбранное здание по каждому городу: причина, почему нельзя, цена и сколько монет не хватает.
  // Цена — по множителю открытого города, иначе по политикам и гильдии из снимков БД
  const buildInfo = useMemo(() => {
    const m = new Map<string, { block: string | null; price: number; short: number }>();
    const info = mode === 'build' && buildFamily ? catMap.get(buildFamily) : undefined;
    if (!info) return m;
    for (const r of cities) {
      const st = live(r.account);
      const block = famLimitHit(r, buildFamily) ? 'уже построено' : isCriteriaUnmet(cityBuildCriteria(r), buildFamily) ? criteriaReason(cityBuildCriteria(r), buildFamily) : st?.buildBlock ?? null;
      const price = cityBuildPrice(r, info);
      m.set(r.account, { block, price, short: Math.max(0, price - (st?.balance ?? r.balance ?? 0)) });
    }
    return m;
  }, [mode, buildFamily, catMap, cities, live, famLimitHit, cityBuildPrice, cityBuildCriteria]);
  const buildBlockedIn = useMemo(() => new Set([...buildInfo].filter(([, v]) => v.block).map(([a]) => a)), [buildInfo]);
  // перемещение идёт внутри одного города: пока здание взято, остальные города гаснут и не принимают клики
  const movingCity = mode === 'move' ? cities.find(c => live(c.account)?.moving)?.account ?? null : null;
  movingRef.current = movingCity;
  const rawMapSets = useMemo(() => {
    const valid = new Set<string>(), picked = new Set<string>();
    for (const c of cities) {
      const st = live(c.account);
      if (movingCity && c.account !== movingCity) { if (st) shiftInto(picked, c.account, st.pickedSet); continue; }
      if (st) { shiftInto(valid, c.account, st.validSet); shiftInto(picked, c.account, st.pickedSet); }
      else if (!buildBlockedIn.has(c.account)) { const rs = rowSets.get(c.account); if (rs) shiftInto(valid, c.account, validCellsFor(mode, rs, buildFamily, null)); }
    }
    const focus = curState?.focusSet ? new Set<string>() : null;
    if (focus && cur) shiftInto(focus, cur, curState!.focusSet);
    return { valid, picked, focus };
  }, [cities, live, rowSets, mode, buildFamily, curState, cur, offOf, movingCity, buildBlockedIn, district]);

  const mapSets = {
    valid: useStableMapSet(rawMapSets.valid)!,
    picked: useStableMapSet(rawMapSets.picked)!,
    focus: useStableMapSet(rawMapSets.focus),
  };

  // заливки: отложенная стройка; в сводке — оттенок городов по логу/прогнозу
  const [hoverCity, setHoverCity] = useState<string | null>(null);
  const globalMap = useMemo(() => new Map(globalPlan.map(g => [g.family_id, g.target_level])), [globalPlan]);
  const { fills, regions } = useMemo(() => {
    const fills: CellFill[] = [], regions: RegionFill[] = [];
    for (const c of cities) {
      const st = live(c.account);
      if (st) { for (const f of st.fills) { const k = new Set<string>(); shiftInto(k, c.account, [f.key]); for (const key of k) fills.push({ ...f, key }); } }
      else if (mode === 'build') for (const p of c.buildPlan ?? []) if (districtOf(p.x) === district) fills.push({ key: shiftKey(c.account, p.x, p.y), fill: 'rgba(212,167,44,.8)', stroke: '#9a6700' });
    }
    if (movingCity) {
      for (const c of cities) if (c.account !== movingCity) { const o = offOf.get(c.account)!; regions.push({ gx: o.ox, gy: o.oy, span: SPAN, fill: FADE }); }
      return { fills, regions };
    }
    // «Строительство»: свободные клетки зелёные — монет хватает, жёлтые — стройка подождёт монет
    if (mode === 'build') for (const c of cities) {
      const bi = buildInfo.get(c.account);
      if (!bi || bi.block) continue;
      const st = live(c.account), rs = rowSets.get(c.account);
      const cells = st ? st.validSet : rs ? validCellsFor(mode, rs, buildFamily, null) : null;
      if (!cells) continue;
      const fill = bi.short > 0 ? CELL_SHORT : CELL_OK;
      for (const k of cells) { const i = k.indexOf('_'); fills.push({ key: shiftKey(c.account, +k.slice(0, i), +k.slice(i + 1)), fill }); }
    }
    if (cur) { for (const a of buildBlockedIn) { const o = offOf.get(a); if (o) regions.push({ gx: o.ox, gy: o.oy, span: SPAN, fill: FADE }); } return { fills, regions }; }
    const n = new Map<string, number>();
    if (mode === 'forecast' || mode === 'log') for (const e of mode === 'forecast' ? forecast : log) n.set(e.account, (n.get(e.account) ?? 0) + 1);
    const max = Math.max(1, ...n.values());
    for (const c of cities) {
      const o = offOf.get(c.account)!, k = n.get(c.account);
      if (boosterDim?.has(c.account)) regions.push({ gx: o.ox, gy: o.oy, span: SPAN, fill: FADE });
      if (buildBlockedIn.has(c.account)) regions.push({ gx: o.ox, gy: o.oy, span: SPAN, fill: FADE });
      if (k) regions.push({ gx: o.ox, gy: o.oy, span: SPAN, fill: `rgba(130,80,223,${(0.06 + k / max * 0.3).toFixed(2)})` });
    }
    return { fills, regions };
  }, [cities, live, mode, cur, forecast, log, offOf, movingCity, buildBlockedIn, buildInfo, rowSets, buildFamily, district, boosterDim && [...boosterDim].join()]);
  // для курсора зазор между городами делится пополам между соседями: подсветка не гаснет на переходе
  const [buildHover, setBuildHover] = useState<string | null>(null);   // «Строительство»: город под курсором
  const onHoverCell = useCallback((gx: number | null, gy: number | null) => {
    if (modeRef.current === 'build') { const i = gx == null || gy == null ? -1 : cityAtCell(gx, gy); setBuildHover(i >= 0 ? cities[i].account : null); }
    if (curRef.current) return;
    const i = gx == null || gy == null ? -1 : nearestCity(gx, gy);
    setHoverCity(i >= 0 ? cities[i].account : null);
  }, [nearestCity, cityAtCell, cities]);
  // подсказка у курсора двигается напрямую, без перерисовки страницы
  const tipRef = useRef<HTMLDivElement>(null);
  const onMapMouse = (e: { clientX: number; clientY: number }) => {
    // Скрытая строительная подсказка не должна принудительно считать layout на каждом свайпе.
    if (mode !== 'build' || !buildHover || !buildFamily || !buildInfo.has(buildHover)) return;
    const el = tipRef.current, box = mapBoxRef.current; if (!el || !box) return;
    const r = box.getBoundingClientRect();
    el.style.transform = `translate(${e.clientX - r.left + 16}px, ${e.clientY - r.top + 16}px)`;
  };
  useEffect(() => {
    if (!hoverCity || mode === 'view') return;
    const t = setTimeout(() => { if (!cameraMoving.current) setWarm(hoverCity); }, WARM_HOVER_MS);
    return () => clearTimeout(t);
  }, [hoverCity, mode]);
  const toLocal = (gx: number, gy: number) => {
    const i = cityAtCell(gx, gy);
    if (i < 0) return null;
    const o = offOf.get(cities[i].account)!;
    return { account: cities[i].account, x: gx - o.ox + districtOffset(district), y: gy - o.oy };
  };

  // ── клики и кисть: каждую клетку выполняет код её города ─────────────────────────────────────
  // Кисть зовёт onPick для всех клеток подряд, поэтому клетки копятся и разбираются одной пачкой:
  // открытому городу — сразу, остальные ждут, пока город загрузится (pending).
  const statesRef = useRef(states); statesRef.current = states;
  const mountedRef = useRef(mounted); mountedRef.current = mounted;
  const pending = useRef(new Map<string, { picks: { x: number; y: number; revision: number }[]; unlock?: string }>());
  const batch = useRef<{ account: string; x: number; y: number; revision: number }[] | null>(null);
  const settle = useRef(new Set<string>());
  const deliver = (a: string, st: CityMapState) => {
    const p = pending.current.get(a);
    if (!p) return;
    // React уже сменил инструмент, но дочерний обработчик ещё может быть от старого режима.
    if (p.picks.length && (st.mode !== modeRef.current || (st.district != null && st.district !== district))) return;
    pending.current.delete(a);
    for (const c of p.picks.filter(c => c.revision === pickRevision.current.value)) if (st.validSet.has(`${c.x}_${c.y}`)) st.onPick(c.x, c.y);
    if (p.unlock) st.onUnlockCell(p.unlock);
    settle.current.add(a);
  };
  const route = (a: string) => {
    const st = mountedRef.current.includes(a) ? statesRef.current[a] : undefined;
    if (st) deliver(a, st);
    else setTouched(t => t.includes(a) ? t : [...t, a]);
  };
  const farPlanPick = useRef<((gx: number, gy: number) => boolean) | null>(null);
  const onPick = useCallback((gx: number, gy: number) => {
    if (farPlanPick.current?.(gx, gy)) return;
    const l = toLocal(gx, gy);
    if (!l) return;
    if (!batch.current) {
      batch.current = [];
      queueMicrotask(() => {
        const list = (batch.current ?? []).filter(c => c.revision === pickRevision.current.value);
        batch.current = null;
        const order: string[] = [];
        for (const c of list) {
          const p = pending.current.get(c.account) ?? { picks: [] };
          if (!pending.current.has(c.account)) { pending.current.set(c.account, p); order.push(c.account); }
          p.picks.push({ x: c.x, y: c.y, revision: c.revision });
        }
        if (order.length && !order.includes(curRef.current ?? '')) choose(order[0], false);
        for (const a of order) route(a);
      });
    }
    batch.current.push({ ...l, revision: pickRevision.current.value });
  }, [offOf, cityAtCell, choose, district]);
  const onUnlockCell = useCallback((v: string) => {
    const i = v.indexOf('|'), account = v.slice(0, i);
    const p = pending.current.get(account) ?? { picks: [] };
    p.unlock = v.slice(i + 1);
    pending.current.set(account, p);
    if (curRef.current !== account) choose(account, false);
    route(account);
  }, [choose]);
  // Смена инструмента отменяет только ещё не доставленные клики, а не готовые черновики городов.
  useEffect(() => {
    let cancelled = false;
    const revision = pickRevision.current.value;
    if (batch.current?.some(c => c.revision !== revision)) {
      batch.current = batch.current.filter(c => c.revision === revision); cancelled = true;
    }
    const released = new Set<string>();
    for (const [a, p] of pending.current) {
      const keep = p.picks.filter(c => c.revision === revision);
      if (keep.length === p.picks.length) continue;
      cancelled = true; p.picks = keep;
      if (!p.picks.length && !p.unlock) { pending.current.delete(a); released.add(a); }
    }
    if (released.size) setTouched(t => t.filter(a => !released.has(a)));
    if (cancelled) showFlash('Отложенный выбор отменён: инструмент изменился', false);
  }, [pickTool]);
  // город загрузился — отдать ему то, что накликали, пока он грузился
  useEffect(() => {
    for (const [a, st] of Object.entries(states)) {
      if (!mounted.includes(a)) continue;
      if (pending.current.has(a)) deliver(a, st);
      else if (settle.current.has(a)) { settle.current.delete(a); setTouched(t => t.filter(x => x !== a)); }
    }
  }, [states, mountedKey]);
  // клик по городу мимо действий открывает его панель на том же масштабе (камера не двигается)
  // на «Ускорителях» с выбранным ускорителем клик по городу ставит его в очередь этого города
  const boosterTap = useRef<((a: string) => boolean) | null>(null);
  boosterTap.current = mode === 'boosters' && !cur && boosterPick && !boosterSaving ? (a: string) => {
    if (freeStock(a, boosterPick) > 0) setBoosterAdd(p => [...p, { account: a, name: boosterPick }]);
    return true;
  } : null;
  // «План» издалека правит только общий план: клик или кисть по зданию ставит правило «этот тип — до уровня кисти»
  farPlanPick.current = mode === 'upgrade' && !cur ? (gx, gy) => {
    const b = allBuildings.find(o => o.x === gx && o.y === gy);
    if (!b || catMap.get(b.id)?.category === 'special') return true;
    const lvl = Math.max(1, Math.floor(Number(addLevel)) || 1);
    setPlanDraft(p => { const cur = p ?? globalPlan; return cur.some(r => r.family_id === b.id && r.target_level === lvl) ? cur : [...cur.filter(r => r.family_id !== b.id), { family_id: b.id, target_level: lvl }]; });
    return true;
  } : null;
  const onTap = useCallback((gx: number, gy: number) => {
    const l = toLocal(gx, gy);
    if (movingRef.current) return;
    if (l && boosterTap.current?.(l.account)) return;
    if (modeRef.current !== 'view' && l && l.account !== curRef.current) choose(l.account, false);
    // «Показатели»: клик по городу ещё и приближает к нему (зазор между городами — к подсвеченному соседу)
    if (modeRef.current === 'view') {
      const i = l ? -1 : nearestCity(gx, gy), a = l?.account ?? (i >= 0 ? cities[i].account : null);
      if (a) { clickedCity.current = a; flyRef.current(a); }
    }
  }, [offOf, cityAtCell, choose, nearestCity, cities, district]);
  const minScale = useMemo(() => (cities.length ? fitTile().tile * 0.7 / 90 : 0.05), [cities.length, cols, district]);

  // слоты для города: его шапка, сайдбар и плашка кисти встают сюда порталами
  const [headEl, setHeadEl] = useState<HTMLDivElement | null>(null);
  const [sideEl, setSideEl] = useState<HTMLDivElement | null>(null);
  const [dockEl, setDockEl] = useState<HTMLDivElement | null>(null);
  const slots = useMemo(() => ({ head: headEl, side: sideEl, dock: dockEl }), [headEl, sideEl, dockEl]);

  const panelMode = mode as PanelMode;
  const curRow = cur ? cities.find(r => r.account === cur) : undefined;
  const curStats = cur ? statsByCity.get(cur) : undefined;
  const walletOf = (r: CityWorldRow, income: number): Wallet => ({ coins: live(r.account)?.balance ?? r.balance ?? 0, crystals: r.crystals ?? 0, stakedCoins: r.staked_coins ?? 0, stakedCrystals: r.staked_crystals ?? 0, income });
  const totalProfit = cities.reduce((s, r) => s + r.profit, 0);
  const totalFinal = cities.reduce((s, r) => s + r.profit_final, 0);
  const totalPop = cities.reduce((s, r) => s + r.population, 0);
  const walletAll: Wallet = {
    coins: cities.reduce((s, r) => s + (live(r.account)?.balance ?? r.balance ?? 0), 0), crystals: cities.reduce((s, r) => s + (r.crystals ?? 0), 0),
    stakedCoins: cities.reduce((s, r) => s + (r.staked_coins ?? 0), 0), stakedCrystals: cities.reduce((s, r) => s + (r.staked_crystals ?? 0), 0), income: totalProfit,
  };
  const buildingNow = cities.reduce((s, r) => s + r.buildings.filter(isBuilding).length, 0);
  const summary = `${cities.length} ${plural(cities.length, 'город', 'города', 'городов')} · ${fmt(totalProfit)}/ч · строится ${buildingNow}`;
  const thumb = (r: CityWorldRow, dim?: boolean) => { const id = topBuilding(r); return id ? <Thumb id={id} size={36} bg="canvas.default" dim={dim} /> : <Box sx={{ width: 36, height: 36, flexShrink: 0 }} />; };
  const queueOf = (r: CityWorldRow) => live(r.account)?.queue ?? r.queue;
  const queueTotal = cities.reduce((s, r) => s + queueOf(r).length, 0);
  const drafts = cities.filter(r => live(r.account)?.draft);
  // клик по городу в списке: открывается его панель, карта подъезжает к нему
  const openCity = (a: string) => { clickedCity.current = a; flyTo(a); };
  // наведение на строку списка тоже заранее грузит город — к клику он обычно уже готов
  const warmTimer = useRef<ReturnType<typeof setTimeout>>();
  const warmSoon = (a: string | null) => { clearTimeout(warmTimer.current); if (a && mode !== 'view') warmTimer.current = setTimeout(() => { if (!cameraMoving.current) setWarm(a); }, WARM_HOVER_MS); };
  useEffect(() => () => clearTimeout(warmTimer.current), []);

  // список городов: перетаскивание меняет порядок (только на «Показателях»)
  const cityList = (list: CityWorldRow[], sub: (r: CityWorldRow) => string, trail: (r: CityWorldRow) => ReactNode, draggable = false) => <MapPanelWindow count={list.length} pinned={draggable ? drag : null}>{i => { const r = list[i]; return (
    <Box key={r.account} draggable={draggable} onMouseEnter={() => warmSoon(r.account)} onMouseLeave={() => warmSoon(null)}
      onDragStart={draggable ? (e: DragEvent) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; } : undefined}
      onDragEnd={draggable ? () => setDrag(null) : undefined}
      onDragOver={draggable ? (e: DragEvent) => e.preventDefault() : undefined}
      onDrop={draggable ? (e: DragEvent) => { e.preventDefault(); if (drag != null && drag !== i) reorderCity(drag, i); setDrag(null); } : undefined}
      sx={{ borderRadius: '12px', opacity: draggable && drag === i ? 0.5 : 1, cursor: draggable ? 'grab' : undefined }}>
      <Row lead={thumb(r)} title={r.account} sub={sub(r)} trail={trail(r)} onClick={() => openCity(r.account)} chevron />
    </Box>
  ); }}</MapPanelWindow>;
  // города с несохранёнными действиями: их черновики живут, пока не выполнены или не отменены
  const draftList = drafts.length > 0 && <>
    <Caption right={drafts.length}>Черновики</Caption>
    {cityList(drafts, () => 'не сохранено и не выполнено', () => <Val color="attention.fg"><Octicon icon={DotFillIcon} /></Val>)}
  </>;

  // выбор здания без города: цена — от самой дешёвой (по числу уже построенных в каждом городе)
  const [search, setSearch] = useState('');
  const [planAdd, setPlanAdd] = useState(false);
  const [planSearch, setPlanSearch] = useState('');
  const [catFilter, setCatFilter] = useState('COM');
  const purchasable = useMemo(() => catalog.filter(b => buildingDistrict(b) === district && b.is_purchasable && !/_\d+_star\.png$/i.test(b.id)), [catalog, district]);
  const buildCats = [...new Set(purchasable.map(b => buildingCat(b.id)))].filter(Boolean).sort((a, b) => ((['COM', 'RES'].indexOf(a) + 1) || 99) - ((['COM', 'RES'].indexOf(b) + 1) || 99));
  const buildCat = buildCats.includes(catFilter) ? catFilter : buildCats[0];
  const buildPicker = mode === 'build' && (() => {
    const q = search.toLowerCase();
    const list = purchasable.filter(b => buildingCat(b.id) === buildCat && (!q || buildingName(b).toLowerCase().includes(q) || b.id.toLowerCase().includes(q))).sort((a, b) =>
      buildCat === 'COM' ? (b.base_profit ?? 0) - (a.base_profit ?? 0) : buildCat === 'RES' ? (b.base_population ?? 0) - (a.base_population ?? 0)
        : buildCat === 'SER' ? (b.service_coverage ?? 0) - (a.service_coverage ?? 0) : buildingName(a).localeCompare(buildingName(b), 'ru'));
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <TextInput placeholder="Поиск" value={search} onChange={e => setSearch(e.target.value)} block />
        <div id="map-cat-tabs">
          {buildCats.map(c => <span key={c} className={'map-cat-tab' + (buildCat === c ? ' active' : '')} onClick={() => setCatFilter(c)}>{c}</span>)}
        </div>
        {<MapPanelWindow count={list.length}>{i => { const b = list[i];
          const scope = curRow ? [curRow] : cities;
          const underLimit = scope.filter(r => !famLimitHit(r, b.id));
          const open = underLimit.filter(r => !isCriteriaUnmet(cityBuildCriteria(r), b.id));
          const reason = !underLimit.length ? (curRow ? 'Лимит в этом городе' : 'Построено везде')
            : curRow ? criteriaReason(cityBuildCriteria(curRow), b.id) : 'Условия покупки не выполнены';
          const price = open.length ? Math.min(...open.map(r => cityBuildPrice(r, b))) : 0;
          return <BuildItem key={b.id} id={b.id} name={buildingName(b)} active={buildFamily === b.id} unavailable={!open.length} onClick={() => setBuildFamily(b.id)}
            sub={!open.length ? reason : curRow ? curRow.account : `в ${open.length} ${plural(open.length, 'городе', 'городах', 'городах')}`}
            trail={open.length ? <Val><CoinValue value={`${curRow ? '' : 'от '}${fmtUp(price)}`} /></Val> : undefined} />;
        }}</MapPanelWindow>}
      </Box>
    );
  })();

  // «Ждут выполнения» всех городов: строки по городам, одна кнопка выполняет их город за городом
  const withPending = cities.filter(r => (live(r.account)?.pending.length ?? 0) > 0);
  const pendingTotal = withPending.reduce((s, r) => s + live(r.account)!.pending.length, 0);
  const [runAll, setRunAll] = useState<{ done: number; total: number } | null>(null);
  const executeAll = async () => {
    if (runAll) return;
    const list = withPending.map(r => r.account);
    const dem = list.map(a => [a, statesRef.current[a]?.pending.filter(p => p.kind === 'demolish').length ?? 0] as const).filter(([, n]) => n > 0);
    if (dem.length && !await ask('Снести здания?', `${dem.map(([a, n]) => `${a}: ${n}`).join(', ')}. Монеты за снос не возвращаются.`, { ok: 'Снести', danger: true })) return;
    let ok = 0, fail = 0, deferred = 0, error: string | undefined;
    setRunAll({ done: 0, total: list.length });
    for (let i = 0; i < list.length; i++) {
      const r = await statesRef.current[list[i]]?.run();
      if (r) { ok += r.ok; fail += r.fail; deferred += r.deferred; error ??= r.error; }
      setRunAll({ done: i + 1, total: list.length });
      if (i < list.length - 1) await new Promise(res => setTimeout(res, 1000));
    }
    setRunAll(null);
    showFlash(`Выполнено: ${ok}${deferred ? `, ждут монет: ${deferred}` : ''}${fail ? `, ошибок: ${fail}${error ? ` (${error})` : ''}` : ''}`, fail === 0);
  };
  // Снос: общая сводка потерь сверху, у каждого города своя потеря дохода в подписи
  const demCities = mode === 'demolish' ? withPending.filter(r => live(r.account)!.demolish.tiles.length > 0) : [];
  const demSum = demCities.reduce((a, r) => { const d = live(r.account)!.demolish; return { n: a.n + d.tiles.length, loss: a.loss + d.loss, pop: a.pop + d.pop }; }, { n: 0, loss: 0, pop: 0 });
  const demolishSummary = demCities.length > 0 && (
    <Summary tone="danger">
      <Box sx={{ display: 'flex', gap: 2 }}>
        <Tile size={2} value={demSum.n} label={`${plural(demSum.n, 'здание', 'здания', 'зданий')}, ${demCities.length} ${plural(demCities.length, 'город', 'города', 'городов')}`} />
        <Tile size={2} value={`−${fmt(demSum.loss)}`} label="дохода в час" color="danger.fg" />
      </Box>
      <SumLine left={demSum.pop > 0 ? `жителей −${fmt(demSum.pop)}` : 'жители без изменений'} right={totalFinal > 0 ? `−${(demSum.loss / totalFinal * 100).toFixed(1)}% дохода` : undefined} />
    </Summary>
  );
  // Реконструкция: готовые и все умеющие по снимкам, компоненты всех городов, отмеченное — по открытым городам
  let reconSummary: ReactNode = null;
  if (mode === 'reconstruct') {
    let ready = 0, all = 0, readyCities = 0, comp = 0, marked = 0, spend = 0, gain = 0, planned = 0;
    for (const r of cities) {
      const rs = rowSets.get(r.account);
      if (rs) { ready += rs.reconstructable.size; all += rs.reconstructPlannable.size; if (rs.reconstructable.size) readyCities++; }
      comp += live(r.account)?.recon.components ?? resources[r.account]?.components ?? 0;
      for (const g of live(r.account)?.recon.groups ?? []) for (const c of g.cells) {
        if (c.queued) { marked++; spend += c.comp ?? g.comp ?? 0; gain += c.gain ?? g.gain ?? 0; }
        if (c.planned) planned++;
      }
    }
    reconSummary = all > 0 && (
      <Summary>
        <Box sx={{ display: 'flex', gap: 2 }}>
          <Tile size={2} value={`${ready}/${all}`} label={`готовы, ${readyCities} ${plural(readyCities, 'город', 'города', 'городов')}`} color="success.fg" />
          <Tile size={2} value={<Box as="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}><ItemIcon tag="component" size={18} />{comp}</Box>} label="компонентов" />
        </Box>
        <PlanBar done={ready} wip={0} span={all} size="large" bg="canvas.default" />
        <SumLine left={marked ? <>отмечено {marked}: <Glyph tag="component" v={`−${spend}`} /> <Glyph tag="masterplan" v={`+${gain}`} /></> : 'отметьте готовые здания'} right={planned ? `в плане ${planned}` : undefined} />
      </Summary>
    );
  }
  const mpAll = cities.reduce((s, r) => s + (live(r.account)?.renov.masterplans ?? resources[r.account]?.masterplans ?? 0), 0);
  const mpUsed = cities.reduce((s, r) => s + (live(r.account)?.renov.items.filter(i => i.marked).reduce((a, i) => a + (i.cost ?? 0), 0) ?? 0), 0);
  const renovSummary = mode === 'renovate' && <MasterplanBar masterplans={mpAll} used={mpUsed} />;
  // города с отмеченной реконструкцией (или реконструкцией в плане) и реновацией — их списки кодом карты города
  const reconCities = mode === 'reconstruct' ? cities.filter(r => (live(r.account)?.recon.groups ?? []).some(g => g.cells.some(c => c.queued || c.planned))) : [];
  const renovCities = mode === 'renovate' ? cities.filter(r => (live(r.account)?.renov.items ?? []).some(i => i.marked)) : [];
  const toolGroups = [...reconCities, ...renovCities].map(r => {
    const st = live(r.account)!, res = resources[r.account];
    const rest = st.pending.filter(p => p.kind !== mode);
    const rows = (mode === 'reconstruct' ? st.recon.groups.reduce((n, g) => n + g.cells.filter(c => c.queued || c.planned).length, 0) : st.renov.items.filter(i => i.marked).length) + rest.length;
    return { focusable: rest.length > 0 && !runAll && !st.executing, height: rows * 60 + (rest.length ? 2 : 1) * 28 - 8, content: <Box key={r.account} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Caption right={mode === 'reconstruct' ? res?.components ?? '' : res?.masterplans ?? ''}>{r.account}</Caption>
      {mode === 'reconstruct'
        ? <ReconstructPanel summary={false} groups={st.recon.groups} components={st.recon.components} disabled={!!runAll || st.executing} onToggle={st.onPick} onLevel={st.onReconLevel} />
        : <RenovatePanel summary={false} masterplans={st.renov.masterplans} items={st.renov.items} disabled={!!runAll || st.executing} onToggle={st.onPick} />}
      <PendingList caption={r.account} rows={rest} labelFor={labelFor} disabled={!!runAll || st.executing} onRemove={st.removePending} right={rest.length} />
    </Box> };
  });
  const toolDone = new Set([...reconCities, ...renovCities].map(r => r.account));
  const pendingGroups = withPending.filter(r => !toolDone.has(r.account)).map(r => {
    const st = live(r.account)!;
    if (mode === 'demolish' && st.demolish.tiles.length) {
      const rest = st.pending.filter(p => p.kind !== 'demolish');
      return { focusable: !runAll && !st.executing, height: (st.demolish.tiles.length + rest.length) * 60 + (rest.length ? 2 : 1) * 28 - 8, content: <Box key={r.account} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Caption right={st.demolish.loss > 0 ? `−${fmt(st.demolish.loss)}/ч` : st.demolish.tiles.length}>{r.account}</Caption>
        <DemolishPanel summary={false} tiles={st.demolish.tiles} lossPerHour={st.demolish.loss} popLoss={st.demolish.pop} income={st.demolish.income} disabled={!!runAll || st.executing} onRemove={st.removePending} />
        <PendingList caption={r.account} rows={rest} labelFor={labelFor} disabled={!!runAll || st.executing} onRemove={st.removePending} right={rest.length} />
      </Box> };
    }
    const builds = st.pending.filter(p => p.kind === 'build'), sum = builds.reduce((s, p) => s + (p.price ?? 0), 0);
    return { focusable: !runAll && !st.executing, height: st.pending.length * 60 + 20, content: <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}><PendingList key={r.account} caption={r.account} rows={st.pending} labelFor={labelFor} disabled={!!runAll || st.executing} onRemove={st.removePending}
      right={builds.length ? (sum > st.balance ? <Text sx={{ color: 'attention.fg' }}>ждёт {fmt(sum - st.balance)}</Text> : `${fmt(sum)} из ${fmt(st.balance)}`) : st.pending.length} /></Box> };
  });
  // Окно групп ограничивает и число внутренних списков: размер DOM не растёт с числом городов.
  const groupedPanels = (groups: { height: number; content: ReactNode; focusable?: boolean }[]) => groups.length > 0
    ? <MapPanelWindow force focusable={i => groups[i].focusable !== false} count={groups.length} pinned={panelGroupDrag} rowHeight={i => groups[i].height}>{i => <Box onDragStartCapture={() => setPanelGroupDrag(i)} onDragEndCapture={() => setPanelGroupDrag(null)}>{groups[i].content}</Box>}</MapPanelWindow> : null;
  // все действия этой вкладки — её глагол и цвет, как на карте города
  const RUN_VERB: Partial<Record<CityActionMode, [string, 'primary' | 'danger' | 'accent']>> = {
    build: ['Построить', 'primary'], move: ['Переместить', 'accent'], demolish: ['Снести', 'danger'], reconstruct: ['Реконструировать', 'primary'], renovate: ['Реновировать', 'primary'],
  };
  const runVerb: [string, 'primary' | 'danger' | 'accent'] = RUN_VERB[mode] && withPending.every(r => live(r.account)!.pending.every(p => p.kind === mode)) ? RUN_VERB[mode]! : ['Выполнить', 'primary'];
  const pendingFooter = pendingTotal > 0 && <>
    <FooterButton label={runAll ? `Выполняется ${runAll.done} из ${runAll.total} городов` : runVerb[0]} tone={runVerb[1]} icon={CheckIcon} count={pendingTotal} busy={!!runAll}
      onClick={() => { void executeAll(); }} />
    <CancelButton disabled={!!runAll} onClick={() => { for (const r of withPending) live(r.account)!.cancelPending(); }} />
  </>;

  const planDirty = planDraft != null && JSON.stringify(planDraft) !== JSON.stringify(globalPlan);
  const [planSaving, setPlanSaving] = useState(false);
  const savePlan = async () => {
    if (!planDraft) return;
    setPlanSaving(true);
    const r = await api.saveGlobalUpgradePlan(planDraft).catch(e => ({ ok: false, error: String(e) }));
    setPlanSaving(false);
    if (r.ok) { setGlobalPlan(planDraft); setPlanDraft(null); showFlash('Общий план сохранён', true); }
    else showFlash(r.error ?? 'Ошибка', false);
  };
  const planFooter = planDirty && <>
    <FooterButton label="Сохранить" icon={CheckIcon} count={plan.length} busy={planSaving} onClick={() => { void savePlan(); }} />
    <CancelButton disabled={planSaving} onClick={() => setPlanDraft(null)} />
  </>;
  const reconDirtyCities = mode === 'reconstruct' && !cur ? mounted.filter(a => states[a]?.reconDirty) : [];
  const [reconSaving, setReconSaving] = useState(false);
  const reconFooter = reconDirtyCities.length > 0 && <>
    <FooterButton label="Сохранить" icon={CheckIcon} count={reconDirtyCities.length} busy={reconSaving} onClick={() => { void (async () => { setReconSaving(true); try { for (const a of reconDirtyCities) await statesRef.current[a]?.saveRecon(); } finally { setReconSaving(false); } })(); }} />
    <CancelButton disabled={reconSaving} onClick={() => { for (const a of reconDirtyCities) states[a]?.resetRecon(); }} />
  </>;
  const queueDirtyCities = mode === 'queue' && !cur ? mounted.filter(a => states[a]?.queueDirty) : [];
  const [queueSaving, setQueueSaving] = useState(false);
  const saveQueues = async () => {
    setQueueSaving(true);
    let fail = 0;
    for (const a of queueDirtyCities) if (!await statesRef.current[a]?.saveQueue()) fail++;
    setQueueSaving(false);
    showFlash(fail ? `Не сохранилось в ${fail} ${plural(fail, 'городе', 'городах', 'городах')}` : 'Очереди сохранены', !fail);
    load();
  };
  const queueFooter = queueDirtyCities.length > 0 && <>
    <FooterButton label="Сохранить" icon={CheckIcon} count={queueTotal} busy={queueSaving} onClick={() => { void saveQueues(); }} />
    <CancelButton disabled={queueSaving} onClick={() => { for (const a of queueDirtyCities) states[a]?.resetQueue(); }} />
  </>;
  const boosterFooter = <>
    <FooterButton label="Применить" icon={ZapIcon} count={boosterAdd.length} busy={boosterSaving} onClick={() => { void applyBoosters(); }} />
    <CancelButton disabled={boosterSaving} onClick={() => setBoosterAdd([])} />
  </>;
  let side: ReactNode = null, headActions: ReactNode = undefined;
  const hovered = mode === 'view' && !narrow && hoverCity ? cities.find(r => r.account === hoverCity) : undefined;
  const hoveredSummary = hovered ? `Зданий: ${hovered.buildings.length} · ${fmt(hovered.profit)}/ч · строится ${hovered.buildings.filter(isBuilding).length}` : '';
  const hoveredStats = hovered ? statsByCity.get(hovered.account) : undefined;
  if (hovered && hoveredStats) {
    // наведение на город (ПК): в сайдбаре его «Показатели» целиком, как у открытого города; увели курсор — снова все города
    side = <StatsPanel raw={hoveredStats.raw} s={hoveredStats.s} projected={hoveredStats.projected} mods={hoveredStats.mods} missingBuildings={[...new Set(hovered.buildings.filter(b => !statsMap.has(b.id)).map(b => b.id))]} wallet={walletOf(hovered, hoveredStats.s.profitFinal)} />;
  } else if (mode === 'view') {
    side = <>
      <WalletTop w={walletAll} />
      <Summary tone="accent">
        <Box sx={{ display: 'flex', gap: 2 }}>
          <Tile value={<CoinValue value={fmt(totalProfit)} />} label="доход в час" color="accent.fg" />
          <Tile value={totalProfit > 0 ? `+${Math.max(0, (totalFinal / totalProfit - 1) * 100).toFixed(0)}%` : '—'} label="потенциал" color="success.fg" />
        </Box>
        <SumLine left={`жителей ${fmt(totalPop)}`} right={`строится ${buildingNow}`} />
      </Summary>
      {draftList}
      <Caption right={cities.length}>Города</Caption>
      {cityList(cities, r => { const n = r.buildings.filter(isBuilding).length; return n ? `строится ${n}` : `жителей ${fmt(r.population)}`; },
        r => <Val><CoinValue value={fmt(r.profit)} /></Val>, true)}
    </>;
  } else if (mode === 'upgrade') {
    // по каждому правилу: сколько зданий этого типа во всех городах, сколько уже на цели и монет до цели
    // (цена улучшения по формуле игры без скидок политик и гильдии — у каждого города они свои)
    const rules = plan.map(g => {
      let n = 0, done = 0, cost = 0;
      const info = catMap.get(g.family_id) as BuildingParam | undefined;
      for (const r of cities) for (const b of live(r.account)?.buildings ?? r.buildings) if (b.id === g.family_id) {
        n++;
        const lvl = (Number(b.level) || 0) - (isBuilding(b) ? 1 : 0);
        if (lvl >= g.target_level) done++;
        else if (info) for (let l = Math.max(1, isBuilding(b) ? lvl + 1 : lvl); l < g.target_level; l++) cost += upgradeStep(info, l);
      }
      return { ...g, n, done, cost };
    });
    const all = rules.reduce((s, g) => s + g.n, 0), allDone = rules.reduce((s, g) => s + g.done, 0), allCost = rules.reduce((s, g) => s + g.cost, 0);
    const q = planSearch.toLowerCase();
    const addList = planAdd ? catalog.filter(b => b.category !== 'special' && buildingCat(b.id) === (buildCats.includes(catFilter) ? catFilter : buildCats[0]) && (!q || buildingName(b).toLowerCase().includes(q))) : [];
    side = <>
      <Button leadingVisual={planAdd ? XIcon : PlusIcon} block onClick={() => setPlanAdd(v => !v)}>{planAdd ? 'Готово' : 'Добавить здание'}</Button>
      {planAdd && <>
        <TextInput placeholder="Поиск" value={planSearch} onChange={e => setPlanSearch(e.target.value)} block />
        <div id="map-cat-tabs">
          {buildCats.map(c => <span key={c} className={'map-cat-tab' + ((buildCats.includes(catFilter) ? catFilter : buildCats[0]) === c ? ' active' : '')} onClick={() => setCatFilter(c)}>{c}</span>)}
        </div>
        {<MapPanelWindow count={addList.length}>{i => { const b = addList[i];
          const has = plan.find(r => r.family_id === b.id);
          return <BuildItem key={b.id} id={b.id} name={buildingName(b)} active={!!has} unavailable={false}
            sub={has ? `в плане до ур. ${has.target_level}` : `до ур. ${Math.max(1, Math.floor(Number(addLevel)) || 1)}`}
            onClick={() => { const lvl = Math.max(1, Math.floor(Number(addLevel)) || 1); setPlanDraft(p => [...(p ?? globalPlan).filter(r => r.family_id !== b.id), { family_id: b.id, target_level: lvl }]); }} />;
        }}</MapPanelWindow>}
      </>}
      {rules.length > 0 && (
        <Summary tone="success">
          <Box sx={{ display: 'flex', gap: 2 }}>
            <Tile value={`${all ? Math.round(allDone / all * 100) : 0}%`} label="плана выполнено" color="success.fg" />
            <Tile value={<CoinValue value={fmt(allCost)} />} label="монет до цели" />
          </Box>
          <PlanBar done={allDone} wip={0} span={all || 1} size="large" bg="canvas.default" />
          <SumLine left={`${rules.length} ${plural(rules.length, 'правило', 'правила', 'правил')} · все города`} right={`строится ${buildingNow}`} />
        </Summary>
      )}
      {rules.length === 0 ? (!planAdd && <Empty>Общий план пуст</Empty>) : <MapPanelWindow count={rules.length}>{i => { const g = rules[i]; return (
        <Row key={g.family_id} lead={<Thumb id={g.family_id} size={36} bg="canvas.default" />} title={labelFor(g.family_id)}
          sub={`до ур. ${g.target_level} · ${g.n} ${plural(g.n, 'здание', 'здания', 'зданий')}`} sx={SWAP}
          fill={g.n ? fillOf([[FILL_DONE, g.done / g.n * 100]]) : undefined}
          trail={<>
            <Box as="span" className="sw-v">{g.n && g.done >= g.n ? <Val><Octicon icon={CheckIcon} /></Val> : <Val><CoinValue value={fmtUp(g.cost)} /></Val>}</Box>
            <Box as="span" className="sw-x"><IconButton size="small" variant="invisible" icon={XIcon} aria-label="Убрать из плана" onClick={() => setPlanDraft(p => (p ?? globalPlan).filter(r => r.family_id !== g.family_id))} /></Box>
          </>} />
      ); }}</MapPanelWindow>}
    </>;
  } else if (mode === 'queue') {
    const groups = cities.filter(r => queueOf(r).length > 0);
    // на каждый город свой бюджет (80% его монет): «хватит» считается по городу, итог — сумма
    let total = 0, fit = 0;
    for (const r of groups) {
      const st = live(r.account);
      if (!st) continue;
      let run = 0;
      for (const p of st.queuePrices) { total += p ?? 0; if ((run += p ?? 0) <= st.balance * 0.8) fit++; }
    }
    side = <>
      {groups.length === 0 ? <Empty>Ручных улучшений в очереди нет</Empty> : <>
        <Summary tone="accent">
          <Box sx={{ display: 'flex', gap: 2 }}>
            <Tile size={2} value={queueTotal} label="в очереди" color="accent.fg" />
            <Tile size={2} value={<CoinValue value={fmt(total)} />} label="монет на всё" />
          </Box>
          <SumLine left={`хватит на ${fit} из ${queueTotal}`} right="бюджет 80%" />
        </Summary>
        {groupedPanels(groups.map(r => {
          const st = live(r.account), q = queueOf(r);
          return { height: q.length * 60 + 20, content: (
            <Box key={r.account} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Caption right={q.length}>{r.account}</Caption>
              <QueuePanel summary={false} queue={q} owned={st?.buildings ?? r.buildings} labelFor={labelFor} prices={st?.queuePrices ?? q.map(() => null)} balance={st?.balance ?? r.balance ?? 0}
                onReorder={(from, to) => st?.editQueue(p => { const n = [...p]; const [x] = n.splice(from, 1); n.splice(to, 0, x); return n; })}
                onRemove={i => st?.editQueue(p => p.filter((_, k) => k !== i))} />
            </Box>
          ) };
        }))}
      </>}
    </>;
  } else if (mode === 'boosters') {
    const totals = new Map<string, number>();
    for (const v of Object.values(boosters)) for (const b of v.stock) totals.set(b.name, (totals.get(b.name) ?? 0) + b.available);
    const list = [...totals].sort((a, b) => b[1] - a[1]);
    const activeAll = Object.entries(boosters).flatMap(([a, v]) => v.active.map(b => ({ ...b, account: a }))).sort((x, y) => x.ends_at - y.ends_at);
    side = <>
      {boostersLoading && !list.length ? <Empty>Загрузка…</Empty> : list.length === 0 ? <Empty>Ускорителей на складах нет</Empty> : <>
        <Caption>На складе, все города</Caption>
        {<MapPanelWindow count={list.length}>{i => { const [name, n] = list[i];
          const where = cities.filter(r => freeStock(r.account, name) > 0).length;
          return <Row key={name} lead={boosterCard(name, n || undefined, !n)} title={boosterLabel(name)}
            sub={where ? `в ${where} ${plural(where, 'городе', 'городах', 'городах')}` : 'всё уже в очередях'}
            fill={boosterPick === name ? fillOf([[FILL_WIP, 100]]) : undefined}
            onClick={() => setBoosterPick(p => p === name ? '' : name)} />;
        }}</MapPanelWindow>}
      </>}
      {boosterAdd.length > 0 && <Caption right={boosterAdd.length}>Ждут выполнения</Caption>}
      {<MapPanelWindow count={boosterAdd.length}>{i => { const b = boosterAdd[i]; return (
        <Row key={i} lead={boosterCard(b.name)} title={b.account} sub={boosterLabel(b.name)}
          trail={<IconButton size="small" variant="invisible" icon={XIcon} aria-label="Убрать" disabled={boosterSaving} onClick={() => setBoosterAdd(p => p.filter((_, k) => k !== i))} />} />
      ); }}</MapPanelWindow>}
      {activeAll.length > 0 && <Caption right={activeAll.length}>Активны</Caption>}
      {<MapPanelWindow count={activeAll.length}>{i => { const b = activeAll[i]; return (
        <Row key={`${b.account}:${b.name}`} lead={boosterCard(b.name)} title={b.account} bg="attention.subtle"
          sub={`${b.label || boosterLabel(b.name)} · ещё ${fmtTimeLeft(b.ends_at - Date.now())}`}
          trail={<Val mono color="attention.fg">{new Date(b.ends_at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</Val>} />
      ); }}</MapPanelWindow>}
    </>;
    headActions = <IconButton size="small" variant="invisible" icon={SyncIcon} aria-label="Обновить склады" disabled={boostersLoading} onClick={loadBoosters} />;
  } else if (mode === 'forecast') {
    side = <><ForecastCapNote cap={forecastCap} /><ForecastPanel events={forecast} loading={forecastLoading} labelFor={labelFor} place={e => e.account} /></>;
    headActions = <IconButton size="small" variant="invisible" icon={SyncIcon} aria-label="Пересчитать прогноз" disabled={forecastLoading} onClick={loadForecast} />;
  } else if (mode === 'log') {
    const boosterLabel = (id: string) => knownItemName(Number(id)) ?? `Ускоритель #${id}`;
    side = <LogPanel rows={log} loading={logLoading} label={r => logLabel(r, labelFor, boosterLabel)} labelFor={labelFor} place={r => r.account} />;
    headActions = <IconButton size="small" variant="invisible" icon={SyncIcon} aria-label="Обновить лог" disabled={logLoading} onClick={loadLog} />;
  } else {
    const deferred = cities.filter(r => (r.buildPlan ?? []).length > 0);
    const deferredRows = deferred.flatMap(r => r.buildPlan.map(p => ({ r, p })));
    side = <>
      {buildPicker}
      {demolishSummary}
      {reconSummary}
      {renovSummary}
      {groupedPanels(toolGroups)}
      {groupedPanels(pendingGroups)}
      {mode === 'build' && deferred.length > 0 && <>
        <Caption right={deferred.reduce((s, r) => s + r.buildPlan.length, 0)}>Ждут монет</Caption>
        {<MapPanelWindow count={deferredRows.length}>{i => { const { r, p } = deferredRows[i]; return (
          <Row key={`${r.account}:${p.x},${p.y}`} lead={<Thumb id={p.family_id} size={36} bg="canvas.default" />} title={labelFor(p.family_id)}
            sub={`${r.account} · ${p.x},${p.y}`} fill={fillOf([[FILL_ATTENTION, 100]])} onClick={() => openCity(r.account)} />
        ); }}</MapPanelWindow>}
      </>}
    </>;
  }

  // данных вкладки ещё нет — шапка сайдбара остаётся, по центру спиннер
  const overviewBusy = !loaded && !loadErr || (mode === 'forecast' && forecastLoading) || (mode === 'log' && logLoading && !log.length)
    || (mode === 'boosters' && boostersLoading && !Object.keys(boosters).length);
  const panelToggle = useMemo(() => narrow
    ? <IconButton size="small" variant="invisible" icon={panelCollapsed ? ChevronUpIcon : ChevronDownIcon}
        aria-label={panelCollapsed ? 'Развернуть панель' : 'Свернуть панель'} onClick={() => setPanelCollapsed(v => !v)} />
    : null, [narrow, panelCollapsed]);
  // точки на доке: у текущего города — его, в сводке — общий план, очереди и черновики всех городов
  const dots: Partial<Record<PanelMode, boolean>> = { upgrade: globalPlan.length > 0, queue: queueTotal > 0 };
  for (const a of mounted) for (const [k, v] of Object.entries(states[a]?.dots ?? {})) if (v) dots[k as PanelMode] = true;

  const paletteDots = useMemo(() => dots, [JSON.stringify(dots)]);

  const mapEl = (
    <CityActionsCanvas
      buildings={allBuildings}
      type="city"
      mapKey={`world:${district}`}
      mode={mode}
      validSet={mapSets.valid}
      pickedSet={mapSets.picked}
      targets={allTargets}
      queue={allQueue}
      globalPlan={plan}
      catalog={catalog}
      onPick={onPick}
      onUnlockCell={onUnlockCell}
      focusSet={mapSets.focus}
      dayNight={dayNight}
      world={world}
      district={district}
      minScale={minScale}
      camera={camera}
      onView={onView}
      onLoadState={onMapLoadState}
      externalLoader={!startupReady}
      onCameraCancel={() => { clickedCity.current = null; overviewFlight.current = false; }}
      fills={fills}
      regions={regions}
      onTap={onTap}
      onHoverCell={onHoverCell}
    />
  );

  return (
    <Box sx={{
      display: 'flex', height: 'calc(100vh - var(--header-h))',
      '@media (max-width: 768px)': { flexDirection: 'column', height: 'calc(100dvh - 52px)' },
    }}>
      <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
        <Box data-map-startup-content aria-hidden={!startupReady} sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0, visibility: startupReady ? 'visible' : 'hidden' }}>
        {/* шапка: все города или текущий город (его шапка встаёт сюда порталом) */}
        <Box ref={setHeadEl} sx={{ flexShrink: 0 }}>
          {!cur && <>
            <Box sx={{ p: 2, bg: 'canvas.subtle', borderBottom: '1px solid', borderColor: 'border.default', display: 'flex', alignItems: 'center', gap: 2 }}>
              <Box sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: 2, flexWrap: narrow ? 'nowrap' : 'wrap' }} title={summary}>
                {/* наведение на город (Показатели, ПК): его имя и цифры в шапке, увели курсор — снова все города */}
                <Heading as="h3" sx={{ fontSize: 2, m: 0, whiteSpace: 'nowrap' }}>{hovered ? hovered.account : 'Все города'}</Heading>
                {!narrow && <Text sx={{ fontSize: 0, color: 'fg.muted' }}>{hovered ? hoveredSummary : summary}</Text>}
              </Box>
              <DayNightMenu value={dayNight} onChange={setDayNight} />
              {narrow
                ? <IconButton icon={SyncIcon} aria-label="Обновить" disabled={refreshing} onClick={refreshAll} />
                : <Button leadingVisual={SyncIcon} loading={refreshing} disabled={refreshing} onClick={refreshAll}>Обновить</Button>}
            </Box>
            {flash && <Box sx={{ px: 3, pt: 2 }}><Flash variant={flash.ok ? 'success' : 'danger'}>{flash.msg}</Flash></Box>}
          </>}
          {/* город ещё грузится: та же шапка по данным общего снимка; пришла шапка города — эта прячется */}
          {curRow && <Box sx={HIDE_WHEN_FILLED}>
            <SnapshotCityHead key={curRow.account} name={curRow.account} summary={`Зданий: ${curRow.buildings.length}${curRow.updated_at ? ` · Обновлено: ${new Date(curRow.updated_at).toLocaleString('ru')}` : ''}`}
              narrow={narrow} onBack={goAll} dayNight={dayNight} onDayNight={setDayNight} onUpdated={reloadSnapshot} />
          </Box>}
        </Box>
        <Box ref={mapBoxRef} onMouseMove={onMapMouse} sx={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
          {/* «Строительство»: цена выбранного здания в городе под курсором и сколько монет не хватает */}
          {(() => {
            const bi = buildHover && buildFamily ? buildInfo.get(buildHover) : undefined;
            return (
              <Box ref={tipRef} sx={{ position: 'absolute', left: 0, top: 0, zIndex: 2, pointerEvents: 'none', display: bi ? 'flex' : 'none', flexDirection: 'column', gap: '2px',
                bg: 'canvas.overlay', border: '1px solid', borderColor: 'border.default', borderRadius: 2, boxShadow: 'shadow.medium', px: 2, py: 1, fontSize: 0, whiteSpace: 'nowrap' }}>
                {bi && <>
                  <Text sx={{ fontWeight: 'semibold' }}>{buildHover}</Text>
                  {bi.block
                    ? <Text sx={{ color: 'danger.fg' }}>Нельзя: {bi.block}</Text>
                    : <>
                        <CoinValue value={fmtUp(bi.price)} />
                        <Text sx={{ color: bi.short > 0 ? 'attention.fg' : 'success.fg' }}>{bi.short > 0 ? `не хватает ${fmtUp(bi.short)} — построится, когда накопит` : 'монет хватает'}</Text>
                      </>}
                </>}
              </Box>
            );
          })()}
          {loadErr
            ? <Box sx={{ flex: 1, p: 3 }}><LoadError error={loadErr} onRetry={load} /></Box>
            : loaded && cities.length === 0
              ? <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Text sx={{ color: 'fg.muted' }}>Снимков городов ещё нет — нажмите «Обновить»</Text></Box>
              : loaded && resourcesLoaded && (startupReady || !dataPending) && cities.length > 0 && mapEl}
          {/* острова — по центру над картой, сразу под шапкой */}
          <Box sx={{ position: 'absolute', left: 2, right: 2, top: 3, display: 'flex', justifyContent: 'center', pointerEvents: 'none', '& > *': { pointerEvents: 'auto' } }}>
            <MapIslandSwitch items={CITY_DISTRICTS} value={district} onChange={d => { setDistrict(d); setBuildFamily(''); }} />
          </Box>
          {district === 'd2' && <Box sx={{ position: 'absolute', left: 2, top: 3, maxWidth: 240, p: 2, borderRadius: 2, bg: 'canvas.overlay', color: 'fg.muted', fontSize: 0, pointerEvents: 'none' }}>
            Энергия на клетках: +25% к населению жилых зданий или доходу коммерческих; +50% на пересечении потоков. Подписи видны при приближении.
          </Box>}
          <Box sx={{
            position: 'absolute', left: 2, right: 2, bottom: 3, display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto minmax(0,1fr)', alignItems: 'center', columnGap: 2,
            pointerEvents: 'none', '& > *': { pointerEvents: 'auto' },
            '@media (max-width: 768px)': { display: 'flex', flexDirection: 'column-reverse', alignItems: 'center', gap: 2 },
          }}>
            <Box sx={{ gridColumn: 2, minWidth: 0, maxWidth: '100%', display: 'flex' }}><WorldMapPalette mode={panelMode} onSelect={selectPanel} dots={paletteDots} /></Box>
            {/* уровень кисти «Плана» — общий для всех городов, виден и без текущего города */}
            <Box ref={setDockEl} sx={{ gridColumn: 3, justifySelf: 'start', '&:empty': { display: 'none' } }}>
              {!cur && (mode === 'upgrade' || mode === 'reconstruct') && (mode === 'reconstruct' ? <MapBrushLevel reconstruction value={reconStep} onChange={setReconStep} /> : <MapBrushLevel value={Math.max(1, Math.floor(Number(addLevel)) || 1)} onChange={v => setAddLevel(String(v))} />)}
            </Box>
          </Box>
        </Box>
        </Box>
        {!startupReady && <Box data-map-startup-loader sx={{ position: 'absolute', inset: 0, zIndex: 5, bg: 'canvas.default', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 3 }}>
          {loadErr ? <LoadError error={loadErr} onRetry={load} />
            : <MapLoader pct={!dataPending && loaded && resourcesLoaded ? startupProgress.pct : DATA_SHARE / 2} text={!dataPending && loaded && resourcesLoaded ? startupProgress.text : 'Данные городов…'} />}
        </Box>}
      </Box>
      <Box data-map-sidebar sx={{
        width: 'var(--sidebar-w)', flexShrink: 0, minHeight: 0, display: 'flex', flexDirection: 'column',
        borderLeft: '1px solid', borderColor: 'border.default',
        '@media (max-width: 768px)': { width: '100%', height: panelCollapsed ? '49px' : '45%', borderLeft: 0, borderTop: '1px solid', borderTopColor: 'border.default', overflow: 'hidden' },
      }}>
        {/* сайдбар: все города или текущий город (его панель встаёт сюда порталом) */}
        <Box ref={setSideEl} sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {/* «Строительство»: список зданий один на все города — и в открытом городе */}
          {(!cur || mode === 'build') && (
            <PanelShell mode={panelMode} hint={FAR_HINT[panelMode] ?? ''} actions={<>{headActions}{panelToggle}</>} busy={overviewBusy} footer={mode === 'reconstruct' ? reconFooter || undefined : ACTION_TABS.has(mode) ? pendingFooter || undefined : mode === 'boosters' && boosterAdd.length ? boosterFooter : mode === 'queue' ? queueFooter || undefined : mode === 'upgrade' ? planFooter || undefined : undefined}>
              {side}
            </PanelShell>
          )}
          {cur && mode !== 'build' && <Box sx={{ ...HIDE_WHEN_FILLED, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            {/* «Показатели» считаются по снимку сразу — вместо спиннера; остальным вкладкам нужны данные города */}
            {mode === 'view' && curStats
              ? <PanelShell mode={panelMode} hint={HINT_VIEW} actions={panelToggle}>
                  <StatsPanel raw={curStats.raw} s={curStats.s} projected={curStats.projected} mods={curStats.mods} missingBuildings={curRow ? [...new Set(curRow.buildings.filter(b => !statsMap.has(b.id)).map(b => b.id))] : []} wallet={curRow && walletOf(curRow, curStats.s.profitFinal)} />
                </PanelShell>
              : <PanelShell mode={panelMode} hint={FAR_HINT[panelMode] ?? ''} actions={panelToggle} busy />}
          </Box>}
        </Box>
      </Box>
      {withWarm.map(a => (
        <WorldCityEditor key={a} district={district} account={a} mode={mode} onModeChange={setMode} onBack={editorBack} hidden={a !== cur} tool={tool}
          slots={slots} onMap={onMap} dayNight={dayNight} onDayNight={setDayNight} panelActions={panelToggle} />
      ))}
    </Box>
  );
}

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
