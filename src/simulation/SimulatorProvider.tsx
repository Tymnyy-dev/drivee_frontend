import { createContext, useContext, type ReactNode } from 'react';
import { useShiftSimulator } from '../hooks/useShiftSimulator';

const SimulatorContext = createContext<ReturnType<typeof useShiftSimulator> | null>(null);

export function SimulatorProvider({ children }: { children: ReactNode }) {
  const simulator = useShiftSimulator();
  return <SimulatorContext.Provider value={simulator}>{children}</SimulatorContext.Provider>;
}

export function useSimulator() {
  const simulator = useContext(SimulatorContext);
  if (!simulator) throw new Error('SimulatorProvider is required');
  return simulator;
}
