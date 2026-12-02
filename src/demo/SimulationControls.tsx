import { formatVirtualTs } from '../core/time';
import { useSimulator } from '../simulation/SimulatorProvider';
import type { AssistantMode } from '../hooks/useShiftSimulator';
import type { PlaybackSpeed } from '../types/simulator';
import type { WsConnectionStatus } from '../assistant/wsAssistantBridge';

const speeds: PlaybackSpeed[] = [1, 2, 5, 10];
const socketLabels: Record<WsConnectionStatus, string> = {
  disconnected: 'Отключено',
  connecting: 'Подключение',
  restoring: 'Отправка снимков смены',
  connected: 'Подключено',
  reconnecting: 'Переподключение',
  error: 'Ошибка',
};

export function SimulationControls() {
  const sim = useSimulator();
  const { dataset, timeline } = sim;
  const socketRequested = sim.wsStatus !== 'disconnected' && sim.wsStatus !== 'error';

  return (
    <div className="demo-control-stack">
      <section>
        <h2>Смена</h2>
        <label className="demo-field">
          Файлы CSV
          <input type="file" multiple accept=".csv,text/csv" disabled={sim.isLoading}
            onChange={({ currentTarget }) => {
              const next = Array.from(currentTarget.files ?? []);
              if (!next.length) return;
              void sim.loadFiles(next);
              currentTarget.value = '';
            }} />
        </label>
        <button className="btn" disabled={sim.isLoading} onClick={() => void sim.loadSampleShift()}>
          Открыть демо-смену
        </button>
        {sim.isLoading && <p role="status">Загрузка смены…</p>}
        {sim.loadError && <p role="alert">{sim.loadError}</p>}
        {dataset?.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
        {dataset && <p>Смена #{dataset.selectedShift.shift_id} · Водитель #{dataset.selectedShift.driver_id}</p>}
        {dataset && dataset.shifts.length > 1 && sim.loadedFiles.length > 0 && (
          <label className="demo-field">
            Выбор смены
            <select value={dataset.selectedShift.shift_id} disabled={sim.isLoading}
              onChange={(event) => void sim.loadFiles(sim.loadedFiles, Number(event.target.value))}>
              {dataset.shifts.map((shift) => <option key={shift.shift_id} value={shift.shift_id}>#{shift.shift_id}</option>)}
            </select>
          </label>
        )}
      </section>
      <section>
        <h2>Воспроизведение</h2>
        <time className="demo-clock">{timeline ? formatVirtualTs(sim.currentMs).slice(11) : '—:—:—'}</time>
        <input className="demo-progress" type="range" aria-label="Перемотка смены"
          disabled={!timeline} min={timeline?.startMs ?? 0} max={timeline?.endMs ?? 0} step="any"
          value={sim.currentMs} onChange={(event) => sim.seekTo(Number(event.target.value))} />
        <div className="demo-button-row">
          <button className="btn btn-primary" disabled={!timeline} onClick={sim.isPlaying ? sim.pause : sim.play}>
            {sim.isPlaying ? 'Пауза' : 'Старт'}
          </button>
          <button className="btn" disabled={!timeline} onClick={() => {
            if (timeline) sim.seekTo(timeline.startMs);
          }}>В начало</button>
        </div>
        <div className="demo-button-row" aria-label="Скорость воспроизведения">
          {speeds.map((speed) => <button className="btn" key={speed} aria-pressed={sim.speed === speed}
            onClick={() => sim.setSpeed(speed)}>{speed}×</button>)}
        </div>
      </section>
      <section>
        <h2>Buddee</h2>
        <label className="demo-field">
          Режим
          <select value={sim.assistantMode} onChange={(event) => sim.setAssistantMode(event.target.value as AssistantMode)}>
            <option value="mock">Локальный</option>
            <option value="ws">WebSocket</option>
          </select>
        </label>
        {sim.assistantMode === 'ws' && <>
          <label className="demo-field">Адрес WebSocket
            <input value={sim.wsUrl} onChange={(event) => sim.setWsUrl(event.target.value)} />
          </label>
          <p role="status">WebSocket · {socketLabels[sim.wsStatus]}</p>
          <button className="btn" onClick={socketRequested ? sim.disconnectWs : sim.connectWs}>
            {socketRequested ? 'Отключить' : 'Подключить'}
          </button>
          {sim.wsError && <p role="alert">{sim.wsError}</p>}
        </>}
        <label className="demo-field">Показ уведомления, сек
          <input type="number" min={2} max={30} value={sim.ttlSeconds}
            onChange={(event) => sim.setTtlSeconds(Math.max(2, Math.min(30, Number(event.target.value) || 6)))} />
        </label>
      </section>
      <button className="btn" onClick={sim.exportLogCsv}>Скачать log.csv ({sim.logEntries.length})</button>
    </div>
  );
}
