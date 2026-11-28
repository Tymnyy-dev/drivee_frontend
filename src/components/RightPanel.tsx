import { EyeOff, MessageSquare, RotateCcw } from 'lucide-react';
import { formatDistanceMeters } from '../core/time';
import type { SkippedOrderItem, TranscriptItem } from '../types/simulator';
import type { DriverFilters } from '../types/ws';

export type RightTab = 'transcript' | 'skipped';

interface RightPanelProps {
  activeTab: RightTab;
  onChangeTab: (tab: RightTab) => void;
  transcript: TranscriptItem[];
  skippedOrders: SkippedOrderItem[];
  filters: DriverFilters;
  onUpdateFilters: (next: DriverFilters) => void;
  mobileHidden: boolean;
}

export function RightPanel({
  activeTab,
  onChangeTab,
  transcript,
  skippedOrders,
  filters,
  onUpdateFilters,
  mobileHidden,
}: RightPanelProps) {
  const hasFilters =
    filters.min_price != null ||
    filters.max_pickup_m != null ||
    filters.excluded_zones.length > 0;

  return (
    <section className={`panel ${mobileHidden ? 'mobile-hidden' : ''}`}>
      <div className="panel-header">
        <div className="tab-row">
          <button
            type="button"
            className={`btn btn-chip ${activeTab === 'transcript' ? 'active' : ''}`}
            onClick={() => onChangeTab('transcript')}
          >
            <MessageSquare size={13} />
            Диалог ({transcript.length})
          </button>
          <button
            type="button"
            className={`btn btn-chip ${activeTab === 'skipped' ? 'active' : ''}`}
            onClick={() => onChangeTab('skipped')}
          >
            <EyeOff size={13} />
            Пропущено ({skippedOrders.length})
          </button>
        </div>

        {hasFilters && (
          <button
            type="button"
            className="btn btn-chip"
            onClick={() =>
              onUpdateFilters({ min_price: null, max_pickup_m: null, excluded_zones: [] })
            }
          >
            <RotateCcw size={12} />
            Сбросить фильтры
          </button>
        )}
      </div>

      {hasFilters && (
        <div
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          {filters.min_price != null && (
            <button
              type="button"
              className="badge badge-warn"
              style={{ border: 'none' }}
              onClick={() => onUpdateFilters({ ...filters, min_price: null })}
              title="Нажмите, чтобы убрать фильтр цены"
            >
              От {filters.min_price} ₽ ×
            </button>
          )}
          {filters.max_pickup_m != null && (
            <button
              type="button"
              className="badge badge-warn"
              style={{ border: 'none' }}
              onClick={() => onUpdateFilters({ ...filters, max_pickup_m: null })}
              title="Нажмите, чтобы убрать фильтр подачи"
            >
              Подача ≤ {formatDistanceMeters(filters.max_pickup_m)} ×
            </button>
          )}
          {filters.excluded_zones.length > 0 && (
            <button
              type="button"
              className="badge badge-warn"
              style={{ border: 'none' }}
              onClick={() => onUpdateFilters({ ...filters, excluded_zones: [] })}
            >
              Без зон: {filters.excluded_zones.join(', ')} ×
            </button>
          )}
        </div>
      )}

      <div className="panel-body">
        {activeTab === 'transcript' ? (
          transcript.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 13, textAlign: 'center', padding: 24 }}>
              Здесь появятся реплики водителя и подсказки помощника. Нажмите «Пуск».
            </div>
          ) : (
            transcript.map((item) => (
              <div
                key={item.id}
                className={`msg-bubble ${
                  item.speaker === 'assistant' ? 'msg-assistant' : 'msg-driver'
                }`}
              >
                <div className="msg-meta">
                  <strong>{item.speaker === 'assistant' ? 'Помощник' : 'Водитель'}</strong>
                  <span>{item.ts.slice(11)}</span>
                  <span className="badge">{item.action}</span>
                  {item.order_id != null && <span>#{item.order_id}</span>}
                  {item.bid != null && <span>{item.bid} ₽</span>}
                </div>
                <div>{item.text}</div>
              </div>
            ))
          )
        ) : skippedOrders.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 13, textAlign: 'center', padding: 24 }}>
            Помощник пока не скрывал заказы. Задайте фильтр (например: «только от 300 рублей»).
          </div>
        ) : (
          skippedOrders.map((item) => (
            <div key={item.order_id} className="order-card">
              <div className="order-top">
                <strong>Заказ #{item.order_id}</strong>
                <span className="badge badge-warn">{item.reason}</span>
              </div>
              {item.order && (
                <div className="order-stats">
                  <span>{item.order.passenger_price ?? '—'} ₽</span>
                  <span>Подача {formatDistanceMeters(item.order.pickup_m)}</span>
                  <span>
                    Зона {item.order.from_zone ?? '?'} → {item.order.to_zone ?? '?'}
                  </span>
                </div>
              )}
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Скрыт в {item.ts.slice(11)}</div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
