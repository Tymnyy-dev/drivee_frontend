import { MapPinOff } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';

export function BuddeeDirectionScreen({ driverZone, onBack }: {
  driverZone: number | null;
  onBack: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);

  return <section className="buddee-screen buddee-direction" aria-labelledby="buddee-direction-title"
    onKeyDown={event => { if (event.key === 'Escape') onBack(); }}>
    <h1 id="buddee-direction-title" ref={heading} tabIndex={-1}>Куда поехать</h1>
    <div className="buddee-body buddee-direction-body">
      <div className="buddee-direction-map">
        <MapPinOff size={40} strokeWidth={1.6} aria-hidden="true" />
        <p>Карта недоступна</p>
      </div>
      <div className="buddee-direction-status">
        <h2>Рекомендация направления недоступна</h2>
        {driverZone !== null && <p>Текущая зона: {driverZone}</p>}
      </div>
      <p className="buddee-direction-note">У Buddee пока нет данных о спросе по районам.</p>
    </div>
    <footer className="buddee-footer buddee-direction-actions">
      <button type="button" className="buddee-primary" onClick={onBack}>Назад</button>
    </footer>
  </section>;
}
