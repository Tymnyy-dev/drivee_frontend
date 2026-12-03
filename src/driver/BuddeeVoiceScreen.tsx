import { CircleAlert, Ellipsis, MicOff } from 'lucide-react';
import { useSimulator } from '../simulation/SimulatorProvider';
import { ShiftEndControl } from './BuddeeShiftEnd';

const waveform = [8, 12, 20, 32, 44, 28, 16, 24, 40, 56, 40, 24, 16, 28, 44, 32, 20, 12, 8];
const replyWaveform = [6, 8, 14, 22, 30, 20, 10, 16, 28, 38, 28, 16, 10, 20, 30, 22, 14, 8, 6];

const presentation = {
  listening: { title: 'Слушаю', subtitle: 'Микрофон включён', caption: 'Распознаю речь…' },
  processing: { title: 'Обрабатываю', subtitle: 'Ожидаю результат распознавания', caption: 'Обработка речи' },
  reply: { title: 'Отвечаю', subtitle: 'Голосовой помощник', caption: 'Ответ Buddee' },
  'no-speech': { title: 'Не расслышал', subtitle: 'Попробуйте ещё раз', caption: 'Распознавание речи' },
  setup: { title: 'Голосовое управление', subtitle: '', caption: '' },
  idle: { title: 'На паузе', subtitle: 'Микрофон выключен', caption: 'Голосовое управление' },
};

export function BuddeeVoiceScreen({ onBack, onOverview, onEndShift }: {
  onBack: () => void;
  onOverview: () => void;
  onEndShift?: () => void;
}) {
  const sim = useSimulator();
  const activity = sim.voiceActivity;
  const { title, subtitle, caption } = presentation[activity];
  const listening = activity === 'listening';
  const idle = activity === 'idle';
  const noSpeech = activity === 'no-speech';
  const detail = activity === 'reply' ? sim.voiceReplyText : idle ? 'Включите микрофон, чтобы продолжить'
    : noSpeech ? 'Повторите, пожалуйста' : sim.interimSpeech;
  const status = activity === 'setup' ? sim.voiceControl.statusText : subtitle;
  const quiet = !sim.soundEnabled;

  return <section className="buddee-screen buddee-listening" data-voice-activity={activity} aria-labelledby="buddee-listening-title">
    <header className="buddee-listening-header">На смене<ShiftEndControl onRequest={onEndShift} /></header>
    <div className="buddee-listening-content">
      <div className="buddee-listening-wave" aria-hidden="true">
        {listening || activity === 'reply' ? (listening ? waveform : replyWaveform).map((height, index) => <span key={index} style={{ height }} />)
          : activity === 'processing' ? <div className="buddee-processing-dots"><span /><span /><span /></div>
          : idle ? <MicOff size={50} /> : noSpeech ? <CircleAlert size={50} /> : <Ellipsis size={36} />}
      </div>
      <h1 id="buddee-listening-title" role="status">{title}</h1>
      {status && <p className="buddee-listening-mic-status">{status}</p>}
      {caption && <div className="buddee-listening-transcript" role="region" aria-label={caption} tabIndex={0} aria-live="polite">
        <small>{caption}</small>
        {detail && <p>{detail}</p>}
      </div>}
    </div>
    <footer className="buddee-listening-actions">
      {sim.voiceError && !noSpeech && <p role="alert">{sim.voiceError}</p>}
      {sim.ttsProblem && <p role="status">{sim.ttsProblem}</p>}
      <button type="button" className="buddee-quiet-switch" role="switch" aria-checked={quiet}
        aria-label="Тихий режим" onClick={() => sim.setSoundEnabled(enabled => !enabled)}>
        <span>Тихий режим<br />{quiet ? 'включён' : 'выключён'}</span>
        <span className="buddee-quiet-track" aria-hidden="true" />
      </button>
      <button type="button" className="buddee-quiet-switch" role="switch" aria-checked={sim.passengerInCar}
        aria-label="Режим пассажира" onClick={sim.togglePassenger}>
        <span>Режим пассажира<br />{sim.passengerInCar ? 'включён' : 'выключен'}</span>
        <span className="buddee-quiet-track" aria-hidden="true" />
      </button>
      <button type="button" className="buddee-primary buddee-listening-stop" onClick={() => void sim.toggleMicrophone()}
        disabled={sim.voiceControl.disabled}>{listening ? 'Выключить микрофон' : sim.voiceControl.label}</button>
      <div className="buddee-listening-exits">
        <button type="button" className="buddee-link buddee-listening-back" onClick={onBack}>К заказам</button>
        {idle && <button type="button" className="buddee-link buddee-listening-back" onClick={onOverview}>К помощнику</button>}
      </div>
    </footer>
  </section>;
}
