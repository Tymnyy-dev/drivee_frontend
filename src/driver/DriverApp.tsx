import { useState } from 'react';
import { BottomNav, type DriverView } from '../components/BottomNav';
import { OrderDetailModal } from '../components/OrderDetailModal';
import { PaymentLogPanel } from '../components/PaymentLogPanel';
import { RightPanel, type RightTab } from '../components/RightPanel';
import { SmartNotificationOverlay } from '../components/SmartNotificationOverlay';
import { SimulationControls } from '../demo/SimulationControls';
import { useSimulator } from '../simulation/SimulatorProvider';
import { OrdersScreen } from './OrdersScreen';
import { BuddeeScreen, getRecommendedIds } from './BuddeeScreen';
import { BuddeeRecommendation } from './BuddeeRecommendation';
import { useServerReplay } from '../replay/useServerReplay';
import type { FeedOrder } from '../replay/replayFeed';

type SelectedOrder = number | { orderId: string; runId: string };

export function DriverApp({ serverReplay, panelOpen, onTogglePanel }: {
  serverReplay: boolean;
  panelOpen: boolean;
  onTogglePanel: () => void;
}) {
  const sim = useSimulator();
  const replay = useServerReplay(serverReplay);
  const [view, setView] = useState<DriverView>('orders');
  const [rightTab, setRightTab] = useState<RightTab>('transcript');
  const [selection, setSelection] = useState<SelectedOrder | null>(null);
  const runId = replay?.state?.runId;
  const selectedOrder = !serverReplay && typeof selection === 'number'
    ? sim.feedOrders.find(order => order.order_id === selection) : undefined;
  const historicalOrder = selection && typeof selection === 'object' && selection.runId === runId
    ? replay?.feed?.orders.find(order => order.order_id === selection.orderId) : undefined;
  if (selection && typeof selection === 'object' && !historicalOrder) setSelection(null);

  function selectOrder(order: FeedOrder) {
    if (typeof order.order_id === 'string') {
      if (runId) setSelection({ orderId: order.order_id, runId });
    } else if (!serverReplay) {
      setSelection(order.order_id);
    }
  }
  const notification = sim.activeNotification;
  const recommendedIds = getRecommendedIds(sim);
  const demoNotification = sim.assistantMode === 'mock' && notification?.order && !sim.decisionsByOrder[notification.order_id]
    ? notification : null;
  const selectedRecommendation = selectedOrder && view === 'ai' && recommendedIds.has(selectedOrder.order_id)
    && !sim.decisionsByOrder[selectedOrder.order_id] ? selectedOrder : null;

  return (
    <main className="driver-app">
      <div className="driver-content">
        {(view === 'orders' || view === 'priority') && (
          <OrdersScreen panelOpen={panelOpen} onTogglePanel={onTogglePanel}
            recommendedIds={recommendedIds} serverReplay={serverReplay}
            historicalFeed={replay?.feed ?? null} onSelectOrder={selectOrder} />
        )}
        {view === 'payment' && (sim.dataset ? (
          <PaymentLogPanel dataset={sim.dataset} decisionsByOrder={sim.decisionsByOrder}
            logCount={sim.logEntries.length} onExportLog={sim.exportLogCsv} mobileHidden={false} />
        ) : <p className="driver-message">Смена не загружена</p>)}
        {view === 'ai' && (
          <BuddeeScreen replay={replay} onBack={() => {
            sim.leaveVoiceScreen();
            setView('orders');
          }} onSetup={onTogglePanel}
            onSelectOrder={selectOrder} history={
          <RightPanel activeTab={rightTab} onChangeTab={setRightTab}
            transcript={sim.transcript} skippedOrders={sim.skippedOrders} filters={sim.filters}
            onUpdateFilters={sim.updateFilters}
            isListening={sim.isListening} interimSpeech={sim.interimSpeech}
            voiceError={sim.voiceError} passengerInCar={sim.passengerInCar}
            soundEnabled={sim.soundEnabled} voiceControl={serverReplay ? {
              label: 'Микрофон недоступен', statusText: 'Голосовые команды недоступны в историческом прогоне.',
              disabled: true, canPrepare: false,
            } : sim.voiceControl}
            onPrepareVoice={() => void sim.prepareVoice()} onToggleMic={() => void sim.toggleMicrophone()}
            onSendText={sim.sendDriverText} onTogglePassenger={sim.togglePassenger}
            onToggleSound={() => sim.setSoundEnabled((enabled) => !enabled)}
            mobileHidden={false} />} />
        )}
      </div>
      <BottomNav activeView={view} isListening={sim.isListening} onSelectView={(next) => {
        if (view === 'ai' && next !== 'ai') sim.leaveVoiceScreen();
        setSelection(null);
        setView(next);
      }} />
      {demoNotification?.order && <BuddeeRecommendation key={`notification-${demoNotification.order_id}-${demoNotification.sentTsMs}`}
        order={{ ...demoNotification.order, passenger_price: demoNotification.price, recommended_price: null, pickup_m: demoNotification.pickup_m }}
        demo countdown={{ remainingMs: Math.max(0, demoNotification.expiresAtMs - sim.currentMs), totalMs: demoNotification.ttlSeconds * 1000 }}
        onClose={sim.dismissNotification} onCommand={(text) => sim.sendDriverText(text, undefined, demoNotification.order_id)} />}
      {notification && !demoNotification && <SmartNotificationOverlay notification={notification} currentMs={sim.currentMs}
        onAction={(text) => sim.sendDriverText(text, undefined, notification.order_id)}
        onDismiss={sim.dismissNotification} />}
      {!notification && selectedRecommendation && <BuddeeRecommendation key={selectedRecommendation.order_id}
        order={selectedRecommendation} demo={sim.assistantMode === 'mock'} onClose={() => setSelection(null)}
        onCommand={(text) => {
          sim.sendDriverText(text, undefined, selectedRecommendation.order_id);
          setSelection(null);
        }} />}
      {historicalOrder && <OrderDetailModal order={historicalOrder} onClose={() => setSelection(null)} />}
      {!notification && selectedOrder && !selectedRecommendation && <OrderDetailModal order={selectedOrder}
        onClose={() => setSelection(null)} actions={{
          accept: () => sim.sendDriverText('бери', undefined, selectedOrder.order_id),
          bid: (bid) => sim.sendDriverText(`ставь ${bid}`, undefined, selectedOrder.order_id),
          skip: () => sim.sendDriverText('пропусти', undefined, selectedOrder.order_id),
        }} />}
      {panelOpen && <section className="driver-simulation" role="dialog" aria-modal="true"
        aria-label="Управление симуляцией" onKeyDown={(event) => {
          if (event.key === 'Escape') onTogglePanel();
        }}>
        <div className="driver-simulation-heading">
          <h2>Управление симуляцией</h2>
          <button className="btn" onClick={onTogglePanel} autoFocus>Закрыть</button>
        </div>
        <SimulationControls serverReplay={serverReplay} />
      </section>}
    </main>
  );
}
