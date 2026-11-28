import { useState, type FormEvent } from 'react';
import { Mic, MicOff, Send, UserCheck, Volume2, VolumeX } from 'lucide-react';

interface DriverInputBarProps {
  isListening: boolean;
  interimSpeech: string;
  voiceError: string | null;
  passengerInCar: boolean;
  soundEnabled: boolean;
  processLocally: boolean;
  assistantMode: 'mock' | 'ws';
  onToggleMic: () => void;
  onSendText: (text: string) => void;
  onTogglePassenger: () => void;
  onToggleSound: () => void;
  onToggleProcessLocally: () => void;
}

const QUICK_COMMANDS = ['бери', 'ставь 500', 'пропусти', 'только от 300', 'не дальше 2 км', 'сбрось фильтры'];

export function DriverInputBar({
  isListening,
  interimSpeech,
  voiceError,
  passengerInCar,
  soundEnabled,
  processLocally,
  assistantMode,
  onToggleMic,
  onSendText,
  onTogglePassenger,
  onToggleSound,
  onToggleProcessLocally,
}: DriverInputBarProps) {
  const [text, setText] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    onSendText(text);
    setText('');
  };

  return (
    <footer className="input-bar">
      {(interimSpeech || voiceError) && (
        <div style={{ fontSize: 12, color: voiceError ? '#fca5a5' : 'var(--blue)' }}>
          {voiceError || `Распознавание: «${interimSpeech}»`}
        </div>
      )}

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

        {assistantMode === 'mock' && (
          <button
            type="button"
            className={`btn btn-chip ${processLocally ? 'active' : ''}`}
            onClick={onToggleProcessLocally}
            title="MDN SpeechRecognition.processLocally — локальное распознавание на устройстве"
          >
            processLocally: {processLocally ? 'вкл' : 'выкл'}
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
          title={isListening ? 'Остановить запись' : 'Говорить голосом'}
        >
          {isListening ? <MicOff size={18} /> : <Mic size={18} />}
          <span className="hide-mobile">{isListening ? 'Стоп' : 'Голос'}</span>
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
