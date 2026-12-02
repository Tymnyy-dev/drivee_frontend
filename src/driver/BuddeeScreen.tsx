import { useState, type ReactNode } from 'react';
import { ArrowLeft, Mic, Settings2 } from 'lucide-react';
import { getMockFilterReason } from '../assistant/mockAssistant';
import { formatDistanceMeters, formatVirtualTs } from '../core/time';
import { useSimulator } from '../simulation/SimulatorProvider';
import type { OrderSnapshot } from '../types/ws';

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

export function BuddeeScreen({ history, onBack, onSetup, onSelectOrder }: {
  history: ReactNode;
  onBack: () => void;
  onSetup: () => void;
  onSelectOrder: (order: OrderSnapshot) => void;
}) {
  const sim = useSimulator();
  const [showHistory, setShowHistory] = useState(false);
  const started = sim.shiftPhase === 'active';
  const ended = sim.shiftPhase === 'ended';
  const listening = sim.isListening;
  const micLabel = sim.voiceStatus === 'requesting' || sim.voiceStatus === 'processing'
    ? 'Отменить распознавание' : listening ? 'Выключить микрофон' : 'Включить микрофон';
  const recommendedIds = getRecommendedIds(sim);
  const orders = sim.feedOrders.filter((order) => !sim.decisionsByOrder[order.order_id]);
  const recommended = orders.filter((order) => recommendedIds.has(order.order_id));
  const others = orders.filter((order) => !recommendedIds.has(order.order_id));
  const subtitle = listening ? 'Голосовой помощник' : ended ? 'Смена завершена'
    : !started ? 'Перед сменой' : orders.length ? 'Лента заказов' : 'Между заказами';

  const renderOrders = (items: OrderSnapshot[], highlighted: boolean) => items.map((order) => (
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
            <small>Распознаю речь…</small>
            {sim.interimSpeech && <div>{sim.interimSpeech}</div>}
          </div>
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
        {sim.voiceError && <p role="alert">{sim.voiceError}</p>}
        {sim.voiceStatus === 'preparing' && <p role="status">Подготовка Vosk и Piper…</p>}
        {sim.voiceStatus === 'ready' && <p role="status">Голос готов</p>}
        {sim.voiceStatus === 'requesting' && <p role="status">Ожидание разрешения микрофона…</p>}
        {sim.voiceStatus === 'processing' && <p role="status">Обработка речи…</p>}
        <button type="button" className="buddee-link" onClick={onBack}>К заказам</button>
        {listening || (started && !ended) ? (
          <button type="button" className="buddee-primary" onClick={() => void sim.toggleMicrophone()}
            disabled={sim.voiceStatus === 'preparing'}>
            <Mic size={20} /> {sim.voiceStatus === 'idle' || sim.voiceStatus === 'error' ? 'Подготовить голос' : micLabel}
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
