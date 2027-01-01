(() => {
  'use strict';

  const AUTO_REFRESH_MS = 5000;
  const QR_POLL_MS = 2500;
  const SESSION_ID_RE = /^[a-zA-Z0-9_-]{3,100}$/;

  const SERIES_PALETTE = [
    '#10b981',
    '#38bdf8',
    '#a78bfa',
    '#f59e0b',
    '#f43f5e',
    '#2dd4bf',
    '#fb7185',
    '#818cf8',
    '#34d399',
    '#60a5fa',
  ];

  const PAGE_TITLES = {
    overview: 'Ringkasan & Monitoring',
    sessions: 'Manajemen Sesi',
    'add-session': '+ Tambah Sesi Baru',
    'api-keys': 'API Keys (+ Add API)',
  };

  const state = {
    authenticated: false,
    user: null,
    activeTab: 'overview',
    autoRefresh: true,
    refreshTimer: null,
    isRefreshing: false,
    trafficRange: '24h',
    trafficMode: 'multi',
    trafficSessionId: '',
    sessions: [],
    perSessionTotals: [],
    lastTrafficData: null,
    lastOverviewData: null,
    charts: {
      traffic: null,
      ram: null,
      perSession: null,
    },
    qrModal: {
      sessionId: null,
      timer: null,
      lastPairingCode: '',
      hadChallenge: false,
    },
    liveConnect: {
      sessionId: null,
      authMethod: 'qr',
      timer: null,
      lastPairingCode: '',
      hadChallenge: false,
    },
    watchingConnecting: new Set(),
    watchingTimer: null,
    testMsgSessionId: null,
    apiKeys: [],
    apiKeysForbidden: false,
    lastRevealedKey: '',
    lastRevealedCurl: '',
  };

  // ---------- Utilities ----------

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeNumber(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function formatNumber(value) {
    return safeNumber(value).toLocaleString('id-ID');
  }

  function formatUptime(seconds) {
    const total = Math.max(0, Math.floor(safeNumber(seconds)));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const mins = Math.floor((total % 3600) / 60);
    if (days > 0) return `${days}h ${hours}j ${mins}m`;
    if (hours > 0) return `${hours}j ${mins}m`;
    return `${mins}m ${total % 60}d`;
  }

  function formatTimeLabel(raw) {
    if (!raw) return '—';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw);
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function formatDateTime(raw) {
    if (!raw) return 'Belum pernah';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw);
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatPairingCode(code) {
    const clean = String(code ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (clean.length === 8) {
      return `${clean.slice(0, 4)}-${clean.slice(4)}`;
    }
    return String(code ?? '').trim() || '---- ----';
  }

  function sanitizeQrDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string') return '';
    const trimmed = dataUrl.trim();
    return /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(trimmed) ? trimmed : '';
  }

  function badgeClassForStatus(status) {
    switch (status) {
      case 'CONNECTED':
        return 'badge badge-emerald';
      case 'QR_READY':
      case 'PAIRING_CODE_READY':
        return 'badge badge-sky';
      case 'INITIALIZING':
      case 'CONNECTING':
        return 'badge badge-amber';
      case 'DISCONNECTED':
        return 'badge badge-rose';
      case 'LOGGED_OUT':
      default:
        return 'badge badge-slate';
    }
  }

  function randomSessionId() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let suffix = '';
    for (let i = 0; i < 6; i += 1) {
      suffix += chars[Math.floor(Math.random() * chars.length)];
    }
    return `sesi_${suffix}`;
  }

  function el(id) {
    return document.getElementById(id);
  }

  // ---------- Toast ----------

  function showToast(message, type = 'info') {
    const container = el('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    const dot = document.createElement('span');
    dot.className = 'toast-dot';

    const text = document.createElement('span');
    text.textContent = String(message ?? '');

    toast.appendChild(dot);
    toast.appendChild(text);
    container.appendChild(toast);

    window.setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.2s ease';
      window.setTimeout(() => toast.remove(), 220);
    }, 3800);
  }

  // ---------- API Client ----------

  async function apiRequest(path, options = {}, config = {}) {
    const headers = new Headers(options.headers || {});
    if (options.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(path, {
      ...options,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });

    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }

    if (res.status === 401 && !config.skipAuthModal) {
      handleUnauthenticated('Sesi login Anda telah berakhir. Silakan masuk kembali.');
      const err = new Error(payload?.error?.message || 'Autentikasi gagal (401)');
      err.status = 401;
      throw err;
    }

    if (!res.ok || (payload && payload.success === false)) {
      const msg = payload?.error?.message || `Permintaan gagal (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = payload?.error?.code;
      throw err;
    }

    return payload && 'data' in payload ? payload.data : payload;
  }

  // ---------- Dashboard Login ----------

  function updateUserDisplay() {
    const username = state.user?.username || '';
    const userPill = el('authUserPill');
    const userLabel = el('authUserLabel');
    const sidebarUser = el('sidebarUsername');

    if (userLabel) userLabel.textContent = username || '—';
    if (userPill) userPill.classList.toggle('hidden', !username);
    if (sidebarUser) sidebarUser.textContent = username || '—';
  }

  function showLoginScreen(errorMessage = '') {
    const overlay = el('loginOverlay');
    const shell = el('appShell');
    const errorEl = el('loginError');
    const usernameInput = el('loginUsername');
    const passwordInput = el('loginPassword');

    if (shell) shell.classList.add('hidden');
    if (overlay) overlay.classList.remove('hidden');

    if (passwordInput) passwordInput.value = '';

    if (errorEl) {
      if (errorMessage) {
        errorEl.textContent = errorMessage;
        errorEl.classList.remove('hidden');
      } else {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
    }

    window.setTimeout(() => {
      if (usernameInput && !usernameInput.value) {
        usernameInput.focus();
      } else if (passwordInput) {
        passwordInput.focus();
      }
    }, 40);
  }

  function showDashboardApp() {
    const overlay = el('loginOverlay');
    const shell = el('appShell');
    const errorEl = el('loginError');

    if (errorEl) {
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }
    if (overlay) overlay.classList.add('hidden');
    if (shell) shell.classList.remove('hidden');
    updateUserDisplay();
  }

  function handleUnauthenticated(errorMessage = '') {
    state.authenticated = false;
    state.user = null;
    stopAutoRefresh();
    stopLiveConnectPoll();
    if (typeof closeQrModal === 'function' && el('qrModal') && !el('qrModal').classList.contains('hidden')) {
      closeQrModal();
    }
    if (typeof closeTestMsgModal === 'function' && el('testMsgModal') && !el('testMsgModal').classList.contains('hidden')) {
      closeTestMsgModal();
    }
    updateUserDisplay();
    showLoginScreen(errorMessage);
  }

  // ---------- Navigation ----------

  function switchTab(tabId) {
    if (!PAGE_TITLES[tabId]) return;
    state.activeTab = tabId;

    el('pageTitle').textContent = PAGE_TITLES[tabId];

    document.querySelectorAll('.nav-item, .mobile-nav-item').forEach((btn) => {
      const isMatch = btn.dataset.tab === tabId;
      btn.classList.toggle('active', isMatch);
      if (btn.getAttribute('role') === 'tab') {
        btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
      }
    });

    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabId}`);
    });

    if (tabId === 'overview' && window.Chart) {
      window.setTimeout(() => {
        Object.values(state.charts).forEach((chart) => {
          if (chart && typeof chart.resize === 'function') chart.resize();
        });
      }, 30);
    }

    if (tabId === 'api-keys' && state.authenticated) {
      void fetchApiKeys(false);
    }
  }

  // ---------- Status Pill ----------

  function updateDbStatusPill(dbConnected, fallbackText) {
    const pill = el('dbStatusPill');
    const text = el('dbStatusText');
    pill.classList.remove('status-pill-ok', 'status-pill-err', 'status-pill-loading');

    if (dbConnected === true) {
      pill.classList.add('status-pill-ok');
      text.textContent = 'DB Terhubung';
    } else if (dbConnected === false) {
      pill.classList.add('status-pill-err');
      text.textContent = 'DB Terputus';
    } else {
      pill.classList.add('status-pill-loading');
      text.textContent = fallbackText || 'Memuat...';
    }
  }

  function getRamBarClass(percent, isActive) {
    if (!isActive) return 'is-inactive';
    if (percent > 45) return 'is-danger';
    if (percent > 25) return 'is-warning';
    return '';
  }

  function renderSessionMemoryCard(sessionMemory) {
    const totalPill = el('ramTotalSessionsPill');
    const baselinePill = el('ramBaselinePill');
    const processPill = el('ramProcessTotalPill');
    const listEl = el('sessionMemoryList');
    if (!listEl) return;

    const mem = sessionMemory || {};
    const sessionsTotalMb = safeNumber(mem.sessionsTotalMb);
    const serverBaselineMb = safeNumber(mem.serverBaselineMb);
    const processRssMb = safeNumber(mem.processRssMb);
    const items = Array.isArray(mem.items) ? mem.items : [];

    if (totalPill) {
      totalPill.textContent = `Total RAM Sesi: ${sessionsTotalMb.toFixed(2)} MB`;
    }
    if (baselinePill) {
      baselinePill.textContent = `Base Server: ${serverBaselineMb.toFixed(2)} MB`;
    }
    if (processPill) {
      processPill.textContent = `Total Proses: ${processRssMb.toFixed(2)} MB`;
    }

    if (items.length === 0) {
      listEl.innerHTML = '<div class="session-mem-empty">Belum ada sesi WhatsApp.</div>';
      return;
    }

    listEl.innerHTML = items
      .map((item) => {
        const isActive = Boolean(item.isActiveSocket);
        const ramMb = safeNumber(item.ramMb);
        const stateKb = safeNumber(item.stateKb);
        const cachedKeys = safeNumber(item.cachedKeys);
        const queuedMessages = safeNumber(item.queuedMessages);
        const pct = Math.max(0, safeNumber(item.percentOfProcessRss));
        const barWidth = Math.min(100, Math.max(isActive ? 2 : 0, pct));
        const barClass = getRamBarClass(pct, isActive);
        const status = String(item.status || 'DISCONNECTED');
        const labelHtml = item.label
          ? `<span class="session-mem-label">(${escapeHtml(item.label)})</span>`
          : '';
        const ramText = isActive ? `${ramMb.toFixed(2)} MB` : '0 MB';
        const metaText = isActive
          ? `${formatNumber(cachedKeys)} Signal keys • State ${stateKb.toFixed(1)} KB • Antrean ${formatNumber(queuedMessages)} • ${pct.toFixed(1)}% RSS`
          : '0 MB • Socket nonaktif';

        return `
          <div class="session-mem-row">
            <div class="session-mem-row-head">
              <div class="session-mem-identity">
                <span class="session-mem-id mono">${escapeHtml(item.sessionId || '—')}</span>
                ${labelHtml}
                <span class="${escapeHtml(badgeClassForStatus(status))}">${escapeHtml(status)}</span>
              </div>
              <div class="session-mem-value${isActive ? '' : ' is-inactive'}">${escapeHtml(ramText)}</div>
            </div>
            <div class="session-mem-bar-track">
              <div class="session-mem-bar-fill ${escapeHtml(barClass)}" style="width: ${barWidth.toFixed(2)}%"></div>
            </div>
            <div class="session-mem-meta">${escapeHtml(metaText)}</div>
          </div>
        `;
      })
      .join('');
  }

  // ---------- Render Overview KPIs ----------

  function renderOverview(data) {
    if (!data) return;
    state.lastOverviewData = data;

    updateDbStatusPill(Boolean(data.dbConnected));
    el('lastUpdatedLabel').textContent = formatTimeLabel(data.timestamp || new Date().toISOString());

    const sessions = data.sessions || {};
    const messages = data.messages || {};
    const system = data.system || {};
    const procMem = system.processMemory || {};
    const hostMem = system.hostMemory || {};
    const cpu = system.cpu || {};

    // KPI 1: Sesi WhatsApp Aktif
    const connected = safeNumber(sessions.connected);
    const total = safeNumber(sessions.total);
    const qrCount = safeNumber(sessions.qrReady) + safeNumber(sessions.pairingCodeReady);
    const connectingCount = safeNumber(sessions.connecting) + safeNumber(sessions.initializing);
    const disconnectedCount = safeNumber(sessions.disconnected);
    const loggedOutCount = safeNumber(sessions.loggedOut);

    el('kpiSessionsValue').textContent = `${formatNumber(connected)} / ${formatNumber(total)}`;
    el('kpiSessionsChips').innerHTML = [
      `<span class="chip chip-blue">QR: ${escapeHtml(formatNumber(qrCount))}</span>`,
      `<span class="chip chip-amber">Connecting: ${escapeHtml(formatNumber(connectingCount))}</span>`,
      `<span class="chip chip-rose">Disconnected: ${escapeHtml(formatNumber(disconnectedCount))}</span>`,
      `<span class="chip chip-slate">Logged Out: ${escapeHtml(formatNumber(loggedOutCount))}</span>`,
    ].join('');

    // KPI 2: Total Pesan Terkirim
    el('kpiMessagesValue').textContent = formatNumber(messages.outboundTotal);
    el('kpiMsg24h').textContent = `24 Jam: +${formatNumber(messages.outbound24h)}`;
    el('kpiMsgDelivered').textContent = `Terkirim/Dibaca: ${formatNumber(messages.deliveredOrReadTotal)}`;
    el('kpiMsgFailed').textContent = `Gagal: ${formatNumber(messages.failedTotal)}`;
    el('kpiMsgInbound').textContent = `Masuk: ${formatNumber(messages.inboundTotal)}`;

    // KPI 3: RAM Proses (Bun) & Engine RAM Budget Gauge
    const rssMb = safeNumber(procMem.rssMb);
    const heapUsedMb = safeNumber(procMem.heapUsedMb);
    const arrayBuffersMb = safeNumber(procMem.arrayBuffersMb);
    const avgRss = procMem.avgRssMbPerActiveSession;
    const maxEngineRamMb = Math.max(1, safeNumber(procMem.maxEngineRamMb, 500));
    const engineBudgetPercent =
      procMem.engineBudgetPercent !== undefined && procMem.engineBudgetPercent !== null
        ? Math.min(100, Math.max(0, safeNumber(procMem.engineBudgetPercent)))
        : Math.min(100, Math.max(0, (rssMb / maxEngineRamMb) * 100));
    const engineHeadroomMb =
      procMem.engineHeadroomMb !== undefined && procMem.engineHeadroomMb !== null
        ? Math.max(0, safeNumber(procMem.engineHeadroomMb))
        : Math.max(0, maxEngineRamMb - rssMb);
    const lowMemoryMode = Boolean(procMem.lowMemoryMode);

    el('kpiBunRssValue').textContent = `${rssMb.toFixed(1)} / ${maxEngineRamMb} MB`;

    const budgetChip = el('kpiBudgetPctChip');
    if (budgetChip) {
      budgetChip.textContent = `${engineBudgetPercent.toFixed(1)}%`;
      budgetChip.className =
        engineBudgetPercent > 85
          ? 'chip chip-rose'
          : engineBudgetPercent >= 70
            ? 'chip chip-amber'
            : 'chip chip-emerald';
    }

    const budgetProgress = el('kpiHeapProgress');
    budgetProgress.style.width = `${engineBudgetPercent.toFixed(2)}%`;
    budgetProgress.classList.remove('is-warning', 'is-danger');
    if (engineBudgetPercent > 85) {
      budgetProgress.classList.add('is-danger');
    } else if (engineBudgetPercent >= 70) {
      budgetProgress.classList.add('is-warning');
    }

    el('kpiHeapCaption').textContent =
      `Sisa budget: ${engineHeadroomMb.toFixed(1)} MB • Heap ${heapUsedMb.toFixed(1)} MB`;

    const lowMemBadge = el('kpiLowMemoryBadge');
    if (lowMemBadge) {
      lowMemBadge.textContent = `Compact --smol • Maks ${maxEngineRamMb} MB`;
      lowMemBadge.classList.toggle('hidden', !lowMemoryMode);
    }

    el('kpiBuffers').textContent = `Buffers: ${arrayBuffersMb.toFixed(1)} MB`;
    el('kpiAvgRss').textContent =
      avgRss !== null && avgRss !== undefined && Number.isFinite(Number(avgRss))
        ? `~${Number(avgRss).toFixed(1)} MB / sesi aktif`
        : '~- MB / sesi aktif';

    // KPI 4: RAM Server & Sistem
    const hostPct = safeNumber(hostMem.usedPercent);
    const hostUsed = safeNumber(hostMem.usedMb);
    const hostTotal = safeNumber(hostMem.totalMb);
    const bunVer = system.bunVersion ? String(system.bunVersion) : '-';
    const load1m =
      cpu.loadAvg1m !== undefined && cpu.loadAvg1m !== null ? Number(cpu.loadAvg1m).toFixed(2) : '-';

    el('kpiHostRamPercent').textContent = `${hostPct.toFixed(1)}%`;
    el('kpiHostRamDetail').textContent = `${formatNumber(Math.round(hostUsed))} / ${formatNumber(Math.round(hostTotal))} MB`;
    el('kpiCpuInfo').textContent = `CPU ${safeNumber(cpu.cores, 0)} core (load ${load1m})`;
    el('kpiUptime').textContent = `Uptime: ${formatUptime(system.uptimeSeconds)}`;
    el('kpiBunVersion').textContent = `Bun v${bunVer}`;
    el('sidebarBunVersion').textContent = `Bun v${bunVer}`;

    // Chart 2: RAM Real-Time
    renderRamChart(Array.isArray(system.ramHistory) ? system.ramHistory : []);

    // Per-Session RAM Usage Card
    renderSessionMemoryCard(data.sessionMemory);
  }

  // ---------- Chart Helpers ----------

  function ensureChartJs(canvasId, fallbackId) {
    const canvas = el(canvasId);
    const fallback = el(fallbackId);
    if (!window.Chart) {
      if (canvas) canvas.classList.add('hidden');
      if (fallback) fallback.classList.remove('hidden');
      return false;
    }
    if (canvas) canvas.classList.remove('hidden');
    if (fallback) fallback.classList.add('hidden');
    return true;
  }

  function renderTrafficChart(data) {
    if (!ensureChartJs('trafficChart', 'trafficChartFallback')) return;

    const buckets = Array.isArray(data?.buckets) ? data.buckets : [];
    const multiSeries = Array.isArray(data?.multiSessionSeries) ? data.multiSessionSeries : [];
    const labels = buckets.map((b) => String(b.label || b.timestamp || ''));

    let datasets = [];
    let totalVolume = 0;

    if (state.trafficMode === 'direction') {
      const outboundData = buckets.map((b) => {
        const v = safeNumber(b.outbound);
        totalVolume += v;
        return v;
      });
      const inboundData = buckets.map((b) => {
        const v = safeNumber(b.inbound);
        totalVolume += v;
        return v;
      });
      datasets = [
        {
          label: 'Terkirim',
          data: outboundData,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.16)',
          borderWidth: 2,
          tension: 0.32,
          fill: true,
          pointRadius: 2.5,
          pointHoverRadius: 5,
        },
        {
          label: 'Masuk',
          data: inboundData,
          borderColor: '#38bdf8',
          backgroundColor: 'rgba(56, 189, 248, 0.12)',
          borderWidth: 2,
          tension: 0.32,
          fill: true,
          pointRadius: 2.5,
          pointHoverRadius: 5,
        },
      ];
    } else {
      datasets = multiSeries.map((s, idx) => {
        const color = SERIES_PALETTE[idx % SERIES_PALETTE.length];
        const rawArr = Array.isArray(s.values)
          ? s.values
          : Array.isArray(s.data)
            ? s.data
            : Array.isArray(s.counts)
              ? s.counts
              : [];
        const values = labels.map((_, i) => {
          const v = safeNumber(rawArr[i]);
          totalVolume += v;
          return v;
        });
        const label = s.label ? `${s.sessionId} (${s.label})` : String(s.sessionId || `Sesi ${idx + 1}`);
        return {
          label,
          data: values,
          borderColor: color,
          backgroundColor: `${color}26`,
          borderWidth: 2,
          tension: 0.3,
          fill: false,
          pointRadius: 2,
          pointHoverRadius: 5,
        };
      });

      if (datasets.length === 0) {
        datasets = [
          {
            label: 'Total Pesan',
            data: labels.map(() => 0),
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            borderWidth: 2,
            borderDash: [4, 4],
            pointRadius: 0,
          },
        ];
      }
    }

    el('trafficEmptyNote').classList.toggle('hidden', totalVolume > 0);

    const ctx = el('trafficChart').getContext('2d');
    if (state.charts.traffic) {
      state.charts.traffic.data.labels = labels;
      state.charts.traffic.data.datasets = datasets;
      state.charts.traffic.update('none');
      return;
    }

    state.charts.traffic = new window.Chart(ctx, {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              color: '#94a3b8',
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              padding: 14,
              font: { size: 11.5 },
            },
          },
          tooltip: {
            backgroundColor: '#0f172a',
            borderColor: '#334155',
            borderWidth: 1,
            titleColor: '#f1f5f9',
            bodyColor: '#cbd5e1',
            padding: 10,
          },
        },
        scales: {
          x: {
            grid: { color: 'rgba(148, 163, 184, 0.07)' },
            ticks: { color: '#64748b', maxRotation: 0, autoSkipPadding: 14, font: { size: 11 } },
          },
          y: {
            beginAtZero: true,
            suggestedMax: 4,
            grid: { color: 'rgba(148, 163, 184, 0.08)' },
            ticks: { color: '#64748b', precision: 0, font: { size: 11 } },
          },
        },
      },
    });
  }

  function renderRamChart(ramHistory) {
    if (!ensureChartJs('ramChart', 'ramChartFallback')) return;

    const labels = ramHistory.map((p) => {
      if (!p.timestamp) return '';
      const d = new Date(p.timestamp);
      return Number.isNaN(d.getTime())
        ? String(p.timestamp)
        : d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    });
    const rssData = ramHistory.map((p) => safeNumber(p.rssMb));
    const heapData = ramHistory.map((p) => safeNumber(p.heapUsedMb));

    const ctx = el('ramChart').getContext('2d');
    if (state.charts.ram) {
      state.charts.ram.data.labels = labels;
      state.charts.ram.data.datasets[0].data = rssData;
      state.charts.ram.data.datasets[1].data = heapData;
      state.charts.ram.update('none');
      return;
    }

    state.charts.ram = new window.Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'RSS MB',
            data: rssData,
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.14)',
            borderWidth: 2,
            tension: 0.25,
            fill: true,
            pointRadius: 1.5,
          },
          {
            label: 'Heap Used MB',
            data: heapData,
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.1)',
            borderWidth: 2,
            tension: 0.25,
            fill: true,
            pointRadius: 1.5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0f172a',
            borderColor: '#334155',
            borderWidth: 1,
            titleColor: '#f1f5f9',
            bodyColor: '#cbd5e1',
            callbacks: {
              label: (ctxItem) => `${ctxItem.dataset.label}: ${safeNumber(ctxItem.raw).toFixed(1)} MB`,
            },
          },
        },
        scales: {
          x: {
            grid: { color: 'rgba(148, 163, 184, 0.06)' },
            ticks: { color: '#64748b', maxRotation: 0, autoSkipPadding: 18, font: { size: 11 } },
          },
          y: {
            beginAtZero: true,
            grid: { color: 'rgba(148, 163, 184, 0.08)' },
            ticks: {
              color: '#64748b',
              font: { size: 11 },
              callback: (v) => `${v} MB`,
            },
          },
        },
      },
    });
  }

  function renderPerSessionChart(totals) {
    if (!ensureChartJs('perSessionChart', 'perSessionChartFallback')) return;

    const list = Array.isArray(totals) ? totals : [];
    const hasVolume = list.some(
      (item) => safeNumber(item.outbound) + safeNumber(item.inbound) + safeNumber(item.failed) > 0,
    );
    el('perSessionEmptyNote').classList.toggle('hidden', list.length > 0 && hasVolume);

    const labels = list.map((item) => item.label || item.sessionId || '—');
    const outbound = list.map((item) => safeNumber(item.outbound));
    const inbound = list.map((item) => safeNumber(item.inbound));
    const failed = list.map((item) => safeNumber(item.failed));

    const ctx = el('perSessionChart').getContext('2d');
    if (state.charts.perSession) {
      state.charts.perSession.data.labels = labels;
      state.charts.perSession.data.datasets[0].data = outbound;
      state.charts.perSession.data.datasets[1].data = inbound;
      state.charts.perSession.data.datasets[2].data = failed;
      state.charts.perSession.update('none');
      return;
    }

    state.charts.perSession = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Terkirim',
            data: outbound,
            backgroundColor: '#10b981',
            borderRadius: 5,
            maxBarThickness: 28,
          },
          {
            label: 'Masuk',
            data: inbound,
            backgroundColor: '#38bdf8',
            borderRadius: 5,
            maxBarThickness: 28,
          },
          {
            label: 'Gagal',
            data: failed,
            backgroundColor: '#f43f5e',
            borderRadius: 5,
            maxBarThickness: 28,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              color: '#94a3b8',
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              font: { size: 11.5 },
            },
          },
          tooltip: {
            backgroundColor: '#0f172a',
            borderColor: '#334155',
            borderWidth: 1,
            titleColor: '#f1f5f9',
            bodyColor: '#cbd5e1',
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: '#64748b', font: { size: 11 } },
          },
          y: {
            beginAtZero: true,
            suggestedMax: 4,
            grid: { color: 'rgba(148, 163, 184, 0.08)' },
            ticks: { color: '#64748b', precision: 0, font: { size: 11 } },
          },
        },
      },
    });
  }

  // ---------- Session Select Filter & Table ----------

  function syncTrafficSessionFilter() {
    const select = el('trafficSessionFilter');
    const current = state.trafficSessionId;
    const options = ['<option value="">Semua Sesi</option>'];

    state.sessions.forEach((s) => {
      const id = String(s.sessionId || '');
      const label = s.label ? `${id} — ${s.label}` : id;
      const selected = id === current ? ' selected' : '';
      options.push(`<option value="${escapeHtml(id)}"${selected}>${escapeHtml(label)}</option>`);
    });

    select.innerHTML = options.join('');
    if (current && !state.sessions.some((s) => s.sessionId === current)) {
      state.trafficSessionId = '';
      select.value = '';
    }
  }

  function renderSessionsTable() {
    const tbody = el('sessionsTableBody');
    const search = (el('sessionSearchInput').value || '').trim().toLowerCase();
    const statusFilter = el('sessionStatusFilter').value;

    const countsMap = new Map();
    state.perSessionTotals.forEach((item) => {
      if (item?.sessionId) countsMap.set(item.sessionId, item);
    });

    el('navSessionCount').textContent = String(state.sessions.length);

    const filtered = state.sessions.filter((s) => {
      if (statusFilter && s.status !== statusFilter) return false;
      if (!search) return true;
      const hay = [s.sessionId, s.label, s.tenantId, s.phoneNumber, s.pushName]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(search);
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="table-empty">
            ${state.sessions.length === 0 ? 'Belum ada sesi WhatsApp. Klik "+ Tambah Sesi Baru" untuk memulai.' : 'Tidak ada sesi yang cocok dengan filter pencarian.'}
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map((s) => {
        const counts = countsMap.get(s.sessionId) || {};
        const outCount = formatNumber(counts.outbound);
        const inCount = formatNumber(counts.inbound);
        const failCount = formatNumber(counts.failed);
        const idAttr = escapeHtml(s.sessionId);
        const status = String(s.status || 'DISCONNECTED');
        const mem = s.memory || {};
        const memActive = Boolean(mem.isActiveSocket);
        const memRamMb = safeNumber(mem.ramMb);
        const memKeys = safeNumber(mem.cachedKeys);
        const memPct = Math.max(0, safeNumber(mem.percentOfProcessRss));
        const memBarWidth = Math.min(100, Math.max(memActive ? 2 : 0, memPct));
        const memBarClass = getRamBarClass(memPct, memActive);
        const ramCellHtml = memActive
          ? `
            <div class="cell-ram">
              <div class="cell-ram-value">${escapeHtml(memRamMb.toFixed(2))} MB</div>
              <div class="mini-ram-track">
                <div class="mini-ram-fill ${escapeHtml(memBarClass)}" style="width: ${memBarWidth.toFixed(2)}%"></div>
              </div>
              <div class="cell-ram-meta">${escapeHtml(`${formatNumber(memKeys)} keys • ${memPct.toFixed(1)}%`)}</div>
            </div>
          `
          : `
            <div class="cell-ram">
              <div class="cell-ram-value is-inactive">0 MB</div>
              <div class="cell-ram-meta">Idle</div>
            </div>
          `;

        return `
          <tr>
            <td>
              <div class="cell-primary mono">${idAttr}</div>
              <div class="cell-sub">${escapeHtml(s.label || 'Tanpa label')}</div>
            </td>
            <td>${escapeHtml(s.tenantId || '—')}</td>
            <td>
              <div class="cell-primary mono">${escapeHtml(s.phoneNumber || '—')}</div>
              <div class="cell-sub">${escapeHtml(s.pushName || '—')}</div>
            </td>
            <td>
              ${
                status === 'CONNECTING'
                  ? '<span class="badge badge-amber"><span class="spinner-inline"></span> CONNECTING • Mohon tunggu...</span>'
                  : `<span class="${escapeHtml(badgeClassForStatus(status))}">${escapeHtml(status)}</span>`
              }
            </td>
            <td>
              <span class="msg-counts" title="Terkirim / Masuk / Gagal">
                <span class="cnt-out">${escapeHtml(outCount)}</span>
                <span>/</span>
                <span class="cnt-in">${escapeHtml(inCount)}</span>
                <span>/</span>
                <span class="cnt-fail">${escapeHtml(failCount)}</span>
              </span>
            </td>
            <td>${ramCellHtml}</td>
            <td>
              <div class="actions-group">
                <button type="button" class="btn btn-secondary btn-xs" data-action="qr" data-session="${idAttr}">QR / Pairing</button>
                <button type="button" class="btn btn-primary btn-xs" data-action="test-msg" data-session="${idAttr}">Tes Pesan</button>
                <button type="button" class="btn btn-ghost btn-xs" data-action="restart" data-session="${idAttr}">Restart</button>
                <button type="button" class="btn btn-amber-outline btn-xs" data-action="disconnect" data-session="${idAttr}">Disconnect</button>
                <button type="button" class="btn btn-danger-outline btn-xs" data-action="logout" data-session="${idAttr}">Logout</button>
                <button type="button" class="btn btn-danger-outline btn-xs" data-action="delete" data-session="${idAttr}">Hapus</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  // ---------- Data Loading ----------

  async function refreshTrafficOnly() {
    if (!state.authenticated) return;
    try {
      const qs = new URLSearchParams({ range: state.trafficRange });
      if (state.trafficSessionId) qs.set('sessionId', state.trafficSessionId);
      const traffic = await apiRequest(`/api/v1/dashboard/traffic?${qs.toString()}`);
      state.lastTrafficData = traffic;
      state.perSessionTotals = Array.isArray(traffic?.perSessionTotals)
        ? traffic.perSessionTotals
        : [];
      renderTrafficChart(traffic);
      renderPerSessionChart(state.perSessionTotals);
      renderSessionsTable();
    } catch (err) {
      if (err.status !== 401) {
        showToast(`Gagal memuat trafik: ${err.message}`, 'error');
      }
    }
  }

  async function refreshAll(showErrorToast = false) {
    if (!state.authenticated || state.isRefreshing) return;
    state.isRefreshing = true;

    const refreshBtn = el('manualRefreshBtn');
    refreshBtn.disabled = true;

    try {
      const qs = new URLSearchParams({ range: state.trafficRange });
      if (state.trafficSessionId) qs.set('sessionId', state.trafficSessionId);

      const [overview, traffic, sessionsData] = await Promise.all([
        apiRequest('/api/v1/dashboard/overview'),
        apiRequest(`/api/v1/dashboard/traffic?${qs.toString()}`),
        apiRequest('/api/v1/sessions'),
      ]);

      state.sessions = Array.isArray(sessionsData?.items) ? sessionsData.items : [];
      state.lastTrafficData = traffic;
      state.perSessionTotals = Array.isArray(traffic?.perSessionTotals)
        ? traffic.perSessionTotals
        : [];

      renderOverview(overview);
      syncTrafficSessionFilter();
      renderTrafficChart(traffic);
      renderPerSessionChart(state.perSessionTotals);
      renderSessionsTable();

      if (state.activeTab === 'api-keys') {
        void fetchApiKeys(false);
      }
    } catch (err) {
      if (err.status !== 401) {
        updateDbStatusPill(false);
        if (showErrorToast) {
          showToast(`Gagal menyegarkan data: ${err.message}`, 'error');
        }
      }
    } finally {
      state.isRefreshing = false;
      refreshBtn.disabled = false;
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    if (!state.autoRefresh || !state.authenticated) return;
    state.refreshTimer = window.setInterval(() => {
      if (state.authenticated && !document.hidden) {
        void refreshAll(false);
      }
    }, AUTO_REFRESH_MS);
  }

  function stopAutoRefresh() {
    if (state.refreshTimer) {
      window.clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  // ---------- Session Actions ----------

  async function handleSessionAction(action, sessionId, triggerBtn) {
    if (!sessionId) return;

    if (action === 'qr') {
      openQrModal(sessionId);
      return;
    }

    if (action === 'test-msg') {
      openTestMsgModal(sessionId);
      return;
    }

    if (action === 'logout') {
      const ok = window.confirm(
        `Logout sesi "${sessionId}"? Kredensial WhatsApp akan dihapus dan perlu scan QR/pairing ulang.`,
      );
      if (!ok) return;
    }

    if (action === 'delete') {
      const ok = window.confirm(
        `Hapus permanen sesi "${sessionId}" beserta datanya? Tindakan ini tidak dapat dibatalkan.`,
      );
      if (!ok) return;
    }

    if (triggerBtn) triggerBtn.disabled = true;

    try {
      if (action === 'restart') {
        await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}/restart`, {
          method: 'POST',
        });
        showToast(`Sesi "${sessionId}" sedang di-restart.`, 'success');
      } else if (action === 'disconnect') {
        await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}/disconnect`, {
          method: 'POST',
        });
        showToast(`Sesi "${sessionId}" telah diputuskan.`, 'success');
      } else if (action === 'logout') {
        await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}/logout`, {
          method: 'POST',
        });
        showToast(`Sesi "${sessionId}" berhasil logout.`, 'success');
      } else if (action === 'delete') {
        await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
          method: 'DELETE',
        });
        showToast(`Sesi "${sessionId}" berhasil dihapus.`, 'success');
      }
      await refreshAll(false);
    } catch (err) {
      if (err.status !== 401) {
        showToast(`Aksi gagal: ${err.message}`, 'error');
      }
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
    }
  }

  // ---------- Connecting Watcher ----------

  function stopConnectingWatcher() {
    if (state.watchingTimer) {
      window.clearInterval(state.watchingTimer);
      state.watchingTimer = null;
    }
  }

  function startConnectingWatcher() {
    if (state.watchingTimer || state.watchingConnecting.size === 0) return;

    const tick = async () => {
      if (!state.authenticated || state.watchingConnecting.size === 0) {
        stopConnectingWatcher();
        return;
      }

      try {
        const data = await apiRequest('/api/v1/sessions', {}, { skipAuthModal: true });
        const items = Array.isArray(data?.items) ? data.items : [];
        let changed = false;

        Array.from(state.watchingConnecting).forEach((sessionId) => {
          const s = items.find((item) => item.sessionId === sessionId);
          if (!s) {
            state.watchingConnecting.delete(sessionId);
            return;
          }
          if (s.status === 'CONNECTED') {
            state.watchingConnecting.delete(sessionId);
            changed = true;
            showToast(
              `WhatsApp "${sessionId}" (${s.phoneNumber || 'Terhubung'}) sudah aktif & siap digunakan!`,
              'success',
            );
          } else if (s.status === 'LOGGED_OUT') {
            state.watchingConnecting.delete(sessionId);
            changed = true;
            showToast(`Sesi "${sessionId}" logout / gagal terhubung.`, 'error');
          }
        });

        if (changed) {
          void refreshAll(false);
        }
      } catch {
        // ignore transient polling error
      }

      if (state.watchingConnecting.size === 0) {
        stopConnectingWatcher();
      }
    };

    state.watchingTimer = window.setInterval(() => void tick(), QR_POLL_MS);
  }

  // ---------- QR / Pairing Modal ----------

  function stopQrModalPoll() {
    if (state.qrModal.timer) {
      window.clearInterval(state.qrModal.timer);
      state.qrModal.timer = null;
    }
  }

  function openQrModal(sessionId) {
    stopQrModalPoll();
    state.qrModal.sessionId = sessionId;
    state.qrModal.lastPairingCode = '';
    state.qrModal.hadChallenge = false;

    el('qrModalSessionId').textContent = sessionId;
    el('qrModalStatusBadge').className = 'badge badge-slate';
    el('qrModalStatusBadge').textContent = 'Memuat...';
    el('qrModalImage').classList.add('hidden');
    el('qrModalImage').removeAttribute('src');
    el('qrModalPlaceholder').classList.remove('hidden');
    el('qrModalPlaceholder').innerHTML =
      '<span class="spinner"></span><span>Memuat QR Code...</span>';
    el('qrModalPairingResult').classList.add('hidden');
    el('modalPairPhone').value = '';
    el('qrModalPollNote').textContent = 'Polling otomatis setiap 2.5 detik hingga terhubung.';

    el('qrModal').classList.remove('hidden');
    void pollQrModal();
    state.qrModal.timer = window.setInterval(() => void pollQrModal(), QR_POLL_MS);
  }

  function closeQrModal() {
    stopQrModalPoll();
    state.qrModal.sessionId = null;
    el('qrModal').classList.add('hidden');
  }

  async function pollQrModal() {
    const sessionId = state.qrModal.sessionId;
    if (!sessionId) return;

    try {
      const data = await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}/qr?format=json`);
      if (state.qrModal.sessionId !== sessionId) return;

      const status = String(data?.status || 'UNKNOWN');
      const badge = el('qrModalStatusBadge');
      badge.className = badgeClassForStatus(status);
      badge.textContent = status;

      const img = el('qrModalImage');
      const placeholder = el('qrModalPlaceholder');

      if (status === 'CONNECTED') {
        img.classList.add('hidden');
        placeholder.classList.remove('hidden');
        placeholder.innerHTML =
          '<span style="color:#10b981;font-weight:700;font-size:15px;">Sesi sudah terhubung!</span>';
        el('qrModalPollNote').textContent = 'WhatsApp aktif. Anda dapat menutup jendela ini.';
        stopQrModalPoll();
        void refreshAll(false);
        return;
      }

      if (status === 'CONNECTING' && state.qrModal.hadChallenge) {
        closeQrModal();
        state.watchingConnecting.add(sessionId);
        startConnectingWatcher();
        showToast(
          `Sesi "${sessionId}" sedang menghubungkan (Connecting, mohon tunggu...)`,
          'info',
        );
        void refreshAll(false);
        return;
      }

      const safeSrc = sanitizeQrDataUrl(data?.qrDataUrl);
      if (safeSrc) {
        state.qrModal.hadChallenge = true;
        img.src = safeSrc;
        img.classList.remove('hidden');
        placeholder.classList.add('hidden');
      } else {
        img.classList.add('hidden');
        placeholder.classList.remove('hidden');
        placeholder.innerHTML =
          '<span class="spinner"></span><span>Menunggu QR Code dari WhatsApp...</span>';
      }
    } catch (err) {
      if (err.status !== 401) {
        el('qrModalPollNote').textContent = `Gagal memeriksa QR: ${err.message}`;
      }
    }
  }

  // ---------- Test Message Modal ----------

  function normalizePhoneDigits(raw) {
    const digits = String(raw ?? '')
      .replace(/@.*/, '')
      .replace(/\D/g, '');
    if (digits.startsWith('0') && digits.length >= 8) {
      return `62${digits.slice(1)}`;
    }
    return digits;
  }

  function watchQueuedMessage(sessionId, messageId, to) {
    const sentAt = Date.now();
    const targetNorm = normalizePhoneDigits(to);
    const doneStatuses = new Set(['SENT', 'SERVER_ACK', 'DELIVERY_ACK', 'READ', 'PLAYED']);
    let attempts = 0;
    let inFlight = false;

    const timer = window.setInterval(async () => {
      if (inFlight || !state.authenticated) return;
      attempts += 1;
      inFlight = true;

      try {
        const res = await apiRequest(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages?limit=15&direction=outbound`,
          {},
          { skipAuthModal: true },
        );
        const items = Array.isArray(res?.items) ? res.items : [];

        let matched = messageId ? items.find((item) => item?.waMessageId === messageId) : null;
        if (!matched && targetNorm) {
          matched = items.find((item) => {
            const st = String(item?.status || '');
            if (st === 'QUEUED' || st === 'SENDING') return false;
            const createdMs = item?.createdAt ? new Date(item.createdAt).getTime() : 0;
            if (!Number.isFinite(createdMs) || createdMs < sentAt - 2000) return false;
            const itemNorm = normalizePhoneDigits(item?.toJid || item?.to || '');
            return (
              itemNorm === targetNorm ||
              (itemNorm.length >= 8 &&
                (itemNorm.endsWith(targetNorm) || targetNorm.endsWith(itemNorm)))
            );
          });
        }

        if (matched) {
          const st = String(matched.status || '');
          if (doneStatuses.has(st)) {
            window.clearInterval(timer);
            showToast(`Pesan ke ${to} selesai dikirim!`, 'success');
            void refreshAll(false);
            return;
          }
          if (st === 'FAILED') {
            window.clearInterval(timer);
            showToast(`Gagal mengirim pesan ke ${to}: ${matched.errorMessage || 'Error'}`, 'error');
            void refreshAll(false);
            return;
          }
        }
      } catch {
        // ignore transient polling error
      } finally {
        inFlight = false;
      }

      if (attempts >= 12) {
        window.clearInterval(timer);
      }
    }, 2000);
  }

  function openTestMsgModal(sessionId) {
    state.testMsgSessionId = sessionId;
    el('testMsgSessionId').textContent = sessionId;
    el('testMsgTo').value = '';
    el('testMsgText').value = '';
    const typingCheckbox = el('testMsgSimulateTyping');
    if (typingCheckbox) typingCheckbox.checked = true;
    el('testMsgModal').classList.remove('hidden');
    window.setTimeout(() => el('testMsgTo').focus(), 40);
  }

  function closeTestMsgModal() {
    state.testMsgSessionId = null;
    el('testMsgModal').classList.add('hidden');
  }

  // ---------- Add Session Live Connection Panel ----------

  function stopLiveConnectPoll() {
    if (state.liveConnect.timer) {
      window.clearInterval(state.liveConnect.timer);
      state.liveConnect.timer = null;
    }
  }

  function resetAddSessionView() {
    stopLiveConnectPoll();
    state.liveConnect.sessionId = null;
    state.liveConnect.lastPairingCode = '';
    state.liveConnect.hadChallenge = false;

    el('createSessionForm').reset();
    el('newAutoReconnect').checked = true;
    el('newSessionId').value = randomSessionId();
    updateAuthMethodUi('qr');
    el('newSessionIdError').classList.add('hidden');
    el('newPhoneNumberError').classList.add('hidden');

    el('liveConnectStatusBadge').classList.add('hidden');
    el('liveConnectSubtitle').textContent = 'Status autentikasi WhatsApp akan tampil di sini';
    el('connectIdleState').classList.remove('hidden');
    el('connectActiveState').classList.add('hidden');
    el('connectSuccessState').classList.add('hidden');
  }

  function updateAuthMethodUi(method) {
    const isPair = method === 'pairing_code';
    el('methodQrLabel').classList.toggle('active', !isPair);
    el('methodPairLabel').classList.toggle('active', isPair);
    el('newPhoneNumberGroup').classList.toggle('hidden', !isPair);
    el('newPhoneNumber').required = isPair;
    if (!isPair) {
      el('newPhoneNumberError').classList.add('hidden');
    }
  }

  function showLiveConnectActive(sessionId, authMethod) {
    state.liveConnect.sessionId = sessionId;
    state.liveConnect.authMethod = authMethod;
    state.liveConnect.hadChallenge = false;

    el('connectIdleState').classList.add('hidden');
    el('connectSuccessState').classList.add('hidden');
    el('connectActiveState').classList.remove('hidden');

    el('liveConnectSessionId').textContent = sessionId;
    el('liveConnectSubtitle').textContent =
      authMethod === 'pairing_code'
        ? 'Masukkan kode pairing 8 digit pada aplikasi WhatsApp'
        : 'Pindai QR Code menggunakan aplikasi WhatsApp';

    const badge = el('liveConnectStatusBadge');
    badge.className = 'badge badge-amber';
    badge.textContent = 'INITIALIZING';
    badge.classList.remove('hidden');

    const qrWrap = el('liveQrWrap');
    const pairWrap = el('livePairingWrap');

    if (authMethod === 'pairing_code') {
      qrWrap.classList.add('hidden');
      pairWrap.classList.remove('hidden');
      el('livePairingCode').textContent = 'MEMUAT...';
      el('liveConnectHint').textContent =
        'Meminta pairing code 8 digit dari server WhatsApp...';
    } else {
      pairWrap.classList.add('hidden');
      qrWrap.classList.remove('hidden');
      el('liveQrImage').classList.add('hidden');
      el('liveQrPlaceholder').classList.remove('hidden');
      el('liveQrPlaceholder').innerHTML =
        '<span class="spinner"></span><span>Menunggu QR Code dari WhatsApp...</span>';
      el('liveConnectHint').textContent =
        'Buka WhatsApp → Perangkat Tertaut → Tautkan Perangkat, lalu pindai QR Code di atas.';
    }

    el('liveConnectMeta').textContent = 'Memeriksa status setiap 2.5 detik...';
  }

  function showLiveConnectSuccess(session) {
    stopLiveConnectPoll();
    const badge = el('liveConnectStatusBadge');
    badge.className = 'badge badge-emerald';
    badge.textContent = 'CONNECTED';
    badge.classList.remove('hidden');

    el('connectIdleState').classList.add('hidden');
    el('connectActiveState').classList.add('hidden');
    el('connectSuccessState').classList.remove('hidden');

    const phone = session?.phoneNumber || '-';
    const name = session?.pushName ? ` (${session.pushName})` : '';
    el('liveSuccessInfo').textContent = `Nomor ${phone}${name} berhasil tertaut dan siap digunakan.`;
    el('liveConnectSubtitle').textContent = 'Koneksi WhatsApp aktif';
    void refreshAll(false);
  }

  async function pollLiveConnect() {
    const sessionId = state.liveConnect.sessionId;
    if (!sessionId) return;

    try {
      const qrData = await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}/qr?format=json`);
      if (state.liveConnect.sessionId !== sessionId) return;

      const status = String(qrData?.status || 'UNKNOWN');
      const badge = el('liveConnectStatusBadge');
      badge.className = badgeClassForStatus(status);
      badge.textContent = status;

      if (status === 'CONNECTED') {
        let details = null;
        try {
          details = await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}`);
        } catch {
          details = null;
        }
        showLiveConnectSuccess(details);
        showToast(`Sesi "${sessionId}" berhasil terhubung!`, 'success');
        return;
      }

      if (status === 'CONNECTING' && state.liveConnect.hadChallenge) {
        stopLiveConnectPoll();
        state.watchingConnecting.add(sessionId);
        startConnectingWatcher();
        showToast(
          `QR terdeteksi! Sesi "${sessionId}" sedang menghubungkan (Connecting, mohon tunggu...)`,
          'info',
        );
        resetAddSessionView();
        switchTab('sessions');
        void refreshAll(false);
        return;
      }

      if (state.liveConnect.authMethod === 'qr') {
        const safeSrc = sanitizeQrDataUrl(qrData?.qrDataUrl);
        if (safeSrc) {
          state.liveConnect.hadChallenge = true;
          el('liveQrImage').src = safeSrc;
          el('liveQrImage').classList.remove('hidden');
          el('liveQrPlaceholder').classList.add('hidden');
        }
      }

      el('liveConnectMeta').textContent = `Diperbarui: ${formatTimeLabel(new Date().toISOString())}`;
    } catch (err) {
      if (err.status !== 401) {
        el('liveConnectMeta').textContent = `Gagal memeriksa status: ${err.message}`;
      }
    }
  }

  async function copyTextToClipboard(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg, 'success');
    } catch {
      showToast('Gagal menyalin otomatis. Silakan salin manual.', 'error');
    }
  }

  // ---------- API Keys Management ----------

  function setApiKeysForbidden(isForbidden) {
    state.apiKeysForbidden = isForbidden;
    const notice = el('apiKeysForbiddenNotice');
    if (notice) notice.classList.toggle('hidden', !isForbidden);
  }

  function renderApiKeysTable() {
    const tbody = el('apiKeysTableBody');
    if (!tbody) return;

    if (state.apiKeysForbidden) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="table-empty">
            Manajemen API Key memerlukan akses admin (login dashboard) atau <code>MASTER_API_KEY</code>.
          </td>
        </tr>
      `;
      return;
    }

    if (state.apiKeys.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="table-empty">
            Belum ada API Key terdaftar. Gunakan formulir <strong>+ Buat API Key Baru</strong> di atas untuk membuat kunci pertama.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = state.apiKeys
      .map((item) => {
        const idAttr = escapeHtml(item.id);
        const nameSafe = escapeHtml(item.name || '—');
        const prefixSafe = escapeHtml(item.keyPrefix ? `${item.keyPrefix}...` : '—');
        const ownerSafe = escapeHtml(item.owner || '—');
        const descSafe = escapeHtml(item.description || 'Tanpa keterangan');
        const isActive = Boolean(item.isActive);
        const statusBadge = isActive
          ? '<span class="badge badge-emerald">Aktif</span>'
          : '<span class="badge badge-slate">Nonaktif</span>';
        const scopeHtml = item.tenantScope
          ? `<span class="scope-pill mono">${escapeHtml(item.tenantScope)}</span>`
          : '<span class="scope-pill scope-pill-all">Semua Tenant (Multi-Session)</span>';
        const lastUsedSafe = escapeHtml(formatDateTime(item.lastUsedAt));
        const toggleLabel = isActive ? 'Nonaktifkan' : 'Aktifkan';
        const toggleClass = isActive ? 'btn btn-amber-outline btn-xs' : 'btn btn-primary btn-xs';

        return `
          <tr>
            <td>
              <div class="cell-primary">${nameSafe}</div>
              <div class="cell-sub mono">${prefixSafe}</div>
            </td>
            <td>
              <div class="cell-primary">${ownerSafe}</div>
              <div class="cell-sub">${descSafe}</div>
            </td>
            <td>${scopeHtml}</td>
            <td>${statusBadge}</td>
            <td class="cell-sub mono">${lastUsedSafe}</td>
            <td>
              <div class="actions-group">
                <button
                  type="button"
                  class="${toggleClass}"
                  data-key-action="toggle"
                  data-key-id="${idAttr}"
                  data-key-active="${isActive ? '1' : '0'}"
                  data-key-name="${nameSafe}"
                >${toggleLabel}</button>
                ${
                  isActive
                    ? `<button
                        type="button"
                        class="btn btn-danger-outline btn-xs"
                        data-key-action="revoke"
                        data-key-id="${idAttr}"
                        data-key-name="${nameSafe}"
                      >Cabut</button>`
                    : ''
                }
                <button
                  type="button"
                  class="btn btn-danger-outline btn-xs"
                  data-key-action="delete"
                  data-key-id="${idAttr}"
                  data-key-name="${nameSafe}"
                >Hapus Permanen</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  async function fetchApiKeys(showErrorToast = false) {
    if (!state.authenticated) return;
    const refreshBtn = el('refreshApiKeysBtn');
    if (refreshBtn) refreshBtn.disabled = true;

    try {
      const data = await apiRequest('/api/v1/api-keys');
      setApiKeysForbidden(false);
      state.apiKeys = Array.isArray(data?.items) ? data.items : [];
      renderApiKeysTable();
    } catch (err) {
      if (err.status === 403) {
        setApiKeysForbidden(true);
        state.apiKeys = [];
        renderApiKeysTable();
        return;
      }
      if (err.status !== 401 && showErrorToast) {
        showToast(`Gagal memuat API Key: ${err.message}`, 'error');
      }
      const tbody = el('apiKeysTableBody');
      if (tbody && err.status !== 401) {
        tbody.innerHTML = `<tr><td colspan="6" class="table-empty">Gagal memuat daftar API Key: ${escapeHtml(err.message)}</td></tr>`;
      }
    } finally {
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  function buildCurlSnippet(rawKey, tenantScope) {
    const baseUrl = window.location.origin;
    const bodyObj = {
      sessionId: 'sesi_demo_1',
      label: 'Sesi Demo',
      authMethod: 'qr',
    };
    if (tenantScope) {
      bodyObj.tenantId = tenantScope;
    }
    const bodyJson = JSON.stringify(bodyObj, null, 2);
    return [
      `curl -X POST "${baseUrl}/api/v1/sessions" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "X-Api-Key: ${rawKey}" \\`,
      `  -d '${bodyJson}'`,
    ].join('\n');
  }

  function showRevealedApiKey(created, fallbackMeta) {
    const rawKey = String(created?.apiKey || '');
    const name = created?.name || fallbackMeta.name || '-';
    const owner = created?.owner || fallbackMeta.owner || '—';
    const tenantScope = created?.tenantScope || fallbackMeta.tenantScope || '';
    const curlSnippet = buildCurlSnippet(rawKey, tenantScope);

    state.lastRevealedKey = rawKey;
    state.lastRevealedCurl = curlSnippet;

    el('apiKeyRevealIdle').classList.add('hidden');
    el('apiKeyRevealContent').classList.remove('hidden');
    el('revealStatusBadge').classList.remove('hidden');

    el('revealedRawKey').textContent = rawKey || '—';
    el('revealedKeyName').textContent = name;
    el('revealedKeyOwner').textContent = owner;
    el('revealedKeyScope').textContent = tenantScope || 'Semua Tenant (Multi-Session)';
    el('revealedCurlSnippet').textContent = curlSnippet;
  }

  async function handleApiKeyAction(action, id, isCurrentlyActive, name, triggerBtn) {
    if (!id) return;

    if (action === 'revoke') {
      const ok = window.confirm(
        `Cabut API Key "${name}"? Kunci ini akan langsung dinonaktifkan dan tidak bisa dipakai lagi.`,
      );
      if (!ok) return;
    }

    if (action === 'delete') {
      const ok = window.confirm(
        `Hapus permanen API Key "${name}" dari database? Tindakan ini tidak dapat dibatalkan.`,
      );
      if (!ok) return;
    }

    if (triggerBtn) triggerBtn.disabled = true;

    try {
      if (action === 'toggle') {
        await apiRequest(`/api/v1/api-keys/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive: !isCurrentlyActive }),
        });
        showToast(
          !isCurrentlyActive
            ? `API Key "${name}" berhasil diaktifkan.`
            : `API Key "${name}" berhasil dinonaktifkan.`,
          'success',
        );
      } else if (action === 'revoke') {
        await apiRequest(`/api/v1/api-keys/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        showToast(`API Key "${name}" berhasil dicabut.`, 'success');
      } else if (action === 'delete') {
        await apiRequest(`/api/v1/api-keys/${encodeURIComponent(id)}?permanent=true`, {
          method: 'DELETE',
        });
        showToast(`API Key "${name}" berhasil dihapus permanen.`, 'success');
      }
      await fetchApiKeys(true);
    } catch (err) {
      if (err.status === 403) {
        setApiKeysForbidden(true);
        renderApiKeysTable();
        showToast('Aksi memerlukan MASTER_API_KEY.', 'error');
      } else if (err.status !== 401) {
        showToast(`Aksi gagal: ${err.message}`, 'error');
      }
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
    }
  }

  // ---------- Event Bindings ----------

  function bindEvents() {
    // Tab switching (sidebar + mobile nav)
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    el('gotoAddSessionBtn').addEventListener('click', () => switchTab('add-session'));

    // Auto refresh toggle
    el('autoRefreshToggle').addEventListener('change', (ev) => {
      state.autoRefresh = Boolean(ev.target.checked);
      if (state.autoRefresh) {
        startAutoRefresh();
        showToast('Auto-refresh 5 detik diaktifkan.', 'info');
      } else {
        stopAutoRefresh();
        showToast('Auto-refresh dijeda.', 'info');
      }
    });

    // Manual refresh
    el('manualRefreshBtn').addEventListener('click', () => {
      void refreshAll(true);
    });

    // Password visibility toggle on login screen
    el('toggleLoginPasswordBtn').addEventListener('click', () => {
      const input = el('loginPassword');
      const eyeOpen = el('eyeIconOpen');
      const eyeClosed = el('eyeIconClosed');
      const isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      eyeOpen.classList.toggle('hidden', isHidden);
      eyeClosed.classList.toggle('hidden', !isHidden);
      el('toggleLoginPasswordBtn').setAttribute(
        'aria-label',
        isHidden ? 'Sembunyikan password' : 'Tampilkan password',
      );
    });

    // Login form submit
    el('loginForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const usernameInput = el('loginUsername');
      const passwordInput = el('loginPassword');
      const errorEl = el('loginError');
      const submitBtn = el('loginSubmitBtn');
      const username = usernameInput.value.trim();
      const password = passwordInput.value;

      if (!username || !password) {
        errorEl.textContent = 'Username dan password wajib diisi.';
        errorEl.classList.remove('hidden');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Memeriksa...';
      errorEl.classList.add('hidden');

      try {
        const data = await apiRequest(
          '/api/v1/auth/login',
          {
            method: 'POST',
            body: JSON.stringify({ username, password }),
          },
          { skipAuthModal: true },
        );
        state.authenticated = true;
        state.user = data?.user || { username, role: 'admin' };
        passwordInput.value = '';
        setApiKeysForbidden(false);
        showDashboardApp();
        showToast(`Selamat datang, ${state.user.username}!`, 'success');
        await refreshAll(true);
        startAutoRefresh();
      } catch (err) {
        errorEl.textContent = err.message || 'Username atau password salah.';
        errorEl.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Masuk';
      }
    });

    // Logout button
    el('logoutBtn').addEventListener('click', async () => {
      const btn = el('logoutBtn');
      btn.disabled = true;
      try {
        await apiRequest('/api/v1/auth/logout', { method: 'POST' }, { skipAuthModal: true });
      } catch {
        // Proceed with clearing client state even if logout request fails
      } finally {
        btn.disabled = false;
      }
      state.sessions = [];
      state.apiKeys = [];
      state.perSessionTotals = [];
      state.lastTrafficData = null;
      state.lastOverviewData = null;
      handleUnauthenticated('');
      showToast('Anda telah keluar dari dashboard.', 'info');
    });

    // Traffic chart controls
    document.querySelectorAll('[data-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const range = btn.dataset.range;
        if (range === state.trafficRange) return;
        state.trafficRange = range;
        document.querySelectorAll('[data-range]').forEach((b) => {
          b.classList.toggle('active', b.dataset.range === range);
        });
        void refreshTrafficOnly();
      });
    });

    document.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (mode === state.trafficMode) return;
        state.trafficMode = mode;
        document.querySelectorAll('[data-mode]').forEach((b) => {
          b.classList.toggle('active', b.dataset.mode === mode);
        });
        if (state.lastTrafficData) renderTrafficChart(state.lastTrafficData);
      });
    });

    el('trafficSessionFilter').addEventListener('change', (ev) => {
      state.trafficSessionId = ev.target.value;
      void refreshTrafficOnly();
    });

    // Sessions table filters & actions
    el('sessionSearchInput').addEventListener('input', () => renderSessionsTable());
    el('sessionStatusFilter').addEventListener('change', () => renderSessionsTable());

    el('sessionsTableBody').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-action]');
      if (!btn) return;
      void handleSessionAction(btn.dataset.action, btn.dataset.session, btn);
    });

    // QR Modal
    el('closeQrModalBtn').addEventListener('click', closeQrModal);
    el('qrModal').addEventListener('click', (ev) => {
      if (ev.target === el('qrModal')) closeQrModal();
    });

    el('copyModalPairingBtn').addEventListener('click', () => {
      if (state.qrModal.lastPairingCode) {
        void copyTextToClipboard(state.qrModal.lastPairingCode, 'Kode pairing berhasil disalin.');
      }
    });

    el('modalPairForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const sessionId = state.qrModal.sessionId;
      const phone = el('modalPairPhone').value.trim();
      const btn = el('modalPairBtn');
      if (!sessionId || !phone) return;

      btn.disabled = true;
      try {
        const res = await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}/pair`, {
          method: 'POST',
          body: JSON.stringify({ phoneNumber: phone }),
        });
        const code = String(res?.pairingCode || '');
        state.qrModal.lastPairingCode = code;
        state.qrModal.hadChallenge = true;
        el('qrModalPairingCode').textContent = formatPairingCode(code);
        el('qrModalPairingResult').classList.remove('hidden');
        showToast('Kode pairing 8 digit berhasil dibuat.', 'success');
      } catch (err) {
        if (err.status !== 401) {
          showToast(`Gagal meminta pairing code: ${err.message}`, 'error');
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Test Message Modal
    el('closeTestMsgModalBtn').addEventListener('click', closeTestMsgModal);
    el('cancelTestMsgBtn').addEventListener('click', closeTestMsgModal);
    el('testMsgModal').addEventListener('click', (ev) => {
      if (ev.target === el('testMsgModal')) closeTestMsgModal();
    });

    el('testMsgForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const sessionId = state.testMsgSessionId;
      const to = el('testMsgTo').value.trim();
      const text = el('testMsgText').value;
      const simulateTyping = Boolean(el('testMsgSimulateTyping')?.checked ?? true);
      const btn = el('sendTestMsgBtn');
      if (!sessionId || !to || !text) return;

      btn.disabled = true;
      try {
        const res = await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages/text`, {
          method: 'POST',
          body: JSON.stringify({ to, text, async: true, simulateTyping }),
        });
        closeTestMsgModal();
        if (res?.queued || res?.status === 'QUEUED') {
          showToast(`Sedang mengirimkan pesan ke ${to} di background...`, 'info');
          watchQueuedMessage(sessionId, res.messageId, to);
        } else {
          showToast(`Pesan ke ${to} berhasil dikirim.`, 'success');
        }
        void refreshAll(false);
      } catch (err) {
        if (err.status !== 401) {
          showToast(`Gagal mengirim pesan: ${err.message}`, 'error');
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Add Session Form
    el('randomizeSessionIdBtn').addEventListener('click', () => {
      el('newSessionId').value = randomSessionId();
      el('newSessionIdError').classList.add('hidden');
    });

    document.querySelectorAll('input[name="authMethod"]').forEach((radio) => {
      radio.addEventListener('change', (ev) => {
        updateAuthMethodUi(ev.target.value);
      });
    });

    el('copyLivePairingBtn').addEventListener('click', () => {
      if (state.liveConnect.lastPairingCode) {
        void copyTextToClipboard(
          state.liveConnect.lastPairingCode,
          'Kode pairing berhasil disalin.',
        );
      }
    });

    el('viewSessionsListBtn').addEventListener('click', () => {
      switchTab('sessions');
      void refreshAll(false);
    });

    el('addAnotherSessionBtn').addEventListener('click', () => {
      resetAddSessionView();
      el('newSessionId').focus();
    });

    el('createSessionForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();

      const sessionId = el('newSessionId').value.trim();
      const label = el('newSessionLabel').value.trim();
      const tenantId = el('newTenantId').value.trim();
      const authMethod =
        document.querySelector('input[name="authMethod"]:checked')?.value || 'qr';
      const phoneNumber = el('newPhoneNumber').value.trim();
      const webhookUrl = el('newWebhookUrl').value.trim();
      const webhookSecret = el('newWebhookSecret').value;
      const autoReconnect = el('newAutoReconnect').checked;

      const idErr = el('newSessionIdError');
      const phoneErr = el('newPhoneNumberError');
      idErr.classList.add('hidden');
      phoneErr.classList.add('hidden');

      let valid = true;
      if (!SESSION_ID_RE.test(sessionId)) {
        idErr.textContent =
          'Session ID harus 3–100 karakter dan hanya boleh huruf, angka, _ atau -.';
        idErr.classList.remove('hidden');
        valid = false;
      }

      if (authMethod === 'pairing_code' && phoneNumber.length < 6) {
        phoneErr.textContent = 'Nomor WhatsApp wajib diisi untuk metode Pairing Code.';
        phoneErr.classList.remove('hidden');
        valid = false;
      }

      if (!valid) return;

      const payload = {
        sessionId,
        authMethod,
        autoReconnect,
      };
      if (label) payload.label = label;
      if (tenantId) payload.tenantId = tenantId;
      if (authMethod === 'pairing_code' && phoneNumber) payload.phoneNumber = phoneNumber;
      if (webhookUrl) payload.webhookUrl = webhookUrl;
      if (webhookSecret) payload.webhookSecret = webhookSecret;

      const submitBtn = el('createSessionSubmitBtn');
      submitBtn.disabled = true;
      stopLiveConnectPoll();

      try {
        await apiRequest('/api/v1/sessions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });

        showToast(`Sesi "${sessionId}" berhasil dibuat. Menghubungkan...`, 'success');
        showLiveConnectActive(sessionId, authMethod);

        if (authMethod === 'pairing_code') {
          try {
            const pairRes = await apiRequest(
              `/api/v1/sessions/${encodeURIComponent(sessionId)}/pair`,
              {
                method: 'POST',
                body: JSON.stringify({ phoneNumber }),
              },
            );
            const code = String(pairRes?.pairingCode || '');
            state.liveConnect.lastPairingCode = code;
            state.liveConnect.hadChallenge = true;
            el('livePairingCode').textContent = formatPairingCode(code);
            el('liveConnectHint').textContent =
              'Masukkan kode 8 digit ini di WhatsApp Anda untuk menyelesaikan penautan.';
          } catch (pairErr) {
            el('livePairingCode').textContent = 'GAGAL';
            el('liveConnectHint').textContent = `Gagal meminta kode pairing: ${pairErr.message}`;
            showToast(`Gagal meminta kode pairing: ${pairErr.message}`, 'error');
          }
        }

        void pollLiveConnect();
        state.liveConnect.timer = window.setInterval(() => void pollLiveConnect(), QR_POLL_MS);
        void refreshAll(false);
      } catch (err) {
        if (err.status !== 401) {
          showToast(`Gagal membuat sesi: ${err.message}`, 'error');
        }
      } finally {
        submitBtn.disabled = false;
      }
    });

    // API Keys tab
    const optimizeRamBtn = el('optimizeRamBtn');
    if (optimizeRamBtn) {
      optimizeRamBtn.addEventListener('click', async () => {
        if (optimizeRamBtn.disabled) return;
        const originalText = optimizeRamBtn.textContent;
        optimizeRamBtn.disabled = true;
        optimizeRamBtn.textContent = 'Mengoptimalkan...';

        try {
          const res = await apiRequest('/api/v1/dashboard/gc', {
            method: 'POST',
          });
          const beforeMb = safeNumber(res?.beforeRssMb);
          const afterMb = safeNumber(res?.afterRssMb);
          const freedMb = safeNumber(res?.freedMb);
          const flushedCaches = safeNumber(res?.flushedCaches);
          showToast(
            `Optimasi selesai: ${beforeMb.toFixed(1)} MB → ${afterMb.toFixed(1)} MB (hemat ${freedMb.toFixed(1)} MB, ${flushedCaches} cache dibersihkan).`,
            'success',
          );
          void refreshAll(false);
        } catch (err) {
          if (err.status !== 401) {
            showToast(`Gagal mengoptimalkan RAM: ${err.message}`, 'error');
          }
        } finally {
          optimizeRamBtn.disabled = false;
          optimizeRamBtn.textContent = originalText;
        }
      });
    }

    el('refreshApiKeysBtn').addEventListener('click', () => {
      void fetchApiKeys(true);
    });

    el('copyRevealedKeyBtn').addEventListener('click', () => {
      if (state.lastRevealedKey) {
        void copyTextToClipboard(state.lastRevealedKey, 'API Key berhasil disalin.');
      }
    });

    el('copyRevealedCurlBtn').addEventListener('click', () => {
      if (state.lastRevealedCurl) {
        void copyTextToClipboard(state.lastRevealedCurl, 'Contoh cURL berhasil disalin.');
      }
    });

    el('apiKeysTableBody').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-key-action]');
      if (!btn) return;
      void handleApiKeyAction(
        btn.dataset.keyAction,
        btn.dataset.keyId,
        btn.dataset.keyActive === '1',
        btn.dataset.keyName || '',
        btn,
      );
    });

    el('createApiKeyForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const nameInput = el('newApiKeyName');
      const ownerInput = el('newApiKeyOwner');
      const descInput = el('newApiKeyDescription');
      const scopeInput = el('newApiKeyTenantScope');
      const nameErr = el('newApiKeyNameError');
      const submitBtn = el('createApiKeySubmitBtn');

      const name = nameInput.value.trim();
      const owner = ownerInput.value.trim();
      const description = descInput.value.trim();
      const tenantScope = scopeInput.value.trim();

      nameErr.classList.add('hidden');
      if (name.length < 2 || name.length > 100) {
        nameErr.textContent = 'Nama API Key wajib diisi (2–100 karakter).';
        nameErr.classList.remove('hidden');
        nameInput.focus();
        return;
      }

      const payload = { name };
      if (owner) payload.owner = owner;
      if (description) payload.description = description;
      if (tenantScope) payload.tenantScope = tenantScope;

      submitBtn.disabled = true;
      try {
        const created = await apiRequest('/api/v1/api-keys', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setApiKeysForbidden(false);
        showRevealedApiKey(created, { name, owner, tenantScope });
        el('createApiKeyForm').reset();
        showToast(`API Key "${name}" berhasil dibuat. Salin segera!`, 'success');
        await fetchApiKeys(false);
      } catch (err) {
        if (err.status === 403) {
          setApiKeysForbidden(true);
          renderApiKeysTable();
          showToast('Manajemen API Key memerlukan MASTER_API_KEY.', 'error');
        } else if (err.status !== 401) {
          showToast(`Gagal membuat API Key: ${err.message}`, 'error');
        }
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Keyboard Escape to close modals
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if (!el('qrModal').classList.contains('hidden')) closeQrModal();
      if (!el('testMsgModal').classList.contains('hidden')) closeTestMsgModal();
    });
  }

  // ---------- Init ----------

  async function init() {
    el('newSessionId').value = randomSessionId();
    bindEvents();

    try {
      const me = await apiRequest('/api/v1/auth/me', {}, { skipAuthModal: true });
      state.authenticated = true;
      state.user = me?.user || null;
      showDashboardApp();
      void refreshAll(true);
      startAutoRefresh();
    } catch {
      handleUnauthenticated('');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
