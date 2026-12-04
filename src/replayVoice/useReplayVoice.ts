import { useCallback, useEffect, useRef, useState } from 'react';
import { nextRecommendation, numberedHistoricalFeed, orderAnnouncement, recommendationAnnouncement, type HistoricalOrder } from '../replay/replayFeed';
import { replayStatusLabels, replayWsUrl, type BroadcastState, type OfferDecision } from '../replay/replayProtocol';
import { getReplayToken, isReplayTokenValid, useReplayToken } from '../replay/replayToken';
import type { useServerReplay } from '../replay/useServerReplay';
import { appendReplayLog, clearReplayLog } from '../replay/replayLog';
import { spokenOrderIds } from '../core/logger';
import { parseVoiceCommand } from './commands';
import { requestReplayAudio, type VoiceReply } from './replayAudio';
import { prepareVoiceInput, VoiceSession, type ListeningStatus, type VoiceInput } from './voiceSession';

type Replay = NonNullable<ReturnType<typeof useServerReplay>>;
export type ReplayVoiceStatus = 'off' | ListeningStatus | 'speaking';

export interface ReplayVoice {
  status: ReplayVoiceStatus;
  /** Interim speech recognized so far. */
  heard: string;
  error: string;
  /** Why the microphone cannot be switched on right now, if it cannot. */
  blocked: string | null;
  toggle(): void;
}

/** No other recommendation is spoken for this long after one. */
const recommendationPauseMs = 10_000;

const noToken = 'Укажите сервисный токен в панели симуляции.';
const errors: Record<string, string> = {
  unauthorized: 'Токен отклонён или адрес страницы не разрешён сервером.',
  driver_not_selected: 'В симуляторе выбран другой водитель.',
  audio_empty: 'Речь не распознана.',
  audio_busy: 'Сервер распознавания занят.',
  audio_unsupported: 'Серверное распознавание недоступно.',
};

/** Spoken name of the shift state, used by «статус смены». */
export function shiftStatusText(state: BroadcastState | null): string {
  const value = state?.status;
  return value === 'running' ? 'Смена активна.' : value === 'paused' ? 'Смена на паузе.'
    : value ? replayStatusLabels[value] + '.' : 'Смена не начата.';
}

/** Finds the card by the number shown on it (the backend's feed number). */
export function orderByNumber(replay: Pick<Replay, 'feed'>, number: number,
  decisions: Record<string, OfferDecision> = {}): HistoricalOrder | undefined {
  return numberedHistoricalFeed(replay.feed, decisions).find(entry => entry.number === number)?.order;
}

/**
 * Voice assistant of the server replay, ported from buddee_web: Vosk grammar +
 * wake word + backend recording. «Выбери заказ N» opens the order details.
 */
export interface ReplayVoiceOptions {
  replay: Replay | null;
  /** The order whose details are open: «прими», «скрой» and «ставь N» act on it. */
  selected?: HistoricalOrder;
  decisions: Record<string, OfferDecision>;
  onSelectOrder: (order: HistoricalOrder) => void;
  /** Accepts (optionally with a bid) or hides; resolves to an error text or null. */
  onAnswer: (order: HistoricalOrder, decision: 'accept' | 'decline', price?: number) => Promise<string | null>;
}

interface LogMeta { orderIds?: string[]; bid?: number; action?: 'announce' | 'recommend' | 'info' }

type Pending =
  | { kind: 'end' }
  | { kind: 'accept'; order: HistoricalOrder; price?: number }
  | { kind: 'hide'; order: HistoricalOrder };

export function useReplayVoice(options: ReplayVoiceOptions): ReplayVoice {
  const { replay } = options;
  const token = useReplayToken();
  const [status, setStatus] = useState<ReplayVoiceStatus>('off');
  const [heard, setHeard] = useState('');
  const [error, setError] = useState('');
  const [recheck, setRecheck] = useState(0);
  const session = useRef<VoiceSession | null>(null);
  const input = useRef<VoiceInput | null>(null);
  const pending = useRef<Pending | null>(null);
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });

  const stop = useCallback(() => {
    session.current?.close();
    input.current?.close();
    session.current = null;
    input.current = null;
    pending.current = null;
    setStatus('off');
    setHeard('');
  }, []);
  useEffect(() => stop, [stop]);
  // The shared run was replaced or the page left the server replay: drop the microphone.
  useEffect(() => { if (!replay) stop(); }, [replay, stop]);
  // A new shared run starts a new log.csv.
  const runId = replay?.state?.runId ?? null;
  const announced = useRef(new Set<string>());
  const lastRecommendAt = useRef(-Infinity);
  useEffect(() => {
    clearReplayLog();
    announced.current = new Set();
    lastRecommendAt.current = -Infinity;
  }, [runId]);

  // A profitable order that appears in the feed is spoken and becomes the selected one.
  const { feed } = replay ?? {};
  const shiftStatus = replay?.state?.status;
  const { decisions: answers, selected: selectedOrder } = options;
  useEffect(() => {
    // While an order is open nothing else is recommended; the next one waits for the feed.
    // The feed kept from an earlier run is not a source of recommendations: only a running shift.
    if (status !== 'listening' || pending.current || selectedOrder || shiftStatus !== 'running') return;
    const order = nextRecommendation(feed ?? null, answers, announced.current);
    if (!order) return;
    const wait = lastRecommendAt.current + recommendationPauseMs - performance.now();
    if (wait > 0) {
      const timer = setTimeout(() => setRecheck(value => value + 1), wait);
      return () => clearTimeout(timer);
    }
    announced.current.add(order.order_id);
    lastRecommendAt.current = performance.now();
    latest.current.onSelectOrder(order);
    void announce(recommendationAnnouncement(order), { orderIds: [order.order_id], action: 'recommend' });
    // `announce` only reads refs and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, answers, status, recheck, selectedOrder, shiftStatus]);

  /** Writes a row of the contest log.csv; the phrase is stamped with the current feed time. */
  function record(speaker: 'driver' | 'assistant', text: string, at: number, meta: LogMeta = {}) {
    const sourceTs = latest.current.replay?.feed?.sourceTs;
    const ids = meta.orderIds?.length ? meta.orderIds : [null];
    for (const orderId of ids) {
      appendReplayLog({ speaker, action: speaker === 'driver' ? 'command' : meta.action ?? 'info', text, at, sourceTs, orderId, bid: meta.bid });
    }
  }

  async function announce(text: string, meta: LogMeta = {}) {
    const current = session.current;
    if (!current) return;
    setStatus('speaking');
    try {
      await current.speak(text, at => record('assistant', text, at, meta));
    } catch {
      setError('Не удалось озвучить ответ.');
    }
    if (session.current === current) setStatus('listening');
  }

  function setPending(value: Pending | null) {
    pending.current = value;
    session.current?.setConfirmationOnly(value !== null);
  }

  /** The order (and bid) a driver command is about, for the log's order_id and bid columns. */
  function commandMeta(command: NonNullable<ReturnType<typeof parseVoiceCommand>>, waiting: Pending | null): LogMeta {
    const { replay: current, selected, decisions } = latest.current;
    const byNumber = (n: number) => current ? orderByNumber(current, n, decisions) : undefined;
    const withOrder = (order?: HistoricalOrder, bid?: number): LogMeta =>
      ({ orderIds: order ? [order.order_id] : undefined, bid });
    switch (command.kind) {
      case 'select': return withOrder(byNumber(command.value));
      case 'first': case 'selectFirst': case 'takeFirst': return withOrder(byNumber(1));
      case 'takeNumber': return withOrder(byNumber(command.value));
      case 'take': case 'hide': return withOrder(selected);
      case 'bid': return withOrder(selected, command.value);
      case 'confirm': return waiting?.kind === 'accept' ? withOrder(waiting.order, waiting.price)
        : waiting?.kind === 'hide' ? withOrder(waiting.order) : {};
      default: return {};
    }
  }

  async function perform(action: Pending & { kind: 'accept' | 'hide' }) {
    const decision = action.kind === 'accept' ? 'accept' : 'decline';
    const error = await latest.current.onAnswer(action.order, decision, action.kind === 'accept' ? action.price : undefined);
    await announce(error ?? (action.kind === 'hide' ? 'Заказ скрыт.'
      : action.price !== undefined ? `Ставка ${action.price} рублей отправлена.` : 'Заказ принят.'),
    { orderIds: [action.order.order_id], bid: action.kind === 'accept' ? action.price : undefined });
  }

  async function handleCommand(text: string, at: number): Promise<boolean> {
    const command = parseVoiceCommand(text);
    if (!command) return false;
    const { replay: current, onSelectOrder: select, selected, decisions } = latest.current;
    if (!current) return true;
    const waiting = pending.current;
    record('driver', text, at, commandMeta(command, waiting));
    if (command.kind === 'cancel') {
      if (waiting) { setPending(null); await announce('Отменено.'); }
      return true;
    }
    if (command.kind === 'confirm') {
      if (!waiting) return true;
      setPending(null);
      if (waiting.kind === 'end') { current.end(); await announce('Закрываю смену.'); }
      else await perform(waiting);
      return true;
    }
    if (waiting) return true;
    const answerable = (order: HistoricalOrder | undefined) => {
      if (!order) return announce('Сначала выберите заказ.').then(() => undefined);
      if (decisions[order.order_id]) return announce('На этот заказ уже есть ответ.').then(() => undefined);
      return order;
    };
    switch (command.kind) {
      case 'status':
        await announce(shiftStatusText(current.state));
        return true;
      case 'start':
        current.start();
        await announce('Запускаю смену.');
        return true;
      case 'end':
        setPending({ kind: 'end' });
        await announce('Закрыть смену?');
        return true;
      case 'first':
      case 'selectFirst':
      case 'select': {
        const number = command.kind === 'select' ? command.value : 1;
        const order = orderByNumber(current, number, decisions);
        if (!order) { await announce('Заказа с таким номером нет.'); return true; }
        select(order);
        await announce(orderAnnouncement(order), { orderIds: [order.order_id], action: 'announce' });
        return true;
      }
      case 'take':
      case 'hide': {
        // One word acts on the order that is open now, with no extra question.
        const bare = !/\s/.test(text.trim());
        if (!selected) {
          if (!bare) await announce('Сначала выберите заказ.');
          return true;
        }
        if (decisions[selected.order_id]) { await announce('На этот заказ уже есть ответ.'); return true; }
        await perform({ kind: command.kind === 'take' ? 'accept' : 'hide', order: selected });
        return true;
      }
      case 'takeFirst':
      case 'takeNumber': {
        const order = command.kind === 'takeFirst' ? orderByNumber(current, 1, decisions)
          : orderByNumber(current, command.value, decisions);
        if (!order) { await announce('Заказа с таким номером нет.'); return true; }
        const target = await answerable(order);
        if (!target) return true;
        select(target);
        setPending({ kind: 'accept', order: target });
        await announce(`${orderAnnouncement(target)} ${target.passenger_price != null ? `Принять за ${target.passenger_price} рублей?` : 'Принять заказ?'}`,
          { orderIds: [target.order_id], action: 'announce' });
        return true;
      }
      case 'bid': {
        const target = await answerable(selected);
        if (!target) return true;
        setPending({ kind: 'accept', order: target, price: command.value });
        await announce(`Поставить ${command.value} рублей?`, { orderIds: [target.order_id], bid: command.value });
        return true;
      }
      default:
        return true;
    }
  }

  async function handleReply(reply: VoiceReply) {
    if (await handleCommand(reply.transcript, reply.endedAt ?? performance.now())) return;
    record('driver', reply.transcript, reply.endedAt ?? performance.now());
    if (reply.speak && reply.text) {
      const { replay: current, decisions } = latest.current;
      const orderIds = current ? [...new Set(spokenOrderIds(reply.text)
        .map(number => orderByNumber(current, number, decisions)?.order_id)
        .filter((id): id is string => typeof id === 'string'))] : [];
      await announce(reply.text, { orderIds });
    }
  }

  function upload(body: Uint8Array): Promise<VoiceReply> {
    const { replay: current } = latest.current;
    const driverId = current?.state?.driverId ?? current?.state?.prepared?.driverId;
    if (!driverId) return Promise.reject(new Error('driver_not_selected'));
    return requestReplayAudio(replayWsUrl(), getReplayToken(), driverId, body, current?.feed?.sourceTs);
  }

  function toggle() {
    if (session.current) { stop(); return; }
    setError('');
    if (!isReplayTokenValid(getReplayToken())) { setError(noToken); return; }
    let microphone: VoiceInput;
    try {
      // The microphone and audio context are requested inside the click gesture.
      microphone = prepareVoiceInput();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Микрофон недоступен.');
      return;
    }
    const voice = new VoiceSession(upload);
    session.current = voice;
    input.current = microphone;
    setStatus('loading');
    void voice.start(microphone, {
      status: value => { if (session.current === voice) setStatus(value); },
      partial: setHeard,
      command: text => { void handleCommand(text, performance.now()); },
      reply: handleReply,
      requestError: reason => {
        setError(reason ? errors[reason] ?? 'Не удалось выполнить голосовую команду.' : 'Речь не распознана.');
      },
      captureError: cause => {
        setError(cause instanceof Error ? cause.message : 'Ошибка микрофона.');
        if (session.current === voice) stop();
      },
    }).catch(cause => {
      if (session.current !== voice) return;
      setError(cause instanceof Error ? cause.message : 'Не удалось включить голос.');
      stop();
    });
  }

  const blocked = !replay ? 'Серверный прогон недоступен.' : !isReplayTokenValid(token) ? noToken : null;
  return { status, heard, error, blocked, toggle };
}
