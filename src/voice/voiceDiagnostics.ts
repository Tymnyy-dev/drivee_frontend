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
    return {
      commandId, replyId: replyId ?? null,
      speechEndToFinalMs: delta(speechEnd, command),
      manualStopToFinalMs: delta(manualStop, command),
      finalToReplyMs: delta(command, response),
      replyToPcmMs: delta(response, at('pcm-ready')),
      speechEndToGraphMs: delta(speechEnd, graph),
      speechEndToDeviceEstimateMs: delta(speechEnd, at('device-estimated')),
      cached: at('pcm-ready')?.detail?.cached ?? null,
    };
  });

  return { profile: import.meta.env.MODE, requestedThreads: 4, actualThreads, measurements };
}
