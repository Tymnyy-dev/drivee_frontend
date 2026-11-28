import { useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { AssistantMode } from '../hooks/useShiftSimulator';
import type { WsConnectionStatus } from '../assistant/wsAssistantBridge';
import type { LoadedShiftDataset } from '../types/dataset';
import type { PlaybackSpeed } from '../types/simulator';
import { formatVirtualTs } from '../core/time';

const SPEEDS: PlaybackSpeed[] = [1, 2, 5, 10];

interface TopBarProps {
  dataset: LoadedShiftDataset;
  isPlaying: boolean;
  speed: PlaybackSpeed;
  currentMs: number;
  startMs: number;
  endMs: number;
  ttlSeconds: number;
  assistantMode: AssistantMode;
  wsUrl: string;
  wsStatus: WsConnectionStatus;
  wsError: string | null;
  logCount: number;
  onPlay: () => void;
  onPause: () => void;
  onSetSpeed: (speed: PlaybackSpeed) => void;
  onSeek: (ms: number) => void;
  onSetTtl: (ttl: number) => void;
  onSetAssistantMode: (mode: AssistantMode) => void;
  onSetWsUrl: (url: string) => void;
  onConnectWs: () => void;
  onDisconnectWs: () => void;
  onExportLog: () => void;
  onLoadFiles: (files: FileList | File[], shiftId?: number) => Promise<void>;
}

export function TopBar({
  dataset,
  isPlaying,
  speed,
  currentMs,
  startMs,
  endMs,
  ttlSeconds,
  assistantMode,
  wsUrl,
  wsStatus,
  wsError,
  logCount,
  onPlay,
  onPause,
  onSetSpeed,
  onSeek,
  onSetTtl,
  onSetAssistantMode,
  onSetWsUrl,
  onConnectWs,
  onDisconnectWs,
  onExportLog,
  onLoadFiles,
}: TopBarProps) {
  const [showSettings, setShowSettings] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastFilesRef = useRef<File[] | null>(null);

  const virtualTsText = formatVirtualTs(currentMs);
  const timeOnly = virtualTsText.slice(11);

  return (
    <>
      <header className="topbar">
        <div className="brand-group">
          <span className="brand-badge">Drivee</span>
          <div className="shift-meta hide-mobile">
            Смена #{dataset.selectedShift.shift_id} · Водитель #{dataset.selectedShift.driver_id}
            {dataset.isFinalLike ? ' · Финальный формат' : ''}
          </div>
        </div>

        <div className="clock-controls">
          <div className="virtual-clock" title={virtualTsText}>
            {timeOnly}
          </div>

          {isPlaying ? (
            <button type="button" className="btn btn-primary" onClick={onPause}>
              <Pause size={15} />
              Пауза
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={onPlay}>
              <Play size={15} />
              Пуск
            </button>
          )}

          <div className="speed-group" role="group" aria-label="Скорость">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                className={`btn btn-chip ${speed === s ? 'active' : ''}`}
                onClick={() => onSetSpeed(s)}
              >
                {s}×
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-chip"
            title="В начало смены"
            onClick={() => onSeek(startMs)}
          >
            <RotateCcw size={14} />
          </button>
        </div>

        <div className="clock-controls">
          <button
            type="button"
            className="btn btn-chip"
            onClick={() => setShowSettings((v) => !v)}
            title="Настройки WebSocket и таймера"
          >
            <Settings2 size={14} />
            <span className="hide-mobile">
              {assistantMode === 'ws' ? `WS (${wsStatus})` : 'Mock ИИ'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn-chip"
            onClick={() => fileInputRef.current?.click()}
            title="Открыть другие CSV"
          >
            <FolderOpen size={14} />
            <span className="hide-mobile">CSV</span>
          </button>

          <button
            type="button"
            className="btn btn-primary btn-chip"
            onClick={onExportLog}
            title="Скачать log.csv"
          >
            <Download size={14} />
            log.csv ({logCount})
          </button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                lastFilesRef.current = Array.from(e.target.files);
                void onLoadFiles(e.target.files);
              }
            }}
          />
        </div>
      </header>

      <div className="seek-bar">
        <span>{formatVirtualTs(startMs).slice(11)}</span>
        <input
          type="range"
          min={startMs}
          max={Math.max(startMs + 1000, endMs)}
          step={1000}
          value={currentMs}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Перемотка смены"
        />
        <span>{formatVirtualTs(endMs).slice(11)}</span>
      </div>

      {showSettings && (
        <div className="settings-strip">
          <label className="settings-field">
            <span>Жизнь уведомления (сек):</span>
            <input
              className="input-sm"
              type="number"
              min={2}
              max={30}
              value={ttlSeconds}
              style={{ width: 64 }}
              onChange={(e) => onSetTtl(Math.max(2, Math.min(30, Number(e.target.value) || 6)))}
            />
          </label>

          <label className="settings-field">
            <span>Помощник:</span>
            <select
              className="input-sm"
              value={assistantMode}
              onChange={(e) => onSetAssistantMode(e.target.value as AssistantMode)}
            >
              <option value="mock">Mock (локально в браузере)</option>
              <option value="ws">WebSocket Backend (Node + Vosk + Piper)</option>
            </select>
          </label>

          {assistantMode === 'ws' && (
            <div className="settings-field" style={{ flexWrap: 'wrap' }}>
              <input
                className="input-sm"
                type="text"
                value={wsUrl}
                onChange={(e) => onSetWsUrl(e.target.value)}
                placeholder="ws://localhost:8080/ws/shift"
                style={{ width: 240 }}
              />
              {wsStatus === 'connected' ? (
                <button type="button" className="btn btn-danger btn-chip" onClick={onDisconnectWs}>
                  <WifiOff size={14} />
                  Отключить
                </button>
              ) : (
                <button type="button" className="btn btn-primary btn-chip" onClick={onConnectWs}>
                  <Wifi size={14} />
                  Подключить
                </button>
              )}
              {wsError && <span style={{ color: '#fca5a5', fontSize: 12 }}>{wsError}</span>}
            </div>
          )}

          {dataset.shifts.length > 1 && lastFilesRef.current && (
            <label className="settings-field">
              <span>Смена:</span>
              <select
                className="input-sm"
                value={dataset.selectedShift.shift_id}
                onChange={(e) => {
                  if (lastFilesRef.current) {
                    void onLoadFiles(lastFilesRef.current, Number(e.target.value));
                  }
                }}
              >
                {dataset.shifts.map((s) => (
                  <option key={s.shift_id} value={s.shift_id}>
                    #{s.shift_id} ({s.shift_start})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </>
  );
}
