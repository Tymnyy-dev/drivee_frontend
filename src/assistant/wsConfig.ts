export const DEFAULT_WS_URL = 'wss://tymnyy.tw1.ru/ws/shift';
export const driverProtocol = 'buddee.driver.v1';
export type WsAuthMode = 'driver' | 'service';

export interface DriverCredentials {
  token: string;
  driverId: string;
}

export function validateDriverCredentials({ token, driverId }: DriverCredentials): DriverCredentials | null {
  const normalized = { token: token.trim(), driverId: driverId.trim() };
  return /^[A-Za-z0-9_-]{24,}$/.test(normalized.token) && normalized.driverId &&
    normalized.driverId.length <= 80 && !/[\u0000-\u001f\u007f]/.test(normalized.driverId)
    ? normalized : null;
}

export function validateServiceCredentials(
  { token, driverId }: DriverCredentials,
  csvDriverId?: number,
): DriverCredentials | null {
  if (/[\u0000-\u001f\u007f]/.test(driverId)) return null;
  const fallback = csvDriverId !== undefined && Number.isSafeInteger(csvDriverId) && csvDriverId > 0
    ? String(csvDriverId) : '';
  return validateDriverCredentials({ token, driverId: driverId.trim() || fallback });
}
