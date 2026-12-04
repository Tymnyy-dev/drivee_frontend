import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { ReplayOrderActions } from '../components/OrderDetailModal';
import { formatDistanceMeters } from '../core/time';
import { optimalPrice, orderPlaces, profitabilityLabel, type HistoricalOrder } from '../replay/replayFeed';

const rubles = (value: number | null | undefined) => value == null ? '—' : `${value.toLocaleString('ru-RU')} ₽`;

/** Details of a server-replay order, opened by «Выбери заказ N» or a tap on the card. */
export function BuddeeReplayOrderScreen({ order, number, actions, onClose }: {
  order: HistoricalOrder;
  number: number;
  actions: ReplayOrderActions;
  onClose: () => void;
}) {
  const [bidText, setBidText] = useState('');
  const bid = /^\d+$/.test(bidText.trim()) ? Number(bidText) : null;
  const validBid = bid !== null && bid > 0 && bid <= 2147483647;
  const { from, to } = orderPlaces(order);
  const optimal = optimalPrice(order);
  const score = order.profitability ?? null;
  const label = profitabilityLabel(score);
  const decision = actions.decision;

  return <section className="buddee-screen buddee-overlay buddee-order-detail buddee-replay-order" role="dialog"
    aria-modal="true" aria-labelledby="buddee-replay-order-title"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header className="buddee-toolbar buddee-order-header">
      <button className="buddee-icon" type="button" aria-label="Закрыть заказ" onClick={onClose} autoFocus><ArrowLeft size={20} /></button>
      <h1 id="buddee-replay-order-title">Заказ {number}</h1>
    </header>
    <div className="buddee-body">
      <section className={`buddee-queue-order buddee-replay-card${score != null && score >= 76 ? ' highlighted' : ''}`} aria-label="Маршрут и цена">
        <span className="buddee-order-number" aria-hidden="true">{number}</span>
        <span className="buddee-route-compact"><span>{from}</span><span>{to}</span></span>
        <strong>{rubles(order.passenger_price)}</strong>
        <small>Подача {formatDistanceMeters(order.pickup_m)}</small>
        <small className="buddee-order-hint">{label}</small>
      </section>
      <section className="buddee-order-summary buddee-replay-metrics" aria-label="Оценка заказа">
        <div className="buddee-order-metrics">
          <div><small>Выгодность</small><span>{score == null ? '—' : `${score}%`}</span></div>
          <div><small>Рыночный ориентир</small><span>{rubles(order.marketMedian)}</span></div>
          <div><small>Рекомендуемая цена</small><span>{rubles(optimal)}</span></div>
        </div>
      </section>
    </div>
    <div className="buddee-order-bid">
      {decision ? <p role="status">{decision.decision === 'accept'
        ? decision.price != null ? `Ставка ${decision.price} ₽ отправлена.` : 'Заказ принят.'
        : 'Заказ скрыт.'}</p> : <>
        <button type="button" className="buddee-primary" disabled={actions.pending} onClick={() => actions.onAccept()}>
          {order.passenger_price == null ? 'Принять заказ' : `Принять за ${rubles(order.passenger_price)}`}
        </button>
        <div className="buddee-bid-input">
          <input inputMode="numeric" aria-label="Своя цена, ₽" placeholder="Своя цена, ₽" value={bidText}
            onChange={({ currentTarget }) => setBidText(currentTarget.value)} />
          <button type="button" className="buddee-secondary" disabled={actions.pending || !validBid}
            onClick={() => validBid && actions.onAccept(bid)}>{validBid ? `Поставить ${bid} ₽` : 'Поставить цену'}</button>
        </div>
        <button type="button" className="buddee-secondary" disabled={actions.pending} onClick={actions.onHide}>Скрыть заказ</button>
      </>}
      {actions.error && <p role="alert">{actions.error}</p>}
      {!decision && <p className="buddee-replay-hint">Скажите «принять» или «скрыть»</p>}
    </div>
  </section>;
}
