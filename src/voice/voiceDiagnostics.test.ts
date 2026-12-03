import { expect, it } from 'vitest';
import { collectVoiceDiagnostics, shareableVoiceDiagnostics } from './voiceDiagnostics';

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

it('exports only opted-in numeric metrics, anonymous IDs and known reasons', () => {
  const details = { rms: .01, silenceMs: 270, text: 'private speech',
    orderId: 999888, headers: { Authorization: 'test-token' }, reason: 'private', replyId: 'reply_5' };
  const output = shareableVoiceDiagnostics([
    { name: 'buddee.voice.capture-meter', startTime: 10, detail: details },
    { name: 'buddee.voice.playback-skipped', startTime: 20, detail: { ...details, reason: 'server-speak-disabled' } },
    { name: 'buddee.voice.capture-closed', startTime: 30, detail: { captureId: 1, reason: 'manual', hasFinal: true } },
  ]);
  expect(output.events).toHaveLength(3);
  expect(output.events[1]).toMatchObject({ reason: 'server-speak-disabled', replyId: 'reply_5' });
  expect(output.events[2]).toMatchObject({ reason: 'manual', hasFinal: true });
  expect(JSON.stringify(output)).not.toMatch(/private|999888|Authorization|test-token/);
});


it('exports notification correlation without event ids, order ids or reply text', () => {
  const result = shareableVoiceDiagnostics([
    { name: 'buddee.voice.ws-notification-sent', startTime: 10, detail: { generation: 3, event_id: '3:notif_42' } },
    { name: 'buddee.voice.ws-assistant-message', startTime: 20, detail: {
      hasReplyTo: true, correlated: false, isNotificationReply: false, speak: true, reason: 'generation-mismatch',
      reply_to_event_id: '1:notif_42', text: 'Выгодный заказ', orderId: 101,
    } },
    { name: 'buddee.voice.ws-assistant-message', startTime: 30, detail: {
      hasReplyTo: true, correlated: true, isNotificationReply: true, speak: true,
    } },
    { name: 'buddee.voice.playback-skipped', startTime: 40, detail: {
      reason: 'stale-command', notification: false, speak: true,
    } },
  ]);
  expect(result.events.map(event => event.stage)).toEqual([
    'ws-notification-sent', 'ws-assistant-message', 'ws-assistant-message', 'playback-skipped',
  ]);
  expect(result.events[1]).toMatchObject({ correlated: false, isNotificationReply: false, reason: 'generation-mismatch', speak: true });
  expect(result.events[2]).toMatchObject({ correlated: true, isNotificationReply: true, speak: true });
  expect(result.events[3]).toMatchObject({ reason: 'stale-command', notification: false });
  expect(JSON.stringify(result)).not.toMatch(/notif_|Выгодный|orderId|101/);
});

it('exports passenger, sound, state-sync stages and policy fields in shareable diagnostics', () => {
  const result = shareableVoiceDiagnostics([
    { name: 'buddee.voice.passenger-changed', startTime: 100, detail: { passengerInCar: false } },
    { name: 'buddee.voice.sound-changed', startTime: 110, detail: { soundEnabled: true } },
    { name: 'buddee.voice.state-sent', startTime: 120, detail: { passengerInCar: false } },
    { name: 'buddee.voice.state-synced', startTime: 130, detail: { passengerInCar: false, hasFilters: true } },
    {
      name: 'buddee.voice.playback-skipped',
      startTime: 140,
      detail: {
        commandId: 'drv_4',
        replyId: 'reply_16',
        source: 'ws',
        reason: 'passenger',
        passengerInCar: true,
        soundEnabled: true,
        speak: true,
      },
    },
  ]);
  expect(result.events.map((e) => e.stage)).toEqual([
    'passenger-changed',
    'sound-changed',
    'state-sent',
    'state-synced',
    'playback-skipped',
  ]);
  expect(result.events[4]).toMatchObject({
    passengerInCar: true,
    soundEnabled: true,
    speak: true,
    reason: 'passenger',
  });
});
