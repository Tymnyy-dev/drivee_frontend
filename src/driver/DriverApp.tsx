import { useLayoutEffect, useRef, useState } from 'react';
import { BottomNav, type DriverView } from '../components/BottomNav';
import { OrderDetailModal } from '../components/OrderDetailModal';
import { PaymentLogPanel } from '../components/PaymentLogPanel';
import { RightPanel, type RightTab } from '../components/RightPanel';
import { SmartNotificationOverlay } from '../components/SmartNotificationOverlay';
import { SimulationControls } from '../demo/SimulationControls';
import { useSimulator } from '../simulation/SimulatorProvider';
import { OrdersScreen } from './OrdersScreen';
import { BuddeeScreen, getRecommendedIds } from './BuddeeScreen';
import { BuddeeOrdersScreen } from './BuddeeOrdersScreen';
import { BuddeeReplayOrderScreen } from './BuddeeReplayOrderScreen';
import { BuddeeOrderDetails, BuddeeOrderOutcome, type BuddeeOrderResult } from './BuddeeOrderDetails';
import { useServerReplay } from '../replay/useServerReplay';
import { useReplayVoice } from '../replayVoice/useReplayVoice';
import { numberedHistoricalFeed, orderNumber, type FeedOrder, type HistoricalOrder } from '../replay/replayFeed';
import { readDecisions } from '../replay/replayProtocol';
import type { LoadedShiftDataset } from '../types/dataset';

type SelectedOrder =
  | { source: 'csv'; orderId: number; dataset: LoadedShiftDataset | null; mode: 'mock' | 'ws';
      fromBuddee: boolean; recommended: boolean; expiresAt?: number }
  | { source: 'replay'; orderId: string; runId: string };

type OrderOutcome = { status: BuddeeOrderResult; dataset: LoadedShiftDataset | null; mode: 'mock' | 'ws';
  fromNotification?: boolean;
  bid?: { commandId: string; orderId: number; amount: number } };

export function DriverApp({ serverReplay, panelOpen, onTogglePanel }: {
  serverReplay: boolean;
  panelOpen: boolean;
  onTogglePanel: () => void;
}) {
  const sim = useSimulator();
  const replay = useServerReplay(serverReplay);
  const [answering, setAnswering] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const decisions = readDecisions(replay?.state?.decisions);
  const [view, setView] = useState<DriverView>('orders');
  const [showBuddeeFeed, setShowBuddeeFeed] = useState(false);
  const [rightTab, setRightTab] = useState<RightTab>('transcript');
  const [selection, setSelection] = useState<SelectedOrder | null>(null);
  const [outcome, setOutcome] = useState<OrderOutcome | null>(null);
  // The shift of the server replay has just started: go straight to the order feed.
  const replayStatus = serverReplay ? replay?.state?.status : undefined;
  const [seenStatus, setSeenStatus] = useState(replayStatus);
  if (seenStatus !== replayStatus) {
    setSeenStatus(replayStatus);
    if (replayStatus === 'running' && seenStatus !== 'paused') {
      setView('ai');
      setShowBuddeeFeed(true);
    }
  }
  useLayoutEffect(() => {
    setSelection(null);
    setOutcome(null);
  }, [sim.runId]);
  const runId = replay?.state?.runId;
  const activeNotification = serverReplay ? null : sim.activeNotification;
  const notification = activeNotification && sim.currentMs < activeNotification.expiresAtMs ? activeNotification : null;
  const [submittedNotification, setSubmittedNotification] = useState<typeof notification>(null);
  const csvSelection = !serverReplay && selection?.source === 'csv' &&
    selection.dataset === sim.dataset && selection.mode === sim.assistantMode ? selection : null;
  const liveOrder = csvSelection
    ? sim.feedOrders.find(order => order.order_id === csvSelection.orderId) : undefined;
  const matchingNotification = csvSelection && activeNotification?.order_id === csvSelection.orderId ? activeNotification : null;
  const expired = csvSelection?.expiresAt !== undefined && (!matchingNotification || sim.currentMs >= csvSelection.expiresAt);
  const selectedOrder = csvSelection && !matchingNotification && !expired &&
    !(view === 'ai' && sim.decisionsByOrder[csvSelection.orderId])
    ? liveOrder : undefined;
  const historicalOrder = serverReplay && selection?.source === 'replay' && selection.runId === runId
    ? replay?.feed?.orders.find(order => order.order_id === selection.orderId) : undefined;
  const replayVoice = useReplayVoice({ replay, selected: historicalOrder, decisions, onSelectOrder: selectOrder, onAnswer: answerOrder });
  if (csvSelection?.fromBuddee && (!liveOrder || expired || (matchingNotification && !notification))) {
    setSelection(null);
    setOutcome({ status: 'unavailable', dataset: sim.dataset, mode: sim.assistantMode });
  } else if (csvSelection?.fromBuddee && matchingNotification && csvSelection.expiresAt === undefined) {
    setSelection({ ...csvSelection, expiresAt: matchingNotification.expiresAtMs });
  } else if (selection && !selectedOrder && !historicalOrder && !(csvSelection?.fromBuddee && matchingNotification)) {
    setSelection(null);
  }

  const currentOutcome = !serverReplay && outcome?.dataset === sim.dataset && outcome.mode === sim.assistantMode ? outcome : null;
  if (outcome && (!currentOutcome || (!outcome.fromNotification && (view !== 'ai' || !showBuddeeFeed)))) setOutcome(null);
  else if (currentOutcome?.bid && (currentOutcome.status === 'sent' || currentOutcome.status === 'unknown')) {
    const bid = currentOutcome.bid;
    const local = sim.decisionsByOrder[bid.orderId];
    const confirmation = sim.bidConfirmation;
    if (currentOutcome.mode === 'mock' && local?.decision === 'bid' && local.bid === bid.amount) {
      setOutcome({ ...currentOutcome, status: 'mock-confirmed' });
    } else if (currentOutcome.mode === 'ws' && confirmation?.commandId === bid.commandId &&
      confirmation.orderId === bid.orderId && confirmation.amount === bid.amount) {
      setOutcome({ ...currentOutcome, status: 'server-confirmed' });
    } else if (currentOutcome.mode === 'ws' && currentOutcome.status === 'sent' && sim.wsStatus !== 'connected') {
      setOutcome({ ...currentOutcome, status: 'unknown' });
    }
  }

  // A command consumes the currently displayed target before React commits a new view.
  const actionableSelection = useRef<SelectedOrder | null>(null);
  const notificationAction = useRef<typeof notification>(null);
  useLayoutEffect(() => {
    actionableSelection.current = selectedOrder && !notification ? selection : null;
    return () => { actionableSelection.current = null; };
  }, [selectedOrder, notification, selection]);
  useLayoutEffect(() => {
    notificationAction.current = notification;
    return () => { notificationAction.current = null; };
  }, [notification]);

  function closeDetails() {
    actionableSelection.current = null;
    setAnswerError(null);
    setSelection(null);
  }

  async function answerOrder(order: HistoricalOrder, decision: 'accept' | 'decline', price?: number): Promise<string | null> {
    if (!replay) return 'Нет связи с сервером.';
    setAnswering(true);
    setAnswerError(null);
    const error = await replay.answer(order.order_id, decision, price);
    setAnswering(false);
    setAnswerError(error);
    if (!error) {
      // Accepted, bid or hidden: back to the order feed.
      closeDetails();
      setView('ai');
      setShowBuddeeFeed(true);
    }
    return error;
  }

  function sendOrderAction(text: string) {
    if (!selectedOrder || !selection || actionableSelection.current !== selection) return;
    closeDetails();
    sim.sendDriverText(text, undefined, selectedOrder.order_id);
  }

  function submitBid(amount: number, orderId: number, fromNotification = false) {
    const submission = sim.sendDriverText(`ставь ${amount}`, undefined, orderId);
    setOutcome({ dataset: sim.dataset, mode: sim.assistantMode,
      fromNotification,
      status: submission?.sent ? 'sent' : 'unknown',
      bid: submission && { commandId: submission.commandId, orderId, amount } });
  }

  function sendBid(amount: number) {
    if (!selectedOrder || !selection || actionableSelection.current !== selection) return;
    closeDetails();
    submitBid(amount, selectedOrder.order_id);
  }

  const voiceBusy = sim.voiceActivity === 'processing' || sim.voiceActivity === 'setup';
  function sendNotificationAction(text: string) {
    if (!notification || voiceBusy || notificationAction.current !== notification || !sim.isNotificationCurrent(notification) ||
        (sim.contest && sim.decisionsByOrder[notification.order_id])) return;
    notificationAction.current = null;
    setSubmittedNotification(notification);
    sim.leaveVoiceScreen();
    const bid = /^ставь (\d+)$/.exec(text);
    if (bid) {
      submitBid(Number(bid[1]), notification.order_id, true);
      sim.dismissNotification(notification);
    } else sim.sendDriverText(text, undefined, notification.order_id);
  }

  function dismissNotification() {
    if (!notification || !sim.isNotificationCurrent(notification)) return;
    notificationAction.current = null;
    sim.dismissNotification(notification);
  }

  function selectOrder(order: FeedOrder) {
    if (typeof order.order_id === 'string') {
      if (serverReplay && runId) setSelection({ source: 'replay', orderId: order.order_id, runId });
    } else if (!serverReplay && order.order_id !== activeNotification?.order_id) {
      setOutcome(null);
      setSelection({ source: 'csv', orderId: order.order_id, dataset: sim.dataset, mode: sim.assistantMode, fromBuddee: view === 'ai' && showBuddeeFeed,
        recommended: recommendedIds.has(order.order_id) });
    }
  }

  function selectView(next: DriverView) {
    if (next === view) {
      closeDetails();
      return;
    }
    if (view === 'ai' && !showBuddeeFeed) sim.leaveVoiceScreen();
    closeDetails();
    setOutcome(null);
    setShowBuddeeFeed(false);
    setView(next);
  }

  const recommendedIds = getRecommendedIds(sim);
  const buddeeOrders = serverReplay ? [] : sim.contest ? sim.feedOrders
    : sim.feedOrders.filter(order => !sim.decisionsByOrder[order.order_id]);
  const demoNotification = Boolean(sim.assistantMode === 'mock' && notification?.order && !sim.decisionsByOrder[notification.order_id]);
  const selectedRecommendation = selectedOrder && csvSelection?.fromBuddee && csvSelection.recommended
    && !sim.decisionsByOrder[selectedOrder.order_id] ? selectedOrder : null;

  const notificationScreen = Boolean(notification || currentOutcome?.fromNotification);
  return (
    <main className={`driver-app${view === 'orders' ? ' driver-app--orders' : ''}${notificationScreen ? ' driver-app--notification' : ''}`}>
      <div className="driver-content" inert={Boolean(notification || selectedRecommendation || currentOutcome)}>
        {(view === 'orders' || view === 'priority') && (
          <OrdersScreen panelOpen={panelOpen} onTogglePanel={onTogglePanel}
            variant={view}
            recommendedIds={recommendedIds} serverReplay={serverReplay}
            historicalFeed={replay?.feed ?? null} onSelectOrder={selectOrder} />
        )}
        {view === 'payment' && (sim.dataset ? (
          <PaymentLogPanel dataset={sim.dataset} decisionsByOrder={sim.decisionsByOrder}
            logCount={sim.logEntries.length} onExportLog={sim.exportLogCsv} canExportLog={sim.canExportLog} mobileHidden={false} />
        ) : <p className="driver-message">Смена не загружена</p>)}
        {view === 'ai' && (showBuddeeFeed ? (
          <BuddeeOrdersScreen orders={buddeeOrders}
            recommendedIds={recommendedIds} historicalFeed={replay?.feed ?? null} decisions={decisions} serverReplay={serverReplay} preserveOrder={sim.contest}
            hasFeedSnapshot={sim.hasFeedSnapshot} onShift={sim.shiftPhase === 'active'} driverZone={sim.driverZone}
            onOrders={() => selectView('orders')}
            demo={sim.assistantMode === 'mock'} onSelectOrder={selectOrder} onBack={() => {
              closeDetails();
              setShowBuddeeFeed(false);
            }} />
        ) : (
          <BuddeeScreen replay={replay} replayVoice={serverReplay ? replayVoice : null} hasOrders={buddeeOrders.length > 0} onBack={() => selectView('orders')} onSetup={onTogglePanel}
            onOpenFeed={() => {
              sim.leaveVoiceScreen();
              closeDetails();
              setShowBuddeeFeed(true);
            }} history={
          <RightPanel activeTab={rightTab} onChangeTab={setRightTab}
            readOnly={!serverReplay && sim.shiftPhase === 'ended'}
            transcript={sim.transcript} skippedOrders={sim.skippedOrders} filters={sim.filters}
            onUpdateFilters={sim.updateFilters}
            isListening={sim.isListening} interimSpeech={sim.interimSpeech}
            voiceError={sim.voiceError} passengerInCar={sim.passengerInCar}
            soundEnabled={sim.soundEnabled} voiceControl={serverReplay ? {
              label: replayVoice.status === 'off' ? 'Включить голос' : 'Выключить голос',
              statusText: replayVoice.error || replayVoice.blocked || (replayVoice.status === 'off' ? 'Голос выключен.' : 'Голос включён.'),
              disabled: replayVoice.blocked !== null && replayVoice.status === 'off', canPrepare: false,
            } : sim.voiceControl}
            onPrepareVoice={() => void sim.prepareVoice()} onToggleMic={() => serverReplay ? replayVoice.toggle() : void sim.toggleMicrophone()}
            onSendText={sim.sendDriverText} onTogglePassenger={sim.togglePassenger}
            onToggleSound={() => sim.setSoundEnabled((enabled) => !enabled)}
            mobileHidden={false} />} />
        ))}
      </div>
      <BottomNav activeView={view} isListening={sim.isListening} onSelectView={selectView} />
      {notification && <SmartNotificationOverlay key={notification.presentationId ?? notification.eventId ?? notification.order_id}
        notification={notification} currentMs={sim.currentMs} demo={demoNotification} voiceBusy={voiceBusy}
        actionSubmitted={notification === submittedNotification || (sim.contest && Boolean(sim.decisionsByOrder[notification.order_id]))}
        onAction={sendNotificationAction} onDismiss={sim.contest ? undefined : dismissNotification}
        onEmergencyStop={sim.contest ? sim.stopSemifinal : undefined} />}
      {!notification && selectedRecommendation && <BuddeeOrderDetails key={selectedRecommendation.order_id}
        order={selectedRecommendation} onClose={closeDetails} onBid={sendBid} onAction={sendOrderAction} />}
      {!notification && currentOutcome && <BuddeeOrderOutcome result={currentOutcome.status} onShift={sim.shiftPhase === 'active'}
        closeLabel={currentOutcome.fromNotification ? 'Вернуться' : undefined}
        onClose={() => setOutcome(null)} />}
      {historicalOrder && <BuddeeReplayOrderScreen order={historicalOrder} onClose={closeDetails}
        number={numberedHistoricalFeed(replay?.feed ?? null, decisions).find(entry => entry.order.order_id === historicalOrder.order_id)?.number
          ?? orderNumber(historicalOrder, 1)} actions={{
        decision: decisions[historicalOrder.order_id], pending: answering, error: answerError,
        onAccept: price => void answerOrder(historicalOrder, 'accept', price),
        onHide: () => void answerOrder(historicalOrder, 'decline'),
      }} />}
      {!notification && selectedOrder && !selectedRecommendation && <OrderDetailModal order={selectedOrder}
        onClose={closeDetails} actions={{
          accept: () => sendOrderAction('бери'),
          bid: (bid) => sendOrderAction(`ставь ${bid}`),
          skip: () => sendOrderAction('пропусти'),
        }} />}
      {panelOpen && <section className="driver-simulation" role="dialog" aria-modal="true" inert={notificationScreen}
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
