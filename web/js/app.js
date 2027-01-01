// LingoRead Main UI Controller (v4 Editorial Edition)
// Coordinates Tactile Bookshelf, 3-Way Bilingual Reader, Quick Typography Menu, Focus Mode, Word Popover, TTS, Flashcards & Sync

(function () {
  const stateUI = {
    currentView: 'library',
    activeBookId: null,
    activeChapterIndex: 0,
    displayMode: 'orig', // 'orig' | 'bilingual' | 'trans'
    focusMode: false,
    batchTranslating: false,
    libraryFilter: 'ALL',
    librarySearch: '',
    vocabSearch: '',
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
    } else if (/[\u3040-\u30ff]/i.test(text) || langHint === 'ja') {
      utter.lang = 'ja-JP';
    } else if (/[\u4e00-\u9fff]/.test(text)) {
      utter.lang = 'zh-HK';
    } else {
      utter.lang = 'en-US';
    }
    utter.rate = 0.96;
    window.speechSynthesis.speak(utter);
  }

  // Apply Visual Theme & Editorial Typography Variables
  function applyVisualSettings() {
    const s = StorageSync.getSettings();
    const theme = s.theme || 'sepia';
    const fontSize = s.fontSize || 19;
    const lineHeight = s.lineHeight || 1.85;
    const pageWidth = s.pageWidth || '780px';
    const textAlign = s.textAlign || 'justify';

    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.setProperty('--reader-font-size', fontSize + 'px');
    document.documentElement.style.setProperty('--reader-line-height', String(lineHeight));
    document.documentElement.style.setProperty('--reader-width', pageWidth);
    document.documentElement.style.setProperty('--reader-text-align', textAlign);

    const family =
      s.fontFamily === 'sans'
        ? '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif'
        : '"Literata", "Iowan Old Style", Georgia, "Noto Serif TC", "Songti TC", "PMingLiU", serif';
    document.documentElement.style.setProperty('--reader-font-family', family);

    if ($('fontSizeReadout')) $('fontSizeReadout').textContent = fontSize + 'px';

    document.querySelectorAll('[data-set-theme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.setTheme === theme);
    });
    document.querySelectorAll('#pageWidthGroup [data-width]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.width === pageWidth);
    });
    document.querySelectorAll('#textAlignGroup [data-align]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.align === textAlign);
    });
  }

  function setFocusMode(enabled) {
    stateUI.focusMode = Boolean(enabled);
    document.body.classList.toggle('focus-mode', stateUI.focusMode);
    const btn = $('toggleFocusModeBtn');
    if (btn) btn.classList.toggle('accent-subtle', stateUI.focusMode);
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

    if (viewName !== 'reader' && stateUI.focusMode) {
      setFocusMode(false);
    }

    stateUI.currentView = viewName;
    document.querySelectorAll('.view-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `view-${viewName}`);
    });
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === viewName);
    });

    hideSelectionPopover();
    $('typoPopover')?.classList.remove('open');

    if (viewName === 'library') renderLibrary();
    if (viewName === 'vocab') renderVocab();
  }

  // =========================================================================
  // 1. Library View (Continue Spotlight + Search/Filter + 3D Book Cards)
  // =========================================================================
  function renderContinueSpotlight(allBooks) {
    const spot = $('continueReadingSpot');
    if (!spot) return;

    let latestBook = null;
    let latestProg = null;

    for (const b of allBooks) {
      const p = StorageSync.getProgress(b.id);
      if (p && p.updatedAt > 0) {
        if (!latestProg || p.updatedAt > latestProg.updatedAt) {
          latestProg = p;
          latestBook = b;
        }
      }
    }

    if (!latestBook || !latestProg) {
      spot.style.display = 'none';
      return;
    }

    const totalCh = (latestBook.chapters && latestBook.chapters.length) || 1;
    const chIdx = Math.min(latestProg.chapterIndex || 0, totalCh - 1);
    const chTitle = (latestBook.chapters[chIdx] && latestBook.chapters[chIdx].title) || `第 ${chIdx + 1} 章`;
    const overallPct = Math.min(
      100,
      Math.round(((chIdx + (latestProg.scrollPercent || 0) / 100) / totalCh) * 100)
    );
    const initialChar = (latestBook.title || 'B').trim().charAt(0).toUpperCase();

    spot.style.display = 'flex';
    spot.innerHTML = `
      <div class="spotlight-left">
        <div class="spotlight-mini-cover" style="background: linear-gradient(145deg, ${escapeHtml(latestBook.coverColor || '#1e3a5f')}, #0f172a);">
          ${escapeHtml(initialChar)}
        </div>
        <div class="spotlight-info">
          <div class="spotlight-tag">CONTINUE READING · 繼續上次閱讀 (${overallPct}%)</div>
          <div class="spotlight-title">${escapeHtml(latestBook.title)}</div>
          <div class="spotlight-sub">${escapeHtml(chTitle)} · 最後更新於 ${escapeHtml(latestProg.deviceName || '本機')}</div>
        </div>
      </div>
      <button class="icon-btn primary" id="spotlightResumeBtn">接續閱讀 →</button>
    `;

    spot.querySelector('#spotlightResumeBtn').addEventListener('click', () => {
      openBook(latestBook.id);
    });
  }

  function renderLibrary() {
    const grid = $('booksGrid');
    const allBooks = StorageSync.getBooks();
    renderContinueSpotlight(allBooks);

    const q = stateUI.librarySearch.trim().toLowerCase();
    const fmtFilter = stateUI.libraryFilter;

    const filtered = allBooks.filter((b) => {
      const fmt = (b.format || 'TXT').toUpperCase();
      if (fmtFilter === 'PDF' && fmt !== 'PDF') return false;
      if (fmtFilter === 'EPUB' && fmt !== 'EPUB') return false;
      if (fmtFilter === 'TEXT' && (fmt === 'PDF' || fmt === 'EPUB')) return false;

      if (q) {
        const hay = `${b.title || ''} ${b.author || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:52px 20px;color:var(--text-secondary);">
        ${allBooks.length === 0
          ? '書櫃目前是空的，請點擊上方「匯入書籍」或「貼上文章」開始閱讀！'
          : '找不到符合篩選條件的書籍'}
      </div>`;
      return;
    }

    grid.innerHTML = '';
    for (const book of filtered) {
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
        <div class="book-cover" style="background: linear-gradient(140deg, ${escapeHtml(book.coverColor || '#1e3a5f')} 0%, #111827 100%);">
          <span class="book-badge">${escapeHtml(book.format || 'BOOK')} · ${totalCh} 章</span>
          <div class="book-cover-title">${escapeHtml(book.title)}</div>
        </div>
        <div class="book-card-body">
          <div class="book-meta">
            <span class="book-author-name">${escapeHtml(book.author || '未知作者')}</span>
            <span style="font-weight:700;color:var(--accent);font-variant-numeric:tabular-nums;">${overallPct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${overallPct}%;"></div>
          </div>
          <div class="book-card-footer">
            <span>${prog.updatedAt ? `${escapeHtml(prog.deviceName || '本機')} · 第 ${chIdx + 1} 章` : '點擊開始閱讀'}</span>
            <button class="delete-book-btn" data-del-book="${escapeHtml(book.id)}" title="移除書籍">移除</button>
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
  // 2. Reader View & 3-Way Bilingual Display ('orig' | 'bilingual' | 'trans')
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

    const sel = $('chapterSelect');
    sel.innerHTML = '';
    book.chapters.forEach((ch, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `${idx + 1}. ${ch.title}`;
      sel.appendChild(opt);
    });

    if ($('bookRunningTitle')) {
      $('bookRunningTitle').textContent = `${book.title}${book.author ? ' · ' + book.author : ''}`;
    }

    switchView('reader');
    loadChapter(chIdx, targetPct);
  }

  function applyDisplayModeToDom() {
    const mode = stateUI.displayMode;
    document.querySelectorAll('#displayModeGroup [data-disp-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dispMode === mode);
    });

    const container = $('readerParagraphs');
    if (!container) return;
    container.classList.toggle('mode-trans-only', mode === 'trans');

    if (mode === 'orig') {
      container.querySelectorAll('.para-translation').forEach((el) => {
        if (el.dataset.manualOpen !== '1') {
          el.style.display = 'none';
        }
      });
    } else {
      container.querySelectorAll('.para-translation').forEach((el) => {
        if (el.textContent.trim()) el.style.display = 'block';
      });
      batchTranslateCurrentChapter();
    }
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
    container.classList.toggle('mode-trans-only', stateUI.displayMode === 'trans');

    const showTransByDefault = stateUI.displayMode === 'bilingual' || stateUI.displayMode === 'trans';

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

      block.innerHTML = `
        <div class="para-orig-row">
          <div class="para-orig-text">${escapeHtml(paraText)}</div>
          <div class="para-side-actions ${cached ? 'has-trans' : ''}" id="para-actions-${pIdx}">
            <button class="para-action-pill" data-speak-idx="${pIdx}" title="朗讀此段原文">🔊</button>
            <button class="para-action-pill ${cached ? 'active-pill' : ''}" data-trans-idx="${pIdx}" title="翻譯或切換此段雙語對照">譯</button>
          </div>
        </div>
        <div class="para-translation" id="para-trans-${pIdx}" style="display:${showTransByDefault && cached ? 'block' : 'none'};">
          ${cached ? escapeHtml(cached.text) : ''}
        </div>
      `;

      block.querySelector('[data-speak-idx]').addEventListener('click', (e) => {
        e.stopPropagation();
        speakText(paraText, book.language);
      });

      block.querySelector('[data-trans-idx]').addEventListener('click', (e) => {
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

    const stage = $('mainStage');
    requestAnimationFrame(() => {
      const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
      stage.scrollTop = (restoreScrollPercent / 100) * maxScroll;
      updateScrollIndicator();
    });

    if (showTransByDefault) {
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
        const willOpen = transBox.style.display === 'none';
        transBox.style.display = willOpen ? 'block' : 'none';
        transBox.dataset.manualOpen = willOpen ? '1' : '0';
      }
      return;
    }

    transBox.style.display = 'block';
    transBox.dataset.manualOpen = '1';
    transBox.classList.add('loading');
    transBox.textContent = '正在翻譯段落...';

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
        const actionsWrap = $(`para-actions-${paraIndex}`);
        if (actionsWrap) actionsWrap.classList.add('has-trans');
        const btn = document.querySelector(`[data-trans-idx="${paraIndex}"]`);
        if (btn) btn.classList.add('active-pill');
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
    const origHtml = btn.innerHTML;
    btn.textContent = '⏳ 翻譯本章中...';

    try {
      for (let i = 0; i < chapter.paragraphs.length; i++) {
        if (stateUI.activeBookId !== book.id || stateUI.activeChapterIndex !== chIdx) break;
        if (stateUI.displayMode === 'orig') break;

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
      btn.innerHTML = origHtml;
    }
  }

  function updateScrollIndicator() {
    if (stateUI.currentView !== 'reader' || !stateUI.activeBookId) return 0;
    const stage = $('mainStage');
    const maxScroll = Math.max(1, stage.scrollHeight - stage.clientHeight);
    const pct = Math.min(100, Math.max(0, (stage.scrollTop / maxScroll) * 100));
    $('readingPercentText').textContent = Math.round(pct) + '%';
    const hairline = $('readingHairlineFill');
    if (hairline) hairline.style.width = pct.toFixed(1) + '%';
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
      const popWidth = Math.min(400, window.innerWidth - 24);
      let left = rect.left + rect.width / 2 - popWidth / 2;
      left = Math.max(12, Math.min(left, window.innerWidth - popWidth - 12));
      let top = rect.bottom + 12;
      if (top + 230 > window.innerHeight) {
        top = Math.max(12, rect.top - 195);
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
    $('vocabCountBadge').textContent = String(count);
  }

  function renderVocab() {
    updateVocabBadge();
    const allItems = StorageSync.getVocabList();
    const q = stateUI.vocabSearch.trim().toLowerCase();
    const list = q
      ? allItems.filter((v) =>
          `${v.word || ''} ${v.meaning || ''} ${v.context || ''} ${v.bookTitle || ''}`
            .toLowerCase()
            .includes(q)
        )
      : allItems;

    const container = $('vocabList');

    if (allItems.length === 0) {
      $('flashcardStage').classList.remove('visible');
      container.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:52px 20px;color:var(--text-secondary);">
        生字本目前還沒有收藏。在閱讀器中<strong>反白任意單字或佳句</strong>，點選浮動卡上的「⭐ 收藏」即可跨裝置同步複習！
      </div>`;
      return;
    }

    if (list.length === 0) {
      container.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:42px 20px;color:var(--text-secondary);">
        找不到符合「${escapeHtml(stateUI.vocabSearch)}」的生字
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
          <div style="display:flex;gap:5px;">
            <button class="mini-btn" data-speak-vocab="${escapeHtml(item.id)}" title="發音">🔊</button>
            <button class="mini-btn" data-del-vocab="${escapeHtml(item.id)}" title="刪除">移除</button>
          </div>
        </div>
        <div class="vocab-meaning">${escapeHtml(item.meaning)}</div>
        ${item.context ? `<div class="vocab-context">“${escapeHtml(item.context)}”</div>` : ''}
        <div style="font-size:11.5px;color:var(--text-muted);margin-top:auto;">出自：《${escapeHtml(item.bookTitle || '閱讀器收藏')}》</div>
      `;

      card.querySelector('[data-speak-vocab]').addEventListener('click', () => {
        speakText(item.word, item.language);
      });
      card.querySelector('[data-del-vocab]').addEventListener('click', () => {
        StorageSync.deleteVocabItem(item.id).then(() => {
          renderVocab();
          showToast('已移除生字');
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
      <div style="white-space:pre-wrap;margin-bottom:10px;">${escapeHtml(item.meaning)}</div>
      ${item.context ? `<div style="font-family:'Literata',Georgia,serif;font-size:13.5px;color:var(--text-secondary);font-style:italic;">“${escapeHtml(item.context)}”</div>` : ''}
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
  // 5. Modals: Firebase Google Account Cloud Sync & Macau Free AI Settings
  // =========================================================================
  const CLOUD_PWA_URL = 'https://594siscon.github.io/lingoread/';
  const GOOGLE_UID_SECURITY_RULES = `{
  "rules": {
    "users": {
      "$uid": {
        ".read": "auth != null && auth.uid === $uid",
        ".write": "auth != null && auth.uid === $uid"
      }
    }
  }
}`;

  function buildActiveMobileSetupUrl(preferBaseUrl) {
    const meta = StorageSync.getDeviceMeta();
    const base = preferBaseUrl ||
      (window.location.hostname.endsWith('github.io') ? (window.location.origin + window.location.pathname) : CLOUD_PWA_URL);
    const defCfg = (window.FirebaseSyncAdapter && window.FirebaseSyncAdapter.DEFAULT_FIREBASE_CONFIG) || {};
    // If using the built-in default Firebase project, the clean cloud URL itself already has it pre-configured!
    if (meta.fbDatabaseUrl === defCfg.databaseURL && meta.fbApiKey === defCfg.apiKey) {
      return base.split('#')[0];
    }
    if (meta.fbDatabaseUrl && meta.fbApiKey && window.FirebaseSyncAdapter) {
      return FirebaseSyncAdapter.buildMobileSetupUrl(base, {
        databaseURL: meta.fbDatabaseUrl,
        apiKey: meta.fbApiKey,
        authDomain: meta.fbAuthDomain || '',
        projectId: meta.fbProjectId || ''
      });
    }
    return base;
  }

  function renderGoogleAuthCardState() {
    const configured = StorageSync.hasFirebaseProjectConfig();
    const user = StorageSync.getGoogleUser();

    $('googleConfigMissingHint').style.display = configured ? 'none' : 'block';

    if (user) {
      $('googleSignedOutBox').style.display = 'none';
      $('googleSignedInBox').style.display = 'block';
      $('googleProfileName').textContent = user.displayName || 'Google 使用者';
      $('googleProfileEmail').textContent = user.email || '';

      const avatarImg = $('googleProfileAvatar');
      const avatarFallback = $('googleProfileFallback');
      if (user.photoURL) {
        avatarImg.src = user.photoURL;
        avatarImg.style.display = 'block';
        avatarFallback.style.display = 'none';
        avatarImg.onerror = () => {
          avatarImg.style.display = 'none';
          avatarFallback.style.display = 'flex';
        };
      } else {
        avatarImg.style.display = 'none';
        avatarFallback.style.display = 'flex';
        avatarFallback.textContent = (user.displayName || user.email || 'G').charAt(0).toUpperCase();
      }
    } else {
      $('googleSignedOutBox').style.display = 'block';
      $('googleSignedInBox').style.display = 'none';
    }

    // Auto-collapse raw Firebase setup details once configured so Google Account card stays front and center
    const detailsEl = $('fbConfigDetails');
    if (detailsEl) {
      detailsEl.open = !configured;
    }
  }

  async function refreshSyncModalQr() {
    const configured = StorageSync.hasFirebaseProjectConfig();
    const info = (await StorageSync.probeLanServer()) || StorageSync.getLanInfo();
    const wrap = $('lanIpSelectorWrap');

    if (configured) {
      const cloudSetupUrl = buildActiveMobileSetupUrl(CLOUD_PWA_URL);
      $('qrSectionTitle').textContent = '📱 手機掃碼免打字帶入設定 → 點擊 Google 登入即同步';
      $('qrSectionDesc').innerHTML =
        '用手機相機掃描下方 QR Code 開啟雲端版閱讀器，手機會<strong>自動帶入您的 Firebase 專案設定</strong>，接著在手機點一下「<strong>使用 Google 帳號登入</strong>」即可完成雙向同步！';
      renderQrForUrl(cloudSetupUrl, '手機掃碼後登入同一個 Google 帳號即可跨 4G/5G/Wi-Fi 同步');

      if (info && info.lanUrls && info.lanUrls.length > 0) {
        const lanSetupUrl = buildActiveMobileSetupUrl(info.lanUrls[0] + '/');
        wrap.innerHTML =
          `<button class="mini-btn" style="margin:3px;" id="pickCloudQrBtn">🌐 雲端版 Google 登入碼 (推薦)</button>` +
          `<button class="mini-btn" style="margin:3px;" id="pickLanQrBtn">🏠 區網版 (${escapeHtml(info.lanUrls[0])})</button>`;
        $('pickCloudQrBtn')?.addEventListener('click', () =>
          renderQrForUrl(cloudSetupUrl, '手機掃碼後登入同一個 Google 帳號即可跨 4G/5G/Wi-Fi 同步')
        );
        $('pickLanQrBtn')?.addEventListener('click', () =>
          renderQrForUrl(lanSetupUrl, info.lanUrls[0])
        );
      } else {
        wrap.textContent = '提示：手機登入後可點選瀏覽器「加入主畫面」當作原生 App 使用';
      }
      return;
    }

    $('qrSectionTitle').textContent = '📱 手機開啟閱讀器 QR Code';
    $('qrSectionDesc').innerHTML =
      '完成上方 Firebase 專案設定後，此 QR Code 將自動附帶專案參數供手機一掃登入 Google；未設定前仍可於同 Wi-Fi 掃碼連線本地伺服器：';
    const isFileProtocol = window.location.protocol === 'file:';
    const urls = (info && info.lanUrls && info.lanUrls.length > 0)
      ? info.lanUrls
      : (isFileProtocol ? ['http://localhost:8787'] : [window.location.origin + window.location.pathname]);

    renderQrForUrl(urls[0]);
    wrap.textContent = info
      ? `電腦區網主機：${info.machineName}`
      : '請先於上方貼上 firebaseConfig 以啟用 Google 帳號跨裝置同步';
  }

  async function openSyncModal() {
    const meta = StorageSync.getDeviceMeta();
    $('deviceNameInput').value = meta.deviceName || '';
    $('fbDatabaseUrlInput').value = meta.fbDatabaseUrl || '';
    $('fbApiKeyInput').value = meta.fbApiKey || '';
    $('fbAuthDomainInput').value = meta.fbAuthDomain || '';
    $('fbRawConfigInput').value = '';
    renderGoogleAuthCardState();
    $('syncModal').classList.add('open');
    await refreshSyncModalQr();
  }

  function renderQrForUrl(url, displayCaption) {
    $('lanUrlText').textContent = displayCaption || url;
    $('lanQrSvgBox').innerHTML = QrCodeSvg.renderSvg(url, 184);
  }

  function openSettingsModal() {
    const s = StorageSync.getSettings();
    $('targetLangSelect').value = s.targetLang || '繁體中文';
    $('aiBaseUrlInput').value = s.aiBaseUrl || '';
    $('aiApiKeyInput').value = s.aiApiKey || '';
    $('aiModelInput').value = s.aiModel || '';
    $('syncApiKeyCheckbox').checked = s.syncApiKey !== false;
    $('fontFamilySelect').value = s.fontFamily || 'serif';
    $('lineHeightRange').value = String(s.lineHeight || 1.85);
    $('lineHeightLabel').textContent = String(s.lineHeight || 1.85);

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
    $('brandHomeTrigger')?.addEventListener('click', () => switchView('library'));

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

    // Library Filter Pills & Search
    document.querySelectorAll('#libraryFormatFilters [data-filter]').forEach((pill) => {
      pill.addEventListener('click', () => {
        stateUI.libraryFilter = pill.dataset.filter;
        document.querySelectorAll('#libraryFormatFilters [data-filter]').forEach((p) => {
          p.classList.toggle('active', p === pill);
        });
        renderLibrary();
      });
    });

    $('librarySearchInput')?.addEventListener('input', (e) => {
      stateUI.librarySearch = e.target.value || '';
      renderLibrary();
    });

    $('vocabSearchInput')?.addEventListener('input', (e) => {
      stateUI.vocabSearch = e.target.value || '';
      renderVocab();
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

    // Reader Chapter Controls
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

    // 3-Way Display Mode Switch ('orig' | 'bilingual' | 'trans')
    document.querySelectorAll('#displayModeGroup [data-disp-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stateUI.displayMode = btn.dataset.dispMode;
        applyDisplayModeToDom();
      });
    });

    $('translateVisibleChapterBtn').addEventListener('click', () => {
      if (stateUI.displayMode === 'orig') {
        stateUI.displayMode = 'bilingual';
      }
      applyDisplayModeToDom();
    });

    // Quick Aa Typography Popover
    $('toggleTypoMenuBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      $('typoPopover').classList.toggle('open');
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.typo-dropdown-wrap')) {
        $('typoPopover')?.classList.remove('open');
      }
    });

    $('quickFontDecBtn').addEventListener('click', async () => {
      const s = StorageSync.getSettings();
      const nextSize = Math.max(14, (s.fontSize || 19) - 1);
      await StorageSync.updateSettings({ fontSize: nextSize });
      applyVisualSettings();
    });

    $('quickFontIncBtn').addEventListener('click', async () => {
      const s = StorageSync.getSettings();
      const nextSize = Math.min(30, (s.fontSize || 19) + 1);
      await StorageSync.updateSettings({ fontSize: nextSize });
      applyVisualSettings();
    });

    document.querySelectorAll('#pageWidthGroup [data-width]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await StorageSync.updateSettings({ pageWidth: btn.dataset.width });
        applyVisualSettings();
      });
    });

    document.querySelectorAll('#textAlignGroup [data-align]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await StorageSync.updateSettings({ textAlign: btn.dataset.align });
        applyVisualSettings();
      });
    });

    // Focus Mode Toggle & Esc shortcut
    $('toggleFocusModeBtn')?.addEventListener('click', () => {
      setFocusMode(!stateUI.focusMode);
      showToast(stateUI.focusMode ? '已進入專注閱讀模式（按 Esc 或再點一次退出）' : '已退出專注模式');
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (stateUI.focusMode) setFocusMode(false);
        hideSelectionPopover();
        $('typoPopover')?.classList.remove('open');
      }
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
      box.textContent = '✨ AI 正在分析語境與文法結構...';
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

    // Auto-parse full firebaseConfig snippet from either fbRawConfigInput or fbDatabaseUrlInput
    function tryAutoFillFirebaseFields(rawText) {
      if (!rawText || !window.FirebaseSyncAdapter) return false;
      if (rawText.includes('apiKey') || rawText.includes('databaseURL') || rawText.includes('projectId')) {
        const parsed = FirebaseSyncAdapter.parseFirebaseInput(rawText);
        if (parsed) {
          if (parsed.databaseURL) $('fbDatabaseUrlInput').value = parsed.databaseURL;
          if (parsed.apiKey) $('fbApiKeyInput').value = parsed.apiKey;
          if (parsed.authDomain) $('fbAuthDomainInput').value = parsed.authDomain;
          showToast('✨ 已自動拆解填入 Firebase 設定欄位！');
          return true;
        }
      }
      return false;
    }

    $('fbRawConfigInput')?.addEventListener('input', (e) => {
      tryAutoFillFirebaseFields(e.target.value || '');
    });

    $('fbDatabaseUrlInput')?.addEventListener('input', (e) => {
      const val = e.target.value || '';
      if (!tryAutoFillFirebaseFields(val)) {
        const m = val.trim().match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
        if (m && !$('fbAuthDomainInput').value.trim()) {
          $('fbAuthDomainInput').value = `${m[1]}.firebaseapp.com`;
        }
      }
    });

    $('copyAuthDomainBtn')?.addEventListener('click', async () => {
      const host = window.location.hostname.endsWith('github.io') ? window.location.hostname : '594siscon.github.io';
      try {
        await navigator.clipboard.writeText(host);
        showToast(`已複製網域：${host}`);
      } catch (_) {
        prompt('請複製授權網域：', host);
      }
    });

    $('copyUidRulesBtn')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(GOOGLE_UID_SECURITY_RULES);
        showToast('✅ 已複製專屬 Google UID 安全規則！請貼至 Realtime Database -> Rules');
      } catch (_) {
        prompt('請複製以下安全規則：', GOOGLE_UID_SECURITY_RULES);
      }
    });

    $('saveDeviceNameBtn')?.addEventListener('click', () => {
      const name = $('deviceNameInput').value.trim() || '我的裝置';
      StorageSync.updateDeviceMeta({ deviceName: name });
      showToast(`裝置名稱已更新為「${name}」`);
    });

    function saveFirebaseInputsFromForm() {
      const rawSnippet = $('fbRawConfigInput').value.trim();
      if (rawSnippet) tryAutoFillFirebaseFields(rawSnippet);

      const dbUrl = $('fbDatabaseUrlInput').value.trim().replace(/\/+$/, '');
      const apiKey = $('fbApiKeyInput').value.trim();
      let authDomain = $('fbAuthDomainInput').value.trim();
      let projectId = '';

      const m = dbUrl.match(/^https:\/\/([a-z0-9-]+?)(-default-rtdb)?\./i);
      if (m) projectId = m[1];
      if (!authDomain && projectId) {
        authDomain = `${projectId}.firebaseapp.com`;
        $('fbAuthDomainInput').value = authDomain;
      }

      if (!dbUrl || !/^https:\/\/.+\.(firebaseio\.com|firebasedatabase\.app)$/i.test(dbUrl)) {
        throw new Error('請填寫正確的 Realtime Database URL（例如 https://xxx-default-rtdb.asia-southeast1.firebasedatabase.app）');
      }
      if (!apiKey) {
        throw new Error('Google 帳號登入需要 Firebase Web API Key（以 AIzaSy 開頭，可從專案設定的 firebaseConfig 複製）');
      }

      StorageSync.updateDeviceMeta({
        deviceName: $('deviceNameInput').value.trim() || StorageSync.getDeviceMeta().deviceName || '我的裝置',
        fbDatabaseUrl: dbUrl,
        fbApiKey: apiKey,
        fbAuthDomain: authDomain,
        fbProjectId: projectId
      });
    }

    async function triggerGoogleLoginFlow() {
      if (!StorageSync.hasFirebaseProjectConfig()) {
        try {
          saveFirebaseInputsFromForm();
        } catch (err) {
          $('fbConfigDetails').open = true;
          alert(err.message);
          return;
        }
      }

      const signInBtn = $('googleSignInBtn');
      const origHtml = signInBtn.innerHTML;
      signInBtn.disabled = true;
      signInBtn.textContent = '⏳ 正在開啟 Google 登入視窗...';

      try {
        await StorageSync.signInWithGoogle();
        renderGoogleAuthCardState();
        await refreshSyncModalQr();
        renderLibrary();
        updateVocabBadge();
        applyVisualSettings();
        showToast('✅ 已登入 Google 帳號並完成跨裝置雲端同步！');
      } catch (err) {
        alert('Google 登入失敗：\n' + (err.message || err));
      } finally {
        signInBtn.disabled = false;
        signInBtn.innerHTML = origHtml;
      }
    }

    $('googleSignInBtn')?.addEventListener('click', triggerGoogleLoginFlow);

    $('saveAndTriggerSyncBtn').addEventListener('click', async () => {
      try {
        saveFirebaseInputsFromForm();
        await StorageSync.initFirebaseProject();
        renderGoogleAuthCardState();
        await refreshSyncModalQr();
        if (!StorageSync.getGoogleUser()) {
          await triggerGoogleLoginFlow();
        } else {
          await StorageSync.syncNow();
          showToast('✅ Firebase 設定已更新並完成 Google 同步！');
        }
      } catch (err) {
        alert(err.message || err);
      }
    });

    $('googleSyncNowBtn')?.addEventListener('click', async () => {
      try {
        await StorageSync.syncNow();
        renderLibrary();
        updateVocabBadge();
        applyVisualSettings();
        showToast('🔄 已與 Google 雲端完成雙向同步！');
      } catch (err) {
        alert('同步失敗：' + err.message);
      }
    });

    $('googleSignOutBtn')?.addEventListener('click', async () => {
      await StorageSync.signOutGoogle();
      renderGoogleAuthCardState();
      showToast('已登出 Google 帳號');
    });

    $('copyFbPairLinkBtn')?.addEventListener('click', async () => {
      if (!StorageSync.hasFirebaseProjectConfig()) {
        showToast('請先完成 Firebase 專案設定');
        return;
      }
      const setupUrl = buildActiveMobileSetupUrl(CLOUD_PWA_URL);
      try {
        await navigator.clipboard.writeText(setupUrl);
        showToast('🔗 已複製手機快速設定連結！手機點開後按「使用 Google 帳號登入」即可');
      } catch (_) {
        prompt('請複製以下手機快速設定連結：', setupUrl);
      }
    });

    $('disconnectFbBtn')?.addEventListener('click', async () => {
      const defCfg = (window.FirebaseSyncAdapter && window.FirebaseSyncAdapter.DEFAULT_FIREBASE_CONFIG) || {};
      await StorageSync.signOutGoogle();
      StorageSync.updateDeviceMeta({
        fbDatabaseUrl: defCfg.databaseURL || '',
        fbApiKey: defCfg.apiKey || '',
        fbAuthDomain: defCfg.authDomain || '',
        fbProjectId: defCfg.projectId || ''
      });
      await StorageSync.initFirebaseProject();
      $('fbDatabaseUrlInput').value = defCfg.databaseURL || '';
      $('fbApiKeyInput').value = defCfg.apiKey || '';
      $('fbAuthDomainInput').value = defCfg.authDomain || '';
      $('fbRawConfigInput').value = '';
      renderGoogleAuthCardState();
      await refreshSyncModalQr();
      showToast('✅ 已還原為內建的預設 Firebase 雲端設定');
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
        alert(`❌ 連線失敗：\n${err.message}\n\n請檢查 API Key 是否正確，或先切換至「🆓 免 Key 快速翻譯」。`);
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
      showToast('✅ AI 翻譯引擎與排版設定已儲存');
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
    StorageSync.onStatusChange(({ stateCode, label, user }) => {
      const dot = $('syncStatusDot');
      dot.className = 'sync-dot';
      if (stateCode === 'online') dot.classList.add('online');
      if (stateCode === 'syncing') dot.classList.add('syncing');
      $('syncStatusLabel').textContent = label;

      const headerAvatar = $('headerUserAvatar');
      if (headerAvatar) {
        if (user && user.photoURL) {
          headerAvatar.src = user.photoURL;
          headerAvatar.style.display = 'block';
          headerAvatar.onerror = () => { headerAvatar.style.display = 'none'; };
        } else {
          headerAvatar.style.display = 'none';
        }
      }
    });

    StorageSync.onAuthChange(() => {
      if ($('syncModal')?.classList.contains('open')) {
        renderGoogleAuthCardState();
      }
    });

    StorageSync.onRemoteProgress((prog, book) => {
      stateUI.pendingRemoteProgress = prog;
      $('syncResumeText').textContent =
        `${prog.deviceName || '另一台裝置'} 剛讀到《${book.title}》第 ${(prog.chapterIndex || 0) + 1} 章 (${Math.round(prog.scrollPercent || 0)}%)`;
      $('syncResumeBanner').classList.add('visible');
      if (stateUI.currentView === 'library') renderLibrary();
    });

    StorageSync.onRemoteDataChange((scope) => {
      updateVocabBadge();
      if (scope === 'settings' || scope === 'all') {
        applyVisualSettings();
      }
      if (stateUI.currentView === 'library' && (scope === 'books' || scope === 'progress' || scope === 'all')) {
        renderLibrary();
      }
      if (stateUI.currentView === 'vocab' && (scope === 'vocab' || scope === 'all')) {
        renderVocab();
      }
      if (stateUI.currentView === 'reader' && (scope === 'translations' || scope === 'all') && stateUI.activeBookId) {
        const book = StorageSync.getBook(stateUI.activeBookId);
        const s = StorageSync.getSettings();
        const ch = book && book.chapters[stateUI.activeChapterIndex];
        if (ch) {
          ch.paragraphs.forEach((_, pIdx) => {
            const cached = StorageSync.getCachedTranslation(book.id, stateUI.activeChapterIndex, pIdx, s.targetLang);
            const box = $(`para-trans-${pIdx}`);
            if (cached && box && !box.textContent.trim()) {
              box.textContent = cached.text;
              if (stateUI.displayMode !== 'orig') box.style.display = 'block';
              $(`para-actions-${pIdx}`)?.classList.add('has-trans');
              document.querySelector(`[data-trans-idx="${pIdx}"]`)?.classList.add('active-pill');
            }
          });
        }
      }
    });

    bindEvents();
    await StorageSync.init();
    applyVisualSettings();
    renderLibrary();
    updateVocabBadge();

    if (window.__JUST_IMPORTED_FB_CONFIG__) {
      showToast('✨ 已自動帶入 Firebase 設定！請點選「使用 Google 帳號登入」完成同步', 4500);
      openSyncModal();
    }

    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
