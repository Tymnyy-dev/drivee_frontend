export const DEFAULT_WS_URL = 'wss://tymnyy.tw1.ru/ws/shift';

export function getInitialWsUrl(): string {
  return import.meta.env.VITE_BUDDEE_WS_URL?.trim() || DEFAULT_WS_URL;
}
