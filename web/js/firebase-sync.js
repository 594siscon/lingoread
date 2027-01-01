// LingoRead Firebase Google Account Sync Adapter (v6 Google Auth Edition)
// Authenticates via Google Account (OAuth Popup with Redirect fallback)
// Stores & syncs all books, progress, translations, and vocabulary privately under /users/{googleUid}

window.FirebaseSyncAdapter = (function () {
  const FB_SDK_BASE = 'https://www.gstatic.com/firebasejs/10.14.1';
  const DEFAULT_FIREBASE_CONFIG = {
    apiKey: 'AIzaSyCMmFwva9ppeHphJog8fbe8GFP5eWRF4xA',
    authDomain: 'lingoread-98700.firebaseapp.com',
    databaseURL: 'https://lingoread-98700-default-rtdb.asia-southeast1.firebasedatabase.app',
    projectId: 'lingoread-98700',
    storageBucket: 'lingoread-98700.firebasestorage.app',
    messagingSenderId: '967455471351',
    appId: '1:967455471351:web:773583fb3a81d914ae85f2'
  };
  let sdkLoadPromise = null;
  let fbApp = null;
  let fbAuth = null;
  let fbDb = null;
  let userRef = null;
  let currentUser = null;
  let activeConfigSig = '';
  let dbSocketConnected = false;
  let listenersAttached = false;
  let authUnsubscribe = null;

  let onRemoteChangeCallback = null;
  let onStatusUpdateCallback = null;

  function toSafeFbKey(rawKey) {
    return String(rawKey || '').replace(/[.#$\[\]/]/g, '_');
  }

  // Smart parser: accepts full JS `const firebaseConfig = {...}` snippet, JSON, or individual fields
  function parseFirebaseInput(rawInput) {
    const text = String(rawInput || '').trim();
    if (!text) return null;

    const extractField = (field) => {
      const regex = new RegExp(`["']?${field}["']?\\s*:\\s*["']([^"']+)["']`, 'i');
      const m = text.match(regex);
      return m ? m[1].trim() : '';
    };

    if (text.includes('apiKey') || text.includes('databaseURL') || text.includes('projectId')) {
      let databaseURL = extractField('databaseURL');
      const apiKey = extractField('apiKey');
      let projectId = extractField('projectId');
      let authDomain = extractField('authDomain');

      if (!projectId && authDomain) {
        projectId = authDomain.split('.')[0];
      }
      if (!projectId && databaseURL) {
        const m = databaseURL.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
        if (m) projectId = m[1];
      }
      if (!authDomain && projectId) {
        authDomain = `${projectId}.firebaseapp.com`;
      }
      if (!databaseURL && projectId) {
        databaseURL = `https://${projectId}-default-rtdb.firebaseio.com`;
      }

      return {
        apiKey,
        authDomain,
        databaseURL: databaseURL ? databaseURL.replace(/\/+$/, '') : '',
        projectId
      };
    }

    // Bare databaseURL pasted
    if (/^https:\/\/[a-z0-9-]+.*\.(firebaseio\.com|firebasedatabase.app)\/?$/i.test(text)) {
      const cleanUrl = text.replace(/\/+$/, '');
      const m = cleanUrl.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
      const projectId = m ? m[1] : '';
      return {
        apiKey: '',
        authDomain: projectId ? `${projectId}.firebaseapp.com` : '',
        databaseURL: cleanUrl,
        projectId
      };
    }

    return null;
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
    if (window.firebase && window.firebase.auth && window.firebase.database) {
      return window.firebase;
    }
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

  function detachDbListeners() {
    if (userRef) {
      try {
        userRef.child('progress').off();
        userRef.child('vocab').off();
        userRef.child('settings').off();
        userRef.child('books_meta').off();
        userRef.child('translations').off();
      } catch (_) {}
    }
    if (fbDb) {
      try { fbDb.ref('.info/connected').off(); } catch (_) {}
    }
    listenersAttached = false;
    dbSocketConnected = false;
    userRef = null;
  }

  function emitCurrentStatus() {
    if (!onStatusUpdateCallback) return;
    onStatusUpdateCallback({
      configured: Boolean(fbApp && fbAuth),
      user: currentUser
        ? {
            uid: currentUser.uid,
            displayName: currentUser.displayName || 'Google 使用者',
            email: currentUser.email || '',
            photoURL: currentUser.photoURL || ''
          }
        : null,
      connected: Boolean(currentUser && dbSocketConnected)
    });
  }

  async function initProject(config, callbacks) {
    if (callbacks) {
      if (callbacks.onRemoteChange) onRemoteChangeCallback = callbacks.onRemoteChange;
      if (callbacks.onStatusUpdate) onStatusUpdateCallback = callbacks.onStatusUpdate;
    }

    if (!config || !config.apiKey || !config.databaseURL) {
      detachDbListeners();
      currentUser = null;
      emitCurrentStatus();
      return false;
    }

    const cleanUrl = config.databaseURL.trim().replace(/\/+$/, '');
    const apiKey = config.apiKey.trim();
    let projectId = (config.projectId || '').trim();
    if (!projectId) {
      const m = cleanUrl.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
      if (m) projectId = m[1];
    }
    const authDomain = (config.authDomain || (projectId ? `${projectId}.firebaseapp.com` : '')).trim();

    const sig = `${apiKey}|${authDomain}|${cleanUrl}`;
    if (fbApp && fbAuth && activeConfigSig === sig) {
      emitCurrentStatus();
      return true;
    }

    detachDbListeners();
    if (authUnsubscribe) {
      try { authUnsubscribe(); } catch (_) {}
      authUnsubscribe = null;
    }

    const firebase = await ensureSdkLoaded();
    const appName = 'lingoread_gauth_' + apiKey.slice(-8).replace(/[^a-zA-Z0-9]/g, 'x');
    const existing = firebase.apps.find((a) => a.name === appName);
    if (existing) {
      fbApp = existing;
    } else {
      fbApp = firebase.initializeApp(
        {
          apiKey,
          authDomain,
          databaseURL: cleanUrl,
          projectId
        },
        appName
      );
    }

    fbAuth = fbApp.auth();
    fbDb = fbApp.database();
    activeConfigSig = sig;

    try {
      await fbAuth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
    } catch (_) {}

    // Complete pending mobile redirect sign-in if any
    fbAuth.getRedirectResult().catch(() => {});

    // Wait for initial auth state resolution
    await new Promise((resolve) => {
      let firstResolved = false;
      authUnsubscribe = fbAuth.onAuthStateChanged((user) => {
        currentUser = user || null;
        if (currentUser) {
          attachUserRealtimeListeners(currentUser.uid);
        } else {
          detachDbListeners();
        }
        emitCurrentStatus();
        if (!firstResolved) {
          firstResolved = true;
          resolve();
        }
      });
    });

    return true;
  }

  function attachUserRealtimeListeners(uid) {
    if (!fbDb || !uid) return;
    const targetPath = `users/${uid}`;
    if (userRef && listenersAttached && userRef.key === uid) return;

    detachDbListeners();
    userRef = fbDb.ref(targetPath);
    listenersAttached = true;

    fbDb.ref('.info/connected').on('value', (snap) => {
      dbSocketConnected = Boolean(snap.val());
      emitCurrentStatus();
    });

    userRef.child('progress').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) onRemoteChangeCallback('progress', val);
    });

    userRef.child('vocab').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) onRemoteChangeCallback('vocab', val);
    });

    userRef.child('settings').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) onRemoteChangeCallback('settings', val);
    });

    userRef.child('translations').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) onRemoteChangeCallback('translations', val);
    });

    userRef.child('books_meta').on('value', (snap) => {
      const val = snap.val();
      if (val && onRemoteChangeCallback) onRemoteChangeCallback('books_meta', val);
    });
  }

  async function signInWithGoogle() {
    if (!fbAuth || !window.firebase) {
      throw new Error('請先填入 Firebase 專案設定（需包含 apiKey 與 databaseURL）');
    }

    const provider = new window.firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    try {
      const result = await fbAuth.signInWithPopup(provider);
      currentUser = result.user;
      if (currentUser) attachUserRealtimeListeners(currentUser.uid);
      emitCurrentStatus();
      return currentUser;
    } catch (err) {
      if (err && err.code === 'auth/unauthorized-domain') {
        throw new Error(
          `此網域 (${window.location.hostname}) 尚未加入 Firebase 授權清單！\n請前往 Firebase Console → Authentication → Settings → 已授權網域 (Authorized domains)，新增：「${window.location.hostname}」`
        );
      }
      if (err && err.code === 'auth/operation-not-allowed') {
        throw new Error(
          '尚未在 Firebase 啟用 Google 登入！\n請前往 Firebase Console → Authentication → Sign-in method → 點選 Google 並開啟「啟用」開關。'
        );
      }
      if (
        err &&
        (err.code === 'auth/popup-blocked' ||
          err.code === 'auth/operation-not-supported-in-this-environment')
      ) {
        await fbAuth.signInWithRedirect(provider);
        return null;
      }
      throw err;
    }
  }

  async function signOutGoogle() {
    detachDbListeners();
    if (fbAuth) {
      await fbAuth.signOut();
    }
    currentUser = null;
    emitCurrentStatus();
  }

  async function fetchBookChapters(bookId) {
    if (!userRef) return null;
    const snap = await userRef.child(`books_content/${toSafeFbKey(bookId)}`).once('value');
    const data = snap.val();
    if (!data || !data.chaptersJson) return null;
    try {
      return JSON.parse(data.chaptersJson);
    } catch (_) {
      return null;
    }
  }

  async function pushBook(book) {
    if (!userRef || !book || !book.id) return;
    const safeId = toSafeFbKey(book.id);

    if (book.deleted) {
      await userRef.child(`books_meta/${safeId}`).set({
        id: book.id,
        deleted: true,
        updatedAt: book.updatedAt || Date.now()
      });
      await userRef.child(`books_content/${safeId}`).remove();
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
      await userRef.child(`books_content/${safeId}`).set({
        id: book.id,
        updatedAt: meta.updatedAt,
        chaptersJson: JSON.stringify(book.chapters)
      });
    }
    await userRef.child(`books_meta/${safeId}`).set(meta);
  }

  async function pushProgress(prog) {
    if (!userRef || !prog || !prog.bookId) return;
    await userRef.child(`progress/${toSafeFbKey(prog.bookId)}`).set(prog);
  }

  async function pushVocabItem(item) {
    if (!userRef || !item || !item.id) return;
    await userRef.child(`vocab/${toSafeFbKey(item.id)}`).set(item);
  }

  async function pushTranslation(transItem) {
    if (!userRef || !transItem || !transItem.key) return;
    await userRef.child(`translations/${toSafeFbKey(transItem.key)}`).set(transItem);
  }

  async function pushSettingsProfile(profile, syncApiKey) {
    if (!userRef || !profile) return;
    const copy = Object.assign({}, profile);
    if (!syncApiKey) copy.aiApiKey = '';
    await userRef.child('settings/profile').set(copy);
  }

  async function reconcileAll(localState, mergeCallback) {
    if (!userRef || !currentUser) {
      throw new Error('請先登入 Google 帳號以開始同步');
    }

    const [progSnap, vocabSnap, setSnap, transSnap, metaSnap] = await Promise.all([
      userRef.child('progress').once('value'),
      userRef.child('vocab').once('value'),
      userRef.child('settings').once('value'),
      userRef.child('translations').once('value'),
      userRef.child('books_meta').once('value')
    ]);

    const remoteMeta = metaSnap.val() || {};
    const remoteProgress = progSnap.val() || {};
    const remoteVocab = vocabSnap.val() || {};
    const remoteSettings = setSnap.val() || {};
    const remoteTransRaw = transSnap.val() || {};

    const remoteTranslations = {};
    for (const item of Object.values(remoteTransRaw)) {
      if (item && item.key) remoteTranslations[item.key] = item;
    }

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

    await mergeCallback({
      books: remoteBooksToMerge,
      progress: remoteProgress,
      vocab: remoteVocab,
      settings: remoteSettings,
      translations: remoteTranslations
    });

    const pushPromises = [];

    for (const [bId, locBook] of Object.entries(localState.books || {})) {
      if (!locBook) continue;
      const rMeta = remoteMeta[toSafeFbKey(bId)];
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

  // Ultra-compact QR config transfer (#g=shortDbUrl|apiKey) so phone gets Firebase project config in 1 scan and taps "Sign in with Google"!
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

  function buildMobileSetupUrl(baseAppUrl, fbConfig) {
    if (!fbConfig || !fbConfig.databaseURL || !fbConfig.apiKey) return '';
    const shortHost = compressDbUrl(fbConfig.databaseURL);
    const key = encodeURIComponent(fbConfig.apiKey.trim());
    const cleanBase = baseAppUrl.split('#')[0];
    // Include custom authDomain only if non-standard
    const m = fbConfig.databaseURL.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
    const defaultDomain = m ? `${m[1]}.firebaseapp.com` : '';
    const customDomain =
      fbConfig.authDomain && fbConfig.authDomain !== defaultDomain
        ? '|' + encodeURIComponent(fbConfig.authDomain)
        : '';
    return `${cleanBase}#g=${shortHost}|${key}${customDomain}`;
  }

  function parseMobileSetupHash(hashStr) {
    if (!hashStr || !hashStr.includes('g=')) return null;
    try {
      const raw = hashStr.replace(/^#/, '');
      const idx = raw.indexOf('g=');
      if (idx < 0) return null;
      const parts = raw.slice(idx + 2).split('|');
      if (parts.length < 2 || !parts[0] || !parts[1]) return null;
      const databaseURL = expandDbUrl(parts[0]);
      const apiKey = decodeURIComponent(parts[1]);
      const m = databaseURL.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
      const projectId = m ? m[1] : '';
      const authDomain = parts[2]
        ? decodeURIComponent(parts[2])
        : (projectId ? `${projectId}.firebaseapp.com` : '');
      return { databaseURL, apiKey, authDomain, projectId };
    } catch (_) {
      return null;
    }
  }

  return {
    DEFAULT_FIREBASE_CONFIG,
    parseFirebaseInput,
    initProject,
    signInWithGoogle,
    signOutGoogle,
    reconcileAll,
    fetchBookChapters,
    pushBook,
    pushProgress,
    pushVocabItem,
    pushTranslation,
    pushSettingsProfile,
    buildMobileSetupUrl,
    parseMobileSetupHash,
    getCurrentUser: () =>
      currentUser
        ? {
            uid: currentUser.uid,
            displayName: currentUser.displayName || 'Google 使用者',
            email: currentUser.email || '',
            photoURL: currentUser.photoURL || ''
          }
        : null,
    isSignedIn: () => Boolean(currentUser && userRef)
  };
})();
