import { useMemo, useState } from 'react';
import { MoreVertical } from 'lucide-react';
import { formatDistanceMeters, formatDurationSeconds } from '../core/time';
import { BlurFade } from './ui/blur-fade';
import type { DriverDecision } from '../types/simulator';
import type { FeedOrder } from '../replay/replayFeed';

interface FeedPanelProps {
  driverZone: string | number | null;
  radiusM: number | null;
  orders: FeedOrder[];
  decisionsByOrder: Record<number, DriverDecision>;
  skippedIds?: ReadonlySet<number>;
  minPrice: number | null;
  sourceTs?: string;
  recommendedIds?: ReadonlySet<number>;
  demoRecommendations?: boolean;
  onSelectOrder: (order: FeedOrder) => void;
  mobileHidden: boolean;
}

type FeedFilterPill = 'all' | 'visible' | 'nearby';

export function FeedPanel({
  driverZone,
  radiusM,
  orders,
  decisionsByOrder,
  skippedIds,
  minPrice,
  sourceTs,
  recommendedIds,
  demoRecommendations,
  onSelectOrder,
  mobileHidden,
}: FeedPanelProps) {
  const [pill, setPill] = useState<FeedFilterPill>('all');

  const visibleOrders = useMemo(() => {
    if (pill === 'visible' && skippedIds) {
      return orders.filter((o) => typeof o.order_id !== 'number' || !skippedIds.has(o.order_id));
    }
    if (pill === 'nearby') {
      return orders.filter((o) => o.pickup_m != null && o.pickup_m <= 1500);
    }
    return orders;
  }, [orders, pill, skippedIds]);

  return (
    <section className={`panel ${mobileHidden ? 'mobile-hidden' : ''}`}>
      {sourceTs && <time className="filter-pill" dateTime={sourceTs}>{sourceTs.replace('T', ' ')}</time>}
      <div className="filter-pills-row">
        <button
          type="button"
          className={`filter-pill ${pill === 'all' ? 'active' : ''}`}
          onClick={() => setPill('all')}
        >
          Все ({orders.length})
        </button>
        {skippedIds && <button
          type="button"
          className={`filter-pill ${pill === 'visible' ? 'active' : ''}`}
          onClick={() => setPill('visible')}
        >
          Подходящие
        </button>}
        <button
          type="button"
          className={`filter-pill ${pill === 'nearby' ? 'active' : ''}`}
          onClick={() => setPill('nearby')}
        >
          Рядом ≤ 1.5 км
        </button>
        <span className="filter-pill" style={{ cursor: 'default', opacity: 0.9 }}>
          {driverZone != null ? `Зона ${driverZone}` : 'Зона —'} ·{' '}
          {radiusM != null && radiusM > 0 ? formatDistanceMeters(radiusM) : 'Радиус —'}
        </span>
        {minPrice != null && (
          <span className="filter-pill" style={{ background: '#4d7c0f' }}>
            От {minPrice} ₽
          </span>
        )}
      </div>

      <div className="panel-body">
        {visibleOrders.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 14, textAlign: 'center', padding: 32 }}>
            В текущем снимке ленты заказов нет.
          </div>
        ) : (
          <div className="feed-list">
            {visibleOrders.map((order) => {
              const localId = typeof order.order_id === 'number' ? order.order_id : undefined;
              const decision = localId === undefined ? undefined : decisionsByOrder[localId];
              const isSkipped = (localId !== undefined && skippedIds?.has(localId)) || decision?.decision === 'skip';
              const isTaken = decision?.decision === 'accept' || decision?.decision === 'bid';
              const isRecommended = localId !== undefined && recommendedIds?.has(localId) && !decision && !isSkipped;

              return (
                <BlurFade key={order.order_id} delay={Math.min(visibleOrders.indexOf(order) * 0.035, 0.2)}>
                  <button
                  key={order.order_id}
                  type="button"
                  className={`feed-row ${isTaken ? 'accepted' : ''} ${
                    isSkipped && !isTaken ? 'skipped' : ''
                  }${isRecommended ? ' feed-row-buddee' : ''}`}
                  onClick={() => onSelectOrder(order)}
                >
                  <div className="zone-avatar-col">
                    <div className="zone-avatar">Z{order.from_zone ?? '?'}</div>
                    <div className="zone-submeta">
                      #{order.order_id}
                      <br />
                      {order.created_ts ? order.created_ts.slice(11, 16) : ''}
                    </div>
                  </div>

                  <div className="feed-main-col">
                    <div className="feed-from">
                      Зона {order.from_zone ?? '?'} → Зона {order.to_zone ?? '?'}
                    </div>
                    <div className="feed-to">
                      Маршрут {formatDistanceMeters(order.trip_distance_m)} ·{' '}
                      {formatDurationSeconds(order.trip_duration_s)}
                    </div>
                    {isRecommended && <strong className="buddee-feed-label">{demoRecommendations ? 'Выгодно · демо Buddee' : 'Рекомендация Buddee'}</strong>}

                    <div className="feed-price-line">
                      <span className="feed-price">
                        {order.passenger_price != null ? `${order.passenger_price} ₽` : '— ₽'}
                      </span>
                      <span className="feed-pickup">
                        ~{formatDistanceMeters(order.pickup_m)}
                      </span>

                      {order.recommended_price != null && (
                        <span className="ribbon-tag">рек. {order.recommended_price} ₽</span>
                      )}

                      {decision && (
                        <span className="ribbon-tag green">
                          {decision.decision === 'accept'
                            ? 'Решение принять'
                            : decision.decision === 'bid'
                            ? `Решение поставить ${decision.bid ?? ''} ₽`
                            : 'Пропущен'}
                        </span>
                      )}

                      {!decision && isSkipped && (
                        <span className="ribbon-tag amber">Скрыт ИИ</span>
                      )}
                    </div>
                  </div>

                  <div className="feed-more-col">
                    <MoreVertical size={18} />
                  </div>
                  </button>
                </BlurFade>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
