import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, CircleAlert, Mic, Settings2 } from 'lucide-react';
import { getMockFilterReason } from '../assistant/mockAssistant';
import { formatVirtualTs } from '../core/time';
import { useSimulator } from '../simulation/SimulatorProvider';
import { canStartReplay } from '../replay/replayClient';
import { exportReplayLog, useReplayLogCount } from '../replay/replayLog';
import { replayStatusLabels } from '../replay/replayProtocol';
import type { useServerReplay } from '../replay/useServerReplay';
import type { ReplayVoice } from '../replayVoice/useReplayVoice';
import type { LoadedShiftDataset } from '../types/dataset';
import { BuddeeGuide } from './BuddeeGuide';
import { ShiftOnboarding } from './ShiftOnboarding';
import { BuddeeVoiceScreen } from './BuddeeVoiceScreen';
import { BuddeeDirectionScreen } from './BuddeeDirectionScreen';
import { CsvShiftSummary, ReplayShiftSummary, ShiftEndControl, ShiftEndDialog } from './BuddeeShiftEnd';

const wave = [10, 18, 26, 34, 46, 34, 26, 18, 56, 18, 24, 38, 52, 38, 24, 16, 10];
const onboardingKey = 'buddee.onboarding.completed.v1';
let onboardingCompletedInMemory = false;

function hasCompletedOnboarding() {
  if (onboardingCompletedInMemory) return true;
  try {
    return window.localStorage.getItem(onboardingKey) === 'true';
  } catch {
    return false;
  }
}

function completeOnboarding() {
  try {
    window.localStorage.setItem(onboardingKey, 'true');
  } catch {
    onboardingCompletedInMemory = true;
  }
}

type PendingShift =
  | { source: 'csv'; dataset: LoadedShiftDataset; mode: 'mock' | 'ws' }
  | { source: 'replay'; selectionId: string; runId: string | null };

function getConnectionNotice(sim: ReturnType<typeof useSimulator>, replay: ReturnType<typeof useServerReplay>) {
  if (replay) {
    if (replay.connection === 'connected') return null;
    return replay.connection === 'connecting'
      ? { title: 'Подключаемся', description: 'Ожидаем соединения с сервером прогона.' }
      : { title: 'Нет связи', description: 'Восстанавливаем связь с сервером прогона.' };
  }
  if (sim.assistantMode !== 'ws' || sim.wsStatus === 'connected') return null;
  switch (sim.wsStatus) {
    case 'connecting': return { title: 'Подключаемся', description: 'Ожидаем соединения с Buddee.' };
    case 'restoring':
    case 'reconnecting': return { title: 'Нет связи', description: 'Восстанавливаем подключение к Buddee.' };
    case 'auth-error': return { title: 'Ошибка авторизации', description: 'Проверьте данные подключения в настройках.' };
    case 'handshake-error': return { title: 'Ошибка подключения', description: 'Не удалось установить соединение с Buddee.' };
    default: return sim.wsConfigured
      ? { title: 'Нет связи', description: 'Подключитесь к Buddee, чтобы продолжить.' }
      : { title: 'Настройте подключение', description: 'Укажите данные подключения Buddee в настройках.' };
  }
}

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

/** Downloads the voice dialogue of the server replay as the contest log.csv. */
function ReplayLogDownload() {
  const count = useReplayLogCount();
  if (!count) return null;
  return <button type="button" className="buddee-secondary" onClick={() => exportReplayLog()}>
    Скачать log.csv ({count})
  </button>;
}

export function BuddeeScreen({ history, onBack, onSetup, onOpenFeed, replay, replayVoice = null, hasOrders }: {
  history: ReactNode;
  onBack: () => void;
  onSetup: () => void;
  onOpenFeed: () => void;
  replay: ReturnType<typeof useServerReplay>;
  replayVoice?: ReplayVoice | null;
  hasOrders: boolean;
}) {
  const sim = useSimulator();
  const [showHistory, setShowHistory] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showDirection, setShowDirection] = useState(false);
  const [showManualOnboarding, setShowManualOnboarding] = useState(false);
  const [voiceScreenOpen, setVoiceScreenOpen] = useState(false);
  const [pendingShift, setPendingShift] = useState<PendingShift | null>(null);
  const [endTarget, setEndTarget] = useState<LoadedShiftDataset | null>(null);
  const [confirmReplayEnd, setConfirmReplayEnd] = useState(false);
  const startRequest = useRef<PendingShift | null>(null);
  const startIssued = useRef(false);
  const started = sim.shiftPhase === 'active';
  const ended = sim.shiftPhase === 'ended';
  const canShowDirection = !replay && started;
  if (showDirection && !canShowDirection) setShowDirection(false);
  const canEndShift = !replay && !sim.contest && started && sim.assistantMode === 'mock';
  const confirmingEnd = canEndShift && endTarget !== null && endTarget === sim.dataset;
  if (endTarget && !confirmingEnd) setEndTarget(null);
  const listening = sim.isListening;
  const connection = getConnectionNotice(sim, replay);
  const voiceDisconnected = !replay && connection !== null;
  const activeVoiceScreen = !replay && started && !showHistory && !showGuide && !showDirection && !showManualOnboarding && !voiceDisconnected;
  if (activeVoiceScreen && sim.voiceActivity !== 'idle' && !voiceScreenOpen) setVoiceScreenOpen(true);
  if (!started && voiceScreenOpen) setVoiceScreenOpen(false);
  const prepared = replay?.state?.prepared;
  const csvReady = Boolean(sim.dataset && sim.timeline && !sim.isLoading && !sim.isPlaying &&
    !started && !ended && (sim.assistantMode === 'mock' || sim.wsStatus === 'connected'));
  const replayVoiceText = !replayVoice ? 'Голосовые команды недоступны в историческом прогоне.'
    : replayVoice.error ? replayVoice.error
    : replayVoice.status === 'off' ? 'Голос выключен.' : replayVoice.status === 'loading' ? 'Готовим распознавание…'
    : replayVoice.status === 'recording' ? 'Слушаю запрос…' : replayVoice.status === 'recognizing' ? 'Распознаю…'
    : replayVoice.status === 'speaking' ? 'Озвучиваю ответ…'
    : `Скажите «выбери заказ N», затем «прими», «ставь N» или «скрой».${replayVoice.heard ? ' ' + replayVoice.heard : ''}`;
  const startReady = replay ? canStartReplay(replay) : csvReady;
  const sameShift = pendingShift?.source === 'csv'
    ? !replay && pendingShift.dataset === sim.dataset && pendingShift.mode === sim.assistantMode
    : pendingShift?.source === 'replay' && pendingShift.selectionId === prepared?.id && pendingShift.runId === replay?.state?.runId;
  if (pendingShift && (!startReady || !sameShift)) setPendingShift(null);
  useLayoutEffect(() => {
    startRequest.current = pendingShift;
    return () => { startRequest.current = null; };
  }, [pendingShift]);
  useLayoutEffect(() => {
    if (!voiceDisconnected || !voiceScreenOpen) return;
    sim.leaveVoiceScreen();
    setVoiceScreenOpen(false);
  }, [voiceDisconnected, voiceScreenOpen, sim.leaveVoiceScreen]);

  function launchShift() {
    if (!startReady || startIssued.current) return;
    startIssued.current = true;
    try {
      if (replay) replay.start();
      else sim.play();
    } finally {
      queueMicrotask(() => { startIssued.current = false; });
    }
  }

  function requestShift() {
    if (!startReady || startRequest.current) return;
    if (hasCompletedOnboarding()) {
      launchShift();
      return;
    }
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
    completeOnboarding();
    launchShift();
  }

  function openGuide() {
    sim.leaveVoiceScreen();
    setShowGuide(true);
  }

  function openManualOnboarding() {
    sim.leaveVoiceScreen();
    setShowManualOnboarding(true);
  }

  const learningLinks = <>
    <button type="button" className="buddee-link" onClick={openGuide}>Мини-гайд</button>
    <button type="button" className="buddee-link" onClick={openManualOnboarding}>Знакомство с Buddee</button>
  </>;
  const startButton = <button type="button" className="buddee-primary" onClick={requestShift}
    disabled={!startReady}>{replay?.starting ? 'Запускаем смену…' : 'Начать смену'}</button>;
  const requestEndShift = canEndShift ? () => setEndTarget(sim.dataset) : undefined;
  const endDialog = confirmingEnd && <ShiftEndDialog onDismiss={() => setEndTarget(null)} onConfirm={() => {
    setEndTarget(null);
    sim.endMockShift();
  }} />;

  const subtitle = listening ? 'Голосовой помощник' : replay ? 'Серверный прогон' : ended ? 'Смена завершена'
    : !started ? 'Перед сменой' : 'На смене';

  if (showGuide) return <BuddeeGuide onClose={() => setShowGuide(false)} />;
  if (showManualOnboarding) return <ShiftOnboarding manual microphoneAvailable={!replay}
    onContinue={() => { completeOnboarding(); setShowManualOnboarding(false); }}
    onClose={() => setShowManualOnboarding(false)} onBackToOrders={() => setShowManualOnboarding(false)} />;
  if (pendingShift) return <ShiftOnboarding microphoneAvailable={!replay} onContinue={finishOnboarding}
    onClose={closeOnboarding} onBackToOrders={() => { closeOnboarding(); onBack(); }} />;
  if (showDirection && canShowDirection) {
    return <BuddeeDirectionScreen driverZone={sim.driverZone} onBack={() => setShowDirection(false)} />;
  }

  if (!showHistory && !replay && ended) {
    return <CsvShiftSummary onDone={onBack} onSetup={onSetup} onHistory={() => setShowHistory(true)} />;
  }
  if (!showHistory && replay?.connection === 'connected' && replay.state?.status === 'done') {
    return <ReplayShiftSummary sequence={replay.sequence} start={prepared && startButton}
      onDone={onBack} onFeed={onOpenFeed} onSetup={onSetup} />;
  }

  if (!showHistory && (connection || (replay ? !replay.state?.runId : !started && !ended))) {
    const canConnect = !replay && sim.wsConfigured &&
      (sim.wsStatus === 'disconnected' || sim.wsStatus === 'error' || sim.wsStatus === 'handshake-error');
    return <section className={`buddee-screen buddee-entry${connection ? ' buddee-entry-offline' : ''}`} aria-label="Buddee">
      <div className="buddee-toolbar">
        <BuddeeHeader subtitle={connection && (started || replay?.state?.runId) ? subtitle : 'Перед сменой'} />
        <button type="button" className="buddee-icon" aria-label="Диалог и настройки" onClick={() => setShowHistory(true)}>
          <Settings2 size={20} />
        </button>
      </div>
      {connection ? <div className="buddee-body buddee-connection">
        <CircleAlert size={48} aria-hidden="true" />
        <h2 role="status">{connection.title}</h2>
        <p>{connection.description}</p>
        {(replay ? replay.error : sim.wsError) && <p className="buddee-connection-detail" role="alert">{replay ? replay.error : sim.wsError}</p>}
      </div> : <div className="buddee-body buddee-entry-body">
        <h2>{replay ? prepared ? `Выбрана смена №${prepared.shiftId}` : 'Серверная смена'
          : sim.dataset ? `Смена №${sim.dataset.selectedShift.shift_id}` : 'Загрузите смену'}</h2>
        {prepared && <p>Водитель №{prepared.driverId} · {prepared.start.replace('T', ' ')}</p>}
        {!replay && sim.timeline && <p>Начало по данным смены · {formatVirtualTs(sim.timeline.startMs).slice(11, 16)}</p>}
        <p role="status">{replay
          ? prepared ? replayStatusLabels[replay.state?.status ?? 'waiting'] : 'Подготовьте смену в панели симулятора.'
          : sim.isLoading ? 'Загружаем смену…' : startReady ? 'Всё готово к запуску' : 'Выберите датасет в панели симулятора.'}</p>
        {replay ? <><p>{replayVoiceText}</p><ReplayLogDownload /></>
          : <p className="buddee-entry-forecast">Прогноз спроса недоступен</p>}
        {replay?.error && <p role="alert">{replay.error}</p>}
      </div>}
      <footer className="buddee-footer buddee-entry-actions">
        <div className="buddee-entry-links">
          <button type="button" className="buddee-link" onClick={onBack}>К заказам</button>
          <button type="button" className="buddee-link" onClick={onOpenFeed}>Лента заказов</button>
          {learningLinks}
        </div>
        {connection && canConnect && <button type="button" className="buddee-secondary" onClick={sim.connectWs}>Подключиться</button>}
        {connection && !replay && !canConnect && <button type="button" className="buddee-secondary" onClick={onSetup}>Открыть настройки</button>}
        {!connection && !replay && !sim.dataset
          ? <button type="button" className="buddee-primary" onClick={onSetup}>Открыть управление сменой</button>
          : (replay || !started && !ended) && startButton}
      </footer>
    </section>;
  }

  if (activeVoiceScreen && voiceScreenOpen) return <>
    <BuddeeVoiceScreen onBack={onBack} onEndShift={requestEndShift} onOverview={() => {
      sim.leaveVoiceScreen();
      setVoiceScreenOpen(false);
    }} />
    {endDialog}
  </>;

  return <><section className="buddee-screen" aria-label="Buddee">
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
          <p>{replayVoiceText}</p>
          <ReplayLogDownload />
          {replay.connection === 'connected' && (replay.state?.status === 'running' || replay.state?.status === 'paused') &&
            <button type="button" className="buddee-secondary buddee-end-trigger" disabled={replay.starting}
              onClick={() => setConfirmReplayEnd(true)}>Закрыть смену</button>}
        </> : <>
          <h2>{hasOrders ? 'Заказы доступны' : 'Ожидаю заказы'}</h2>
          {sim.driverZone != null && <p>Текущая зона {sim.driverZone}</p>}
          {started && <ShiftEndControl onRequest={requestEndShift} />}
        </>}
      </div>
      <footer className="buddee-footer">
        {!replay && sim.voiceError && <p role="alert">{sim.voiceError}</p>}
        {!replay && sim.ttsProblem && <p role="status">{sim.ttsProblem}</p>}
        {!replay && !listening && sim.voiceControl.statusText && <p role="status">{sim.voiceControl.statusText}</p>}
        <button type="button" className="buddee-link" onClick={onBack}>К заказам</button>
        <button type="button" className="buddee-secondary" onClick={onOpenFeed}>Лента заказов</button>
        {canShowDirection && <button type="button" className="buddee-link" onClick={() => {
          sim.leaveVoiceScreen();
          setShowDirection(true);
        }}>Куда поехать</button>}
        {learningLinks}
        {!replay && (listening || (started && !ended)) ? (
          <button type="button" className="buddee-primary" onClick={() => {
            if (started) setVoiceScreenOpen(true);
            void sim.toggleMicrophone();
          }}
            disabled={sim.voiceControl.disabled}>
            <Mic size={20} /> {sim.voiceControl.label}
          </button>
        ) : replay ? (
          <>
            {replayVoice && <button type="button" className="buddee-secondary" onClick={replayVoice.toggle}
              disabled={replayVoice.blocked !== null && replayVoice.status === 'off'} title={replayVoice.blocked ?? undefined}>
              <Mic size={20} /> {replayVoice.status === 'off' ? 'Включить голос' : 'Выключить голос'}
            </button>}
            {startButton}
          </>
        ) : (
          <button type="button" className="buddee-primary" onClick={onBack}>Готово</button>
        )}
      </footer>
    </>}
  </section>{endDialog}
  {confirmReplayEnd && replay && <ShiftEndDialog onDismiss={() => setConfirmReplayEnd(false)}
    onConfirm={() => { setConfirmReplayEnd(false); replay.end(); }} />}</>;
}
