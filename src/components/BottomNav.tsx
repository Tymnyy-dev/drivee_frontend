import { List, Sparkles, Wallet } from 'lucide-react';

export type MobileMainView = 'orders' | 'ai' | 'payment';

interface BottomNavProps {
  activeView: MobileMainView;
  isListening: boolean;
  ordersCount: number;
  skippedCount: number;
  onSelectView: (view: MobileMainView) => void;
}

export function BottomNav({
  activeView,
  isListening,
  ordersCount,
  skippedCount,
  onSelectView,
}: BottomNavProps) {
  return (
    <nav className="bottom-nav" aria-label="Нижняя навигация">
      <button
        type="button"
        className={`bottom-nav-item ${activeView === 'orders' ? 'active' : ''}`}
        onClick={() => onSelectView('orders')}
      >
        <List size={20} />
        <span>Заказы ({ordersCount})</span>
      </button>

      <button
        type="button"
        className={`bottom-ai-btn ${activeView === 'ai' ? 'active' : ''} ${
          isListening ? 'listening' : ''
        }`}
        onClick={() => onSelectView('ai')}
      >
        <Sparkles size={18} />
        <span>{isListening ? 'Слушаю...' : 'Режим ИИ'}</span>
      </button>

      <button
        type="button"
        className={`bottom-nav-item ${activeView === 'payment' ? 'active' : ''}`}
        onClick={() => onSelectView('payment')}
      >
        <Wallet size={20} />
        <span>Оплата{skippedCount > 0 ? ` · ${skippedCount}` : ''}</span>
      </button>
    </nav>
  );
}
