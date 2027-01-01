// LingoRead Firebase Realtime Database Sync Adapter
// Real-time WebSocket two-way sync across Computer & Mobile (4G/5G/Wi-Fi)
// Optimized for large PDF/EPUB books: separates lightweight metadata/progress from heavy chapter JSON

window.FirebaseSyncAdapter = (function () {
  const FB_SDK_BASE = 'https://www.gstatic.com/firebasejs/10.14.1';
  let sdkLoadPromise = null;
  let fbApp = null;
  let fbDb = null;
  let roomRef = null;
  let activeConfigSig = '';
  let connectedState = false;
  let listenersAttached = false;
  let onRemoteChangeCallback = null;
  let onConnectionStateCallback = null;

  // Pure-JS deterministic 128-bit hash (works on both HTTPS github.io and HTTP 192.168.x.x LAN where crypto.subtle is unavailable)
  function hashRoomPasscode(passcode) {
    const str = 'lingoread-room-salt::' + String(passcode || 'default-room').trim();
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    let h3 = 0x9e3779b9 ^ str.length;
    let h4 = 0x85ebca6b ^ str.length;

    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
      h3 = Math.imul(h3 ^ ch, 2246822519);
      h4 = Math.imul(h4 ^ ch, 3266489917);
    }

    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    h3 = Math.imul(h3 ^ (h3 >>> 16), 2246822507) ^ Math.imul(h4 ^ (h4 >>> 13), 3266489909);
    h4 = Math.imul(h4 ^ (h4 >>> 16), 2246822507) ^ Math.imul(h3 ^ (h3 >>> 13), 3266489909);

    const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
    return 'room_' + hex(h1) + hex(h2) + hex(h3) + hex(h4);
  }

  // Sanitize keys for Firebase RTDB (cannot contain . # $ [ ] /)
  function toSafeFbKey(rawKey) {
    return String(rawKey || '').replace(/[.#$\[\]/]/g, '_');
  }

  // Parse pasted firebaseConfig snippet (supports raw JS code snippet, JSON, or bare databaseURL)
  function parseFirebaseInput(rawInput) {
    const text = String(rawInput || '').trim();
    if (!text) return null;

    // Case 1: User pasted a bare https://...firebaseio.com or ...firebasedatabase.app URL
    if (/^https:\/\/[a-z0-9-]+.*\.(firebaseio\.com|firebasedatabase\.app)\/?$/i.test(text)) {
      const cleanUrl = text.replace(/\/+$/, '');
      const projectMatch = cleanUrl.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
      return {
        databaseURL: cleanUrl,
        apiKey: '',
        projectId: projectMatch ? projectMatch[1] : ''
      };
    }

    // Case 2: Extract fields from JS/JSON firebaseConfig block
    const extractField = (field) => {
      const regex = new RegExp(`["']?${field}["']?\\s*:\\s*["']([^"']+)["']`, 'i');
      const m = text.match(regex);
      return m ? m[1].trim() : '';
    };

    let databaseURL = extractField('databaseURL');
    const apiKey = extractField('apiKey');
    const projectId = extractField('projectId');
    const authDomain = extractField('authDomain');

    if (!databaseURL && projectId) {
      databaseURL = `https://${projectId}-default-rtdb.firebaseio.com`;
    }

    if (!databaseURL) return null;
    return {
      databaseURL: databaseURL.replace(/\/+$/, ''),
      apiKey,
      projectId,
      authDomain
    };
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('無法載入 Firebase SDK: ' + src));
      document.head.appendChild(s);
    });
  }

  async function ensureSdkLoaded() {
    if (window.firebase && window.firebase.database) return window.firebase;
    if (!sdkLoadPromise) {
      sdkLoadPromise = (async () => {
        await loadScript(`${FB_SDK_BASE}/firebase-app-compat.js`);
        await loadScript(`${FB_SDK_BASE}/firebase-auth-compat.js`);
        await loadScript(`${FB_SDK_BASE}/firebase-database-compat.js`);
        return window.firebase;
      })();
    }
    return sdkLoadPromise;
  }

  function disconnect() {
    if (roomRef) {
      try {
        roomRef.child('progress').off();
        roomRef.child('vocab').off();
        roomRef.child('settings').off();
        roomRef.child('books_meta').off();
        roomRef.child('translations').off();
      } catch (_) {}
    }
    if (fbDb) {
      try { fbDb.ref('.info/connected').off(); } catch (_) {}
    }
    listenersAttached = false;
    connectedState = false;
    roomRef = null;
  }

  async function connect(config, callbacks) {
    if (!config || !config.databaseURL) {
      disconnect();
      return false;
    }

    onRemoteChangeCallback = callbacks && callbacks.onRemoteChange;
    onConnectionStateCallback = callbacks && callbacks.onConnectionState;

    const cleanUrl = config.databaseURL.trim().replace(/\/+$/, '');
    const apiKey = (config.apiKey || '').trim();
    const projectId = (config.projectId || '').trim();
    const passcode = (config.roomPasscode || 'lingoread-default').trim();
    const sig = `${cleanUrl}|${apiKey}|${passcode}`;

    if (fbDb && roomRef && activeConfigSig === sig && listenersAttached) {
      return true;
    }

    disconnect();
    const firebase = await ensureSdkLoaded();

    // Create or reuse named app instance per signature
    const appName = 'lingoread_' + hashRoomPasscode(sig).slice(5, 17);
    const existing = firebase.apps.find((a) => a.name === appName);
    if (existing) {
      fbApp = existing;
    } else {
      const fbOpts = { databaseURL: cleanUrl };
      if (apiKey) fbOpts.apiKey = apiKey;
      if (projectId) fbOpts.projectId = projectId;
      fbApp = firebase.initializeApp(fbOpts, appName);
    }

    // Attempt optional Anonymous Auth if apiKey is configured (supports auth != null security rules)
    if (apiKey && fbApp.auth) {
      try {
        if (!fbApp.auth().currentUser) {
          await fbApp.auth().signInAnonymously();
        }
      } catch (_) {
        // Ignore if user didn't enable Anonymous Auth in console (Test Mode rules still work)
      }
    }

    fbDb = fbApp.database();
    const roomId = hashRoomPasscode(passcode);
    roomRef = fbDb.ref(`lingoread_v1/${roomId}`);
    activeConfigSig = sig;

    attachRealtimeListeners();
    return true;
  }

  function attachRealtimeListeners() {
    if (!fbDb || !roomRef) return;
    listenersAttached = true;

    fbDb.ref('.info/connected').on('value', (snap) => {
      connectedState = Boolean(snap.val());
      if (onConnectionStateCallback) {
        onConnectionStateCallback(connectedState);
      }
    });

    // Real-time listeners for lightweight collections
    roomRef.child('progress').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) {
        onRemoteChangeCallback('progress', val);
      }
    });

    roomRef.child('vocab').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) {
        onRemoteChangeCallback('vocab', val);
      }
    });

    roomRef.child('settings').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) {
        onRemoteChangeCallback('settings', val);
      }
    });

    roomRef.child('translations').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) {
        onRemoteChangeCallback('translations', val);
      }
    });

    roomRef.child('books_meta').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) {
        onRemoteChangeCallback('books_meta', val);
      }
    });
  }

  async function fetchBookChapters(bookId) {
    if (!roomRef) return null;
    const snap = await roomRef.child(`books_content/${toSafeFbKey(bookId)}`).once('value');
    const data = snap.val();
    if (!data || !data.chaptersJson) return null;
    try {
      return JSON.parse(data.chaptersJson);
    } catch (_) {
      return null;
    }
  }

  async function pushBook(book) {
    if (!roomRef || !book || !book.id) return;
    const safeId = toSafeFbKey(book.id);

    if (book.deleted) {
      await roomRef.child(`books_meta/${safeId}`).set({
        id: book.id,
        deleted: true,
        updatedAt: book.updatedAt || Date.now()
      });
      await roomRef.child(`books_content/${safeId}`).remove();
      return;
    }

    const meta = {
      id: book.id,
      title: book.title || '未命名書籍',
      author: book.author || '',
      language: book.language || 'auto',
      format: book.format || 'TXT',
      coverColor: book.coverColor || '#1e3a5f',
      chapterCount: Array.isArray(book.chapters) ? book.chapters.length : 0,
      createdAt: book.createdAt || Date.now(),
      updatedAt: book.updatedAt || Date.now()
    };

    if (Array.isArray(book.chapters) && book.chapters.length > 0) {
      await roomRef.child(`books_content/${safeId}`).set({
        id: book.id,
        updatedAt: meta.updatedAt,
        chaptersJson: JSON.stringify(book.chapters)
      });
    }
    await roomRef.child(`books_meta/${safeId}`).set(meta);
  }

  async function pushProgress(prog) {
    if (!roomRef || !prog || !prog.bookId) return;
    await roomRef.child(`progress/${toSafeFbKey(prog.bookId)}`).set(prog);
  }

  async function pushVocabItem(item) {
    if (!roomRef || !item || !item.id) return;
    await roomRef.child(`vocab/${toSafeFbKey(item.id)}`).set(item);
  }

  async function pushTranslation(transItem) {
    if (!roomRef || !transItem || !transItem.key) return;
    await roomRef.child(`translations/${toSafeFbKey(transItem.key)}`).set(transItem);
  }

  async function pushSettingsProfile(profile, syncApiKey) {
    if (!roomRef || !profile) return;
    const copy = Object.assign({}, profile);
    if (!syncApiKey) copy.aiApiKey = '';
    await roomRef.child('settings/profile').set(copy);
  }

  // Full bidirectional reconciliation on initial connect or manual sync button
  async function reconcileAll(localState, mergeCallback) {
    if (!roomRef) throw new Error('尚未設定 Firebase 連線資訊');

    const [progSnap, vocabSnap, setSnap, transSnap, metaSnap] = await Promise.all([
      roomRef.child('progress').once('value'),
      roomRef.child('vocab').once('value'),
      roomRef.child('settings').once('value'),
      roomRef.child('translations').once('value'),
      roomRef.child('books_meta').once('value')
    ]);

    const remoteMeta = metaSnap.val() || {};
    const remoteProgress = progSnap.val() || {};
    const remoteVocab = vocabSnap.val() || {};
    const remoteSettings = setSnap.val() || {};
    const remoteTransRaw = transSnap.val() || {};

    // Re-key translations by original item.key
    const remoteTranslations = {};
    for (const item of Object.values(remoteTransRaw)) {
      if (item && item.key) {
        remoteTranslations[item.key] = item;
      }
    }

    // Download chapters for any new or newer remote books
    const remoteBooksToMerge = {};
    for (const meta of Object.values(remoteMeta)) {
      if (!meta || !meta.id) continue;
      const locBook = localState.books[meta.id];
      const remTs = Number(meta.updatedAt || 0);
      const locTs = locBook ? Number(locBook.updatedAt || 0) : -1;

      if (meta.deleted) {
        remoteBooksToMerge[meta.id] = meta;
      } else if (!locBook || !locBook.chapters || remTs > locTs) {
        const chapters = await fetchBookChapters(meta.id);
        if (chapters) {
          remoteBooksToMerge[meta.id] = Object.assign({}, meta, { chapters });
        }
      }
    }

    // Merge remote into local first
    await mergeCallback({
      books: remoteBooksToMerge,
      progress: remoteProgress,
      vocab: remoteVocab,
      settings: remoteSettings,
      translations: remoteTranslations
    });

    // Push any local items that are missing or newer than remote
    const pushPromises = [];

    for (const [bId, locBook] of Object.entries(localState.books || {})) {
      if (!locBook) continue;
      const rMeta = remoteMeta[toSafeFbKey(bId)];
      // Skip pushing unmodified built-in sample books unless user deleted or modified them
      const isUnmodifiedSample = /^sample-/.test(bId) && !locBook.deleted && !rMeta;
      if (isUnmodifiedSample) continue;
      if (!rMeta || Number(locBook.updatedAt || 0) > Number(rMeta.updatedAt || 0)) {
        pushPromises.push(pushBook(locBook));
      }
    }

    for (const [bId, locProg] of Object.entries(localState.progress || {})) {
      const rProg = remoteProgress[toSafeFbKey(bId)];
      if (!rProg || Number(locProg.updatedAt || 0) > Number(rProg.updatedAt || 0)) {
        pushPromises.push(pushProgress(locProg));
      }
    }

    for (const [vId, locVoc] of Object.entries(localState.vocab || {})) {
      const rVoc = remoteVocab[toSafeFbKey(vId)];
      if (!rVoc || Number(locVoc.updatedAt || 0) > Number(rVoc.updatedAt || 0)) {
        pushPromises.push(pushVocabItem(locVoc));
      }
    }

    for (const [tKey, locTrans] of Object.entries(localState.translations || {})) {
      const rTrans = remoteTranslations[tKey];
      if (!rTrans || Number(locTrans.updatedAt || 0) > Number(rTrans.updatedAt || 0)) {
        pushPromises.push(pushTranslation(locTrans));
      }
    }

    if (localState.settings && localState.settings.profile) {
      const locProf = localState.settings.profile;
      const rProf = remoteSettings.profile;
      if (!rProf || Number(locProf.updatedAt || 0) > Number(rProf.updatedAt || 0)) {
        pushPromises.push(pushSettingsProfile(locProf, locProf.syncApiKey !== false));
      }
    }

    await Promise.all(pushPromises);
    return true;
  }

  // Ultra-compact QR pairing hash (#f=...) so total URL stays < 125 bytes (crisp, instant-scan QR code!)
  function compressDbUrl(url) {
    return String(url || '')
      .trim()
      .replace(/^https:\/\//i, '')
      .replace(/\/+$/, '')
      .replace('-default-rtdb', '~d')
      .replace('.asia-southeast1', '~s')
      .replace('.europe-west1', '~e')
      .replace('.firebasedatabase.app', '~a')
      .replace('.firebaseio.com', '~i');
  }

  function expandDbUrl(shortStr) {
    let s = String(shortStr || '').trim();
    if (!s) return '';
    s = s
      .replace(/~d/g, '-default-rtdb')
      .replace(/~s/g, '.asia-southeast1')
      .replace(/~e/g, '.europe-west1')
      .replace(/~a/g, '.firebasedatabase.app')
      .replace(/~i/g, '.firebaseio.com');
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    return s;
  }

  function buildPairingUrl(baseAppUrl, fbConfig) {
    if (!fbConfig || !fbConfig.databaseURL) return '';
    const shortHost = compressDbUrl(fbConfig.databaseURL);
    const room = encodeURIComponent((fbConfig.roomPasscode || 'macau-reader').trim());
    const key = encodeURIComponent((fbConfig.apiKey || '').trim());
    const compact = key ? `${shortHost}|${room}|${key}` : `${shortHost}|${room}`;
    const cleanBase = baseAppUrl.split('#')[0];
    return `${cleanBase}#f=${compact}`;
  }

  function parsePairingHash(hashStr) {
    if (!hashStr) return null;
    if (hashStr.includes('f=')) {
      try {
        const raw = hashStr.replace(/^#/, '');
        const idx = raw.indexOf('f=');
        if (idx >= 0) {
          const val = raw.slice(idx + 2);
          const parts = val.split('|');
          if (parts.length >= 1 && parts[0]) {
            const databaseURL = expandDbUrl(parts[0]);
            const projectMatch = databaseURL.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
            return {
              databaseURL,
              roomPasscode: parts[1] ? decodeURIComponent(parts[1]) : 'macau-reader',
              apiKey: parts[2] ? decodeURIComponent(parts[2]) : '',
              projectId: projectMatch ? projectMatch[1] : ''
            };
          }
        }
      } catch (_) {}
    }
    return null;
  }

  return {
    parseFirebaseInput,
    connect,
    disconnect,
    reconcileAll,
    fetchBookChapters,
    pushBook,
    pushProgress,
    pushVocabItem,
    pushTranslation,
    pushSettingsProfile,
    buildPairingUrl,
    parsePairingHash,
    isConnected: () => connectedState && Boolean(roomRef),
    isConfigured: () => Boolean(roomRef)
  };
})();
