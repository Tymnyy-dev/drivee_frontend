import { useState } from 'react';
import { Mic, X } from 'lucide-react';
import { formatDistanceMeters, formatDurationSeconds } from '../core/time';
import type { OrderSnapshot } from '../types/ws';
import { BuddeeHeader } from './BuddeeScreen';

export function BuddeeRecommendation({ order, demo, countdown, onClose, onCommand }: {
  order: OrderSnapshot;
  demo: boolean;
  countdown?: { remainingMs: number; totalMs: number };
  onClose: () => void;
  onCommand: (text: string) => void;
}) {
  const [action, setAction] = useState<'accept' | 'bid' | 'skip' | null>(null);
  const [bid, setBid] = useState(String(order.recommended_price ?? order.passenger_price ?? ''));
  const validBid = /^\d+$/.test(bid) && Number(bid) > 0 && Number(bid) <= 2147483647;

  return <section className="buddee-screen buddee-overlay" role="dialog" aria-label="Рекомендация Buddee"
    onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
    <div className="buddee-toolbar">
      <BuddeeHeader subtitle={countdown ? 'Особо выгодный · демо' : demo ? 'Демо-рекомендация' : 'Рекомендация заказа'} />
      <button type="button" className="buddee-icon" onClick={onClose} aria-label="Свернуть рекомендацию" autoFocus><X size={22} /></button>
    </div>
    <div className="buddee-body">
      <div className="buddee-route">
        <div><small>Откуда · подача {formatDistanceMeters(order.pickup_m)}</small><span>Зона {order.from_zone ?? '—'}</span></div>
        <div><small>Куда</small><span>Зона {order.to_zone ?? '—'}</span></div>
      </div>
      <div className="buddee-price">
        <strong>{order.recommended_price ?? order.passenger_price ?? '—'} ₽</strong>
        <span>{order.recommended_price != null ? 'Рекомендуемая ставка' : 'Цена заказа'}</span>
      </div>
      <p className="buddee-trip">Поездка {formatDistanceMeters(order.trip_distance_m)} · {formatDurationSeconds(order.trip_duration_s)}</p>
      {order.recommended_price != null && order.passenger_price != null && <p className="buddee-trip">Цена пассажира {order.passenger_price} ₽</p>}
      <div className="buddee-actions">
        <small>Команды водителя</small>
        <button type="button" className="buddee-secondary" onClick={() => setAction('accept')} disabled={order.passenger_price == null}><Mic size={20} /> Принять заказ</button>
        <button type="button" className="buddee-secondary" onClick={() => setAction('bid')}><Mic size={20} /> Предложить свою цену</button>
        <button type="button" className="buddee-secondary" onClick={() => setAction('skip')}><Mic size={20} /> Пропустить</button>
      </div>
      {action && <form className="buddee-confirm" onSubmit={(event) => {
        event.preventDefault();
        if (action === 'bid' && !validBid) return;
        onCommand(action === 'accept' ? 'бери' : action === 'skip' ? 'пропусти' : `ставь ${Number(bid)}`);
      }}>
        {action === 'bid' ? <label>Ваша ставка, ₽<input className="text-input" value={bid} inputMode="numeric"
          onChange={(event) => setBid(event.target.value)} /></label>
          : <p>{action === 'accept' ? `Принять за ${order.passenger_price} ₽?` : 'Пропустить заказ?'}</p>}
        <button type="submit" className="buddee-primary" disabled={action === 'bid' && !validBid}>Подтвердить</button>
        <button type="button" className="buddee-link" onClick={() => setAction(null)}>Отмена</button>
      </form>}
    </div>
    {countdown && <footer className="buddee-countdown">
      <div><span>До возврата к заказам</span><span>{Math.ceil(countdown.remainingMs / 1000)} сек</span></div>
      <progress aria-label="Оставшееся время" max={countdown.totalMs} value={countdown.remainingMs} />
    </footer>}
  </section>;
}
