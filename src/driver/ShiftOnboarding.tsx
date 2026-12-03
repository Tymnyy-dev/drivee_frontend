import { useLayoutEffect, useRef, useState } from 'react';
import { Mic, X } from 'lucide-react';

const titles = ['Твой напарник на смене', 'Просто скажи', 'Включи голосовое управление'];

export function ShiftOnboarding({ manual = false, microphoneAvailable, onContinue, onClose, onBackToOrders }: {
  manual?: boolean;
  microphoneAvailable: boolean;
  onContinue: () => void;
  onClose: () => void;
  onBackToOrders: () => void;
}) {
  const [step, setStep] = useState(0);
  const [permission, setPermission] = useState<'idle' | 'pending' | 'error'>('idle');
  const request = useRef<object | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, [step]);
  useLayoutEffect(() => () => { request.current = null; }, []);

  function goBack() {
    request.current = null;
    setPermission('idle');
    if (step === 0) onBackToOrders();
    else setStep(step - 1);
  }

  async function requestMicrophone() {
    if (!microphoneAvailable || request.current) return;
    const attempt = {};
    request.current = attempt;
    setPermission('pending');
    try {
      // A permission check only. Vosk and Whisper still own all recording and processing.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
    } catch {
      if (request.current === attempt) {
        request.current = null;
        setPermission('error');
      }
      return;
    }
    if (request.current === attempt) onContinue();
  }

  return <section className="buddee-screen buddee-intro buddee-onboarding" aria-label={manual ? 'Знакомство с Buddee' : 'Подготовка к началу смены'}
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header className="buddee-toolbar buddee-intro-toolbar">
      <strong className="buddee-intro-brand">Buddee</strong>
      <button type="button" className="buddee-link" onClick={onContinue}>Пропустить</button>
      <button type="button" className="buddee-icon" aria-label="Закрыть знакомство" onClick={onClose}><X size={20} /></button>
    </header>
    <div className="buddee-body buddee-onboarding-body">
      {step === 0 ? <div className="buddee-intro-card buddee-intro-example">
        <div><span>Выгодный заказ</span><strong>450 ₽</strong></div>
        <p>ул. Кирова, 11 → просп. Ленина, 1</p><small>Подача 2 км · пример рекомендации</small>
      </div> : step === 1 ? <div className="buddee-intro-card buddee-intro-feature buddee-intro-voice">
        <div className="buddee-intro-wave" aria-hidden="true">
          {[12, 20, 32, 48, 30, 64, 76, 44, 28, 48, 32, 20, 12].map((height, i) => <span key={i} style={{ height }} />)}
        </div><p>«Покажи заказы рядом со мной»</p><p>«Предложи 500»</p>
      </div> : <div className="buddee-intro-card buddee-intro-feature">
        <Mic size={42} aria-hidden="true" /><p>Микрофон можно выключить в любой момент.</p>
      </div>}
      <h1 ref={heading} tabIndex={-1}>{step === 2 && !microphoneAvailable ? 'Доступ к микрофону' : titles[step]}</h1>
      {step === 0 && <p>Buddee подскажет подходящие заказы и ставку. Решение всегда за тобой.</p>}
      {step === 1 && <p>Говори обычными словами. Будь внимателен при выборе заказа и подтверждении ставки.</p>}
      {step === 2 && <p>{microphoneAvailable
        ? 'Разреши доступ, если хочешь общаться голосом. Изучай экран только во время остановки.'
        : 'Голосовые команды недоступны в историческом прогоне.'}</p>}
      {permission === 'error' && <p role="alert">Микрофон недоступен. Можно повторить запрос или продолжить без него.</p>}
    </div>
    <footer className="buddee-footer buddee-intro-actions">
      <ol className="buddee-intro-progress" aria-label={`Шаг ${step + 1} из ${titles.length}`}>
        {titles.map((title, index) => <li key={title} aria-current={step === index ? 'step' : undefined} aria-label={title} />)}
      </ol>
      {step < 2 ? <button type="button" className="buddee-primary" onClick={() => setStep(step + 1)}>Далее</button> : <>
        {microphoneAvailable && <button type="button" className="buddee-primary" disabled={permission === 'pending'}
          onClick={() => void requestMicrophone()}>{permission === 'pending' ? 'Ожидаем разрешение…' : 'Включить микрофон'}</button>}
        <button type="button" className={microphoneAvailable ? 'buddee-secondary' : 'buddee-primary'} onClick={onContinue}>Пока без микрофона</button>
      </>}
      <button type="button" className={step === 2 ? 'buddee-link' : 'buddee-secondary'} onClick={goBack}>
        {step === 0 && !manual ? 'Назад к заказам' : 'Назад'}
      </button>
    </footer>
  </section>;
}
