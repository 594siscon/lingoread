// LingoRead Storage & Cross-Device Synchronization Engine
// Combines: IndexedDB Offline Store + LAN Server Real-time Sync (/api/sync) + GitHub Gist 4G/5G Cloud Sync

window.StorageSync = (function () {
  const DB_NAME = 'LingoReadSyncDB';
  const STORE_NAME = 'kv';
  const STATE_KEY = 'app_state_v1';
  const LOCAL_META_KEY = 'lingoread_device_meta_v1';

  let dbInstance = null;
  let syncTimer = null;
  let isSyncing = false;
  let lanServerAvailable = false;
  let lanInfo = null;
  let statusListeners = [];
  let remoteProgressListeners = [];

  const isMobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

  function loadDeviceMeta() {
    try {
      const raw = localStorage.getItem(LOCAL_META_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.deviceId) return parsed;
      }
    } catch (e) {}
    const fresh = {
      deviceId: 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      deviceName: isMobileDevice ? '手機端' : '電腦端',
      gistToken: '',
      gistId: '',
      localOnlyApiKey: ''
    };
    saveDeviceMeta(fresh);
    return fresh;
  }

  function saveDeviceMeta(meta) {
    try {
      localStorage.setItem(LOCAL_META_KEY, JSON.stringify(meta));
    } catch (e) {}
  }

  let deviceMeta = loadDeviceMeta();

  function createDefaultState() {
    const booksMap = {};
    if (Array.isArray(window.SAMPLE_BOOKS)) {
      for (const b of window.SAMPLE_BOOKS) {
        booksMap[b.id] = JSON.parse(JSON.stringify(b));
      }
    }
    return {
      version: 1,
      updatedAt: Date.now(),
      books: booksMap,
      progress: {},
      translations: {},
      vocab: {},
      settings: {
        profile: {
          targetLang: '繁體中文',
          aiPreset: 'free_builtin',
          aiBaseUrl: '',
          aiApiKey: '',
          aiModel: 'mymemory-free',
          syncApiKey: true,
          theme: 'sepia',
          fontFamily: 'serif',
          fontSize: 19,
          lineHeight: 1.8,
          updatedAt: 1735689600000
        }
      }
    };
  }

  let state = createDefaultState();

  function openDb() {
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = (e) => {
        dbInstance = e.target.result;
        resolve(dbInstance);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function loadLocalState() {
    try {
      const db = await openDb();
      const loaded = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const r = store.get(STATE_KEY);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      if (loaded && loaded.books) {
        state = Object.assign(createDefaultState(), loaded);
      }
    } catch (e) {
      try {
        const fallback = localStorage.getItem(STATE_KEY);
        if (fallback) state = Object.assign(createDefaultState(), JSON.parse(fallback));
      } catch (_) {}
    }

    // Restore non-synced API key if user opted out of API key sync
    const prof = getSettings();
    if (!prof.syncApiKey && deviceMeta.localOnlyApiKey) {
      prof.aiApiKey = deviceMeta.localOnlyApiKey;
    }
    return state;
  }

  async function persistLocalState() {
    state.updatedAt = Date.now();
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const r = store.put(state, STATE_KEY);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
      });
    } catch (e) {
      try {
        localStorage.setItem(STATE_KEY, JSON.stringify(state));
      } catch (_) {}
    }
  }

  // Merge remote collection into local state using per-item updatedAt timestamps
  function mergeRemoteIntoLocal(remote) {
    if (!remote || typeof remote !== 'object') return false;
    let changed = false;
    const collections = ['books', 'progress', 'translations', 'vocab', 'settings'];

    for (const col of collections) {
      const remCol = remote[col];
      if (!remCol || typeof remCol !== 'object') continue;
      if (!state[col]) state[col] = {};

      for (const [k, remItem] of Object.entries(remCol)) {
        if (!remItem || typeof remItem !== 'object') continue;
        const locItem = state[col][k];
        const remTs = Number(remItem.updatedAt || 0);
        const locTs = locItem ? Number(locItem.updatedAt || 0) : -1;

        if (!locItem || remTs > locTs) {
          if (col === 'books' && locItem && locItem.chapters && !remItem.chapters) {
            remItem.chapters = locItem.chapters;
          }
          if (col === 'settings' && k === 'profile') {
            if (!remItem.syncApiKey && deviceMeta.localOnlyApiKey) {
              remItem.aiApiKey = deviceMeta.localOnlyApiKey;
            }
          }
          if (col === 'progress' && remItem.deviceId && remItem.deviceId !== deviceMeta.deviceId) {
            // Notify UI that another device (e.g. phone or PC) has newer reading progress
            const hasDiff =
              !locItem ||
              locItem.chapterIndex !== remItem.chapterIndex ||
              Math.abs((locItem.scrollPercent || 0) - (remItem.scrollPercent || 0)) >= 3;
            state[col][k] = JSON.parse(JSON.stringify(remItem));
            changed = true;
            if (hasDiff) {
              notifyRemoteProgress(remItem);
            }
            continue;
          }

          state[col][k] = JSON.parse(JSON.stringify(remItem));
          changed = true;
        }
      }
    }
    return changed;
  }

  function buildOutgoingPayload(stripChaptersForGistIfHuge = false) {
    const copy = JSON.parse(JSON.stringify(state));
    if (copy.settings && copy.settings.profile && !copy.settings.profile.syncApiKey) {
      copy.settings.profile.aiApiKey = '';
    }
    if (stripChaptersForGistIfHuge) {
      const approxSize = JSON.stringify(copy).length;
      // GitHub Gist single file handles up to several MB easily, cap huge >8MB blobs gracefully
      if (approxSize > 8 * 1024 * 1024) {
        for (const b of Object.values(copy.books)) {
          if (b && b.chapters && JSON.stringify(b.chapters).length > 1500000) {
            delete b.chapters;
          }
        }
      }
    }
    return copy;
  }

  async function probeLanServer() {
    try {
      const res = await fetch('/api/info', { cache: 'no-store' });
      if (!res.ok) throw new Error('No LAN API');
      const data = await res.json();
      if (data && data.ok) {
        lanServerAvailable = true;
        lanInfo = data;
        return data;
      }
    } catch (e) {
      lanServerAvailable = false;
    }
    return null;
  }

  async function syncWithLanServer() {
    const payload = buildOutgoingPayload(false);
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('區網伺服器同步失敗');
    const mergedServerState = await res.json();
    lanServerAvailable = true;
    const updated = mergeRemoteIntoLocal(mergedServerState);
    if (updated) await persistLocalState();
    return updated;
  }

  async function syncWithGitHubGist() {
    const token = (deviceMeta.gistToken || '').trim();
    if (!token) return false;

    const headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    };

    let gistId = (deviceMeta.gistId || '').trim();
    let changedLocal = false;

    if (gistId) {
      const getRes = await fetch(`https://api.github.com/gists/${gistId}`, { headers });
      if (!getRes.ok) throw new Error(`讀取 GitHub Gist 失敗 (${getRes.status})`);
      const gistData = await getRes.json();
      const fileObj = gistData.files && gistData.files['lingoread-sync.json'];
      if (fileObj && fileObj.content) {
        try {
          const remoteState = JSON.parse(fileObj.content);
          changedLocal = mergeRemoteIntoLocal(remoteState);
        } catch (_) {}
      }

      const outgoing = buildOutgoingPayload(true);
      const patchRes = await fetch(`https://api.github.com/gists/${gistId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          description: 'LingoRead Cross-Device Reader Sync Data',
          files: {
            'lingoread-sync.json': {
              content: JSON.stringify(outgoing)
            }
          }
        })
      });
      if (!patchRes.ok) throw new Error(`更新 GitHub Gist 失敗 (${patchRes.status})`);
    } else {
      const outgoing = buildOutgoingPayload(true);
      const createRes = await fetch('https://api.github.com/gists', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          description: 'LingoRead Cross-Device Reader Sync Data',
          public: false,
          files: {
            'lingoread-sync.json': {
              content: JSON.stringify(outgoing)
            }
          }
        })
      });
      if (!createRes.ok) throw new Error(`建立私密 Gist 失敗 (${createRes.status})，請確認 Token 具備 gist 權限`);
      const created = await createRes.json();
      deviceMeta.gistId = created.id;
      saveDeviceMeta(deviceMeta);
    }

    if (changedLocal) await persistLocalState();
    return changedLocal;
  }

  async function syncNow() {
    if (isSyncing) return false;
    isSyncing = true;
    emitStatus('syncing', '同步中...');

    let anyLocalUpdate = false;
    let syncedChannel = '';

    try {
      // Channel 1: Local Wi-Fi Sync Server
      try {
        const lanChanged = await syncWithLanServer();
        if (lanChanged) anyLocalUpdate = true;
        syncedChannel = 'Wi-Fi 已同步';
      } catch (e) {
        lanServerAvailable = false;
      }

      // Channel 2: GitHub Gist Cloud Sync (if configured)
      if (deviceMeta.gistToken && deviceMeta.gistToken.trim()) {
        const gistChanged = await syncWithGitHubGist();
        if (gistChanged) anyLocalUpdate = true;
        syncedChannel = syncedChannel ? 'Wi-Fi + 雲端已同步' : '雲端已同步';
      }

      if (syncedChannel) {
        emitStatus('online', syncedChannel);
      } else {
        emitStatus('offline', '離線本機儲存');
      }
    } catch (err) {
      emitStatus('offline', '同步錯誤: ' + err.message);
      throw err;
    } finally {
      isSyncing = false;
    }

    return anyLocalUpdate;
  }

  function scheduleSync(delayMs = 1400) {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncNow().catch(() => {});
    }, delayMs);
  }

  function emitStatus(stateCode, label) {
    for (const fn of statusListeners) {
      try { fn({ stateCode, label, lanServerAvailable, lanInfo }); } catch (_) {}
    }
  }

  function notifyRemoteProgress(prog) {
    const book = state.books[prog.bookId];
    if (!book || book.deleted) return;
    for (const fn of remoteProgressListeners) {
      try { fn(prog, book); } catch (_) {}
    }
  }

  // Public State Operations
  function getBooks() {
    return Object.values(state.books)
      .filter((b) => b && !b.deleted)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function getBook(bookId) {
    const b = state.books[bookId];
    return b && !b.deleted ? b : null;
  }

  async function saveBook(book) {
    book.updatedAt = Date.now();
    state.books[book.id] = book;
    await persistLocalState();
    scheduleSync(600);
  }

  async function deleteBook(bookId) {
    state.books[bookId] = { id: bookId, deleted: true, updatedAt: Date.now() };
    await persistLocalState();
    scheduleSync(600);
  }

  function getProgress(bookId) {
    return state.progress[bookId] || {
      bookId,
      chapterIndex: 0,
      scrollPercent: 0,
      deviceName: deviceMeta.deviceName,
      deviceId: deviceMeta.deviceId,
      updatedAt: 0
    };
  }

  async function saveProgress(bookId, chapterIndex, scrollPercent) {
    state.progress[bookId] = {
      bookId,
      chapterIndex,
      scrollPercent: Math.round(scrollPercent * 10) / 10,
      deviceName: deviceMeta.deviceName,
      deviceId: deviceMeta.deviceId,
      updatedAt: Date.now()
    };
    if (state.books[bookId] && !state.books[bookId].deleted) {
      state.books[bookId].lastReadAt = Date.now();
    }
    await persistLocalState();
    scheduleSync(1600);
  }

  function makeTransKey(bookId, chapterIndex, paraIndex, targetLang) {
    return `${bookId}::${chapterIndex}::${paraIndex}::${targetLang}`;
  }

  function getCachedTranslation(bookId, chapterIndex, paraIndex, targetLang) {
    const k = makeTransKey(bookId, chapterIndex, paraIndex, targetLang);
    return state.translations[k] || null;
  }

  async function saveCachedTranslation(bookId, chapterIndex, paraIndex, targetLang, text, engine) {
    const k = makeTransKey(bookId, chapterIndex, paraIndex, targetLang);
    state.translations[k] = {
      key: k,
      text,
      engine,
      updatedAt: Date.now()
    };
    await persistLocalState();
    scheduleSync(2000);
  }

  function getVocabList() {
    return Object.values(state.vocab)
      .filter((v) => v && !v.deleted)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async function addVocabItem({ word, meaning, context, bookTitle, language }) {
    const cleanWord = word.trim();
    // Deduplicate by lowercase word if already saved
    let existingId = null;
    for (const v of Object.values(state.vocab)) {
      if (v && !v.deleted && v.word.toLowerCase() === cleanWord.toLowerCase()) {
        existingId = v.id;
        break;
      }
    }
    const now = Date.now();
    const id = existingId || ('voc-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 6));
    state.vocab[id] = {
      id,
      word: cleanWord,
      meaning,
      context: context || '',
      bookTitle: bookTitle || '',
      language: language || 'en',
      createdAt: now,
      updatedAt: now
    };
    await persistLocalState();
    scheduleSync(800);
    return state.vocab[id];
  }

  async function deleteVocabItem(vocabId) {
    state.vocab[vocabId] = { id: vocabId, deleted: true, updatedAt: Date.now() };
    await persistLocalState();
    scheduleSync(800);
  }

  function getSettings() {
    if (!state.settings || !state.settings.profile) {
      state.settings = createDefaultState().settings;
    }
    return state.settings.profile;
  }

  async function updateSettings(patch) {
    const current = getSettings();
    Object.assign(current, patch, { updatedAt: Date.now() });
    if (!current.syncApiKey) {
      deviceMeta.localOnlyApiKey = current.aiApiKey || '';
      saveDeviceMeta(deviceMeta);
    }
    await persistLocalState();
    scheduleSync(800);
    return current;
  }

  function getDeviceMeta() {
    return Object.assign({}, deviceMeta);
  }

  function updateDeviceMeta(patch) {
    Object.assign(deviceMeta, patch);
    saveDeviceMeta(deviceMeta);
  }

  function exportFullStateJson() {
    return JSON.stringify(buildOutgoingPayload(false), null, 2);
  }

  async function importFullStateJson(jsonStr) {
    const parsed = JSON.parse(jsonStr);
    mergeRemoteIntoLocal(parsed);
    await persistLocalState();
    scheduleSync(500);
  }

  async function init() {
    await loadLocalState();
    await probeLanServer();
    syncNow().catch(() => {});

    // Auto periodic sync & tab wakeup sync for seamless PC <-> Phone handoff
    setInterval(() => {
      if (!document.hidden && (lanServerAvailable || (deviceMeta.gistToken && deviceMeta.gistToken.trim()))) {
        syncNow().catch(() => {});
      }
    }, 15000);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        syncNow().catch(() => {});
      }
    });
  }

  return {
    init,
    syncNow,
    probeLanServer,
    getLanInfo: () => lanInfo,
    onStatusChange: (fn) => statusListeners.push(fn),
    onRemoteProgress: (fn) => remoteProgressListeners.push(fn),
    getBooks,
    getBook,
    saveBook,
    deleteBook,
    getProgress,
    saveProgress,
    getCachedTranslation,
    saveCachedTranslation,
    getVocabList,
    addVocabItem,
    deleteVocabItem,
    getSettings,
    updateSettings,
    getDeviceMeta,
    updateDeviceMeta,
    exportFullStateJson,
    importFullStateJson
  };
})();
