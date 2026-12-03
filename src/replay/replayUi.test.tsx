import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { SimulationControls } from '../demo/SimulationControls';
import { BuddeeScreen } from '../driver/BuddeeScreen';
import { BuddeeOrdersScreen } from '../driver/BuddeeOrdersScreen';
import { OrdersScreen } from '../driver/OrdersScreen';
import { OrderDetailModal } from '../components/OrderDetailModal';
import { SimulatorProvider } from '../simulation/SimulatorProvider';
import type { HistoricalFeed, HistoricalOrder } from './replayFeed';
import type { useServerReplay } from './useServerReplay';

afterEach(() => vi.unstubAllGlobals());

it('keeps CSV playback controls available only in the local demo', () => {
  vi.stubGlobal('window', { location: new URL('http://localhost:5173/') });
  const render = (serverReplay: boolean) => renderToStaticMarkup(
    <SimulatorProvider><SimulationControls serverReplay={serverReplay} /></SimulatorProvider>,
  );
  const server = render(true);
  expect(server).toContain('?replay=csv');
  expect(server).not.toContain('Перемотка смены');
  expect(server).not.toContain('Скорость воспроизведения');
  expect(server).not.toContain('Серверное распознавание');
  const local = render(false);
  expect(local).toContain('Файлы CSV');
  expect(local).toContain('Перемотка смены');
  expect(local).toContain('Скорость воспроизведения');
  expect(local).toContain('Серверное распознавание');
});

it('shows one start button on Buddee and disables it until the watcher supplies a selection', () => {
  const replay: NonNullable<ReturnType<typeof useServerReplay>> = {
    connection: 'connected', sequence: 0, feed: null, starting: false, error: null, start: vi.fn(),
    state: { type: 'broadcast_state', runId: null, status: 'waiting', prepared: null },
  };
  const render = () => renderToStaticMarkup(
    <SimulatorProvider>
      <BuddeeScreen replay={replay} hasOrders={false} history={null} onBack={vi.fn()} onSetup={vi.fn()} onOpenFeed={vi.fn()} />
    </SimulatorProvider>,
  );
  expect(render()).toContain('disabled="">Начать смену</button>');
  replay.state = {
    type: 'broadcast_state', runId: null, status: 'waiting',
    prepared: { id: 'one', driverId: '10', shiftId: '20', start: '2026-01-02T10:00:00' },
  };
  const ready = render();
  expect(ready).toContain('Выбрана смена №20');
  expect(ready).toContain('class="buddee-primary">Начать смену</button>');
  expect(ready.match(/Начать смену/g)).toHaveLength(1);
});

const order: HistoricalOrder = {
  order_id: '0009007199254740993', from_zone: '01', to_zone: null, pickup_m: 1500,
  trip_distance_m: null, trip_duration_s: null, passenger_price: null, recommended_price: 500,
  created_ts: null,
};
const feed: HistoricalFeed = {
  orders: [order], sourceTs: '2026-01-02T03:04:05.123456', driverZone: '01', radiusM: null,
};

it('groups current recommendations and ordinary orders without inventing prices', () => {
  const current = { ...order, order_id: 101, from_zone: 1, to_zone: null, recommended_price: 500 };
  const other = { ...current, order_id: 102, recommended_price: null };
  const markup = renderToStaticMarkup(<BuddeeOrdersScreen orders={[current, other]} recommendedIds={new Set([101])}
    historicalFeed={null} serverReplay={false} demo={false} hasFeedSnapshot onShift onBack={vi.fn()}
    onOrders={vi.fn()} onSelectOrder={vi.fn()} />);
  expect(markup).toMatch(/Рекомендую.*Заказ #101.*500 ₽.*Другие заказы.*Заказ #102/);
  expect(markup.match(/500 ₽/g)).toHaveLength(1);
  expect(markup).not.toContain('0 ₽ ·');
});

it('renders the same historical feed in Orders and in completed Buddee without AI labels', () => {
  const replay: NonNullable<ReturnType<typeof useServerReplay>> = {
    connection: 'connected', sequence: 4, feed, starting: false, error: null, start: vi.fn(),
    state: { type: 'broadcast_state', runId: 'run', status: 'done', prepared: null },
  };
  const shared = { onSelectOrder: vi.fn() };
  const markup = renderToStaticMarkup(
    <SimulatorProvider>
      <OrdersScreen {...shared} serverReplay historicalFeed={feed} recommendedIds={new Set()}
        panelOpen={false} onTogglePanel={vi.fn()} />
      <BuddeeScreen replay={replay} hasOrders={false} history={null} onBack={vi.fn()} onSetup={vi.fn()} onOpenFeed={vi.fn()} />
      <BuddeeOrdersScreen {...shared} orders={[]} historicalFeed={feed} serverReplay demo={false}
        hasFeedSnapshot onShift={false} recommendedIds={new Set()} onBack={vi.fn()} onOrders={vi.fn()} />
    </SimulatorProvider>,
  );
  expect(markup).toContain('Все (1)');
  expect(markup).toContain('Прогон завершён');
  expect(markup.match(/#0009007199254740993/g)).toHaveLength(2);
  expect(markup).toContain('2026-01-02 03:04:05.123456');
  expect(markup).not.toContain('Рекомендация Buddee');
  expect(markup).toContain('Голосовые команды недоступны в историческом прогоне.');
});

it('shows an empty server snapshot and keeps historical details read-only', () => {
  const empty = renderToStaticMarkup(
    <SimulatorProvider>
      <OrdersScreen serverReplay historicalFeed={{ ...feed, orders: [] }} recommendedIds={new Set()}
        panelOpen={false} onTogglePanel={vi.fn()} onSelectOrder={vi.fn()} />
    </SimulatorProvider>,
  );
  expect(empty).toContain('Пока нет заказов');
  expect(empty).toContain('В текущем снимке ленты заказов нет.');
  const modal = renderToStaticMarkup(<OrderDetailModal order={order} onClose={vi.fn()} />);
  expect(modal).toContain('Исторический заказ доступен только для просмотра.');
  expect(modal).not.toMatch(/Принять|Ставить|Пропустить|300 ₽/);
  const local = renderToStaticMarkup(<OrderDetailModal order={{ ...order, order_id: 12, from_zone: 1,
    to_zone: null, passenger_price: 500 }}
    onClose={vi.fn()} actions={{ accept: vi.fn(), bid: vi.fn(), skip: vi.fn() }} />);
  expect(local).toMatch(/Принять за 500 ₽/);
  expect(local).toContain('Пропустить');
  const unknownPrice = renderToStaticMarkup(<OrderDetailModal order={{ ...order, order_id: 12, from_zone: 1,
    to_zone: null, recommended_price: null }} onClose={vi.fn()}
    actions={{ accept: vi.fn(), bid: vi.fn(), skip: vi.fn() }} />);
  expect(unknownPrice).toContain('Принять заказ');
  expect(unknownPrice).toMatch(/disabled="">Ставка недоступна/);
  expect(unknownPrice).not.toMatch(/300 ₽|350 ₽/);
});
