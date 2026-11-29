import { CheckCircle2, Download, Wallet } from 'lucide-react';
import type { LoadedShiftDataset } from '../types/dataset';
import type { DriverDecision } from '../types/simulator';

interface PaymentLogPanelProps {
  dataset: LoadedShiftDataset;
  decisionsByOrder: Record<number, DriverDecision>;
  logCount: number;
  onExportLog: () => void;
  mobileHidden: boolean;
}

export function PaymentLogPanel({
  dataset,
  decisionsByOrder,
  logCount,
  onExportLog,
  mobileHidden,
}: PaymentLogPanelProps) {
  const decisions = Object.values(decisionsByOrder);
  const taken = decisions.filter((d) => d.decision === 'accept' || d.decision === 'bid');
  const estimatedSum = taken.reduce((acc, item) => acc + (item.bid ?? 0), 0);

  return (
    <section className={`panel ${mobileHidden ? 'mobile-hidden' : ''}`}>
      <div className="panel-header">
        <div className="panel-title">
          <Wallet size={16} style={{ color: 'var(--accent)' }} />
          Оплата и отчёт смены
        </div>
        <button type="button" className="btn btn-primary btn-chip" onClick={onExportLog}>
          <Download size={14} />
          Скачать log.csv ({logCount})
        </button>
      </div>

      <div className="panel-body ai-body">
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 14,
            padding: 14,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 10,
          }}
        >
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Смена / Водитель</div>
            <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>
              #{dataset.selectedShift.shift_id} / #{dataset.selectedShift.driver_id}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Откликов / ставок</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--accent)', marginTop: 4 }}>
              {taken.length} ({estimatedSum} ₽)
            </div>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-primary zakaz-btn-big"
          onClick={onExportLog}
        >
          <Download size={18} />
          Выгрузить log.csv для жюри ({logCount} строк)
        </button>

        <div style={{ fontSize: 13, fontWeight: 700, marginTop: 6 }}>
          Решения по заказам ({decisions.length})
        </div>

        {decisions.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            Пока не было принятых заказов или ставок в этой смене.
          </div>
        ) : (
          decisions.map((item) => (
            <div
              key={item.order_id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 12px',
                borderRadius: 12,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={16} style={{ color: 'var(--accent)' }} />
                <div>
                  <div style={{ fontWeight: 700 }}>Заказ #{item.order_id}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{item.ts.slice(11)}</div>
                </div>
              </div>
              <span className="badge badge-accent">
                {item.decision === 'accept'
                  ? `Принят ${item.bid ?? ''} ₽`
                  : item.decision === 'bid'
                  ? `Ставка ${item.bid ?? ''} ₽`
                  : 'Пропущен'}
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
