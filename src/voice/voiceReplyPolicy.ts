export function maySpeakReply(
  ready: boolean,
  speak: boolean | undefined,
  soundEnabled: boolean,
  passengerInCar: boolean,
  commandId: string | undefined,
  activeCommandId: string | null,
): boolean {
  return ready && speak !== false && soundEnabled && !passengerInCar &&
    (!commandId?.startsWith('drv_') || commandId === activeCommandId);
}
