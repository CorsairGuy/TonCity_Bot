import {useCallback,useEffect,useRef,useState} from 'react';
import {Box,Button,Flash,Heading,Label,Spinner,Text} from '@primer/react';
import {GiftIcon,SyncIcon} from '@primer/octicons-react';
import {api} from '../api';
import {resyncEvent} from '../longNightResync';

type Kind='skating'|'sleigh';
type Game={solved:boolean;perfect:boolean;fewest:number;reward?:{solved?:number;perfect?:number}};
type State={day:number;skating:Game;sleigh:Game};
type Rewards={earned?:Partial<Record<Kind,number>>};
type Row={id:number;name:string;loading:boolean;data?:State;rewards?:Rewards|null;error?:string;notice?:string};
const games:{kind:Kind;name:string}[]=[{kind:'skating',name:'Каток'},{kind:'sleigh',name:'Сани Деда Мороза'}];
async function request(url:string,init?:RequestInit){const r=await fetch(url,init),j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||`HTTP ${r.status}`);return j;}
export function LongNightPuzzles(){
 const [rows,setRows]=useState<Row[]>([]),[loading,setLoading]=useState(false),[busy,setBusy]=useState<number|null>(null),[bulk,setBulk]=useState(false),[error,setError]=useState('');
 const generation=useRef(0);
 const load=useCallback(async(force=false)=>{
  const run=++generation.current;setLoading(true);setError('');
  try{
   const a=await api.accounts();if(!a.ok)throw Error('Не удалось получить аккаунты');
   const accounts=a.accounts.filter(x=>x.hasToken);if(run!==generation.current)return;
   setRows(accounts.map(x=>({id:x.id,name:x.name,loading:true})));let next=0;
   async function worker(){while(run===generation.current){const i=next++;if(i>=accounts.length)return;const acc=accounts[i];
    try{const j=await request(`/api/long-night/${acc.id}/puzzles${force?'?force=1':''}`);if(run===generation.current)setRows(prev=>prev.map(x=>x.id===acc.id?{...x,loading:false,data:j.data,rewards:j.rewards}:x));}
    catch(e){if(run===generation.current)setRows(prev=>prev.map(x=>x.id===acc.id?{...x,loading:false,error:String(e)}:x));}
   }}
   await Promise.all(Array.from({length:Math.min(4,accounts.length)},()=>worker()));
  }catch(e){if(run===generation.current)setError(String(e));}
  finally{if(run===generation.current)setLoading(false);}
 },[]);
 useEffect(()=>{void load();return()=>{generation.current++}},[load]);
 const eligible=rows.filter(row=>!row.loading&&row.data&&games.some(({kind})=>{const game=row.data?.[kind];return game&&!game.solved&&!game.perfect}));
 async function recover(id:number,e:unknown){setRows(prev=>prev.map(x=>x.id===id?{...x,data:undefined,loading:true,error:'Перечитываем головоломки…'}:x));try{const j=await resyncEvent(id,'puzzles');setRows(prev=>prev.map(x=>x.id===id?{...x,data:j.data,rewards:j.rewards,loading:false,error:`${String(e)} · состояние обновлено, проверьте результат`}:x));}catch{setRows(prev=>prev.map(x=>x.id===id?{...x,loading:false,error:'Игра не отвечает, результат не подтверждён. Нажмите «Обновить».'}:x));}}
 async function solveAll(){
  if(bulk||busy!==null||loading||!eligible.length)return;setBulk(true);
  try{for(const row of eligible){let data=row.data;for(const {kind} of games){const game=data?.[kind];if(!game||game.solved||game.perfect)continue;
   try{const j=await request(`/api/long-night/${row.id}/puzzles/${kind}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});data=j.data;setRows(prev=>prev.map(x=>x.id===row.id?{...x,data:j.data,rewards:j.rewards,error:undefined,notice:j.already?'Уже решено идеально':`Получено: ${j.earned??'—'} снежинок`}:x));}
   catch(e){await recover(row.id,e);break;}
  }}}finally{setBulk(false);}
 }
 async function solve(row:Row,kind:Kind){
  if(busy!==null||bulk||row.loading)return;setBusy(row.id);
  setRows(prev=>prev.map(x=>x.id===row.id?{...x,error:undefined,notice:undefined}:x));
  try{
   const j=await request(`/api/long-night/${row.id}/puzzles/${kind}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
   setRows(prev=>prev.map(x=>x.id===row.id?{...x,data:j.data,rewards:j.rewards,notice:j.already?'Уже решено идеально':`Получено: ${j.earned??'—'} снежинок${j.cacheError?' (не удалось сохранить результат)':''}`} :x));
  }catch(e){await recover(row.id,e);}
  finally{setBusy(null);}
 }
 return <Box sx={{p:3}}><Box sx={{display:'flex',alignItems:'center',gap:2,mb:3}}><Heading sx={{flex:1}}>Головоломки</Heading><Button variant="primary" leadingVisual={GiftIcon} loading={bulk} disabled={bulk||loading||busy!==null||eligible.length===0} onClick={()=>void solveAll()}>Сыграть все ({eligible.length})</Button><Button leadingVisual={SyncIcon} onClick={()=>void load(true)} disabled={loading||bulk||busy!==null}>Обновить</Button></Box>
  {error&&<Flash variant="danger" sx={{mb:3}}>{error}</Flash>}{loading&&!rows.length&&<Spinner/>}{!loading&&!rows.length&&!error&&<Text>Нет аккаунтов с токенами</Text>}
  {rows.map(row=><Box key={row.id} sx={{border:'1px solid',borderColor:'border.default',borderRadius:2,mb:3}}>
   <Box sx={{display:'flex',gap:2,p:3,bg:'canvas.subtle',borderBottom:'1px solid',borderColor:'border.default'}}><Text sx={{fontWeight:'bold',flex:1}}>{row.name}</Text>{row.data&&<Label>День {row.data.day}</Label>}</Box>
   <Box sx={{p:3,display:'flex',flexDirection:'column',gap:2}}>{row.loading&&<Spinner size="small"/>}{row.error&&<Flash variant="danger">{row.error}</Flash>}{row.notice&&<Flash variant="success">{row.notice}</Flash>}
    {row.data&&games.map(({kind,name})=>{const game=row.data?.[kind],earned=row.rewards?.earned?.[kind];return <Box key={kind} sx={{display:'flex',alignItems:'center',gap:2,flexWrap:'wrap',p:2,bg:'canvas.subtle',border:'1px solid',borderColor:'border.muted',borderRadius:1}}>
     <Box sx={{flex:1,minWidth:190}}><Text sx={{fontWeight:'semibold'}}>{name}</Text><Box><Text sx={{color:'fg.muted',fontSize:0}}>{game?`Минимум: ${game.fewest} · за решение ${game.reward?.solved??'—'}, за идеал ${game.reward?.perfect??'—'} ❄`: 'Нет данных'}</Text></Box><Box><Text sx={{fontSize:0}}>Получено: {earned??(game?.solved?'неизвестно':'—')} ❄</Text></Box></Box>
     <Button size="small" variant="primary" leadingVisual={GiftIcon} loading={busy===row.id} disabled={row.loading||bulk||busy!==null||!game||!!game.perfect} onClick={()=>void solve(row,kind)}>{game?.perfect?'Идеально':game?.solved?'Улучшить до идеала':'Решить идеально'}</Button>
    </Box>})}
   </Box>
  </Box>)}
 </Box>;
}
