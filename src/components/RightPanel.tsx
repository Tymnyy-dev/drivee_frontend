import { EyeOff, MessageSquare, RotateCcw, Sparkles } from 'lucide-react';
import { formatDistanceMeters } from '../core/time';
import type { SkippedOrderItem, TranscriptItem } from '../types/simulator';
import type { DriverFilters } from '../types/ws';
import { DriverInputBar } from './DriverInputBar';
import { VoiceDiagnostics } from './VoiceDiagnostics';
import { isVoiceTestProfile } from '../voice/voiceDiagnostics';
import type { VoiceControl } from '../voice/hybridVoice';

export type RightTab = 'transcript' | 'skipped';

interface RightPanelProps {
  readOnly?: boolean;
  activeTab: RightTab;
  onChangeTab: (tab: RightTab) => void;
  transcript: TranscriptItem[];
  skippedOrders: SkippedOrderItem[];
  filters: DriverFilters;
  onUpdateFilters: (patch: Partial<DriverFilters>) => void;
  isListening: boolean;
  interimSpeech: string;
  voiceError: string | null;
  passengerInCar: boolean;
  soundEnabled: boolean;
  voiceControl: VoiceControl;
  onPrepareVoice: () => void;
  onToggleMic: () => void;
  onSendText: (text: string) => void;
  onTogglePassenger: () => void;
  onToggleSound: () => void;
  mobileHidden: boolean;
}

export function RightPanel({
  readOnly = false,
  activeTab,
  onChangeTab,
  transcript,
  skippedOrders,
  filters,
  onUpdateFilters,
  isListening,
  interimSpeech,
  voiceError,
  passengerInCar,
  soundEnabled,
  voiceControl,
  onPrepareVoice,
  onToggleMic,
  onSendText,
  onTogglePassenger,
  onToggleSound,
  mobileHidden,
}: RightPanelProps) {
  const hasFilters =
    filters.min_price != null ||
    filters.max_pickup_m != null ||
    filters.excluded_zones.length > 0;

  return (
    <section className={`panel panel-right ${mobileHidden ? 'mobile-hidden' : ''}`}>
      <div className="panel-header">
        <div className="panel-title">
          <Sparkles size={16} style={{ color: 'var(--accent)' }} />
          Режим ИИ-помощника
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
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
      </div>

      {hasFilters && (
        <div
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
          }}
        >
          {filters.min_price != null && (
            <button
              type="button"
              className="badge badge-warn"
              style={{ border: 'none' }}
              onClick={() => onUpdateFilters({ min_price: null })}
            >
              От {filters.min_price} ₽ ×
            </button>
          )}
          {filters.max_pickup_m != null && (
            <button
              type="button"
              className="badge badge-warn"
              style={{ border: 'none' }}
              onClick={() => onUpdateFilters({ max_pickup_m: null })}
            >
              Подача ≤ {formatDistanceMeters(filters.max_pickup_m)} ×
            </button>
          )}
          {filters.excluded_zones.length > 0 && (
            <button
              type="button"
              className="badge badge-warn"
              style={{ border: 'none' }}
              onClick={() => onUpdateFilters({ excluded_zones: [] })}
            >
              Без зон: {filters.excluded_zones.join(', ')} ×
            </button>
          )}
          <button
            type="button"
            className="btn btn-chip"
            onClick={() =>
              onUpdateFilters({ min_price: null, max_pickup_m: null, excluded_zones: [] })
            }
          >
            <RotateCcw size={12} />
            Сбросить
          </button>
        </div>
      )}

      <div className="panel-body ai-body">
        {activeTab === 'transcript' ? (
          transcript.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 13, textAlign: 'center', padding: 24 }}>
              {readOnly ? 'В журнале смены пока нет записей.' : 'Нажмите «Пуск» сверху или задайте команду голосом / текстом внизу.'}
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
            Пока нет заказов, скрытых помощником. Задайте фильтр (например: «только от 300»).
          </div>
        ) : (
          skippedOrders.map((item) => (
            <div
              key={item.order_id}
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong>Заказ #{item.order_id}</strong>
                <span className="badge badge-warn">{item.reason}</span>
              </div>
              {item.order && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {item.order.passenger_price ?? '—'} ₽ · Подача{' '}
                  {formatDistanceMeters(item.order.pickup_m)} · Зона{' '}
                  {item.order.from_zone ?? '?'} → {item.order.to_zone ?? '?'}
                </div>
              )}
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Скрыт в {item.ts.slice(11)}
              </div>
            </div>
          ))
        )}
      </div>

      {isVoiceTestProfile && !readOnly && <VoiceDiagnostics />}
      {!readOnly && <DriverInputBar
        isListening={isListening}
        interimSpeech={interimSpeech}
        voiceError={voiceError}
        passengerInCar={passengerInCar}
        soundEnabled={soundEnabled}
        voiceControl={voiceControl}
        onPrepareVoice={onPrepareVoice}
        onToggleMic={onToggleMic}
        onSendText={onSendText}
        onTogglePassenger={onTogglePassenger}
        onToggleSound={onToggleSound}
      />}
    </section>
  );
}
