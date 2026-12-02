import { useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  Menu,
  Pause,
  Play,
  RotateCcw,
  Settings,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { WsConnectionStatus } from '../assistant/wsAssistantBridge';
import { DEFAULT_WS_URL } from '../assistant/wsConfig';
import { formatVirtualTs } from '../core/time';
import type { AssistantMode } from '../hooks/useShiftSimulator';
import type { LoadedShiftDataset } from '../types/dataset';
import type { PlaybackSpeed } from '../types/simulator';

const SPEEDS: PlaybackSpeed[] = [1, 2, 5, 10];

interface TopBarProps {
  dataset: LoadedShiftDataset;
  isPlaying: boolean;
  passengerInCar: boolean;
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
  onTogglePassenger: () => void;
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
  passengerInCar,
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
  onTogglePassenger,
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
  const [showMenu, setShowMenu] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastFilesRef = useRef<File[] | null>(null);

  const virtualTsText = formatVirtualTs(currentMs);
  const timeOnly = virtualTsText.slice(11);
  const isOnline = !passengerInCar;

  return (
    <>
      <header className="drivee-header">
        <button
          type="button"
          className="icon-btn"
          aria-label="Меню смены"
          onClick={() => {
            setShowMenu((v) => !v);
            setShowSettings(false);
          }}
        >
          <Menu size={24} />
        </button>

        <button
          type="button"
          className={`status-switch-frame ${isOnline ? 'online' : ''}`}
          onClick={onTogglePassenger}
          title="Переключить статус: На линии / Занят (пассажир в салоне)"
        >
          <span className="status-switch-knob">{isOnline ? 'Свободен' : 'Занят'}</span>
          {!isOnline && <span className="status-switch-hint right">На линию</span>}
          {isOnline && <span className="status-switch-hint left">Пассажир</span>}
        </button>

        <button
          type="button"
          className="icon-btn"
          aria-label="Настройки симулятора и WebSocket"
          onClick={() => {
            setShowSettings((v) => !v);
            setShowMenu(false);
          }}
        >
          <Settings size={22} />
        </button>
      </header>

      <div className="sim-strip">
        <div className="sim-clock-group">
          <div className="virtual-clock" title={virtualTsText}>
            {timeOnly}
          </div>

          {isPlaying ? (
            <button type="button" className="btn btn-primary btn-chip" onClick={onPause}>
              <Pause size={14} />
              Пауза
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-chip" onClick={onPlay}>
              <Play size={14} />
              Пуск
            </button>
          )}

          <div style={{ display: 'flex', gap: 4 }}>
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
            <RotateCcw size={13} />
          </button>
        </div>

        <div className="sim-clock-group">
          <button
            type="button"
            className="btn btn-chip"
            onClick={() => fileInputRef.current?.click()}
            title="Загрузить CSV смены"
          >
            <FolderOpen size={13} />
            <span className="hide-mobile">CSV</span>
          </button>
          <button type="button" className="btn btn-primary btn-chip" onClick={onExportLog}>
            <Download size={13} />
            log.csv ({logCount})
          </button>
        </div>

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

      {showMenu && (
        <div className="settings-strip">
          <span className="badge badge-blue">
            Смена #{dataset.selectedShift.shift_id} · Водитель #{dataset.selectedShift.driver_id}
          </span>
          <span className="badge">
            {dataset.isFinalLike ? 'Финальный формат' : 'Полный формат (4.7 защищено)'}
          </span>
          <button
            type="button"
            className="btn btn-chip"
            onClick={() => fileInputRef.current?.click()}
          >
            <FolderOpen size={13} />
            Загрузить другую смену
          </button>
          <button type="button" className="btn btn-primary btn-chip" onClick={onExportLog}>
            <Download size={13} />
            Скачать log.csv ({logCount})
          </button>
          <button
            type="button"
            className="btn btn-chip"
            onClick={isPlaying ? onPause : onPlay}
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            {isPlaying ? 'Пауза симуляции' : 'Запустить симуляцию'}
          </button>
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
          <button type="button" className="btn btn-chip" onClick={() => onSeek(startMs)}>
            <RotateCcw size={13} />
            В начало
          </button>
        </div>
      )}

      {showSettings && (
        <div className="settings-strip">
          <label className="settings-field">
            <span>Уведомление (сек):</span>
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
              <option value="mock">Mock (локально)</option>
              <option value="ws">WebSocket (Node + Vosk + Piper)</option>
            </select>
          </label>

          {assistantMode === 'ws' && (
            <div className="settings-field" style={{ flexWrap: 'wrap' }}>
              <input
                className="input-sm"
                type="text"
                value={wsUrl}
                onChange={(e) => onSetWsUrl(e.target.value)}
                placeholder={DEFAULT_WS_URL}
                style={{ width: 220 }}
              />
              {wsStatus === 'connected' ? (
                <button type="button" className="btn btn-danger btn-chip" onClick={onDisconnectWs}>
                  <WifiOff size={13} />
                  Отключить
                </button>
              ) : (
                <button type="button" className="btn btn-primary btn-chip" onClick={onConnectWs}>
                  <Wifi size={13} />
                  Подключить ({wsStatus})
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
