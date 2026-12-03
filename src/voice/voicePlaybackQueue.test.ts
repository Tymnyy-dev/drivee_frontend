import { expect, it, vi } from 'vitest';
import { VoicePlaybackQueue, type SpeechPriority } from './voicePlaybackQueue';
import { resolveVoiceOrderTarget, type VoiceOrderContext } from './voiceOrderContext';

function job(priority: SpeechPriority, isCurrent = () => true) {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const play = vi.fn((_valid: () => boolean) => pending);
  return { priority, isCurrent, play, stop: vi.fn(), onSkip: vi.fn(), finish };
}

it('interrupts playback on recording, keeps only the latest alert and protects the command reply', async () => {
  const queue = new VoicePlaybackQueue();
  let current = 'A';
  const a = job('notification', () => current === 'A');
  const b = job('notification', () => current === 'B');
  const c = job('notification', () => current === 'C');
  const recommendation = job('recommendation');
  const reply = job('reply');
  queue.enqueue(a);
  queue.setRecording(true);
  expect(a.stop).toHaveBeenCalledOnce();
  current = 'B';
  queue.enqueue(b);
  current = 'C';
  queue.enqueue(c);
  queue.enqueue(recommendation);
  queue.enqueue(reply);
  queue.setRecording(false);
  expect(b.play).not.toHaveBeenCalled();
  expect(recommendation.play).not.toHaveBeenCalled();
  expect(reply.play).toHaveBeenCalledOnce();
  queue.enqueue(recommendation);
  a.finish();
  await Promise.resolve();
  expect(c.play).not.toHaveBeenCalled();
  expect(reply.stop).not.toHaveBeenCalled();
  reply.finish();
  await Promise.resolve();
  expect(c.play).toHaveBeenCalledOnce();
});

it.each([1, 5, 10])('invalidates notification audio at the same virtual boundary at %sx', (speed) => {
  vi.useFakeTimers();
  try {
    const queue = new VoicePlaybackQueue();
    const expiresAt = 6000;
    const started = Date.now();
    const now = () => (Date.now() - started) * speed;
    const notification = job('notification', () => now() < expiresAt);
    queue.enqueue(notification);
    const canPlay = notification.play.mock.calls[0][0];
    vi.advanceTimersByTime(6000 / speed - 1);
    queue.refresh();
    expect(canPlay()).toBe(true);
    vi.advanceTimersByTime(1);
    queue.refresh();
    expect(canPlay()).toBe(false);
    expect(notification.stop).toHaveBeenCalledOnce();
    expect(notification.onSkip).toHaveBeenCalledWith('expired-or-replaced');
  } finally {
    vi.useRealTimers();
  }
});

it('does not synthesize an expired queued alert and clears the queue on context reset', () => {
  const queue = new VoicePlaybackQueue();
  let valid = true;
  const expired = job('notification', () => valid);
  queue.setRecording(true);
  queue.enqueue(expired);
  valid = false;
  queue.setRecording(false);
  expect(expired.play).not.toHaveBeenCalled();
  expect(expired.onSkip).toHaveBeenCalledWith('stale-before-synthesis');
  const reply = job('reply');
  queue.enqueue(reply);
  queue.cancel('context-reset');
  expect(reply.stop).toHaveBeenCalledOnce();
});

it('prioritizes an alert over an ordinary recommendation', () => {
  const queue = new VoicePlaybackQueue();
  const recommendation = job('recommendation');
  const notification = job('notification');
  queue.enqueue(recommendation);
  queue.enqueue(notification);
  expect(recommendation.stop).toHaveBeenCalledOnce();
  expect(notification.play).toHaveBeenCalledOnce();
});

it('retains just the latest recommendation during capture and prunes expired alerts', async () => {
  const queue = new VoicePlaybackQueue();
  let valid = true;
  const alert = job('notification', () => valid);
  const old = job('recommendation');
  const latest = job('recommendation');
  const reply = job('reply');
  queue.setRecording(true);
  for (const entry of [alert, old, latest, reply]) queue.enqueue(entry);
  expect(latest.play).not.toHaveBeenCalled();
  valid = false;
  queue.refresh();
  expect(alert.onSkip).toHaveBeenCalledWith('expired-or-replaced');
  expect(old.onSkip).toHaveBeenCalledWith('replaced-in-queue');
  queue.setRecording(false);
  expect(reply.play).toHaveBeenCalledOnce();
  reply.finish();
  await Promise.resolve();
  expect(latest.play).toHaveBeenCalledOnce();
  expect(alert.play).not.toHaveBeenCalled();
});

it('pins A even when B becomes visible and rejects expiry and a changed generation', () => {
  const context: VoiceOrderContext = { sessionId: 1, generation: 2, capturedAt: 0,
    order: { orderId: 19, notificationId: 'A' } };
  expect(resolveVoiceOrderTarget(context, 2, () => true)).toEqual({ orderId: 19, status: 'available' });
  expect(resolveVoiceOrderTarget(context, 2, order => order.notificationId === 'B')).toEqual({
    orderId: 19, status: 'unavailable',
  });
  expect(resolveVoiceOrderTarget(context, 3, () => true)).toEqual({ orderId: 19, status: 'unavailable' });
  expect(resolveVoiceOrderTarget({ ...context, order: null }, 2, () => true)).toEqual({
    orderId: null, status: 'ambiguous',
  });
});
