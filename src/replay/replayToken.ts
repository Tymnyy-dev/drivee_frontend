import { useSyncExternalStore } from 'react';

// The service token lives only in memory of this page: never in storage, URL, logs or the build.
let token = '';
const listeners = new Set<() => void>();

export function getReplayToken(): string {
  return token;
}

export function setReplayToken(value: string): void {
  const next = value.trim();
  if (next === token) return;
  token = next;
  listeners.forEach(listener => listener());
}

export function isReplayTokenValid(value: string): boolean {
  return /^[A-Za-z0-9_-]{24,}$/.test(value);
}

export function useReplayToken(): string {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getReplayToken,
    getReplayToken,
  );
}
