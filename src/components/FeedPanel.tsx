import { MapPin, Navigation, Radar } from 'lucide-react';
import { formatDistanceMeters, formatDurationSeconds } from '../core/time';
import type { DriverDecision } from '../types/simulator';
import type { OrderSnapshot } from '../types/ws';

interface FeedPanelProps {
  driverZone: number | null;
  radiusM: number;
  orders: OrderSnapshot[];
  decisionsByOrder: Record<number, DriverDecision>;
  mobileHidden: boolean;
}

export function FeedPanel({
  driverZone,
  radiusM,
  orders,
  decisionsByOrder,
  mobileHidden,
}: FeedPanelProps) {
  return (
    <section className={`panel ${mobileHidden ? 'mobile-hidden' : ''}`}>
      <div className="panel-header">
        <div className="panel-title">
          <Navigation size={16} style={{ color: 'var(--accent)' }} />
          Лента заказов ({orders.length})
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <span className="badge badge-blue">
            <MapPin size={12} />
            {driverZone != null ? `Зона ${driverZone}` : 'Зона: не определена'}
          </span>
          <span className="badge">
            <Radar size={12} />
            {radiusM > 0 ? `Радиус ${formatDistanceMeters(radiusM)}` : 'Радиус —'}
          </span>
        </div>
      </div>

      <div className="panel-body">
        {orders.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 13, textAlign: 'center', padding: 24 }}>
            В текущем снимке ленты заказов нет.
          </div>
        ) : (
          orders.map((order) => {
            const decision = decisionsByOrder[order.order_id];
            const cardClass =
              decision?.decision === 'accept' || decision?.decision === 'bid'
                ? 'order-card accepted'
                : decision?.decision === 'skip'
                ? 'order-card skipped'
                : 'order-card';

            return (
              <article key={order.order_id} className={cardClass}>
                <div className="order-top">
                  <div>
                    <span className="order-price">
                      {order.passenger_price != null ? `${order.passenger_price} ₽` : '— ₽'}
                    </span>
                    {order.recommended_price != null && (
                      <span className="order-rec" style={{ marginLeft: 8 }}>
                        рек. {order.recommended_price} ₽
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <span className="badge badge-blue">
                      Подача {formatDistanceMeters(order.pickup_m)}
                    </span>
                    {decision && (
                      <span className="badge badge-accent">
                        {decision.decision === 'accept'
                          ? 'Взят'
                          : decision.decision === 'bid'
                          ? `Ставка ${decision.bid ?? ''} ₽`
                          : 'Пропущен'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="order-route">
                  Зона {order.from_zone ?? '?'} → Зона {order.to_zone ?? '?'}
                </div>

                <div className="order-stats">
                  <span>Заказ #{order.order_id}</span>
                  <span>Маршрут: {formatDistanceMeters(order.trip_distance_m)}</span>
                  <span>Время: {formatDurationSeconds(order.trip_duration_s)}</span>
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
