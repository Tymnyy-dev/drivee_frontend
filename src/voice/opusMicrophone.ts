import workletUrl from './opusCapture.worklet.js?url&no-inline';

export interface OpusMicrophone {
  start(): void;
  flush(): Promise<void>;
  close(): void;
}

export async function prepareOpusMicrophone(sampleRate: number, onSamples: (samples: Float32Array) => void,
  onError: (message: string) => void, signal: AbortSignal): Promise<OpusMicrophone> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined' ||
      typeof AudioWorkletNode === 'undefined') throw new Error('Захват микрофона недоступен.');
  let context: AudioContext | undefined;
  let stream: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let worklet: AudioWorkletNode | undefined;
  let flush: Promise<void> | undefined;
  let resolveFlush: (() => void) | undefined;
  let rejectFlush: ((error: Error) => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    clearTimeout(timeout);
    rejectFlush?.(new Error('Захват микрофона завершён.'));
    source?.disconnect();
    worklet?.port.close();
    worklet?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  };

  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      throw new Error('Нет доступа к микрофону. Проверьте разрешение браузера.');
    }
    if (closed) stream.getTracks().forEach(track => track.stop());
    signal.throwIfAborted();
    context = new AudioContext({ sampleRate });
    if (context.sampleRate !== sampleRate) throw new Error('Микрофон не поддерживает частоту Opus-энкодера.');
    await context.audioWorklet.addModule(workletUrl);
    signal.throwIfAborted();
    await context.resume();
    signal.throwIfAborted();
    source = context.createMediaStreamSource(stream);
    worklet = new AudioWorkletNode(context, 'opus-capture', { channelCount: 1, numberOfOutputs: 0 });
    worklet.port.onmessage = ({ data }) => {
      if (closed) return;
      if (data instanceof Float32Array) onSamples(data);
      if (data === 'flushed') {
        clearTimeout(timeout);
        resolveFlush?.();
      }
    };
    worklet.onprocessorerror = () => onError('Ошибка захвата микрофона.');
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => { if (!closed) onError('Микрофон отключён.'); }, { once: true });
    }
    return {
      start: () => { if (!closed && source && worklet) source.connect(worklet); },
      flush: () => flush ??= new Promise<void>((resolve, reject) => {
        if (closed || !worklet) {
          reject(new Error('Захват микрофона завершён.'));
          return;
        }
        resolveFlush = resolve;
        rejectFlush = reject;
        timeout = setTimeout(() => reject(new Error('Микрофон не завершил передачу аудио.')), 2000);
        worklet.port.postMessage('flush');
      }),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
