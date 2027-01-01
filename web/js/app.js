// LingoRead Main UI Controller
// Coordinates Bookshelf, Bilingual Reader, Word Popover, TTS, Flashcards, and PC <-> Phone Sync UI

(function () {
  const stateUI = {
    currentView: 'library',
    activeBookId: null,
    activeChapterIndex: 0,
    bilingualMode: false,
    batchTranslating: false,
    activeSelection: {
      text: '',
      context: '',
      meaning: '',
      engine: ''
    },
    pendingRemoteProgress: null,
    flashcardOpen: false,
    flashcardIndex: 0,
    flashcardFlipped: false
  };

  let scrollSaveTimer = null;
  let selectionDebounce = null;
  let toastTimer = null;

  // DOM Helpers
  const $ = (id) => document.getElementById(id);

  function showToast(msg, duration = 2600) {
    const box = $('toastBox');
    if (!box) return;
    box.textContent = msg;
    box.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.remove('show'), duration);
  }

  function speakText(text, langHint) {
    if (!('speechSynthesis' in window) || !text) {
      showToast('此瀏覽器不支援語音朗讀');
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    if (/[ãõçáéíóúâêôà]/i.test(text) || langHint === 'pt') {
      utter.lang = 'pt-PT';
    } else if (/[\u3040-\u30ff]/.test(text) || langHint === 'ja') {
      utter.lang = 'ja-JP';
    } else {
      utter.lang = 'en-US';
    }
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
  }

  // Apply Visual Theme & Typography
  function applyVisualSettings() {
    const s = StorageSync.getSettings();
    document.documentElement.setAttribute('data-theme', s.theme || 'sepia');
    document.documentElement.style.setProperty('--reader-font-size', (s.fontSize || 19) + 'px');
    document.documentElement.style.setProperty('--reader-line-height', String(s.lineHeight || 1.8));
    const family =
      s.fontFamily === 'sans'
        ? '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif'
        : 'Georgia, "Iowan Old Style", "Noto Serif TC", "Songti TC", "PMingLiU", serif';
    document.documentElement.style.setProperty('--reader-font-family', family);

    document.querySelectorAll('.theme-swatch').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.setTheme === (s.theme || 'sepia'));
    });
  }

  // Navigation Switching
  function switchView(viewName) {
    if (viewName === 'reader' && !stateUI.activeBookId) {
      const books = StorageSync.getBooks();
      if (books.length > 0) {
        openBook(books[0].id);
        return;
      } else {
        showToast('請先匯入或選擇一本書籍');
        viewName = 'library';
      }
    }

    stateUI.currentView = viewName;
    document.querySelectorAll('.view-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `view-${viewName}`);
    });
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === viewName);
    });

    hideSelectionPopover();

    if (viewName === 'library') renderLibrary();
    if (viewName === 'vocab') renderVocab();
  }

  // =========================================================================
  // 1. Library View
  // =========================================================================
  function renderLibrary() {
    const grid = $('booksGrid');
    const books = StorageSync.getBooks();

    if (books.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:48px 20px;color:var(--text-secondary);">
        書櫃目前是空的，請點擊上方「匯入書籍」或「貼上外文文章」開始閱讀！
      </div>`;
      return;
    }

    grid.innerHTML = '';
    for (const book of books) {
      const prog = StorageSync.getProgress(book.id);
      const totalCh = (book.chapters && book.chapters.length) || 1;
      const chIdx = Math.min(prog.chapterIndex || 0, totalCh - 1);
      const overallPct = Math.min(
        100,
        Math.round(((chIdx + (prog.scrollPercent || 0) / 100) / totalCh) * 100)
      );

      const card = document.createElement('div');
      card.className = 'book-card';
      card.innerHTML = `
        <div class="book-cover" style="background: linear-gradient(135deg, ${escapeHtml(book.coverColor || '#1e3a5f')}, #111827);">
          <span class="book-badge">${escapeHtml(book.format || 'BOOK')} · ${totalCh} 章</span>
          <div class="book-cover-title">${escapeHtml(book.title)}</div>
        </div>
        <div class="book-card-body">
          <div class="book-meta">
            <span>${escapeHtml(book.author || '未知作者')}</span>
            <span style="font-weight:600;color:var(--accent);">${overallPct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${overallPct}%;"></div>
          </div>
          <div class="book-card-footer">
            <span>${prog.updatedAt ? `${escapeHtml(prog.deviceName || '本機')} · 第 ${chIdx + 1} 章` : '尚未開始閱讀'}</span>
            <button class="delete-book-btn" data-del-book="${escapeHtml(book.id)}" title="移除書籍">🗑️</button>
          </div>
        </div>
      `;

      card.addEventListener('click', (e) => {
        const delBtn = e.target.closest('[data-del-book]');
        if (delBtn) {
          e.stopPropagation();
          if (confirm(`確定要從書櫃移除《${book.title}》嗎？（將同步移除）`)) {
            StorageSync.deleteBook(book.id).then(() => {
              if (stateUI.activeBookId === book.id) stateUI.activeBookId = null;
              renderLibrary();
              showToast('已移除書籍');
            });
          }
          return;
        }
        openBook(book.id);
      });

      grid.appendChild(card);
    }
  }

  // =========================================================================
  // 2. Reader View & Bilingual Translation
  // =========================================================================
  function openBook(bookId, explicitChapter, explicitScrollPct) {
    const book = StorageSync.getBook(bookId);
    if (!book) return;

    stateUI.activeBookId = bookId;
    const prog = StorageSync.getProgress(bookId);
    const chIdx = typeof explicitChapter === 'number'
      ? explicitChapter
      : Math.min(prog.chapterIndex || 0, book.chapters.length - 1);
    const targetPct = typeof explicitScrollPct === 'number'
      ? explicitScrollPct
      : (prog.scrollPercent || 0);

    // Populate chapter selector
    const sel = $('chapterSelect');
    sel.innerHTML = '';
    book.chapters.forEach((ch, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `${idx + 1}. ${ch.title}`;
      sel.appendChild(opt);
    });

    switchView('reader');
    loadChapter(chIdx, targetPct);
  }

  function loadChapter(chapterIndex, restoreScrollPercent = 0) {
    const book = StorageSync.getBook(stateUI.activeBookId);
    if (!book || !book.chapters[chapterIndex]) return;

    stateUI.activeChapterIndex = chapterIndex;
    const chapter = book.chapters[chapterIndex];
    const settings = StorageSync.getSettings();

    $('chapterSelect').value = String(chapterIndex);
    $('chapterHeading').textContent = chapter.title;
    $('chapterFooterInfo').textContent = `第 ${chapterIndex + 1} / ${book.chapters.length} 章`;
    $('prevChapterBtn').disabled = chapterIndex <= 0;
    $('nextChapterBtn').disabled = chapterIndex >= book.chapters.length - 1;

    const container = $('readerParagraphs');
    container.innerHTML = '';

    chapter.paragraphs.forEach((paraText, pIdx) => {
      const cached = StorageSync.getCachedTranslation(
        book.id,
        chapterIndex,
        pIdx,
        settings.targetLang
      );

      const block = document.createElement('div');
      block.className = 'para-block';
      block.dataset.paraIndex = String(pIdx);

      const showTrans = Boolean(cached && (stateUI.bilingualMode || block.dataset.manualOpen === '1'));

      block.innerHTML = `
        <div class="para-orig-row">
          <div class="para-orig-text">${escapeHtml(paraText)}</div>
          <button class="para-trans-btn ${cached ? 'has-trans' : ''}" data-trans-idx="${pIdx}" title="翻譯或切換此段雙語對照">譯</button>
        </div>
        <div class="para-translation" id="para-trans-${pIdx}" style="display:${stateUI.bilingualMode && cached ? 'block' : 'none'};">
          ${cached ? escapeHtml(cached.text) : ''}
        </div>
      `;

      block.querySelector('.para-trans-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        toggleOrTranslateSingleParagraph(pIdx);
      });

      block.querySelector('.para-translation').addEventListener('click', (e) => {
        if (e.currentTarget.dataset.failed === '1') {
          toggleOrTranslateSingleParagraph(pIdx, true);
        }
      });

      container.appendChild(block);
    });

    // Restore scroll position smoothly
    const stage = $('mainStage');
    requestAnimationFrame(() => {
      const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
      stage.scrollTop = (restoreScrollPercent / 100) * maxScroll;
      updateScrollIndicator();
    });

    if (stateUI.bilingualMode) {
      batchTranslateCurrentChapter();
    }
  }

  async function toggleOrTranslateSingleParagraph(paraIndex, forceShow = false) {
    const book = StorageSync.getBook(stateUI.activeBookId);
    if (!book) return;
    const chIdx = stateUI.activeChapterIndex;
    const paraText = book.chapters[chIdx].paragraphs[paraIndex];
    const settings = StorageSync.getSettings();
    const transBox = $(`para-trans-${paraIndex}`);
    if (!transBox) return;

    const cached = StorageSync.getCachedTranslation(book.id, chIdx, paraIndex, settings.targetLang);
    if (cached) {
      if (forceShow) {
        transBox.textContent = cached.text;
        transBox.style.display = 'block';
      } else {
        transBox.style.display = transBox.style.display === 'none' ? 'block' : 'none';
      }
      return;
    }

    transBox.style.display = 'block';
    transBox.classList.add('loading');
    transBox.textContent = 'AI 翻譯中...';

    try {
      const res = await TranslatorEngine.translateParagraph(paraText, settings);
      await StorageSync.saveCachedTranslation(
        book.id,
        chIdx,
        paraIndex,
        settings.targetLang,
        res.text,
        res.engine
      );
      if (stateUI.activeBookId === book.id && stateUI.activeChapterIndex === chIdx) {
        const latestBox = $(`para-trans-${paraIndex}`);
        if (latestBox) {
          latestBox.classList.remove('loading');
          delete latestBox.dataset.failed;
          latestBox.style.cursor = '';
          latestBox.textContent = res.text;
        }
        const btn = document.querySelector(`[data-trans-idx="${paraIndex}"]`);
        if (btn) btn.classList.add('has-trans');
      }
    } catch (err) {
      transBox.classList.remove('loading');
      transBox.dataset.failed = '1';
      transBox.style.cursor = 'pointer';
      transBox.textContent = '⚠️ 翻譯失敗（點擊此處重試）：' + err.message;
    }
  }

  async function batchTranslateCurrentChapter() {
    if (stateUI.batchTranslating) return;
    const book = StorageSync.getBook(stateUI.activeBookId);
    if (!book) return;
    const chIdx = stateUI.activeChapterIndex;
    const chapter = book.chapters[chIdx];
    const settings = StorageSync.getSettings();

    stateUI.batchTranslating = true;
    const btn = $('translateVisibleChapterBtn');
    const origLabel = btn.textContent;
    btn.textContent = '⏳ 翻譯中...';

    try {
      for (let i = 0; i < chapter.paragraphs.length; i++) {
        if (stateUI.activeBookId !== book.id || stateUI.activeChapterIndex !== chIdx) break;
        const cached = StorageSync.getCachedTranslation(book.id, chIdx, i, settings.targetLang);
        const box = $(`para-trans-${i}`);
        if (cached) {
          if (box) {
            box.textContent = cached.text;
            box.style.display = 'block';
          }
          continue;
        }
        await toggleOrTranslateSingleParagraph(i, true);
        await new Promise((r) => setTimeout(r, 120));
      }
    } finally {
      stateUI.batchTranslating = false;
      btn.textContent = origLabel;
    }
  }

  function updateScrollIndicator() {
    if (stateUI.currentView !== 'reader' || !stateUI.activeBookId) return;
    const stage = $('mainStage');
    const maxScroll = Math.max(1, stage.scrollHeight - stage.clientHeight);
    const pct = Math.min(100, Math.max(0, (stage.scrollTop / maxScroll) * 100));
    $('readingPercentText').textContent = Math.round(pct) + '%';
    return pct;
  }

  // =========================================================================
  // 3. Word / Phrase Selection Floating Translation Card
  // =========================================================================
  function handleSelectionChange() {
    if (stateUI.currentView !== 'reader') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;

    const selectedText = sel.toString().replace(/\s+/g, ' ').trim();
    if (!selectedText || selectedText.length > 450) return;

    // Ensure selection is inside readerParagraphs original text
    const anchorEl = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    if (!anchorEl || !anchorEl.closest('.para-orig-text')) return;

    const paraEl = anchorEl.closest('.para-orig-text');
    const contextSentence = extractContainingSentence(paraEl.textContent, selectedText);

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    showSelectionPopover(selectedText, contextSentence, rect);
  }

  function extractContainingSentence(fullParagraph, target) {
    if (!fullParagraph) return target;
    const sentences = fullParagraph.match(/[^.!?。！？]+[.!?。！？]*/g) || [fullParagraph];
    for (const s of sentences) {
      if (s.includes(target)) return s.trim();
    }
    return fullParagraph.slice(0, 260).trim();
  }

  async function showSelectionPopover(selectedText, contextSentence, rect) {
    const pop = $('selectionPopover');
    const isMobile = window.innerWidth <= 767;
    pop.classList.toggle('mobile-docked', isMobile);
    pop.classList.add('visible');

    if (!isMobile && rect) {
      const popWidth = Math.min(390, window.innerWidth - 24);
      let left = rect.left + rect.width / 2 - popWidth / 2;
      left = Math.max(12, Math.min(left, window.innerWidth - popWidth - 12));
      let top = rect.bottom + 10;
      if (top + 220 > window.innerHeight) {
        top = Math.max(12, rect.top - 190);
      }
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    }

    stateUI.activeSelection = {
      text: selectedText,
      context: contextSentence,
      meaning: '',
      engine: ''
    };

    $('popoverSourceText').textContent = selectedText;
    $('popoverResultText').textContent = '查詢釋義中...';
    $('popoverExplainText').classList.remove('visible');
    $('popoverExplainText').textContent = '';
    $('popoverEngineTag').textContent = '';

    try {
      const settings = StorageSync.getSettings();
      const res = await TranslatorEngine.lookupSelection(selectedText, contextSentence, settings);
      if (stateUI.activeSelection.text !== selectedText) return;
      stateUI.activeSelection.meaning = res.text;
      stateUI.activeSelection.engine = res.engine;
      $('popoverResultText').textContent = res.text;
      $('popoverEngineTag').textContent = res.engine;
    } catch (err) {
      if (stateUI.activeSelection.text !== selectedText) return;
      $('popoverResultText').textContent = '⚠️ ' + err.message;
    }
  }

  function hideSelectionPopover() {
    $('selectionPopover').classList.remove('visible');
  }

  // =========================================================================
  // 4. Vocabulary Notebook & Interactive Flashcards
  // =========================================================================
  function updateVocabBadge() {
    const count = StorageSync.getVocabList().length;
    $('vocabCountBadge').textContent = `(${count})`;
  }

  function renderVocab() {
    updateVocabBadge();
    const list = StorageSync.getVocabList();
    const container = $('vocabList');

    if (list.length === 0) {
      $('flashcardStage').classList.remove('visible');
      container.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:48px 20px;color:var(--text-secondary);">
        生字本目前還沒有單字。在閱讀器中<strong>反白任意單字或佳句</strong>，點選浮動卡上的「⭐ 收藏」即可跨裝置同步複習！
      </div>`;
      return;
    }

    container.innerHTML = '';
    for (const item of list) {
      const card = document.createElement('div');
      card.className = 'vocab-card';
      card.innerHTML = `
        <div class="vocab-word-row">
          <span class="vocab-word">${escapeHtml(item.word)}</span>
          <div style="display:flex;gap:4px;">
            <button class="mini-btn" data-speak-vocab="${escapeHtml(item.id)}" title="發音">🔊</button>
            <button class="mini-btn" data-del-vocab="${escapeHtml(item.id)}" title="刪除">🗑️</button>
          </div>
        </div>
        <div class="vocab-meaning">${escapeHtml(item.meaning)}</div>
        ${item.context ? `<div class="vocab-context">“${escapeHtml(item.context)}”</div>` : ''}
        <div style="font-size:11.5px;color:var(--text-muted);">來源：${escapeHtml(item.bookTitle || '閱讀器收藏')}</div>
      `;

      card.querySelector('[data-speak-vocab]').addEventListener('click', () => {
        speakText(item.word, item.language);
      });
      card.querySelector('[data-del-vocab]').addEventListener('click', () => {
        StorageSync.deleteVocabItem(item.id).then(() => {
          renderVocab();
          showToast('已刪除生字');
        });
      });

      container.appendChild(card);
    }

    if (stateUI.flashcardOpen) {
      renderFlashcard();
    }
  }

  function renderFlashcard() {
    const list = StorageSync.getVocabList();
    if (list.length === 0) {
      $('flashcardStage').classList.remove('visible');
      return;
    }
    stateUI.flashcardIndex = ((stateUI.flashcardIndex % list.length) + list.length) % list.length;
    const item = list[stateUI.flashcardIndex];

    $('flashcardFront').textContent = item.word;
    $('flashcardBack').innerHTML = `
      <div style="white-space:pre-wrap;margin-bottom:8px;">${escapeHtml(item.meaning)}</div>
      ${item.context ? `<div style="font-size:13px;color:var(--text-secondary);font-style:italic;">“${escapeHtml(item.context)}”</div>` : ''}
    `;
    $('flashcardBack').style.display = stateUI.flashcardFlipped ? 'block' : 'none';
    $('flashcardCounter').textContent = `${stateUI.flashcardIndex + 1} / ${list.length}`;
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // =========================================================================
  // 5. Modals: Sync QR Code & Macau Free AI Settings
  // =========================================================================
  async function openSyncModal() {
    const meta = StorageSync.getDeviceMeta();
    $('deviceNameInput').value = meta.deviceName || '';
    $('gistTokenInput').value = meta.gistToken || '';
    $('gistIdInput').value = meta.gistId || '';
    $('syncModal').classList.add('open');

    const info = (await StorageSync.probeLanServer()) || StorageSync.getLanInfo();
    const isFileProtocol = window.location.protocol === 'file:';
    const urls = (info && info.lanUrls && info.lanUrls.length > 0)
      ? info.lanUrls
      : (isFileProtocol ? ['http://localhost:8787'] : [window.location.origin]);

    renderQrForUrl(urls[0]);

    const wrap = $('lanIpSelectorWrap');
    if (urls.length > 1) {
      wrap.innerHTML = '其他網路介面：' + urls
        .map((u) => `<button class="mini-btn" style="margin:2px;" data-pick-lan="${escapeHtml(u)}">${escapeHtml(u)}</button>`)
        .join('');
      wrap.querySelectorAll('[data-pick-lan]').forEach((b) => {
        b.addEventListener('click', () => renderQrForUrl(b.dataset.pickLan));
      });
    } else {
      wrap.textContent = info
        ? `電腦主機名稱：${info.machineName}（手機連相同 Wi-Fi 掃碼即自動配對）`
        : '目前為純靜態網頁模式（可使用下方 GitHub Gist 或執行電腦端 啟動閱讀器.bat 開啟區網同步）';
    }
  }

  function renderQrForUrl(url) {
    $('lanUrlText').textContent = url;
    $('lanQrSvgBox').innerHTML = QrCodeSvg.renderSvg(url, 176);
  }

  function openSettingsModal() {
    const s = StorageSync.getSettings();
    $('targetLangSelect').value = s.targetLang || '繁體中文';
    $('aiBaseUrlInput').value = s.aiBaseUrl || '';
    $('aiApiKeyInput').value = s.aiApiKey || '';
    $('aiModelInput').value = s.aiModel || '';
    $('syncApiKeyCheckbox').checked = s.syncApiKey !== false;
    $('fontFamilySelect').value = s.fontFamily || 'serif';
    $('lineHeightRange').value = String(s.lineHeight || 1.8);
    $('lineHeightLabel').textContent = String(s.lineHeight || 1.8);

    highlightPresetChip(s.aiPreset || 'free_builtin');
    $('settingsModal').classList.add('open');
  }

  function highlightPresetChip(presetId) {
    const preset = TranslatorEngine.PRESETS[presetId] || TranslatorEngine.PRESETS.free_builtin;
    document.querySelectorAll('[data-preset]').forEach((chip) => {
      chip.classList.toggle('selected', chip.dataset.preset === preset.id);
    });
    $('presetApplyLinkHint').innerHTML = preset.hintHtml || '';
    $('aiConfigFields').style.opacity = preset.id === 'free_builtin' ? '0.65' : '1';
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // =========================================================================
  // Event Listeners Binding
  // =========================================================================
  function bindEvents() {
    // Navigation tabs (Desktop & Mobile)
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.nav));
    });

    $('backToLibraryBtn').addEventListener('click', () => switchView('library'));
    $('openSyncModalBtn').addEventListener('click', openSyncModal);
    $('mobileSyncBtn').addEventListener('click', openSyncModal);
    $('openSettingsModalBtn').addEventListener('click', openSettingsModal);
    $('openPasteModalBtn').addEventListener('click', () => $('pasteModal').classList.add('open'));

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => $(btn.dataset.closeModal).classList.remove('open'));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.remove('open');
      });
    });

    // File Import (PDF / EPUB / TXT / MD)
    $('fileImportInput').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;
      showToast('正在解析匯入書籍...', 5000);
      let lastBook = null;
      for (const f of files) {
        try {
          const parsed = await BookParsers.parseFile(f, (progressMsg) => {
            showToast(progressMsg, 5000);
          });
          await StorageSync.saveBook(parsed);
          lastBook = parsed;
        } catch (err) {
          alert(`匯入《${f.name}》失敗：${err.message}`);
        }
      }
      e.target.value = '';
      renderLibrary();
      if (lastBook) {
        showToast(`✅ 已匯入《${lastBook.title}》並同步`);
        openBook(lastBook.id, 0, 0);
      }
    });

    // Paste Custom Article
    $('savePasteArticleBtn').addEventListener('click', async () => {
      const title = $('pasteTitleInput').value.trim() || '未命名外文文章';
      const author = $('pasteAuthorInput').value.trim();
      const content = $('pasteContentInput').value.trim();
      if (!content) {
        showToast('請先貼上文章內容');
        return;
      }
      const book = BookParsers.createFromPastedText(title, content, author);
      await StorageSync.saveBook(book);
      $('pasteTitleInput').value = '';
      $('pasteAuthorInput').value = '';
      $('pasteContentInput').value = '';
      $('pasteModal').classList.remove('open');
      showToast('✅ 文章已建立並加入同步書櫃');
      openBook(book.id, 0, 0);
    });

    // Manual Sync
    $('manualSyncNowBtn').addEventListener('click', async () => {
      try {
        await StorageSync.syncNow();
        renderLibrary();
        updateVocabBadge();
        showToast('🔄 已完成跨裝置資料同步');
      } catch (err) {
        showToast('同步失敗：' + err.message);
      }
    });

    // Reader Controls
    $('chapterSelect').addEventListener('change', (e) => {
      const idx = Number(e.target.value);
      loadChapter(idx, 0);
      StorageSync.saveProgress(stateUI.activeBookId, idx, 0);
    });

    $('prevChapterBtn').addEventListener('click', () => {
      if (stateUI.activeChapterIndex > 0) {
        const nextIdx = stateUI.activeChapterIndex - 1;
        loadChapter(nextIdx, 0);
        StorageSync.saveProgress(stateUI.activeBookId, nextIdx, 0);
      }
    });

    $('nextChapterBtn').addEventListener('click', () => {
      const book = StorageSync.getBook(stateUI.activeBookId);
      if (book && stateUI.activeChapterIndex < book.chapters.length - 1) {
        const nextIdx = stateUI.activeChapterIndex + 1;
        loadChapter(nextIdx, 0);
        StorageSync.saveProgress(stateUI.activeBookId, nextIdx, 0);
      }
    });

    $('toggleBilingualBtn').addEventListener('click', () => {
      stateUI.bilingualMode = !stateUI.bilingualMode;
      $('toggleBilingualBtn').classList.toggle('active-toggle', stateUI.bilingualMode);
      if (stateUI.bilingualMode) {
        document.querySelectorAll('.para-translation').forEach((el) => {
          if (el.textContent.trim()) el.style.display = 'block';
        });
        batchTranslateCurrentChapter();
      } else {
        document.querySelectorAll('.para-translation').forEach((el) => {
          el.style.display = 'none';
        });
      }
    });

    $('translateVisibleChapterBtn').addEventListener('click', () => {
      stateUI.bilingualMode = true;
      $('toggleBilingualBtn').classList.add('active-toggle');
      batchTranslateCurrentChapter();
    });

    $('quickFontDecBtn').addEventListener('click', async () => {
      const s = StorageSync.getSettings();
      const nextSize = Math.max(14, (s.fontSize || 19) - 1);
      await StorageSync.updateSettings({ fontSize: nextSize });
      applyVisualSettings();
      showToast(`字體大小：${nextSize}px`);
    });

    $('quickFontIncBtn').addEventListener('click', async () => {
      const s = StorageSync.getSettings();
      const nextSize = Math.min(30, (s.fontSize || 19) + 1);
      await StorageSync.updateSettings({ fontSize: nextSize });
      applyVisualSettings();
      showToast(`字體大小：${nextSize}px`);
    });

    // Scroll Progress Tracking
    $('mainStage').addEventListener('scroll', () => {
      if (stateUI.currentView !== 'reader' || !stateUI.activeBookId) return;
      const pct = updateScrollIndicator();
      if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
      scrollSaveTimer = setTimeout(() => {
        if (stateUI.currentView === 'reader' && stateUI.activeBookId) {
          StorageSync.saveProgress(stateUI.activeBookId, stateUI.activeChapterIndex, pct);
        }
      }, 650);
    });

    // Word/Phrase Selection Events (Mouse & Mobile Touch)
    document.addEventListener('mouseup', (e) => {
      if (e.target.closest('#selectionPopover')) return;
      setTimeout(handleSelectionChange, 30);
    });

    document.addEventListener('touchend', (e) => {
      if (e.target.closest('#selectionPopover')) return;
      if (selectionDebounce) clearTimeout(selectionDebounce);
      selectionDebounce = setTimeout(handleSelectionChange, 220);
    });

    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest('#selectionPopover')) {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) hideSelectionPopover();
      }
    });

    // Popover Actions
    $('popoverCloseBtn').addEventListener('click', hideSelectionPopover);

    $('popoverSpeakBtn').addEventListener('click', () => {
      const book = StorageSync.getBook(stateUI.activeBookId);
      speakText(stateUI.activeSelection.text, book && book.language);
    });

    $('popoverSaveVocabBtn').addEventListener('click', async () => {
      const sel = stateUI.activeSelection;
      if (!sel.text) return;
      const book = StorageSync.getBook(stateUI.activeBookId);
      await StorageSync.addVocabItem({
        word: sel.text,
        meaning: sel.meaning || $('popoverResultText').textContent,
        context: sel.context,
        bookTitle: book ? book.title : '',
        language: book ? book.language : 'en'
      });
      updateVocabBadge();
      showToast('⭐ 已加入同步生字本！');
    });

    $('popoverAiExplainBtn').addEventListener('click', async () => {
      const sel = stateUI.activeSelection;
      if (!sel.text) return;
      const box = $('popoverExplainText');
      box.classList.add('visible');
      box.textContent = '🧠 AI 正在分析語境與文法結構...';
      try {
        const settings = StorageSync.getSettings();
        const explanation = await TranslatorEngine.explainGrammarAndContext(
          sel.text,
          sel.context,
          settings
        );
        box.textContent = explanation;
      } catch (err) {
        box.textContent = '⚠️ 解析失敗：' + err.message;
      }
    });

    // Flashcards & Vocab Export
    $('toggleFlashcardBtn').addEventListener('click', () => {
      const list = StorageSync.getVocabList();
      if (list.length === 0) {
        showToast('請先在閱讀時收藏至少一個生字');
        return;
      }
      stateUI.flashcardOpen = !stateUI.flashcardOpen;
      stateUI.flashcardFlipped = false;
      $('flashcardStage').classList.toggle('visible', stateUI.flashcardOpen);
      if (stateUI.flashcardOpen) renderFlashcard();
    });

    $('flashcardBox').addEventListener('click', () => {
      stateUI.flashcardFlipped = !stateUI.flashcardFlipped;
      renderFlashcard();
    });

    $('prevFlashcardBtn').addEventListener('click', () => {
      stateUI.flashcardIndex--;
      stateUI.flashcardFlipped = false;
      renderFlashcard();
    });

    $('nextFlashcardBtn').addEventListener('click', () => {
      stateUI.flashcardIndex++;
      stateUI.flashcardFlipped = false;
      renderFlashcard();
    });

    $('speakFlashcardBtn').addEventListener('click', () => {
      const list = StorageSync.getVocabList();
      if (list[stateUI.flashcardIndex]) {
        speakText(list[stateUI.flashcardIndex].word, list[stateUI.flashcardIndex].language);
      }
    });

    $('exportVocabMdBtn').addEventListener('click', () => {
      const list = StorageSync.getVocabList();
      if (list.length === 0) return showToast('生字本目前為空');
      const lines = ['# 閱譯 LingoRead 生字本\n'];
      for (const v of list) {
        lines.push(`## ${v.word}`);
        lines.push(`- **釋義**：${v.meaning.replace(/\n/g, ' ')}`);
        if (v.context) lines.push(`- **原句**：*${v.context}*`);
        if (v.bookTitle) lines.push(`- **來源**：《${v.bookTitle}》`);
        lines.push('');
      }
      downloadFile('lingoread-vocab.md', lines.join('\n'), 'text/markdown;charset=utf-8');
    });

    $('exportVocabCsvBtn').addEventListener('click', () => {
      const list = StorageSync.getVocabList();
      if (list.length === 0) return showToast('生字本目前為空');
      const rows = list.map((v) => {
        const front = `"${v.word.replace(/"/g, '""')}"`;
        const back = `"${(v.meaning + (v.context ? '\n\n例句: ' + v.context : '')).replace(/"/g, '""')}"`;
        return `${front},${back}`;
      });
      downloadFile('lingoread-anki.csv', '\uFEFF' + rows.join('\n'), 'text/csv;charset=utf-8');
    });

    // Sync Modal Save & Backup
    $('saveAndTriggerSyncBtn').addEventListener('click', async () => {
      StorageSync.updateDeviceMeta({
        deviceName: $('deviceNameInput').value.trim() || '我的裝置',
        gistToken: $('gistTokenInput').value.trim(),
        gistId: $('gistIdInput').value.trim()
      });
      try {
        await StorageSync.syncNow();
        $('gistIdInput').value = StorageSync.getDeviceMeta().gistId || '';
        renderLibrary();
        updateVocabBadge();
        showToast('✅ 同步設定已儲存並完成雙向同步！');
      } catch (err) {
        alert('同步發生錯誤：' + err.message);
      }
    });

    $('exportBackupJsonBtn').addEventListener('click', () => {
      const json = StorageSync.exportFullStateJson();
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadFile(`lingoread-sync-backup-${dateStr}.json`, json, 'application/json;charset=utf-8');
    });

    $('importBackupJsonInput').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const txt = await f.text();
        await StorageSync.importFullStateJson(txt);
        renderLibrary();
        updateVocabBadge();
        applyVisualSettings();
        showToast('✅ 備份資料已成功合併匯入');
      } catch (err) {
        alert('匯入失敗：檔案格式不正確');
      }
      e.target.value = '';
    });

    // AI Presets & Appearance Settings
    let selectedPresetTemp = StorageSync.getSettings().aiPreset || 'free_builtin';

    document.querySelectorAll('[data-preset]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const pid = chip.dataset.preset;
        const p = TranslatorEngine.PRESETS[pid];
        if (!p) return;
        selectedPresetTemp = pid;
        $('aiBaseUrlInput').value = p.baseUrl;
        $('aiModelInput').value = p.model;
        highlightPresetChip(pid);
      });
    });

    document.querySelectorAll('[data-set-theme]').forEach((swatch) => {
      swatch.addEventListener('click', async () => {
        await StorageSync.updateSettings({ theme: swatch.dataset.setTheme });
        applyVisualSettings();
      });
    });

    $('lineHeightRange').addEventListener('input', (e) => {
      $('lineHeightLabel').textContent = e.target.value;
    });

    $('testAiConnectionBtn').addEventListener('click', async () => {
      const tempSettings = {
        targetLang: $('targetLangSelect').value,
        aiPreset: selectedPresetTemp,
        aiBaseUrl: $('aiBaseUrlInput').value.trim(),
        aiApiKey: $('aiApiKeyInput').value.trim(),
        aiModel: $('aiModelInput').value.trim()
      };
      const btn = $('testAiConnectionBtn');
      btn.textContent = '⏳ 測試連線中...';
      try {
        const res = await TranslatorEngine.translateParagraph(
          'Hello from Macau! Reading across computer and mobile is seamless.',
          tempSettings
        );
        alert(`✅ 連線成功！\n使用引擎：${res.engine}\n測試譯文：${res.text}`);
      } catch (err) {
        alert(`❌ 連線失敗：\n${err.message}\n\n請檢查 API Key 是否正確，或先切換至「🆓 免 Key 開箱即用翻譯」。`);
      } finally {
        btn.textContent = '🧪 測試翻譯連線';
      }
    });

    $('saveSettingsBtn').addEventListener('click', async () => {
      selectedPresetTemp =
        document.querySelector('[data-preset].selected')?.dataset.preset || selectedPresetTemp;
      await StorageSync.updateSettings({
        targetLang: $('targetLangSelect').value,
        aiPreset: selectedPresetTemp,
        aiBaseUrl: $('aiBaseUrlInput').value.trim(),
        aiApiKey: $('aiApiKeyInput').value.trim(),
        aiModel: $('aiModelInput').value.trim(),
        syncApiKey: $('syncApiKeyCheckbox').checked,
        fontFamily: $('fontFamilySelect').value,
        lineHeight: Number($('lineHeightRange').value)
      });
      applyVisualSettings();
      $('settingsModal').classList.remove('open');
      showToast('✅ AI 翻譯引擎與外觀設定已儲存');
    });

    // Cross-Device Progress Handoff Banner
    $('syncResumeJumpBtn').addEventListener('click', () => {
      const p = stateUI.pendingRemoteProgress;
      $('syncResumeBanner').classList.remove('visible');
      if (p) {
        openBook(p.bookId, p.chapterIndex, p.scrollPercent);
      }
    });

    $('syncResumeDismissBtn').addEventListener('click', () => {
      $('syncResumeBanner').classList.remove('visible');
    });
  }

  // =========================================================================
  // Initialization
  // =========================================================================
  async function bootstrap() {
    StorageSync.onStatusChange(({ stateCode, label }) => {
      const dot = $('syncStatusDot');
      dot.className = 'sync-dot';
      if (stateCode === 'online') dot.classList.add('online');
      if (stateCode === 'syncing') dot.classList.add('syncing');
      $('syncStatusLabel').textContent = label;
    });

    StorageSync.onRemoteProgress((prog, book) => {
      stateUI.pendingRemoteProgress = prog;
      $('syncResumeText').textContent =
        `📱 ${prog.deviceName || '另一台裝置'} 剛讀到《${book.title}》第 ${(prog.chapterIndex || 0) + 1} 章 (${Math.round(prog.scrollPercent || 0)}%)`;
      $('syncResumeBanner').classList.add('visible');
      if (stateUI.currentView === 'library') renderLibrary();
    });

    bindEvents();
    await StorageSync.init();
    applyVisualSettings();
    renderLibrary();
    updateVocabBadge();

    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
