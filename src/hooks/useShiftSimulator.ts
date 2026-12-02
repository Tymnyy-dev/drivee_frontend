/// <reference types="vite/client" />
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MockAssistant } from '../assistant/mockAssistant';
import { getInitialWsUrl } from '../assistant/wsConfig';
import { WsAssistantBridge, type WsConnectionStatus } from '../assistant/wsAssistantBridge';
import { loadCsvFilesFromFileList, loadSampleShiftDataset } from '../core/csvLoader';
import { mergeDriverState, type DriverState } from '../core/driverState';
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
import { PiperSpeechOutput } from '../voice/piperSpeechOutput';
import type { VoiceTiming } from '../voice/voiceInput';
import { prepareVoiceEngines } from '../voice/prepareVoiceEngines';
import { maySpeakReply } from '../voice/voiceReplyPolicy';
import { VoskVoiceInput, type VoskVoiceState } from '../voice/voskVoiceInput';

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

export function useShiftSimulator() {
  const [dataset, setDataset] = useState<LoadedShiftDataset | null>(null);
  const [loadedFiles, setLoadedFiles] = useState<File[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const [isPlaying, renderPlaying] = useState(false);
  const [shiftPhase, setShiftPhase] = useState<'ready' | 'active' | 'ended'>('ready');
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const [currentMs, setCurrentMs] = useState(0);
  const [ttlSeconds, setTtlSeconds] = useState(6);

  const [driverZone, setDriverZone] = useState<number | null>(null);
  const [radiusM, setRadiusM] = useState<number>(0);
  const [recommendations, setRecommendations] = useState<Record<number, number | null>>({});
  const [feedOrders, setFeedOrders] = useState<OrderSnapshot[]>([]);
  const [activeNotification, renderNotification] = useState<ActiveNotification | null>(null);

  const [driverState, setDriverState] = useState<DriverState>({
    filters: DEFAULT_FILTERS, passenger_in_car: true,
  });
  const { filters, passenger_in_car: passengerInCar } = driverState;
  const [soundEnabled, renderSoundEnabled] = useState(true);

  const [skippedOrders, setSkippedOrders] = useState<SkippedOrderItem[]>([]);
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [simulationEvents, setSimulationEvents] = useState<AssistantBusEvent[]>([]);
  const [decisionsByOrder, renderDecisions] = useState<Record<number, DriverDecision>>({});

  const [assistantMode, setAssistantMode] = useState<AssistantMode>('mock');
  const [wsUrl, setWsUrl] = useState(getInitialWsUrl);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [wsError, setWsError] = useState<string | null>(null);

  const [isListening, setIsListening] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoskVoiceState>('idle');
  const [interimSpeech, setInterimSpeech] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const timeline = useMemo(() => (dataset ? buildTimeline(dataset) : null), [dataset]);

  const mockAssistantRef = useRef<MockAssistant>(new MockAssistant());
  const wsBridgeRef = useRef<WsAssistantBridge | null>(null);
  const speechOutRef = useRef<PiperSpeechOutput | null>(null);
  const piperReadyRef = useRef(false);
  const voicePreparationRef = useRef<Promise<void> | null>(null);
  const activeVoiceCommandRef = useRef<string | null>(null);
  const voiceInputRef = useRef<VoskVoiceInput | null>(null);
  const voiceCommandRef = useRef<(text: string, realTs: string, orderId?: number, timing?: VoiceTiming) => void>(() => {});

  const nextEventIdxRef = useRef(0);
  const prevOrderIdsRef = useRef<number[]>([]);
  const lastAnnouncedOrderIdRef = useRef<number | null>(null);
  const eventSeqRef = useRef(1);
  const currentMsRef = useRef(0);
  const activeNotifRef = useRef<ActiveNotification | null>(null);
  const driverStateRef = useRef(driverState);
  const decisionsRef = useRef(decisionsByOrder);
  const soundEnabledRef = useRef(true);
  const ttlSecondsRef = useRef(6);
  const ordersByIdRef = useRef<Map<number, OrderSnapshot>>(new Map());
  const datasetRef = useRef<LoadedShiftDataset | null>(null);
  const assistantModeRef = useRef<AssistantMode>('mock');
  const playingRef = useRef(false);
  const speedRef = useRef<PlaybackSpeed>(1);

  ttlSecondsRef.current = ttlSeconds;
  speedRef.current = speed;

  const nextEventId = useCallback((prefix = 'evt') => {
    const id = `${prefix}_${eventSeqRef.current}`;
    eventSeqRef.current += 1;
    return id;
  }, []);

  const cancelSpeech = useCallback(() => {
    activeVoiceCommandRef.current = null;
    speechOutRef.current?.cancel();
  }, []);

  const setSoundEnabled = useCallback((update: boolean | ((enabled: boolean) => boolean)) => {
    const enabled = typeof update === 'function' ? update(soundEnabledRef.current) : update;
    soundEnabledRef.current = enabled;
    if (!enabled) cancelSpeech();
    renderSoundEnabled(enabled);
  }, [cancelSpeech]);

  const setIsPlaying = useCallback((playing: boolean) => {
    playingRef.current = playing;
    renderPlaying(playing);
  }, []);

  const setActiveNotification = useCallback((notification: ActiveNotification | null) => {
    activeNotifRef.current = notification;
    renderNotification(notification);
  }, []);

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
      if (!previous.passenger_in_car && next.passenger_in_car) cancelSpeech();
    }
    return next;
  }, [cancelSpeech]);

  const appendTranscriptAndLog = useCallback((entry: LogEntry) => {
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
        if (input.action === 'recommend' && orderId != null) {
          setRecommendations((previous) => ({ ...previous, [orderId]: bid }));
        }
        if (orderId != null && (input.action === 'announce' || input.action === 'recommend')) {
          lastAnnouncedOrderIdRef.current = orderId;
        }

        const commandId = input.replyToEventId;
        const replyId = nextEventId('reply');
        performance.mark('buddee.voice.reply-received', { detail: { commandId, replyId } });
        appendTranscriptAndLog({
          ts, speaker: 'assistant', order_id: orderId, action: input.action, bid,
          text: input.text, real_ts: formatRealTs(),
        });
        if (maySpeakReply(piperReadyRef.current, input.speak, soundEnabledRef.current,
          driverStateRef.current.passenger_in_car, commandId, activeVoiceCommandRef.current)) {
          void speechOutRef.current?.speak(input.text, { commandId, replyId }).catch(() => {
            setVoiceError('Piper не смог озвучить ответ.');
          });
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
        applyDriverState(patch);
        const decision = patch.driver_decision;
        if (!decision || (assistantModeRef.current === 'ws' && decision.decision !== 'skip')) return;

        const previous = decisionsRef.current[decision.order_id];
        if (previous?.decision !== decision.decision || previous.bid !== decision.bid) {
          setDecisions({
            ...decisionsRef.current,
            [decision.order_id]: { ...decision, ts: formatVirtualTs(currentMsRef.current) },
          });
        }
        if (activeNotifRef.current?.order_id === decision.order_id) setActiveNotification(null);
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
  }, [appendTranscriptAndLog, applyDriverState, nextEventId, setActiveNotification, setDecisions]);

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
        setIsPlaying(false);
      }
    }, setWsError, economics);
    wsBridgeRef.current = bridge;

    return () => {
      wsBridgeRef.current = null;
      bridge.disconnect();
      cancelSpeech();
      speechOutRef.current?.dispose();
      speechOutRef.current = null;
      piperReadyRef.current = false;
      voicePreparationRef.current = null;
      voiceInputRef.current?.dispose();
      voiceInputRef.current = null;
    };
  }, [cancelSpeech, setIsPlaying]);

  const dispatchToAssistant = useCallback((event: AssistantBusEvent) => {
    if (event.type === 'shift_start') setShiftPhase('active');
    if (event.type === 'shift_end') {
      setShiftPhase('ended');
      setActiveNotification(null);
      setRecommendations({});
      lastAnnouncedOrderIdRef.current = null;
      cancelSpeech();
      voiceInputRef.current?.cancel();
    }
    if (event.type !== 'driver_utterance') {
      setSimulationEvents((entries) => [...entries, event]);
    }
    if (assistantModeRef.current === 'ws') {
      wsBridgeRef.current?.onEvent(event, assistantApiRef.current);
    } else {
      const api = assistantApiRef.current;
      mockAssistantRef.current.onEvent(event, event.type === 'driver_utterance' ? {
        ...api,
        say: (input) => api.say({ ...input, replyToEventId: event.event_id }),
      } : api);
    }
  }, [cancelSpeech, setActiveNotification]);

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
        if (assistantModeRef.current === 'ws' && decisionsRef.current[n.order_id]?.decision === 'skip') return;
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
    [dispatchToAssistant, nextEventId, setActiveNotification]
  );

  const initSimulatorFromDataset = useCallback((loaded: LoadedShiftDataset) => {
    const tl = buildTimeline(loaded);
    datasetRef.current = loaded;
    cancelSpeech();
    voiceInputRef.current?.cancel();
    mockAssistantRef.current.reset();
    wsBridgeRef.current?.onEvent({
      type: 'shift_end', event_id: nextEventId('replace'), ts: formatVirtualTs(currentMsRef.current),
    }, assistantApiRef.current);
    wsBridgeRef.current?.reset();

    setDataset(loaded);
    setShiftPhase('ready');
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
    setSimulationEvents([]);
    setRecommendations({});
    setDecisions({});
    setLoadError(null);
  }, [cancelSpeech, nextEventId, setActiveNotification, setDecisions, setIsPlaying]);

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
      if (!playingRef.current || datasetRef.current !== dataset) return;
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
        dispatchToAssistant({ type: 'shift_end', event_id: nextEventId('end'), ts: formatVirtualTs(targetMs) });
        setIsPlaying(false);
      }
    }, 80);

    return () => window.clearInterval(timerId);
  }, [isPlaying, timeline, dataset, applyTimelineEvent, dispatchToAssistant, nextEventId, setActiveNotification, setIsPlaying]);

  const play = useCallback(() => {
    if (!timeline || !dataset) return;
    if (assistantModeRef.current === 'ws' && !wsBridgeRef.current?.isConnected()) {
      setWsError('Подключитесь к Buddee перед запуском смены.');
      return;
    }
    void speechOutRef.current?.unlock().catch(() => setVoiceError('Не удалось включить звук.'));

    if (currentMsRef.current >= timeline.endMs) {
      // Restart from beginning if at the end
      nextEventIdxRef.current = 0;
      prevOrderIdsRef.current = [];
      ordersByIdRef.current.clear();
      setFeedOrders([]);
      setActiveNotification(null);
      setRecommendations({});
      setDecisions({});
      setSkippedOrders([]);
      lastAnnouncedOrderIdRef.current = null;
      setCurrentMs(timeline.startMs);
      currentMsRef.current = timeline.startMs;
    }

    setIsPlaying(true);
    // Flush any events at exact current timestamp immediately on Play
    while (playingRef.current && nextEventIdxRef.current < timeline.events.length) {
      const ev = timeline.events[nextEventIdxRef.current];
      if (ev.tsMs > currentMsRef.current) break;
      nextEventIdxRef.current += 1;
      applyTimelineEvent(ev, dataset, true);
    }

  }, [timeline, dataset, applyTimelineEvent, setActiveNotification, setDecisions, setIsPlaying]);

  const pause = useCallback(() => {
    setIsPlaying(false);
  }, [setIsPlaying]);

  const seekTo = useCallback(
    (targetMs: number) => {
      if (!timeline || !dataset) return;
      const clamped = Math.max(timeline.startMs, Math.min(timeline.endMs, targetMs));
      if (clamped === timeline.endMs && currentMsRef.current === clamped) return;

      cancelSpeech();
      voiceInputRef.current?.cancel();

      prevOrderIdsRef.current = [];
      ordersByIdRef.current.clear();
      setFeedOrders([]);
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
            const enriched = { ...enrichOrder(n.order_id, n.pickup_m, dataset.ordersById), pickup_duration_s: n.pickup_duration_s };
            ordersByIdRef.current.set(n.order_id, enriched);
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
          const orders = applyTimelineEvent(ev, dataset, false);
          if (ev.kind === 'feed_update' && orders) latestFeed = { snapshot: ev.snapshot, orders };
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
        dispatchToAssistant({ type: 'shift_end', event_id: nextEventId('end'), ts: formatVirtualTs(clamped) });
        setIsPlaying(false);
        return;
      }

      // Re-sync assistant state at seek target without replaying historical alerts
      dispatchToAssistant({
        type: 'shift_start',
        event_id: nextEventId('seek_init'),
        ts: formatVirtualTs(clamped),
        shift_id: dataset.selectedShift.shift_id,
        driver_id: dataset.selectedShift.driver_id,
        driver_zone: latestFeed ? latestFeed.snapshot.driver_zone : dataset.snapshots[0]?.driver_zone ?? null,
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
          ...(latestNotif.order ?? enrichOrder(latestNotif.order_id, latestNotif.pickup_m, dataset.ordersById)),
          passenger_price: latestNotif.price,
        };
        mockAssistantRef.current.restoreOrders(latestFeed?.orders ?? [], notificationOrder);
      }
    },
    [timeline, dataset, applyTimelineEvent, dispatchToAssistant, nextEventId, setActiveNotification, setDecisions, setIsPlaying]
  );

  const sendDriverText = useCallback(
    (rawText: string, explicitRealTs?: string, orderId?: number, timing?: VoiceTiming) => {
      const text = assistantModeRef.current === 'ws' ? rawText : rawText.trim();
      if (!text.trim() || !datasetRef.current) return;
      cancelSpeech();
      const commandId = nextEventId('drv');
      activeVoiceCommandRef.current = commandId;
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
        order_id: orderId ?? activeNotifRef.current?.order_id ?? lastAnnouncedOrderIdRef.current ?? null,
        action: 'command',
        bid: null,
        text,
        real_ts: realTs,
      });

      performance.mark('buddee.voice.command-dispatch', { detail: { commandId } });
      dispatchToAssistant({
        type: 'driver_utterance',
        event_id: commandId,
        ts,
        real_ts: realTs,
        text,
        order_id: orderId,
        active_notification_order_id: activeNotifRef.current?.order_id ?? null,
        last_announced_order_id: lastAnnouncedOrderIdRef.current,
      });
    },
    [appendTranscriptAndLog, cancelSpeech, dispatchToAssistant, nextEventId]
  );

  const updateDriverSettings = useCallback((patch: Parameters<typeof mergeDriverState>[1]) => {
    const previous = driverStateRef.current;
    const next = applyDriverState(patch);
    if (next === previous || !datasetRef.current) return;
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
    const piper = speechOutRef.current ??= new PiperSpeechOutput();
    setVoiceError(null);
    voiceInputRef.current ??= new VoskVoiceInput({
      onStatus: (status) => {
        if (status !== 'ready' || piperReadyRef.current) setVoiceStatus(status);
        setIsListening(status === 'listening');
      },
      onInterimText: setInterimSpeech,
      onError: (message) => setVoiceError(message || null),
      onFinalText: (text, realTs, timing) => voiceCommandRef.current(text, realTs, undefined, timing),
    });
    const vosk = voiceInputRef.current;
    setVoiceStatus('preparing');
    const pending = prepareVoiceEngines(piper, vosk).then((info) => {
      if (speechOutRef.current !== piper || !info) return;
      piperReadyRef.current = true;
      performance.mark('buddee.voice.prepared', { detail: info });
      setVoiceStatus('ready');
    }).catch(() => {
      if (speechOutRef.current !== piper) return;
      piperReadyRef.current = false;
      setVoiceError('Не удалось подготовить Piper. Проверьте локальные ресурсы и повторите попытку.');
      setVoiceStatus('error');
    }).finally(() => {
      if (voicePreparationRef.current === pending) voicePreparationRef.current = null;
    });
    voicePreparationRef.current = pending;
    return pending;
  }, []);

  const toggleMicrophone = useCallback(async () => {
    const voice = voiceInputRef.current;
    if (!piperReadyRef.current || !voice || voice.state === 'idle' || voice.state === 'error') {
      await prepareVoice();
      return;
    }
    if (voice.state === 'requesting' || voice.state === 'processing') {
      voice.cancel();
      return;
    }
    if (voice.state === 'listening') {
      voice.stop();
      return;
    }
    if (voice.state !== 'ready') return;
    void speechOutRef.current?.unlock().catch(() => setVoiceError('Не удалось включить звук.'));
    cancelSpeech();
    await voice.start();
  }, [cancelSpeech, prepareVoice]);

  const connectWs = useCallback(() => {
    if (assistantModeRef.current !== 'ws') return;
    setWsError(null);
    wsBridgeRef.current?.connect(wsUrl, () => formatVirtualTs(currentMsRef.current), () => driverStateRef.current);
  }, [wsUrl]);

  const disconnectWs = useCallback(() => {
    wsBridgeRef.current?.disconnect();
  }, []);

  const selectAssistantMode = useCallback((mode: AssistantMode) => {
    if (mode === assistantModeRef.current) return;
    cancelSpeech();
    voiceInputRef.current?.cancel();
    wsBridgeRef.current?.disconnect();
    wsBridgeRef.current?.reset();
    setIsPlaying(false);
    assistantModeRef.current = mode;
    setAssistantMode(mode);
    if (nextEventIdxRef.current > 0) seekTo(currentMsRef.current);
  }, [cancelSpeech, seekTo, setIsPlaying]);

  const exportLogCsv = useCallback(() => {
    downloadLogCsv(transcript, dataset?.selectedShift.shift_id);
  }, [transcript, dataset]);

  const dismissNotification = useCallback(() => {
    const cur = activeNotifRef.current;
    if (!cur) return;
    setActiveNotification(null);
    dispatchToAssistant({
      type: 'notification_expired',
      event_id: nextEventId('exp'),
      ts: formatVirtualTs(currentMsRef.current),
      order_id: cur.order_id,
    });
  }, [dispatchToAssistant, nextEventId, setActiveNotification]);

  return {
    dataset,
    loadedFiles,
    timeline,
    loadError,
    isLoading,
    loadFiles,
    loadSampleShift,

    isPlaying,
    shiftPhase,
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
      ? feedOrders.map((order) => ({ ...order, recommended_price: recommendations[order.order_id] ?? null }))
      : feedOrders,
    activeNotification,
    dismissNotification,

    filters,
    passengerInCar,
    soundEnabled,
    setSoundEnabled,
    updateFilters,
    togglePassenger,

    skippedOrders,
    transcript,
    logEntries: transcript,
    recommendations,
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
    voiceStatus,
    prepareVoice,
    toggleMicrophone,
    sendDriverText,
    exportLogCsv,
  };
}
