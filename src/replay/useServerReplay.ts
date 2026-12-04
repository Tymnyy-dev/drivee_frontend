import { useEffect, useRef, useState } from 'react';
import { initialReplaySnapshot, ReplayClient } from './replayClient';
import { replayWsUrl } from './replayProtocol';

export function getReplayMode(search: string): 'server' | 'csv' {
  return new URLSearchParams(search).get('replay') === 'csv' ? 'csv' : 'server';
}

export function useServerReplay(enabled: boolean) {
  const clientRef = useRef<ReplayClient | null>(null);
  const [snapshot, setSnapshot] = useState(initialReplaySnapshot);

  useEffect(() => {
    if (!enabled) return;
    const url = replayWsUrl();
    const client = new ReplayClient(url, setSnapshot);
    clientRef.current = client;
    client.connect();
    return () => {
      clientRef.current = null;
      client.disconnect();
    };
  }, [enabled]);

  return enabled ? { ...snapshot, start: () => void clientRef.current?.start(), end: () => void clientRef.current?.end(),
    answer: (orderId: string, decision: 'accept' | 'decline', price?: number) =>
      clientRef.current?.answer(orderId, decision, price) ?? Promise.resolve('Нет связи с сервером.') } : null;
}
