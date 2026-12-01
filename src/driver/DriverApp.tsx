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

export function DriverApp({ panelOpen, onTogglePanel }: { panelOpen: boolean; onTogglePanel: () => void }) {
  const sim = useSimulator();
  const [view, setView] = useState<DriverView>('orders');
  const [rightTab, setRightTab] = useState<RightTab>('transcript');
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const selectedOrder = sim.feedOrders.find((order) => order.order_id === selectedOrderId);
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
            recommendedIds={recommendedIds}
            onSelectOrder={(order) => setSelectedOrderId(order.order_id)} />
        )}
        {view === 'payment' && (sim.dataset ? (
          <PaymentLogPanel dataset={sim.dataset} decisionsByOrder={sim.decisionsByOrder}
            logCount={sim.logEntries.length} onExportLog={sim.exportLogCsv} mobileHidden={false} />
        ) : <p className="driver-message">Смена не загружена</p>)}
        {view === 'ai' && (
          <BuddeeScreen onBack={() => setView('orders')} onSetup={onTogglePanel}
            onSelectOrder={(order) => setSelectedOrderId(order.order_id)} history={
          <RightPanel activeTab={rightTab} onChangeTab={setRightTab}
            transcript={sim.transcript} skippedOrders={sim.skippedOrders} filters={sim.filters}
            onUpdateFilters={(next) => sim.updateDriverState(next, sim.passengerInCar)}
            isListening={sim.isListening} interimSpeech={sim.interimSpeech}
            voiceError={sim.voiceError} passengerInCar={sim.passengerInCar}
            soundEnabled={sim.soundEnabled} processLocally={sim.processLocally}
            assistantMode={sim.assistantMode} onToggleMic={() => void sim.toggleMicrophone()}
            onSendText={sim.sendDriverText} onTogglePassenger={() => sim.updateDriverState(sim.filters, !sim.passengerInCar)}
            onToggleSound={() => sim.setSoundEnabled((enabled) => !enabled)}
            onToggleProcessLocally={() => sim.setProcessLocally((enabled) => !enabled)}
            mobileHidden={false} />} />
        )}
      </div>
      <BottomNav activeView={view} isListening={sim.isListening} onSelectView={(next) => {
        setSelectedOrderId(null);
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
        order={selectedRecommendation} demo={sim.assistantMode === 'mock'} onClose={() => setSelectedOrderId(null)}
        onCommand={(text) => {
          sim.sendDriverText(text, undefined, selectedRecommendation.order_id);
          setSelectedOrderId(null);
        }} />}
      {!notification && selectedOrder && !selectedRecommendation && <OrderDetailModal order={selectedOrder} onClose={() => setSelectedOrderId(null)}
        onAccept={() => sim.sendDriverText('бери', undefined, selectedOrder.order_id)}
        onBid={(bid) => sim.sendDriverText(`ставь ${bid}`, undefined, selectedOrder.order_id)}
        onSkip={() => sim.sendDriverText('пропусти', undefined, selectedOrder.order_id)} />}
      {panelOpen && <section className="driver-simulation" role="dialog" aria-modal="true"
        aria-label="Управление симуляцией" onKeyDown={(event) => {
          if (event.key === 'Escape') onTogglePanel();
        }}>
        <div className="driver-simulation-heading">
          <h2>Управление симуляцией</h2>
          <button className="btn" onClick={onTogglePanel} autoFocus>Закрыть</button>
        </div>
        <SimulationControls />
      </section>}
    </main>
  );
}
