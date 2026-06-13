(function () {
  'use strict';

  let API_URL = window.location.origin;
  if (!API_URL || API_URL === 'null' || API_URL.startsWith('file')) {
    API_URL = 'http://localhost:8766';
  }
  const DOM = {
    queueList: document.getElementById('queue-list'),
    clock: document.getElementById('clock'),
    countTotal: document.getElementById('count-total'),
    countGrill: document.getElementById('count-grill'),
    countShabu: document.getElementById('count-shabu'),
  };

  const STORAGE_PREFIX = 'mala_queue_';

  let currentOrders = [];

  function getTodayDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function loadFromLocalStorage() {
    try {
      const key = STORAGE_PREFIX + getTodayDate();
      const saved = localStorage.getItem(key);
      if (!saved) return null;
      const data = JSON.parse(saved);
      return data.orders || [];
    } catch (e) {
      return null;
    }
  }

  async function fetchOrders() {
    try {
      const resp = await fetch(API_URL + '/api/orders?date=' + getTodayDate());
      if (!resp.ok) return null;
      const data = await resp.json();
      return data.orders || [];
    } catch (e) {
      return null;
    }
  }

  function renderQueue(orders) {
    const activeOrders = orders.filter(o => !o.isPickedUp);

    // Update header counts
    const grillCount = activeOrders.filter(o => o.type === 'grill').length;
    const shabuCount = activeOrders.filter(o => o.type === 'shabu').length;
    DOM.countTotal.textContent = activeOrders.length;
    DOM.countGrill.textContent = grillCount;
    DOM.countShabu.textContent = shabuCount;

    if (activeOrders.length === 0) {
      renderEmpty();
      return;
    }

    const fragment = document.createDocumentFragment();
    activeOrders.sort((a, b) => a.queueNumber - b.queueNumber);

    activeOrders.forEach((order, index) => {
      const card = createQueueCard(order);
      card.style.animationDelay = `${index * 0.05}s`;
      fragment.appendChild(card);
    });

    DOM.queueList.innerHTML = '';
    DOM.queueList.appendChild(fragment);
  }

  function renderEmpty() {
    DOM.countTotal.textContent = '0';
    DOM.countGrill.textContent = '0';
    DOM.countShabu.textContent = '0';
    DOM.queueList.innerHTML = `
      <div class="queue-empty">
        <div class="queue-empty-icon">🌶️</div>
        <p>ยังไม่มีคิวที่กำลังทำ</p>
        <small>ออเดอร์ใหม่จะแสดงที่นี่โดยอัตโนมัติ</small>
      </div>
    `;
  }

  function createQueueCard(order) {
    const el = document.createElement('div');
    const isGrill = order.type === 'grill';
    el.className = `queue-card ${isGrill ? 'card-grill' : 'card-shabu'}`;

    const typeIcon = isGrill ? '🍢' : '🍲';
    const typeName = isGrill ? 'ปิ้งย่าง' : 'ชาบู';

    const statusHtml = order.isPaid
      ? `<span class="status-badge badge-paid">✅ จ่ายแล้ว</span>`
      : `<span class="status-badge badge-unpaid">⚠️ ยังไม่จ่าย</span>`;

    let blocksHtml = '';

    // Stick count
    blocksHtml += `
      <div class="info-block block-sticks">
        <span class="block-icon">🥢</span>
        <span class="block-value">${order.stickCount} ไม้</span>
      </div>`;

    // Spice level (grill only)
    if (isGrill && order.spiceLevel) {
      const spiceData = getSpiceData(order.spiceLevel);
      blocksHtml += `
        <div class="spice-badge ${spiceData.cls}">
          <span class="spice-emoji">${spiceData.emoji}</span>
          <span>${spiceData.label}</span>
        </div>`;
    }

    // Dine option (shabu only)
    if (!isGrill && order.dineOption) {
      if (order.dineOption === 'takeaway') {
        blocksHtml += `
          <div class="info-block block-takeaway">
            <span class="block-icon">🥡</span>
            <span class="block-value">ห่อกลับ</span>
          </div>`;
      } else {
        blocksHtml += `
          <div class="info-block block-dine">
            <span class="block-icon">🍽️</span>
            <span class="block-value">ทานร้าน</span>
          </div>`;
      }
    }

    // Sauce
    const sauceCount = order.sauceCount || 0;
    if (sauceCount > 0) {
      blocksHtml += `
        <div class="info-block block-sauce">
          <span class="block-icon">🥣</span>
          <span class="block-value">น้ำจิ้ม x${sauceCount}</span>
        </div>`;
    }

    // Time
    let timeStr = '';
    if (order.createdAt) {
      const time = new Date(order.createdAt);
      timeStr = `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
    }

    el.innerHTML = `
      <div class="card-type-banner">
        <div class="banner-left">
          <span class="type-name">${typeIcon} ${typeName}</span>
          <span class="queue-num-inline">คิว #${order.queueNumber}</span>
        </div>
        ${statusHtml}
      </div>
      <div class="card-main">
        <span class="queue-num">#${order.queueNumber}</span>
        <div class="info-blocks">
          ${blocksHtml}
        </div>
        <div class="price-block">
          <span class="price-tag">฿${order.totalPrice.toLocaleString()}</span>
          ${timeStr ? `<span class="order-time">🕐 ${timeStr}</span>` : ''}
        </div>
      </div>
    `;

    return el;
  }

  function getSpiceData(level) {
    switch (level) {
      case 'หวาน':
        return { emoji: '😊', label: 'หวาน', cls: 'spice-sweet' };
      case 'น้อย':
        return { emoji: '🌶️', label: 'เผ็ดน้อย', cls: 'spice-little' };
      case 'กลาง':
        return { emoji: '🌶️🌶️', label: 'เผ็ดกลาง', cls: 'spice-medium' };
      case 'มาก':
        return { emoji: '🔥', label: 'เผ็ดมาก', cls: 'spice-hot' };
      default:
        return { emoji: '💥', label: `เผ็ด ${level}`, cls: 'spice-custom' };
    }
  }

  function updateClock() {
    const now = new Date();
    DOM.clock.textContent = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  }

  async function poll() {
    const orders = await fetchOrders();
    
    // Fallback to localStorage if server has no orders
    const resolvedOrders = (orders && orders.length > 0) ? orders : loadFromLocalStorage() || [];
    
    // Merge: if we got orders from both server and localStorage, merge by ID (dedupe)
    let mergedOrders = resolvedOrders;
    if (orders && orders.length > 0) {
      const localOrders = loadFromLocalStorage() || [];
      if (localOrders.length > 0) {
        const serverIds = new Set(orders.map(o => o.id));
        const localOnlyOrders = localOrders.filter(o => !serverIds.has(o.id));
        if (localOnlyOrders.length > 0) {
          mergedOrders = [...orders, ...localOnlyOrders];
          mergedOrders.sort((a, b) => a.queueNumber - b.queueNumber);
        }
      }
    }

    const oldJson = JSON.stringify(currentOrders);
    const newJson = JSON.stringify(mergedOrders);
    if (newJson !== oldJson) {
      currentOrders = mergedOrders;
      renderQueue(mergedOrders);
    }
  }

  // INIT
  setInterval(updateClock, 1000);
  updateClock();

  // First load
  poll();

  // Setup WebSocket instead of Polling
  function setupWebSocket() {
    const wsUrl = API_URL.replace(/^http/, 'ws') + '/ws/orders';
    const socket = new WebSocket(wsUrl);

    socket.onopen = () => {
      console.log('WebSocket connected');
      poll(); // Fetch initial data on connect
    };

    socket.onmessage = (event) => {
      if (event.data === 'refresh') {
        poll();
      }
    };

    socket.onclose = () => {
      console.log('WebSocket disconnected, retrying in 3s...');
      setTimeout(setupWebSocket, 3000);
    };

    socket.onerror = (error) => {
      console.error('WebSocket error', error);
      socket.close();
    };
  }

  setupWebSocket();
})();