import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { SimulationControls } from '../demo/SimulationControls';
import { BuddeeScreen } from '../driver/BuddeeScreen';
import { BuddeeOrdersScreen } from '../driver/BuddeeOrdersScreen';
import { OrdersScreen } from '../driver/OrdersScreen';
import { OrderDetailModal } from '../components/OrderDetailModal';
import { SimulatorProvider } from '../simulation/SimulatorProvider';
import { profitabilityLabel, toHistoricalFeed, type HistoricalFeed, type HistoricalOrder } from './replayFeed';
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
    connection: 'connected', sequence: 0, feed: null, starting: false, error: null, start: vi.fn(), end: vi.fn(), answer: vi.fn(),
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
    connection: 'connected', sequence: 4, feed, starting: false, error: null, start: vi.fn(), end: vi.fn(), answer: vi.fn(),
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

it('groups the server feed by profitability and labels every card', () => {
  const card = (order_id: string, profitability: number | null) => ({ ...order, order_id, profitability });
  const grouped = { ...feed, orders: [card('1', 50), card('2', 76), card('3', 75), card('4', null), card('5', 51), card('6', 100)] };
  const markup = renderToStaticMarkup(
    <SimulatorProvider>
      <BuddeeOrdersScreen orders={[]} historicalFeed={grouped} serverReplay demo={false} hasFeedSnapshot onShift={false}
        recommendedIds={new Set()} onSelectOrder={vi.fn()} onBack={vi.fn()} onOrders={vi.fn()} />
    </SimulatorProvider>,
  );
  expect(markup).toMatch(/Рекомендую.*Заказ #2.*Заказ #6.*Другие заказы.*Заказ #1.*Заказ #3.*Заказ #4.*Заказ #5/);
  expect(markup.match(/>Выгодно</g)).toHaveLength(2);
  expect(markup.match(/>Подходит</g)).toHaveLength(2);
  expect(markup.match(/>Не выгодно</g)).toHaveLength(1);
  expect(markup.match(/>Подробнее</g)).toHaveLength(1);
});

it('reads the backend profitability score into the historical feed', () => {
  const snapshot = (profitability: unknown) => toHistoricalFeed({
    type: 'feed_snapshot', source_ts: '2026-01-02T03:04:05.123456', row_id: '1', driver_id: '1', shift_id: '1',
    data: { row_id: '1', driver_id: '1', shift_id: '1', source_ts: '2026-01-02T03:04:05.123456', order_ids: null,
      pickup_m: null, driver_zone: null, radius_m: null, orders: [{ id: 'a', profitability }] },
  }).orders[0].profitability;
  expect(snapshot({ score: 76 })).toBe(76);
  expect(snapshot({ score: 140 })).toBe(100);
  expect(snapshot({ score: 'x' })).toBeNull();
  expect(snapshot(null)).toBeNull();
  expect(snapshot(undefined)).toBeNull();
  expect([0, 50, 51, 75, 76, 100].map(profitabilityLabel))
    .toEqual(['Не выгодно', 'Не выгодно', 'Подходит', 'Подходит', 'Выгодно', 'Выгодно']);
});

it('numbers voice-selectable cards like the screen: profitable first, then the rest', async () => {
  const { orderByNumber } = await import('../replayVoice/useReplayVoice');
  const card = (order_id: string, profitability: number | null) => ({ ...order, order_id, profitability });
  const mixed = { ...feed, orders: [card('a', 10), card('b', 90), card('c', null), card('d', 80)] };
  const pick = (n: number) => orderByNumber({ feed: mixed }, n)?.order_id;
  expect([pick(1), pick(2), pick(3), pick(4), pick(5)]).toEqual(['b', 'd', 'a', 'c', undefined]);
});

it('offers accept, bid and hide on a historical order, and shows the answer instead once given', () => {
  const actions = { pending: false, error: null, onAccept: vi.fn(), onHide: vi.fn() };
  const open = renderToStaticMarkup(<OrderDetailModal order={{ ...order, passenger_price: 300 }} onClose={vi.fn()}
    replayActions={actions} />);
  expect(open).toContain('Принять за 300 ₽');
  expect(open).toContain('Поставить цену');
  expect(open).toContain('Скрыть заказ');
  expect(open).not.toContain('только для просмотра');
  const bid = renderToStaticMarkup(<OrderDetailModal order={order} onClose={vi.fn()}
    replayActions={{ ...actions, decision: { decision: 'accept', price: 450 } }} />);
  expect(bid).toContain('Ставка 450 ₽ отправлена.');
  expect(bid).not.toContain('Скрыть заказ');
  const failed = renderToStaticMarkup(<OrderDetailModal order={order} onClose={vi.fn()}
    replayActions={{ ...actions, error: 'Заказ уже пропал из ленты.' }} />);
  expect(failed).toContain('Заказ уже пропал из ленты.');
});

it('drops hidden orders from the feed and renumbering follows, accepted ones show their bid', () => {
  const card = (order_id: string, profitability: number | null) => ({ ...order, order_id, profitability });
  const mixed = { ...feed, orders: [card('a', 10), card('b', 90), card('c', null)] };
  const markup = renderToStaticMarkup(
    <SimulatorProvider>
      <BuddeeOrdersScreen orders={[]} historicalFeed={mixed} serverReplay demo={false} hasFeedSnapshot onShift={false}
        decisions={{ b: { decision: 'decline' }, a: { decision: 'accept', price: 420 } }}
        recommendedIds={new Set()} onSelectOrder={vi.fn()} onBack={vi.fn()} onOrders={vi.fn()} />
    </SimulatorProvider>,
  );
  expect(markup).not.toContain('Заказ #b');
  expect(markup).toContain('Ставка 420 ₽');
  expect(markup).toContain('Заказ #c');
});

it('shows the backend feed numbers on cards and finds cards by them', () => {
  const card = (order_id: string, profitability: number | null, feedNumber: number | null) =>
    ({ ...order, order_id, profitability, feedNumber });
  const numbered = { ...feed, orders: [card('a', 10, 7), card('b', 90, 3), card('c', null, null)] };
  const markup = renderToStaticMarkup(
    <SimulatorProvider>
      <BuddeeOrdersScreen orders={[]} historicalFeed={numbered} serverReplay demo={false} hasFeedSnapshot onShift={false}
        recommendedIds={new Set()} onSelectOrder={vi.fn()} onBack={vi.fn()} onOrders={vi.fn()} />
    </SimulatorProvider>,
  );
  expect(markup).toMatch(/Заказ #b.*>3<.*Заказ #a.*>7<.*Заказ #c.*>3</);
  return import('../replayVoice/useReplayVoice').then(({ orderByNumber }) => {
    expect(orderByNumber({ feed: numbered }, 7)?.order_id).toBe('a');
    expect(orderByNumber({ feed: numbered }, 3)?.order_id).toBe('b');
    expect(orderByNumber({ feed: numbered }, 1)).toBeUndefined();
  });
});
