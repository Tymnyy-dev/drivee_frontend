import { useMemo } from 'react';
import { useSimulator } from '../simulation/SimulatorProvider';
import type { AssistantBusEvent } from '../types/simulator';

function describeEvent(event: AssistantBusEvent) {
  switch (event.type) {
    case 'shift_start': return event.event_id.startsWith('seek_init_')
      ? `Состояние смены #${event.shift_id} после перемотки`
      : `Начало смены #${event.shift_id}`;
    case 'shift_end': return 'Смена завершена';
    case 'feed_update': return `Снимок ленты · заказов: ${event.orders.length}`;
    case 'order_added': return `Появился заказ #${event.order.order_id}`;
    case 'order_removed': return `Заказ #${event.order_id} ушёл из ленты`;
    case 'notification': return `Смарт-уведомление · заказ #${event.order_id}`;
    case 'notification_expired': return `Смарт-уведомление закрыто · заказ #${event.order_id}`;
    case 'driver_state_changed': return `Обновлены статус и фильтры · ${event.passenger_in_car ? 'занят' : 'свободен'}`;
    case 'driver_utterance': return event.text;
  }
}

export function EventStream() {
  const { simulationEvents, transcript } = useSimulator();
  const entries = useMemo(() => [
    ...simulationEvents.map((event, index) => ({
      key: `simulation-${index}`, ts: event.ts, source: 'Смена', text: describeEvent(event),
    })),
    ...transcript.map((item) => ({
      key: item.id, ts: item.ts, source: item.speaker === 'driver' ? 'Водитель' : 'Buddee', text: item.text,
    })),
  ].sort((a, b) => a.ts.localeCompare(b.ts)), [simulationEvents, transcript]);

  return (
    <section className="demo-stream">
      <header><h2>Поток событий</h2><span>{entries.length}</span></header>
      {entries.length === 0 ? <p>События появятся после запуска смены.</p> : (
        <ol className="demo-event-list" aria-label="События смены">
          {entries.map((entry) => <li key={entry.key}>
            <div><time>{entry.ts.slice(11)}</time><strong>{entry.source}</strong></div>
            <p>{entry.text}</p>
          </li>)}
        </ol>
      )}
    </section>
  );
}
