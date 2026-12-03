/// <reference types="vite/client" />
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MockAssistant } from '../assistant/mockAssistant';
import { resolveDriverCommand } from '../assistant/commandResolver';
import { validateDriverCredentials, validateServiceCredentials, type DriverCredentials, type WsAuthMode } from '../assistant/wsConfig';
import { WsAssistantBridge, type WsConnectionStatus } from '../assistant/wsAssistantBridge';
import { loadCsvFilesFromFileList, loadSampleShiftDataset } from '../core/csvLoader';
import { mergeDriverState, type DriverState } from '../core/driverState';
import { contestLogFilename, contestSpeechRows, downloadLogCsv, spokenOrderIds } from '../core/logger';
import { formatRealTs, formatVirtualTs } from '../core/time';
import { buildTimeline, diffOrderIds, enrichOrder, initialSnapshot, notificationOrder,
  semifinalNotificationTtlSeconds, type SemifinalWindow } from '../core/timeline';
import type { LoadedShiftDataset } from '../types/dataset';
import type {
  ActiveNotification,
  AssistantApi,
  AssistantBusEvent,
  DriverDecision,
  LogEntry,
  PlaybackSpeed,
  SkippedOrderItem,
  TimelineEvent,
  TranscriptItem,
} from '../types/simulator';
import type { DriverFilters, OrderSnapshot } from '../types/ws';
import { PiperSpeechOutput, piperSpeechRates, type PiperSpeechRate } from '../voice/piperSpeechOutput';
import { checkPiperSound } from '../voice/piperSoundCheck';
import { spokenOrderAnnouncement } from '../voice/orderAnnouncement';
import type { VoiceTiming } from '../voice/voiceInput';
import { VoicePlaybackQueue } from '../voice/voicePlaybackQueue';
import { resolveVoiceOrderTarget, type PresentedOrder, type VoiceOrderContext } from '../voice/voiceOrderContext';
import { maySpeakReply } from '../voice/voiceReplyPolicy';
import { VoskVoiceInput, type VoskVoiceState } from '../voice/voskVoiceInput';
import { WhisperAudioSession, type WhisperAudioState } from '../voice/whisperAudioSession';
import { selectRecognitionEngine, VoiceTurnOwner, whisperTranscriptEntry,
  type RecognitionMode, type VoiceActivity, type VoiceControl } from '../voice/hybridVoice';

export type AssistantMode = 'mock' | 'ws';

function configuredEconomics(): unknown {
  const value = import.meta.env.VITE_BUDDEE_ECONOMICS;
  return value ? JSON.parse(value) : undefined;
}

const DEFAULT_FILTERS: DriverFilters = {
  min_price: null,
  max_pickup_m: null,
  excluded_zones: [],
};

const ttsSkipMessages: Record<string, string> = {
  'sound-disabled': 'Звук помощника выключен.',
  passenger: 'Озвучка отключена в режиме пассажира.',
  'server-speak-disabled': 'Сервер указал показать этот ответ текстом.',
  'piper-not-ready': 'Piper не готов. Проверьте звук в диагностике.',
  'stale-command': 'Ответ относится к предыдущей команде.',
  'piper-error': 'Ошибка воспроизведения Piper.',
  recording: 'Рекомендация пропущена во время записи микрофона.',
  'recording-start': 'Озвучка прервана при включении микрофона.',
  'expired-or-replaced': 'Озвучка отменена: заказ или ответ больше не актуален.',
  'stale-before-queue': 'Ответ больше не актуален.',
  'stale-before-synthesis': 'Ответ больше не актуален.',
  'stale-during-playback-preparation': 'Ответ устарел при подготовке звука.',
  'replaced-in-queue': 'Ожидающий ответ заменён более новым.',
  'higher-priority': 'Озвучка прервана более срочным сообщением.',
};

export function useShiftSimulator(semifinal?: SemifinalWindow) {
  const contest = semifinal !== undefined;
  const [dataset, setDataset] = useState<LoadedShiftDataset | null>(null);
  const [loadedFiles, setLoadedFiles] = useState<File[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const [isPlaying, renderPlaying] = useState(false);
  const [shiftPhase, renderShiftPhase] = useState<'ready' | 'active' | 'ended'>('ready');
  const [completedShift, setCompletedShift] = useState<{ mode: AssistantMode; endedEarly: boolean } | null>(null);
  const [speed, setPlaybackSpeed] = useState<PlaybackSpeed>(1);
  const [runId, setRunId] = useState(0);
  const [currentMs, setCurrentMs] = useState(0);
  const [ttlSeconds, setTtlSeconds] = useState(6);

  const [driverZone, setDriverZone] = useState<number | null>(null);
  const [radiusM, setRadiusM] = useState<number | null>(0);
  const [recommendations, setRecommendations] = useState<Record<number, number | null>>({});
  const [feedOrders, setFeedOrders] = useState<OrderSnapshot[]>([]);
  const [hasFeedSnapshot, setHasFeedSnapshot] = useState(false);
  const [bidConfirmation, setBidConfirmation] = useState<{ commandId: string; orderId: number; amount: number } | null>(null);
  const [activeNotification, renderNotification] = useState<ActiveNotification | null>(null);

  const [driverState, setDriverState] = useState<DriverState>({
    filters: DEFAULT_FILTERS, passenger_in_car: true,
  });
  const { filters, passenger_in_car: passengerInCar } = driverState;
  const [soundEnabled, renderSoundEnabled] = useState(true);

  const [skippedOrders, setSkippedOrders] = useState<SkippedOrderItem[]>([]);
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [contestLog, setContestLog] = useState<LogEntry[]>([]);
  const [teamName, setTeamName] = useState('');
  const contestLogGeneration = useRef(0);
  const [simulationEvents, setSimulationEvents] = useState<AssistantBusEvent[]>([]);
  const [decisionsByOrder, renderDecisions] = useState<Record<number, DriverDecision>>({});

  const [assistantMode, setAssistantMode] = useState<AssistantMode>('mock');
  const [wsCredentials, setWsCredentials] = useState<DriverCredentials>({ token: '', driverId: '' });
  const [wsAuthMode, setWsAuthMode] = useState<WsAuthMode>('driver');
  const explicitActorId = wsCredentials.driverId;
  const csvDriverId = dataset?.selectedShift.driver_id;
  const resolvedWsCredentials = wsAuthMode === 'service'
    ? validateServiceCredentials(wsCredentials, csvDriverId) : validateDriverCredentials(wsCredentials);
  const restoreWsContext = useRef(false);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [wsError, setWsError] = useState<string | null>(null);

  const [isListening, setIsListening] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoskVoiceState>('idle');
  const [interimSpeech, setInterimSpeech] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [ttsProblem, setTtsProblem] = useState<string | null>(null);
  const [soundCheck, setSoundCheck] = useState<{ busy: boolean; message: string }>({ busy: false, message: '' });
  const soundCheckActive = useRef(false);
  const [voskNoSpeech, setVoskNoSpeech] = useState(false);
  const [playingReply, setPlayingReply] = useState<{ id: string; text: string } | null>(null);
  const [recognitionMode, setRecognitionModeState] = useState<RecognitionMode>('auto');
  const [whisperState, setWhisperState] = useState<WhisperAudioState | null>(null);
  const whisperFallbackRef = useRef(false);
  const whisperSessionRef = useRef<WhisperAudioSession | null>(null);
  const voiceTurns = useRef(new VoiceTurnOwner()).current;

  const timeline = useMemo(() => (dataset ? buildTimeline(dataset, semifinal) : null), [dataset, semifinal]);

  const mockAssistantRef = useRef<MockAssistant>(new MockAssistant());
  const wsBridgeRef = useRef<WsAssistantBridge | null>(null);
  const speechOutRef = useRef<PiperSpeechOutput | null>(null);
  const [speechRate, setSpeechRateState] = useState<PiperSpeechRate>(1);
  const speechRatesRef = useRef<{ reply: PiperSpeechRate; notification: PiperSpeechRate }>({ reply: 1, notification: 1 });
  const setSpeechRate = useCallback((rate: PiperSpeechRate) => {
    if (!piperSpeechRates.includes(rate)) return;
    speechRatesRef.current = { reply: rate, notification: rate };
    setSpeechRateState(rate);
  }, []);
  const speechQueue = useRef(new VoicePlaybackQueue()).current;
  const voiceGenerationRef = useRef(0);
  const voiceSessionSeqRef = useRef(0);
  const voiceContextRef = useRef<VoiceOrderContext | null>(null);
  const heardOrderRef = useRef<PresentedOrder | null>(null);
  const speakingOrderRef = useRef<PresentedOrder | null>(null);
  const piperReadyRef = useRef(false);
  const voicePreparationRef = useRef<Promise<void> | null>(null);
  const piperPreparationRef = useRef<Promise<void> | null>(null);
  const activeVoiceCommandRef = useRef<string | null>(null);
  const capturedCommandRef = useRef<string | null>(null);
  const voiceInputRef = useRef<VoskVoiceInput | null>(null);
  const voiceCommandRef = useRef<(text: string, realTs: string, orderId?: number, timing?: VoiceTiming) => void>(() => {});

  const nextEventIdxRef = useRef(0);
  const prevOrderIdsRef = useRef<number[]>([]);
  const lastAnnouncedOrderIdRef = useRef<number | null>(null);
  const eventSeqRef = useRef(1);
  const currentMsRef = useRef(0);
  const activeNotifRef = useRef<ActiveNotification | null>(null);
  const notificationSequence = useRef(0);
  const driverStateRef = useRef(driverState);
  const decisionsRef = useRef(decisionsByOrder);
  const soundEnabledRef = useRef(true);
  const ttlSecondsRef = useRef(6);
  const ordersByIdRef = useRef<Map<number, OrderSnapshot>>(new Map());
  const datasetRef = useRef<LoadedShiftDataset | null>(null);
  const assistantModeRef = useRef<AssistantMode>('mock');
  const playingRef = useRef(false);
  const runStartedAt = useRef(0);
  const initialContestFilters = useRef<DriverFilters | null>(null);
  const shiftPhaseRef = useRef(shiftPhase);
  const endedEarlyRef = useRef(false);
  const speedRef = useRef<PlaybackSpeed>(1);

  ttlSecondsRef.current = contest ? semifinalNotificationTtlSeconds : ttlSeconds;
  speedRef.current = speed;

  const nextEventId = useCallback((prefix = 'evt') => {
    const id = `${prefix}_${eventSeqRef.current}`;
    eventSeqRef.current += 1;
    return id;
  }, []);

  const cancelSpeech = useCallback((reason = 'cancelled') => {
    activeVoiceCommandRef.current = null;
    capturedCommandRef.current = null;
    setPlayingReply(null);
    speechQueue.cancel(reason);
    speechOutRef.current?.cancel();
  }, [speechQueue]);

  const resetVoiceContext = useCallback(() => {
    setVoskNoSpeech(false);
    const whisper = whisperSessionRef.current;
    const resultPending = whisper?.state.phase === 'waiting-transcript' || whisper?.state.phase === 'unconfirmed';
    whisperSessionRef.current = null;
    voiceTurns.clear();
    whisper?.dispose();
    setWhisperState(previous => resultPending
      ? { phase: 'unconfirmed', message: 'Результат команды не подтверждён.' }
      : previous?.phase === 'unconfirmed' ? previous : null);
    voiceGenerationRef.current++;
    voiceContextRef.current = null;
    voiceInputRef.current?.cancel();
    heardOrderRef.current = null;
    speakingOrderRef.current = null;
    speechQueue.cancel('context-reset');
    speechQueue.setRecording(false);
  }, [speechQueue, voiceTurns]);

  const setSoundEnabled = useCallback((update: boolean | ((enabled: boolean) => boolean)) => {
    const enabled = typeof update === 'function' ? update(soundEnabledRef.current) : update;
    if (soundEnabledRef.current !== enabled) {
      performance.mark('buddee.voice.sound-changed', { detail: { soundEnabled: enabled } });
    }
    soundEnabledRef.current = enabled;
    if (!enabled) cancelSpeech('sound-disabled');
    else setTtsProblem((prev) => prev === ttsSkipMessages['sound-disabled'] ? null : prev);
    renderSoundEnabled(enabled);
  }, [cancelSpeech]);

  const setIsPlaying = useCallback((playing: boolean) => {
    playingRef.current = playing;
    renderPlaying(playing);
  }, []);

  const setShiftPhase = useCallback((phase: typeof shiftPhase) => {
    shiftPhaseRef.current = phase;
    renderShiftPhase(phase);
  }, []);

  const setActiveNotification = useCallback((notification: ActiveNotification | null) => {
    const presented = notification ? { ...notification, presentationId: ++notificationSequence.current } : null;
    activeNotifRef.current = presented;
    renderNotification(presented);
    speechQueue.refresh();
  }, [speechQueue]);

  const setDecisions = useCallback((decisions: Record<number, DriverDecision>) => {
    decisionsRef.current = decisions;
    renderDecisions(decisions);
  }, []);

  const applyDriverState = useCallback((patch: Parameters<typeof mergeDriverState>[1]) => {
    const previous = driverStateRef.current;
    const next = mergeDriverState(previous, patch);
    if (next !== previous) {
      driverStateRef.current = next;
      setDriverState(next);
      if (previous.passenger_in_car !== next.passenger_in_car) {
        performance.mark('buddee.voice.passenger-changed', { detail: { passengerInCar: next.passenger_in_car } });
      }
      if (!previous.passenger_in_car && next.passenger_in_car) cancelSpeech('passenger');
      else if (previous.passenger_in_car && !next.passenger_in_car) {
        setTtsProblem((prev) => prev === ttsSkipMessages.passenger ? null : prev);
      }
    }
    return next;
  }, [cancelSpeech]);

  const appendTranscriptAndLog = useCallback((entry: LogEntry, fromVoice = false) => {
    setTranscript((prev) => [
      ...prev,
      {
        id: `${entry.real_ts}_${Math.random().toString(36).slice(2, 7)}`,
        ts: entry.ts,
        real_ts: entry.real_ts,
        speaker: entry.speaker,
        action: entry.action,
        order_id: entry.order_id,
        bid: entry.bid,
        text: entry.text,
        ...(fromVoice ? { source: 'voice' as const } : {}),
      },
    ]);
  }, []);

  const spokenRows = useCallback((phrase: Parameters<typeof contestSpeechRows>[0], orderIds: readonly number[], at: number) => {
    if (!contest || !timeline || shiftPhaseRef.current !== 'active' || at < runStartedAt.current) return [];
    const virtualMs = Math.min(timeline.endMs, timeline.startMs + at - runStartedAt.current);
    return contestSpeechRows(phrase, orderIds.filter(id => ordersByIdRef.current.has(id)), virtualMs, at);
  }, [contest, timeline]);

  const preparePiper = useCallback(() => {
    if (piperPreparationRef.current) return piperPreparationRef.current;
    const piper = speechOutRef.current ??= new PiperSpeechOutput();
    const pending = Promise.all([piper.unlock(), Promise.resolve().then(() => piper.prepare())]).then(([, info]) => {
      if (speechOutRef.current !== piper) return;
      piperReadyRef.current = true;
      performance.mark('buddee.voice.prepared', { detail: info });
    }).catch(() => {
      if (speechOutRef.current === piper) {
        piperReadyRef.current = false;
        setVoiceError(previous => previous ?? 'Piper недоступен. Текстовые ответы остаются в диалоге.');
      }
    }).finally(() => {
      if (piperPreparationRef.current === pending) piperPreparationRef.current = null;
    });
    piperPreparationRef.current = pending;
    return pending;
  }, []);

  const runSoundCheck = useCallback(async () => {
    if (playingRef.current || shiftPhaseRef.current === 'active' || voiceTurns.current || soundCheckActive.current) return;
    soundCheckActive.current = true;
    setSoundCheck({ busy: true, message: 'Проверка аудиовыхода и ресурсов Piper…' });
    const piper = speechOutRef.current ??= new PiperSpeechOutput();
    try {
      await checkPiperSound(piper);
      piperReadyRef.current = true;
      setSoundCheck({ busy: false, message: 'Цифровой сигнал зарегистрирован, фраза завершена. Проверьте, была ли она слышна.' });
    } catch (error) {
      piperReadyRef.current = false;
      setSoundCheck({ busy: false, message: error instanceof Error ? error.message : 'Ошибка проверки звука.' });
    } finally {
      soundCheckActive.current = false;
    }
  }, [voiceTurns]);

  const createAssistantApi = useCallback((): AssistantApi => {
    return {
      onBidConfirmed: setBidConfirmation,
      say: (input) => {
        const ts = input.ts ?? formatVirtualTs(currentMsRef.current);
        const orderId = input.order_id ?? null;
        const bid = input.bid ?? null;
        if (input.action === 'recommend' && orderId != null) {
          setRecommendations((previous) => ({ ...previous, [orderId]: bid }));
        }
        if (orderId != null && (input.action === 'announce' || input.action === 'recommend')) {
          lastAnnouncedOrderIdRef.current = orderId;
        }

        const commandId = input.replyToEventId;
        const replyId = nextEventId('reply');
        const orderAnnouncement = input.action === 'announce' || input.action === 'recommend';
        const notificationId = input.notificationId ?? (orderAnnouncement && commandId?.startsWith('notif_') ? commandId : undefined);
        const driverReply = commandId?.startsWith('drv_');
        performance.mark('buddee.voice.reply-received', { detail: {
          commandId, replyId, source: assistantModeRef.current, notification: Boolean(notificationId),
          passengerInCar: driverStateRef.current.passenger_in_car,
          soundEnabled: soundEnabledRef.current,
          speak: input.speak,
        } });
        appendTranscriptAndLog({
          ts, speaker: 'assistant', order_id: orderId, action: input.action, bid,
          text: input.text, real_ts: formatRealTs(),
        });
        const canSpeak = () => maySpeakReply(true, input.speak, soundEnabledRef.current,
          driverStateRef.current.passenger_in_car, commandId, activeVoiceCommandRef.current);
        const piper = speechOutRef.current;
        const knownOrder = orderId == null ? undefined : ordersByIdRef.current.get(orderId);
        const conciseOrder = orderAnnouncement && !driverReply && knownOrder
          ? spokenOrderAnnouncement(knownOrder, input.action === 'recommend', bid) : undefined;
        const spokenText = conciseOrder ?? input.spokenText ?? input.text;
        const journalGeneration = contestLogGeneration.current;
        let spoken: LogEntry[] | undefined;
        const observeSpeech = (at: number) => {
          if (spoken !== undefined || journalGeneration !== contestLogGeneration.current) return;
          const saysBid = bid != null && Number.isSafeInteger(bid) && bid > 0 &&
            new RegExp(`(?:^|[^\\d])${bid}(?!\\d)\\s*(?:₽|руб)`, 'i').test(spokenText) &&
            /став|предлож|бери/i.test(spokenText);
          spoken = spokenRows({
            speaker: 'assistant', action: input.action, bid: saysBid ? bid : null, text: spokenText,
          }, input.orderIds ?? [...(orderId == null ? [] : [orderId]), ...spokenOrderIds(spokenText)], at);
        };
        const onOutputComplete = contest ? () => {
          if (!spoken?.length || journalGeneration !== contestLogGeneration.current) return;
          const rows = spoken;
          spoken = [];
          setContestLog(previous => [...previous, ...rows]);
        } : undefined;
        let skipReported = false;
        const onSkip = (reason: string) => {
          if (skipReported) return;
          skipReported = true;
          performance.mark('buddee.voice.playback-skipped', {
            detail: {
              commandId, replyId, notificationId, reason,
              passengerInCar: driverStateRef.current.passenger_in_car,
              soundEnabled: soundEnabledRef.current,
              speak: input.speak,
            },
          });
          if (ttsSkipMessages[reason]) setTtsProblem(ttsSkipMessages[reason]);
        };
        if (!canSpeak() || !piper || (!piperReadyRef.current && !piperPreparationRef.current)) {
          onSkip(!soundEnabledRef.current ? 'sound-disabled'
            : driverStateRef.current.passenger_in_car ? 'passenger'
              : input.speak === false ? 'server-speak-disabled'
                : !piper || !piperReadyRef.current ? 'piper-not-ready' : 'stale-command');
          return;
        }
        const onPlaybackChange = commandId ? (playing: boolean) => {
          if (playing && !canSpeak()) return;
          setPlayingReply(previous => playing ? { id: replyId, text: input.text }
            : previous?.id === replyId ? null : previous);
        } : undefined;
        const trackPresentation = assistantModeRef.current !== 'ws' || voiceTurns.current?.engine === 'whisper';
        const outputText = conciseOrder ?? (trackPresentation || contest ? spokenText : input.text);
        const notification = notificationId && activeNotifRef.current?.eventId === notificationId
          ? activeNotifRef.current : null;
        const generation = voiceGenerationRef.current;
        const rate = speechRatesRef.current[input.notificationId ? 'notification' : 'reply'];
        const presenting = trackPresentation && orderId != null && (input.action === 'recommend' || input.action === 'announce')
          ? { orderId, notificationId: input.notificationId } : null;
        const isCurrent = () => canSpeak() && generation === voiceGenerationRef.current &&
          (!notificationId || Boolean(notification && activeNotifRef.current === notification &&
            currentMsRef.current < notification.expiresAtMs)) &&
          Boolean(driverReply || notificationId || !orderAnnouncement || orderId == null || prevOrderIdsRef.current.includes(orderId));
        speechQueue.enqueue({
          priority: notificationId ? 'notification' : orderAnnouncement && !driverReply ? 'recommendation' : commandId ? 'reply' : 'recommendation',
          onWait: () => performance.mark('buddee.voice.playback-waiting-mic', { detail: { replyId } }),
          isCurrent, stop: () => {
            if (speakingOrderRef.current === presenting) speakingOrderRef.current = null;
            piper.cancel();
          }, onSkip,
          play: async (stillCurrent) => {
            try {
              if (piperPreparationRef.current) await piperPreparationRef.current;
              if (!stillCurrent()) return;
              if (!piperReadyRef.current) { onSkip('piper-not-ready'); return; }
              await piper.speak(outputText, {
                commandId, replyId, rate, waitForEnd: true, isCurrent: stillCurrent, onPlaybackChange,
                onOutputComplete,
                onOutputStart: (at) => {
                  setTtsProblem(null);
                  if (contest) observeSpeech(at);
                  if (presenting) {
                    heardOrderRef.current = presenting;
                    speakingOrderRef.current = presenting;
                  }
                  if (notification) performance.mark('buddee.voice.notification-output', { detail: {
                    replyId, notificationId: notification.eventId, orderId, receivedAt: notification.receivedAt, speechRate: rate,
                    virtualReceivedAt: notification.sentTsMs, ttlRemainingMs: notification.expiresAtMs - currentMsRef.current,
                  } });
                },
              });
            } catch (error) {
              onSkip('piper-error');
              setTtsProblem(error instanceof Error ? `Piper: ${error.message}` : ttsSkipMessages['piper-error']);
            } finally {
              if (speakingOrderRef.current === presenting) speakingOrderRef.current = null;
            }
          },
        });
      },
      log: (entry) => {
        appendTranscriptAndLog(entry);
      },
      markSkipped: (items, ts) => {
        if (items.length === 0) return;
        const virtualTs = ts ?? formatVirtualTs(currentMsRef.current);
        setSkippedOrders((prev) => {
          const nextMap = new Map<number, SkippedOrderItem>();
          for (const existing of prev) {
            nextMap.set(existing.order_id, existing);
          }
          for (const item of items) {
            nextMap.set(item.order_id, {
              order_id: item.order_id,
              reason: item.reason,
              ts: virtualTs,
              order: ordersByIdRef.current.get(item.order_id),
            });
          }
          return Array.from(nextMap.values()).slice(-60);
        });
      },
      syncState: (patch) => {
        performance.mark('buddee.voice.state-synced', {
          detail: { passengerInCar: patch.passenger_in_car, hasFilters: Boolean(patch.filters) },
        });
        applyDriverState(patch);
        const decision = patch.driver_decision;
        if (!decision || (!contest && assistantModeRef.current === 'ws' && decision.decision !== 'skip')) return;

        const previous = decisionsRef.current[decision.order_id];
        if (previous?.decision !== decision.decision || previous.bid !== decision.bid) {
          setDecisions({
            ...decisionsRef.current,
            [decision.order_id]: { ...decision, ts: formatVirtualTs(currentMsRef.current) },
          });
        }
        if (!contest && activeNotifRef.current?.order_id === decision.order_id) setActiveNotification(null);
      },
      recordDriverTranscript: (input) => {
        appendTranscriptAndLog({
          ts: input.ts,
          speaker: 'driver',
          order_id: input.order_id ?? null,
          action: 'command',
          bid: input.bid ?? null,
          text: input.text,
          real_ts: input.real_ts,
        });
      },
    };
  }, [appendTranscriptAndLog, applyDriverState, contest, nextEventId, setActiveNotification, setDecisions, speechQueue, spokenRows, voiceTurns]);

  const assistantApiRef = useRef<AssistantApi>(createAssistantApi());
  assistantApiRef.current = createAssistantApi();

  useEffect(() => {
    let economics: unknown;
    try {
      economics = configuredEconomics();
    } catch {
      setWsError('VITE_BUDDEE_ECONOMICS должен содержать JSON.');
    }
    const bridge = new WsAssistantBridge((status, detail) => {
      setWsStatus(status);
      setWsError(detail ?? null);
      if (status !== 'connected' && assistantModeRef.current === 'ws') {
        if (!contest) setIsPlaying(false);
        cancelSpeech('connection-lost');
        if (voiceTurns.current?.engine === 'vosk') resetVoiceContext();
      }
    }, setWsError, economics, contest);
    wsBridgeRef.current = bridge;

    return () => {
      wsBridgeRef.current = null;
      bridge.disconnect();
      cancelSpeech();
      resetVoiceContext();
      speechOutRef.current?.dispose();
      speechOutRef.current = null;
      piperReadyRef.current = false;
      voicePreparationRef.current = null;
      piperPreparationRef.current = null;
      voiceInputRef.current?.dispose();
      voiceInputRef.current = null;
    };
  }, [cancelSpeech, contest, resetVoiceContext, setIsPlaying, voiceTurns]);

  const dispatchToAssistant = useCallback((event: AssistantBusEvent) => {
    if (event.type === 'shift_start') {
      if (!event.silentRestore) resetVoiceContext();
      setCompletedShift(null);
      setShiftPhase('active');
    }
    if (event.type === 'shift_end') {
      setShiftPhase('ended');
      setActiveNotification(null);
      if (!contest) setFeedOrders([]);
      setRecommendations({});
      lastAnnouncedOrderIdRef.current = null;
      cancelSpeech();
      resetVoiceContext();
    }
    if (event.type !== 'driver_utterance') {
      setSimulationEvents((entries) => [...entries, event]);
    }
    if (assistantModeRef.current === 'ws') {
      return wsBridgeRef.current?.onEvent(event, assistantApiRef.current);
    } else {
      const api = assistantApiRef.current;
      mockAssistantRef.current.onEvent(event, event.type === 'driver_utterance' ? {
        ...api,
        setSoundEnabled,
        say: (input) => api.say({ ...input, replyToEventId: event.event_id }),
      } : api);
      return true;
    }
  }, [cancelSpeech, contest, resetVoiceContext, setActiveNotification, setShiftPhase, setSoundEnabled]);

  const finishShift = useCallback((atMs: number) => {
    if (shiftPhaseRef.current === 'ended') return;
    setIsPlaying(false);
    setCompletedShift({ mode: assistantModeRef.current, endedEarly: endedEarlyRef.current });
    dispatchToAssistant({ type: 'shift_end', event_id: nextEventId('end'), ts: formatVirtualTs(atMs) });
  }, [dispatchToAssistant, nextEventId, setIsPlaying]);

  const endMockShift = useCallback(() => {
    if (contest || assistantModeRef.current !== 'mock' || shiftPhaseRef.current !== 'active') return;
    endedEarlyRef.current = true;
    finishShift(currentMsRef.current);
  }, [contest, finishShift]);

  const stopSemifinal = useCallback(() => {
    if (!contest || !playingRef.current) return;
    endedEarlyRef.current = true;
    finishShift(currentMsRef.current);
  }, [contest, finishShift]);

  const dismissNotification = useCallback((expected?: ActiveNotification, atMs = currentMsRef.current) => {
    if (contest) return;
    const current = activeNotifRef.current;
    if (!current || (expected && current !== expected)) return;
    setActiveNotification(null);
    dispatchToAssistant({ type: 'notification_expired', event_id: nextEventId('exp'),
      ts: formatVirtualTs(atMs), order_id: current.order_id });
  }, [contest, dispatchToAssistant, nextEventId, setActiveNotification]);

  const isNotificationCurrent = useCallback((notification: ActiveNotification) =>
    activeNotifRef.current === notification && currentMsRef.current < notification.expiresAtMs, []);

  const applyTimelineEvent = useCallback(
    (event: TimelineEvent, currentDs: LoadedShiftDataset, notifyAssistant: boolean) => {
      if (event.kind === 'shift_start') {
        setDriverZone(event.driverZone);
        if (notifyAssistant) {
          dispatchToAssistant({
            type: 'shift_start',
            event_id: event.id,
            ts: formatVirtualTs(event.tsMs),
            shift_id: currentDs.selectedShift.shift_id,
            driver_id: currentDs.selectedShift.driver_id,
            driver_zone: event.driverZone,
            passenger_in_car: driverStateRef.current.passenger_in_car,
            filters: driverStateRef.current.filters,
          });
        }
        return;
      }

      if (event.kind === 'feed_update') {
        const snap = event.snapshot;
        const orders: OrderSnapshot[] = snap.order_ids.map((id, idx) => {
          const pickupM = snap.pickup_m[idx] ?? null;
          const enriched = {
            ...enrichOrder(id, pickupM, currentDs.ordersById, snap.ts),
            pickup_duration_s: snap.pickup_duration_s?.[idx],
          };
          ordersByIdRef.current.set(id, enriched);
          return enriched;
        });

        const { added, removed } = diffOrderIds(prevOrderIdsRef.current, snap.order_ids);
        prevOrderIdsRef.current = snap.order_ids;
        const notified = activeNotifRef.current;
        if (notifyAssistant && notified && removed.includes(notified.order_id)) dismissNotification(notified, event.tsMs);
        speechQueue.refresh();

        setDriverZone(snap.driver_zone);
        setRadiusM(snap.radius_m);
        setFeedOrders(orders);
        setHasFeedSnapshot(true);

        if (notifyAssistant) {
          dispatchToAssistant({
            type: 'feed_update',
            event_id: event.id,
            ts: formatVirtualTs(event.tsMs),
            driver_zone: snap.driver_zone,
            radius_m: snap.radius_m,
            orders,
            added_order_ids: added,
            removed_order_ids: removed,
          });
          if (assistantModeRef.current === 'ws' && !wsBridgeRef.current?.isConnected()) return orders;
          for (const addedId of added) {
            const ord = orders.find((o) => o.order_id === addedId);
            if (ord) {
              dispatchToAssistant({
                type: 'order_added',
                event_id: nextEventId('add'),
                ts: formatVirtualTs(event.tsMs),
                order: ord,
              });
            }
          }
          for (const removedId of removed) {
            dispatchToAssistant({
              type: 'order_removed',
              event_id: nextEventId('rem'),
              ts: formatVirtualTs(event.tsMs),
              order_id: removedId,
            });
          }
        }
        return orders;
      }

      if (event.kind === 'notification') {
        const n = event.notification;
        if (!contest && assistantModeRef.current === 'ws' && decisionsRef.current[n.order_id]?.decision === 'skip') return;
        const enriched = notificationOrder(n, currentDs);
        ordersByIdRef.current.set(n.order_id, enriched);

        const ttl = ttlSecondsRef.current;
        const notifState: ActiveNotification = {
          eventId: event.id,
          receivedAt: Date.now(),
          order_id: n.order_id,
          driver_zone: n.driver_zone,
          price: n.price,
          pickup_m: n.pickup_m,
          wave: n.wave,
          sentTs: n.sent_ts,
          sentTsMs: event.tsMs,
          expiresAtMs: event.tsMs + ttl * 1000,
          ttlSeconds: ttl,
          order: enriched.created_ts || n.pickup_duration_s != null ? enriched : null,
        };
        setActiveNotification(notifState);
        performance.mark('buddee.voice.notification-received', {
          detail: { notificationId: event.id, orderId: n.order_id, receivedAt: notifState.receivedAt,
            virtualReceivedAt: event.tsMs, expiresAt: notifState.expiresAtMs },
        });

        if (notifyAssistant) {
          dispatchToAssistant({
            type: 'notification',
            event_id: event.id,
            ts: formatVirtualTs(event.tsMs),
            order_id: n.order_id,
            driver_zone: n.driver_zone,
            price: n.price,
            pickup_m: n.pickup_m,
            wave: n.wave,
            ttl_s: ttl,
            order: notifState.order,
          });
        }
      }
    },
    [contest, dispatchToAssistant, dismissNotification, nextEventId, setActiveNotification, speechQueue]
  );

  const initSimulatorFromDataset = useCallback((loaded: LoadedShiftDataset) => {
    const tl = buildTimeline(loaded, semifinal);
    const csvActorChanged = wsAuthMode === 'service' && !explicitActorId.trim() &&
      datasetRef.current?.selectedShift.driver_id !== loaded.selectedShift.driver_id;
    datasetRef.current = loaded;
    initialContestFilters.current = null;
    cancelSpeech();
    resetVoiceContext();
    voiceInputRef.current?.cancel();
    mockAssistantRef.current.reset();
    wsBridgeRef.current?.onEvent({
      type: 'shift_end', event_id: nextEventId('replace'), ts: formatVirtualTs(currentMsRef.current),
    }, assistantApiRef.current);
    if (csvActorChanged) wsBridgeRef.current?.discardDriverSession();
    else wsBridgeRef.current?.reset();

    setDataset(loaded);
    endedEarlyRef.current = false;
    setCompletedShift(null);
    setShiftPhase('ready');
    setIsPlaying(false);
    setCurrentMs(tl.startMs);
    currentMsRef.current = tl.startMs;

    nextEventIdxRef.current = 0;
    prevOrderIdsRef.current = [];
    lastAnnouncedOrderIdRef.current = null;
    ordersByIdRef.current.clear();

    const initial = initialSnapshot(loaded, contest ? formatVirtualTs(tl.startMs) : undefined);
    setDriverZone(initial?.driver_zone ?? null);
    setRadiusM(initial?.radius_m ?? (loaded.observedWindow ? null : 0));
    setFeedOrders([]);
    setHasFeedSnapshot(false);
    setActiveNotification(null);
    setSkippedOrders([]);
    setTranscript([]);
    contestLogGeneration.current++;
    setContestLog([]);
    setSimulationEvents([]);
    setRecommendations({});
    setDecisions({});
    setBidConfirmation(null);
    setLoadError(null);
  }, [cancelSpeech, contest, explicitActorId, nextEventId, resetVoiceContext, semifinal, setActiveNotification,
    setDecisions, setIsPlaying, setShiftPhase, wsAuthMode]);

  const loadFiles = useCallback(
    async (files: FileList | File[], shiftId?: number) => {
      if (contest && playingRef.current) return;
      mockAssistantRef.current.clearClarification();
      setIsLoading(true);
      setLoadError(null);
      try {
        const selectedFiles = Array.from(files);
        const loaded = await loadCsvFilesFromFileList(selectedFiles, shiftId);
        initSimulatorFromDataset(loaded);
        setLoadedFiles(selectedFiles);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить CSV');
      } finally {
        setIsLoading(false);
      }
    },
    [contest, initSimulatorFromDataset]
  );

  const loadSampleShift = useCallback(async () => {
    if (contest && playingRef.current) return;
    mockAssistantRef.current.clearClarification();
    setIsLoading(true);
    setLoadError(null);
    try {
      const loaded = await loadSampleShiftDataset();
      setLoadedFiles([]);
      initSimulatorFromDataset(loaded);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить демо-смену');
    } finally {
      setIsLoading(false);
    }
  }, [contest, initSimulatorFromDataset]);

  // Playback tick loop: processes every intermediate event monotonically at 1x..10x
  useEffect(() => {
    if (!isPlaying || !timeline || !dataset) return;

    let lastRealMs = performance.now();
    const timerId = window.setInterval(() => {
      if (!playingRef.current || datasetRef.current !== dataset) return;
      if (!contest && assistantModeRef.current === 'ws' && !wsBridgeRef.current?.isConnected()) return;

      const nowReal = performance.now();
      const deltaReal = nowReal - lastRealMs;
      lastRealMs = nowReal;

      const targetMs = Math.min(
        timeline.endMs,
        contest ? timeline.startMs + (nowReal - runStartedAt.current)
          : currentMsRef.current + deltaReal * speedRef.current
      );

      // Process events strictly in sorted order up to targetMs
      while (nextEventIdxRef.current < timeline.events.length) {
        const ev = timeline.events[nextEventIdxRef.current];
        if (ev.tsMs > targetMs) break;

        // Check if an active notification expired before this event
        const curNotif = activeNotifRef.current;
        if (curNotif && ev.tsMs >= curNotif.expiresAtMs) {
          if (contest) currentMsRef.current = curNotif.expiresAtMs;
          setActiveNotification(null);
          dispatchToAssistant({
            type: 'notification_expired',
            event_id: nextEventId('exp'),
            ts: formatVirtualTs(curNotif.expiresAtMs),
            order_id: curNotif.order_id,
          });
          if (!playingRef.current) {
            currentMsRef.current = curNotif.expiresAtMs;
            setCurrentMs(curNotif.expiresAtMs);
            return;
          }
        }

        nextEventIdxRef.current += 1;
        if (contest) currentMsRef.current = ev.tsMs;
        applyTimelineEvent(ev, dataset, true);
        if (!playingRef.current) {
          currentMsRef.current = ev.tsMs;
          setCurrentMs(ev.tsMs);
          return;
        }
      }

      // Check expiration at targetMs
      const curNotif = activeNotifRef.current;
      if (curNotif && targetMs >= curNotif.expiresAtMs) {
        if (contest) currentMsRef.current = curNotif.expiresAtMs;
        setActiveNotification(null);
        dispatchToAssistant({
          type: 'notification_expired',
          event_id: nextEventId('exp'),
          ts: formatVirtualTs(curNotif.expiresAtMs),
          order_id: curNotif.order_id,
        });
        if (!playingRef.current) {
          currentMsRef.current = curNotif.expiresAtMs;
          setCurrentMs(curNotif.expiresAtMs);
          return;
        }
      }

      currentMsRef.current = targetMs;
      setCurrentMs(targetMs);

      if (targetMs >= timeline.endMs) {
        finishShift(targetMs);
      }
    }, 80);

    return () => window.clearInterval(timerId);
  }, [isPlaying, timeline, dataset, applyTimelineEvent, contest, dispatchToAssistant, finishShift, nextEventId, setActiveNotification]);

  const play = useCallback(() => {
    if (soundCheckActive.current) return;
    if (!timeline || !dataset || (!contest && endedEarlyRef.current) ||
        (contest && (playingRef.current || isLoading))) return;
    if (assistantModeRef.current === 'ws' && !wsBridgeRef.current?.isConnected()) {
      setWsError('Подключитесь к Buddee перед запуском смены.');
      return;
    }
    preparePiper();

    if (contest || currentMsRef.current >= timeline.endMs) {
      // Restart from beginning if at the end
      nextEventIdxRef.current = 0;
      prevOrderIdsRef.current = [];
      ordersByIdRef.current.clear();
      setFeedOrders([]);
      setHasFeedSnapshot(false);
      setActiveNotification(null);
      setRecommendations({});
      setDecisions({});
      if (contest) {
        endedEarlyRef.current = false;
        setBidConfirmation(null);
        mockAssistantRef.current.reset();
        initialContestFilters.current ??= driverStateRef.current.filters;
        applyDriverState({ filters: initialContestFilters.current });
        setRunId(id => id + 1);
      }
      setSkippedOrders([]);
      setTranscript([]);
      contestLogGeneration.current++;
      setContestLog([]);
      setSimulationEvents([]);
      lastAnnouncedOrderIdRef.current = null;
      setCurrentMs(timeline.startMs);
      currentMsRef.current = timeline.startMs;
    }

    runStartedAt.current = performance.now();
    setIsPlaying(true);
    // Flush any events at exact current timestamp immediately on Play
    while (playingRef.current && nextEventIdxRef.current < timeline.events.length) {
      const ev = timeline.events[nextEventIdxRef.current];
      if (ev.tsMs > currentMsRef.current) break;
      nextEventIdxRef.current += 1;
      applyTimelineEvent(ev, dataset, true);
    }
    if (contest) setWhisperState(null);

  }, [timeline, dataset, applyDriverState, applyTimelineEvent, contest, isLoading, preparePiper, setActiveNotification, setDecisions, setIsPlaying]);

  const pause = useCallback(() => {
    if (!contest) setIsPlaying(false);
  }, [contest, setIsPlaying]);

  const setSpeed = useCallback((value: PlaybackSpeed) => {
    if (!contest) setPlaybackSpeed(value);
  }, [contest]);

  const seekTo = useCallback(
    (targetMs: number) => {
      if (contest || !timeline || !dataset || endedEarlyRef.current) return;
      mockAssistantRef.current.clearClarification();
      const clamped = Math.max(timeline.startMs, Math.min(timeline.endMs, targetMs));
      if (clamped === timeline.endMs && currentMsRef.current === clamped) return;

      cancelSpeech();
      resetVoiceContext();
      voiceInputRef.current?.cancel();

      prevOrderIdsRef.current = [];
      ordersByIdRef.current.clear();
      setFeedOrders([]);
      setHasFeedSnapshot(false);
      setActiveNotification(null);
      setSkippedOrders([]);

      let idx = 0;
      let latestNotif: ActiveNotification | null = null;
      let latestFeed: { snapshot: Extract<TimelineEvent, { kind: 'feed_update' }>['snapshot']; orders: OrderSnapshot[] } | undefined;
      while (idx < timeline.events.length && timeline.events[idx].tsMs <= clamped) {
        const ev = timeline.events[idx];
        if (ev.kind === 'notification') {
          const ttl = ttlSecondsRef.current;
          const expiresAtMs = ev.tsMs + ttl * 1000;
          if (clamped < expiresAtMs) {
            const n = ev.notification;
            const enriched = notificationOrder(n, dataset);
            ordersByIdRef.current.set(n.order_id, enriched);
            latestNotif = {
              eventId: ev.id,
              receivedAt: Date.now(),
              order_id: n.order_id,
              driver_zone: n.driver_zone,
              price: n.price,
              pickup_m: n.pickup_m,
              wave: n.wave,
              sentTs: n.sent_ts,
              sentTsMs: ev.tsMs,
              expiresAtMs,
              ttlSeconds: ttl,
              order: enriched.created_ts || n.pickup_duration_s != null ? enriched : null,
            };
          } else {
            latestNotif = null;
          }
        } else {
          const orders = applyTimelineEvent(ev, dataset, false);
          if (ev.kind === 'feed_update' && orders) {
            const notifiedId = latestNotif?.order_id;
            if (latestFeed?.orders.some(order => order.order_id === notifiedId) &&
              !orders.some(order => order.order_id === notifiedId)) latestNotif = null;
            latestFeed = { snapshot: ev.snapshot, orders };
          }
        }
        idx += 1;
      }

      setActiveNotification(latestNotif);
      setRecommendations({});
      setDecisions({});
      lastAnnouncedOrderIdRef.current = null;
      nextEventIdxRef.current = idx;
      currentMsRef.current = clamped;
      setCurrentMs(clamped);

      if (clamped === timeline.endMs) {
        finishShift(clamped);
        return;
      }

      // Re-sync assistant state at seek target without replaying historical alerts
      dispatchToAssistant({
        type: 'shift_start',
        silentRestore: true,
        event_id: nextEventId('seek_init'),
        ts: formatVirtualTs(clamped),
        shift_id: dataset.selectedShift.shift_id,
        driver_id: dataset.selectedShift.driver_id,
        driver_zone: latestFeed ? latestFeed.snapshot.driver_zone : initialSnapshot(dataset)?.driver_zone ?? null,
        passenger_in_car: driverStateRef.current.passenger_in_car,
        filters: driverStateRef.current.filters,
      });
      if (assistantModeRef.current === 'ws') {
        if (latestFeed) {
          const { snapshot, orders } = latestFeed;
          dispatchToAssistant({
            type: 'feed_update', event_id: nextEventId('seek_feed'), ts: formatVirtualTs(clamped),
            driver_zone: snapshot.driver_zone, radius_m: snapshot.radius_m,
            orders,
            added_order_ids: snapshot.order_ids, removed_order_ids: [],
          });
        }
        if (latestNotif) {
          const { order_id, driver_zone, price, pickup_m, wave, ttlSeconds, order } = latestNotif;
          dispatchToAssistant({
            type: 'notification', event_id: nextEventId('seek_notif'), ts: formatVirtualTs(latestNotif.sentTsMs),
            order_id, driver_zone, price, pickup_m, wave, ttl_s: ttlSeconds, order,
          });
        }
      } else {
        const notificationOrder = latestNotif && {
          ...(latestNotif.order ?? enrichOrder(latestNotif.order_id, latestNotif.pickup_m, dataset.ordersById, latestNotif.sentTs)),
          passenger_price: latestNotif.price,
        };
        mockAssistantRef.current.restoreOrders(latestFeed?.orders ?? [], notificationOrder);
      }
    },
    [timeline, dataset, applyTimelineEvent, cancelSpeech, contest, dispatchToAssistant, finishShift, nextEventId, resetVoiceContext,
      setActiveNotification, setDecisions]
  );

  const sendDriverText = useCallback(
    (rawText: string, explicitRealTs?: string, orderId?: number, timing?: VoiceTiming) => {
      const text = assistantModeRef.current === 'ws' ? rawText : rawText.trim();
      if (!text.trim() || !datasetRef.current || shiftPhaseRef.current === 'ended' ||
          (contest && (shiftPhaseRef.current !== 'active' || (orderId != null && decisionsRef.current[orderId])))) return;
      if (timing && assistantModeRef.current === 'ws' && !wsBridgeRef.current?.hasCommandContext()) return;
      const isMockVoice = Boolean(timing && assistantModeRef.current === 'mock');
      const context = isMockVoice ? voiceContextRef.current : null;
      if (isMockVoice && (!context || context.generation !== voiceGenerationRef.current)) return;
      // A finalized voice turn already stopped playback when capture began.
      // Keep the current proactive jobs for the bounded queue after capture.
      if (!context && !timing) cancelSpeech('new-command');
      const commandId = nextEventId('drv');
      activeVoiceCommandRef.current = commandId;
      capturedCommandRef.current = timing ? commandId : null;
      const finalNotification = activeNotifRef.current;
      const voiceTarget = context && resolveVoiceOrderTarget(context, voiceGenerationRef.current, (target) => {
        if (decisionsRef.current[target.orderId]) return false;
        if (target.notificationId) {
          return finalNotification?.eventId === target.notificationId &&
            finalNotification.order_id === target.orderId && currentMsRef.current < finalNotification.expiresAtMs;
        }
        return prevOrderIdsRef.current.includes(target.orderId);
      });
      if (context) performance.mark('buddee.voice.order-context', { detail: {
        commandId, start: context, final: {
          virtualNow: currentMsRef.current, notificationId: finalNotification?.eventId,
          orderId: finalNotification?.order_id, lastHeardOrder: heardOrderRef.current,
        }, target: voiceTarget,
      } });
      if (timing?.speechEnd !== undefined) {
        performance.mark('buddee.voice.speech-end-estimated', { startTime: timing.speechEnd, detail: { commandId } });
      }
      if (timing?.manualStop !== undefined) {
        performance.mark('buddee.voice.manual-stop', { startTime: timing.manualStop, detail: { commandId } });
      }
      if (timing) performance.mark('buddee.voice.vosk-final', { startTime: timing.final, detail: { commandId } });

      const ts = formatVirtualTs(currentMsRef.current);
      const realTs = explicitRealTs ?? formatRealTs();

      appendTranscriptAndLog({
        ts,
        speaker: 'driver',
        order_id: context ? voiceTarget?.orderId ?? null
          : orderId ?? activeNotifRef.current?.order_id ?? lastAnnouncedOrderIdRef.current ?? null,
        action: 'command',
        bid: null,
        text,
        real_ts: realTs,
      }, Boolean(timing));
      if (contest && timing?.speechEnd !== undefined) {
        const resolved = resolveDriverCommand(rawText);
        const intent = resolved.status === 'resolved' ? resolved.intent : null;
        const hasOrder = intent && ['bid', 'accept', 'skip'].includes(intent.kind);
        const target = hasOrder ? voiceTarget?.orderId ?? orderId : undefined;
        const rows = spokenRows({ speaker: 'driver', action: 'command', text: rawText,
          bid: intent?.kind === 'bid' ? intent.value : null },
        [...(target == null ? [] : [target]), ...spokenOrderIds(rawText)], timing.speechEnd);
        if (rows.length) setContestLog(previous => [...previous, ...rows]);
      }

      performance.mark('buddee.voice.command-dispatch', { detail: { commandId } });
      const sent = dispatchToAssistant({
        type: 'driver_utterance',
        event_id: commandId,
        ts,
        real_ts: realTs,
        text,
        order_id: orderId,
        ...(voiceTarget ? { voiceTarget } : {}),
        active_notification_order_id: activeNotifRef.current?.order_id ?? null,
        last_announced_order_id: lastAnnouncedOrderIdRef.current,
      });
      return { commandId, sent: sent === true };
    },
    [appendTranscriptAndLog, cancelSpeech, contest, dispatchToAssistant, nextEventId, spokenRows]
  );

  const updateDriverSettings = useCallback((patch: Parameters<typeof mergeDriverState>[1]) => {
    const previous = driverStateRef.current;
    const next = applyDriverState(patch);
    if (next === previous || !datasetRef.current || shiftPhaseRef.current === 'ended') return;
    performance.mark('buddee.voice.state-sent', { detail: { passengerInCar: next.passenger_in_car } });
    dispatchToAssistant({
      type: 'driver_state_changed',
      event_id: nextEventId('state'),
      ts: formatVirtualTs(currentMsRef.current),
      ...next,
    });
  }, [applyDriverState, dispatchToAssistant, nextEventId]);

  const updateFilters = useCallback((filters: Partial<DriverFilters>) => {
    updateDriverSettings({ filters });
  }, [updateDriverSettings]);

  const togglePassenger = useCallback(() => {
    updateDriverSettings({ passenger_in_car: !driverStateRef.current.passenger_in_car });
  }, [updateDriverSettings]);

  useEffect(() => {
    voiceCommandRef.current = sendDriverText;
  }, [sendDriverText]);

  const prepareVoice = useCallback(() => {
    if (voicePreparationRef.current) return voicePreparationRef.current;
    setVoiceError(null);
    preparePiper();
    voiceInputRef.current ??= new VoskVoiceInput({
      onStatus: (status) => {
        setVoiceStatus(status);
        setIsListening(status === 'listening');
        if (status === 'ready' || status === 'error') {
          const turn = voiceTurns.current;
          if (turn?.engine !== 'vosk') return;
          const endedContext = voiceContextRef.current;
          queueMicrotask(() => {
            if (voiceTurns.current !== turn) return;
            voiceTurns.clear(turn);
            if (voiceContextRef.current === endedContext) voiceContextRef.current = null;
            speechQueue.setRecording(false);
          });
        }
      },
      onInterimText: setInterimSpeech,
      onError: (message) => setVoiceError(message || null),
      onNoSpeech: () => {
        const turn = voiceTurns.current;
        if (turn && voiceTurns.consume(turn, 'vosk')) setVoskNoSpeech(true);
      },
      onFinalText: (text, realTs, timing) => {
        const turn = voiceTurns.current;
        if (turn && voiceTurns.consume(turn, 'vosk')) voiceCommandRef.current(text, realTs, undefined, timing);
      },
    });
    const vosk = voiceInputRef.current;
    setVoiceStatus('preparing');
    const pending = vosk.prepare().finally(() => {
      if (voicePreparationRef.current === pending) voicePreparationRef.current = null;
    });
    voicePreparationRef.current = pending;
    return pending;
  }, [preparePiper, speechQueue, voiceTurns]);

  const startWhisper = useCallback((bridge: WsAssistantBridge) => {
    const turn = voiceTurns.begin(nextEventId('drv'), 'whisper');
    if (!turn) return;
    cancelSpeech('recording-start');
    setVoiceError(null);
    setInterimSpeech('');
    activeVoiceCommandRef.current = turn.id;
    speechQueue.setRecording(true);
    const session = new WhisperAudioSession({
      openChannel: listener => bridge.openAudioChannel(listener),
      currentTs: () => formatVirtualTs(currentMsRef.current),
      onState: state => {
        if (voiceTurns.current !== turn) return;
        setWhisperState(state);
        if (state.phase === 'error' && state.offerVosk) whisperFallbackRef.current = true;
        if (state.phase === 'waiting-transcript' || state.phase === 'error' ||
            state.phase === 'unconfirmed' || state.phase === 'cancelled') speechQueue.setRecording(false);
        if (state.phase === 'transcribed') {
          const entry = whisperTranscriptEntry(voiceTurns, turn, state, formatRealTs());
          if (entry) appendTranscriptAndLog(entry, true);
        }
      },
      onReply: (reply, raw) => {
        if (voiceTurns.current === turn && reply.id) {
          bridge.applyAudioReply(raw, reply.id, turn.id, assistantApiRef.current);
        }
      },
    });
    whisperSessionRef.current = session;
    preparePiper();
    void session.start();
  }, [appendTranscriptAndLog, cancelSpeech, nextEventId, preparePiper, speechQueue, voiceTurns]);

  const toggleMicrophone = useCallback(async () => {
    if (soundCheckActive.current) return;
    if (shiftPhaseRef.current === 'ended') return;
    const whisper = whisperSessionRef.current;
    if (whisper) {
      switch (whisper.state.phase) {
        case 'recording': await whisper.stop(); return;
        case 'preparing':
        case 'waiting-start':
        case 'flushing': whisper.cancel(); return;
        case 'waiting-transcript': return;
        default:
          resetVoiceContext();
          cancelSpeech('next-voice-turn');
      }
    }
    const voice = voiceInputRef.current;
    if (voice?.state === 'requesting' || voice?.state === 'processing') {
      voice.cancel();
      return;
    }
    if (voice?.state === 'listening') {
      voice.stop();
      return;
    }
    if (voiceTurns.current || !datasetRef.current) return;
    setVoskNoSpeech(false);
    const bridge = wsBridgeRef.current;
    const server = assistantModeRef.current === 'ws';
    const engine = selectRecognitionEngine(recognitionMode, server,
      Boolean(bridge?.canStartVoiceAudio()), typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined',
      whisperFallbackRef.current);
    if (!engine || (server && !bridge?.hasCommandContext())) {
      setVoiceError(engine ? 'Для голосовой команды подключите помощника и начните CSV-смену.'
        : 'Серверное распознавание недоступно. Проверьте подключение или выберите Vosk для новой записи.');
      return;
    }
    if (engine === 'whisper' && bridge) {
      startWhisper(bridge);
      return;
    }
    setWhisperState(null);
    if (!voice || voice.state === 'idle' || voice.state === 'error') {
      await prepareVoice();
      return;
    }
    if (voice.state !== 'ready' || !voiceTurns.begin(nextEventId('voice'), 'vosk')) return;
    preparePiper();
    if (assistantModeRef.current === 'mock') {
      const order = activeNotification?.eventId
        ? speakingOrderRef.current && speakingOrderRef.current.orderId !== activeNotification.order_id
          ? null : { orderId: activeNotification.order_id, notificationId: activeNotification.eventId }
        : heardOrderRef.current;
      voiceContextRef.current = {
        order, sessionId: ++voiceSessionSeqRef.current, generation: voiceGenerationRef.current,
        capturedAt: performance.now(),
      };
      activeVoiceCommandRef.current = null;
    } else {
      cancelSpeech('recording-start');
    }
    speechQueue.setRecording(true);
    await voice.start();
  }, [activeNotification, cancelSpeech, nextEventId, preparePiper, prepareVoice, recognitionMode,
    resetVoiceContext, speechQueue, startWhisper, voiceTurns]);

  const setRecognitionMode = useCallback((mode: RecognitionMode) => {
    whisperFallbackRef.current = false;
    resetVoiceContext();
    cancelSpeech('recognition-mode-changed');
    setVoiceError(null);
    setRecognitionModeState(mode);
  }, [cancelSpeech, resetVoiceContext]);

  const leaveVoiceScreen = useCallback(() => {
    setVoskNoSpeech(false);
    if (!voiceTurns.current && !capturedCommandRef.current) return;
    resetVoiceContext();
    cancelSpeech('left-voice-screen');
  }, [cancelSpeech, resetVoiceContext, voiceTurns]);

  const invalidateWsCredentials = useCallback(() => {
    wsBridgeRef.current?.discardDriverSession();
    restoreWsContext.current = true;
    whisperFallbackRef.current = false;
    setIsPlaying(false);
    cancelSpeech();
    resetVoiceContext();
    voiceInputRef.current?.cancel();
  }, [cancelSpeech, resetVoiceContext, setIsPlaying]);

  const editWsCredentials = useCallback((field: keyof DriverCredentials, value: string) => {
    if (contest && playingRef.current) return;
    invalidateWsCredentials();
    setWsCredentials(previous => ({ ...previous, [field]: value }));
  }, [contest, invalidateWsCredentials]);

  const selectWsAuthMode = useCallback((mode: WsAuthMode) => {
    if (mode === wsAuthMode || (contest && playingRef.current)) return;
    invalidateWsCredentials();
    setWsCredentials({ token: '', driverId: '' });
    setWsAuthMode(mode);
  }, [contest, invalidateWsCredentials, wsAuthMode]);

  const connectWs = useCallback(() => {
    if (assistantModeRef.current !== 'ws') return;
    const bridge = wsBridgeRef.current;
    if (!resolvedWsCredentials || !bridge) return;
    setWsError(null);
    const restore = restoreWsContext.current && shiftPhase === 'active';
    restoreWsContext.current = false;
    const now = () => formatVirtualTs(currentMsRef.current);
    const state = () => driverStateRef.current;
    if (wsAuthMode === 'service') {
      bridge.connectService(resolvedWsCredentials, now, state);
      if (restore) seekTo(currentMsRef.current);
    } else {
      if (restore) seekTo(currentMsRef.current);
      bridge.connectDriver(resolvedWsCredentials, now, state);
    }
  }, [resolvedWsCredentials, seekTo, shiftPhase, wsAuthMode]);

  const disconnectWs = useCallback(() => {
    wsBridgeRef.current?.disconnect();
  }, []);

  const selectAssistantMode = useCallback((mode: AssistantMode) => {
    if (mode === assistantModeRef.current || (contest && playingRef.current)) return;
    mockAssistantRef.current.clearClarification();
    cancelSpeech();
    resetVoiceContext();
    voiceInputRef.current?.cancel();
    wsBridgeRef.current?.disconnect();
    wsBridgeRef.current?.reset();
    if (wsAuthMode === 'service') setWsCredentials(previous => ({ ...previous, token: '' }));
    setIsPlaying(false);
    assistantModeRef.current = mode;
    setAssistantMode(mode);
    if (nextEventIdxRef.current > 0) seekTo(currentMsRef.current);
  }, [cancelSpeech, contest, resetVoiceContext, seekTo, setIsPlaying, wsAuthMode]);

  const contestFilename = contestLogFilename(teamName);
  const exportLogCsv = useCallback(() => {
    if (contest) {
      if (contestFilename) downloadLogCsv([...contestLog].sort((a, b) => a.real_ts.localeCompare(b.real_ts)), undefined, contestFilename);
    } else downloadLogCsv(transcript, dataset?.selectedShift.shift_id);
  }, [contest, contestFilename, contestLog, dataset, transcript]);
  const exportExcelLog = useCallback(() => {
    if (contest && contestFilename) {
      downloadLogCsv([...contestLog].sort((a, b) => a.real_ts.localeCompare(b.real_ts)), undefined,
        contestFilename.replace(/\.csv$/, '_excel.csv'), true);
    }
  }, [contest, contestFilename, contestLog]);

  const whisperPhase = whisperState?.phase;
  const selectedEngine = selectRecognitionEngine(recognitionMode, assistantMode === 'ws',
    Boolean(wsBridgeRef.current?.canStartVoiceAudio()),
    typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined', whisperFallbackRef.current);
  const canPrepare = selectedEngine === 'vosk' && (voiceStatus === 'idle' || voiceStatus === 'error');
  const listening = whisperState ? whisperPhase === 'recording' : isListening;
  const processing = whisperState ? whisperPhase === 'waiting-transcript' : voiceStatus === 'processing';
  const settingUp = whisperState ? whisperPhase === 'preparing' || whisperPhase === 'waiting-start' || whisperPhase === 'flushing'
    : voiceStatus === 'preparing' || voiceStatus === 'requesting';
  const noSpeech = whisperState ? whisperState.phase === 'error' && whisperState.noSpeech : voskNoSpeech;
  const voiceActivity: VoiceActivity = listening ? 'listening' : processing ? 'processing'
    : soundEnabled && playingReply ? 'reply' : noSpeech ? 'no-speech' : settingUp ? 'setup' : 'idle';
  const voiceControl: VoiceControl = whisperState ? {
    label: whisperPhase === 'recording' ? 'Остановить запись'
      : whisperPhase === 'preparing' || whisperPhase === 'waiting-start' || whisperPhase === 'flushing'
        ? 'Отменить' : whisperPhase === 'waiting-transcript' ? 'Ожидаем ответ' : 'Новая фраза',
    statusText: ({
      idle: '', preparing: 'Подготовка серверного распознавания и микрофона…', 'waiting-start': 'Ожидание подтверждения записи…',
      recording: 'Идёт запись', flushing: 'Завершение записи…',
      'waiting-transcript': 'Сервер обрабатывает речь…',
      transcribed: 'Транскрипция получена', error: '', unconfirmed: '', cancelled: 'Запись отменена',
    })[whisperState.phase],
    disabled: whisperPhase === 'waiting-transcript',
    canPrepare: false,
  } : {
    label: voiceStatus === 'requesting' || voiceStatus === 'processing' ? 'Отменить распознавание'
      : isListening ? 'Остановить запись' : canPrepare ? 'Подготовить Vosk' : 'Включить микрофон',
    statusText: ({
      idle: '', error: '', preparing: 'Подготовка Vosk…', ready: 'Vosk готов',
      requesting: 'Ожидание разрешения микрофона…', listening: 'Vosk слушает', processing: 'Обработка речи…',
    })[voiceStatus],
    disabled: voiceStatus === 'preparing' && selectedEngine === 'vosk',
    canPrepare,
  };
  const recognitionError = whisperState?.phase === 'unconfirmed'
    ? `${whisperState.message} Проверьте состояние перед повтором действия.`
    : whisperState?.phase === 'error'
      ? `${whisperState.message}${whisperState.offerVosk ? ' Vosk можно использовать для новой записи.' : ''}`
      : voiceError;

  return {
    dataset,
    loadedFiles,
    timeline,
    loadError,
    isLoading,
    loadFiles,
    loadSampleShift,

    isPlaying,
    contest,
    runId,
    stopSemifinal,
    shiftPhase,
    endedEarly: completedShift?.endedEarly ?? false,
    completedShiftMode: completedShift?.mode,
    endMockShift,
    speed,
    setSpeed,
    currentMs,
    play,
    pause,
    seekTo,
    ttlSeconds: ttlSecondsRef.current,
    setTtlSeconds,

    driverZone,
    radiusM,
    feedOrders: !contest && assistantMode === 'ws'
      ? feedOrders.map((order) => ({ ...order, recommended_price: recommendations[order.order_id] ?? null }))
      : feedOrders,
    hasFeedSnapshot,
    bidConfirmation,
    activeNotification,
    dismissNotification,
    isNotificationCurrent,

    filters,
    passengerInCar,
    soundEnabled,
    speechRate,
    setSpeechRate,
    setSoundEnabled,
    updateFilters,
    togglePassenger,

    skippedOrders,
    transcript,
    logEntries: contest ? contestLog : transcript,
    teamName,
    setTeamName,
    canExportLog: !contest || contestFilename !== null,
    exportExcelLog,
    recommendations,
    simulationEvents,
    decisionsByOrder,

    assistantMode,
    setAssistantMode: selectAssistantMode,
    wsCredentials,
    wsAuthMode,
    setWsAuthMode: selectWsAuthMode,
    csvDriverId,
    editWsCredentials,
    wsConfigured: resolvedWsCredentials !== null,
    wsStatus,
    wsError,
    connectWs,
    disconnectWs,

    isListening: listening,
    voiceActivity,
    voiceReplyText: voiceActivity === 'reply' ? playingReply?.text : undefined,
    interimSpeech,
    voiceError: recognitionError,
    ttsProblem,
    soundCheck,
    runSoundCheck,
    voiceControl,
    recognitionMode,
    setRecognitionMode,
    prepareVoice,
    toggleMicrophone,
    leaveVoiceScreen,
    sendDriverText,
    exportLogCsv,
  };
}
