import { BellRing, X } from 'lucide-react';
import { formatDistanceMeters, formatDurationSeconds } from '../core/time';
import type { ActiveNotification } from '../types/simulator';

interface SmartNotificationOverlayProps {
  notification: ActiveNotification;
  currentMs: number;
  onAction: (commandText: string) => void;
  onDismiss: () => void;
}

export function SmartNotificationOverlay({
  notification,
  currentMs,
  onAction,
  onDismiss,
}: SmartNotificationOverlayProps) {
  const remainingMs = Math.max(0, notification.expiresAtMs - currentMs);
  const totalMs = Math.max(1000, notification.ttlSeconds * 1000);
  const pct = Math.min(100, Math.max(0, (remainingMs / totalMs) * 100));
  const secondsLeft = Math.ceil(remainingMs / 1000);

  return (
    <div className="notif-overlay" role="alertdialog" aria-label="Смарт-уведомление">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <BellRing size={18} style={{ color: 'var(--accent)' }} />
          <strong>Смарт-заказ #{notification.order_id} · Волна {notification.wave}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="badge badge-warn">{secondsLeft} с</span>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={onDismiss}
            aria-label="Скрыть уведомление"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="notif-progress-track">
        <div className="notif-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="zakaz-route-bubbles">
        <div className="route-bubble-blue">
          Подача {formatDistanceMeters(notification.pickup_m)}
        </div>
        {notification.order && (
          <div className="route-bubble-green">
            {formatDurationSeconds(notification.order.trip_duration_s)} ·{' '}
            {formatDistanceMeters(notification.order.trip_distance_m)}
          </div>
        )}
      </div>

      {notification.order && (
        <div className="feed-to">
          Зона {notification.order.from_zone ?? '?'} → Зона {notification.order.to_zone ?? '?'}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary"
          style={{ padding: '12px 14px', fontSize: 15 }}
          onClick={() => onAction('бери')}
        >
          {notification.price == null ? 'Принять' : `Принять за ${notification.price} ₽`}
        </button>
        <button
          type="button"
          className="btn btn-secondary-dark"
          onClick={() => onAction('пропусти')}
        >
          Закрыть
        </button>
      </div>
    </div>
  );
}
