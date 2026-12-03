import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BottomNav, type DriverView } from '../components/BottomNav';
import { SimulatorProvider } from '../simulation/SimulatorProvider';
import { DriverApp } from './DriverApp';

describe('driver navigation baseline', () => {
  it('opens on Orders in both replay modes and exposes all four tabs', () => {
    for (const serverReplay of [false, true]) {
      const markup = renderToStaticMarkup(
        <SimulatorProvider>
          <DriverApp serverReplay={serverReplay} panelOpen={false} onTogglePanel={vi.fn()} />
        </SimulatorProvider>,
      );

      expect(markup).toContain('aria-current="page" aria-label="Заказы"');
      expect(markup).toContain('aria-label="Приоритет"');
      expect(markup).toContain('aria-label="Оплата"');
      expect(markup).toContain('aria-label="Buddee"');
      expect(markup).toContain('aria-label="Лента Drivee"');
      expect(markup).toContain('Ожидаем снимок ленты');
      expect(markup).not.toContain('aria-label="Управление симуляцией"');
    }
  });

  it('keeps the current tab and the microphone indicator independent', () => {
    const render = (activeView: DriverView, isListening: boolean) => renderToStaticMarkup(
      <BottomNav activeView={activeView} isListening={isListening} onSelectView={vi.fn()} />,
    );

    const listening = render('ai', true);
    expect(listening).toContain('aria-current="page" aria-label="Buddee слушает"');
    expect(listening.match(/aria-current="page"/g)).toHaveLength(1);

    const payment = render('payment', false);
    expect(payment).toContain('aria-current="page" aria-label="Оплата"');
    expect(payment).toContain('aria-label="Buddee"');
    expect(payment).not.toContain('Buddee слушает');
    expect(payment.match(/aria-current="page"/g)).toHaveLength(1);
  });
});
