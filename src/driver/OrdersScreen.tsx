import { useState } from 'react';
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
}

export function OrdersScreen({
  panelOpen, onTogglePanel, onSelectOrder, recommendedIds, historicalFeed, serverReplay,
}: OrdersScreenProps) {
  const sim = useSimulator();
  const [category, setCategory] = useState(categories[0]);
  const skippedIds = serverReplay ? undefined : sim.assistantMode === 'mock'
    ? new Set(sim.feedOrders
      .filter(order => sim.decisionsByOrder[order.order_id]?.decision === 'skip' || getMockFilterReason(order, sim.filters))
      .map(order => order.order_id))
    : new Set(sim.skippedOrders.map(item => item.order_id));
  const orders = serverReplay ? historicalFeed?.orders ?? [] : sim.feedOrders;

  return (
    <div className="driver-orders">
      <header className="driver-header">
        <div className="driver-status-row">
          <button className="drivee-menu" aria-label="Меню смены" aria-expanded={panelOpen}
            onClick={onTogglePanel}>
            <img src="/drivee/menu.svg" alt="" />
          </button>
          <button className="drivee-status" aria-pressed={sim.passengerInCar}
            onClick={sim.togglePassenger}>
            <span>{sim.passengerInCar ? 'Занят' : 'Свободен'}</span>
          </button>
          <button className="drivee-settings" aria-label="Настройки симуляции" aria-expanded={panelOpen}
            onClick={onTogglePanel}>
            <img src="/drivee/settings.svg" alt="" />
          </button>
        </div>
        <div className="drivee-filters" aria-label="Категории заказов">
          {categories.map((name) => <button key={name} aria-pressed={name === category}
            onClick={() => setCategory(name)}>{name}</button>)}
        </div>
      </header>
      {(historicalFeed || orders.length > 0) && (
        <div className="driver-feed">
          <FeedPanel driverZone={serverReplay ? historicalFeed?.driverZone ?? null : sim.driverZone}
            radiusM={serverReplay ? historicalFeed?.radiusM ?? null : sim.radiusM}
            sourceTs={historicalFeed?.sourceTs} orders={orders}
            recommendedIds={recommendedIds} demoRecommendations={sim.assistantMode === 'mock'}
            decisionsByOrder={sim.decisionsByOrder} skippedIds={skippedIds}
            minPrice={serverReplay ? null : sim.filters.min_price} onSelectOrder={onSelectOrder} mobileHidden={false} />
        </div>
      )}
      <button className="walking-orders" aria-label="Пешие заказы, 0 из 6" aria-disabled="true">
        <img src="/drivee/walking.svg" alt="" /><span>0/6</span>
      </button>
      <button className="route-orders" aria-disabled="true">
        <img src="/drivee/route.svg" alt="" />Заказы по пути
      </button>
    </div>
  );
}
