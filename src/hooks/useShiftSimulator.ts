/// <reference types="vite/client" />
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MockAssistant } from '../assistant/mockAssistant';
import { WsAssistantBridge, type WsConnectionStatus } from '../assistant/wsAssistantBridge';
import { loadCsvFilesFromFileList, loadSampleShiftDataset } from '../core/csvLoader';
import { downloadLogCsv } from '../core/logger';
import { formatRealTs, formatVirtualTs } from '../core/time';
import { buildTimeline, diffOrderIds, enrichOrder } from '../core/timeline';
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
import { SpeechOutputController } from '../voice/speechOutput';
import { WebSpeechVoiceInput, type VoiceInput } from '../voice/voiceInput';

export type AssistantMode = 'mock' | 'ws';

const DEFAULT_WS_URL = import.meta.env.DEV
  ? 'wss://tymnyy.tw1.ru/ws/shift'
  : 'ws://localhost:8080/ws/shift';

function configuredEconomics(): unknown {
  const value = import.meta.env.VITE_BUDDEE_ECONOMICS;
  return value ? JSON.parse(value) : undefined;
}

const DEFAULT_FILTERS: DriverFilters = {
  min_price: null,
  max_pickup_m: null,
  excluded_zones: [],
};

export function useShiftSimulator() {
  const [dataset, setDataset] = useState<LoadedShiftDataset | null>(null);
  const [loadedFiles, setLoadedFiles] = useState<File[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const [currentMs, setCurrentMs] = useState(0);
  const [ttlSeconds, setTtlSeconds] = useState(6);

  const [driverZone, setDriverZone] = useState<number | null>(null);
  const [radiusM, setRadiusM] = useState<number>(0);
  const [serverBids, setServerBids] = useState<Record<number, number>>({});
  const [feedOrders, setFeedOrders] = useState<OrderSnapshot[]>([]);
  const [activeNotification, setActiveNotification] = useState<ActiveNotification | null>(null);

  const [filters, setFilters] = useState<DriverFilters>(DEFAULT_FILTERS);
  const [passengerInCar, setPassengerInCar] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [processLocally, setProcessLocally] = useState(false);

  const [skippedOrders, setSkippedOrders] = useState<SkippedOrderItem[]>([]);
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [simulationEvents, setSimulationEvents] = useState<AssistantBusEvent[]>([]);
  const [decisionsByOrder, setDecisionsByOrder] = useState<Record<number, DriverDecision>>({});

  const [assistantMode, setAssistantMode] = useState<AssistantMode>('mock');
  const [wsUrl, setWsUrl] = useState(DEFAULT_WS_URL);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [wsError, setWsError] = useState<string | null>(null);

  const [isListening, setIsListening] = useState(false);
  const [interimSpeech, setInterimSpeech] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const timeline = useMemo(() => (dataset ? buildTimeline(dataset) : null), [dataset]);

  const mockAssistantRef = useRef<MockAssistant>(new MockAssistant());
  const wsBridgeRef = useRef<WsAssistantBridge | null>(null);
  const speechOutRef = useRef<SpeechOutputController>(new SpeechOutputController());
  const voiceInputRef = useRef<VoiceInput | null>(null);

  const nextEventIdxRef = useRef(0);
  const prevOrderIdsRef = useRef<number[]>([]);
  const lastAnnouncedOrderIdRef = useRef<number | null>(null);
  const eventSeqRef = useRef(1);
  const currentMsRef = useRef(0);
  const activeNotifRef = useRef<ActiveNotification | null>(null);
  const filtersRef = useRef<DriverFilters>(DEFAULT_FILTERS);
  const passengerInCarRef = useRef(true);
  const soundEnabledRef = useRef(true);
  const ttlSecondsRef = useRef(6);
  const ordersByIdRef = useRef<Map<number, OrderSnapshot>>(new Map());
  const datasetRef = useRef<LoadedShiftDataset | null>(null);
  const assistantModeRef = useRef<AssistantMode>('mock');
  const isPlayingRef = useRef(false);
  const speedRef = useRef<PlaybackSpeed>(1);

  currentMsRef.current = currentMs;
  activeNotifRef.current = activeNotification;
  filtersRef.current = filters;
  passengerInCarRef.current = passengerInCar;
  soundEnabledRef.current = soundEnabled;
  ttlSecondsRef.current = ttlSeconds;
  datasetRef.current = dataset;
  assistantModeRef.current = assistantMode;
  isPlayingRef.current = isPlaying;
  speedRef.current = speed;

  const nextEventId = useCallback((prefix = 'evt') => {
    const id = `${prefix}_${eventSeqRef.current}`;
    eventSeqRef.current += 1;
    return id;
  }, []);

  const appendTranscriptAndLog = useCallback((entry: LogEntry) => {
    setLogEntries((prev) => [...prev, entry]);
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
      },
    ]);
  }, []);

  const createAssistantApi = useCallback((): AssistantApi => {
    return {
      say: (input) => {
        const ts = input.ts ?? formatVirtualTs(currentMsRef.current);
        const orderId = input.order_id ?? null;
        const bid = input.bid ?? null;
        if (assistantModeRef.current === 'ws' && input.action === 'recommend' && orderId != null && bid != null) {
          setServerBids((previous) => ({ ...previous, [orderId]: bid }));
        }
        if (orderId != null && (input.action === 'announce' || input.action === 'recommend')) {
          lastAnnouncedOrderIdRef.current = orderId;
        }

        const shouldSpeak = (input.speak ?? true) && soundEnabledRef.current && !passengerInCarRef.current;

        const recordReply = (realTs: string) => {
          appendTranscriptAndLog({
            ts,
            speaker: 'assistant',
            order_id: orderId,
            action: input.action,
            bid,
            text: input.text,
            real_ts: realTs,
          });
        };

        if (shouldSpeak && input.audioBuffer) {
          void speechOutRef.current.playWavBuffer(input.audioBuffer, recordReply);
        } else if (shouldSpeak) {
          speechOutRef.current.speakWithSynthesis(input.text, recordReply);
        } else {
          recordReply(formatRealTs());
        }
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
        if (patch.filters) {
          setFilters(patch.filters);
        }
        if (typeof patch.passenger_in_car === 'boolean') {
          setPassengerInCar(patch.passenger_in_car);
        }
        if (patch.driver_decision) {
          const d = patch.driver_decision;
          setDecisionsByOrder((prev) => ({
            ...prev,
            [d.order_id]: {
              order_id: d.order_id,
              decision: d.decision,
              bid: d.bid,
              ts: formatVirtualTs(currentMsRef.current),
            },
          }));
          if (d.decision === 'accept' || d.decision === 'bid' || d.decision === 'skip') {
            if (activeNotifRef.current?.order_id === d.order_id) {
              setActiveNotification(null);
            }
          }
        }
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
  }, [appendTranscriptAndLog]);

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
      if ((status === 'disconnected' || status === 'error') && assistantModeRef.current === 'ws') {
        setIsPlaying(false);
      }
    }, setWsError, economics);
    wsBridgeRef.current = bridge;

    return () => {
      bridge.disconnect();
      speechOutRef.current.stopAll();
      voiceInputRef.current?.cancel();
    };
  }, []);

  const dispatchToAssistant = useCallback((event: AssistantBusEvent) => {
    if (event.type !== 'driver_utterance') {
      setSimulationEvents((entries) => [...entries, event]);
    }
    if (assistantModeRef.current === 'ws') {
      wsBridgeRef.current?.onEvent(event, assistantApiRef.current);
    } else {
      mockAssistantRef.current.onEvent(event, assistantApiRef.current);
    }
  }, []);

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
            passenger_in_car: passengerInCarRef.current,
            filters: filtersRef.current,
          });
        }
        return;
      }

      if (event.kind === 'feed_update') {
        const snap = event.snapshot;
        const orders: OrderSnapshot[] = snap.order_ids.map((id, idx) => {
          const pickupM = snap.pickup_m[idx] ?? null;
          const enriched = { ...enrichOrder(id, pickupM, currentDs.ordersById), pickup_duration_s: snap.pickup_duration_s?.[idx] };
          ordersByIdRef.current.set(id, enriched);
          return enriched;
        });

        const { added, removed } = diffOrderIds(prevOrderIdsRef.current, snap.order_ids);
        prevOrderIdsRef.current = snap.order_ids;

        setDriverZone(snap.driver_zone);
        setRadiusM(snap.radius_m);
        setFeedOrders(orders);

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
        return;
      }

      if (event.kind === 'notification') {
        const n = event.notification;
        const enriched = { ...enrichOrder(n.order_id, n.pickup_m, currentDs.ordersById), pickup_duration_s: n.pickup_duration_s };
        ordersByIdRef.current.set(n.order_id, enriched);

        const ttl = ttlSecondsRef.current;
        const notifState: ActiveNotification = {
          order_id: n.order_id,
          driver_zone: n.driver_zone,
          price: n.price,
          pickup_m: n.pickup_m,
          wave: n.wave,
          sentTs: n.sent_ts,
          sentTsMs: event.tsMs,
          expiresAtMs: event.tsMs + ttl * 1000,
          ttlSeconds: ttl,
          order: currentDs.ordersById.has(n.order_id) ? enriched : null,
        };
        activeNotifRef.current = notifState;
        setActiveNotification(notifState);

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
    [dispatchToAssistant, nextEventId]
  );

  const initSimulatorFromDataset = useCallback((loaded: LoadedShiftDataset) => {
    speechOutRef.current.stopAll();
    mockAssistantRef.current.reset();
    wsBridgeRef.current?.onEvent({
      type: 'shift_end', event_id: nextEventId('replace'), ts: formatVirtualTs(currentMsRef.current),
    }, assistantApiRef.current);
    wsBridgeRef.current?.reset();

    const tl = buildTimeline(loaded);
    setDataset(loaded);
    setIsPlaying(false);
    setCurrentMs(tl.startMs);
    currentMsRef.current = tl.startMs;

    nextEventIdxRef.current = 0;
    prevOrderIdsRef.current = [];
    lastAnnouncedOrderIdRef.current = null;
    ordersByIdRef.current.clear();

    setDriverZone(loaded.snapshots[0]?.driver_zone ?? null);
    setRadiusM(loaded.snapshots[0]?.radius_m ?? 0);
    setFeedOrders([]);
    setActiveNotification(null);
    setSkippedOrders([]);
    setTranscript([]);
    setLogEntries([]);
    setSimulationEvents([]);
    setServerBids({});
    setDecisionsByOrder({});
    setLoadError(null);
  }, [nextEventId]);

  const loadFiles = useCallback(
    async (files: FileList | File[], shiftId?: number) => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const selectedFiles = Array.from(files);
        const loaded = await loadCsvFilesFromFileList(selectedFiles, shiftId);
        setLoadedFiles(selectedFiles);
        initSimulatorFromDataset(loaded);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить CSV');
      } finally {
        setIsLoading(false);
      }
    },
    [initSimulatorFromDataset]
  );

  const loadSampleShift = useCallback(async () => {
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
  }, [initSimulatorFromDataset]);

  // Playback tick loop: processes every intermediate event monotonically at 1x..10x
  useEffect(() => {
    if (!isPlaying || !timeline || !dataset) return;

    let lastRealMs = performance.now();
    const timerId = window.setInterval(() => {
      if (assistantModeRef.current === 'ws' && !wsBridgeRef.current?.isConnected()) return;

      const nowReal = performance.now();
      const deltaReal = nowReal - lastRealMs;
      lastRealMs = nowReal;

      const targetMs = Math.min(
        timeline.endMs,
        currentMsRef.current + deltaReal * speedRef.current
      );

      // Process events strictly in sorted order up to targetMs
      while (nextEventIdxRef.current < timeline.events.length) {
        const ev = timeline.events[nextEventIdxRef.current];
        if (ev.tsMs > targetMs) break;

        // Check if an active notification expired before this event
        const curNotif = activeNotifRef.current;
        if (curNotif && ev.tsMs >= curNotif.expiresAtMs) {
          setActiveNotification(null);
          activeNotifRef.current = null;
          dispatchToAssistant({
            type: 'notification_expired',
            event_id: nextEventId('exp'),
            ts: formatVirtualTs(curNotif.expiresAtMs),
            order_id: curNotif.order_id,
          });
        }

        nextEventIdxRef.current += 1;
        applyTimelineEvent(ev, dataset, true);
      }

      // Check expiration at targetMs
      const curNotif = activeNotifRef.current;
      if (curNotif && targetMs >= curNotif.expiresAtMs) {
        setActiveNotification(null);
        activeNotifRef.current = null;
        dispatchToAssistant({
          type: 'notification_expired',
          event_id: nextEventId('exp'),
          ts: formatVirtualTs(curNotif.expiresAtMs),
          order_id: curNotif.order_id,
        });
      }

      currentMsRef.current = targetMs;
      setCurrentMs(targetMs);

      if (targetMs >= timeline.endMs) {
        dispatchToAssistant({ type: 'shift_end', event_id: nextEventId('end'), ts: formatVirtualTs(targetMs) });
        setIsPlaying(false);
      }
    }, 80);

    return () => window.clearInterval(timerId);
  }, [isPlaying, timeline, dataset, applyTimelineEvent, dispatchToAssistant, nextEventId]);

  const play = useCallback(() => {
    if (!timeline || !dataset) return;
    if (assistantModeRef.current === 'ws' && !wsBridgeRef.current?.isConnected()) {
      setWsError('Подключитесь к Buddee перед запуском смены.');
      return;
    }
    speechOutRef.current.unlock();

    if (currentMsRef.current >= timeline.endMs) {
      // Restart from beginning if at the end
      nextEventIdxRef.current = 0;
      prevOrderIdsRef.current = [];
      setFeedOrders([]);
      setActiveNotification(null);
      activeNotifRef.current = null;
      setServerBids({});
      setDecisionsByOrder({});
      setCurrentMs(timeline.startMs);
      currentMsRef.current = timeline.startMs;
    }

    // Flush any events at exact current timestamp immediately on Play
    while (nextEventIdxRef.current < timeline.events.length) {
      const ev = timeline.events[nextEventIdxRef.current];
      if (ev.tsMs > currentMsRef.current) break;
      nextEventIdxRef.current += 1;
      applyTimelineEvent(ev, dataset, true);
    }

    setIsPlaying(true);
  }, [timeline, dataset, applyTimelineEvent]);

  const pause = useCallback(() => {
    setIsPlaying(false);
  }, []);

  const seekTo = useCallback(
    (targetMs: number) => {
      if (!timeline || !dataset) return;
      speechOutRef.current.stopAll();
      mockAssistantRef.current.reset();
      wsBridgeRef.current?.reset();

      const clamped = Math.max(timeline.startMs, Math.min(timeline.endMs, targetMs));
      prevOrderIdsRef.current = [];
      setFeedOrders([]);
      setActiveNotification(null);
      setSkippedOrders([]);

      let idx = 0;
      let latestNotif: ActiveNotification | null = null;
      let latestFeed: Extract<TimelineEvent, { kind: 'feed_update' }> | undefined;
      while (idx < timeline.events.length && timeline.events[idx].tsMs <= clamped) {
        const ev = timeline.events[idx];
        if (ev.kind === 'notification') {
          const ttl = ttlSecondsRef.current;
          const expiresAtMs = ev.tsMs + ttl * 1000;
          if (clamped < expiresAtMs) {
            const n = ev.notification;
            const enriched = { ...enrichOrder(n.order_id, n.pickup_m, dataset.ordersById), pickup_duration_s: n.pickup_duration_s };
            latestNotif = {
              order_id: n.order_id,
              driver_zone: n.driver_zone,
              price: n.price,
              pickup_m: n.pickup_m,
              wave: n.wave,
              sentTs: n.sent_ts,
              sentTsMs: ev.tsMs,
              expiresAtMs,
              ttlSeconds: ttl,
              order: dataset.ordersById.has(n.order_id) ? enriched : null,
            };
          } else {
            latestNotif = null;
          }
        } else {
          applyTimelineEvent(ev, dataset, false);
          if (ev.kind === 'feed_update') latestFeed = ev;
        }
        idx += 1;
      }

      activeNotifRef.current = latestNotif;
      setActiveNotification(latestNotif);
      setServerBids({});
      setDecisionsByOrder({});
      lastAnnouncedOrderIdRef.current = null;
      nextEventIdxRef.current = idx;
      currentMsRef.current = clamped;
      setCurrentMs(clamped);

      // Re-sync assistant state at seek target without replaying historical alerts
      dispatchToAssistant({
        type: 'shift_start',
        event_id: nextEventId('seek_init'),
        ts: formatVirtualTs(clamped),
        shift_id: dataset.selectedShift.shift_id,
        driver_id: dataset.selectedShift.driver_id,
        driver_zone: driverZone,
        passenger_in_car: passengerInCarRef.current,
        filters: filtersRef.current,
      });
      if (assistantModeRef.current === 'ws') {
        if (latestFeed) {
          const snapshot = latestFeed.snapshot;
          dispatchToAssistant({
            type: 'feed_update', event_id: nextEventId('seek_feed'), ts: formatVirtualTs(clamped),
            driver_zone: snapshot.driver_zone, radius_m: snapshot.radius_m,
            orders: snapshot.order_ids.map((id, index) => ({
              ...enrichOrder(id, snapshot.pickup_m[index] ?? null, dataset.ordersById),
              pickup_duration_s: snapshot.pickup_duration_s?.[index],
            })),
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
        if (clamped === timeline.endMs) {
          dispatchToAssistant({ type: 'shift_end', event_id: nextEventId('end'), ts: formatVirtualTs(clamped) });
          setIsPlaying(false);
        }
      }
    },
    [timeline, dataset, applyTimelineEvent, dispatchToAssistant, nextEventId, driverZone]
  );

  const sendDriverText = useCallback(
    (rawText: string, explicitRealTs?: string, orderId?: number) => {
      const text = assistantModeRef.current === 'ws' ? rawText : rawText.trim();
      if (!text.trim() || !datasetRef.current) return;
      speechOutRef.current.unlock();

      const ts = formatVirtualTs(currentMsRef.current);
      const realTs = explicitRealTs ?? formatRealTs();

      appendTranscriptAndLog({
        ts,
        speaker: 'driver',
        order_id: orderId ?? activeNotifRef.current?.order_id ?? lastAnnouncedOrderIdRef.current ?? null,
        action: 'command',
        bid: null,
        text,
        real_ts: realTs,
      });

      dispatchToAssistant({
        type: 'driver_utterance',
        event_id: nextEventId('drv'),
        ts,
        real_ts: realTs,
        text,
        order_id: orderId,
        active_notification_order_id: activeNotifRef.current?.order_id ?? null,
        last_announced_order_id: lastAnnouncedOrderIdRef.current,
      });
    },
    [appendTranscriptAndLog, dispatchToAssistant, nextEventId]
  );

  const updateDriverState = useCallback(
    (nextFilters: DriverFilters, nextPassengerInCar: boolean) => {
      setFilters(nextFilters);
      setPassengerInCar(nextPassengerInCar);
      if (nextPassengerInCar) {
        speechOutRef.current.stopAll();
      }
      if (!datasetRef.current) return;
      dispatchToAssistant({
        type: 'driver_state_changed',
        event_id: nextEventId('state'),
        ts: formatVirtualTs(currentMsRef.current),
        passenger_in_car: nextPassengerInCar,
        filters: nextFilters,
      });
    },
    [dispatchToAssistant, nextEventId]
  );

  const toggleMicrophone = useCallback(async () => {
    setVoiceError(null);
    speechOutRef.current.unlock();

    if (isListening) {
      voiceInputRef.current?.stop();
      return;
    }

    // Barge-in: stop assistant voice when driver starts talking
    speechOutRef.current.stopAll();

    const webSpeech = new WebSpeechVoiceInput(
      {
        onStateChange: setIsListening,
        onInterimText: setInterimSpeech,
        onError: setVoiceError,
        onFinalText: (text, realTs) => {
          sendDriverText(text, realTs);
        },
      },
      processLocally
    );
    if (!webSpeech.isSupported()) {
      setVoiceError(
        'Распознавание речи браузером недоступно. Используйте текстовое поле.'
      );
      return;
    }
    voiceInputRef.current = webSpeech;
    await webSpeech.start();
  }, [isListening, processLocally, sendDriverText]);

  const connectWs = useCallback(() => {
    setWsError(null);
    wsBridgeRef.current?.connect(wsUrl, () => formatVirtualTs(currentMsRef.current));
  }, [wsUrl]);

  const disconnectWs = useCallback(() => {
    wsBridgeRef.current?.disconnect();
  }, []);

  const selectAssistantMode = useCallback((mode: AssistantMode) => {
    if (mode === assistantModeRef.current) return;
    wsBridgeRef.current?.disconnect();
    setIsPlaying(false);
    assistantModeRef.current = mode;
    setAssistantMode(mode);
    if (nextEventIdxRef.current > 0) seekTo(currentMsRef.current);
  }, [seekTo]);

  const exportLogCsv = useCallback(() => {
    downloadLogCsv(logEntries, dataset?.selectedShift.shift_id);
  }, [logEntries, dataset]);

  const dismissNotification = useCallback(() => {
    const cur = activeNotifRef.current;
    if (!cur) return;
    setActiveNotification(null);
    activeNotifRef.current = null;
    dispatchToAssistant({
      type: 'notification_expired',
      event_id: nextEventId('exp'),
      ts: formatVirtualTs(currentMsRef.current),
      order_id: cur.order_id,
    });
  }, [dispatchToAssistant, nextEventId]);

  return {
    dataset,
    loadedFiles,
    timeline,
    loadError,
    isLoading,
    loadFiles,
    loadSampleShift,

    isPlaying,
    speed,
    setSpeed,
    currentMs,
    play,
    pause,
    seekTo,
    ttlSeconds,
    setTtlSeconds,

    driverZone,
    radiusM,
    feedOrders: assistantMode === 'ws'
      ? feedOrders.map((order) => ({ ...order, recommended_price: serverBids[order.order_id] ?? null }))
      : feedOrders,
    activeNotification,
    dismissNotification,

    filters,
    passengerInCar,
    soundEnabled,
    setSoundEnabled,
    processLocally,
    setProcessLocally,
    updateDriverState,

    skippedOrders,
    transcript,
    logEntries,
    simulationEvents,
    decisionsByOrder,

    assistantMode,
    setAssistantMode: selectAssistantMode,
    wsUrl,
    setWsUrl,
    wsStatus,
    wsError,
    connectWs,
    disconnectWs,

    isListening,
    interimSpeech,
    voiceError,
    toggleMicrophone,
    sendDriverText,
    exportLogCsv,
  };
}
