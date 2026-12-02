import type { DriverFilters } from '../types/ws';

export interface DriverState {
  filters: DriverFilters;
  passenger_in_car: boolean;
}

export function mergeDriverState(
  current: DriverState,
  patch: { filters?: Partial<DriverFilters>; passenger_in_car?: boolean },
): DriverState {
  const filters = { ...current.filters, ...patch.filters };
  const { excluded_zones } = current.filters;
  const filtersChanged = filters.min_price !== current.filters.min_price ||
    filters.max_pickup_m !== current.filters.max_pickup_m ||
    filters.excluded_zones.length !== excluded_zones.length ||
    filters.excluded_zones.some((zone, index) => zone !== excluded_zones[index]);
  const passenger_in_car = patch.passenger_in_car ?? current.passenger_in_car;
  if (!filtersChanged && passenger_in_car === current.passenger_in_car) return current;
  return { filters: filtersChanged ? filters : current.filters, passenger_in_car };
}
