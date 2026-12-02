import { expect, it } from 'vitest';
import { mergeDriverState, type DriverState } from '../driverState';

it('merges each filter without restoring stale passenger or unrelated settings', () => {
  const initial: DriverState = {
    filters: { min_price: null, max_pickup_m: null, excluded_zones: [] },
    passenger_in_car: false,
  };
  const priced = mergeDriverState(initial, { filters: { min_price: 350 } });
  const limited = mergeDriverState(priced, { filters: { max_pickup_m: 0 } });
  const withPassenger = mergeDriverState(limited, { passenger_in_car: true });
  const excluded = mergeDriverState(withPassenger, { filters: { excluded_zones: [0, 42] } });
  expect(excluded).toEqual({
    filters: { min_price: 350, max_pickup_m: 0, excluded_zones: [0, 42] }, passenger_in_car: true,
  });
  expect(mergeDriverState(excluded, { filters: { min_price: null, max_pickup_m: null, excluded_zones: [] } }))
    .toEqual({ ...initial, passenger_in_car: true });
  expect(mergeDriverState(excluded, { filters: { min_price: 0 }, passenger_in_car: false }))
    .toEqual({ filters: { ...excluded.filters, min_price: 0 }, passenger_in_car: false });
});

it('keeps reference identity for repeated settings and omitted fields', () => {
  const current: DriverState = {
    filters: { min_price: 0, max_pickup_m: null, excluded_zones: [4, 5] },
    passenger_in_car: false,
  };
  expect(mergeDriverState(current, {})).toBe(current);
  expect(mergeDriverState(current, {
    filters: { ...current.filters, excluded_zones: [4, 5] }, passenger_in_car: false,
  })).toBe(current);
});
