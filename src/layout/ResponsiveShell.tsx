import { useState } from 'react';
import { SimulationControls } from '../demo/SimulationControls';
import { EventStream } from '../demo/EventStream';
import { DriverApp } from '../driver/DriverApp';
import { PhoneFrame } from './PhoneFrame';

export function ResponsiveShell() {
  const [panelOpen, setPanelOpen] = useState(false);

  return (
    <div className="budee-shell">
      <aside className="demo-controls">
        <h1>Buddee<span>Симулятор смены</span></h1>
        <SimulationControls />
      </aside>
      <PhoneFrame>
        <DriverApp panelOpen={panelOpen} onTogglePanel={() => setPanelOpen((open) => !open)} />
      </PhoneFrame>
      <aside className="demo-events"><EventStream /></aside>
    </div>
  );
}
