// LingoRead Multi-Format Parser (EPUB, Markdown, TXT, Paste)
// Zero external dependencies — uses browser native DecompressionStream & DOMParser

window.BookParsers = (function () {
  const COVER_PALETTE = ['#1e3a5f', '#2b580c', '#7c3c21', '#4a306d', '#0f5c5c', '#6b2d5c', '#3d405b'];

  function pickCoverColor(title) {
    let hash = 0;
    for (let i = 0; i < title.length; i++) {
      hash = ((hash << 5) - hash) + title.charCodeAt(i);
      hash |= 0;
    }
    return COVER_PALETTE[Math.abs(hash) % COVER_PALETTE.length];
  }

  function generateBookId() {
    return 'book-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  // Smart decoding: tries UTF-8 strictly first, then Big5 (Traditional Chinese), GB18030, Windows-1252
  function decodeTextBuffer(arrayBuffer) {
    const encodings = ['utf-8', 'big5', 'gb18030', 'windows-1252'];
    for (const enc of encodings) {
      try {
        const decoder = new TextDecoder(enc, { fatal: true });
        return decoder.decode(arrayBuffer);
      } catch (e) {
        // Try next encoding
      }
    }
    return new TextDecoder('utf-8').decode(arrayBuffer);
  }

  // Parse TXT or Markdown into structured chapters and clean paragraphs
  function parseTextOrMarkdown(rawText, fileName, formatLabel) {
    const cleanName = (fileName || '未命名文件').replace(/\.(txt|md|markdown)$/i, '');
    const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');

    const chapterHeadingRegex = /^(#{1,3}\s+.+|Chapter\s+[\dIVXLCDM]+.*|CHAPTER\s+[\dIVXLCDM]+.*|第[零一二三四五六七八九十百千萬0-9]+\s*[章回節篇卷部].*|Capítulo\s+\d+.*)$/i;

    const rawChapters = [];
    let currentChapter = { title: cleanName, buffer: [] };

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        currentChapter.buffer.push('');
        continue;
      }

      if (trimmed.length <= 90 && chapterHeadingRegex.test(trimmed)) {
        const existingContent = currentChapter.buffer.some((l) => l.trim().length > 0);
        if (existingContent) {
          rawChapters.push(currentChapter);
        }
        const headingTitle = trimmed.replace(/^#{1,3}\s+/, '').trim();
        currentChapter = { title: headingTitle, buffer: [] };
      } else {
        currentChapter.buffer.push(trimmed);
      }
    }

    if (currentChapter.buffer.some((l) => l.trim().length > 0)) {
      rawChapters.push(currentChapter);
    }

    const finalChapters = [];
    for (const ch of rawChapters) {
      const paragraphs = buildParagraphsFromLines(ch.buffer);
      if (paragraphs.length === 0) continue;

      // Chunk overly long single chapters (> 80 paragraphs) so mobile reading & batch translation stay snappy
      const MAX_PARAS = 60;
      if (rawChapters.length === 1 && paragraphs.length > MAX_PARAS) {
        let part = 1;
        for (let idx = 0; idx < paragraphs.length; idx += MAX_PARAS) {
          finalChapters.push({
            title: `${ch.title} (${part})`,
            paragraphs: paragraphs.slice(idx, idx + MAX_PARAS)
          });
          part++;
        }
      } else {
        finalChapters.push({
          title: ch.title,
          paragraphs
        });
      }
    }

    if (finalChapters.length === 0) {
      finalChapters.push({
        title: cleanName,
        paragraphs: ['（此檔案沒有可顯示的文字內容）']
      });
    }

    const now = Date.now();
    return {
      id: generateBookId(),
      title: cleanName,
      author: formatLabel === 'PASTE' ? '自訂剪貼文章' : '本地匯入文件',
      language: detectLanguageSample(finalChapters[0].paragraphs.slice(0, 5).join(' ')),
      format: formatLabel || 'TXT',
      coverColor: pickCoverColor(cleanName),
      createdAt: now,
      updatedAt: now,
      chapters: finalChapters
    };
  }

  function buildParagraphsFromLines(lines) {
    const paras = [];
    let current = [];

    for (const line of lines) {
      if (!line) {
        if (current.length > 0) {
          paras.push(cleanMarkdownInline(current.join(' ')));
          current = [];
        }
      } else {
        // If each line is already a substantial paragraph (common in Chinese/novel TXT files), split per line
        if (line.length > 90 || /^[「『"“]|[\u4e00-\u9fff]/.test(line)) {
          if (current.length > 0) {
            paras.push(cleanMarkdownInline(current.join(' ')));
            current = [];
          }
          paras.push(cleanMarkdownInline(line));
        } else {
          current.push(line);
        }
      }
    }
    if (current.length > 0) {
      paras.push(cleanMarkdownInline(current.join(' ')));
    }
    return paras.filter((p) => p && p.trim().length > 0);
  }

  function cleanMarkdownInline(str) {
    return str
      .replace(/^>\s*/, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/__(.+?)__/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();
  }

  function detectLanguageSample(sample) {
    if (!sample) return 'auto';
    if (/[ãõçáéíóúâêôà]/i.test(sample)) return 'pt';
    if (/[\u3040-\u30ff]/.test(sample)) return 'ja';
    if (/[\uac00-\ud7af]/.test(sample)) return 'ko';
    if (/[a-zA-Z]{4,}/.test(sample)) return 'en';
    return 'auto';
  }

  // =========================================================================
  // Native ZIP + EPUB Parser using browser DecompressionStream('deflate-raw')
  // =========================================================================
  async function parseZipEntries(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);

    // Locate End of Central Directory (EOCD) signature 0x06054b50
    let eocdOffset = -1;
    const minPos = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error('無效的 EPUB/ZIP 檔案結構（找不到目錄區段）');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);

    const entries = new Map();
    let ptr = cdOffset;
    const utf8 = new TextDecoder('utf-8');

    for (let i = 0; i < totalEntries; i++) {
      if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) break;

      const compressionMethod = view.getUint16(ptr + 10, true);
      const compressedSize = view.getUint32(ptr + 20, true);
      const uncompressedSize = view.getUint32(ptr + 24, true);
      const fileNameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);

      const fileName = utf8.decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen));
      entries.set(fileName, {
        fileName,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset
      });

      ptr += 46 + fileNameLen + extraLen + commentLen;
    }

    async function readEntryText(entryPath) {
      const normalized = entryPath.replace(/^\//, '');
      let entry = entries.get(normalized);
      if (!entry) {
        // Case-insensitive or decoded URI fallback
        const decoded = decodeURIComponent(normalized).toLowerCase();
        for (const [k, v] of entries.entries()) {
          if (k.toLowerCase() === decoded || decodeURIComponent(k).toLowerCase() === decoded) {
            entry = v;
            break;
          }
        }
      }
      if (!entry) return null;

      const lh = entry.localHeaderOffset;
      if (view.getUint32(lh, true) !== 0x04034b50) return null;
      const localNameLen = view.getUint16(lh + 26, true);
      const localExtraLen = view.getUint16(lh + 28, true);
      const dataStart = lh + 30 + localNameLen + localExtraLen;
      const rawSlice = bytes.subarray(dataStart, dataStart + entry.compressedSize);

      if (entry.compressionMethod === 0) {
        return utf8.decode(rawSlice);
      } else if (entry.compressionMethod === 8) {
        if (typeof DecompressionStream === 'undefined') {
          throw new Error('您的瀏覽器版本過舊，不支援原生 EPUB 解壓縮');
        }
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        writer.write(rawSlice).catch(() => {});
        writer.close().catch(() => {});
        const decompressedBuf = await new Response(ds.readable).arrayBuffer();
        return utf8.decode(decompressedBuf);
      } else {
        throw new Error('不支援的 EPUB 壓縮演算法: ' + entry.compressionMethod);
      }
    }

    return { entries, readEntryText };
  }

  function resolveRelativePath(baseDir, relHref) {
    const cleanHref = relHref.split('#')[0].split('?')[0];
    if (!baseDir) return cleanHref;
    const parts = (baseDir + '/' + cleanHref).split('/');
    const stack = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') stack.pop();
      else stack.push(part);
    }
    return stack.join('/');
  }

  async function parseEpubBuffer(arrayBuffer, fallbackFileName) {
    const zip = await parseZipEntries(arrayBuffer);
    const containerXml = await zip.readEntryText('META-INF/container.xml');
    if (!containerXml) {
      throw new Error('找不到 EPUB container.xml');
    }

    const domParser = new DOMParser();
    const containerDoc = domParser.parseFromString(containerXml, 'application/xml');
    const rootfileEl = containerDoc.querySelector('rootfile');
    const opfPath = rootfileEl ? rootfileEl.getAttribute('full-path') : null;
    if (!opfPath) {
      throw new Error('EPUB 缺少 OPF 書籍描述檔');
    }

    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
    const opfXml = await zip.readEntryText(opfPath);
    if (!opfXml) {
      throw new Error('無法讀取 EPUB OPF 內容');
    }

    const opfDoc = domParser.parseFromString(opfXml, 'application/xml');
    const titleEl = opfDoc.getElementsByTagNameNS('*', 'title')[0] || opfDoc.querySelector('title');
    const creatorEl = opfDoc.getElementsByTagNameNS('*', 'creator')[0] || opfDoc.querySelector('creator');
    const langEl = opfDoc.getElementsByTagNameNS('*', 'language')[0] || opfDoc.querySelector('language');

    const bookTitle = (titleEl && titleEl.textContent.trim()) || fallbackFileName.replace(/\.epub$/i, '');
    const bookAuthor = (creatorEl && creatorEl.textContent.trim()) || 'EPUB 作者';
    const bookLang = (langEl && langEl.textContent.trim()) || 'en';

    const manifestMap = new Map();
    const manifestItems = Array.from(opfDoc.getElementsByTagNameNS('*', 'item'));
    for (const item of manifestItems) {
      const id = item.getAttribute('id');
      const href = item.getAttribute('href');
      const mediaType = item.getAttribute('media-type') || '';
      if (id && href) {
        manifestMap.set(id, { href: resolveRelativePath(opfDir, href), mediaType });
      }
    }

    const spineRefs = Array.from(opfDoc.getElementsByTagNameNS('*', 'itemref'));
    const chapters = [];
    let chapterCounter = 1;

    for (const ref of spineRefs) {
      const idref = ref.getAttribute('idref');
      const item = manifestMap.get(idref);
      if (!item) continue;
      if (!/html|xml/i.test(item.mediaType) && !/\.(x?html|htm|xml)$/i.test(item.href)) continue;

      const htmlText = await zip.readEntryText(item.href);
      if (!htmlText) continue;

      const extracted = extractChapterFromHtml(htmlText, chapterCounter);
      if (extracted.paragraphs.length > 0) {
        chapters.push(extracted);
        chapterCounter++;
      }
    }

    if (chapters.length === 0) {
      throw new Error('未能從此 EPUB 中提取出文字章節（可能為純圖片或受 DRM 保護的電子書）');
    }

    const now = Date.now();
    return {
      id: generateBookId(),
      title: bookTitle,
      author: bookAuthor,
      language: bookLang,
      format: 'EPUB',
      coverColor: pickCoverColor(bookTitle),
      createdAt: now,
      updatedAt: now,
      chapters
    };
  }

  function extractChapterFromHtml(htmlText, index) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlText, 'text/html');

    // Remove non-readable elements
    doc.querySelectorAll('script, style, svg, nav, noscript').forEach((el) => el.remove());

    let heading = '';
    const hEl = doc.querySelector('h1, h2, h3, title');
    if (hEl && hEl.textContent.trim()) {
      heading = hEl.textContent.replace(/\s+/g, ' ').trim();
    }
    if (!heading || heading.length > 100) {
      heading = `Chapter ${index}`;
    }

    const blockNodes = Array.from(doc.querySelectorAll('h1, h2, h3, h4, p, li, blockquote'));
    const paragraphs = [];

    if (blockNodes.length > 0) {
      for (const node of blockNodes) {
        // Skip nested block duplicates (e.g. <p> inside <blockquote> or <li>)
        if (node.tagName !== 'P' && node.querySelector('p')) continue;
        const txt = node.textContent.replace(/\s+/g, ' ').trim();
        if (!txt) continue;
        if (paragraphs.length === 0 && txt === heading) continue;
        paragraphs.push(txt);
      }
    } else if (doc.body) {
      const rawLines = doc.body.innerText || doc.body.textContent || '';
      for (const line of rawLines.split(/\n+/)) {
        const t = line.replace(/\s+/g, ' ').trim();
        if (t) paragraphs.push(t);
      }
    }

    return {
      title: heading,
      paragraphs
    };
  }

  // =========================================================================
  // PDF Parser (Mozilla PDF.js with Smart Broken-Line Paragraph Merging + Offline Fallback)
  // =========================================================================
  const PDFJS_CDN_PRIMARY = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
  const PDFJS_CDN_BACKUP = 'https://unpkg.com/pdfjs-dist@3.11.174/build';

  function loadScriptDynamic(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  async function ensurePdfJsLoaded() {
    let lib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
    if (lib) {
      if (!lib.GlobalWorkerOptions.workerSrc) {
        lib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN_PRIMARY}/pdf.worker.min.js`;
      }
      return { lib, cdnBase: PDFJS_CDN_PRIMARY };
    }

    try {
      await loadScriptDynamic(`${PDFJS_CDN_PRIMARY}/pdf.min.js`);
      lib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
      if (lib) {
        lib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN_PRIMARY}/pdf.worker.min.js`;
        return { lib, cdnBase: PDFJS_CDN_PRIMARY };
      }
    } catch (_) {}

    await loadScriptDynamic(`${PDFJS_CDN_BACKUP}/pdf.min.js`);
    lib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
    if (lib) {
      lib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN_BACKUP}/pdf.worker.min.js`;
      return { lib, cdnBase: PDFJS_CDN_BACKUP };
    }
    throw new Error('PDF 解析核心載入失敗');
  }

  function isCjkChar(ch) {
    if (!ch) return false;
    return /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch);
  }

  function reconstructPdfPageParagraphs(textContent) {
    const rawItems = (textContent && textContent.items) || [];
    const lines = [];

    for (const item of rawItems) {
      if (!item || typeof item.str !== 'string') continue;
      const str = item.str;
      if (!str.trim() && !item.hasEOL) continue;

      const tx = item.transform || [1, 0, 0, 1, 0, 0];
      const x = tx[4] || 0;
      const y = tx[5] || 0;
      const h = Math.abs(item.height || tx[3] || 11);
      const w = item.width || (str.length * h * 0.5);

      const lastLine = lines.length > 0 ? lines[lines.length - 1] : null;
      if (lastLine && !lastLine.forceBreak && Math.abs(y - lastLine.y) <= Math.max(h, lastLine.height, 8) * 0.45) {
        const gap = x - lastLine.endX;
        const prevLastChar = lastLine.text.slice(-1);
        const currFirstChar = str.trim().charAt(0);
        if (
          lastLine.text &&
          str.trim() &&
          gap > Math.max(h, 9) * 0.14 &&
          !/\s$/.test(lastLine.text) &&
          !/^\s/.test(str) &&
          !(isCjkChar(prevLastChar) && isCjkChar(currFirstChar))
        ) {
          lastLine.text += ' ';
        }
        lastLine.text += str;
        lastLine.endX = Math.max(lastLine.endX, x + w);
        lastLine.height = Math.max(lastLine.height, h);
        if (item.hasEOL) lastLine.forceBreak = true;
      } else {
        if (!str.trim()) continue;
        lines.push({
          text: str.trim(),
          x,
          endX: x + w,
          y,
          height: h,
          forceBreak: Boolean(item.hasEOL)
        });
      }
    }

    const cleanedLines = lines
      .map((l) => {
        l.text = l.text.replace(/\s+/g, ' ').trim();
        return l;
      })
      .filter((l) => l.text.length > 0);

    if (cleanedLines.length === 0) return [];

    // Strip standalone page number at top or bottom of page
    const pageNumRegex = /^([-–—]?\s*\d{1,4}\s*[-–—]?|Page\s+\d+(\s+of\s+\d+)?)$/i;
    if (cleanedLines.length > 2 && pageNumRegex.test(cleanedLines[0].text)) {
      cleanedLines.shift();
    }
    if (cleanedLines.length > 2 && pageNumRegex.test(cleanedLines[cleanedLines.length - 1].text)) {
      cleanedLines.pop();
    }

    // Compute typical font height, left margin, right edge, and vertical line gap
    const heights = cleanedLines.map((l) => l.height).sort((a, b) => a - b);
    const bodyHeight = heights[Math.floor(heights.length / 2)] || 11;

    const leftXs = cleanedLines.map((l) => l.x).sort((a, b) => a - b);
    const leftMargin = leftXs[Math.floor(leftXs.length * 0.2)] || 0;
    const maxRightX = Math.max(...cleanedLines.map((l) => l.endX));

    const gaps = [];
    for (let i = 1; i < cleanedLines.length; i++) {
      const dy = cleanedLines[i - 1].y - cleanedLines[i].y;
      if (dy > 1 && dy < bodyHeight * 4) gaps.push(dy);
    }
    gaps.sort((a, b) => a - b);
    const normalGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : bodyHeight * 1.35;

    const paragraphs = [];
    let acc = cleanedLines[0].text;
    let prev = cleanedLines[0];

    for (let i = 1; i < cleanedLines.length; i++) {
      const curr = cleanedLines[i];
      const dy = prev.y - curr.y;

      const isLargeGap = dy > normalGap * 1.52 || dy < -bodyHeight * 2;
      const isHeading = curr.height > bodyHeight * 1.18 || prev.height > bodyHeight * 1.18;
      const isIndented = (curr.x - leftMargin) > bodyHeight * 1.15;
      const prevEndedSentence = /[.!?。！？：:”"」』]$/.test(prev.text);
      const prevLineShort = (maxRightX - prev.endX) > bodyHeight * 3.8;
      const isBullet = /^([•·\-*▪]|\d+[.)]|[A-Z][.)]|\(\d+\))\s+/.test(curr.text);

      if (isLargeGap || isHeading || isBullet || (prevEndedSentence && (isIndented || prevLineShort))) {
        if (acc.trim()) paragraphs.push(acc.trim());
        acc = curr.text;
      } else {
        // Merge wrapped PDF lines cleanly
        if (/[a-zA-ZÀ-ÿ]-$/.test(acc) && /^[a-zà-ÿ]/.test(curr.text)) {
          acc = acc.slice(0, -1) + curr.text;
        } else if (isCjkChar(acc.slice(-1)) && isCjkChar(curr.text.charAt(0))) {
          acc += curr.text;
        } else {
          acc += ' ' + curr.text;
        }
      }
      prev = curr;
    }

    if (acc.trim()) paragraphs.push(acc.trim());
    return paragraphs;
  }

  async function resolvePdfOutlineChapters(pdf) {
    try {
      const outline = await pdf.getOutline();
      if (!outline || outline.length < 2) return null;

      const entries = [];
      for (const item of outline) {
        if (!item || !item.title) continue;
        let dest = item.dest;
        if (typeof dest === 'string') {
          dest = await pdf.getDestination(dest);
        }
        if (Array.isArray(dest) && dest[0]) {
          const pageIndex = await pdf.getPageIndex(dest[0]);
          if (typeof pageIndex === 'number' && pageIndex >= 0 && pageIndex < pdf.numPages) {
            entries.push({
              title: item.title.replace(/\s+/g, ' ').trim(),
              startPage: pageIndex + 1
            });
          }
        }
      }

      if (entries.length < 2) return null;
      entries.sort((a, b) => a.startPage - b.startPage);

      // Deduplicate identical start pages
      const unique = [];
      for (const e of entries) {
        if (unique.length === 0 || unique[unique.length - 1].startPage !== e.startPage) {
          unique.push(e);
        }
      }
      return unique.length >= 2 ? unique : null;
    } catch (_) {
      return null;
    }
  }

  async function parsePdfBuffer(arrayBuffer, fallbackFileName, onProgress) {
    const cleanFileName = (fallbackFileName || '未命名文件.pdf').replace(/\.pdf$/i, '');
    const { lib, cdnBase } = await ensurePdfJsLoaded();

    const loadingTask = lib.getDocument({
      data: new Uint8Array(arrayBuffer),
      cMapUrl: `${cdnBase.replace(/\/build$/, '')}/cmaps/`,
      cMapPacked: true
    });

    const pdf = await loadingTask.promise;
    const numPages = pdf.numPages;
    if (!numPages || numPages < 1) {
      throw new Error('此 PDF 檔案沒有頁面');
    }

    let bookTitle = cleanFileName;
    let bookAuthor = 'PDF 文件';
    try {
      const meta = await pdf.getMetadata();
      if (meta && meta.info) {
        if (meta.info.Title && String(meta.info.Title).trim().length > 1) {
          bookTitle = String(meta.info.Title).trim();
        }
        if (meta.info.Author && String(meta.info.Author).trim()) {
          bookAuthor = String(meta.info.Author).trim();
        }
      }
    } catch (_) {}

    const pageParagraphs = new Array(numPages + 1);
    let totalExtractedParas = 0;

    for (let p = 1; p <= numPages; p++) {
      if (onProgress && (p === 1 || p % 5 === 0 || p === numPages)) {
        onProgress(`正在解析 PDF 第 ${p} / ${numPages} 頁...`);
      }
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const paras = reconstructPdfPageParagraphs(tc);
      pageParagraphs[p] = paras;
      totalExtractedParas += paras.length;
    }

    if (totalExtractedParas === 0) {
      throw new Error('此 PDF 為純圖片掃描檔（不含可選取的文字圖層），目前僅支援含文字圖層的 PDF 電子書或論文。');
    }

    const outlineEntries = await resolvePdfOutlineChapters(pdf);
    const chapters = [];

    if (outlineEntries) {
      // Include preface pages before first bookmark if any
      if (outlineEntries[0].startPage > 1) {
        const preParas = [];
        for (let p = 1; p < outlineEntries[0].startPage; p++) {
          preParas.push(...(pageParagraphs[p] || []));
        }
        if (preParas.length > 0) {
          chapters.push({ title: '前言 / 封面頁', paragraphs: preParas });
        }
      }

      for (let i = 0; i < outlineEntries.length; i++) {
        const startP = outlineEntries[i].startPage;
        const endP = i + 1 < outlineEntries.length ? outlineEntries[i + 1].startPage - 1 : numPages;
        const chParas = [];
        for (let p = startP; p <= endP; p++) {
          chParas.push(...(pageParagraphs[p] || []));
        }
        if (chParas.length > 0) {
          chapters.push({
            title: outlineEntries[i].title,
            paragraphs: chParas
          });
        }
      }
    }

    // Fallback chapter grouping by page ranges if no bookmarks
    if (chapters.length === 0) {
      const PAGES_PER_CHAPTER = numPages <= 6 ? 1 : 5;
      for (let startP = 1; startP <= numPages; startP += PAGES_PER_CHAPTER) {
        const endP = Math.min(numPages, startP + PAGES_PER_CHAPTER - 1);
        const chParas = [];
        for (let p = startP; p <= endP; p++) {
          chParas.push(...(pageParagraphs[p] || []));
        }
        if (chParas.length > 0) {
          const title = startP === endP ? `第 ${startP} 頁` : `第 ${startP}–${endP} 頁`;
          chapters.push({ title, paragraphs: chParas });
        }
      }
    }

    const sampleText = chapters[0].paragraphs.slice(0, 6).join(' ');
    const now = Date.now();
    return {
      id: generateBookId(),
      title: bookTitle,
      author: `${bookAuthor} (${numPages} 頁)`,
      language: detectLanguageSample(sampleText),
      format: 'PDF',
      coverColor: pickCoverColor(bookTitle),
      createdAt: now,
      updatedAt: now,
      chapters
    };
  }

  async function parseFile(file, onProgress) {
    const name = file.name || 'book.txt';
    const buffer = await file.arrayBuffer();
    if (/\.pdf$/i.test(name) || file.type === 'application/pdf') {
      return await parsePdfBuffer(buffer, name, onProgress);
    } else if (/\.epub$/i.test(name)) {
      return await parseEpubBuffer(buffer, name);
    } else if (/\.(md|markdown)$/i.test(name)) {
      const text = decodeTextBuffer(buffer);
      return parseTextOrMarkdown(text, name, 'MD');
    } else {
      const text = decodeTextBuffer(buffer);
      return parseTextOrMarkdown(text, name, 'TXT');
    }
  }

  function createFromPastedText(title, content, author) {
    const book = parseTextOrMarkdown(content, title || '自訂文章', 'ARTICLE');
    if (author && author.trim()) book.author = author.trim();
    return book;
  }

  return {
    parseFile,
    createFromPastedText
  };
})();
