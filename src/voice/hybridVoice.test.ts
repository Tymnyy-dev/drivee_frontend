import { expect, it } from 'vitest';
import { selectRecognitionEngine, VoiceTurnOwner } from './hybridVoice';
import { maySpeakReply } from './voiceReplyPolicy';

it('prefers Whisper in Auto only when the authorized context and Opus path are candidates', () => {
  expect(selectRecognitionEngine('auto', true, true, true, false)).toBe('whisper');
  expect(selectRecognitionEngine('auto', true, false, true, false)).toBe('vosk');
  expect(selectRecognitionEngine('auto', true, true, false, false)).toBe('vosk');
  expect(selectRecognitionEngine('auto', true, true, true, true)).toBe('vosk');
  expect(selectRecognitionEngine('whisper', true, false, true, false)).toBeNull();
  expect(selectRecognitionEngine('vosk', true, true, true, false)).toBe('vosk');
  expect(selectRecognitionEngine('auto', false, false, false, false)).toBe('vosk');
});

it('keeps one owner per phrase and rejects duplicate or stale callbacks', () => {
  const owner = new VoiceTurnOwner();
  const whisper = owner.begin('drv_1', 'whisper')!;
  expect(owner.begin('drv_2', 'vosk')).toBeUndefined();
  expect(owner.consume(whisper, 'vosk')).toBe(false);
  expect(owner.consume(whisper, 'whisper')).toBe(true);
  expect(owner.consume(whisper, 'whisper')).toBe(false);
  owner.clear();
  const vosk = owner.begin('drv_2', 'vosk')!;
  owner.clear(whisper);
  expect(owner.consume(whisper, 'whisper')).toBe(false);
  expect(owner.consume(vosk, 'whisper')).toBe(false);
  expect(owner.consume(vosk, 'vosk')).toBe(true);
});

it('uses Piper only for the current command with sound enabled and no passenger', () => {
  expect(maySpeakReply(true, true, true, false, 'drv_1', 'drv_1')).toBe(true);
  expect(maySpeakReply(true, true, false, false, 'drv_1', 'drv_1')).toBe(false);
  expect(maySpeakReply(true, true, true, true, 'drv_1', 'drv_1')).toBe(false);
  expect(maySpeakReply(true, true, true, false, 'drv_1', 'drv_2')).toBe(false);
});
