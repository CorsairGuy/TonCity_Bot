import {useEffect,useMemo,useRef,useState} from 'react';
import {Box,Button,Flash,Heading,IconButton,Text} from '@primer/react';
import {GraphIcon,PlusIcon,ArrowBothIcon,GoalIcon,ChevronDownIcon,ChevronUpIcon,SyncIcon} from '@primer/octicons-react';
import {CityActionsCanvas,type WorldLayout} from '../components/CityActionsCanvas';
import {PanelShell,MapPalette,Row,Summary,Tile,Empty,type PanelMode} from './cityMapPanels';
import {useAsk} from '../hooks/useAsk';
import {MapLoader} from '../components/MapLoader';
import {useNarrow} from '../hooks/useNarrow';
import {useMapDayNight} from '../hooks/useMapDayNight';
import {DayNightMenu} from '../components/DayNightMenu';
import {loadIslands,type IslandResult} from '../islandLoader';

type Piece={x:number;y:number;kind:string;resident?:string;level?:number;upgrade_cost?:number|null};
type IslandData={board:{x:number;y:number;ground:string;lit?:boolean}[];pieces:Piece[];buildings?:{kind:string;cost:number|null;day:number}[];residents?:{resident:string}[];warmth?:number;stored?:number;day?:number;fire?:number;running?:boolean;gold?:number;tree?:{upgrade_cost:number|null;upgrade_day:number};santa?:{wishes?:{item_id:number;amount:number}[];granted?:boolean;windows:number;day?:number}};
type Island=IslandResult<IslandData>;
type LayoutPlan={accountId:number;token:string;currentRate:number;estimatedRate:number;improvement:number;moves:{piece:number;kind:string;resident:string|null;from:{x:number;y:number};to:{x:number;y:number}}[];approximate:boolean};
const STEP=16, SPAN=12, ORIGIN=5;
const TOOLS=[[{mode:'view' as const,icon:GraphIcon,title:'Показатели'}],[{mode:'build' as const,icon:PlusIcon,title:'Строительство'},{mode:'move' as const,icon:ArrowBothIcon,title:'Перемещение'},{mode:'upgrade' as const,icon:GoalIcon,title:'Улучшение'}]];
export function LongNightWorld(){
 const [islands,setIslands]=useState<Island[]>([]),[loaded,setLoaded]=useState(false),[selected,setSelected]=useState<number|null>(null),[loading,setLoading]=useState(false),[acting,setActing]=useState(false),[error,setError]=useState(''),[mode,setMode]=useState<PanelMode>('view'),[kind,setKind]=useState(''),[moving,setMoving]=useState<number|null>(null),[cell,setCell]=useState<{x:number;y:number}|null>(null);
 const [panelCollapsed,setPanelCollapsed]=useState(false);
 const [layoutPlan,setLayoutPlan]=useState<LayoutPlan|null>(null),[layoutBusy,setLayoutBusy]=useState(false),[layoutMessage,setLayoutMessage]=useState('');
 const request=useRef<AbortController|null>(null);
 const [dayNight,setDayNight]=useMapDayNight();
 const narrow=useNarrow(),ask=useAsk(),cols=Math.max(1,Math.ceil(Math.sqrt(islands.length)));
 async function refresh(clearError=true){
  request.current?.abort();const controller=new AbortController();request.current=controller;setLoading(true);if(clearError)setError('');
  try{await loadIslands<IslandData>(controller.signal,rows=>{setIslands(prev=>rows.map(row=>{const old=prev.find(x=>x.id===row.id);return old?.data?{...old,loading:true}:row}));if(!rows.length)setLoaded(true)},(index,row)=>{setIslands(prev=>prev.map((x,i)=>i===index?(row.error&&x.data?{...x,loading:false,error:row.error}:row):x));setLoaded(true)})}
  catch(e){if(!controller.signal.aborted){setError(e instanceof Error?e.message:String(e));setLoaded(true)}}
  finally{if(request.current===controller){request.current=null;setLoading(false)}}
 }
 useEffect(()=>{void refresh();return()=>{request.current?.abort();request.current=null}},[]);
 const world=useMemo<WorldLayout>(()=>{const coordsList:{x:number;y:number}[]=[],regions:WorldLayout['regions']=[];islands.forEach((v,i)=>{const ox=(i%cols)*STEP,oy=Math.floor(i/cols)*STEP;regions.push({gx:ox,gy:oy,span:SPAN,hidden:!v.data?.board?.length});coordsList.push({x:ox,y:oy},{x:ox+10,y:oy+10});for(const p of v.data?.board||[])if(Number.isFinite(p.x)&&Number.isFinite(p.y))coordsList.push({x:ox+ORIGIN+p.x,y:oy+ORIGIN+p.y})});const litCells=new Set<string>();islands.forEach((v,i)=>{for(const p of v.data?.board||[])if(p.lit)litCells.add(`${(i%cols)*STEP+ORIGIN+p.x}_${Math.floor(i/cols)*STEP+ORIGIN+p.y}`)});return{kind:'long-night',litCells,coordsList,regions,roadMap:{},lockedCells:new Map(),cityAt:(x,y)=>{const c=Math.floor(x/STEP),r=Math.floor(y/STEP);const index=r*cols+c;return c>=0&&c<cols&&r>=0&&index<islands.length&&islands[index]?.data?.board?.length?index:-1}}},[islands,cols]);
 const buildings=useMemo(()=>islands.flatMap((v,i)=>{
   const data=v.data;if(!data)return [];
   const occupied=new Set((data.pieces||[]).map(p=>`${p.x}_${p.y}`));
   const extras:Piece[]=[];let rock=0;
   for(const p of data.board||[]){
     if(occupied.has(`${p.x}_${p.y}`))continue;
     if(p.ground==='rock')extras.push({x:p.x,y:p.y,kind:`rocks${rock++%3+1}`});
     if(p.ground==='santa')extras.push({x:p.x,y:p.y,kind:data.santa?.day!=null&&Number(data.day)>=data.santa.day?'cabin_santa':'cabin_santa_locked'});
   }
   const pond=(data.board||[]).filter(p=>p.ground==='pond');
   if(pond.length===2&&!occupied.has(`${pond[0].x}_${pond[0].y}`))extras.push({x:pond[0].x,y:pond[0].y,kind:pond[0].y===pond[1].y?'pond_x':'pond_y'});
   if(data.tree&&!occupied.has('0_0')&&!extras.some(p=>p.x===0&&p.y===0))extras.push({x:0,y:0,kind:'great_tree'});
   return [...(data.pieces||[]),...extras].filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)).map(p=>{
     const sprite=p.kind==='great_tree'?`great_tree_lit_${Number(data.fire)>=8?3:Number(data.fire)>=4?2:Number(data.fire)>=1?1:0}`:p.kind==='cabin'?`cabin_${p.resident}`:({rink:'b_rink',bandstand:'b_bandstand',workshop:'b_workshop',belfry:'b_belfry',observatory:'b_observatory'} as Record<string,string>)[p.kind]||p.kind;
     return {x:(i%cols)*STEP+ORIGIN+p.x,y:Math.floor(i/cols)*STEP+ORIGIN+p.y,id:`ln_${sprite}`,level:0};
   });
 }),[islands,cols]);
 const current=islands.find(x=>x.id===selected),piece=current?.data?.pieces?.find(p=>p.x===cell?.x&&p.y===cell?.y),pieceIndex=current?.data?.pieces?.indexOf(piece!)??-1;
 async function action(name:string,body:object,description:string){if(!current?.data||current.loading||current.error||acting||layoutBusy||!await ask('Подтвердите действие',description))return;setActing(true);setError('');try{const r=await fetch(`/api/long-night/${current.id}/island/${name}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!j.ok)throw Error(j.error);await refresh();setMoving(null)}catch(e){setError(String(e));await refresh(false)}finally{setActing(false)}}
 async function calculateLayout(){
  if(!current?.data||current.loading||current.error||layoutBusy||acting)return;
  const accountId=current.id;setLayoutPlan(null);setLayoutMessage('');setLayoutBusy(true);
  try{const response=await fetch(`/api/long-night/${accountId}/island-layout/optimize`,{method:'POST'}),result=await response.json();if(!response.ok||!result.ok)throw Error(result.error||'Ошибка поиска');setLayoutPlan({...result,accountId});}
  catch(e){setLayoutMessage(e instanceof Error?e.message:String(e))}finally{setLayoutBusy(false)}
 }
 async function applyLayout(){
  const plan=layoutPlan;if(!plan||plan.accountId!==current?.id||!plan.moves.length||layoutBusy||acting)return;
  if(!await ask('Применить расстановку?',`Будет выполнено ${plan.moves.length} перемещений. Оценка: ${plan.currentRate.toFixed(1)} → ${plan.estimatedRate.toFixed(1)} тепла в час. Постройки и улучшения покупать не будем.`))return;
  setLayoutBusy(true);setLayoutMessage('');setLayoutPlan(null);
  try{const response=await fetch(`/api/long-night/${plan.accountId}/island-layout/apply`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:plan.token})}),result=await response.json();if(!response.ok||!result.ok)throw Error(`${result.error||'Ошибка перемещения'} Выполнено: ${result.completed||0} из ${plan.moves.length}.`);setLayoutMessage(`Готово: ${result.completed} перемещений, игра показывает ${Number(result.data?.rate??0).toFixed(1)} тепла в час.`)}
  catch(e){setLayoutMessage(e instanceof Error?e.message:String(e))}finally{await refresh(false);setLayoutBusy(false)}
 }
 function tap(x:number,y:number){const i=world.cityAt(x,y);if(i<0)return;const v=islands[i];if(!v.data||v.loading||v.error)return;const p={x:x-(i%cols)*STEP-ORIGIN,y:y-Math.floor(i/cols)*STEP-ORIGIN};if(selected!==v.id){setSelected(v.id);setMoving(null);setCell(p);return}setCell(p);const plot=v.data?.board?.find(b=>b.x===p.x&&b.y===p.y);const occupied=v.data?.pieces?.some(b=>b.x===p.x&&b.y===p.y);if(mode==='build'&&kind&&plot?.ground==='plot'&&!occupied&&(kind==='lantern'||plot.lit))void action('build',{kind,...p,expected_cost:v.data?.buildings?.find(b=>b.kind===kind)?.cost},`Построить ${kind} на острове ${v.name} за ${v.data?.buildings?.find(b=>b.kind===kind)?.cost ?? 'неизвестную сумму'} тепла?`);if(mode==='move'&&moving!==null&&plot?.ground==='plot'&&!occupied&&(v.data?.pieces?.[moving]?.kind==='lantern'||plot.lit))void action('move',{piece:moving,...p,expected_piece:v.data?.pieces?.[moving]},`Переместить постройку на острове ${v.name}?`)}
 return <Box sx={{display:'flex',height:'calc(100vh - var(--header-h))','@media (max-width: 768px)':{flexDirection:'column',height:'calc(100dvh - 52px)'}}}>
 <Box sx={{display:'flex',flexDirection:'column',flex:1,minWidth:0,minHeight:0,position:'relative'}}>
 <Box sx={{p:2,bg:'canvas.subtle',borderBottom:'1px solid',borderColor:'border.default',display:'flex',alignItems:'center',gap:2}}>
 <Box sx={{flex:1,minWidth:0,display:'flex',alignItems:'baseline',justifyContent:'center',gap:2}}><Heading as="h3" sx={{fontSize:2,m:0}}>{current?.name||'Все острова'}</Heading>{!narrow&&<Text sx={{fontSize:0,color:'fg.muted'}}>{`Островов: ${islands.filter(x=>x.data).length}`}</Text>}</Box>
 <DayNightMenu value={dayNight} onChange={setDayNight}/>
 {current&&<Button onClick={()=>{setSelected(null);setCell(null);setMoving(null)}}>Все острова</Button>}
 {narrow?<IconButton icon={SyncIcon} aria-label="Обновить" disabled={loading} onClick={()=>void refresh()}/>:<Button leadingVisual={SyncIcon} loading={loading} disabled={loading} onClick={()=>void refresh()}>Обновить</Button>}
 </Box>{error&&<Box sx={{px:3,pt:2}}><Flash variant="danger">{error}</Flash></Box>}
 <Box sx={{display:'flex',flex:1,minHeight:0,position:'relative'}}>{!loaded ? <Box sx={{flex:1,display:'flex',alignItems:'center',justifyContent:'center'}}><MapLoader pct={20} text="Данные островов…" /></Box> : !islands.some(x=>x.data&&Array.isArray(x.data.board)&&x.data.board.length) ? <Box sx={{flex:1,p:3}}><Empty>Нет данных островов. Проверьте ошибки аккаунтов в панели и нажмите «Обновить».</Empty></Box> : <CityActionsCanvas buildings={buildings} type="city" mapKey="long-night-world" dayNight={dayNight} mode="view" validSet={new Set()} pickedSet={new Set()} targets={[]} queue={[]} globalPlan={[]} catalog={[]} onPick={()=>{}} world={world} minScale={0.05} loadTimeoutMs={8000} onTap={tap}/>}<Box sx={{position:'absolute',left:2,right:2,bottom:3,display:'grid',gridTemplateColumns:'minmax(0,1fr) auto minmax(0,1fr)',alignItems:'center',pointerEvents:'none','& > *':{pointerEvents:'auto'},'@media (max-width: 768px)':{display:'flex',justifyContent:'center'}}}><Box sx={{gridColumn:2,minWidth:0,maxWidth:'100%',display:'flex'}}><MapPalette mode={mode} onSelect={m=>{setMode(m);setMoving(null)}} dots={{}} tools={TOOLS}/></Box></Box></Box></Box>
 <Box data-map-sidebar sx={{width:'var(--sidebar-w)',flexShrink:0,minHeight:0,display:'flex',flexDirection:'column',borderLeft:'1px solid',borderColor:'border.default','@media (max-width: 768px)':{width:'100%',height:panelCollapsed?'49px':'45%',borderLeft:0,borderTop:'1px solid',borderTopColor:'border.default',overflow:'hidden'}}}><Box sx={{flex:1,minHeight:0,display:'flex',flexDirection:'column'}}><PanelShell mode={mode} title={current?.name||'Все острова'} hint="Выберите остров и клетку на карте" actions={narrow?<IconButton size="small" variant="invisible" icon={panelCollapsed?ChevronUpIcon:ChevronDownIcon} aria-label={panelCollapsed?'Развернуть панель':'Свернуть панель'} onClick={()=>setPanelCollapsed(v=>!v)}/>:null} busy={loading&&!loaded}>{current?<><Summary><Tile label="Тепло" value={String(current.data?.warmth??'—')}/><Tile label="Накоплено" value={String(current.data?.stored??'—')}/></Summary>{current.error&&<Flash variant="danger">{current.error}</Flash>}<Button onClick={()=>{setSelected(null);setCell(null);setMoving(null)}}>Все острова</Button><Button disabled={acting||layoutBusy||current.loading||!!current.error} onClick={()=>action('collect',{},'Собрать накопленное тепло?')}>Собрать тепло</Button>
 <Button disabled={acting||layoutBusy||current.loading||!!current.error} loading={layoutBusy} onClick={()=>void calculateLayout()}>Найти расстановку</Button>
 {layoutMessage&&<Text sx={{fontSize:0}}>{layoutMessage}</Text>}
 {layoutPlan?.accountId===current.id&&<Box sx={{display:'flex',flexDirection:'column',gap:2,p:2,border:'1px solid',borderColor:'border.default',borderRadius:2}}><Text sx={{fontSize:0}}>Тепло в час: {layoutPlan.currentRate.toFixed(1)} → {layoutPlan.estimatedRate.toFixed(1)} (+{layoutPlan.improvement.toFixed(1)}). Лучший найденный вариант; глобальный максимум не гарантирован.</Text><Text sx={{fontSize:0,color:'fg.muted'}}>Учитываются существующие постройки. Поиск не покупает и не улучшает здания.</Text><Button disabled={!layoutPlan.moves.length||layoutBusy} onClick={()=>void applyLayout()}>Применить · {layoutPlan.moves.length} перемещений</Button></Box>}
 {current.data?.running&&current.data.tree?.upgrade_cost!=null&&Number(current.data.day)>=current.data.tree.upgrade_day&&<Button disabled={acting||current.loading||!!current.error} onClick={()=>action('upgrade-tree',{expected_cost:current.data!.tree!.upgrade_cost},`Улучшить ёлку за ${current.data!.tree!.upgrade_cost} тепла?`)}>Улучшить ёлку · {current.data.tree.upgrade_cost}</Button>}
 {current.data?.santa?.wishes&&!current.data.santa.granted&&Number(current.data.gold)>=current.data.santa.windows&&current.data.santa.wishes.map((wish,i)=><Button key={i} disabled={acting||current.loading||!!current.error} onClick={()=>action('santa',{wish:i,expected_item:wish.item_id},`Попросить у Санты предмет #${wish.item_id} ×${wish.amount}?`)}>Санта: #{wish.item_id} ×{wish.amount}</Button>)}{cell&&current.data?.board?.some(p=>p.x===cell.x&&p.y===cell.y&&p.ground==='plot'&&p.lit)&&!piece&&current.data?.residents?.filter(r=>!current.data?.pieces?.some(p=>p.resident===r.resident)).map(r=><Button key={r.resident} disabled={acting||current.loading||!!current.error} onClick={()=>action('settle',{resident:r.resident,...cell},`Поселить ${r.resident} в выбранной клетке?`)}>Поселить {r.resident}</Button>)}{mode==='build'&&current.data?.buildings?.map(b=><Button key={b.kind} disabled={b.cost==null} variant={kind===b.kind?'primary':'default'} onClick={()=>setKind(b.kind)}>{b.kind} · {b.cost??'—'}</Button>)}{cell&&<Text>Клетка: {cell.x}, {cell.y}{piece?` · ${piece.kind}`:''}</Text>}{mode==='move'&&piece&&<Button onClick={()=>setMoving(pieceIndex)}>Выбрать для перемещения</Button>}{mode==='move'&&moving!==null&&<Text>Выберите новую клетку</Text>}{mode==='upgrade'&&piece&&<Button disabled={acting||current.loading||!!current.error||piece.upgrade_cost==null} onClick={()=>action('upgrade',{piece:pieceIndex,expected_cost:piece.upgrade_cost,expected_piece:piece},`Улучшить ${piece.kind} за ${piece.upgrade_cost} тепла?`)}>Улучшить · {piece.upgrade_cost??'—'}</Button>}</>:islands.map(v=><Row key={v.id} title={v.name} sub={v.loading?'Загрузка…':v.error?(v.data?'Данные устарели: ':'')+v.error:`Построек: ${v.data?.pieces?.length??0}`} chevron onClick={()=>setSelected(v.id)}/>)}</PanelShell></Box></Box></Box>
}
