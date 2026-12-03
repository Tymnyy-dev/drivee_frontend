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
  preserveOrder?: boolean;
  recommendedIds?: ReadonlySet<number>;
  demoRecommendations?: boolean;
  drivee?: boolean;
  recommendationPrices?: Readonly<Record<number, number | null>>;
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
  preserveOrder = false,
  recommendedIds,
  demoRecommendations,
  drivee = false,
  recommendationPrices,
  onSelectOrder,
  mobileHidden,
}: FeedPanelProps) {
  const [pill, setPill] = useState<FeedFilterPill>('all');

  const visibleOrders = useMemo(() => {
    if (preserveOrder) return orders;
    if (pill === 'visible' && skippedIds) {
      return orders.filter((o) => typeof o.order_id !== 'number' || !skippedIds.has(o.order_id));
    }
    if (pill === 'nearby') {
      return orders.filter((o) => o.pickup_m != null && o.pickup_m <= 1500);
    }
    return orders;
  }, [orders, pill, preserveOrder, skippedIds]);

  return (
    <section className={`panel${drivee ? ' feed-panel-drivee' : ''}${mobileHidden ? ' mobile-hidden' : ''}`} aria-label="Заказы в снимке">
      {sourceTs && <time className="filter-pill" dateTime={sourceTs}>{sourceTs.replace('T', ' ')}</time>}
      <div className="filter-pills-row">
        <button
          type="button"
          className={`filter-pill ${pill === 'all' ? 'active' : ''}`}
          aria-pressed={pill === 'all'}
          onClick={() => setPill('all')}
        >
          Все ({orders.length})
        </button>
        {!preserveOrder && skippedIds && <button
          type="button"
          className={`filter-pill ${pill === 'visible' ? 'active' : ''}`}
          aria-pressed={pill === 'visible'}
          onClick={() => setPill('visible')}
        >
          Подходящие
        </button>}
        {!preserveOrder && <button
          type="button"
          className={`filter-pill ${pill === 'nearby' ? 'active' : ''}`}
          aria-pressed={pill === 'nearby'}
          onClick={() => setPill('nearby')}
        >
          Рядом ≤ 1.5 км
        </button>}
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
          <div className="feed-no-results" role="status">
            {drivee ? 'По выбранному фильтру заказов нет.' : 'В текущем снимке ленты заказов нет.'}
          </div>
        ) : (
          <div className="feed-list">
            {visibleOrders.map((order, index) => {
              const localId = typeof order.order_id === 'number' ? order.order_id : undefined;
              const decision = localId === undefined ? undefined : decisionsByOrder[localId];
              const isSkipped = (localId !== undefined && skippedIds?.has(localId)) || decision?.decision === 'skip';
              const isTaken = decision?.decision === 'accept' || decision?.decision === 'bid';
              const isRecommended = localId !== undefined && recommendedIds?.has(localId) && !decision && !isSkipped;
              const recommendedPrice = drivee
                ? isRecommended ? recommendationPrices?.[localId] ?? null : null
                : order.recommended_price;

              const card = (
                <button
                  key={order.order_id}
                  type="button"
                  className={`feed-row ${isTaken ? 'accepted' : ''} ${
                    isSkipped && !isTaken ? 'skipped' : ''
                  }${isRecommended ? ' feed-row-buddee' : ''}`}
                  onClick={() => onSelectOrder(order)}
                >
                  <div className="zone-avatar-col">
                    <div className="zone-avatar" aria-hidden="true">Z{order.from_zone ?? '—'}</div>
                    <div className="zone-submeta">
                      <span className="feed-order-id">#{order.order_id}</span>
                      <br />
                      {order.created_ts ? order.created_ts.slice(11, 16) : ''}
                    </div>
                  </div>

                  <div className="feed-main-col">
                    <div className="feed-from">
                      Зона {order.from_zone ?? '—'} → Зона {order.to_zone ?? '—'}
                    </div>
                    <div className="feed-to">
                      Маршрут {formatDistanceMeters(order.trip_distance_m)} ·{' '}
                      {formatDurationSeconds(order.trip_duration_s)}
                    </div>
                    {isRecommended && <strong className="buddee-feed-label">
                      Рекомендация Buddee{demoRecommendations ? ' · демо' : ''}
                    </strong>}

                    <div className="feed-price-line">
                      <span className="feed-price">
                        {order.passenger_price != null ? `${order.passenger_price} ₽` : 'Цена —'}
                      </span>
                      <span className="feed-pickup">
                        {drivee ? 'Подача ' : '~'}{formatDistanceMeters(order.pickup_m)}
                      </span>

                      {recommendedPrice != null && (!drivee || recommendedPrice !== order.passenger_price) && (
                        <span className="ribbon-tag">рек. {recommendedPrice} ₽</span>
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

                  <div className="feed-more-col" aria-hidden="true">
                    <MoreVertical size={18} />
                  </div>
                </button>
              );
              return drivee ? card : <BlurFade key={order.order_id} delay={Math.min(index * 0.035, 0.2)}>{card}</BlurFade>;
            })}
          </div>
        )}
      </div>
    </section>
  );
}
