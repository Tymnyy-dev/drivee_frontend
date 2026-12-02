import { expect, it } from 'vitest';
import { collectVoiceDiagnostics } from './voiceDiagnostics';

it('pairs reply stages and keeps manual and estimated speech timings distinct', () => {
  const mark = (stage: string, startTime: number, detail: object) =>
    ({ name: `buddee.voice.${stage}`, startTime, detail });
  const command = { commandId: 'drv_1' };
  const reply = { ...command, replyId: 'reply_3' };
  const [sample] = collectVoiceDiagnostics([
    mark('prepared', 1, { threads: 4 }),
    mark('speech-end-estimated', 100, command),
    mark('manual-stop', 160, command),
    mark('vosk-final', 300, command),
    mark('command-resolved', 302, { ...command, originalText: 'из ключи зону 37',
      resolution: { status: 'resolved', reason: 'known-vosk-split' }, resolverMs: 0.1 }),
    mark('reply-received', 305, { ...command, replyId: 'reply_2' }),
    mark('reply-received', 310, reply),
    mark('pcm-ready', 650, { ...reply, cached: false }),
    mark('graph-signal', 700, reply),
  ]).measurements;
  expect(sample).toMatchObject({
    replyId: 'reply_3', speechEndToFinalMs: 200, manualStopToFinalMs: 140,
    finalToReplyMs: 10, replyToPcmMs: 340, speechEndToGraphMs: 600,
    speechEndToDeviceEstimateMs: null, cached: false,
    interpretation: { originalText: 'из ключи зону 37', resolverMs: 0.1 },
  });
});
