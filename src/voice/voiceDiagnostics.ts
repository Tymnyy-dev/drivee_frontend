type VoiceMark = Pick<PerformanceMark, 'name' | 'startTime' | 'detail'>;

export const isVoiceTestProfile = import.meta.env.MODE === 'voice-native' || import.meta.env.MODE === 'voice-adaptive';

export function collectVoiceDiagnostics(marks: readonly VoiceMark[]) {
  const voice = marks.filter(mark => mark.name.startsWith('buddee.voice.'));
  const actualThreads = voice.filter(mark => mark.name === 'buddee.voice.prepared').at(-1)?.detail?.threads ?? null;
  const commands = voice.filter(mark => mark.name === 'buddee.voice.vosk-final').slice(-8).reverse();
  const measurements = commands.map(command => {
    const commandId = command.detail.commandId;
    const related = voice.filter(mark => mark.detail?.commandId === commandId);
    const graph = related.find(mark => mark.name === 'buddee.voice.graph-signal');
    const replyId = graph?.detail.replyId ?? related.find(mark => mark.name === 'buddee.voice.reply-received')?.detail.replyId;
    const at = (stage: string) => related.find(mark =>
      mark.name === `buddee.voice.${stage}` && (!mark.detail?.replyId || mark.detail.replyId === replyId));
    const delta = (start: VoiceMark | undefined, end: VoiceMark | undefined) =>
      start && end ? Math.round((end.startTime - start.startTime) * 10) / 10 : null;
    const speechEnd = at('speech-end-estimated');
    const manualStop = at('manual-stop');
    const response = at('reply-received');
    const interpretation = at('command-resolved')?.detail;
    return {
      commandId, replyId: replyId ?? null,
      speechEndToFinalMs: delta(speechEnd, command),
      manualStopToFinalMs: delta(manualStop, command),
      finalToReplyMs: delta(command, response),
      replyToPcmMs: delta(response, at('pcm-ready')),
      speechEndToGraphMs: delta(speechEnd, graph),
      speechEndToDeviceEstimateMs: delta(speechEnd, at('device-estimated')),
      cached: at('pcm-ready')?.detail?.cached ?? null,
      speechRate: at('pcm-ready')?.detail?.speechRate ?? null,
      orderContext: at('order-context')?.detail ?? null,
      playbackSkipped: related.filter(mark => mark.name === 'buddee.voice.playback-skipped').map(mark => mark.detail),
      interpretation: interpretation ? {
        originalText: interpretation.originalText,
        resolution: interpretation.resolution,
        resolverMs: interpretation.resolverMs,
      } : null,
    };
  });

  const notifications = voice.filter(mark => mark.name === 'buddee.voice.notification-output' || mark.name === 'buddee.voice.notification-received' ||
    (mark.name === 'buddee.voice.playback-skipped' && mark.detail?.notificationId))
    .slice(-12).map(mark => ({ stage: mark.name, ...mark.detail }));
  return { profile: import.meta.env.MODE, requestedThreads: 4, actualThreads, measurements, notifications };
}

export function shareableVoiceDiagnostics(marks: readonly VoiceMark[]) {
  const stages = new Set([
    'capture-open', 'capture-meter', 'capture-closed', 'speech-end-estimated', 'manual-stop',
    'vosk-final', 'command-dispatch', 'ws-sent', 'reply-received', 'playback-skipped',
    'playback-waiting-mic', 'piper-start', 'pcm-ready', 'graph-signal', 'output-interrupted', 'prepared',
    'passenger-changed', 'sound-changed', 'state-sent', 'state-synced',
    'ws-notification-sent', 'ws-assistant-message',
  ]);
  const fields = ['captureId', 'deviceRate', 'contextRate', 'adaptive', 'rms', 'peak', 'noise', 'silenceMs',
    'lastSpeechMs', 'hint', 'hasFinal', 'notification', 'threads', 'passengerInCar', 'soundEnabled', 'speak',
    'hasFilters', 'hasReplyTo', 'isNotificationReply', 'correlated'];
  const reasons = new Set(['automatic', 'manual', 'pause', 'cancel', 'error', 'sound-disabled', 'passenger',
    'server-speak-disabled', 'piper-not-ready', 'stale-command', 'generation-mismatch', 'piper-error', 'recording', 'recording-start',
    'expired-or-replaced', 'stale-before-queue', 'stale-before-synthesis', 'stale-during-playback-preparation',
    'replaced-in-queue', 'higher-priority', 'context-reset', 'connection-lost', 'new-command', 'left-voice-screen']);
  return {
    profile: import.meta.env.MODE,
    events: marks.filter(mark => mark.name.startsWith('buddee.voice.') && stages.has(mark.name.slice(13)))
      .slice(-120).map(mark => {
        const detail = mark.detail ?? {};
        const scalar = Object.fromEntries(fields.filter(key => detail[key] === null ||
          typeof detail[key] === 'number' || typeof detail[key] === 'boolean').map(key => [key, detail[key]]));
        const commandId = /^drv_\d+$/.test(detail.commandId) ? detail.commandId : undefined;
        const replyId = /^reply_\d+$/.test(detail.replyId) ? detail.replyId : undefined;
        const source = detail.source === 'mock' || detail.source === 'ws' ? detail.source : undefined;
        const reason = reasons.has(detail.reason) ? detail.reason : undefined;
        return { stage: mark.name.slice(13), atMs: Math.round(mark.startTime), commandId, replyId, source, reason, ...scalar };
      }),
  };
}
