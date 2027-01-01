(() => {
  'use strict';

  const DEFAULT_TYPES = [
    '機+酒', '機票', '旅館', '大餐', '食', '行', '樂', '住',
    '零食', '吉林', '門票', '衣', '其他', '代購', '酒', '醫藥', '禮', '保險'
  ];

  const PAYMENT_METHODS = ['刷卡円', '現金円', 'icoca', '現金NT', '刷卡NT'];

  const STORAGE_KEYS = {
    settings: 'jp_bk_settings_v1',
    types: 'jp_bk_types_v1',
  };

  // --- IndexedDB Wrapper ---
  const DB_NAME = 'jp_bookkeeping_db';
  const STORE_NAME = 'entries';

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbGetAll() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        items.sort((a, b) => b.createdAt - a.createdAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function dbPut(item) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbDelete(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // --- State ---
  let mediaStream = null;
  let pendingCaptureMethod = '現金円';
  let entriesCache = [];
  let toastTimer = null;

  // --- Helpers ---
  function todayMD() {
    const now = new Date();
    return `${now.getMonth() + 1}/${now.getDate()}`;
  }

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.settings) || '{}');
      return {
        geminiKey: saved.geminiKey || '',
        geminiModel: saved.geminiModel || 'gemini-3.5-flash-lite',
        gasUrl: saved.gasUrl || '',
        secretToken: saved.secretToken || '',
        autoOcr: saved.autoOcr !== false,
      };
    } catch {
      return { geminiKey: '', geminiModel: 'gemini-3.5-flash-lite', gasUrl: '', secretToken: '', autoOcr: true };
    }
  }

  function saveSettings(settings) {
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
  }

  function loadTypes() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.types) || 'null');
      return Array.isArray(saved) && saved.length ? saved : DEFAULT_TYPES;
    } catch {
      return DEFAULT_TYPES;
    }
  }

  function saveTypes(types) {
    if (Array.isArray(types) && types.length) {
      localStorage.setItem(STORAGE_KEYS.types, JSON.stringify(types));
    }
  }

  function showToast(msg, duration = 2400) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  function updateNetworkBadge() {
    const badge = document.getElementById('networkBadge');
    if (navigator.onLine) {
      badge.textContent = '連線中';
      badge.className = 'badge badge-online';
    } else {
      badge.textContent = '離線模式';
      badge.className = 'badge badge-offline';
    }
  }

  // --- Camera ---
  async function startCamera() {
    const video = document.getElementById('cameraVideo');
    const fallback = document.getElementById('cameraFallback');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fallback.classList.remove('hidden');
      return;
    }

    try {
      stopCamera();
      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      video.srcObject = mediaStream;
      fallback.classList.add('hidden');
    } catch (err) {
      console.warn('Camera start failed:', err);
      fallback.classList.remove('hidden');
    }
  }

  function stopCamera() {
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
  }

  function compressCanvas(source, maxDim = 1400, quality = 0.78) {
    const sw = source.videoWidth || source.naturalWidth || source.width;
    const sh = source.videoHeight || source.naturalHeight || source.height;
    let dw = sw;
    let dh = sh;

    if (sw > maxDim || sh > maxDim) {
      if (sw >= sh) {
        dw = maxDim;
        dh = Math.round((sh * maxDim) / sw);
      } else {
        dh = maxDim;
        dw = Math.round((sw * maxDim) / sh);
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0, dw, dh);
    return canvas.toDataURL('image/jpeg', quality);
  }

  function captureFromVideo() {
    const video = document.getElementById('cameraVideo');
    if (!mediaStream || !video.videoWidth) {
      return null;
    }
    const flash = document.getElementById('cameraFlash');
    flash.classList.add('flash');
    setTimeout(() => flash.classList.remove('flash'), 160);
    return compressCanvas(video);
  }

  function fileToCompressedDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => resolve(compressCanvas(img));
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  // --- Gemini OCR ---
  async function runGeminiOcr(entry) {
    const settings = loadSettings();
    if (!settings.geminiKey) {
      entry.status = 'pending';
      entry.errorMsg = '尚未設定 Gemini API Key';
      await dbPut(entry);
      await refreshReviewUI();
      return;
    }

    if (!navigator.onLine) {
      entry.status = 'pending';
      entry.errorMsg = '離線暫存，回旅館再辨識';
      await dbPut(entry);
      await refreshReviewUI();
      return;
    }

    entry.status = 'ocr';
    entry.errorMsg = '';
    await dbPut(entry);
    await refreshReviewUI();

    try {
      const types = loadTypes();
      const base64Data = entry.imageDataUrl.split(',')[1];
      const prompt = [
        '你是一個日本旅遊記帳助手。請解析這張收據或發票圖片（可能是日本收據或台灣發票），並嚴格輸出 JSON 物件（不要 markdown 區塊）。',
        'JSON 欄位定義如下：',
        '- "date": 收據上的日期，格式為 "M/D"（例如 "10/30"），若找不到請回傳空字串 ""',
        '- "total": 實際支付總金額（整數，日幣或台幣皆同），若找不到請回傳 ""',
        '- "taxRefund": 若為日本免稅/退稅收據且有明確退稅金額則填整數，否則回傳 ""',
        `- "type": 從以下清單中選最合適的一個分類：${types.join('、')}`,
        '- "content": 單行文字，用半形空格分隔，格式為「店名 品項1 價格 品項2 價格」。品項名稱請保留原文（日本收據保留日文、台灣收據保留中文，可精簡過長型號），不要換行。例如：「セブンイレブン おにぎり鮭 160 綾鷹 130」',
      ].join('\n');

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        settings.geminiModel || 'gemini-3.5-flash-lite'
      )}:generateContent?key=${encodeURIComponent(settings.geminiKey)}`;

      const requestBody = JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inline_data: { mime_type: 'image/jpeg', data: base64Data } },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      });

      let resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: requestBody,
      });

      // 遇到 Google 忙碌 (429 / 503) 自動等 2 秒重試一次
      if (resp.status === 429 || resp.status === 503) {
        await new Promise((r) => setTimeout(r, 2000));
        resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: requestBody,
        });
      }

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Gemini API 錯誤 (${resp.status}): ${errText.slice(0, 120)}`);
      }

      const data = await resp.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const parsed = JSON.parse(rawText);

      if (parsed.date) entry.date = String(parsed.date).trim();
      if (parsed.total !== '' && parsed.total !== null && parsed.total !== undefined) {
        entry.amount = Number(parsed.total) || '';
      }
      if (parsed.taxRefund !== '' && parsed.taxRefund !== null && parsed.taxRefund !== undefined) {
        entry.taxRefund = Number(parsed.taxRefund) || '';
      }
      if (parsed.type && types.includes(parsed.type)) {
        entry.type = parsed.type;
      }
      if (parsed.content) {
        entry.content = String(parsed.content).replace(/\s+/g, ' ').trim();
      }

      entry.status = 'ready';
      entry.errorMsg = '';
    } catch (err) {
      console.error('OCR error:', err);
      entry.status = 'error';
      entry.errorMsg = err.message || '辨識失敗';
    }

    await dbPut(entry);
    await refreshReviewUI();
  }

  async function addCapturedReceipt(imageDataUrl, paymentMethod) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      imageDataUrl,
      date: todayMD(),
      paymentMethod,
      amount: '',
      taxRefund: '',
      fee: '',
      type: '食',
      content: '',
      status: 'pending',
      errorMsg: '',
    };

    await dbPut(entry);
    await refreshReviewUI();

    const settings = loadSettings();
    if (settings.autoOcr && navigator.onLine && settings.geminiKey) {
      showToast(`已掃描 (${paymentMethod})，背景辨識中...`);
      runGeminiOcr(entry);
    } else if (!navigator.onLine) {
      showToast(`已離線暫存 (${paymentMethod})，回旅館再辨識`);
    } else {
      showToast(`已暫存 (${paymentMethod})，請至設定填寫 API Key`);
    }
  }

  // --- Google Apps Script Sync ---
  async function syncTypesFromGas() {
    const settings = loadSettings();
    if (!settings.gasUrl || !settings.secretToken) {
      showToast('請先填寫 Apps Script 網址與 Secret Token');
      return;
    }

    const btn = document.getElementById('testSyncTypesBtn');
    btn.disabled = true;
    btn.textContent = '連線測試中...';

    try {
      const url = `${settings.gasUrl}?token=${encodeURIComponent(settings.secretToken)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (!data.ok) {
        throw new Error(data.error || '連線失敗');
      }
      if (Array.isArray(data.types) && data.types.length > 0) {
        saveTypes(data.types);
        renderTypePreview();
        populateManualTypeSelect();
      }
      showToast(`連線成功！已同步 ${data.types.length} 個 Type (${data.sheetName})`);
    } catch (err) {
      showToast(`連線失敗：${err.message}`, 3500);
    } finally {
      btn.disabled = false;
      btn.textContent = '測試連線並同步 Type (O3:O20)';
    }
  }

  async function syncReadyEntriesToSheet() {
    const settings = loadSettings();
    if (!settings.gasUrl || !settings.secretToken) {
      showToast('請先到「設定」填寫 Apps Script 網址與 Token');
      return;
    }
    if (!navigator.onLine) {
      showToast('目前為離線狀態，請連上網路後再寫入');
      return;
    }

    const targets = entriesCache.filter((e) => e.status === 'ready');
    if (targets.length === 0) {
      showToast('沒有可寫入的項目');
      return;
    }

    const btn = document.getElementById('syncAllBtn');
    btn.disabled = true;
    btn.textContent = `寫入中 (${targets.length} 筆)...`;

    try {
      // 依照掃描時間由舊到新寫入
      const ordered = [...targets].sort((a, b) => a.createdAt - b.createdAt);
      const rows = ordered.map((e) => ({
        date: e.date,
        paymentMethod: e.paymentMethod,
        amount: e.amount,
        taxRefund: e.taxRefund,
        fee: e.fee,
        type: e.type,
        content: e.content,
      }));

      // 使用 text/plain 避免 GAS CORS preflight 問題
      const resp = await fetch(settings.gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          token: settings.secretToken,
          action: 'append',
          rows,
        }),
      });

      const data = await resp.json();
      if (!data.ok) {
        throw new Error(data.error || '寫入失敗');
      }

      for (const item of ordered) {
        item.status = 'synced';
        await dbPut(item);
      }

      await refreshReviewUI();
      showToast(`已成功寫入 ${data.insertedCount} 筆（第 ${data.startRow}～${data.endRow} 列）`, 3200);
    } catch (err) {
      showToast(`寫入失敗：${err.message}`, 3500);
    } finally {
      btn.disabled = false;
      updateSyncBar();
    }
  }

  // --- UI Rendering ---
  function statusLabel(status) {
    switch (status) {
      case 'pending': return { text: '待辨識', cls: 'status-pending' };
      case 'ocr': return { text: '辨識中...', cls: 'status-ocr' };
      case 'ready': return { text: '待寫入', cls: 'status-ready' };
      case 'error': return { text: '辨識失敗', cls: 'status-error' };
      case 'synced': return { text: '已寫入', cls: 'status-synced' };
      default: return { text: status, cls: 'status-pending' };
    }
  }

  function updateSyncBar() {
    const readyCount = entriesCache.filter((e) => e.status === 'ready').length;
    const unsyncedCount = entriesCache.filter((e) => e.status !== 'synced').length;

    const badge = document.getElementById('pendingBadge');
    if (unsyncedCount > 0) {
      badge.textContent = String(unsyncedCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const syncBar = document.getElementById('syncBar');
    const syncBtn = document.getElementById('syncAllBtn');
    if (readyCount > 0) {
      syncBar.classList.remove('hidden');
      syncBtn.innerHTML = `⬆️ 一鍵寫入 Google Sheet (<span id="syncCount">${readyCount}</span> 筆)`;
    } else {
      syncBar.classList.add('hidden');
    }
  }

  async function refreshReviewUI() {
    entriesCache = await dbGetAll();
    const listEl = document.getElementById('reviewList');
    const emptyEl = document.getElementById('reviewEmpty');
    const types = loadTypes();

    listEl.innerHTML = '';

    if (entriesCache.length === 0) {
      emptyEl.classList.remove('hidden');
      updateSyncBar();
      return;
    }

    emptyEl.classList.add('hidden');

    for (const entry of entriesCache) {
      const card = document.createElement('div');
      card.className = `entry-card ${entry.status === 'synced' ? 'synced' : ''}`;
      const st = statusLabel(entry.status);

      const typeOptions = types
        .map((t) => `<option value="${escapeHtml(t)}" ${entry.type === t ? 'selected' : ''}>${escapeHtml(t)}</option>`)
        .join('');

      const methodOptions = PAYMENT_METHODS
        .map((m) => `<option value="${m}" ${entry.paymentMethod === m ? 'selected' : ''}>${m}</option>`)
        .join('');

      card.innerHTML = `
        <div class="entry-header">
          <div class="entry-header-left">
            ${entry.imageDataUrl ? `<img class="entry-thumb" src="${entry.imageDataUrl}" alt="收據" />` : ''}
            <span class="status-pill ${st.cls}">${st.text}</span>
            ${entry.errorMsg ? `<small style="color:#f87171">${escapeHtml(entry.errorMsg)}</small>` : ''}
          </div>
          <button class="btn-danger-text" data-action="delete">刪除</button>
        </div>

        <div class="entry-grid-3">
          <label class="mini-field">
            <span>日期</span>
            <input type="text" data-field="date" value="${escapeHtml(entry.date || '')}" placeholder="10/30" />
          </label>
          <label class="mini-field">
            <span>支付方式</span>
            <select data-field="paymentMethod">${methodOptions}</select>
          </label>
          <label class="mini-field">
            <span>金額</span>
            <input type="number" inputmode="numeric" data-field="amount" value="${escapeHtml(entry.amount ?? '')}" placeholder="0" />
          </label>
        </div>

        <div class="entry-grid">
          <label class="mini-field">
            <span>Type (I 欄)</span>
            <select data-field="type">${typeOptions}</select>
          </label>
          <label class="mini-field">
            <span>退稅円 (G 欄)</span>
            <input type="number" inputmode="numeric" data-field="taxRefund" value="${escapeHtml(entry.taxRefund ?? '')}" placeholder="無則留空" />
          </label>
        </div>

        <label class="mini-field">
          <span>內容 (J 欄，空格分隔)</span>
          <textarea data-field="content" placeholder="店名 品項1 價格 品項2 價格">${escapeHtml(entry.content || '')}</textarea>
        </label>

        <div class="entry-footer">
          ${entry.imageDataUrl && entry.status !== 'synced' ? `<button class="btn btn-secondary btn-sm" data-action="reocr">🤖 重新辨識</button>` : ''}
          ${entry.status === 'pending' || entry.status === 'error' ? `<button class="btn btn-primary btn-sm" data-action="mark-ready">標記可寫入</button>` : ''}
        </div>
      `;

      // Bind thumbnail zoom
      const thumb = card.querySelector('.entry-thumb');
      if (thumb) {
        thumb.addEventListener('click', () => {
          document.getElementById('modalImage').src = entry.imageDataUrl;
          document.getElementById('imageModal').classList.remove('hidden');
        });
      }

      // Bind field edits
      card.querySelectorAll('[data-field]').forEach((input) => {
        input.addEventListener('change', async () => {
          const field = input.dataset.field;
          entry[field] = input.value;
          if (entry.status === 'pending' && entry.amount && entry.content) {
            entry.status = 'ready';
          }
          await dbPut(entry);
          updateSyncBar();
        });
      });

      // Bind actions
      card.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
        await dbDelete(entry.id);
        await refreshReviewUI();
      });

      card.querySelector('[data-action="reocr"]')?.addEventListener('click', () => {
        runGeminiOcr(entry);
      });

      card.querySelector('[data-action="mark-ready"]')?.addEventListener('click', async () => {
        entry.status = 'ready';
        entry.errorMsg = '';
        await dbPut(entry);
        await refreshReviewUI();
      });

      listEl.appendChild(card);
    }

    updateSyncBar();
  }

  function renderTypePreview() {
    const container = document.getElementById('typePreviewTags');
    const types = loadTypes();
    container.innerHTML = types.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('');
  }

  function populateManualTypeSelect() {
    const sel = document.getElementById('manualType');
    const types = loadTypes();
    sel.innerHTML = types
      .map((t) => `<option value="${escapeHtml(t)}" ${t === '食' ? 'selected' : ''}>${escapeHtml(t)}</option>`)
      .join('');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // --- Navigation ---
  function switchTab(tabName) {
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));

    document.getElementById(`tab-${tabName}`).classList.add('active');
    document.querySelector(`.nav-btn[data-tab="${tabName}"]`).classList.add('active');

    if (tabName === 'scan') {
      startCamera();
    } else {
      stopCamera();
      if (tabName === 'review') {
        refreshReviewUI();
      }
    }
  }

  // --- Init ---
  function init() {
    // Register Service Worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('SW register failed:', err));
    }

    // Network status
    updateNetworkBadge();
    window.addEventListener('online', updateNetworkBadge);
    window.addEventListener('offline', updateNetworkBadge);

    // Load settings into UI
    const settings = loadSettings();
    document.getElementById('settingGeminiKey').value = settings.geminiKey;
    document.getElementById('settingGeminiModel').value = settings.geminiModel;
    document.getElementById('settingGasUrl').value = settings.gasUrl;
    document.getElementById('settingSecretToken').value = settings.secretToken;
    document.getElementById('settingAutoOcr').checked = settings.autoOcr;
    renderTypePreview();
    populateManualTypeSelect();

    // Bottom nav
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Payment capture buttons
    document.querySelectorAll('.pay-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const method = btn.dataset.method;
        const dataUrl = captureFromVideo();
        if (dataUrl) {
          await addCapturedReceipt(dataUrl, method);
        } else {
          pendingCaptureMethod = method;
          document.getElementById('fileInput').click();
        }
      });
    });

    // Fallback camera & gallery pick
    document.getElementById('fallbackCaptureBtn').addEventListener('click', () => {
      pendingCaptureMethod = '現金円';
      document.getElementById('fileInput').click();
    });

    document.getElementById('pickFileBtn').addEventListener('click', () => {
      pendingCaptureMethod = '現金円';
      document.getElementById('galleryInput').click();
    });

    const handleFileSelect = async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const dataUrl = await fileToCompressedDataUrl(file);
      await addCapturedReceipt(dataUrl, pendingCaptureMethod);
    };

    document.getElementById('fileInput').addEventListener('change', handleFileSelect);
    document.getElementById('galleryInput').addEventListener('change', handleFileSelect);

    // Manual entry modal
    document.getElementById('manualEntryBtn').addEventListener('click', () => {
      document.getElementById('manualDate').value = todayMD();
      document.getElementById('manualAmount').value = '';
      document.getElementById('manualContent').value = '';
      document.getElementById('manualModal').classList.remove('hidden');
    });

    document.getElementById('manualCancelBtn').addEventListener('click', () => {
      document.getElementById('manualModal').classList.add('hidden');
    });

    document.getElementById('manualSaveBtn').addEventListener('click', async () => {
      const amount = document.getElementById('manualAmount').value;
      const content = document.getElementById('manualContent').value.trim();
      if (!amount && !content) {
        showToast('請至少輸入金額或內容');
        return;
      }
      const entry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: Date.now(),
        imageDataUrl: '',
        date: document.getElementById('manualDate').value.trim() || todayMD(),
        paymentMethod: document.getElementById('manualMethod').value,
        amount: amount ? Number(amount) : '',
        taxRefund: '',
        fee: '',
        type: document.getElementById('manualType').value,
        content,
        status: 'ready',
        errorMsg: '',
      };
      await dbPut(entry);
      document.getElementById('manualModal').classList.add('hidden');
      await refreshReviewUI();
      showToast('已加入待整理清單');
    });

    // Image zoom modal
    const closeImageModal = () => document.getElementById('imageModal').classList.add('hidden');
    document.getElementById('imageModalClose').addEventListener('click', closeImageModal);
    document.querySelector('#imageModal .modal-backdrop').addEventListener('click', closeImageModal);

    // Review toolbar
    document.getElementById('ocrAllBtn').addEventListener('click', async () => {
      const pending = entriesCache.filter((e) => (e.status === 'pending' || e.status === 'error') && e.imageDataUrl);
      if (pending.length === 0) {
        showToast('沒有待辨識的收據');
        return;
      }
      showToast(`開始辨識 ${pending.length} 張收據...`);
      for (const item of pending) {
        await runGeminiOcr(item);
      }
      showToast('批次辨識完成！');
    });

    document.getElementById('clearSyncedBtn').addEventListener('click', async () => {
      const synced = entriesCache.filter((e) => e.status === 'synced');
      if (synced.length === 0) {
        showToast('沒有已寫入的項目可清除');
        return;
      }
      for (const item of synced) {
        await dbDelete(item.id);
      }
      await refreshReviewUI();
      showToast(`已清除 ${synced.length} 筆已寫入紀錄`);
    });

    document.getElementById('syncAllBtn').addEventListener('click', syncReadyEntriesToSheet);

    // Settings buttons
    document.getElementById('saveSettingsBtn').addEventListener('click', () => {
      saveSettings({
        geminiKey: document.getElementById('settingGeminiKey').value.trim(),
        geminiModel: document.getElementById('settingGeminiModel').value.trim() || 'gemini-3.5-flash-lite',
        gasUrl: document.getElementById('settingGasUrl').value.trim(),
        secretToken: document.getElementById('settingSecretToken').value.trim(),
        autoOcr: document.getElementById('settingAutoOcr').checked,
      });
      showToast('設定已儲存！');
    });

    document.getElementById('testSyncTypesBtn').addEventListener('click', () => {
      document.getElementById('saveSettingsBtn').click();
      syncTypesFromGas();
    });

    // Restart camera when returning to app
    document.addEventListener('visibilitychange', () => {
      const scanActive = document.getElementById('tab-scan').classList.contains('active');
      if (document.visibilityState === 'visible' && scanActive) {
        startCamera();
      } else if (document.visibilityState === 'hidden') {
        stopCamera();
      }
    });

    // Initial load
    refreshReviewUI();
    startCamera();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
