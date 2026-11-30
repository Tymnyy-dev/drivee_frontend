import { ResponsiveShell } from './layout/ResponsiveShell';
import { SimulatorProvider } from './simulation/SimulatorProvider';

export function App() {
  return <SimulatorProvider><ResponsiveShell /></SimulatorProvider>;
}

export default App;
