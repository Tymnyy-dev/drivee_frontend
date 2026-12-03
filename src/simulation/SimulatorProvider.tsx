import { createContext, useContext, useState, type ReactNode } from 'react';
import { useShiftSimulator } from '../hooks/useShiftSimulator';

const SimulatorContext = createContext<ReturnType<typeof useShiftSimulator> | null>(null);

export function SimulatorProvider({ children }: { children: ReactNode }) {
  const [semifinal] = useState(() => {
    if (typeof window === 'undefined') return undefined;
    const params = new URLSearchParams(window.location.search);
    if (params.get('replay') !== 'csv' || params.get('semifinal') !== '1') return undefined;
    return { start: params.get('windowStart'), end: params.get('windowEnd') };
  });
  const simulator = useShiftSimulator(semifinal);
  return <SimulatorContext.Provider value={simulator}>{children}</SimulatorContext.Provider>;
}

export function useSimulator() {
  const simulator = useContext(SimulatorContext);
  if (!simulator) throw new Error('SimulatorProvider is required');
  return simulator;
}
