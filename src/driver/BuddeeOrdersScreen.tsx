import { Minus, Search } from 'lucide-react';
import { useState } from 'react';
import { formatDistanceMeters } from '../core/time';
import { orderedHistoricalFeed, orderNumber, profitabilityLabel, type FeedOrder, type HistoricalFeed } from '../replay/replayFeed';
import type { OrderSnapshot } from '../types/ws';
import type { OfferDecision } from '../replay/replayProtocol';
import { BuddeeDirectionScreen } from './BuddeeDirectionScreen';

function answeredLabel(answer?: OfferDecision) {
  return answer?.decision === 'accept' ? answer.price != null ? `Ставка ${answer.price} ₽` : 'Принят' : undefined;
}

export function BuddeeOrdersScreen({
  orders, recommendedIds, historicalFeed, decisions = {}, serverReplay, hasFeedSnapshot, onShift, demo, driverZone = null, preserveOrder = false,
  onBack, onOrders, onSelectOrder,
}: {
  orders: readonly OrderSnapshot[];
  recommendedIds: ReadonlySet<number>;
  historicalFeed: HistoricalFeed | null;
  decisions?: Record<string, OfferDecision>;
  serverReplay: boolean;
  hasFeedSnapshot: boolean;
  onShift: boolean;
  demo: boolean;
  preserveOrder?: boolean;
  driverZone?: number | null;
  onBack: () => void;
  onOrders: () => void;
  onSelectOrder: (order: FeedOrder) => void;
}) {
  const [showOtherOrders, setShowOtherOrders] = useState(false);
  const [showDirection, setShowDirection] = useState(false);
  const canShowDirection = !serverReplay && onShift;
  if (showDirection && !canShowDirection) setShowDirection(false);
  const historical = orderedHistoricalFeed(serverReplay ? historicalFeed : null, decisions);
  const recommended: readonly FeedOrder[] = serverReplay ? historical.recommended
    : preserveOrder ? [] : orders.filter(order => recommendedIds.has(order.order_id));
  const others: readonly FeedOrder[] = serverReplay ? historical.others
    : preserveOrder ? orders : orders.filter(order => !recommendedIds.has(order.order_id));
  const hasSnapshot = serverReplay ? historicalFeed !== null : hasFeedSnapshot;
  const empty = hasSnapshot && !recommended.length && !others.length;
  const noRecommendations = !serverReplay && !preserveOrder && hasSnapshot && !recommended.length && others.length > 0;
  const showSearch = noRecommendations && !showOtherOrders;
  const showStatus = !hasSnapshot || empty || showSearch;

  if (showDirection && canShowDirection) {
    return <BuddeeDirectionScreen driverZone={driverZone} onBack={() => setShowDirection(false)} />;
  }

  const renderOrders = (items: readonly FeedOrder[], groupHighlighted: boolean, offset = 0) => items.map((order, index) => {
    const highlighted = groupHighlighted || (preserveOrder && typeof order.order_id === 'number' && recommendedIds.has(order.order_id));
    const price = highlighted ? order.recommended_price ?? order.passenger_price : order.passenger_price;
    return <button key={order.order_id} type="button" className={`buddee-queue-order${highlighted ? ' highlighted' : ''}`}
      aria-label={`Заказ #${order.order_id}`} onClick={() => onSelectOrder(order)}>
      <span className="buddee-order-number" aria-hidden="true">{serverReplay ? orderNumber(order, offset + index + 1) : offset + index + 1}</span>
      <span className="buddee-route-compact">
        <span>Зона {order.from_zone ?? '—'}</span>
        <span>Зона {order.to_zone ?? '—'}</span>
      </span>
      <strong>{price == null ? '—' : `${price} ₽`}</strong>
      <small>Подача {formatDistanceMeters(order.pickup_m)}</small>
      <small className="buddee-order-hint">{serverReplay ? answeredLabel(decisions[String(order.order_id)]) ?? profitabilityLabel('profitability' in order ? order.profitability : null)
        : highlighted ? demo ? 'Демо-рекомендация' : 'Рекомендация' : 'Подробнее'}</small>
    </button>;
  });

  return <section className={`buddee-screen buddee-orders-feed${showSearch ? ' buddee-orders-search' : ''}`}
    aria-label="Лента заказов Buddee" onKeyDown={event => { if (event.key === 'Escape') onBack(); }}>
    {showSearch && onShift ? <header className="buddee-listening-header buddee-orders-shift">На смене</header>
      : <header><h1>Заказы</h1>
        {serverReplay && historicalFeed && <time dateTime={historicalFeed.sourceTs}>{historicalFeed.sourceTs.replace('T', ' ')}</time>}
      </header>}
    <div className={`buddee-body${showStatus ? ' buddee-orders-status' : ''}`}>
      {showStatus ? <div role="status" className="buddee-orders-message">
        <div className="buddee-orders-search-icon" aria-hidden="true">
          <Search size={48} strokeWidth={showSearch ? 2 : 1.6} />
          {empty && <Minus size={19} />}
        </div>
        <h2>{showSearch ? 'Нет подходящих заказов' : empty ? 'Пока нет заказов' : 'Ожидаем первый снимок'}</h2>
        <p>{showSearch ? 'В ленте есть другие заказы'
          : empty ? serverReplay ? 'В текущем снимке ленты заказов нет.' : 'Продолжаем поиск. Новые заказы появятся здесь автоматически.'
          : 'Снимок ленты пока не получен.'}</p>
        {showSearch && <div className="buddee-listening-transcript">
          <small>Рекомендации Buddee</small>
          <p>Пока нет рекомендаций среди доступных заказов.</p>
        </div>}
      </div> : <>
        {recommended.length > 0 && <section aria-label="Рекомендуемые заказы" className="buddee-orders-recommended">
          <h2>Рекомендую</h2>{renderOrders(recommended, true)}
        </section>}
        {others.length > 0 && <section aria-label={serverReplay ? 'Другие заказы' : preserveOrder ? 'Заказы в снимке' : 'Другие заказы'}>
          {!preserveOrder && <h2>Другие заказы</h2>}
          {renderOrders(others, false, recommended.length)}
        </section>}
      </>}
    </div>
    <footer className="buddee-footer buddee-orders-footer">
      <button type="button" className={`buddee-orders-return ${showStatus ? 'buddee-secondary' : 'buddee-link'}`}
        onClick={onBack}>К помощнику</button>
      {noRecommendations && <button type="button" className={showSearch ? 'buddee-primary buddee-orders-return' : 'buddee-secondary buddee-orders-return'}
        onClick={() => setShowOtherOrders(value => !value)}>
        {showOtherOrders ? 'К поиску рекомендаций' : `Другие заказы (${others.length})`}
      </button>}
      {canShowDirection && (empty || showSearch) &&
        <button type="button" className="buddee-link" onClick={() => setShowDirection(true)}>Куда поехать</button>}
      {showSearch && <button type="button" className="buddee-link" onClick={onOrders}>К заказам</button>}
    </footer>
  </section>;
}
