import { afterEach, expect, it, vi } from 'vitest';
import { getInitialWsUrl } from './wsConfig';

afterEach(() => vi.unstubAllEnvs());

it.each(['development', 'production'])('starts with the secure Buddee URL in %s', (mode) => {
  vi.stubEnv('MODE', mode);
  vi.stubEnv('VITE_BUDDEE_WS_URL', undefined);
  expect(getInitialWsUrl()).toBe('wss://tymnyy.tw1.ru/ws/shift');
});

it('uses a configured URL and trims surrounding whitespace', () => {
  vi.stubEnv('VITE_BUDDEE_WS_URL', ' ws://localhost:8080/ws/shift  ');
  expect(getInitialWsUrl()).toBe('ws://localhost:8080/ws/shift');
});

it('uses the secure fallback when the override is blank', () => {
  vi.stubEnv('VITE_BUDDEE_WS_URL', '   ');
  expect(getInitialWsUrl()).toBe('wss://tymnyy.tw1.ru/ws/shift');
});
