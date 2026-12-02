import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { EventStream } from './EventStream';

vi.mock('../simulation/SimulatorProvider', () => ({
  useSimulator: () => ({
    simulationEvents: [{ type: 'shift_end', event_id: 'end', ts: '2025-12-10 21:57:12' }],
    transcript: [],
  }),
}));

it('renders the timestamp and description for the shift end event', () => {
  const html = renderToStaticMarkup(createElement(EventStream));
  expect(html).toContain('<time>21:57:12</time>');
  expect(html).toContain('<p>Смена завершена</p>');
});
