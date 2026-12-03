import { expect, it } from 'vitest';
import { DEFAULT_WS_URL, validateDriverCredentials, validateServiceCredentials } from './wsConfig';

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

it('uses the original numeric CSV driver only when the service actor is blank', () => {
  const token = 'test-service_' + 'x'.repeat(24);
  expect(validateServiceCredentials({ token, driverId: '' }, 701)).toEqual({ token, driverId: '701' });
  expect(validateServiceCredentials({ token, driverId: ' driver-701 ' }, 701)).toEqual({ token, driverId: 'driver-701' });
  expect(validateServiceCredentials({ token, driverId: '' })).toBeNull();
  expect(validateServiceCredentials({ token, driverId: '\n' }, 701)).toBeNull();
  expect(validateServiceCredentials({ token, driverId: 'x'.repeat(81) }, 701)).toBeNull();
  expect(validateServiceCredentials({ token, driverId: '' }, 0)).toBeNull();
});
