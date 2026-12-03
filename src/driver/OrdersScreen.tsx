import { useState } from 'react';
import { Gavel } from 'lucide-react';
import { getMockFilterReason } from '../assistant/mockAssistant';
import { FeedPanel } from '../components/FeedPanel';
import { useSimulator } from '../simulation/SimulatorProvider';
import type { FeedOrder, HistoricalFeed } from '../replay/replayFeed';

const categories = ['Все', 'Город', 'Курьер', 'Корп заказ'];

interface OrdersScreenProps {
  recommendedIds: ReadonlySet<number>;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onSelectOrder: (order: FeedOrder) => void;
  historicalFeed: HistoricalFeed | null;
  serverReplay: boolean;
  variant?: 'orders' | 'priority';
}

export function OrdersScreen({
  panelOpen, onTogglePanel, onSelectOrder, recommendedIds, historicalFeed, serverReplay, variant = 'orders',
}: OrdersScreenProps) {
  const sim = useSimulator();
  const [category, setCategory] = useState(categories[0]);
  const skippedIds = serverReplay ? undefined : sim.assistantMode === 'mock'
    ? new Set(sim.feedOrders
      .filter(order => sim.decisionsByOrder[order.order_id]?.decision === 'skip' || getMockFilterReason(order, sim.filters))
      .map(order => order.order_id))
    : new Set(sim.skippedOrders.map(item => item.order_id));
  const orders = serverReplay ? historicalFeed?.orders ?? [] : sim.feedOrders;
  const redesigned = variant === 'orders';
  const hasSnapshot = serverReplay ? historicalFeed !== null : sim.hasFeedSnapshot;
  const loading = !serverReplay && sim.isLoading;
  const searching = !serverReplay && sim.isPlaying && !loading;
  const ended = !serverReplay && sim.shiftPhase === 'ended';
  const emptyTitle = loading ? 'Загружаем смену' : searching ? 'Поиск заказов'
    : ended ? 'Смена завершена' : hasSnapshot ? 'Пока нет заказов' : 'Ожидаем снимок ленты';

  return (
    <section className={`driver-orders${redesigned ? ' driver-orders-main' : ''}`} aria-label="Лента Drivee">
      <header className="driver-header">
        <div className="driver-status-row">
          <button type="button" className="drivee-menu" aria-label="Меню смены" aria-expanded={panelOpen}
            onClick={onTogglePanel}>
            <img src="/drivee/menu.svg" alt="" />
          </button>
          {redesigned && serverReplay ? <span className="drivee-history-status">История</span> : (
            <button type="button" className="drivee-status" aria-pressed={sim.passengerInCar}
              onClick={sim.togglePassenger}>
              <span>{sim.passengerInCar ? 'Занят' : 'Свободен'}</span>
            </button>
          )}
          <button type="button" className="drivee-settings" aria-label="Настройки симуляции" aria-expanded={panelOpen}
            onClick={onTogglePanel}>
            <img src="/drivee/settings.svg" alt="" />
          </button>
        </div>
        {!redesigned && <div className="drivee-filters" aria-label="Категории заказов">
          {categories.map((name) => <button key={name} type="button" aria-pressed={name === category}
            onClick={() => setCategory(name)}>{name}</button>)}
        </div>}
      </header>
      {(orders.length > 0 || (!redesigned && historicalFeed)) && (
        <div className="driver-feed">
          <FeedPanel driverZone={serverReplay ? historicalFeed?.driverZone ?? null : sim.driverZone}
            radiusM={serverReplay ? historicalFeed?.radiusM ?? null : sim.radiusM}
            sourceTs={historicalFeed?.sourceTs} orders={orders} preserveOrder={sim.contest}
            recommendedIds={recommendedIds} demoRecommendations={sim.assistantMode === 'mock'}
            drivee={redesigned} recommendationPrices={sim.recommendations}
            decisionsByOrder={sim.decisionsByOrder} skippedIds={skippedIds}
            minPrice={serverReplay ? null : sim.filters.min_price} onSelectOrder={onSelectOrder} mobileHidden={false} />
        </div>
      )}
      {redesigned && orders.length === 0 && <div className="drivee-feed-status" role="status">
        {(loading || searching) && <span className="drivee-feed-spinner" aria-hidden="true" />}
        <h2>{emptyTitle}</h2>
        {hasSnapshot && !loading && !searching && !ended && <p>В текущем снимке ленты заказов нет.</p>}
        {historicalFeed && <time dateTime={historicalFeed.sourceTs}>{historicalFeed.sourceTs.replace('T', ' ')}</time>}
      </div>}
      {redesigned ? <footer className="drivee-orders-tools">
        <button type="button" className="drivee-auction" disabled aria-label="Аукцион недоступен"><Gavel size={23} /></button>
        <button type="button" className="route-orders" disabled aria-label="Заказы по пути недоступны">
          <img src="/drivee/route.svg" alt="" />Заказы по пути
        </button>
      </footer> : <>
        <button type="button" className="walking-orders" aria-label="Пешие заказы, 0 из 6" aria-disabled="true">
          <img src="/drivee/walking.svg" alt="" /><span>0/6</span>
        </button>
        <button type="button" className="route-orders" aria-disabled="true">
          <img src="/drivee/route.svg" alt="" />Заказы по пути
        </button>
      </>}
    </section>
  );
}
