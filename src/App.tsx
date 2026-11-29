import { useMemo, useState } from 'react';
import { BottomNav, type MobileMainView } from './components/BottomNav';
import { CsvLoaderView } from './components/CsvLoaderView';
import { FeedPanel } from './components/FeedPanel';
import { OrderDetailModal } from './components/OrderDetailModal';
import { PaymentLogPanel } from './components/PaymentLogPanel';
import { RightPanel, type RightTab } from './components/RightPanel';
import { SmartNotificationOverlay } from './components/SmartNotificationOverlay';
import { TopBar } from './components/TopBar';
import { useShiftSimulator } from './hooks/useShiftSimulator';
import type { OrderSnapshot } from './types/ws';

export function App() {
  const sim = useShiftSimulator();
  const [rightTab, setRightTab] = useState<RightTab>('transcript');
  const [mobileView, setMobileView] = useState<MobileMainView>('orders');
  const [selectedOrder, setSelectedOrder] = useState<OrderSnapshot | null>(null);

  const skippedIds = useMemo(
    () => new Set(sim.skippedOrders.map((s) => s.order_id)),
    [sim.skippedOrders]
  );

  if (!sim.dataset || !sim.timeline) {
    return (
      <CsvLoaderView
        isLoading={sim.isLoading}
        error={sim.loadError}
        onLoadFiles={sim.loadFiles}
        onLoadSample={sim.loadSampleShift}
      />
    );
  }

  return (
    <div className="app-shell">
      <TopBar
        dataset={sim.dataset}
        isPlaying={sim.isPlaying}
        passengerInCar={sim.passengerInCar}
        speed={sim.speed}
        currentMs={sim.currentMs}
        startMs={sim.timeline.startMs}
        endMs={sim.timeline.endMs}
        ttlSeconds={sim.ttlSeconds}
        assistantMode={sim.assistantMode}
        wsUrl={sim.wsUrl}
        wsStatus={sim.wsStatus}
        wsError={sim.wsError}
        logCount={sim.logEntries.length}
        onPlay={sim.play}
        onPause={sim.pause}
        onTogglePassenger={() => sim.updateDriverState(sim.filters, !sim.passengerInCar)}
        onSetSpeed={sim.setSpeed}
        onSeek={sim.seekTo}
        onSetTtl={sim.setTtlSeconds}
        onSetAssistantMode={sim.setAssistantMode}
        onSetWsUrl={sim.setWsUrl}
        onConnectWs={sim.connectWs}
        onDisconnectWs={sim.disconnectWs}
        onExportLog={sim.exportLogCsv}
        onLoadFiles={sim.loadFiles}
      />

      {sim.dataset.warnings.length > 0 && (
        <div style={{ padding: '6px 12px 0' }}>
          <div className="warn-box">{sim.dataset.warnings[0]}</div>
        </div>
      )}

      {sim.loadError && (
        <div style={{ padding: '6px 12px 0' }}>
          <div className="error-box">{sim.loadError}</div>
        </div>
      )}

      <main className="workspace-grid">
        {mobileView === 'payment' ? (
          <PaymentLogPanel
            dataset={sim.dataset}
            decisionsByOrder={sim.decisionsByOrder}
            logCount={sim.logEntries.length}
            onExportLog={sim.exportLogCsv}
            mobileHidden={false}
          />
        ) : (
          <FeedPanel
            driverZone={sim.driverZone}
            radiusM={sim.radiusM}
            orders={sim.feedOrders}
            decisionsByOrder={sim.decisionsByOrder}
            skippedIds={skippedIds}
            filters={sim.filters}
            onSelectOrder={setSelectedOrder}
            mobileHidden={mobileView !== 'orders'}
          />
        )}

        <RightPanel
          activeTab={rightTab}
          onChangeTab={setRightTab}
          transcript={sim.transcript}
          skippedOrders={sim.skippedOrders}
          filters={sim.filters}
          onUpdateFilters={(next) => sim.updateDriverState(next, sim.passengerInCar)}
          isListening={sim.isListening}
          interimSpeech={sim.interimSpeech}
          voiceError={sim.voiceError}
          passengerInCar={sim.passengerInCar}
          soundEnabled={sim.soundEnabled}
          processLocally={sim.processLocally}
          assistantMode={sim.assistantMode}
          onToggleMic={() => void sim.toggleMicrophone()}
          onSendText={(txt) => sim.sendDriverText(txt)}
          onTogglePassenger={() => sim.updateDriverState(sim.filters, !sim.passengerInCar)}
          onToggleSound={() => sim.setSoundEnabled((s) => !s)}
          onToggleProcessLocally={() => sim.setProcessLocally((p) => !p)}
          mobileHidden={mobileView !== 'ai'}
        />
      </main>

      {sim.activeNotification && (
        <SmartNotificationOverlay
          notification={sim.activeNotification}
          currentMs={sim.currentMs}
          onAction={(cmd) => sim.sendDriverText(cmd)}
          onDismiss={sim.dismissNotification}
        />
      )}

      {selectedOrder && (
        <OrderDetailModal
          order={selectedOrder}
          onAccept={() => sim.sendDriverText('бери')}
          onBid={(bid) => sim.sendDriverText(`ставь ${bid}`)}
          onSkip={() => sim.sendDriverText('пропусти')}
          onClose={() => setSelectedOrder(null)}
        />
      )}

      <BottomNav
        activeView={mobileView}
        isListening={sim.isListening}
        ordersCount={sim.feedOrders.length}
        skippedCount={sim.skippedOrders.length}
        onSelectView={setMobileView}
      />
    </div>
  );
}
export default App;
