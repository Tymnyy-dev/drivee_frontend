import { formatVirtualTs } from '../core/time';
import { useSimulator } from '../simulation/SimulatorProvider';
import type { AssistantMode } from '../hooks/useShiftSimulator';
import type { PlaybackSpeed } from '../types/simulator';
import type { WsConnectionStatus } from '../assistant/wsAssistantBridge';
import { DEFAULT_WS_URL } from '../assistant/wsConfig';
import type { RecognitionMode } from '../voice/hybridVoice';
import { setReplayToken, useReplayToken } from '../replay/replayToken';
import { VoiceDiagnostics } from '../components/VoiceDiagnostics';

const speeds: PlaybackSpeed[] = [1, 2, 5, 10];
const socketLabels: Record<WsConnectionStatus, string> = {
  disconnected: 'Отключено',
  connecting: 'Подключение',
  restoring: 'Отправка снимков смены',
  connected: 'Подключено',
  reconnecting: 'Соединение потеряно. Переподключение',
  error: 'Ошибка',
  'auth-error': 'Ошибка авторизации',
  'handshake-error': 'Подключение отклонено или недоступно',
};

export function SimulationControls({ serverReplay }: { serverReplay: boolean }) {
  const sim = useSimulator();
  const replayToken = useReplayToken();
  const { dataset, timeline } = sim;
  const socketRequested = ['connecting', 'restoring', 'connected', 'reconnecting'].includes(sim.wsStatus);
  const otherMode = new URL(window.location.href);
  if (serverReplay) otherMode.searchParams.set('replay', 'csv');
  else otherMode.searchParams.delete('replay');

  return (
    <div className="demo-control-stack">
      <section>
        <p>{serverReplay ? 'Серверный прогон' : sim.contest ? 'Конкурсный режим CSV · 1×' : 'Локальная CSV-демонстрация'}</p>
        {!serverReplay && !sim.contest && <a href="?replay=csv&semifinal=1">Открыть конкурсный режим</a>}
        {!serverReplay && sim.contest && !sim.isPlaying && <a href="?replay=csv">Открыть обычный CSV-режим</a>}
        <a href={otherMode.href}>{serverReplay ? 'Открыть CSV-демо' : 'Открыть серверный прогон'}</a>
      </section>
      {serverReplay && <section>
        <h2>Доступ к смене</h2>
        <label className="demo-field">
          Сервисный токен (только в памяти страницы)
          <input type="password" autoComplete="off" spellCheck={false} value={replayToken}
            onChange={({ currentTarget }) => setReplayToken(currentTarget.value)} />
        </label>
        <p>Нужен для команд «Начать смену» и «Закрыть смену».</p>
      </section>}
      {!serverReplay && <>
      <section>
        <h2>Смена</h2>
        <label className="demo-field">
          Файлы CSV
          <input type="file" multiple accept=".csv,text/csv" disabled={sim.isLoading || (sim.contest && sim.isPlaying)}
            onChange={({ currentTarget }) => {
              const next = Array.from(currentTarget.files ?? []);
              if (!next.length) return;
              void sim.loadFiles(next);
              currentTarget.value = '';
            }} />
        </label>
        <p>Для финальной смены выберите ленту, уведомления, заказы и zone_distances.csv.</p>
        <button className="btn" disabled={sim.isLoading || (sim.contest && sim.isPlaying)} onClick={() => void sim.loadSampleShift()}>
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
        {sim.endedEarly && <p>{sim.contest ? 'Прогон остановлен. Новый запуск начнётся с начала.' :
          'Смена завершена досрочно. Загрузите смену для нового запуска.'}</p>}
        <time className="demo-clock">{timeline ? formatVirtualTs(sim.currentMs).slice(11) : '—:—:—'}</time>
        <input className="demo-progress" type="range" aria-label="Перемотка смены"
          disabled={sim.contest || !timeline || sim.endedEarly} min={timeline?.startMs ?? 0} max={timeline?.endMs ?? 0} step="any"
          value={sim.currentMs} onChange={(event) => sim.seekTo(Number(event.target.value))} />
        {sim.contest ? <div className="demo-button-row">
          <button className="btn btn-primary" disabled={!timeline || sim.isLoading || sim.isPlaying} onClick={sim.play}>Старт</button>
          <button className="btn" disabled={!sim.isPlaying} onClick={sim.stopSemifinal}>Аварийная остановка</button>
        </div> : <>
        <div className="demo-button-row">
          <button className="btn btn-primary" disabled={!timeline || sim.endedEarly} onClick={sim.isPlaying ? sim.pause : sim.play}>
            {sim.isPlaying ? 'Пауза' : 'Старт'}
          </button>
          <button className="btn" disabled={!timeline || sim.endedEarly} onClick={() => {
            if (timeline) sim.seekTo(timeline.startMs);
          }}>В начало</button>
        </div>
        <div className="demo-button-row" aria-label="Скорость воспроизведения">
          {speeds.map((speed) => <button className="btn" key={speed} aria-pressed={sim.speed === speed}
            onClick={() => sim.setSpeed(speed)}>{speed}×</button>)}
        </div>
        </>}
      </section>
      </>}
      <section>
        <h2>Buddee</h2>
        <label className="demo-field">
          Режим
          <select value={sim.assistantMode} disabled={sim.contest && sim.isPlaying}
            onChange={(event) => sim.setAssistantMode(event.target.value as AssistantMode)}>
            <option value="mock">Локальный</option>
            <option value="ws">WebSocket</option>
          </select>
        </label>
        {!serverReplay && <label className="demo-field">
          Распознавание речи
          <select value={sim.recognitionMode} onChange={event => sim.setRecognitionMode(event.target.value as RecognitionMode)}>
            <option value="auto">Авто</option>
            <option value="whisper">Серверное распознавание</option>
            <option value="vosk">Vosk (локально)</option>
          </select>
        </label>}
        {sim.assistantMode === 'ws' && <>
          <p>{DEFAULT_WS_URL}</p>
          <label className="demo-field">Авторизация
            <select value={sim.wsAuthMode} disabled={sim.contest && sim.isPlaying}
              onChange={event => sim.setWsAuthMode(event.target.value === 'service' ? 'service' : 'driver')}>
              <option value="driver">Токен водителя</option>
              <option value="service">Сервисный токен</option>
            </select>
          </label>
          <label className="demo-field">{sim.wsAuthMode === 'service' ? 'ID серверного водителя' : 'ID водителя'}
            <input autoComplete="off" value={sim.wsCredentials.driverId} disabled={sim.contest && sim.isPlaying}
              placeholder={sim.wsAuthMode === 'service' && sim.csvDriverId != null ? `Из CSV: ${sim.csvDriverId}` : undefined}
              onChange={event => sim.editWsCredentials('driverId', event.target.value)} />
          </label>
          <label className="demo-field">{sim.wsAuthMode === 'service' ? 'SERVICE_TOKEN' : 'Токен водителя'}
            <input type="password" autoComplete="off" spellCheck={false} value={sim.wsCredentials.token} disabled={sim.contest && sim.isPlaying}
              onChange={event => sim.editWsCredentials('token', event.target.value)} />
          </label>
          <p role="status">WebSocket · {sim.wsConfigured ? socketLabels[sim.wsStatus] : 'Не настроено'}</p>
          <button className="btn" disabled={!sim.wsConfigured} onClick={socketRequested ? sim.disconnectWs : sim.connectWs}>
            {socketRequested ? 'Отключить' : 'Подключить'}
          </button>
          {sim.wsError && <p role="alert">{sim.wsError}</p>}
        </>}
        <label className="demo-field">Показ уведомления, сек
          <input type="number" min={2} max={30} value={sim.ttlSeconds} disabled={sim.contest}
            onChange={(event) => sim.setTtlSeconds(Math.max(2, Math.min(30, Number(event.target.value) || 6)))} />
        </label>
      </section>
      {!serverReplay && <VoiceDiagnostics />}
      {sim.contest && <label className="demo-field">Название команды
        <input value={sim.teamName} onChange={event => sim.setTeamName(event.target.value)} />
      </label>}
      <button className="btn" disabled={!sim.canExportLog} onClick={sim.exportLogCsv}>Скачать log.csv ({sim.logEntries.length})</button>
      {sim.contest && <button className="btn" disabled={!sim.canExportLog} onClick={sim.exportExcelLog}>Скачать копию для Excel</button>}
    </div>
  );
}
