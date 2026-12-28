import {useEffect,useState} from 'react';
import {Box,Button,Flash,FormControl,Select,Text,Heading} from '@primer/react';
import {api} from '../api';
import {useAsk} from '../hooks/useAsk';

type Obj = Record<string, any>;
const titles:Record<string,string>={calendar:'Календарь',tasks:'Задания',rewards:'Награды',shop:'Магазин',island:'Остров',rating:'Рейтинг'};
export function LongNight({section}:{section:string}) {
  const [accounts,setAccounts]=useState<{id:number;name:string}[]>([]),[id,setId]=useState(0),[data,setData]=useState<Obj|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const ask=useAsk();
  useEffect(()=>{api.accounts().then(r=>{if(r.ok){const a=r.accounts.filter(x=>x.hasToken);setAccounts(a);setId(a[0]?.id||0);}})},[]);
  const endpoint=section==='shop'?'shop':section==='island'?'island':section==='rating'?'rating':'event';
  async function load(){if(!id)return;setBusy(true);setError('');try{const r=await fetch(`/api/long-night/${id}/${endpoint}`);const j=await r.json();if(!j.ok)throw Error(j.error);setData(j.data);}catch(e){setData(null);setError(String(e));}finally{setBusy(false)}}
  useEffect(()=>{setData(null);void load()},[id,section]);
  async function action(path:string,body:Obj,confirm?:string){if(confirm&&!await ask('Подтвердите действие',confirm))return;setBusy(true);try{const r=await fetch(`/api/long-night/${id}/${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!j.ok)throw Error(j.error);await load()}catch(e){setError(String(e));setBusy(false)}}
  const rows:Obj[]=section==='calendar'?(data?.calendar||[]):section==='tasks'?(data?.today?.tasks||[]):section==='rewards'?(data?.road?.stages||[]):section==='shop'?(data?.offers||[]):[];
  return <Box sx={{p:3}}><Heading>{titles[section]}</Heading><Box sx={{display:'flex',gap:2,my:3,alignItems:'end'}}><FormControl><FormControl.Label>Аккаунт</FormControl.Label><Select value={String(id)} onChange={e=>setId(Number(e.target.value))}>{accounts.map(a=><Select.Option key={a.id} value={String(a.id)}>{a.name}</Select.Option>)}</Select></FormControl><Button disabled={!id||busy} onClick={load}>Обновить</Button></Box>{error&&<Flash variant="danger">{error}</Flash>}{data&&<>
  {section==='tasks'&&<Box sx={{mb:3}}><Text>День: {String(data.day??'—')} · Огоньки: {String(data.lights??'—')}</Text>{data.today?.finished&&!data.today?.light_claimed&&data.can_collect&&<Button disabled={busy} onClick={()=>action('claim',{kind:'day',day:data.day})}>Забрать дневную награду</Button>}{data.due_earlier&&data.can_collect&&<Button disabled={busy} onClick={()=>action('claim',{kind:'all',day:data.day})}>Забрать прошлые награды</Button>}</Box>}
  {section==='rewards'&&data.lights_steps?.map((t:Obj)=><Box key={t.lights} sx={{my:2}}><Text>Огоньки: {data.lights} / {t.lights} </Text>{!t.claimed&&data.can_collect&&data.lights>=t.lights&&<Button disabled={busy} onClick={()=>action('claim',{kind:'lights',tier:t.lights})}>Забрать</Button>}</Box>)}
  {section==='shop'&&<Text>Снежинки: {String(data.snowflakes??'—')}</Text>}
  {rows.map((x,i)=><Box key={i} sx={{p:3,my:2,border:'1px solid',borderColor:'border.default',borderRadius:2}}><Text sx={{fontWeight:'bold'}}>{section==='calendar'?`День ${i+1}`:section==='tasks'?String(x.name?.ru||x.name||x.task):section==='rewards'?`Этап ${i+1}`:`Предложение ${x.id}`}</Text><Box sx={{my:2}}><Text>{section==='tasks'?`Прогресс: ${x.progress??'—'}`:section==='shop'?`Предмет: ${x.item_id} · Цена: ${x.price??x.cost??'—'} · Куплено: ${x.bought??0}`:section==='calendar'?(x.opened?'Открыто':'Не открыто'):x.claimed?'Получено':'Награды этапа'}</Text></Box>
  {section==='calendar'&&!x.opened&&data.can_collect&&<Button disabled={busy} onClick={()=>action('claim',{kind:'window',day:i+1})}>Открыть</Button>}
  {section==='tasks'&&x.tiers?.some((t:Obj)=>!t.claimed&&x.progress>=t.required)&&data.can_collect&&<Button disabled={busy} onClick={()=>action('claim',{kind:x.task,day:data.day})}>Забрать</Button>}
  {section==='rewards'&&!x.claimed&&data.road?.realm_coins>=x.realm_goal&&data.road?.coins>=x.goal&&<Button disabled={busy} onClick={()=>action('claim',{kind:'road',tier:i+1})}>Забрать</Button>}
  {section==='shop'&&!x.locked&&typeof x.price==='number'&&<Button disabled={busy} onClick={()=>action('buy',{offer:x.id,amount:1,expected_price:x.price},`Купить предмет ${x.item_id} за ${x.price??x.cost??'указанную цену'} снежинок?`)}>Купить 1</Button>}
  <details><summary>Подробности</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(x,null,2)}</pre></details></Box>)}
  {(section==='island'||section==='rating')&&<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(data,null,2)}</pre>}
  </>}</Box>
}
