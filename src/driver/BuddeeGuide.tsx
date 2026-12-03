import { ChartNoAxesColumn, ListOrdered, MapPin, Mic, Radio, Wallet, X } from 'lucide-react';

const chapters = [
  { title: 'Открой Buddee', description: 'Нажми Buddee в нижнем меню Drivee. Здесь доступны помощник и лента заказов.', Icon: Radio },
  { title: 'Начни смену', description: 'Выбери подготовленную смену и нажми «Начать смену». Перед запуском Buddee покажет три коротких шага.', Icon: ChartNoAxesColumn },
  { title: 'Просто скажи', description: 'Во время смены можешь обратиться к помощнику голосом. Микрофон можно выключить в любой момент.', example: '«Покажи заказы рядом со мной»', Icon: Mic },
  { title: 'Выбирай заказы', description: 'Посмотри рекомендацию и реши, принять заказ, предложить свою цену или пропустить.', example: '«Предложи 500»', Icon: ListOrdered },
  { title: 'Нет заказов?', description: 'Вернись к помощнику или проверь ленту, когда появятся новые заказы.', Icon: MapPin },
  { title: 'Подведи итоги', description: 'После завершения смены посмотри решения по заказам и выгрузи журнал.', Icon: Wallet },
];

export function BuddeeGuide({ onClose }: { onClose: () => void }) {
  return <section className="buddee-screen buddee-intro" aria-labelledby="buddee-guide-title"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header className="buddee-toolbar buddee-intro-toolbar">
      <button type="button" className="buddee-icon" aria-label="Закрыть мини-гайд" onClick={onClose} autoFocus><X size={20} /></button>
      <h1 id="buddee-guide-title">Знакомство</h1>
      <button type="button" className="buddee-link" onClick={onClose}>Пропустить</button>
    </header>
    <div className="buddee-body buddee-guide-body" tabIndex={0} aria-label="Содержание мини-гайда">
      <header className="buddee-guide-cover">
        <p>Добро пожаловать в</p><strong>Buddee</strong><p>Твой помощник в Drivee</p>
      </header>
      {chapters.map(({ title, description, example, Icon }) => (
        <section className="buddee-guide-chapter" key={title}>
          <div className="buddee-guide-preview" aria-hidden="true"><Icon size={28} /></div>
          <div><h2>{title}</h2><p>{description}</p>{example && <p>{example}</p>}</div>
        </section>
      ))}
      <aside className="buddee-intro-card">
        <h2>Дорога — на первом месте</h2>
        <p>Изучай заказы и экран только на остановке. Используй голос, когда это безопасно.</p>
      </aside>
      <footer className="buddee-guide-cover"><strong>Удачной смены!</strong><p>Buddee × Drivee</p></footer>
    </div>
    <footer className="buddee-footer buddee-intro-actions">
      <button type="button" className="buddee-primary" onClick={onClose}>Начать пользоваться</button>
      <button type="button" className="buddee-link" onClick={onClose}>Назад</button>
    </footer>
  </section>;
}
