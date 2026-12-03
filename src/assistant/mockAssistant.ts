import type { AssistantApi, AssistantBusEvent, AssistantPlugin } from '../types/simulator';
import type { DriverFilters, OrderSnapshot } from '../types/ws';
import { resolveClarification, resolveDriverCommand, type CommandResolution, type MissingParameter } from './commandResolver';
import { isVoiceTestProfile } from '../voice/voiceDiagnostics';
import type { VoiceOrderTarget } from '../voice/voiceOrderContext';

function formatPriceRub(price: number | null): string {
  return price != null ? `${price} ₽` : 'цена не указана';
}

function formatShortOrderLine(order: OrderSnapshot, pickupM: number | null): string {
  const toPart = order.to_zone != null ? `зона ${order.to_zone}` : 'маршрут';
  const pickup = pickupM == null ? 'подача неизвестна' : `подача ${(pickupM / 1000).toFixed(1)} км`;
  const pricePart = order.passenger_price != null ? `${order.passenger_price} руб` : '';
  return `${toPart}, ${pickup}, ${pricePart}`.trim();
}

function spokenQuantity(value: number, forms: [string, string, string]): string {
  const last = value % 10;
  const endsInTeen = value % 100 >= 11 && value % 100 <= 14;
  const form = !Number.isInteger(value) ? forms[1]
    : endsInTeen ? forms[2] : last === 1 ? forms[0] : last >= 2 && last <= 4 ? forms[1] : forms[2];
  return `${String(value).replace('.', ',')} ${form}`;
}

function speakNotification(order: OrderSnapshot, pickupM: number | null): string {
  const price = order.passenger_price;
  return [
    price == null ? null : spokenQuantity(price, ['рубль', 'рубля', 'рублей']),
    pickupM == null ? null : `подача ${spokenQuantity(pickupM, ['метр', 'метра', 'метров'])}`,
  ].filter(Boolean).join(', ') || (order.to_zone == null ? 'Новый заказ' : `Новый заказ, зона ${order.to_zone}`);
}

export function getMockFilterReason(
  order: OrderSnapshot,
  filters: DriverFilters,
  price = order.passenger_price,
  pickupM = order.pickup_m,
): string | null {
  if (filters.min_price != null && price != null && price < filters.min_price) {
    return `Цена ${formatPriceRub(price)} ниже порога ${filters.min_price} ₽`;
  }
  if (filters.max_pickup_m != null && pickupM != null && pickupM > filters.max_pickup_m) {
    return `Подача ${(pickupM / 1000).toFixed(1)} км > ${(filters.max_pickup_m / 1000).toFixed(1)} км`;
  }
  if (order.to_zone != null && filters.excluded_zones.includes(order.to_zone)) {
    return `Зона назначения ${order.to_zone} исключена`;
  }
  return null;
}

export class MockAssistant implements AssistantPlugin {
  readonly name = 'MockAssistant (локальный демо-помощник)';

  private filters: DriverFilters = {
    min_price: null,
    max_pickup_m: null,
    excluded_zones: [],
  };

  private passengerInCar = false;
  private announcedOrderIds = new Set<number>();
  private lastOrdersById = new Map<number, OrderSnapshot>();
  private activeNotificationId: number | null = null;
  private lastAnnouncedId: number | null = null;
  private clarification: { expected: MissingParameter; expiresAt: number } | null = null;

  clearClarification(): void {
    this.clarification = null;
  }

  reset(): void {
    this.clearClarification();
    this.announcedOrderIds.clear();
    this.lastOrdersById.clear();
    this.activeNotificationId = null;
    this.lastAnnouncedId = null;
  }

  restoreOrders(orders: OrderSnapshot[], notification: OrderSnapshot | null): void {
    for (const order of orders) this.lastOrdersById.set(order.order_id, order);
    if (notification) {
      this.lastOrdersById.set(notification.order_id, notification);
      this.activeNotificationId = notification.order_id;
    }
  }

  onEvent(event: AssistantBusEvent, api: AssistantApi): void {
    switch (event.type) {
      case 'shift_start': {
        this.reset();
        this.filters = { ...event.filters, excluded_zones: [...event.filters.excluded_zones] };
        this.passengerInCar = event.passenger_in_car;
        if (!event.silentRestore) api.say({
          action: 'info',
          text: 'Смена началась, я на связи',
          speak: !this.passengerInCar,
          ts: event.ts,
        });
        break;
      }

      case 'driver_state_changed': {
        this.filters = { ...event.filters, excluded_zones: [...event.filters.excluded_zones] };
        this.passengerInCar = event.passenger_in_car;
        break;
      }

      case 'shift_end':
        this.reset();
        break;

      case 'feed_update': {
        this.handleFeedUpdate(event, api);
        break;
      }

      case 'notification': {
        this.activeNotificationId = event.order_id;
        const orderSnapshot: OrderSnapshot = event.order ?? {
          order_id: event.order_id,
          pickup_m: event.pickup_m,
          from_zone: null,
          to_zone: null,
          trip_distance_m: null,
          trip_duration_s: null,
          passenger_price: event.price,
          recommended_price: null,
          created_ts: null,
        };
        this.lastOrdersById.set(event.order_id, orderSnapshot);

        const skipReason = getMockFilterReason(orderSnapshot, this.filters, event.price, event.pickup_m);
        if (skipReason) {
          api.markSkipped([{ order_id: event.order_id, reason: skipReason }], event.ts);
          return;
        }

        const suggestedBid =
          orderSnapshot.recommended_price != null &&
          (event.price == null || orderSnapshot.recommended_price > event.price)
            ? orderSnapshot.recommended_price
            : event.price;

        this.announcedOrderIds.add(event.order_id);
        this.lastAnnouncedId = event.order_id;
        api.say({
          action: 'recommend',
          order_id: event.order_id,
          bid: suggestedBid,
          text: `Уведомление: ${formatShortOrderLine(orderSnapshot, event.pickup_m)}, бери`,
          spokenText: speakNotification(orderSnapshot, event.pickup_m),
          notificationId: event.event_id,
          speak: !this.passengerInCar,
          ts: event.ts,
        });
        break;
      }

      case 'notification_expired': {
        if (this.activeNotificationId === event.order_id) {
          this.activeNotificationId = null;
        }
        break;
      }

      case 'driver_utterance': {
        const startedAt = performance.now();
        const resolution = this.interpretCommand(event.text, startedAt);
        if (isVoiceTestProfile) {
          performance.mark('buddee.voice.command-resolved', { detail: {
            commandId: event.event_id, originalText: event.text, resolution,
            resolverMs: performance.now() - startedAt,
          } });
        }
        this.handleDriverCommand(resolution, event.ts, api, event.order_id ?? event.active_notification_order_id, event.voiceTarget);
        break;
      }

      case 'order_added':
      case 'order_removed':
        break;
    }
  }

  private handleFeedUpdate(
    event: Extract<AssistantBusEvent, { type: 'feed_update' }>,
    api: AssistantApi
  ): void {
    const skipped: Array<{ order_id: number; reason: string }> = [];
    let bestCandidate: OrderSnapshot | null = null;
    let bestScore = -Infinity;

    for (const order of event.orders) {
      this.lastOrdersById.set(order.order_id, order);
      const reason = getMockFilterReason(order, this.filters);
      if (reason) {
        skipped.push({ order_id: order.order_id, reason });
        continue;
      }
      if (order.pickup_m != null && order.trip_distance_m != null && order.passenger_price != null &&
          !this.announcedOrderIds.has(order.order_id)) {
        const price = order.passenger_price;
        const distKm = Math.max(1, (order.trip_distance_m + order.pickup_m) / 1000);
        const score = price / distKm;
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = order;
        }
      }
    }

    if (skipped.length > 0) {
      api.markSkipped(skipped, event.ts);
    }

    if (bestCandidate) {
      this.announcedOrderIds.add(bestCandidate.order_id);
      this.lastAnnouncedId = bestCandidate.order_id;
      const isStrong = bestScore >= 35;
      api.say({
        action: isStrong ? 'recommend' : 'announce',
        order_id: bestCandidate.order_id,
        bid: bestCandidate.passenger_price,
        text: `${formatShortOrderLine(bestCandidate, bestCandidate.pickup_m)}${
          isStrong ? ', выгодно' : ''
        }`,
        speak: !this.passengerInCar,
        ts: event.ts,
      });
    }
  }

  private interpretCommand(text: string, now: number): CommandResolution {
    const pending = this.clarification;
    const active = pending && now < pending.expiresAt ? pending : null;
    this.clearClarification();

    if (active && /^(?:нет|не надо)[.!]*$/i.test(text.trim())) return { status: 'cancelled' };
    const resolution = resolveDriverCommand(text);
    if (resolution.status === 'missing') {
      this.clarification = { expected: resolution, expiresAt: now + 15_000 };
    } else if (resolution.status === 'unknown' && active) {
      const result = resolveClarification(text, active.expected);
      if (result) return result;
      this.clarification = active;
      return active.expected;
    }
    return resolution;
  }

  private handleDriverCommand(
    resolution: CommandResolution,
    ts: string,
    api: AssistantApi,
    activeNotifId: number | null,
    voiceTarget?: VoiceOrderTarget,
  ): void {
    if (resolution.status !== 'resolved') {
      let reply = 'Команда не распознана';
      if (resolution.status === 'missing') {
        reply = {
          amount: 'Какую минимальную цену установить?',
          distance: 'Укажите максимальную подачу в метрах или километрах',
          'distance-value': 'Какое максимальное расстояние подачи установить?',
          unit: resolution.parameter === 'unit' && resolution.value === 2
            ? 'Двух метров или километров?' : 'Уточните единицу расстояния: метры или километры',
          zone: resolution.parameter === 'zone' && resolution.exclude ? 'Какую зону исключить?' : 'Какую зону вернуть?',
        }[resolution.parameter];
      } else if (resolution.status === 'ambiguous') {
        if (resolution.reason === 'minimum-distance') reply = 'Для подачи доступно максимальное расстояние. Какое установить?';
        else if (resolution.reason === 'price-or-bid') reply = 'Уточните: минимальная цена или ставка на заказ?';
        else if (resolution.reason === 'price-direction') reply = 'Если нужна минимальная цена, назовите её со словом «от»';
        else reply = resolution.intent === 'zone' ? 'Укажите номер зоны целым неотрицательным числом' : 'Уточните команду';
      } else if (resolution.status === 'unsupported') {
        reply = 'Фильтр по зоне отправления пока недоступен';
      } else if (resolution.status === 'cancelled') {
        reply = 'Уточнение отменено';
      }
      api.say({ action: 'info', text: reply, speak: !this.passengerInCar, ts });
      return;
    }
    const intent = resolution.intent;
    if (intent.kind === 'passenger') {
      this.passengerInCar = intent.enabled;
      api.syncState({ passenger_in_car: intent.enabled });
      api.say({ action: 'info', text: intent.enabled ? 'Режим пассажира включён' : 'Режим пассажира выключен',
        speak: !intent.enabled, ts });
      return;
    }
    if (intent.kind === 'sound') {
      api.setSoundEnabled?.(intent.enabled);
      api.say({ action: 'info', text: intent.enabled ? 'Звук включён' : 'Звук выключен',
        speak: intent.enabled && !this.passengerInCar, ts });
      return;
    }
    if (intent.kind === 'zone') {
      const text = this.updateExcludedZone(intent.value, intent.exclude, api);
      api.say({ action: 'info', text, speak: !this.passengerInCar, ts });
      return;
    }

    const orderAction = intent.kind === 'accept' || intent.kind === 'bid' || intent.kind === 'skip';
    if (orderAction && ((voiceTarget && voiceTarget.status !== 'available') ||
      (intent.kind === 'accept' && intent.repeated && !voiceTarget))) {
      api.say({ action: 'info', text: voiceTarget?.status === 'unavailable'
        ? 'Исходный заказ уже недоступен' : 'Уточните, о каком заказе речь', speak: !this.passengerInCar, ts });
      return;
    }
    const targetOrderId = voiceTarget ? voiceTarget.orderId : activeNotifId ?? this.activeNotificationId ?? this.lastAnnouncedId;

    if (intent.kind === 'bid') {
      const bid = intent.value;
      if (targetOrderId != null) {
        api.syncState({ driver_decision: { order_id: targetOrderId, decision: 'bid', bid } });
      }
      api.say({
        action: 'info',
        order_id: targetOrderId,
        bid,
        text: `Ставлю ${bid} рублей`,
        speak: !this.passengerInCar,
        ts,
      });
      return;
    }

    if (intent.kind === 'accept') {
      const order = targetOrderId != null ? this.lastOrdersById.get(targetOrderId) : undefined;
      const bid = order?.passenger_price ?? null;
      if (targetOrderId != null) {
        api.syncState({ driver_decision: { order_id: targetOrderId, decision: 'accept', bid } });
      }
      api.say({
        action: 'info',
        order_id: targetOrderId,
        bid,
        text: targetOrderId ? `Беру заказ ${targetOrderId}` : 'Заказ принят',
        speak: !this.passengerInCar,
        ts,
      });
      return;
    }

    if (intent.kind === 'skip') {
      if (targetOrderId != null) {
        api.syncState({ driver_decision: { order_id: targetOrderId, decision: 'skip', bid: null } });
        api.markSkipped([{ order_id: targetOrderId, reason: 'Пропущено водителем' }], ts);
      }
      api.say({
        action: 'info',
        order_id: targetOrderId,
        text: 'Пропускаю',
        speak: !this.passengerInCar,
        ts,
      });
      return;
    }

    if (intent.kind === 'price') {
      const minPrice = intent.value;
      this.filters = { ...this.filters, min_price: minPrice };
      api.syncState({ filters: this.filters });
      api.say({
        action: 'info',
        text: `Фильтр от ${minPrice} рублей`,
        speak: !this.passengerInCar,
        ts,
      });
      return;
    }

    if (intent.kind === 'distance') {
      const meters = intent.value;
      this.filters = { ...this.filters, max_pickup_m: meters };
      api.syncState({ filters: this.filters });
      api.say({
        action: 'info',
        text: `Подача до ${(meters / 1000).toFixed(1)} км`,
        speak: !this.passengerInCar,
        ts,
      });
      return;
    }

    if (intent.kind === 'reset') {
      this.filters = { min_price: null, max_pickup_m: null, excluded_zones: [] };
      api.syncState({ filters: this.filters });
      api.say({
        action: 'info',
        text: 'Фильтры сброшены',
        speak: !this.passengerInCar,
        ts,
      });
      return;
    }

    api.say({
      action: 'info',
      text: 'Считаю текущие заказы смены',
      speak: !this.passengerInCar,
      ts,
    });
  }

  private updateExcludedZone(zone: number, exclude: boolean, api: AssistantApi): string {
    const { excluded_zones } = this.filters;
    const isExcluded = excluded_zones.includes(zone);
    if (exclude && isExcluded) return `Зона назначения ${zone} уже исключена`;
    if (!exclude && !isExcluded) return `Зона назначения ${zone} не была исключена`;
    if (exclude && excluded_zones.length >= 100) return 'Можно исключить не более 100 зон';

    this.filters = {
      ...this.filters,
      excluded_zones: exclude ? [...excluded_zones, zone] : excluded_zones.filter(value => value !== zone),
    };
    api.syncState({ filters: this.filters });
    return exclude ? `Зона назначения ${zone} исключена` : `Зона назначения ${zone} снова доступна`;
  }
}
