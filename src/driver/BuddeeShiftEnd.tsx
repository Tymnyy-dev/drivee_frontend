import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { formatDurationSeconds } from '../core/time';
import { useSimulator } from '../simulation/SimulatorProvider';

export function ShiftEndControl({ onRequest }: { onRequest?: () => void }) {
  return onRequest
    ? <button type="button" className="buddee-secondary buddee-end-trigger" onClick={onRequest}>Завершить смену</button>
    : <span className="buddee-end-unavailable">Досрочное завершение в CSV/WS недоступно</span>;
}

export function ShiftEndDialog({ onConfirm, onDismiss }: { onConfirm: () => void; onDismiss: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const display = dialog.closest('.phone-display');
    function positionSheet() {
      if (!display) return;
      const rect = display.getBoundingClientRect();
      dialog.style.setProperty('--display-bottom', `${window.innerHeight - rect.bottom}px`);
      dialog.style.setProperty('--display-left', `${rect.left}px`);
      dialog.style.setProperty('--display-width', `${rect.width}px`);
      dialog.style.setProperty('--display-height', `${rect.height}px`);
    }
    positionSheet();
    const observer = display ? new ResizeObserver(positionSheet) : null;
    if (display) observer?.observe(display.closest('.phone-footprint') ?? display);
    window.addEventListener('resize', positionSheet);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    continueRef.current?.focus();
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.open = false;
      observer?.disconnect();
      window.removeEventListener('resize', positionSheet);
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  return <dialog className="buddee-end-dialog" ref={dialogRef} aria-labelledby="buddee-end-title"
    aria-describedby="buddee-end-description" onCancel={event => { event.preventDefault(); onDismiss(); }}>
    <h2 id="buddee-end-title">Завершить смену?</h2>
    <p id="buddee-end-description">Помощник перестанет подбирать заказы и покажет итоги смены.</p>
    <button type="button" className="buddee-primary" onClick={onConfirm}>Завершить смену</button>
    <button type="button" ref={continueRef} className="buddee-secondary" onClick={onDismiss}>Продолжить смену</button>
  </dialog>;
}

function ShiftSummary({ status, primary, label, metrics, extra, onDone }: {
  status: string;
  primary: string | number;
  label: string;
  metrics: { label: string; value: number }[];
  extra: ReactNode;
  onDone: () => void;
}) {
  return <section className="buddee-screen buddee-shift-summary" aria-labelledby="buddee-shift-summary-title">
    <header className="buddee-heading"><h1>Buddee</h1><p role="status">{status}</p></header>
    <div className="buddee-body buddee-summary-body">
      <h2 id="buddee-shift-summary-title">{label}</h2>
      <strong className="buddee-summary-value">{primary}</strong>
      {metrics.length > 0 && <dl className="buddee-summary-metrics">
        {metrics.map(metric => <div key={metric.label}><dt>{metric.label}</dt><dd>{metric.value}</dd></div>)}
      </dl>}
    </div>
    <footer className="buddee-footer buddee-summary-actions">
      {extra}
      <button type="button" className="buddee-primary" onClick={onDone}>Готово</button>
    </footer>
  </section>;
}

export function CsvShiftSummary({ onDone, onSetup, onHistory }: {
  onDone: () => void; onSetup: () => void; onHistory: () => void;
}) {
  const sim = useSimulator();
  const recommendations = sim.transcript.filter(entry => entry.speaker === 'assistant' && entry.action === 'recommend');
  const commands = sim.transcript.filter(entry => entry.speaker === 'driver' && entry.action === 'command');
  const decisions = Object.values(sim.decisionsByOrder);
  const seconds = sim.timeline ? Math.max(0, Math.floor((sim.currentMs - sim.timeline.startMs) / 1000)) : null;
  const metrics = [
    { label: 'Рекомендации Buddee', value: recommendations.length },
    { label: 'Команды водителя', value: commands.length },
    { label: 'Голосовые команды', value: commands.filter(entry => entry.source === 'voice').length },
    ...(sim.completedShiftMode === 'mock' ? [
      { label: 'Заказы с решением', value: decisions.length },
      { label: 'Заказы со ставкой в симуляции', value: decisions.filter(entry => entry.decision === 'bid').length },
    ] : [{ label: 'Заказы с подтверждённым пропуском', value: decisions.length }]),
  ];
  return <ShiftSummary status={sim.endedEarly ? 'Смена завершена досрочно' : 'Смена завершена'}
    primary={seconds !== null && seconds < 60 ? `${seconds} с` : formatDurationSeconds(seconds)}
    label="Время по шкале симулятора" metrics={metrics} onDone={onDone} extra={<>
      <button type="button" className="buddee-secondary" onClick={sim.exportLogCsv}>Скачать log.csv</button>
      <div className="buddee-summary-links">
        <button type="button" className="buddee-link" onClick={onHistory}>Журнал диалога</button>
        <button type="button" className="buddee-link" onClick={onSetup}>Подготовить новую смену</button>
      </div>
    </>} />;
}

export function ReplayShiftSummary({ sequence, start, onDone, onFeed, onSetup }: {
  sequence: number; start?: ReactNode; onDone: () => void; onFeed: () => void; onSetup: () => void;
}) {
  return <ShiftSummary status="Прогон завершён" primary={sequence} label="События исторического прогона"
    metrics={[]} onDone={onDone} extra={<>
      <p>Голосовые команды недоступны в историческом прогоне.</p>
      <button type="button" className="buddee-secondary" onClick={onFeed}>Лента заказов</button>
      <button type="button" className="buddee-link" onClick={onSetup}>Управление прогоном</button>
      {start}
    </>} />;
}
