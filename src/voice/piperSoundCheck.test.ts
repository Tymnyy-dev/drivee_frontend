import { expect, it, vi } from 'vitest';
import { checkPiperSound } from './piperSoundCheck';
import type { PiperSpeechOutput } from './piperSpeechOutput';

function output() {
  return {
    unlock: vi.fn<PiperSpeechOutput['unlock']>().mockResolvedValue(undefined),
    prepare: vi.fn<PiperSpeechOutput['prepare']>().mockResolvedValue({ threads: 1, modelReadyMs: 1, readyMs: 1 }),
    speak: vi.fn<PiperSpeechOutput['speak']>(),
    cancel: vi.fn(),
  };
}

it('resumes audio before preparing and requires a measured, completed control phrase', async () => {
  const piper = output();
  piper.speak.mockImplementation(async (_text, options) => {
    options?.onOutputStart?.(10);
    options?.onOutputComplete?.();
  });
  await checkPiperSound(piper);
  expect(piper.unlock.mock.invocationCallOrder[0]).toBeLessThan(piper.prepare.mock.invocationCallOrder[0]);
  expect(piper.cancel).not.toHaveBeenCalled();
});

it('reports a suspended AudioContext at the output stage and never synthesizes', async () => {
  const piper = output();
  piper.unlock.mockRejectedValue(new Error('AudioContext: suspended'));
  await expect(checkPiperSound(piper)).rejects.toThrow('Аудиовыход: AudioContext: suspended');
  expect(piper.prepare).not.toHaveBeenCalled();
  expect(piper.speak).not.toHaveBeenCalled();
});

it('does not treat a resolved synthesis with no meter signal as success', async () => {
  const piper = output();
  piper.speak.mockResolvedValue(undefined);
  await expect(checkPiperSound(piper)).rejects.toThrow('измеритель не зарегистрировал цифровой сигнал');
});


it('supports 12 consecutive control phrase syntheses and recovers after a synthesis error', async () => {
  const piper = output();
  let call = 0;
  piper.speak.mockImplementation(async (_text, options) => {
    call++;
    if (call === 2) throw new Error('Фонемизация: Aborted(OOM)');
    options?.onOutputStart?.(10);
    options?.onOutputComplete?.();
  });

  await checkPiperSound(piper);
  await expect(checkPiperSound(piper)).rejects.toThrow('Контрольная реплика: Фонемизация: Aborted(OOM)');
  for (let i = 0; i < 10; i++) {
    await checkPiperSound(piper);
  }
  expect(piper.speak).toHaveBeenCalledTimes(12);
});
