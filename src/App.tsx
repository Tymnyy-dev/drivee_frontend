import { useState } from 'react';
import { CsvLoaderView } from './components/CsvLoaderView';
import { DriverInputBar } from './components/DriverInputBar';
import { FeedPanel } from './components/FeedPanel';
import { RightPanel, type RightTab } from './components/RightPanel';
import { SmartNotificationOverlay } from './components/SmartNotificationOverlay';
import { TopBar } from './components/TopBar';
import { useShiftSimulator } from './hooks/useShiftSimulator';

type MobilePane = 'feed' | 'transcript' | 'skipped';

export function App() {
  const sim = useShiftSimulator();
  const [rightTab, setRightTab] = useState<RightTab>('transcript');
  const [mobilePane, setMobilePane] = useState<MobilePane>('feed');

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

      <div className="mobile-tabs">
        <button
          type="button"
          className={`btn btn-chip ${mobilePane === 'feed' ? 'active' : ''}`}
          onClick={() => setMobilePane('feed')}
        >
          Лента ({sim.feedOrders.length})
        </button>
        <button
          type="button"
          className={`btn btn-chip ${mobilePane === 'transcript' ? 'active' : ''}`}
          onClick={() => {
            setMobilePane('transcript');
            setRightTab('transcript');
          }}
        >
          Диалог ({sim.transcript.length})
        </button>
        <button
          type="button"
          className={`btn btn-chip ${mobilePane === 'skipped' ? 'active' : ''}`}
          onClick={() => {
            setMobilePane('skipped');
            setRightTab('skipped');
          }}
        >
          Пропущено ({sim.skippedOrders.length})
        </button>
      </div>

      <main className="workspace-grid">
        <FeedPanel
          driverZone={sim.driverZone}
          radiusM={sim.radiusM}
          orders={sim.feedOrders}
          decisionsByOrder={sim.decisionsByOrder}
          mobileHidden={mobilePane !== 'feed'}
        />

        <RightPanel
          activeTab={rightTab}
          onChangeTab={(tab) => {
            setRightTab(tab);
            setMobilePane(tab);
          }}
          transcript={sim.transcript}
          skippedOrders={sim.skippedOrders}
          filters={sim.filters}
          onUpdateFilters={(next) => sim.updateDriverState(next, sim.passengerInCar)}
          mobileHidden={mobilePane === 'feed'}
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

      <DriverInputBar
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
      />
    </div>
  );
}
export default App;
