import { useState, type ReactNode } from 'react';
import { ArrowLeft, Mic, Settings2 } from 'lucide-react';
import { getMockFilterReason } from '../assistant/mockAssistant';
import { formatDistanceMeters, formatVirtualTs } from '../core/time';
import { useSimulator } from '../simulation/SimulatorProvider';
import type { FeedOrder } from '../replay/replayFeed';
import { canStartReplay } from '../replay/replayClient';
import { replayStatusLabels } from '../replay/replayProtocol';
import type { useServerReplay } from '../replay/useServerReplay';

const wave = [10, 18, 26, 34, 46, 34, 26, 18, 56, 18, 24, 38, 52, 38, 24, 16, 10];

export function BuddeeHeader({ subtitle }: { subtitle: string }) {
  return <header className="buddee-heading"><h1>Buddee</h1><p>{subtitle}</p></header>;
}

export function getRecommendedIds(sim: ReturnType<typeof useSimulator>) {
  if (sim.assistantMode === 'ws') {
    return new Set(sim.feedOrders.filter((order) => order.recommended_price != null).map((order) => order.order_id));
  }
  return new Set(sim.feedOrders
    .filter(order => Object.hasOwn(sim.recommendations, order.order_id) && !getMockFilterReason(order, sim.filters))
    .map(order => order.order_id));
}

export function BuddeeScreen({ history, onBack, onSetup, onSelectOrder, replay }: {
  history: ReactNode;
  onBack: () => void;
  onSetup: () => void;
  onSelectOrder: (order: FeedOrder) => void;
  replay: ReturnType<typeof useServerReplay>;
}) {
  const sim = useSimulator();
  const [showHistory, setShowHistory] = useState(false);
  const started = sim.shiftPhase === 'active';
  const ended = sim.shiftPhase === 'ended';
  const listening = sim.isListening;
  const recommendedIds = getRecommendedIds(sim);
  const orders = sim.feedOrders.filter((order) => !sim.decisionsByOrder[order.order_id]);
  const recommended = orders.filter((order) => recommendedIds.has(order.order_id));
  const others = orders.filter((order) => !recommendedIds.has(order.order_id));
  const subtitle = listening ? 'Голосовой помощник' : replay ? 'Серверный прогон' : ended ? 'Смена завершена'
    : !started ? 'Перед сменой' : orders.length ? 'Лента заказов' : 'Между заказами';

  const renderOrders = (items: FeedOrder[], highlighted: boolean) => items.map((order) => (
    <button key={order.order_id} type="button" className={`buddee-queue-order${highlighted ? ' highlighted' : ''}`}
      onClick={() => onSelectOrder(order)}>
      <span className="buddee-order-number">#{order.order_id}</span>
      <span className="buddee-route-compact">
        <span>Зона {order.from_zone ?? '—'}</span>
        <span>Зона {order.to_zone ?? '—'}</span>
      </span>
      <strong>{(highlighted ? order.recommended_price ?? order.passenger_price : order.passenger_price) ?? '—'} ₽</strong>
      <small>Подача {formatDistanceMeters(order.pickup_m)}</small>
      {highlighted && <small className="buddee-accent">{sim.assistantMode === 'mock' ? 'Демо-рекомендация' : 'Рекомендация'}</small>}
    </button>
  ));

  return <section className="buddee-screen" aria-label="Buddee">
    <div className="buddee-toolbar">
      <BuddeeHeader subtitle={subtitle} />
      <button type="button" className="buddee-icon" aria-label="Диалог и настройки" aria-expanded={showHistory}
        onClick={() => setShowHistory((visible) => !visible)}>
        {showHistory ? <ArrowLeft size={20} /> : <Settings2 size={20} />}
      </button>
    </div>
    {showHistory ? <div className="buddee-history">{history}</div> : <>
      <div className={`buddee-body${listening ? ' buddee-body-listening' : ''}`}>
        {listening ? <>
          <div className="buddee-wave" aria-hidden="true">
            {wave.map((height, index) => <span key={index} style={{ height, animationDelay: `${index * 45}ms` }} />)}
          </div>
          <h2 role="status">Слушаю</h2>
          <p>Микрофон включён</p>
          <div className="buddee-transcription" aria-live="polite">
            <small>{sim.voiceControl.statusText}</small>
            {sim.interimSpeech && <div>{sim.interimSpeech}</div>}
          </div>
        </> : replay ? <>
          <h2>{replay.state?.prepared ? `Выбрана смена №${replay.state.prepared.shiftId}` : 'Серверная смена'}</h2>
          {replay.state?.prepared && <p>Водитель №{replay.state.prepared.driverId} · {replay.state.prepared.start.replace('T', ' ')}</p>}
          {replay.state?.runId && <p>{replay.state.shiftId && `Прогон смены №${replay.state.shiftId} · `}Событий {replay.sequence}</p>}
          <p role="status">{replay.connection === 'connected'
            ? replayStatusLabels[replay.state?.status ?? 'waiting']
            : replay.connection === 'connecting' ? 'Подключаемся к серверу…' : 'Восстанавливаем связь с сервером…'}</p>
          {replay.connection === 'connected' && !replay.state?.prepared && <p>Подготовьте смену в панели симулятора.</p>}
          {replay.error && <p role="alert">{replay.error}</p>}
          <p>Голосовые команды недоступны в историческом прогоне.</p>
          {replay.feed && <section aria-label="Историческая лента заказов">
            <h2>Заказы ({replay.feed.orders.length})</h2>
            <time dateTime={replay.feed.sourceTs}>{replay.feed.sourceTs.replace('T', ' ')}</time>
            {replay.feed.orders.length ? renderOrders(replay.feed.orders, false) : <p>В текущем снимке ленты заказов нет.</p>}
          </section>}
        </> : ended ? <>
          <h2>Решений за смену</h2>
          <strong className="buddee-metric">{Object.keys(sim.decisionsByOrder).length}</strong>
          <button type="button" className="buddee-secondary" onClick={sim.exportLogCsv}>Скачать log.csv</button>
        </> : !started ? <>
          <h2>{sim.dataset ? `Смена №${sim.dataset.selectedShift.shift_id}` : 'Загрузите смену'}</h2>
          {sim.timeline && <strong className="buddee-metric">{formatVirtualTs(sim.timeline.startMs).slice(11, 16)}</strong>}
        </> : orders.length ? <>
          {recommended.length > 0 && <section aria-label="Рекомендуемые заказы"><h2>Рекомендую</h2>{renderOrders(recommended, true)}</section>}
          {others.length > 0 && <section aria-label="Другие заказы"><h2>Другие заказы</h2>{renderOrders(others, false)}</section>}
        </> : <>
          <h2>Ожидаю заказы</h2>
          {sim.driverZone != null && <p>Текущая зона {sim.driverZone}</p>}
        </>}
      </div>
      <footer className="buddee-footer">
        {!replay && sim.voiceError && <p role="alert">{sim.voiceError}</p>}
        {!replay && !listening && sim.voiceControl.statusText && <p role="status">{sim.voiceControl.statusText}</p>}
        <button type="button" className="buddee-link" onClick={onBack}>К заказам</button>
        {!replay && (listening || (started && !ended)) ? (
          <button type="button" className="buddee-primary" onClick={() => void sim.toggleMicrophone()}
            disabled={sim.voiceControl.disabled}>
            <Mic size={20} /> {sim.voiceControl.label}
          </button>
        ) : replay ? (
          <button type="button" className="buddee-primary" onClick={replay.start} disabled={!canStartReplay(replay)}>
            {replay.starting ? 'Запускаем смену…' : 'Начать смену'}
          </button>
        ) : ended ? (
          <button type="button" className="buddee-primary" onClick={onBack}>Готово</button>
        ) : (
          <button type="button" className="buddee-primary" onClick={sim.dataset ? sim.play : onSetup}>
            {sim.dataset ? 'Начать смену' : 'Открыть управление сменой'}
          </button>
        )}
      </footer>
    </>}
  </section>;
}
