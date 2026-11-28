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
      <div className="order-top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <BellRing size={18} style={{ color: 'var(--accent)' }} />
          <strong>Смарт-уведомление · Волна {notification.wave}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="badge badge-warn">{secondsLeft} с</span>
          <button
            type="button"
            className="btn btn-chip"
            onClick={onDismiss}
            aria-label="Скрыть уведомление"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="notif-progress-track">
        <div className="notif-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="order-top">
        <span className="order-price">{notification.price} ₽</span>
        <span className="badge badge-blue">
          Подача {formatDistanceMeters(notification.pickup_m)}
        </span>
      </div>

      {notification.order && (
        <div className="order-stats">
          <span>
            Зоны: {notification.order.from_zone ?? '?'} → {notification.order.to_zone ?? '?'}
          </span>
          <span>Маршрут: {formatDistanceMeters(notification.order.trip_distance_m)}</span>
          <span>{formatDurationSeconds(notification.order.trip_duration_s)}</span>
        </div>
      )}

      <div className="notif-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onAction('бери')}
        >
          Бери ({notification.price} ₽)
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => onAction('пропусти')}
        >
          Пропусти
        </button>
      </div>
    </div>
  );
}
