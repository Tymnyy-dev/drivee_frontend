import { useState } from 'react';
import { ArrowLeft, Check, CircleAlert, Clock3, Minus, Plus } from 'lucide-react';
import { formatDistanceMeters, formatDurationSeconds } from '../core/time';
import type { OrderSnapshot } from '../types/ws';
import { isValidOrderBid, maxOrderBid } from './orderBid';

const price = (value: number | null) => value == null ? '—' : `${value.toLocaleString('ru-RU')} ₽`;

export function BuddeeOrderDetails({ order, onClose, onBid, onAction }: {
  order: OrderSnapshot;
  onClose: () => void;
  onBid: (amount: number) => void;
  onAction: (text: string) => void;
}) {
  const [bid, setBid] = useState(String(order.recommended_price ?? order.passenger_price ?? ''));
  const [confirmation, setConfirmation] = useState<'accept' | 'skip' | null>(null);
  const valid = isValidOrderBid(bid);
  const amount = Number(bid);
  const suggestedPrice = order.recommended_price ?? order.passenger_price;

  return <section className="buddee-screen buddee-overlay buddee-order-detail" role="dialog" aria-modal="true"
    aria-labelledby="buddee-order-title" onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header className="buddee-toolbar buddee-order-header">
      <button className="buddee-icon" type="button" aria-label="Закрыть детали" onClick={onClose} autoFocus><ArrowLeft size={20} /></button>
      <h1 id="buddee-order-title">Детали заказа</h1>
    </header>
    <div className="buddee-body">
      <section className="buddee-order-summary">
        <p className="buddee-order-accent">Рекомендация Buddee</p>
        <div className="buddee-order-prices">
          <div><small>{order.recommended_price == null ? 'Цена заказа' : 'Рекомендуемая ставка'}</small><strong>{price(suggestedPrice)}</strong></div>
          <div><small>Цена пассажира</small><b>{price(order.passenger_price)}</b></div>
        </div>
        <div className="buddee-order-metrics">
          <div><small>До пассажира</small><span>{formatDistanceMeters(order.pickup_m)}{order.pickup_duration_s != null && ` · ${formatDurationSeconds(order.pickup_duration_s)}`}</span></div>
          <div><small>Поездка</small><span>{formatDistanceMeters(order.trip_distance_m)}{order.trip_duration_s != null && ` · ${formatDurationSeconds(order.trip_duration_s)}`}</span></div>
        </div>
      </section>
      <section className="buddee-order-zones" aria-label="Зоны заказа">
        <div><small>Откуда</small><span>{order.from_zone == null ? 'Зона не указана' : `Зона ${order.from_zone}`}</span></div>
        <div><small>Куда</small><span>{order.to_zone == null ? 'Зона не указана' : `Зона ${order.to_zone}`}</span></div>
      </section>
    </div>
    <form className="buddee-order-bid" onSubmit={event => {
      event.preventDefault();
      if (confirmation) onAction(confirmation === 'accept' ? 'бери' : 'пропусти');
      else if (valid) onBid(amount);
    }}>
      {confirmation ? <>
        <p>{confirmation === 'accept' ? `Принять за ${price(order.passenger_price)}?` : 'Пропустить заказ?'}</p>
        <div className="buddee-order-buttons">
          <button type="button" className="buddee-secondary" onClick={() => setConfirmation(null)}>Отмена</button>
          <button type="submit" className="buddee-primary">Подтвердить</button>
        </div>
      </> : <>
        <label htmlFor="buddee-bid-amount">Ваша ставка</label>
        <div className="buddee-bid-input">
          <button type="button" className="buddee-icon" aria-label="Уменьшить ставку на 50 рублей"
            disabled={!valid || amount === 1} onClick={() => setBid(String(Math.max(1, amount - 50)))}><Minus size={20} /></button>
          <input id="buddee-bid-amount" inputMode="numeric" value={bid} onChange={event => setBid(event.target.value)} />
          <button type="button" className="buddee-icon" aria-label="Увеличить ставку на 50 рублей"
            disabled={!valid || amount === maxOrderBid} onClick={() => setBid(String(Math.min(maxOrderBid, amount + 50)))}><Plus size={20} /></button>
        </div>
        <div className="buddee-order-buttons">
          <button type="button" className="buddee-secondary" onClick={() => setConfirmation('skip')}>Пропустить</button>
          <button type="submit" className="buddee-primary" disabled={!valid}>{valid ? `Предложить ${price(amount)}` : 'Предложить ставку'}</button>
        </div>
        {order.passenger_price != null && <button type="button" className="buddee-link" onClick={() => setConfirmation('accept')}>
          Принять за {price(order.passenger_price)}
        </button>}
      </>}
    </form>
  </section>;
}

export type BuddeeOrderResult = 'mock-confirmed' | 'server-confirmed' | 'sent' | 'unknown' | 'unavailable';

const resultCopy = {
  'mock-confirmed': ['Ставка отправлена', 'Подтверждено в симуляции', 'Решение записано в журнал смены.'],
  'server-confirmed': ['Ставка отправлена', 'Сервер подтвердил ставку', 'Ответ пассажира неизвестен.'],
  sent: ['Ставка отправлена в Buddee', 'Подтверждения от сервера пока нет', 'Не отправляйте ставку повторно, пока её статус неизвестен.'],
  unknown: ['Статус ставки неизвестен', 'Отправка не подтверждена', 'Команда не повторяется автоматически.'],
  unavailable: ['Заказ недоступен', 'Его уже нельзя выбрать', 'Посмотрите другие заказы.'],
};

export function BuddeeOrderOutcome({ result, onShift, onClose, closeLabel = 'К ленте заказов' }: {
  result: BuddeeOrderResult; onShift: boolean; onClose: () => void; closeLabel?: string;
}) {
  const [title, subtitle, detail] = resultCopy[result];
  const Icon = result === 'unavailable' ? CircleAlert : result === 'sent' || result === 'unknown' ? Clock3 : Check;
  return <section className="buddee-screen buddee-overlay buddee-order-outcome" role="dialog" aria-modal="true" aria-labelledby="buddee-outcome-title"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header className="buddee-listening-header buddee-orders-shift">{onShift ? 'На смене' : 'Buddee'}</header>
    <div className="buddee-listening-content" role="status" aria-live="polite">
      <div className="buddee-listening-wave"><Icon size={48} aria-hidden="true" /></div>
      <h1 id="buddee-outcome-title">{title}</h1>
      <p className="buddee-listening-mic-status">{subtitle}</p>
      <div className="buddee-listening-transcript"><small>Что дальше</small><p>{detail}</p></div>
    </div>
    <button type="button" className="buddee-primary buddee-listening-stop" onClick={onClose} autoFocus>{closeLabel}</button>
  </section>;
}
