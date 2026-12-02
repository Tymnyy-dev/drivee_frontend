import { useState } from 'react';
import { collectVoiceDiagnostics } from '../voice/voiceDiagnostics';

const snapshot = () => collectVoiceDiagnostics(performance.getEntriesByType('mark') as PerformanceMark[]);

export function VoiceDiagnostics() {
  const [data, setData] = useState(snapshot);
  const [message, setMessage] = useState('');
  const [manualCopy, setManualCopy] = useState('');
  const latest = data.measurements[0];

  const refresh = () => {
    const current = snapshot();
    setData(current);
    setMessage('');
    setManualCopy('');
    return current;
  };

  const copy = async () => {
    const json = JSON.stringify(refresh(), null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setMessage('Результаты скопированы.');
    } catch {
      setManualCopy(json);
      setMessage('Скопируйте результаты из поля.');
    }
  };

  return <details className="voice-diagnostics" onToggle={(event) => { if (event.currentTarget.open) refresh(); }}>
    <summary>Диагностика голоса</summary>
    <div className="voice-diagnostics-actions">
      <button type="button" className="btn btn-chip" onClick={refresh}>Обновить</button>
      <button type="button" className="btn btn-chip" onClick={() => void copy()}>Копировать результаты</button>
    </div>
    <small>{data.profile} · Потоки Piper: {data.actualThreads ?? '—'} / {data.requestedThreads}</small>
    {latest && <small>Конец речи → финал: {latest.speechEndToFinalMs ?? '—'} мс ·
      {' '}До сигнала графа: {latest.speechEndToGraphMs ?? '—'} мс</small>}
    <small role="status">{message}</small>
    {manualCopy && <textarea aria-label="Результаты диагностики" readOnly value={manualCopy}
      rows={2} onFocus={(event) => event.currentTarget.select()} />}
  </details>;
}
