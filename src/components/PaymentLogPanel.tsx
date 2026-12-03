import { CheckCircle2, Download, Wallet } from 'lucide-react';
import type { LoadedShiftDataset } from '../types/dataset';
import type { DriverDecision } from '../types/simulator';
import { BlurFade } from './ui/blur-fade';
import { NumberTicker } from './ui/number-ticker';

interface PaymentLogPanelProps {
  dataset: LoadedShiftDataset;
  decisionsByOrder: Record<number, DriverDecision>;
  logCount: number;
  onExportLog: () => void;
  canExportLog?: boolean;
  mobileHidden: boolean;
}

export function PaymentLogPanel({
  dataset,
  decisionsByOrder,
  logCount,
  onExportLog,
  canExportLog = true,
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
        <button type="button" className="btn btn-primary btn-chip" disabled={!canExportLog} onClick={onExportLog}>
          <Download size={14} />
          Скачать log.csv ({logCount})
        </button>
      </div>

      <div className="panel-body ai-body">
        <BlurFade>
          <div className="shift-summary-card">
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Смена / Водитель</div>
            <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>
              #{dataset.selectedShift.shift_id} / #{dataset.selectedShift.driver_id}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Решений об отклике</div>
            <div className="summary-value">
              <NumberTicker value={taken.length} /> <span>({estimatedSum.toLocaleString('ru-RU')} ₽)</span>
            </div>
          </div>
          </div>
        </BlurFade>

        <button
          type="button"
          className="btn btn-primary zakaz-btn-big"
          disabled={!canExportLog}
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
            Пока нет решений по заказам.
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
                  ? `Решение принять ${item.bid ?? ''} ₽`
                  : item.decision === 'bid'
                  ? `Решение поставить ${item.bid ?? ''} ₽`
                  : 'Пропущен'}
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
