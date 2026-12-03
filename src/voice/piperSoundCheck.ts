import type { PiperSpeechOutput } from './piperSpeechOutput';

export async function checkPiperSound(piper: Pick<PiperSpeechOutput, 'unlock' | 'prepare' | 'speak' | 'cancel'>) {
  let stage = 'Аудиовыход';
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        await piper.unlock();
        if (cancelled) return;
        stage = 'Подготовка Piper';
        await piper.prepare();
        if (cancelled) return;
        stage = 'Контрольная реплика';
        let signal = false;
        let completed = false;
        await piper.speak('Проверка звука Buddee.', {
          onOutputStart: () => { signal = true; },
          onOutputComplete: () => { completed = true; },
        });
        if (!signal) throw new Error('измеритель не зарегистрировал цифровой сигнал');
        if (!completed) throw new Error('воспроизведение прервалось');
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('истекло время ожидания')), 20_000);
      }),
    ]);
  } catch (error) {
    cancelled = true;
    piper.cancel();
    throw new Error(`${stage}: ${error instanceof Error ? error.message : 'неизвестная ошибка'}`);
  } finally {
    clearTimeout(timer);
  }
}
