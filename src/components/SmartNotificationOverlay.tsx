import { useState } from 'react';
import { X } from 'lucide-react';
import { formatDistanceMeters } from '../core/time';
import { isValidOrderBid } from '../driver/orderBid';
import type { ActiveNotification } from '../types/simulator';

type Action = 'accept' | 'bid' | 'skip';

export function SmartNotificationOverlay({ notification, currentMs, demo, actionSubmitted, voiceBusy, onAction, onDismiss, onEmergencyStop }: {
  notification: ActiveNotification;
  currentMs: number;
  demo: boolean;
  actionSubmitted: boolean;
  voiceBusy: boolean;
  onAction: (command: string) => void;
  onDismiss?: () => void;
  onEmergencyStop?: () => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [bid, setBid] = useState(String(notification.price ?? ''));
  const { order, price } = notification;
  const remaining = Math.max(0, notification.expiresAtMs - currentMs);
  const disabled = !remaining || actionSubmitted || voiceBusy;

  function choose(next: Action) {
    if (disabled) return;
    if (!demo && next !== 'bid') onAction(next === 'accept' ? 'бери' : 'пропусти');
    else setAction(next);
  }

  return <section className="buddee-screen buddee-overlay buddee-smart-order" role="alertdialog" aria-modal="true"
    aria-label="Смарт-уведомление" onKeyDown={event => { if (event.key === 'Escape') onDismiss?.(); }}>
    <header className="buddee-toolbar buddee-smart-header">
      <h1>Рекомендованный заказ</h1>
      {onDismiss && <button className="buddee-icon" type="button" aria-label="Скрыть уведомление" onClick={onDismiss} autoFocus><X size={20} /></button>}
    </header>
    <div className="buddee-body">
      <div className="buddee-route buddee-smart-route">
        <div><small>Откуда · подача {formatDistanceMeters(notification.pickup_m)}</small>
          <span>{order?.from_zone == null ? 'Зона не указана' : `Зона ${order.from_zone}`}</span></div>
        <div><small>Куда</small><span>{order?.to_zone == null ? 'Зона не указана' : `Зона ${order.to_zone}`}</span></div>
      </div>
      <div className="buddee-price buddee-smart-price">
        <strong>{price == null ? '—' : `${price} ₽`}</strong>
        {demo && <span>Демо</span>}
      </div>
      {voiceBusy && <p role="status">Дождитесь завершения голосовой команды.</p>}
      {actionSubmitted && <p role="status">Повторная отправка заблокирована. Проверьте статус заказа.</p>}
      {!action ? <div className="buddee-actions buddee-smart-actions">
        <button type="button" className="buddee-secondary" disabled={disabled || (demo && price == null)}
          onClick={() => choose('accept')}>{price == null ? 'Принять' : `Принять за ${price} ₽`}</button>
        {demo && <button type="button" className="buddee-secondary" disabled={disabled}
          onClick={() => choose('bid')}>Предложить свою цену</button>}
        <button type="button" className="buddee-secondary" disabled={disabled} onClick={() => choose('skip')}>Пропустить</button>
      </div> : <form className="buddee-confirm" onSubmit={event => {
        event.preventDefault();
        if (disabled || (action === 'bid' && !isValidOrderBid(bid))) return;
        onAction(action === 'bid' ? `ставь ${Number(bid)}` : action === 'accept' ? 'бери' : 'пропусти');
      }}>
        {action === 'bid' ? <label>Ваша ставка, ₽<input className="text-input" inputMode="numeric"
          value={bid} onChange={event => setBid(event.target.value)} /></label>
          : <p>{action === 'accept' ? `Принять за ${price} ₽?` : 'Пропустить заказ?'}</p>}
        <button type="submit" className="buddee-primary" disabled={disabled || (action === 'bid' && !isValidOrderBid(bid))}>Подтвердить</button>
        <button type="button" className="buddee-link" onClick={() => setAction(null)}>Отмена</button>
      </form>}
    </div>
    <footer className="buddee-countdown">
      <div><span>До возврата</span><span>{Math.ceil(remaining / 1000)} сек</span></div>
      <progress aria-label="Оставшееся время" max={notification.ttlSeconds * 1000} value={remaining} />
      {onEmergencyStop && <button type="button" className="buddee-link" onClick={onEmergencyStop}>Аварийная остановка</button>}
    </footer>
  </section>;
}
