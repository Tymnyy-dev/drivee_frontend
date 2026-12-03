import type { OrderSnapshot } from '../types/ws';

export function spokenOrderAnnouncement(
  order: OrderSnapshot,
  recommended: boolean,
  bid: number | null,
): string {
  const label = recommended ? 'Выгодный заказ' : 'Заказ';
  const amount = recommended && bid != null && bid > 0
    ? `ставка ${bid} рублей`
    : order.passenger_price != null ? `${order.passenger_price} рублей` : null;
  const route = order.to_zone != null
    ? order.from_zone == null ? `до зоны ${order.to_zone}` : `зона ${order.from_zone} — зона ${order.to_zone}`
    : order.pickup_m != null ? `подача ${order.pickup_m} метров`
      : order.trip_distance_m != null ? `поездка ${order.trip_distance_m} метров` : null;
  return [label, amount, route].filter(part => part !== null).join(', ');
}
