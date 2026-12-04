import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { formatDistanceMeters, formatDurationSeconds } from '../core/time';
import type { OrderSnapshot } from '../types/ws';
import type { HistoricalOrder } from '../replay/replayFeed';
import type { OfferDecision } from '../replay/replayProtocol';

type OrderActions = {
  accept: (price: number | null) => void;
  bid: (bid: number) => void;
  skip: () => void;
};

/** Answers to a historical order: accept (optionally with a bid) or hide. */
export interface ReplayOrderActions {
  decision?: OfferDecision;
  pending: boolean;
  error: string | null;
  onAccept: (price?: number) => void;
  onHide: () => void;
}

type OrderDetailModalProps = {
  onClose: () => void;
} & ({ order: OrderSnapshot; actions: OrderActions; replayActions?: never }
  | { order: HistoricalOrder; actions?: never; replayActions?: ReplayOrderActions });

export function OrderDetailModal({
  order,
  actions,
  replayActions,
  onClose,
}: OrderDetailModalProps) {
  const [bidText, setBidText] = useState('');
  const bid = /^\d+$/.test(bidText.trim()) ? Number(bidText) : null;
  const validBid = bid !== null && bid > 0 && bid <= 2147483647;
  const basePrice = order.passenger_price ?? order.recommended_price;
  const higherBid = basePrice == null ? null : basePrice + 50;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="zakaz-sheet"
        role="dialog"
        aria-label={`Заказ #${order.order_id}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="zakaz-map-preview">
          <div className="zakaz-map-grid" />
          <div className="zakaz-map-title">Заказ #{order.order_id}</div>

          <div className="zakaz-route-bubbles">
            <div className="route-bubble-blue">
              Подача
              <br />
              {formatDistanceMeters(order.pickup_m)}
            </div>

            <div className="route-bubble-green">
              {formatDurationSeconds(order.trip_duration_s)}
              <br />
              {formatDistanceMeters(order.trip_distance_m)}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="icon-btn" style={{ background: 'rgba(52,57,64,0.85)', borderRadius: '50%' }}>
                <Plus size={16} />
              </span>
              <span className="icon-btn" style={{ background: 'rgba(52,57,64,0.85)', borderRadius: '50%' }}>
                <Minus size={16} />
              </span>
            </div>
          </div>
        </div>

        <div className="zakaz-body">
          <div className="zakaz-point-row">
            <span className="point-dot a">A</span>
            <strong>Зона {order.from_zone ?? '?'} (подача {formatDistanceMeters(order.pickup_m)})</strong>
          </div>

          <div className="zakaz-point-row">
            <span className="point-dot b">B</span>
            <span>Зона {order.to_zone ?? '?'}</span>
          </div>

          <div className="feed-price-line" style={{ marginTop: 4 }}>
            <span className="feed-price" style={{ fontSize: 22 }}>
              {order.passenger_price != null ? `${order.passenger_price} ₽` : '— ₽'}
            </span>
            {order.recommended_price != null && (
              <span className="ribbon-tag">рек. {order.recommended_price} ₽</span>
            )}
            <span className="ribbon-tag blue">{formatDistanceMeters(order.trip_distance_m)}</span>
          </div>

          {actions ? <>
            <button
              type="button"
              className="btn btn-primary zakaz-btn-big"
              onClick={() => {
                actions.accept(order.passenger_price);
                onClose();
              }}
            >
              {order.passenger_price == null ? 'Принять заказ' : `Принять за ${order.passenger_price} ₽`}
            </button>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={higherBid == null}
                onClick={() => {
                  if (higherBid == null) return;
                  actions.bid(higherBid);
                  onClose();
                }}
              >
                {higherBid == null ? 'Ставка недоступна' : `Ставить ${higherBid} ₽`}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  actions.skip();
                  onClose();
                }}
              >
                Пропустить
              </button>
            </div>
          </> : replayActions ? <>
            {replayActions.decision ? <p role="status">{replayActions.decision.decision === 'accept'
              ? replayActions.decision.price != null ? `Ставка ${replayActions.decision.price} ₽ отправлена.` : 'Заказ принят.'
              : 'Заказ скрыт.'}</p> : <>
              <button type="button" className="btn btn-primary zakaz-btn-big" disabled={replayActions.pending}
                onClick={() => replayActions.onAccept()}>
                {order.passenger_price == null ? 'Принять заказ' : `Принять за ${order.passenger_price} ₽`}
              </button>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input className="btn" inputMode="numeric" aria-label="Своя цена, ₽" placeholder="Своя цена, ₽"
                  value={bidText} onChange={({ currentTarget }) => setBidText(currentTarget.value)} />
                <button type="button" className="btn" disabled={replayActions.pending || !validBid}
                  onClick={() => validBid && replayActions.onAccept(bid)}>
                  {validBid ? `Поставить ${bid} ₽` : 'Поставить цену'}
                </button>
              </div>
              <button type="button" className="btn" disabled={replayActions.pending} onClick={replayActions.onHide}>
                Скрыть заказ
              </button>
            </>}
            {replayActions.error && <p role="alert">{replayActions.error}</p>}
          </> : <p>Исторический заказ доступен только для просмотра.</p>}

          <button type="button" className="btn btn-secondary-dark zakaz-btn-big" onClick={onClose}>
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
}
