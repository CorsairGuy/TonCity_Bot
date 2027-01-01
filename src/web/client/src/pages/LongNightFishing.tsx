import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Box,Button,Checkbox,Flash,Heading,Label,Spinner,Text} from '@primer/react';
import {Dialog} from '@primer/react/experimental';
import {GiftIcon,SyncIcon} from '@primer/octicons-react';
import {api} from '../api';
import {useAsk} from '../hooks/useAsk';
import {useItemCatalog,itemName,catalogItemImg} from '../hooks/useItemCatalog';
import {ITEMS_BY_ID,itemImgSrc} from '../utils';

type Catch={item_id?:number;amount?:number;crystals?:boolean;golden?:boolean;chance?:number};
type Depth={holds:number;pearls:number;catches:Catch[]};
type State={running:boolean;casts_left:number;price:number;snowflakes:number;hook:null|{depth:number;holds?:number;catch:Catch};depths:Depth[];golden:boolean;golden_chance:number;golden_left:number;golden_total:number;golden_mine?:number;pearls:number;pearls_needed:number;pearls_traded:boolean;result?:{outcome:string;catch?:Catch}};
type Row={id:number;name:string;loading:boolean;data?:State;error?:string;notice?:string};
type Action='cast'|'keep'|'deeper'|'pearls';
async function request(url:string,init?:RequestInit){const r=await fetch(url,init),j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||`HTTP ${r.status}`);return j;}
const catchKey=(c:Catch)=>JSON.stringify([c.item_id??null,c.amount??null,!!c.crystals,!!c.golden]);
export function LongNightFishing(){
 const [rows,setRows]=useState<Row[]>([]),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[summary,setSummary]=useState(''),[scope,setScope]=useState<'all'|'one'|null>(null),[selected,setSelected]=useState<number[]>([]),[touched,setTouched]=useState(false),[odds,setOdds]=useState(false);
 const generation=useRef(0),catalog=useItemCatalog(),ask=useAsk();
 const load=useCallback(async(force=false)=>{const run=++generation.current;setLoading(true);setError('');try{const a=await api.accounts();if(!a.ok)throw Error('Не удалось получить аккаунты');const accounts=a.accounts.filter(x=>x.hasToken);if(run!==generation.current)return;setRows(accounts.map(x=>({id:x.id,name:x.name,loading:true})));let next=0;async function worker(){while(run===generation.current){const i=next++;if(i>=accounts.length)return;const acc=accounts[i];try{const j=await request(`/api/long-night/${acc.id}/fishing${force?'?force=1':''}`);if(run===generation.current)setRows(prev=>prev.map(x=>x.id===acc.id?{...x,loading:false,data:j.data}:x));}catch(e){if(run===generation.current)setRows(prev=>prev.map(x=>x.id===acc.id?{...x,loading:false,error:String(e)}:x));}}}await Promise.all(Array.from({length:Math.min(4,accounts.length)},()=>worker()));}catch(e){if(run===generation.current)setError(String(e));}finally{if(run===generation.current)setLoading(false);}},[]);
 useEffect(()=>{void load();return()=>{generation.current++}},[load]);
 useEffect(()=>{if(scope!=='all'||touched)return;const ids=rows.filter(r=>r.data&&!r.error).map(r=>r.id);setSelected(old=>old.length===ids.length&&old.every((id,i)=>id===ids[i])?old:ids)},[rows,scope,touched]);
 const label=(c:Catch)=>c.golden?'Золотая рыбка':`${c.crystals?'Алмазы':itemName(c.item_id,catalog)} × ${c.amount??'—'}`;
 const imageFor=(c:Catch)=>{if(c.item_id==null)return null;const m=ITEMS_BY_ID[c.item_id];return m?itemImgSrc(m.tag):catalogItemImg(c.item_id,catalog.get(c.item_id));};
 const selectedRows=rows.filter(r=>selected.includes(r.id)&&r.data&&!r.error);
 const hooks=selectedRows.filter(r=>!!r.data?.hook);
 const casts=selectedRows.filter(r=>r.data?.running&&!r.data.hook&&Number(r.data.casts_left)>0&&Number.isFinite(r.data.price)&&r.data.price>=0);
 const trade=selectedRows.filter(r=>r.data&&((!r.data.pearls_traded&&Number(r.data.pearls_needed)>0&&r.data.pearls>=r.data.pearls_needed)||(!r.data.running&&r.data.pearls>0)));
 const deeper=hooks.filter(r=>r.data!.hook!.depth<r.data!.depths.length);
 const groups=useMemo(()=>{const map=new Map<string,Row[]>();for(const row of hooks){const key=catchKey(row.data!.hook!.catch),a=map.get(key)||[];a.push(row);map.set(key,a);}return [...map.values()]},[rows,selected]);
 function openAll(){setTouched(false);setSelected(rows.filter(r=>r.data&&!r.error).map(r=>r.id));setSummary('');setScope('all');}
 function openOne(row:Row){setTouched(true);setSelected([row.id]);setSummary('');setScope('one');}
 function toggle(id:number,checked:boolean){setTouched(true);setSelected(prev=>checked?[...prev,id]:prev.filter(x=>x!==id));}
 async function run(action:Action,targets:Row[]){
  if(busy||!targets.length)return;
  if(action==='cast'){const price=targets.reduce((n,r)=>n+Number(r.data?.price||0),0);if(price>0&&!await ask('Подтвердите заброс',`Забросить удочку на ${targets.length} аккаунтах за ${price} снежинок?`))return;}
  if(action==='pearls'&&!await ask('Обменять жемчужины',`Обменять жемчужины на ${targets.length} аккаунтах?`))return;
  setBusy(true);setSummary('');let ok=0,fail=0;
  try{for(const row of targets){const state=row.data;if(!state)continue;const body=action==='cast'?{price:state.price}:action==='pearls'?{}:{depth:state.hook?.depth,catch:state.hook?.catch};
   try{const j=await request(`/api/long-night/${row.id}/fishing/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=(j.data??undefined) as State|undefined;ok++;const result=d?.result;const text=result?.outcome==='snapped'?`Леска порвалась${result.catch?` · результат: ${label(result.catch)}`:''}`:result?.outcome==='bite'?'Есть улов':result?.catch?`Результат: ${label(result.catch)}`:action==='pearls'?'Жемчужины обменяны':action==='keep'?'Улов забран':undefined;const notice=j.resynced?String(j.notice||'Ответ потерян, состояние обновлено'):d?text:`${text||'Выполнено'} · обновите данные`;setRows(prev=>prev.map(x=>x.id===row.id?{...x,data:d,error:undefined,notice}:x));}
   catch(e){fail++;setRows(prev=>prev.map(x=>x.id===row.id?{...x,data:undefined,error:`${String(e)} · обновите данные перед повтором`}:x));}
  }}finally{setBusy(false);setSummary(`Выполнено: ${ok} · ошибок: ${fail}`);}
 }
 const example=selectedRows.find(r=>r.data?.depths?.length)?.data;
 return <Box sx={{p:3}}><Box sx={{display:'flex',gap:2,alignItems:'center',flexWrap:'wrap',mb:3}}><Heading sx={{flex:1}}>Рыбалка</Heading><Button variant="primary" leadingVisual={GiftIcon} disabled={busy||!rows.some(r=>r.data&&!r.error)} onClick={openAll}>Выбрать аккаунты ({rows.filter(r=>r.data&&!r.error).length})</Button><Button leadingVisual={SyncIcon} disabled={busy||loading} onClick={()=>void load(true)}>Обновить</Button></Box>
 <Text as="p" sx={{color:'fg.muted',mb:3}}>На каждой глубине игра выдаёт случайный улов. Его можно забрать или перейти глубже; леска может порваться. Золотая рыбка встречается на глубине 7.</Text>{error&&<Flash variant="danger" sx={{mb:2}}>{error}</Flash>}{summary&&!scope&&<Flash sx={{mb:2}}>{summary}</Flash>}{loading&&!rows.length&&<Spinner/>}{!loading&&!rows.length&&!error&&<Text>Нет аккаунтов с токенами</Text>}
 {rows.map(row=><Box key={row.id} sx={{border:'1px solid',borderColor:'border.default',borderRadius:2,mb:2,p:3,display:'flex',gap:2,alignItems:'center',flexWrap:'wrap'}}><Box sx={{flex:1,minWidth:200}}><Text sx={{fontWeight:'bold'}}>{row.name}</Text>{row.loading&&<Spinner size="small"/>}{row.error&&<Flash variant="danger">{row.error}</Flash>}{row.notice&&<Box><Text sx={{fontSize:0}}>{row.notice}</Text></Box>}{row.data&&<Box><Text sx={{fontSize:0,color:'fg.muted'}}>{row.data.hook?`Глубина ${row.data.hook.depth}: ${label(row.data.hook.catch)}`:`Забросов: ${row.data.casts_left} · цена ${row.data.price} ❄`} · жемчужины {row.data.pearls}/{row.data.pearls_needed} · {row.data.golden?`золотых рыбок ${row.data.golden_left}/${row.data.golden_total} · шанс ${row.data.golden_chance}%`:`золотые рыбки закончились · шанс тайной политики ${row.data.golden_chance}%`}{row.data.golden_mine?' · рыбка поймана':''}</Text></Box>}</Box><Button disabled={busy||row.loading||!row.data||!!row.error} onClick={()=>openOne(row)}>Рыбачить</Button></Box>)}
 {scope&&<Dialog title="Рыбалка" onClose={()=>{if(!busy)setScope(null)}} width="xlarge" renderFooter={()=><Dialog.Footer><Button disabled={busy} onClick={()=>setScope(null)}>Закрыть</Button><Button disabled={busy||!deeper.length} onClick={()=>void run('deeper',deeper)}>Глубже ({deeper.length})</Button><Button variant="primary" disabled={busy||!casts.length} onClick={()=>void run('cast',casts)}>Забросить ({casts.length})</Button></Dialog.Footer>}>
 {summary&&<Flash sx={{mb:2}}>{summary}</Flash>}<Text>Выберите аккаунты. Нажмите на улов, чтобы забрать его; кнопка «Глубже» выполнит один переход для выбранных удочек.</Text>
 <Box sx={{display:'flex',gap:2,alignItems:'center',my:2}}><Text sx={{flex:1,fontWeight:'bold'}}>Аккаунты: {selectedRows.length}{loading?' · загрузка остальных…':''}</Text><Button size="small" disabled={busy} onClick={()=>{setTouched(true);setSelected(rows.filter(r=>r.data&&!r.error).map(r=>r.id))}}>Выбрать все</Button><Button size="small" disabled={busy||!selected.length} onClick={()=>{setTouched(true);setSelected([])}}>Снять выбор</Button></Box>
 <Box sx={{display:'flex',gap:2,flexWrap:'wrap',mb:3}}>{rows.map(row=><Box as="label" key={row.id} sx={{display:'inline-flex',gap:1,alignItems:'center',p:2,border:'1px solid',borderColor:'border.muted',borderRadius:1}}><Checkbox disabled={busy||!row.data||!!row.error} checked={selected.includes(row.id)} onChange={e=>toggle(row.id,e.target.checked)}/><Text>{row.name}{row.loading?' · загрузка':''}</Text></Box>)}</Box>
 {groups.length?<><Text sx={{fontWeight:'bold'}}>На крючке · нажмите, чтобы забрать</Text><Box sx={{display:'flex',flexDirection:'column',gap:2,my:2}}>{groups.map(group=>{const c=group[0].data!.hook!.catch,src=imageFor(c);return <Box key={catchKey(c)} sx={{display:'flex',gap:2,alignItems:'center',p:2,bg:'canvas.subtle',borderRadius:1}}><Button disabled={busy} leadingVisual={GiftIcon} onClick={()=>void run('keep',group)}>{src&&<img src={src} alt="" style={{width:24,height:24,objectFit:'contain',marginRight:6}}/>}{label(c)} · забрать ({group.length})</Button><Text sx={{fontSize:0,color:'fg.muted'}}>{group.map(x=>`${x.name}: глубина ${x.data!.hook!.depth}${x.data!.hook!.holds!=null?`, леска ${x.data!.hook!.holds}%`:''}`).join(' · ')}</Text></Box>})}</Box></>:<Box sx={{my:2}}><Text sx={{color:'fg.muted'}}>У выбранных аккаунтов пока нет улова на крючке.</Text></Box>}
 {trade.length>0&&<Button disabled={busy} onClick={()=>void run('pearls',trade)}>Обменять жемчужины ({trade.length})</Button>}
 <Box sx={{mt:3}}><Button size="small" onClick={()=>setOdds(v=>!v)}>{odds?'Скрыть':'Показать'} награды и шансы по глубине</Button>{odds&&example&&<Box sx={{mt:2,display:'flex',flexDirection:'column',gap:2}}>{example.depths.map((depth,i)=><Box key={i} sx={{p:2,bg:'canvas.subtle',borderRadius:1}}><Text sx={{fontWeight:'bold'}}>Глубина {i+1} · леска {depth.holds}%{depth.pearls?` · ${depth.pearls} жемч.`:''}</Text><Box sx={{display:'flex',gap:2,flexWrap:'wrap',mt:1}}>{(depth.catches||[]).map((c,k)=><Label key={k}>{label(c)} · {c.golden?example.golden_chance:c.chance}%</Label>)}</Box></Box>)}</Box>}</Box>
 </Dialog>}
 </Box>;
}
