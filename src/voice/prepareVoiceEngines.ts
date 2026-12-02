export async function prepareVoiceEngines<P>(
  piper: { unlock: () => Promise<unknown>; prepare: () => Promise<P> },
  vosk: { prepare: () => Promise<void>; state: string },
): Promise<P | undefined> {
  const [audio, output, input] = await Promise.allSettled([piper.unlock(), piper.prepare(), vosk.prepare()]);
  if (audio.status === 'rejected') throw audio.reason;
  if (output.status === 'rejected') throw output.reason;
  if (input.status === 'rejected') throw input.reason;
  return vosk.state === 'ready' ? output.value : undefined;
}
