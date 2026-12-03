import type { CSSProperties } from 'react';

export type DriverView = 'orders' | 'priority' | 'payment' | 'ai';

const tabs = [
  { view: 'orders', label: 'Заказы', asset: 'orders' },
  { view: 'priority', label: 'Приоритет', asset: 'priority' },
  { view: 'payment', label: 'Оплата', asset: 'payment' },
  { view: 'ai', label: 'Buddee', asset: 'budee' },
] as const;

interface BottomNavProps {
  activeView: DriverView;
  isListening: boolean;
  onSelectView: (view: DriverView) => void;
}

export function BottomNav({ activeView, isListening, onSelectView }: BottomNavProps) {
  return (
    <nav className="driver-nav" aria-label="Нижняя навигация">
      {tabs.map(({ view, label, asset }) => (
        <button key={view} type="button" className={`driver-tab driver-tab-${asset}`}
          aria-current={activeView === view ? 'page' : undefined}
          aria-label={view === 'ai' && isListening ? 'Buddee слушает' : label}
          onClick={() => onSelectView(view)}>
          <span className="driver-tab-icon" aria-hidden="true"
            style={{ '--drivee-icon': `url("/drivee/${asset}.svg")` } as CSSProperties} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
