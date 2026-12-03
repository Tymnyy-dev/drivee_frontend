import { expect, it } from 'vitest';
import { DEFAULT_WS_URL, validateDriverCredentials } from './wsConfig';

it('pins authenticated assistant traffic to the production assistant path', () => {
  expect(DEFAULT_WS_URL).toBe('wss://tymnyy.tw1.ru/ws/shift');
});

it('trims credentials and preserves a string ID', () => {
  const fakeToken = 'test-driver_' + 'a'.repeat(24);
  expect(validateDriverCredentials({ token: ` ${fakeToken} `, driverId: ' 000001 ' }))
    .toEqual({ token: fakeToken, driverId: '000001' });
});

it.each(['', 'short', 'punctuation-is-not-valid.*', 'leading bearer with spaces'])(
  'rejects an absent or malformed token',
  token => expect(validateDriverCredentials({ token, driverId: 'driver-test' })).toBeNull(),
);
