// LingoRead Storage & Cross-Device Synchronization Engine (v5 Firebase Real-Time Edition)
// Primary Cloud Sync: Firebase Realtime Database (WebSocket real-time PC <-> Phone sync over 4G/5G/Wi-Fi)
// Also supports: Local Wi-Fi ReaderServer.exe & JSON Backup

window.StorageSync = (function () {
  const DB_NAME = 'LingoReadSyncDB';
  const STORE_NAME = 'kv';
  const STATE_KEY = 'app_state_v1';
  const LOCAL_META_KEY = 'lingoread_device_meta_v1';

  let dbInstance = null;
  let syncTimer = null;
  let isSyncing = false;
  let lanServerAvailable = false;
  let firebaseOnline = false;
  let lanInfo = null;
  let statusListeners = [];
  let remoteProgressListeners = [];
  let remoteDataChangeListeners = [];
  const pendingBookDownloads = new Set();

  const isMobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

  function loadDeviceMeta() {
    try {
      const raw = localStorage.getItem(LOCAL_META_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.deviceId) {
          return Object.assign({
            fbDatabaseUrl: '',
            fbApiKey: '',
            fbProjectId: '',
            fbRoomPasscode: 'macau-reader',
            gistToken: '',
            gistId: '',
            localOnlyApiKey: ''
          }, parsed);
        }
      }
    } catch (e) {}
    const fresh = {
      deviceId: 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      deviceName: isMobileDevice ? '手機端' : '電腦端',
      fbDatabaseUrl: '',
      fbApiKey: '',
      fbProjectId: '',
      fbRoomPasscode: 'macau-reader',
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
          lineHeight: 1.85,
          pageWidth: '780px',
          textAlign: 'justify',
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

  function mergeRemoteIntoLocal(remote) {
    if (!remote || typeof remote !== 'object') return false;
    let changed = false;
    const collections = ['books', 'progress', 'translations', 'vocab', 'settings'];

    for (const col of collections) {
      const remCol = remote[col];
      if (!remCol || typeof remCol !== 'object') continue;
      if (!state[col]) state[col] = {};

      for (const [rawKey, remItem] of Object.entries(remCol)) {
        if (!remItem || typeof remItem !== 'object') continue;
        // Resolve canonical key (important for Firebase sanitized keys)
        const k =
          col === 'translations' && remItem.key ? remItem.key :
          col === 'progress' && remItem.bookId ? remItem.bookId :
          (col === 'books' || col === 'vocab') && remItem.id ? remItem.id :
          rawKey;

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

  // Handle real-time push events from Firebase WebSocket listeners
  async function handleFirebaseRealtimeEvent(collectionName, val) {
    if (!val || typeof val !== 'object') return;

    if (collectionName === 'books_meta') {
      let metaChanged = false;
      for (const meta of Object.values(val)) {
        if (!meta || !meta.id) continue;
        const locBook = state.books[meta.id];
        const remTs = Number(meta.updatedAt || 0);
        const locTs = locBook ? Number(locBook.updatedAt || 0) : -1;

        if (meta.deleted && (!locBook || !locBook.deleted)) {
          state.books[meta.id] = { id: meta.id, deleted: true, updatedAt: remTs };
          metaChanged = true;
        } else if (!meta.deleted && (!locBook || !locBook.chapters || remTs > locTs)) {
          if (!pendingBookDownloads.has(meta.id)) {
            pendingBookDownloads.add(meta.id);
            FirebaseSyncAdapter.fetchBookChapters(meta.id)
              .then(async (chapters) => {
                if (chapters) {
                  state.books[meta.id] = Object.assign({}, meta, { chapters });
                  await persistLocalState();
                  notifyRemoteDataChanged('books');
                }
              })
              .finally(() => pendingBookDownloads.delete(meta.id));
          }
        }
      }
      if (metaChanged) {
        await persistLocalState();
        notifyRemoteDataChanged('books');
      }
      return;
    }

    const patch = {};
    patch[collectionName] = val;
    const updated = mergeRemoteIntoLocal(patch);
    if (updated) {
      await persistLocalState();
      notifyRemoteDataChanged(collectionName);
    }
  }

  function hasFirebaseConfigured() {
    return Boolean(deviceMeta.fbDatabaseUrl && deviceMeta.fbDatabaseUrl.trim());
  }

  async function initFirebaseConnection() {
    if (!hasFirebaseConfigured() || !window.FirebaseSyncAdapter) {
      firebaseOnline = false;
      if (window.FirebaseSyncAdapter) window.FirebaseSyncAdapter.disconnect();
      return false;
    }

    await FirebaseSyncAdapter.connect(
      {
        databaseURL: deviceMeta.fbDatabaseUrl,
        apiKey: deviceMeta.fbApiKey,
        projectId: deviceMeta.fbProjectId,
        roomPasscode: deviceMeta.fbRoomPasscode || 'macau-reader'
      },
      {
        onRemoteChange: handleFirebaseRealtimeEvent,
        onConnectionState: (isOnline) => {
          firebaseOnline = isOnline;
          refreshStatusBadge();
        }
      }
    );
    return true;
  }

  function refreshStatusBadge() {
    if (firebaseOnline) {
      emitStatus('online', 'Firebase 即時同步中');
    } else if (hasFirebaseConfigured()) {
      emitStatus('syncing', 'Firebase 連線中...');
    } else if (lanServerAvailable) {
      emitStatus('online', 'Wi-Fi 區網已同步');
    } else {
      emitStatus('offline', '點此設定 Firebase 同步');
    }
  }

  function buildOutgoingPayload() {
    const copy = JSON.parse(JSON.stringify(state));
    if (copy.settings && copy.settings.profile && !copy.settings.profile.syncApiKey) {
      copy.settings.profile.aiApiKey = '';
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
    const payload = buildOutgoingPayload();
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

  async function syncNow() {
    if (isSyncing) return false;
    isSyncing = true;
    emitStatus('syncing', '同步中...');

    let anyLocalUpdate = false;

    try {
      // Primary: Firebase Realtime Database Bidirectional Reconciliation
      if (hasFirebaseConfigured() && window.FirebaseSyncAdapter) {
        await initFirebaseConnection();
        await FirebaseSyncAdapter.reconcileAll(state, async (remoteData) => {
          const changed = mergeRemoteIntoLocal(remoteData);
          if (changed) {
            anyLocalUpdate = true;
            await persistLocalState();
          }
        });
        firebaseOnline = true;
      }

      // Secondary: Local Wi-Fi Sync Server (if running on localhost/LAN)
      try {
        const lanChanged = await syncWithLanServer();
        if (lanChanged) anyLocalUpdate = true;
      } catch (_) {
        lanServerAvailable = false;
      }

      refreshStatusBadge();
    } catch (err) {
      emitStatus('offline', 'Firebase 同步錯誤');
      throw err;
    } finally {
      isSyncing = false;
    }

    if (anyLocalUpdate) {
      notifyRemoteDataChanged('all');
    }
    return anyLocalUpdate;
  }

  function scheduleLanSync(delayMs = 1500) {
    if (!lanServerAvailable) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncWithLanServer().catch(() => {});
    }, delayMs);
  }

  function emitStatus(stateCode, label) {
    for (const fn of statusListeners) {
      try { fn({ stateCode, label, lanServerAvailable, firebaseOnline, lanInfo }); } catch (_) {}
    }
  }

  function notifyRemoteProgress(prog) {
    const book = state.books[prog.bookId];
    if (!book || book.deleted) return;
    for (const fn of remoteProgressListeners) {
      try { fn(prog, book); } catch (_) {}
    }
  }

  function notifyRemoteDataChanged(scope) {
    for (const fn of remoteDataChangeListeners) {
      try { fn(scope); } catch (_) {}
    }
  }

  // Public State Operations (Instant Incremental Push to Firebase!)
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
    if (hasFirebaseConfigured() && FirebaseSyncAdapter.isConfigured()) {
      FirebaseSyncAdapter.pushBook(book).catch(() => {});
    }
    scheduleLanSync(600);
  }

  async function deleteBook(bookId) {
    const tombstone = { id: bookId, deleted: true, updatedAt: Date.now() };
    state.books[bookId] = tombstone;
    await persistLocalState();
    if (hasFirebaseConfigured() && FirebaseSyncAdapter.isConfigured()) {
      FirebaseSyncAdapter.pushBook(tombstone).catch(() => {});
    }
    scheduleLanSync(600);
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
    const prog = {
      bookId,
      chapterIndex,
      scrollPercent: Math.round(scrollPercent * 10) / 10,
      deviceName: deviceMeta.deviceName,
      deviceId: deviceMeta.deviceId,
      updatedAt: Date.now()
    };
    state.progress[bookId] = prog;
    if (state.books[bookId] && !state.books[bookId].deleted) {
      state.books[bookId].lastReadAt = Date.now();
    }
    await persistLocalState();
    if (hasFirebaseConfigured() && FirebaseSyncAdapter.isConfigured()) {
      FirebaseSyncAdapter.pushProgress(prog).catch(() => {});
    }
    scheduleLanSync(1600);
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
    const item = {
      key: k,
      text,
      engine,
      updatedAt: Date.now()
    };
    state.translations[k] = item;
    await persistLocalState();
    if (hasFirebaseConfigured() && FirebaseSyncAdapter.isConfigured()) {
      FirebaseSyncAdapter.pushTranslation(item).catch(() => {});
    }
    scheduleLanSync(2000);
  }

  function getVocabList() {
    return Object.values(state.vocab)
      .filter((v) => v && !v.deleted)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async function addVocabItem({ word, meaning, context, bookTitle, language }) {
    const cleanWord = word.trim();
    let existingId = null;
    for (const v of Object.values(state.vocab)) {
      if (v && !v.deleted && v.word.toLowerCase() === cleanWord.toLowerCase()) {
        existingId = v.id;
        break;
      }
    }
    const now = Date.now();
    const id = existingId || ('voc-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 6));
    const item = {
      id,
      word: cleanWord,
      meaning,
      context: context || '',
      bookTitle: bookTitle || '',
      language: language || 'en',
      createdAt: now,
      updatedAt: now
    };
    state.vocab[id] = item;
    await persistLocalState();
    if (hasFirebaseConfigured() && FirebaseSyncAdapter.isConfigured()) {
      FirebaseSyncAdapter.pushVocabItem(item).catch(() => {});
    }
    scheduleLanSync(800);
    return item;
  }

  async function deleteVocabItem(vocabId) {
    const tombstone = { id: vocabId, deleted: true, updatedAt: Date.now() };
    state.vocab[vocabId] = tombstone;
    await persistLocalState();
    if (hasFirebaseConfigured() && FirebaseSyncAdapter.isConfigured()) {
      FirebaseSyncAdapter.pushVocabItem(tombstone).catch(() => {});
    }
    scheduleLanSync(800);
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
    if (hasFirebaseConfigured() && FirebaseSyncAdapter.isConfigured()) {
      FirebaseSyncAdapter.pushSettingsProfile(current, current.syncApiKey !== false).catch(() => {});
    }
    scheduleLanSync(800);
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
    return JSON.stringify(buildOutgoingPayload(), null, 2);
  }

  async function importFullStateJson(jsonStr) {
    const parsed = JSON.parse(jsonStr);
    mergeRemoteIntoLocal(parsed);
    await persistLocalState();
    syncNow().catch(() => {});
  }

  async function init() {
    // Check if opened via One-Scan Mobile Firebase Pairing QR Code (#f=...)
    if (window.location.hash && window.location.hash.includes('f=') && window.FirebaseSyncAdapter) {
      const paired = FirebaseSyncAdapter.parsePairingHash(window.location.hash);
      if (paired && paired.databaseURL) {
        updateDeviceMeta({
          fbDatabaseUrl: paired.databaseURL,
          fbApiKey: paired.apiKey || '',
          fbProjectId: paired.projectId || '',
          fbRoomPasscode: paired.roomPasscode || 'macau-reader'
        });
        window.__JUST_PAIRED_FIREBASE__ = true;
        try {
          history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (_) {}
      }
    }

    await loadLocalState();
    await probeLanServer();

    if (hasFirebaseConfigured()) {
      initFirebaseConnection()
        .then(() => syncNow())
        .catch(() => refreshStatusBadge());
    } else {
      syncNow().catch(() => refreshStatusBadge());
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && (hasFirebaseConfigured() || lanServerAvailable)) {
        syncNow().catch(() => {});
      }
    });
  }

  return {
    init,
    syncNow,
    probeLanServer,
    hasFirebaseConfigured,
    getLanInfo: () => lanInfo,
    onStatusChange: (fn) => statusListeners.push(fn),
    onRemoteProgress: (fn) => remoteProgressListeners.push(fn),
    onRemoteDataChange: (fn) => remoteDataChangeListeners.push(fn),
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
