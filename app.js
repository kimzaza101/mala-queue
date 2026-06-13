/* =========================================
   🌶️ MALA QUEUE SYSTEM - APPLICATION LOGIC
   ========================================= */

(function () {
  'use strict';

  // =============================================
  // STATE
  // =============================================
  const STORAGE_PREFIX = 'mala_queue_';
  const PRICE_PER_STICK = 10;
  const PRICE_PER_SAUCE = 10;
  let API_URL = window.location.origin;
  if (!API_URL || API_URL === 'null' || API_URL.startsWith('file')) {
    API_URL = 'http://localhost:8766';
  }
  let serverConnected = false;
  let lastSubmitTime = 0;

  let state = {
    orders: [],
    nextQueueNumber: 1,
    date: getTodayDate(),
    activeFilter: 'all',
    editingId: null,
    selectedForPayment: new Set(),
    webhookUrl: 'https://script.google.com/macros/s/AKfycbxEyQWHH5yG5sO0WoVPms3PVgJW4KNewDkxtCOQy2rCNLje1JZkPB4hMG2qlW1JLVdm/exec',
  };

  // Form state (current selections)
  let form = {
    stickCount: '',
    type: 'grill',
    spiceLevel: 'กลาง',
    customSpice: '',
    dineOption: 'dine-in',
    sauceCount: 0,
    paymentMethod: 'cash',
    isPaid: true,
  };

  // =============================================
  // DOM REFERENCES
  // =============================================
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const DOM = {
    // Inputs
    inputSticks: $('#input-sticks'),
    inputCustomSpice: $('#input-custom-spice'),

    // Sections
    groupSpice: $('#group-spice'),
    groupDine: $('#group-dine'),
    groupPayment: $('#group-payment'),
    customSpiceRow: $('#custom-spice-row'),

    // Sauce
    sauceCount: $('#sauce-count'),
    saucePrice: $('#sauce-price'),
    btnSauceMinus: $('#btn-sauce-minus'),
    btnSaucePlus: $('#btn-sauce-plus'),

    // Displays
    totalPrice: $('#total-price'),
    priceDisplay: $('#price-display'),
    nextQueueBadge: $('#next-queue-badge'),
    orderCount: $('#order-count'),

    // Buttons
    btnSubmit: $('#btn-submit'),
    btnStickMinus: $('#btn-stick-minus'),
    btnStickPlus: $('#btn-stick-plus'),
    btnSummary: $('#btn-summary'),
    btnClear: $('#btn-clear'),
    btnSettings: $('#btn-settings'),
    btnShortcuts: $('#btn-shortcuts'),
    btnCustomSpice: $('#btn-custom-spice'),
    btnExportSheets: $('#btn-export-sheets'),
    btnSaveSettings: $('#btn-save-settings'),
    inputWebhookUrl: $('#input-webhook-url'),

    // Queue
    queueList: $('#queue-list'),
    queueEmpty: $('#queue-empty'),

    // Stats
    statOrders: $('#stat-orders'),
    statSticks: $('#stat-sticks'),
    statRevenue: $('#stat-revenue'),
    statUnpaid: $('#stat-unpaid'),
    statNotPicked: $('#stat-not-picked'),

    // Modals
    modalOverlay: $('#modal-overlay'),
    summaryBody: $('#summary-body'),
    shortcutsOverlay: $('#shortcuts-overlay'),
    settingsOverlay: $('#settings-overlay'),

    // Toast
    toast: $('#toast'),
    toastIcon: $('#toast-icon'),
    toastMsg: $('#toast-msg'),

    // Hint
    submitHint: $('#submit-hint'),
    
    // Date Picker
    inputDate: $('#input-date'),
    btnToday: $('#btn-today'),
  };

  // =============================================
  // UTILITY FUNCTIONS
  // =============================================
  function getTodayDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function getStorageKey(date) {
    return STORAGE_PREFIX + (date || state.date);
  }

  function generateId() {
    return Date.now() + Math.random().toString(36).substring(2, 7);
  }

  // =============================================
  // SERVER SYNC
  // =============================================
  async function postOrderToServer(orderData) {
    try {
      const resp = await fetch(API_URL + '/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(orderData),
      });
      if (!resp.ok) throw new Error('Server error: ' + resp.status);
      serverConnected = true;
      return await resp.json();
    } catch (e) {
      // Server not running, that's fine — localStorage still works
      serverConnected = false;
      return null;
    }
  }

  async function updateOrderOnServer(orderId, updates) {
    try {
      const resp = await fetch(API_URL + '/api/orders/' + orderId, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...updates, date: state.date }),
      });
      if (!resp.ok) throw new Error('Server error: ' + resp.status);
      serverConnected = true;
      return await resp.json();
    } catch (e) {
      serverConnected = false;
      return null;
    }
  }

  async function deleteOrderOnServer(orderId) {
    try {
      const resp = await fetch(API_URL + '/api/orders/' + orderId + '?date=' + state.date, {
        method: 'DELETE',
      });
      serverConnected = resp.ok;
      return resp.ok;
    } catch (e) {
      serverConnected = false;
      return false;
    }
  }

  // 1st call: check connectivity — try fetching today's data
  async function checkServerConnection() {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      const resp = await fetch(API_URL + '/api/today', { signal: controller.signal });
      clearTimeout(timeout);
      serverConnected = resp.ok;
      if (resp.ok) {
        // Also merge any orders immediately
        const data = await resp.json();
        mergeOrdersFromServer(data);
      }
    } catch (e) {
      serverConnected = false;
    }
  }

  function updateServerStatusUI(connected) {
    const el = document.getElementById('server-status');
    if (!el) return;
    if (connected) {
      el.textContent = '🟢';
      el.className = 'server-status server-status--online';
      el.title = 'เชื่อมต่อเซิร์ฟเวอร์แล้ว';
    } else {
      el.textContent = '🔴';
      el.className = 'server-status server-status--offline';
      el.title = 'เซิร์ฟเวอร์ไม่ได้รัน';
    }
  }

  // Merge server orders into local state — merge, don't replace
  // Preserves local-only orders (not yet synced) and re-POSTs them to server
  // Also syncs UPDATED existing orders (status changes from Hermes API calls)
  function mergeOrdersFromServer(data) {
    if (!data || !data.orders) return;

    const serverOrders = data.orders;
    const serverIds = new Set(serverOrders.map(o => o.id));
    const localIds = new Set(state.orders.map(o => o.id));

    // Orders that are in local but missing from server → need re-POST
    const localOnlyOrders = state.orders.filter(o => !serverIds.has(o.id));

    // New orders that came from server (Hermes) but aren't in local yet
    const newServerOrders = serverOrders.filter(o => !localIds.has(o.id));

    // Detect server reset: server is empty+reset AND local has unsynced data
    const isServerReset = serverOrders.length === 0 && data.nextQueueNumber === 1 && localOnlyOrders.length > 0;

    // Track if any data actually changed
    let hasDataChanges = false;

    // Add new orders from server (Hermes)
    if (newServerOrders.length > 0) {
      state.orders = [...state.orders, ...newServerOrders];
      hasDataChanges = true;
    }

    // FIX: Sync UPDATED existing orders — when Hermes marks paid/picked via API,
    // the server has the latest data but local state still has the old version.
    // Compare each server order with its local counterpart and update if different.
    if (!isServerReset) {
      serverOrders.forEach(serverOrder => {
        const localOrder = state.orders.find(o => o.id === serverOrder.id);
        if (localOrder) {
          // Check if any tracked field differs
          const changed =
            localOrder.isPaid !== serverOrder.isPaid ||
            localOrder.paymentMethod !== serverOrder.paymentMethod ||
            localOrder.isPickedUp !== serverOrder.isPickedUp ||
            localOrder.stickCount !== serverOrder.stickCount ||
            localOrder.type !== serverOrder.type ||
            localOrder.spiceLevel !== serverOrder.spiceLevel ||
            localOrder.dineOption !== serverOrder.dineOption ||
            localOrder.sauceCount !== serverOrder.sauceCount ||
            localOrder.queueNumber !== serverOrder.queueNumber ||
            localOrder.totalPrice !== serverOrder.totalPrice;
          
          if (changed) {
            const localTime = localOrder.updatedAt ? new Date(localOrder.updatedAt).getTime() : 0;
            const serverTime = serverOrder.updatedAt ? new Date(serverOrder.updatedAt).getTime() : 0;
            if (serverTime >= localTime) {
              Object.assign(localOrder, serverOrder);
              hasDataChanges = true;
            }
          }
        }
      });
    }

    // If nothing changed after all checks — skip re-render
    if (localOnlyOrders.length === 0 && newServerOrders.length === 0 && !hasDataChanges && !isServerReset) {
      // Double-check: do the full order lists match?
      const serverJson = JSON.stringify(serverOrders);
      const localJson = JSON.stringify(state.orders);
      if (serverJson === localJson) return;
      // Even if field comparison was clean, full JSON may differ (edge case: order fields we don't track)
      // Trigger re-render anyway since something is different
      hasDataChanges = true;
    }

    // If server was reset, clear local state too
    if (isServerReset) {
      state.orders = [];
    }

    // Re-POST local-only orders that the server missed
    // (skip when server was intentionally reset — don't recreate old data)
    if (localOnlyOrders.length > 0 && !isServerReset) {
      localOnlyOrders.forEach(order => {
        postOrderToServer({
          id: order.id,
          queueNumber: order.queueNumber,
          stickCount: order.stickCount,
          type: order.type,
          spiceLevel: order.spiceLevel,
          dineOption: order.dineOption,
          sauceCount: order.sauceCount,
          paymentMethod: order.paymentMethod,
          isPaid: order.isPaid,
          isPickedUp: order.isPickedUp,
          createdAt: order.createdAt,
          updatedAt: order.updatedAt,
          date: state.date,
        });
      });
      hasDataChanges = true;
    }

    if (hasDataChanges) {
      state.orders.sort((a, b) => a.queueNumber - b.queueNumber);
      // Recalculate nextQueueNumber from merged orders, fallback to server value
      const maxQ = state.orders.reduce((max, o) => Math.max(max, o.queueNumber || 0), 0);
      state.nextQueueNumber = Math.max(maxQ + 1, data.nextQueueNumber || 1);
      saveToStorage();
      renderQueue();
      updateStats();
      updateNextQueueBadge();
    }
  }

  // Poll server for new orders that arrived externally (from Hermes)
  // Merges them into local state if not already present
  async function fetchAndMergeServerOrders() {
    if (!serverConnected) {
      await checkServerConnection();
      if (!serverConnected) return;
    }
    updateServerStatusUI(true);
    try {
      const resp = await fetch(API_URL + '/api/orders?date=' + state.date);
      if (!resp.ok) return;
      const data = await resp.json();
      mergeOrdersFromServer(data);
    } catch (e) {
      // ignore
    }
  }

  // =============================================
  // STORAGE
  // =============================================
  function saveToStorage() {
    const data = {
      date: state.date,
      nextQueueNumber: state.nextQueueNumber,
      orders: state.orders,
    };
    try {
      localStorage.setItem(getStorageKey(), JSON.stringify(data));
    } catch (e) {
      console.error('Failed to save to localStorage:', e);
    }
  }

  function loadFromStorage() {
    const targetDate = state.date;
    const saved = localStorage.getItem(getStorageKey(targetDate));

    if (saved) {
      try {
        const data = JSON.parse(saved);
        state.orders = data.orders || [];
        state.nextQueueNumber = data.nextQueueNumber || 1;
      } catch (e) {
        console.error('Failed to parse localStorage data:', e);
        state.orders = [];
        state.nextQueueNumber = 1;
      }
    } else {
      // New day or first time
      state.orders = [];
      state.nextQueueNumber = 1;
    }
  }

  // =============================================
  // SOUND FEEDBACK
  // =============================================
  let audioCtx = null;

  function playBeep(type = 'success') {
    try {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }

      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (type === 'success') {
        osc.frequency.value = 880;
        gain.gain.value = 0.15;
        osc.start();
        osc.frequency.setValueAtTime(1100, audioCtx.currentTime + 0.08);
        osc.stop(audioCtx.currentTime + 0.15);
      } else if (type === 'error') {
        osc.frequency.value = 300;
        gain.gain.value = 0.15;
        osc.start();
        osc.stop(audioCtx.currentTime + 0.2);
      } else if (type === 'click') {
        osc.frequency.value = 600;
        gain.gain.value = 0.05;
        osc.start();
        osc.stop(audioCtx.currentTime + 0.05);
      }
    } catch (e) {
      // Audio not supported, ignore
    }
  }

  // =============================================
  // TOAST NOTIFICATIONS
  // =============================================
  let toastTimer = null;

  function showToast(message, icon = '✅', isError = false) {
    clearTimeout(toastTimer);

    DOM.toastIcon.textContent = icon;
    DOM.toastMsg.textContent = message;
    DOM.toast.classList.remove('hidden', 'toast--error');
    if (isError) DOM.toast.classList.add('toast--error');

    DOM.toast.style.animation = 'none';
    DOM.toast.offsetHeight; // reflow
    DOM.toast.style.animation = 'toastIn 0.3s ease-out';

    toastTimer = setTimeout(() => {
      DOM.toast.style.animation = 'toastOut 0.3s ease-out forwards';
      setTimeout(() => DOM.toast.classList.add('hidden'), 300);
    }, 2000);
  }

  // =============================================
  // FORM MANAGEMENT
  // =============================================
  function resetForm() {
    form = {
      stickCount: '',
      type: 'grill',
      spiceLevel: 'กลาง',
      customSpice: '',
      dineOption: 'dine-in',
      sauceCount: 0,
      paymentMethod: 'cash',
      isPaid: true,
    };
    state.editingId = null;

    DOM.inputSticks.value = '';
    DOM.inputCustomSpice.value = '';
    updateSauceDisplay();
    updatePriceDisplay();
    updateTypeVisibility();
    updatePaymentVisibility();

    // Reset all button selections
    syncFormToButtons();

    // Update submit button text
    DOM.btnSubmit.innerHTML = '🔥 บันทึกออเดอร์ <kbd>Enter</kbd>';
    DOM.submitHint.textContent = '';
    DOM.submitHint.classList.remove('error');

    // Focus on stick input
    DOM.inputSticks.focus();
  }

  function syncFormToButtons() {
    // Type
    selectButtonInGroup('type', form.type);
    // Spice
    if (['หวาน', 'น้อย', 'กลาง', 'มาก'].includes(form.spiceLevel)) {
      selectButtonInGroup('spice', form.spiceLevel);
      DOM.customSpiceRow.classList.add('hidden');
    } else if (form.spiceLevel === 'custom' || form.customSpice) {
      selectButtonInGroup('spice', 'custom');
      DOM.customSpiceRow.classList.remove('hidden');
    }
    // Dine
    selectButtonInGroup('dine', form.dineOption);
    // Payment
    selectButtonInGroup('payment', form.paymentMethod);
    // Paid
    selectButtonInGroup('paid', String(form.isPaid));
  }

  function selectButtonInGroup(groupName, value) {
    const group = $(`[data-group="${groupName}"]`);
    if (!group) return;
    group.querySelectorAll('.option-btn').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.value === value);
    });
  }

  function updatePriceDisplay() {
    const count = parseInt(DOM.inputSticks.value) || 0;
    const total = count * PRICE_PER_STICK + form.sauceCount * PRICE_PER_SAUCE;
    DOM.totalPrice.textContent = total.toLocaleString();
  }

  function updateSauceDisplay() {
    DOM.sauceCount.textContent = form.sauceCount;
    DOM.sauceCount.classList.toggle('has-sauce', form.sauceCount > 0);
    DOM.saucePrice.textContent = form.sauceCount > 0 ? `(${form.sauceCount * PRICE_PER_SAUCE}฿)` : '';
  }

  function updatePaymentVisibility() {
    if (form.isPaid) {
      DOM.groupPayment.classList.remove('slide-hidden');
      DOM.groupPayment.classList.add('slide-visible');
    } else {
      DOM.groupPayment.classList.remove('slide-visible');
      DOM.groupPayment.classList.add('slide-hidden');
    }
  }

  function updateTypeVisibility() {
    if (form.type === 'grill') {
      DOM.groupSpice.classList.remove('hidden');
      DOM.groupDine.classList.add('hidden');
    } else {
      DOM.groupSpice.classList.add('hidden');
      DOM.groupDine.classList.remove('hidden');
    }
  }

  function updateNextQueueBadge() {
    DOM.nextQueueBadge.textContent = state.editingId
      ? '✏️ แก้ไขออเดอร์'
      : `คิวถัดไป: #${state.nextQueueNumber}`;
  }

  // =============================================
  // ORDER OPERATIONS
  // =============================================
  function submitOrder() {
    const now = Date.now();
    if (now - lastSubmitTime < 500) {
      console.warn('Duplicate submission prevented');
      return;
    }
    lastSubmitTime = now;

    // Validate
    const stickCount = parseInt(DOM.inputSticks.value);
    if (!stickCount || stickCount < 1) {
      DOM.submitHint.textContent = '⚠️ กรุณาใส่จำนวนไม้';
      DOM.submitHint.classList.add('error');
      DOM.inputSticks.focus();
      playBeep('error');
      return;
    }

    // Get spice level
    let spiceLevel = form.spiceLevel;
    if (form.type === 'grill' && spiceLevel === 'custom') {
      const customVal = parseInt(DOM.inputCustomSpice.value);
      if (!customVal || customVal < 1) {
        DOM.submitHint.textContent = '⚠️ กรุณาใส่ระดับเผ็ดกำหนดเอง';
        DOM.submitHint.classList.add('error');
        DOM.inputCustomSpice.focus();
        playBeep('error');
        return;
      }
      spiceLevel = `x${customVal}`;
    }

    const sauceCount = form.sauceCount || 0;
    const totalPrice = stickCount * PRICE_PER_STICK + sauceCount * PRICE_PER_SAUCE;

    let order;
    if (state.editingId) {
      // Update existing order
      order = state.orders.find((o) => o.id === state.editingId);
      if (order) {
        order.stickCount = stickCount;
        order.type = form.type;
        order.spiceLevel = form.type === 'grill' ? spiceLevel : null;
        order.dineOption = form.type === 'shabu' ? form.dineOption : null;
        order.sauceCount = sauceCount;
        order.totalPrice = totalPrice;
        order.paymentMethod = form.isPaid ? form.paymentMethod : (order.paymentMethod || null);
        order.isPaid = form.isPaid;
        order.updatedAt = new Date().toISOString();
        showToast(`อัปเดตคิว #${order.queueNumber} แล้ว`, '✏️');
      }
    } else {
      // Create new order
      order = {
        id: generateId(),
        queueNumber: state.nextQueueNumber,
        stickCount: stickCount,
        type: form.type,
        spiceLevel: form.type === 'grill' ? spiceLevel : null,
        dineOption: form.type === 'shabu' ? form.dineOption : null,
        sauceCount: sauceCount,
        totalPrice: totalPrice,
        paymentMethod: form.isPaid ? form.paymentMethod : null,
        isPaid: form.isPaid,
        isPickedUp: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.orders.push(order);
      state.nextQueueNumber++;
      showToast(`บันทึกคิว #${order.queueNumber} สำเร็จ (${totalPrice}฿)`, '✅');
    }

    saveToStorage();
    renderQueue();
    updateStats();
    updateNextQueueBadge();

    // Sync to server (fire-and-forget)
    if (!state.editingId) {
      postOrderToServer({
        id: order.id,
        queueNumber: order.queueNumber,
        stickCount: order.stickCount,
        type: order.type,
        spiceLevel: order.spiceLevel,
        dineOption: order.dineOption,
        sauceCount: order.sauceCount,
        paymentMethod: order.paymentMethod,
        isPaid: order.isPaid,
        isPickedUp: order.isPickedUp,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        date: state.date,
      });
    } else {
      updateOrderOnServer(order.id, {
        stickCount: order.stickCount,
        type: order.type,
        spiceLevel: order.spiceLevel,
        dineOption: order.dineOption,
        sauceCount: order.sauceCount,
        paymentMethod: order.paymentMethod,
        isPaid: order.isPaid,
        updatedAt: order.updatedAt,
        date: state.date,
      });
    }

    // Submit button success animation
    DOM.btnSubmit.classList.add('success');
    setTimeout(() => DOM.btnSubmit.classList.remove('success'), 400);

    playBeep('success');
    resetForm();
  }

  function deleteOrder(id) {
    const order = state.orders.find((o) => o.id === id);
    if (!order) return;

    showConfirmModal(
      `ลบคิว #${order.queueNumber}`,
      `${order.stickCount} ไม้ (${order.totalPrice}฿) - ยืนยันการลบ?`,
      () => {
        state.orders = state.orders.filter((o) => o.id !== id);
        saveToStorage();
        deleteOrderOnServer(id);
        renderQueue();
        updateStats();
        showToast(`ลบคิว #${order.queueNumber} แล้ว`, '🗑️');
      }
    );
  }

  function togglePaid(id) {
    const order = state.orders.find((o) => o.id === id);
    if (!order) return;

    if (!order.isPaid) {
      // Marking as paid → need to choose payment method
      showPaymentPicker(id);
      return;
    }

    // Marking as unpaid → just toggle
    order.isPaid = false;
    order.paymentMethod = null;
    order.updatedAt = new Date().toISOString();
    state.selectedForPayment.delete(id);
    saveToStorage();
    updateOrderOnServer(id, { isPaid: false, paymentMethod: null, updatedAt: order.updatedAt, date: state.date });
    renderQueue();
    updateStats();
    playBeep('click');
  }

  // =============================================
  // BATCH PAYMENT
  // =============================================
  function toggleSelectForPayment(id) {
    if (state.selectedForPayment.has(id)) {
      state.selectedForPayment.delete(id);
    } else {
      state.selectedForPayment.add(id);
    }
    renderQueue();
  }

  function renderBatchPayBar() {
    let existingBar = document.getElementById('batch-pay-bar');

    if (state.selectedForPayment.size === 0) {
      if (existingBar) existingBar.remove();
      return;
    }

    if (!existingBar) {
      existingBar = document.createElement('div');
      existingBar.id = 'batch-pay-bar';
      existingBar.className = 'batch-pay-bar';
      document.body.appendChild(existingBar);
    }

    const selectedOrders = state.orders.filter(o => state.selectedForPayment.has(o.id));
    const totalAmount = selectedOrders.reduce((sum, o) => sum + o.totalPrice, 0);

    existingBar.innerHTML = `
      <div class="batch-pay-info">
        <span>เลือก ${state.selectedForPayment.size} รายการ</span>
        <strong>ยอดรวม: ${totalAmount.toLocaleString()}฿</strong>
      </div>
      <div class="batch-pay-actions">
        <div class="inline-picker-btns" style="margin:0; gap:0.25rem;">
          <button class="inline-picker-btn" onclick="window.batchPay('cash')">💵</button>
          <button class="inline-picker-btn" onclick="window.batchPay('transfer')">📱</button>
          <button class="inline-picker-btn" onclick="window.batchPay('government')">🏛️</button>
        </div>
        <button class="queue-btn-delete" onclick="window.clearBatchSelection()" style="margin-left:0.5rem; opacity:1;">ยกเลิก</button>
      </div>
    `;
  }

  window.clearBatchSelection = function () {
    state.selectedForPayment.clear();
    renderQueue();
  };

  window.batchPay = function (method) {
    const selectedOrders = state.orders.filter(o => state.selectedForPayment.has(o.id));

    selectedOrders.forEach(order => {
      order.isPaid = true;
      order.paymentMethod = method;
      order.updatedAt = new Date().toISOString();
    });

    const count = state.selectedForPayment.size;
    state.selectedForPayment.clear();

    saveToStorage();
    // Sync each updated order to server
    selectedOrders.forEach(order => {
      updateOrderOnServer(order.id, { isPaid: true, paymentMethod: method, updatedAt: order.updatedAt, date: state.date });
    });
    renderQueue();
    updateStats();
    playBeep('success');
    showToast(`จ่ายเงินแล้ว ${count} ออเดอร์ (${getPaymentLabel(method)})`, '✅');
  };

  // Mini payment method picker for toggling paid in queue
  function showPaymentPicker(orderId) {
    const order = state.orders.find((o) => o.id === orderId);
    if (!order) return;

    // Create a simple inline picker
    const existingPicker = document.getElementById('inline-payment-picker');
    if (existingPicker) existingPicker.remove();

    const picker = document.createElement('div');
    picker.id = 'inline-payment-picker';
    picker.className = 'inline-payment-picker';
    picker.innerHTML = `
      <div class="inline-picker-title">เลือกวิธีจ่ายเงิน:</div>
      <div class="inline-picker-btns">
        <button class="inline-picker-btn" data-method="cash">💵 เงินสด</button>
        <button class="inline-picker-btn" data-method="transfer">📱 โอน</button>
        <button class="inline-picker-btn" data-method="government">🏛️ โครงการรัฐ</button>
      </div>
      <button class="inline-picker-cancel">ยกเลิก</button>
    `;

    // Find the queue item and append picker
    const queueItem = DOM.queueList.querySelector(`[data-id="${orderId}"]`);
    if (queueItem) {
      const parentItem = queueItem.closest('.queue-item');
      if (parentItem) parentItem.appendChild(picker);
    }

    // Event listeners
    picker.querySelectorAll('.inline-picker-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        order.isPaid = true;
        order.paymentMethod = btn.dataset.method;
        order.updatedAt = new Date().toISOString();
        saveToStorage();
        updateOrderOnServer(order.id, { isPaid: true, paymentMethod: btn.dataset.method, updatedAt: order.updatedAt, date: state.date });
        renderQueue();
        updateStats();
        playBeep('success');
        showToast(`คิว #${order.queueNumber} จ่ายเงินแล้ว (${getPaymentLabel(btn.dataset.method)})`, '✅');
      });
    });

    picker.querySelector('.inline-picker-cancel').addEventListener('click', () => {
      picker.remove();
    });
  }

  function getPaymentLabel(method) {
    const labels = { cash: 'เงินสด', transfer: 'โอน', government: 'โครงการรัฐ' };
    return labels[method] || method;
  }

  function togglePickedUp(id) {
    const order = state.orders.find((o) => o.id === id);
    if (!order) return;
    order.isPickedUp = !order.isPickedUp;
    order.updatedAt = new Date().toISOString();
    saveToStorage();
    updateOrderOnServer(id, { isPickedUp: order.isPickedUp, updatedAt: order.updatedAt, date: state.date });
    renderQueue();
    updateStats();
    playBeep('click');
  }

  function editOrder(id) {
    const order = state.orders.find((o) => o.id === id);
    if (!order) return;

    state.editingId = id;

    // Fill form with order data
    form.stickCount = order.stickCount;
    form.type = order.type;
    form.paymentMethod = order.paymentMethod || 'cash';
    form.isPaid = order.isPaid;
    form.sauceCount = order.sauceCount || 0;

    if (order.type === 'grill') {
      if (order.spiceLevel && order.spiceLevel.startsWith('x')) {
        form.spiceLevel = 'custom';
        form.customSpice = order.spiceLevel.substring(1);
        DOM.inputCustomSpice.value = form.customSpice;
        DOM.customSpiceRow.classList.remove('hidden');
      } else {
        form.spiceLevel = order.spiceLevel || 'กลาง';
        form.customSpice = '';
      }
    } else {
      form.dineOption = order.dineOption || 'dine-in';
    }

    DOM.inputSticks.value = order.stickCount;
    updateSauceDisplay();
    updatePriceDisplay();
    updateTypeVisibility();
    updatePaymentVisibility();
    syncFormToButtons();

    DOM.btnSubmit.innerHTML = '✏️ อัปเดตออเดอร์ <kbd>Enter</kbd>';
    updateNextQueueBadge();
    DOM.inputSticks.focus();

    // Scroll form into view on mobile
    DOM.inputSticks.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function clearAllOrders() {
      if (state.orders.length === 0) {
        showToast('ไม่มีออเดอร์ให้เคลียร์', '📋', true);
        return;
      }
      showConfirmModal(
        'เคลียร์คิวทั้งหมด',
        `ลบทั้งหมด ${state.orders.length} ออเดอร์? พิมพ์ <strong>999</strong> เพื่อยืนยัน`,
        async () => {
          state.orders = [];
          state.nextQueueNumber = 1;
          saveToStorage();
          // Also clear on server
          try {
            await fetch(API_URL + '/api/orders?clear=true&date=' + state.date, { method: 'DELETE' });
          } catch (e) { /* server offline, fine */ }
          renderQueue();
          updateStats();
          updateNextQueueBadge();
          closeSettingsModal();
          showToast('เคลียร์คิวทั้งหมดแล้ว', '🗑️');
        },
      true // Require PIN
    );
  }

  // Custom confirm modal (replaces native confirm() which can be blocked)
  function showConfirmModal(title, message, onConfirm, requirePin = false) {
    // Remove existing confirm modal if any
    const existing = document.getElementById('confirm-modal-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'confirm-modal-overlay';
    overlay.className = 'modal-overlay';
    
    let pinHtml = '';
    if (requirePin) {
      pinHtml = `
        <div style="margin-top: 1rem;">
          <input type="text" id="confirm-pin-input" class="form-input" placeholder="พิมพ์ 999 เพื่อยืนยัน" style="text-align: center; font-size: 1.2rem; letter-spacing: 2px;">
        </div>
      `;
    }

    overlay.innerHTML = `
      <div class="modal modal--compact confirm-modal">
        <div class="modal-header">
          <h2>⚠️ ${title}</h2>
        </div>
        <div class="modal-body" style="padding:1rem 1.5rem">
          <p style="color:var(--text-secondary);font-size:0.9rem">${message}</p>
          ${pinHtml}
        </div>
        <div class="modal-footer" style="display:flex;gap:0.5rem;justify-content:flex-end">
          <button class="modal-btn confirm-cancel-btn" id="confirm-cancel">ยกเลิก</button>
          <button class="modal-btn confirm-ok-btn" id="confirm-ok" ${requirePin ? 'disabled style="opacity: 0.5;"' : ''}>ยืนยันลบ</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    // Focus confirm button or pin input
    const okBtn = overlay.querySelector('#confirm-ok');
    const cancelBtn = overlay.querySelector('#confirm-cancel');
    const pinInput = overlay.querySelector('#confirm-pin-input');
    
    if (pinInput) {
      pinInput.focus();
      pinInput.addEventListener('input', (e) => {
        if (e.target.value === '999') {
          okBtn.disabled = false;
          okBtn.style.opacity = '1';
        } else {
          okBtn.disabled = true;
          okBtn.style.opacity = '0.5';
        }
      });
    } else {
      okBtn.focus();
    }

    function close() {
      overlay.remove();
    }

    okBtn.addEventListener('click', () => {
      if (requirePin && pinInput && pinInput.value !== '999') return;
      close();
      onConfirm();
    });

    cancelBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });

    // ESC to cancel
    const escHandler = (e) => {
      if (e.key === 'Escape') {
        close();
        document.removeEventListener('keydown', escHandler);
      }
      if (e.key === 'Enter') {
        close();
        onConfirm();
        document.removeEventListener('keydown', escHandler);
      }
    };
    document.addEventListener('keydown', escHandler);
  }

  // =============================================
  // RENDERING
  // =============================================
  function renderQueue() {
    const filteredOrders = getFilteredOrders();

    if (filteredOrders.length === 0) {
      DOM.queueList.innerHTML = '';
      DOM.queueList.appendChild(createEmptyState());
      DOM.orderCount.textContent = `(${state.orders.length})`;
      return;
    }

    DOM.orderCount.textContent = `(${filteredOrders.length}${filteredOrders.length !== state.orders.length ? '/' + state.orders.length : ''})`;

    // Render in reverse order (latest first)
    const fragment = document.createDocumentFragment();
    for (let i = filteredOrders.length - 1; i >= 0; i--) {
      fragment.appendChild(createQueueItem(filteredOrders[i]));
    }
    DOM.queueList.innerHTML = '';
    DOM.queueList.appendChild(fragment);
    renderBatchPayBar();
  }

  function createEmptyState() {
    const el = document.createElement('div');
    el.className = 'queue-empty';
    const filterMsg = state.activeFilter === 'all'
      ? 'ยังไม่มีออเดอร์วันนี้'
      : state.activeFilter === 'unpaid'
        ? 'ไม่มีออเดอร์ที่ยังไม่จ่ายเงิน 🎉'
        : 'ไม่มีออเดอร์ที่ยังไม่รับของ 🎉';
    el.innerHTML = `
      <div class="queue-empty-icon">🌶️</div>
      <p>${filterMsg}</p>
      <small>${state.activeFilter === 'all' ? 'กรอกข้อมูลด้านซ้ายเพื่อเริ่มต้น' : 'ดีมาก!'}</small>
    `;
    return el;
  }

  function getFilteredOrders() {
    switch (state.activeFilter) {
      case 'unpaid':
        return state.orders.filter((o) => !o.isPaid);
      case 'not-picked':
        return state.orders.filter((o) => !o.isPickedUp);
      default:
        return state.orders;
    }
  }

  function createQueueItem(order) {
    const el = document.createElement('div');
    el.className = 'queue-item';

    const isSelected = state.selectedForPayment.has(order.id);
    if (isSelected) el.classList.add('selected-for-pay');

    // Status class
    if (order.isPaid && order.isPickedUp) {
      el.classList.add('status-complete');
    } else if (!order.isPaid) {
      el.classList.add('status-unpaid');
    } else {
      el.classList.add('status-waiting');
    }

    // Type info
    const typeLabel = order.type === 'grill' ? '🔥 ปิ้งย่าง' : '🍲 ชาบู';
    const typeClass = order.type === 'grill' ? 'queue-detail--type-grill' : 'queue-detail--type-shabu';

    // Spice / Dine label
    let extraDetail = '';
    if (order.type === 'grill' && order.spiceLevel) {
      const spiceEmoji = getSpiceEmoji(order.spiceLevel);
      extraDetail = `<span class="queue-detail queue-detail--spice">${spiceEmoji} ${order.spiceLevel}</span>`;
    } else if (order.type === 'shabu' && order.dineOption) {
      const isDine = order.dineOption === 'dine-in';
      extraDetail = `<span class="queue-detail ${isDine ? 'queue-detail--dine' : 'queue-detail--takeaway'}">${isDine ? '🍽️ ทานเลย' : '🥡 ห่อกลับ'}</span>`;
    }

    // Sauce
    const sauceCount = order.sauceCount || 0;
    const sauceDetail = sauceCount > 0
      ? `<span class="queue-detail" style="color:#f59e0b;border-color:rgba(245,158,11,0.15);background:rgba(245,158,11,0.06)">🥣 น้ำจิ้ม x${sauceCount}</span>`
      : '';

    // Payment
    const paymentLabels = {
      cash: { label: '💵 เงินสด', cls: 'queue-badge-payment--cash' },
      transfer: { label: '📱 โอน', cls: 'queue-badge-payment--transfer' },
      government: { label: '🏛️ โครงการรัฐ', cls: 'queue-badge-payment--gov' },
    };
    const payment = order.paymentMethod ? (paymentLabels[order.paymentMethod] || paymentLabels.cash) : null;

    // Time
    const time = new Date(order.createdAt);
    const timeStr = `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;

    const paymentBadge = payment
      ? `<span class="queue-badge-payment ${payment.cls}">${payment.label}</span>`
      : '';

    // Checkbox for batch pay (only for unpaid orders)
    const checkbox = !order.isPaid
      ? `<label class="batch-checkbox" data-action="select-for-pay" data-id="${order.id}"><input type="checkbox" ${isSelected ? 'checked' : ''} tabindex="-1"><span class="batch-checkmark"></span></label>`
      : '';

    el.innerHTML = `
      <div class="queue-item-top">
        ${checkbox}
        <span class="queue-number">#${order.queueNumber}</span>
        <span class="queue-detail queue-detail--sticks">🥢 ${order.stickCount} ไม้</span>
        ${sauceDetail}
        <span class="queue-detail queue-detail--price">${order.totalPrice.toLocaleString()}฿</span>
        <span class="queue-detail ${typeClass}">${typeLabel}</span>
        ${extraDetail}
      </div>
      <div class="queue-item-bottom">
        ${paymentBadge}
        <button class="queue-toggle ${order.isPaid ? 'queue-toggle--paid-yes' : 'queue-toggle--paid-no'}"
                data-action="toggle-paid" data-id="${order.id}">
          ${order.isPaid ? '✅ จ่ายแล้ว' : '❌ ยังไม่จ่าย'}
        </button>
        <button class="queue-toggle ${order.isPickedUp ? 'queue-toggle--picked-yes' : 'queue-toggle--picked-no'}"
                data-action="toggle-picked" data-id="${order.id}">
          ${order.isPickedUp ? '📦 รับแล้ว' : '⏳ ยังไม่รับ'}
        </button>
        <span class="queue-spacer"></span>
        <span class="queue-detail" style="font-size:0.65rem;opacity:0.5">🕐 ${timeStr}</span>
        <button class="queue-toggle" data-action="edit" data-id="${order.id}" title="แก้ไข">✏️</button>
        <button class="queue-btn-delete" data-action="delete" data-id="${order.id}" title="ลบ">🗑️</button>
      </div>
    `;

    return el;
  }

  function getSpiceEmoji(level) {
    switch (level) {
      case 'หวาน': return '😊';
      case 'น้อย': return '🌶️';
      case 'กลาง': return '🌶️🌶️';
      case 'มาก': return '🔥';
      default: return '💥';
    }
  }

  function updateStats() {
    const orders = state.orders;
    const totalOrders = orders.length;
    const totalSticks = orders.reduce((sum, o) => sum + o.stickCount, 0);
    const totalRevenue = orders.reduce((sum, o) => sum + o.totalPrice, 0);
    const unpaidCount = orders.filter((o) => !o.isPaid).length;
    const notPickedCount = orders.filter((o) => !o.isPickedUp).length;

    DOM.statOrders.textContent = totalOrders;
    DOM.statSticks.textContent = totalSticks.toLocaleString();
    DOM.statRevenue.textContent = totalRevenue.toLocaleString() + '฿';
    DOM.statUnpaid.textContent = unpaidCount;
    DOM.statNotPicked.textContent = notPickedCount;
  }

  // =============================================
  // SUMMARY MODAL
  // =============================================
  function showSummary() {
    const orders = state.orders;
    const totalOrders = orders.length;
    const totalSticks = orders.reduce((sum, o) => sum + o.stickCount, 0);
    const totalSauces = orders.reduce((sum, o) => sum + (o.sauceCount || 0), 0);
    const totalRevenue = orders.reduce((sum, o) => sum + o.totalPrice, 0);

    // By type
    const grillOrders = orders.filter((o) => o.type === 'grill');
    const shabuOrders = orders.filter((o) => o.type === 'shabu');

    // By payment
    const cashOrders = orders.filter((o) => o.paymentMethod === 'cash');
    const transferOrders = orders.filter((o) => o.paymentMethod === 'transfer');
    const govOrders = orders.filter((o) => o.paymentMethod === 'government');

    // Revenue by payment method
    const cashRevenue = cashOrders.reduce((s, o) => s + o.totalPrice, 0);
    const transferRevenue = transferOrders.reduce((s, o) => s + o.totalPrice, 0);
    const govRevenue = govOrders.reduce((s, o) => s + o.totalPrice, 0);

    // Unpaid / Not picked
    const unpaidOrders = orders.filter((o) => !o.isPaid);
    const notPickedOrders = orders.filter((o) => !o.isPickedUp);
    const unpaidRevenue = unpaidOrders.reduce((s, o) => s + o.totalPrice, 0);

    // Paid revenue
    const paidRevenue = totalRevenue - unpaidRevenue;

    DOM.summaryBody.innerHTML = `
      <div class="summary-section">
        <h3>📊 ภาพรวม</h3>
        <div class="summary-grid">
          <div class="summary-card summary-card--total">
            <div class="summary-card-value">${totalRevenue.toLocaleString()}฿</div>
            <div class="summary-card-label">ยอดรวมทั้งหมด</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-value" style="color:var(--success)">${paidRevenue.toLocaleString()}฿</div>
            <div class="summary-card-label">ยอดที่จ่ายแล้ว</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-value" style="color:var(--accent-gold)">${totalOrders}</div>
            <div class="summary-card-label">จำนวนออเดอร์</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-value" style="color:var(--accent-orange)">${totalSticks.toLocaleString()}</div>
            <div class="summary-card-label">ไม้ทั้งหมด</div>
          </div>
          ${totalSauces > 0 ? `
          <div class="summary-card">
            <div class="summary-card-value" style="color:#f59e0b">${totalSauces}</div>
            <div class="summary-card-label">🥣 น้ำจิ้ม (${(totalSauces * PRICE_PER_SAUCE).toLocaleString()}฿)</div>
          </div>` : ''}
        </div>
      </div>

      <div class="summary-section">
        <h3>🍳 แยกตามประเภท</h3>
        <div class="summary-grid">
          <div class="summary-card">
            <div class="summary-card-value" style="color:var(--accent-orange)">${grillOrders.length}</div>
            <div class="summary-card-label">🔥 ปิ้งย่าง (${grillOrders.reduce((s, o) => s + o.totalPrice, 0).toLocaleString()}฿)</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-value" style="color:#60a5fa">${shabuOrders.length}</div>
            <div class="summary-card-label">🍲 ชาบู (${shabuOrders.reduce((s, o) => s + o.totalPrice, 0).toLocaleString()}฿)</div>
          </div>
        </div>
      </div>

      <div class="summary-section">
        <h3>💳 แยกตามวิธีจ่ายเงิน</h3>
        <div class="summary-grid">
          <div class="summary-card">
            <div class="summary-card-value" style="color:var(--success)">${cashOrders.length}</div>
            <div class="summary-card-label">💵 เงินสด (${cashRevenue.toLocaleString()}฿)</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-value" style="color:#60a5fa">${transferOrders.length}</div>
            <div class="summary-card-label">📱 โอน (${transferRevenue.toLocaleString()}฿)</div>
          </div>
          <div class="summary-card">
            <div class="summary-card-value" style="color:#a855f7">${govOrders.length}</div>
            <div class="summary-card-label">🏛️ โครงการรัฐ (${govRevenue.toLocaleString()}฿)</div>
          </div>
        </div>
      </div>

      ${unpaidOrders.length > 0 || notPickedOrders.length > 0 ? `
      <div class="summary-section">
        <h3>⚠️ รอดำเนินการ</h3>
        <div class="summary-grid">
          ${unpaidOrders.length > 0 ? `
          <div class="summary-card">
            <div class="summary-card-value" style="color:var(--danger)">${unpaidOrders.length}</div>
            <div class="summary-card-label">❌ ยังไม่จ่ายเงิน (${unpaidRevenue.toLocaleString()}฿)</div>
          </div>` : ''}
          ${notPickedOrders.length > 0 ? `
          <div class="summary-card">
            <div class="summary-card-value" style="color:var(--warning)">${notPickedOrders.length}</div>
            <div class="summary-card-label">⏳ ยังไม่รับของ</div>
          </div>` : ''}
        </div>
      </div>` : ''}
    `;

    DOM.modalOverlay.classList.remove('hidden');
  }

  function closeSummary() {
    DOM.modalOverlay.classList.add('hidden');
  }

  function showShortcutsModal() {
    DOM.shortcutsOverlay.classList.remove('hidden');
  }

  function closeShortcutsModal() {
    DOM.shortcutsOverlay.classList.add('hidden');
  }

  // =============================================
  // EXPORT TO GOOGLE SHEETS
  // =============================================
  function exportToGoogleSheets() {
    if (!state.webhookUrl) {
      showSettingsModal();
      showToast('กรุณาตั้งค่า Webhook URL ก่อน', '⚠️', true);
      return;
    }

    const orders = state.orders;
    if (orders.length === 0) {
      showToast('ไม่มีข้อมูลยอดขายให้ส่ง', '⚠️', true);
      return;
    }

    const totalOrders = orders.length;
    const totalSticks = orders.reduce((sum, o) => sum + o.stickCount, 0);
    const totalRevenue = orders.reduce((sum, o) => sum + o.totalPrice, 0);

    const cashOrders = orders.filter((o) => o.paymentMethod === 'cash');
    const transferOrders = orders.filter((o) => o.paymentMethod === 'transfer');
    const govOrders = orders.filter((o) => o.paymentMethod === 'government');

    const cashRevenue = cashOrders.reduce((s, o) => s + o.totalPrice, 0);
    const transferRevenue = transferOrders.reduce((s, o) => s + o.totalPrice, 0);
    const govRevenue = govOrders.reduce((s, o) => s + o.totalPrice, 0);

    const payload = {
      date: state.date,
      totalOrders,
      totalSticks,
      totalRevenue,
      cashRevenue,
      transferRevenue,
      govRevenue,
      orders: orders // ส่งข้อมูลทุกออเดอร์ไปด้วย
    };

    DOM.btnExportSheets.disabled = true;
    DOM.btnExportSheets.innerHTML = '⏳ กำลังส่งข้อมูล...';

    fetch(state.webhookUrl, {
      method: 'POST',
      body: JSON.stringify(payload),
      // no-cors is sometimes needed for simple Apps Script POSTs, but it hides responses. 
      // A standard POST to web app works if CORS is enabled on Google side.
      // We will try standard post first.
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      }
    })
      .then(response => response.json())
      .then(data => {
        if (data.status === 'success') {
          showToast('บันทึกข้อมูลลง Google Sheets สำเร็จแล้ว', '✅');
          playBeep('success');
        } else {
          throw new Error(data.message || 'Unknown error from server');
        }
      })
      .catch(error => {
        console.error('Export Error:', error);
        // Fallback for CORS issues if user didn't set up "Anyone" correctly
        // Apps script sometimes returns 302 or CORS error even on success depending on browser.
        // We assume if fetch didn't hard-fail network, it might have gone through. 
        // But let's show success speculatively if it's an opaque response (no-cors).
        if (error instanceof TypeError) {
          showToast('ส่งข้อมูลแล้ว (อาจสำเร็จ แต่เบราว์เซอร์บล็อกการอ่านผลลัพธ์)', '✅');
          playBeep('success');
        } else {
          showToast('เกิดข้อผิดพลาดในการส่งข้อมูล: ' + error.message, '❌', true);
          playBeep('error');
        }
      })
      .finally(() => {
        DOM.btnExportSheets.disabled = false;
        DOM.btnExportSheets.innerHTML = '📤 ส่งยอดเข้า Google Sheets';
      });
  }

  function showSettingsModal() {
    DOM.inputWebhookUrl.value = state.webhookUrl;
    DOM.settingsOverlay.classList.remove('hidden');
    DOM.inputWebhookUrl.focus();
  }

  function closeSettingsModal() {
    DOM.settingsOverlay.classList.add('hidden');
  }

  function saveSettings() {
    state.webhookUrl = DOM.inputWebhookUrl.value.trim();
    localStorage.setItem('mala_queue_webhook_url', state.webhookUrl);
    closeSettingsModal();
    showToast('บันทึกการตั้งค่าแล้ว', '✅');
  }

  // =============================================
  // EVENT LISTENERS
  // =============================================
  function setupEventListeners() {
    // --- Stick count input ---
    DOM.inputSticks.addEventListener('input', () => {
      form.stickCount = DOM.inputSticks.value;
      updatePriceDisplay();
      DOM.submitHint.textContent = '';
      DOM.submitHint.classList.remove('error');
    });

    DOM.inputSticks.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = parseInt(DOM.inputSticks.value);
        if (val && val > 0) {
          // If sticks valid, blur and enable keyboard shortcuts mode
          DOM.inputSticks.blur();
        } else {
          // Submit the whole form (will show error if empty)
          submitOrder();
        }
      }
    });

    // --- Stick +/- buttons ---
    DOM.btnStickMinus.addEventListener('click', () => {
      const val = parseInt(DOM.inputSticks.value) || 0;
      if (val > 1) {
        DOM.inputSticks.value = val - 1;
        form.stickCount = DOM.inputSticks.value;
        updatePriceDisplay();
      }
    });

    DOM.btnStickPlus.addEventListener('click', () => {
      const val = parseInt(DOM.inputSticks.value) || 0;
      DOM.inputSticks.value = val + 1;
      form.stickCount = DOM.inputSticks.value;
      updatePriceDisplay();
    });

    // --- Sauce +/- buttons ---
    DOM.btnSauceMinus.addEventListener('click', () => {
      if (form.sauceCount > 0) {
        form.sauceCount--;
        updateSauceDisplay();
        updatePriceDisplay();
        playBeep('click');
      }
    });

    DOM.btnSaucePlus.addEventListener('click', () => {
      form.sauceCount++;
      updateSauceDisplay();
      updatePriceDisplay();
      playBeep('click');
    });

    // --- Quick presets ---
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        DOM.inputSticks.value = btn.dataset.sticks;
        form.stickCount = btn.dataset.sticks;
        updatePriceDisplay();
        DOM.inputSticks.blur();
        playBeep('click');
      });
    });

    // --- Option button groups ---
    document.querySelectorAll('.btn-group').forEach((group) => {
      group.addEventListener('click', (e) => {
        const btn = e.target.closest('.option-btn');
        if (!btn) return;

        const groupName = group.dataset.group;
        const value = btn.dataset.value;

        handleOptionSelect(groupName, value);
        playBeep('click');
      });
    });

    // --- Custom spice input ---
    DOM.inputCustomSpice.addEventListener('input', () => {
      form.customSpice = DOM.inputCustomSpice.value;
    });

    DOM.inputCustomSpice.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        DOM.inputCustomSpice.blur();
      }
    });

    // --- Submit ---
    DOM.btnSubmit.addEventListener('click', () => submitOrder());

    // --- Header buttons ---
    DOM.btnSummary.addEventListener('click', () => showSummary());
    DOM.btnClear.addEventListener('click', () => clearAllOrders());
    DOM.btnShortcuts.addEventListener('click', () => showShortcutsModal());

    // --- Modal close ---
    $('#btn-close-modal').addEventListener('click', () => closeSummary());
    $('#btn-close-summary').addEventListener('click', () => closeSummary());
    DOM.modalOverlay.addEventListener('click', (e) => {
      if (e.target === DOM.modalOverlay) closeSummary();
    });

    $('#btn-close-shortcuts').addEventListener('click', () => closeShortcutsModal());
    $('#btn-close-shortcuts2').addEventListener('click', () => closeShortcutsModal());
    DOM.shortcutsOverlay.addEventListener('click', (e) => {
      if (e.target === DOM.shortcutsOverlay) closeShortcutsModal();
    });

    // --- Settings Modal ---
    if (DOM.btnSettings) DOM.btnSettings.addEventListener('click', () => showSettingsModal());
    $('#btn-close-settings').addEventListener('click', () => closeSettingsModal());
    DOM.settingsOverlay.addEventListener('click', (e) => {
      if (e.target === DOM.settingsOverlay) closeSettingsModal();
    });
    DOM.btnSaveSettings.addEventListener('click', () => saveSettings());

    // --- Export ---
    DOM.btnExportSheets.addEventListener('click', () => exportToGoogleSheets());

    // --- Queue list actions (event delegation) ---
    DOM.queueList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;

      const action = btn.dataset.action;
      const id = btn.dataset.id;

      switch (action) {
        case 'toggle-paid':
          togglePaid(id);
          break;
        case 'toggle-picked':
          togglePickedUp(id);
          break;
        case 'edit':
          editOrder(id);
          break;
        case 'delete':
          deleteOrder(id);
          break;
        case 'select-for-pay':
          toggleSelectForPayment(id);
          break;
      }
    });

    // --- Filter buttons ---
    document.querySelectorAll('.filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        state.activeFilter = btn.dataset.filter;
        renderQueue();
      });
    });
  }

  function handleOptionSelect(groupName, value) {
    switch (groupName) {
      case 'type':
        form.type = value;
        selectButtonInGroup('type', value);
        updateTypeVisibility();
        // Reset spice/dine to defaults when switching
        if (value === 'grill') {
          form.spiceLevel = 'กลาง';
          selectButtonInGroup('spice', 'กลาง');
          DOM.customSpiceRow.classList.add('hidden');
        } else {
          form.dineOption = 'dine-in';
          selectButtonInGroup('dine', 'dine-in');
          // Add 1 sauce automatically if it's currently 0
          if (form.sauceCount === 0) {
            form.sauceCount = 1;
            updateSauceDisplay();
            updatePriceDisplay();
          }
        }
        break;

      case 'spice':
        form.spiceLevel = value;
        selectButtonInGroup('spice', value);
        if (value === 'custom') {
          DOM.customSpiceRow.classList.remove('hidden');
          DOM.inputCustomSpice.focus();
        } else {
          DOM.customSpiceRow.classList.add('hidden');
          form.customSpice = '';
          DOM.inputCustomSpice.value = '';
        }
        break;

      case 'dine':
        form.dineOption = value;
        selectButtonInGroup('dine', value);
        break;

      case 'payment':
        form.paymentMethod = value;
        selectButtonInGroup('payment', value);
        break;

      case 'paid':
        form.isPaid = value === 'true';
        selectButtonInGroup('paid', value);
        updatePaymentVisibility();
        break;
    }
  }

  // =============================================
  // KEYBOARD SHORTCUTS
  // =============================================
  function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      // Ignore if in modal
      if (!DOM.modalOverlay.classList.contains('hidden') || !DOM.shortcutsOverlay.classList.contains('hidden')) {
        if (e.key === 'Escape') {
          closeSummary();
          closeShortcutsModal();
        }
        return;
      }

      // Ignore if typing in input fields
      const activeEl = document.activeElement;
      const isInInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

      // Handle Escape
      if (e.key === 'Escape') {
        e.preventDefault();
        if (isInInput) {
          activeEl.blur();
        } else {
          resetForm();
        }
        return;
      }

      // Handle Enter for submit (when not in stick input)
      if (e.key === 'Enter' && !isInInput) {
        e.preventDefault();
        submitOrder();
        return;
      }

      // Don't intercept keyboard when in input
      if (isInInput) return;

      // Don't intercept if Ctrl/Alt/Meta is held
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      // Use e.code to handle keys regardless of keyboard layout (Thai/English)
      let key = '';
      if (e.code && e.code.startsWith('Key')) {
        key = e.code.replace('Key', '');
      } else {
        key = e.key.toUpperCase();
      }

      switch (key) {
        // Type
        case 'G':
          e.preventDefault();
          handleOptionSelect('type', 'grill');
          playBeep('click');
          break;
        case 'S':
          e.preventDefault();
          handleOptionSelect('type', 'shabu');
          playBeep('click');
          break;

        // Spice levels (only when grill)
        case 'Q':
          if (form.type === 'grill') {
            e.preventDefault();
            handleOptionSelect('spice', 'หวาน');
            playBeep('click');
          }
          break;
        case 'W':
          if (form.type === 'grill') {
            e.preventDefault();
            handleOptionSelect('spice', 'น้อย');
            playBeep('click');
          }
          break;
        case 'E':
          if (form.type === 'grill') {
            e.preventDefault();
            handleOptionSelect('spice', 'กลาง');
            playBeep('click');
          }
          break;
        case 'R':
          if (form.type === 'grill') {
            e.preventDefault();
            handleOptionSelect('spice', 'มาก');
            playBeep('click');
          }
          break;
        case 'X':
          if (form.type === 'grill') {
            e.preventDefault();
            handleOptionSelect('spice', 'custom');
            playBeep('click');
          }
          break;

        // Dine option (only when shabu)
        case 'D':
          if (form.type === 'shabu') {
            e.preventDefault();
            handleOptionSelect('dine', 'dine-in');
            playBeep('click');
          }
          break;
        case 'H':
          if (form.type === 'shabu') {
            e.preventDefault();
            handleOptionSelect('dine', 'takeaway');
            playBeep('click');
          }
          break;

        // Paid Status
        case 'Y':
          e.preventDefault();
          handleOptionSelect('paid', 'true');
          playBeep('click');
          break;
        case 'U':
          e.preventDefault();
          handleOptionSelect('paid', 'false');
          playBeep('click');
          break;

        // Payment
        case 'C':
          e.preventDefault();
          handleOptionSelect('payment', 'cash');
          playBeep('click');
          break;
        case 'T':
          e.preventDefault();
          handleOptionSelect('payment', 'transfer');
          playBeep('click');
          break;
        case 'P':
          e.preventDefault();
          handleOptionSelect('payment', 'government');
          playBeep('click');
          break;

        // Number keys → focus stick input and type
        default:
          if (/^[0-9]$/.test(e.key)) {
            DOM.inputSticks.focus();
            // Don't prevent default so the number gets typed
          }
          break;
      }
    });
  }

  // =============================================
  // DAY CHANGE DETECTION
  // =============================================
  function checkDayChange() {
    // If the user is currently looking at a past date, don't auto-switch them to today
    // unless they are looking at "today" but the day just rolled over at midnight.
    const today = getTodayDate();
    
    // Check if the actual real-world day changed but the picker is still on the "old" today
    if (state.date !== today) {
      // User is looking at some past date, just return
      // (Or they are looking at what was "today", but now it's yesterday. 
      //  We let them stay on their chosen date to finish work, they can click "Back to Today" later)
      DOM.btnToday.classList.remove('hidden');
      return;
    }
  }

  // =============================================
  // BACKWARD COMPATIBILITY (migrate old orders)
  // =============================================
  function migrateOldOrders() {
    let needsSave = false;
    state.orders.forEach((order) => {
      // Add sauceCount if missing (old orders)
      if (order.sauceCount === undefined) {
        order.sauceCount = 0;
        needsSave = true;
      }
      // Ensure paymentMethod is null for unpaid orders without method
      if (!order.isPaid && order.paymentMethod === undefined) {
        order.paymentMethod = null;
        needsSave = true;
      }
    });
    if (needsSave) {
      saveToStorage();
      console.log('🔄 Migrated old orders with new fields');
    }
  }

  // =============================================
  // INITIALIZATION
  // =============================================
  function init() {
    DOM.inputDate.value = state.date;
    DOM.inputDate.max = getTodayDate();
    
    DOM.inputDate.addEventListener('change', (e) => {
      if (!e.target.value) {
        e.target.value = state.date; // fallback if cleared
        return;
      }
      state.date = e.target.value;
      loadFromStorage();
      renderQueue();
      updateStats();
      updateNextQueueBadge();
      
      if (state.date !== getTodayDate()) {
        DOM.btnToday.classList.remove('hidden');
      } else {
        DOM.btnToday.classList.add('hidden');
      }
    });

    DOM.btnToday.addEventListener('click', () => {
      state.date = getTodayDate();
      DOM.inputDate.value = state.date;
      loadFromStorage();
      renderQueue();
      updateStats();
      updateNextQueueBadge();
      DOM.btnToday.classList.add('hidden');
    });

    loadFromStorage();
    migrateOldOrders();

    // First try to fetch orders from server immediately
    fetchAndMergeServerOrders();

    renderQueue();
    updateStats();
    updateNextQueueBadge();
    updatePaymentVisibility();
    setupEventListeners();
    setupKeyboardShortcuts();

    setTimeout(() => DOM.inputSticks.focus(), 100);

    setInterval(checkDayChange, 60000);

    // Setup WebSocket instead of Polling
    function setupWebSocket() {
      const wsUrl = API_URL.replace(/^http/, 'ws') + '/ws/orders';
      const socket = new WebSocket(wsUrl);

      socket.onopen = () => {
        console.log('WebSocket connected');
        updateServerStatusUI(true);
        fetchAndMergeServerOrders();
      };

      socket.onmessage = (event) => {
        if (event.data === 'refresh') {
          fetchAndMergeServerOrders();
        }
      };

      socket.onclose = () => {
        console.log('WebSocket disconnected, retrying in 3s...');
        updateServerStatusUI(false);
        setTimeout(setupWebSocket, 3000);
      };

      socket.onerror = (error) => {
        console.error('WebSocket error', error);
        socket.close();
      };
    }

    setupWebSocket();

    console.log('🌶️ Mala Queue System initialized!');
    console.log(`📋 ${state.orders.length} orders loaded for ${state.date}`);
  }

  // Start when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
