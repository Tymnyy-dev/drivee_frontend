import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Mic, Settings2 } from 'lucide-react';
import { getMockFilterReason } from '../assistant/mockAssistant';
import { formatVirtualTs } from '../core/time';
import { useSimulator } from '../simulation/SimulatorProvider';
import { canStartReplay } from '../replay/replayClient';
import { replayStatusLabels } from '../replay/replayProtocol';
import type { useServerReplay } from '../replay/useServerReplay';
import type { LoadedShiftDataset } from '../types/dataset';
import { BuddeeGuide } from './BuddeeGuide';
import { ShiftOnboarding } from './ShiftOnboarding';
import { BuddeeVoiceScreen } from './BuddeeVoiceScreen';

const wave = [10, 18, 26, 34, 46, 34, 26, 18, 56, 18, 24, 38, 52, 38, 24, 16, 10];

type PendingShift =
  | { source: 'csv'; dataset: LoadedShiftDataset; mode: 'mock' | 'ws' }
  | { source: 'replay'; selectionId: string; runId: string | null };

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

export function BuddeeScreen({ history, onBack, onSetup, onOpenFeed, replay, hasOrders }: {
  history: ReactNode;
  onBack: () => void;
  onSetup: () => void;
  onOpenFeed: () => void;
  replay: ReturnType<typeof useServerReplay>;
  hasOrders: boolean;
}) {
  const sim = useSimulator();
  const [showHistory, setShowHistory] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [voiceScreenOpen, setVoiceScreenOpen] = useState(false);
  const [pendingShift, setPendingShift] = useState<PendingShift | null>(null);
  const startRequest = useRef<PendingShift | null>(null);
  const started = sim.shiftPhase === 'active';
  const ended = sim.shiftPhase === 'ended';
  const listening = sim.isListening;
  const activeVoiceScreen = !replay && started && !showHistory && !showGuide;
  if (activeVoiceScreen && sim.voiceActivity !== 'idle' && !voiceScreenOpen) setVoiceScreenOpen(true);
  if (!started && voiceScreenOpen) setVoiceScreenOpen(false);
  const prepared = replay?.state?.prepared;
  const csvReady = Boolean(sim.dataset && sim.timeline && !sim.isLoading && !sim.isPlaying &&
    !started && !ended && (sim.assistantMode === 'mock' || sim.wsStatus === 'connected'));
  const startReady = replay ? canStartReplay(replay) : csvReady;
  const sameShift = pendingShift?.source === 'csv'
    ? !replay && pendingShift.dataset === sim.dataset && pendingShift.mode === sim.assistantMode
    : pendingShift?.source === 'replay' && pendingShift.selectionId === prepared?.id && pendingShift.runId === replay?.state?.runId;
  if (pendingShift && (!startReady || !sameShift)) setPendingShift(null);
  useLayoutEffect(() => {
    startRequest.current = pendingShift;
    return () => { startRequest.current = null; };
  }, [pendingShift]);

  function openOnboarding() {
    if (!startReady || startRequest.current) return;
    const next: PendingShift | null = replay
      ? prepared && replay.state ? { source: 'replay', selectionId: prepared.id, runId: replay.state.runId } : null
      : sim.dataset ? { source: 'csv', dataset: sim.dataset, mode: sim.assistantMode } : null;
    if (!next) return;
    startRequest.current = next;
    setPendingShift(next);
  }

  function closeOnboarding() {
    startRequest.current = null;
    setPendingShift(null);
  }

  function finishOnboarding() {
    if (!pendingShift || startRequest.current !== pendingShift || !startReady || !sameShift) return;
    closeOnboarding();
    if (replay) replay.start();
    else sim.play();
  }

  const subtitle = listening ? 'Голосовой помощник' : replay ? 'Серверный прогон' : ended ? 'Смена завершена'
    : !started ? 'Перед сменой' : 'На смене';

  if (showGuide) return <BuddeeGuide onClose={() => setShowGuide(false)} />;
  if (pendingShift) return <ShiftOnboarding microphoneAvailable={!replay} onContinue={finishOnboarding}
    onClose={closeOnboarding} onBackToOrders={() => { closeOnboarding(); onBack(); }} />;

  if (activeVoiceScreen && voiceScreenOpen) return <BuddeeVoiceScreen onBack={onBack} onOverview={() => {
    sim.leaveVoiceScreen();
    setVoiceScreenOpen(false);
  }} />;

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
        </> : ended ? <>
          <h2>Решений за смену</h2>
          <strong className="buddee-metric">{Object.keys(sim.decisionsByOrder).length}</strong>
          <button type="button" className="buddee-secondary" onClick={sim.exportLogCsv}>Скачать log.csv</button>
        </> : !started ? <>
          <h2>{sim.dataset ? `Смена №${sim.dataset.selectedShift.shift_id}` : 'Загрузите смену'}</h2>
          {sim.timeline && <strong className="buddee-metric">{formatVirtualTs(sim.timeline.startMs).slice(11, 16)}</strong>}
        </> : <>
          <h2>{hasOrders ? 'Заказы доступны' : 'Ожидаю заказы'}</h2>
          {sim.driverZone != null && <p>Текущая зона {sim.driverZone}</p>}
        </>}
      </div>
      <footer className="buddee-footer">
        {!replay && sim.voiceError && <p role="alert">{sim.voiceError}</p>}
        {!replay && !listening && sim.voiceControl.statusText && <p role="status">{sim.voiceControl.statusText}</p>}
        <button type="button" className="buddee-link" onClick={onBack}>К заказам</button>
        <button type="button" className="buddee-secondary" onClick={onOpenFeed}>Лента заказов</button>
        <button type="button" className="buddee-link" onClick={() => {
          sim.leaveVoiceScreen();
          setShowGuide(true);
        }}>Мини-гайд</button>
        {!replay && (listening || (started && !ended)) ? (
          <button type="button" className="buddee-primary" onClick={() => {
            if (started) setVoiceScreenOpen(true);
            void sim.toggleMicrophone();
          }}
            disabled={sim.voiceControl.disabled}>
            <Mic size={20} /> {sim.voiceControl.label}
          </button>
        ) : replay ? (
          <button type="button" className="buddee-primary" onClick={openOnboarding} disabled={!startReady}>
            {replay.starting ? 'Запускаем смену…' : 'Начать смену'}
          </button>
        ) : ended ? (
          <button type="button" className="buddee-primary" onClick={onBack}>Готово</button>
        ) : (
          <>
            {sim.dataset && sim.assistantMode === 'ws' && sim.wsStatus !== 'connected' &&
              <p role="status">Подключите Buddee в панели управления сменой.</p>}
            <button type="button" className="buddee-primary" onClick={sim.dataset ? openOnboarding : onSetup}
              disabled={Boolean(sim.dataset && !startReady)}>
              {sim.dataset ? 'Начать смену' : 'Открыть управление сменой'}
            </button>
          </>
        )}
      </footer>
    </>}
  </section>;
}
