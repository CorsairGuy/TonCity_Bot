import { useEffect, useRef, useState } from 'react';
import { Box, Button, Flash, Spinner, Text } from '@primer/react';
import { Dialog } from '@primer/react/experimental';
import { api, type Account, type MarketBulkResult, type MarketOffer } from '../api';
import { fmtInt } from '../utils';
import { CrystalValue } from './Icons';
import { Scrollable } from './Scrollable';
import { useAsk } from '../hooks/useAsk';

export function bulkUnavailable(o: MarketOffer): string | null {
  if (o.mine_account != null || o.your_offer) return 'Лот своего аккаунта';
  if ((o.market_type ?? 'direct') !== 'direct') return 'Только прямая покупка; используйте действие у лота';
  if (o.status !== 'active' || o.sold_at || (o.can_buy === false && !(o.available_at && Date.parse(o.available_at) > Date.now()))) return 'Лот недоступен';
  if (o.available_at && !Number.isFinite(Date.parse(o.available_at))) return 'Время открытия недоступно';
  if (o.ends_at && (!Number.isFinite(Date.parse(o.ends_at)) || Date.parse(o.ends_at) <= Date.now())) return 'Срок лота истёк';
  if (o.display_price == null || !['crystals', 'ton'].includes(o.listing_currency) || !Number.isFinite(Number(o.display_price)) || Number(o.display_price) < 0) return 'Цена недоступна';
  return null;
}
export function bulkTotals(offers: MarketOffer[]) {
  return offers.reduce((sum, o) => {
    const currency = o.listing_currency as 'crystals' | 'ton';
    sum[currency] = Math.round((sum[currency] + Number(o.display_price)) * 1e9) / 1e9;
    return sum;
  }, { crystals: 0, ton: 0 });
}
export function offerFingerprint(o: MarketOffer) {
  return JSON.stringify([o.id, o.market_id, o.item_id, o.item_category, o.item_rarity, o.listing_currency, Number(o.display_price), o.available_at]);
}
export function BulkPrice({ offers }: { offers: MarketOffer[] }) {
  const totals = bulkTotals(offers);
  return <Box as="span" sx={{ display: 'inline-flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
    {offers.some(o => o.listing_currency === 'crystals') && <CrystalValue value={fmtInt(totals.crystals)} />}
    {offers.some(o => o.listing_currency === 'ton') && <Text>{totals.ton.toLocaleString('ru-RU', { maximumFractionDigits: 9 })} GRAM</Text>}
  </Box>;
}

// Тот же список аккаунтов с кнопкой покупки и балансом, что у одиночного лота.
export function MarketBulkBuyDialog({ offers, accounts, onClose, onFinished }: {
  offers: MarketOffer[]; accounts: Account[]; onClose: () => void; onFinished: () => void;
}) {
  const ask = useAsk();
  const immediate = offers.filter(o => !o.available_at || Date.parse(o.available_at) <= Date.now());
  const delayed = offers.filter(o => o.available_at && Date.parse(o.available_at) > Date.now());
  const totals = bulkTotals(offers), needsTon = offers.some(o => o.listing_currency === 'ton');
  const [ton, setTon] = useState<Map<number, number | null> | null>(needsTon ? null : new Map());
  const [access, setAccess] = useState<Set<number> | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const [terminal, setTerminal] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState<MarketBulkResult[]>([]);
  const lock = useRef(false);
  const requestId = useRef(globalThis.crypto?.randomUUID?.() ?? `buy-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    let alive = true;
    api.marketAccess().then(d => {
      if (!alive) return;
      if (d.ok) setAccess(new Set(d.rows.filter(a => a.usable).map(a => a.id)));
      else setLoadError(d.error || 'Не удалось прочитать доступность рынка');
    });
    if (needsTon) api.marketTonBalances().then(d => {
      if (!alive) return;
      if (d.ok) setTon(new Map(d.balances.map(a => [a.id, a.ton])));
      else setLoadError('Не удалось получить балансы GRAM');
    });
    return () => { alive = false; };
  }, [needsTon]);
  const eligible = accounts.filter(a => access?.has(a.id) && Number(a.crystals ?? 0) >= totals.crystals && (!needsTon || (ton?.get(a.id) != null && ton.get(a.id)! >= totals.ton)))
    .sort((a, b) => needsTon ? (ton?.get(b.id) ?? 0) - (ton?.get(a.id) ?? 0) : Number(b.crystals ?? 0) - Number(a.crystals ?? 0));
  const buy = async (account: Account) => {
    if (lock.current || terminal) return;
    lock.current = true; setBusy(account.id);
    try {
      if (!await ask('Купить выбранные лоты?', <Box><Text>{account.name}</Text><Box sx={{ mt: 2 }}>Купить сейчас: {immediate.length} · <BulkPrice offers={immediate} /></Box><Box sx={{ mt: 2 }}>Назначить снайпы: {delayed.length} · <BulkPrice offers={delayed} /></Box></Box>, { ok: 'Подтвердить' })) return;
      setTerminal(true);
      const d = await api.marketBuySelected(account.id, offers, requestId.current);
      setResults(d.results ?? []);
      setError(!d.ok ? `${d.error || 'Ответ не получен'}. Если запрос прервался, проверьте историю покупок перед повтором.` : d.refresh_error || '');
      onFinished();
    } catch (e) {
      setTerminal(true); setError(`Ответ не получен: ${String(e)}. Проверьте историю покупок перед новой попыткой.`); onFinished();
    } finally { lock.current = false; setBusy(null); }
  };
  return <Dialog title="Купить выбранные лоты" width="large" position={{ narrow: 'bottom', regular: 'center' }} onClose={() => { if (!lock.current) onClose(); }}>
    <Box sx={{ mb: 3 }}><Text sx={{ display: 'block', fontWeight: 600, mb: 2 }}>Купить сейчас: {immediate.length} · <BulkPrice offers={immediate} /></Text><Text sx={{ display: 'block' }}>Снайпы: {delayed.length} · <BulkPrice offers={delayed} /></Text><Text sx={{ display: 'block', mt: 2, color: 'fg.muted' }}>Баланс на момент открытия может измениться; покупка снайпом не гарантирована.</Text></Box>
    {error && <Flash variant="danger" sx={{ mb: 3 }}>{error}</Flash>}
    {terminal ? <>
      {busy != null && !results.length && <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 2, py: 3 }}><Spinner size="small" /><Text>Покупаем выбранные лоты…</Text></Box>}
      {!!results.length && <Flash variant={results.every(r => r.ok) ? 'success' : 'warning'} sx={{ mb: 3 }}>Выполнено {results.filter(r => r.ok).length} из {offers.length}</Flash>}
      <Scrollable style={{ maxHeight: '42vh' }}>
        {results.map(r => <Box key={r.offer_id} sx={{ py: 2, borderBottom: '1px solid', borderColor: 'border.muted' }}>
          <Text sx={{ fontWeight: 600 }}>Лот #{r.offer_id}: </Text><Text sx={{ color: r.ok ? 'success.fg' : r.skipped ? 'fg.muted' : 'danger.fg' }}>{r.ok ? (r.scheduled ? 'Снайп назначен' : 'Куплен') : r.error || 'Ошибка'}</Text>
        </Box>)}
      </Scrollable>
    </> : loadError ? <Flash variant="danger">{loadError}<Button sx={{ ml: 2 }} onClick={onClose}>Закрыть</Button></Flash>
      : access == null || ton == null ? <Box sx={{ py: 3, textAlign: 'center' }}><Spinner /></Box> : <>
        <Text sx={{ display: 'block', mb: 2, fontSize: 0, color: 'fg.muted' }}>Выберите аккаунт (хватает баланса на весь набор: {eligible.length}):</Text>
        <Box sx={{ border: '1px solid', borderColor: 'border.muted', borderRadius: 2, overflow: 'hidden' }}>
          <Scrollable style={{ maxHeight: '42vh' }}>
            {!eligible.length && <Box sx={{ p: 3, color: 'fg.muted', textAlign: 'center' }}>Нет аккаунтов с доступным рынком и достаточным балансом</Box>}
            {eligible.map(a => <Box key={a.id} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 2, px: 2, py: '6px', borderBottom: '1px solid', borderColor: 'border.muted' }}>
              <Text sx={{ flex: '1 1 100px', fontSize: 1 }}>{a.name}</Text>
              <Box sx={{ display: 'flex', gap: 2, fontSize: 0 }}><CrystalValue value={fmtInt(a.crystals ?? 0)} />{needsTon && <Text>{ton.get(a.id)!.toFixed(2)} GRAM</Text>}</Box>
              <Button variant="primary" disabled={busy != null} loading={busy === a.id} onClick={() => buy(a)}>Купить</Button>
            </Box>)}
          </Scrollable>
        </Box>
      </>}
  </Dialog>;
}
