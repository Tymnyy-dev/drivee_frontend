import { useState } from 'react';
import { collectVoiceDiagnostics, shareableVoiceDiagnostics } from '../voice/voiceDiagnostics';
import { piperSpeechRates, type PiperSpeechRate } from '../voice/piperSpeechOutput';
import { useSimulator } from '../simulation/SimulatorProvider';

const snapshot = () => collectVoiceDiagnostics(performance.getEntriesByType('mark') as PerformanceMark[]);

export function VoiceDiagnostics() {
  const { speechRate, setSpeechRate, runSoundCheck, soundCheck, ttsProblem, isPlaying, shiftPhase, voiceActivity } = useSimulator();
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
    refresh();
    const json = JSON.stringify(shareableVoiceDiagnostics(performance.getEntriesByType('mark') as PerformanceMark[]), null, 2);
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
      <button type="button" className="btn btn-chip"
        disabled={isPlaying || shiftPhase === 'active' || soundCheck.busy || voiceActivity !== 'idle'}
        onClick={() => void runSoundCheck()}>Проверить звук</button>
      <button type="button" className="btn btn-chip" onClick={refresh}>Обновить</button>
      <button type="button" className="btn btn-chip" onClick={() => void copy()}>Копировать обезличенную диагностику</button>
      <label>Скорость речи{' '}
        <select value={speechRate} onChange={(event) => setSpeechRate(Number(event.target.value) as PiperSpeechRate)}>
          {piperSpeechRates.map(rate => <option key={rate} value={rate}>{rate === 1 ? '1.0' : rate}x</option>)}
        </select>
      </label>
    </div>
    <small>{data.profile} · Потоки Piper: {data.actualThreads ?? '—'} / {data.requestedThreads}</small>
    {latest && <small>Конец речи → финал: {latest.speechEndToFinalMs ?? '—'} мс ·
      {' '}До сигнала графа: {latest.speechEndToGraphMs ?? '—'} мс</small>}
    <small role="status">{message}</small>
    {soundCheck.message && <small role="status">{soundCheck.message}</small>}
    {ttsProblem && <small role="status">{ttsProblem}</small>}
    {manualCopy && <textarea aria-label="Результаты диагностики" readOnly value={manualCopy}
      rows={2} onFocus={(event) => event.currentTarget.select()} />}
  </details>;
}
