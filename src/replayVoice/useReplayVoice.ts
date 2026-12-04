import { useCallback, useEffect, useRef, useState } from 'react';
import { orderedHistoricalFeed, type HistoricalOrder } from '../replay/replayFeed';
import { replayStatusLabels, replayWsUrl, type BroadcastState, type OfferDecision } from '../replay/replayProtocol';
import { getReplayToken, isReplayTokenValid, useReplayToken } from '../replay/replayToken';
import type { useServerReplay } from '../replay/useServerReplay';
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

/** Finds the card the driver means by its number in the feed. */
export function orderByNumber(replay: Pick<Replay, 'feed'>, number: number,
  decisions: Record<string, OfferDecision> = {}): HistoricalOrder | undefined {
  const { recommended, others } = orderedHistoricalFeed(replay.feed, decisions);
  return [...recommended, ...others][number - 1];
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

  async function announce(text: string) {
    const current = session.current;
    if (!current) return;
    setStatus('speaking');
    try {
      await current.speak(text);
    } catch {
      setError('Не удалось озвучить ответ.');
    }
    if (session.current === current) setStatus('listening');
  }

  function setPending(value: Pending | null) {
    pending.current = value;
    session.current?.setConfirmationOnly(value !== null);
  }

  async function perform(action: Pending & { kind: 'accept' | 'hide' }) {
    const decision = action.kind === 'accept' ? 'accept' : 'decline';
    const error = await latest.current.onAnswer(action.order, decision, action.kind === 'accept' ? action.price : undefined);
    await announce(error ?? (action.kind === 'hide' ? 'Заказ скрыт.'
      : action.price !== undefined ? `Ставка ${action.price} рублей отправлена.` : 'Заказ принят.'));
  }

  async function handleCommand(text: string): Promise<boolean> {
    const command = parseVoiceCommand(text);
    if (!command) return false;
    const { replay: current, onSelectOrder: select, selected, decisions } = latest.current;
    if (!current) return true;
    const waiting = pending.current;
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
        await announce(`Заказ ${number}.`);
        return true;
      }
      case 'take':
      case 'takeFirst':
      case 'takeNumber': {
        const order = command.kind === 'takeFirst' ? orderByNumber(current, 1, decisions)
          : command.kind === 'takeNumber' ? orderByNumber(current, command.value, decisions) : selected;
        if (command.kind !== 'take' && !order) { await announce('Заказа с таким номером нет.'); return true; }
        const target = await answerable(order);
        if (!target) return true;
        if (command.kind !== 'take') select(target);
        setPending({ kind: 'accept', order: target });
        await announce(target.passenger_price != null ? `Принять за ${target.passenger_price} рублей?` : 'Принять заказ?');
        return true;
      }
      case 'bid': {
        const target = await answerable(selected);
        if (!target) return true;
        setPending({ kind: 'accept', order: target, price: command.value });
        await announce(`Поставить ${command.value} рублей?`);
        return true;
      }
      case 'hide': {
        const target = await answerable(selected);
        if (!target) return true;
        setPending({ kind: 'hide', order: target });
        await announce('Скрыть?');
        return true;
      }
      default:
        return true;
    }
  }

  async function handleReply(reply: VoiceReply) {
    if (await handleCommand(reply.transcript)) return;
    if (reply.speak && reply.text) await announce(reply.text);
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
      command: text => { void handleCommand(text); },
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
