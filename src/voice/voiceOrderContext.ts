export interface PresentedOrder {
  readonly orderId: number;
  readonly notificationId?: string;
}

export interface VoiceOrderContext {
  readonly sessionId: number;
  readonly generation: number;
  readonly capturedAt: number;
  readonly order: PresentedOrder | null;
}

export interface VoiceOrderTarget {
  readonly orderId: number | null;
  readonly status: 'available' | 'unavailable' | 'ambiguous';
}

export function resolveVoiceOrderTarget(
  context: VoiceOrderContext,
  generation: number,
  isAvailable: (order: PresentedOrder) => boolean,
): VoiceOrderTarget {
  if (!context.order) return { orderId: null, status: 'ambiguous' };
  return {
    orderId: context.order.orderId,
    status: context.generation === generation && isAvailable(context.order) ? 'available' : 'unavailable',
  };
}
