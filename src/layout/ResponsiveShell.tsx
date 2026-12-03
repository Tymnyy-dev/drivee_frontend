import { useState } from 'react';
import { SimulationControls } from '../demo/SimulationControls';
import { EventStream } from '../demo/EventStream';
import { DriverApp } from '../driver/DriverApp';
import { PhoneFrame } from './PhoneFrame';
import { getReplayMode } from '../replay/useServerReplay';

export function ResponsiveShell() {
  const [panelOpen, setPanelOpen] = useState(false);
  const serverReplay = getReplayMode(window.location.search) === 'server';

  return (
    <div className="budee-shell">
      <aside className="demo-controls">
        <h1>Buddee<span>Симулятор смены</span></h1>
        <SimulationControls serverReplay={serverReplay} />
      </aside>
      <PhoneFrame>
        <DriverApp serverReplay={serverReplay} panelOpen={panelOpen} onTogglePanel={() => setPanelOpen((open) => !open)} />
      </PhoneFrame>
      <aside className="demo-events"><EventStream /></aside>
    </div>
  );
}
