import { useState, type FormEvent } from 'react';
import { Mic, MicOff, Send, UserCheck, Volume2, VolumeX } from 'lucide-react';
import type { VoskVoiceState } from '../voice/voskVoiceInput';

interface DriverInputBarProps {
  isListening: boolean;
  interimSpeech: string;
  voiceError: string | null;
  passengerInCar: boolean;
  soundEnabled: boolean;
  voiceStatus: VoskVoiceState;
  onPrepareVoice: () => void;
  onToggleMic: () => void;
  onSendText: (text: string) => void;
  onTogglePassenger: () => void;
  onToggleSound: () => void;
}

const QUICK_COMMANDS = ['бери', 'ставь 500', 'пропусти', 'только от 300', 'не дальше 2 км', 'сбрось фильтры'];

export function DriverInputBar({
  isListening,
  interimSpeech,
  voiceError,
  passengerInCar,
  soundEnabled,
  voiceStatus,
  onPrepareVoice,
  onToggleMic,
  onSendText,
  onTogglePassenger,
  onToggleSound,
}: DriverInputBarProps) {
  const [text, setText] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    onSendText(text);
    setText('');
  };

  const micLabel = voiceStatus === 'requesting' || voiceStatus === 'processing'
    ? 'Отменить' : isListening ? 'Стоп' : 'Голос';
  const canPrepare = voiceStatus === 'idle' || voiceStatus === 'error';
  const voiceStatusText = {
    idle: '', error: '', preparing: 'Подготовка Vosk и Piper…', ready: 'Голос готов',
    requesting: 'Ожидание разрешения микрофона…', listening: 'Vosk слушает', processing: 'Обработка речи…',
  }[voiceStatus];

  return (
    <footer className="input-bar">
      {(interimSpeech || voiceError) && (
        <div style={{ fontSize: 12, color: voiceError ? '#fca5a5' : 'var(--blue)' }}>
          {voiceError || `Распознавание: «${interimSpeech}»`}
        </div>
      )}
      {voiceStatusText && <div role="status">{voiceStatusText}</div>}

      <div className="quick-chips">
        <button
          type="button"
          className={`btn btn-chip ${passengerInCar ? 'active' : ''}`}
          onClick={onTogglePassenger}
          title="Режим тишины, когда в салоне пассажир"
        >
          <UserCheck size={13} />
          {passengerInCar ? 'Пассажир в салоне (тихо)' : 'Пассажир в салоне'}
        </button>

        <button
          type="button"
          className="btn btn-chip"
          onClick={onToggleSound}
          title="Включить или выключить озвучку помощника"
        >
          {soundEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
          {soundEnabled ? 'Озвучка вкл' : 'Без звука'}
        </button>

        {canPrepare && (
          <button
            type="button"
            className="btn btn-chip"
            onClick={onPrepareVoice}
          >
            {voiceStatus === 'error' ? 'Повторить подготовку голоса' : 'Подготовить голос'}
          </button>
        )}

        {QUICK_COMMANDS.map((cmd) => (
          <button
            key={cmd}
            type="button"
            className="btn btn-chip"
            onClick={() => onSendText(cmd)}
          >
            {cmd}
          </button>
        ))}
      </div>

      <form className="input-row" onSubmit={handleSubmit}>
        <button
          type="button"
          className={`mic-btn ${isListening ? 'listening' : ''}`}
          onClick={onToggleMic}
          title={micLabel}
          aria-label={micLabel}
          disabled={canPrepare || voiceStatus === 'preparing'}
        >
          {isListening ? <MicOff size={18} /> : <Mic size={18} />}
          <span className="hide-mobile">{micLabel}</span>
        </button>

        <input
          type="text"
          className="text-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Команда водителем (текст работает всегда): бери, ставь 450, от 300..."
        />

        <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
          <Send size={16} />
        </button>
      </form>
    </footer>
  );
}
