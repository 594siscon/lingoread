// Macau-Friendly Dual-Mode AI Translation Engine
// Supports: Groq, SiliconFlow (Qwen), Zhipu (GLM-4-Flash), OpenRouter (:free), Mistral AI, Local Ollama, and Zero-Key Free Fallback

window.TranslatorEngine = (function () {
  const PRESETS = {
    free_builtin: {
      id: 'free_builtin',
      name: '免 Key 基礎翻譯',
      baseUrl: '',
      model: 'mymemory-free',
      hintHtml: '（開箱即用免申請 Key；若需 AI 語境與文法拆解，建議切換至 Groq / 智譜 / 硅基流動）',
      requiresKey: false
    },
    groq: {
      id: 'groq',
      name: 'Groq 極速 AI',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-3.3-70b-versatile',
      hintHtml: '— 前往 <code>console.groq.com</code> 免費註冊取 Key（澳門免 VPN 直連，秒出翻譯）',
      requiresKey: true
    },
    siliconflow: {
      id: 'siliconflow',
      name: '硅基流動 Qwen',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'Qwen/Qwen2.5-7B-Instruct',
      hintHtml: '— 前往 <code>cloud.siliconflow.cn</code> 註冊取 Key（7B 開源模型長期免費）',
      requiresKey: true
    },
    zhipu: {
      id: 'zhipu',
      name: '智譜 GLM-4-Flash',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4-flash',
      hintHtml: '— 前往 <code>open.bigmodel.cn</code> 註冊取 Key（GLM-4-Flash 常態免費，港澳極速直連）',
      requiresKey: true
    },
    openrouter: {
      id: 'openrouter',
      name: 'OpenRouter (:free)',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'meta-llama/llama-3.3-70b-instruct:free',
      hintHtml: '— 前往 <code>openrouter.ai</code> 取 Key（選擇帶 <code>:free</code> 尾綴的模型即完全免費）',
      requiresKey: true
    },
    mistral: {
      id: 'mistral',
      name: 'Mistral AI (英/葡強項)',
      baseUrl: 'https://api.mistral.ai/v1',
      model: 'mistral-small-latest',
      hintHtml: '— 前往 <code>console.mistral.ai</code> 啟用 Free Tier（澳門免 VPN，英文與葡文翻譯極佳）',
      requiresKey: true
    },
    ollama: {
      id: 'ollama',
      name: '本地 Ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
      hintHtml: '— 電腦本機執行 Ollama 無需 API Key（手機連同 Wi-Fi 亦可透過電腦代理呼叫）',
      requiresKey: false
    }
  };

  function isAiConfigured(settings) {
    if (!settings || settings.aiPreset === 'free_builtin') return false;
    if (!settings.aiBaseUrl || !settings.aiBaseUrl.trim()) return false;
    if (settings.aiPreset === 'ollama' || /localhost:11434/i.test(settings.aiBaseUrl)) return true;
    return Boolean(settings.aiApiKey && settings.aiApiKey.trim().length > 3);
  }

  function mapTargetLangToCode(targetLang) {
    if (targetLang === '簡體中文') return 'zh-CN';
    if (targetLang === 'English') return 'en-US';
    if (targetLang === 'Português') return 'pt-PT';
    return 'zh-TW';
  }

  function detectSourceLangForFreeApi(text) {
    if (/[ãõçáéíóúâêôà]/i.test(text)) return 'pt';
    if (/[\u3040-\u30ff]/.test(text)) return 'ja';
    if (/[\u4e00-\u9fff]/.test(text)) return 'zh-TW';
    return 'en';
  }

  // Multi-Tier Zero-Key Free Translation Engine (Google GTX -> Lingva -> MyMemory)
  async function translateViaGoogleGtx(clean, tgtCode, includeDict) {
    const gtxTarget = tgtCode === 'en-US' ? 'en' : (tgtCode === 'pt-PT' ? 'pt' : tgtCode);
    const dtParams = includeDict ? 'dt=t&dt=bd' : 'dt=t';
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(gtxTarget)}&${dtParams}&q=${encodeURIComponent(clean)}`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(`GTX HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      throw new Error('Invalid GTX payload');
    }

    const mainText = data[0]
      .map((seg) => (Array.isArray(seg) && seg[0] ? seg[0] : ''))
      .join('')
      .trim();

    if (!mainText) throw new Error('Empty GTX result');

    if (includeDict && Array.isArray(data[1]) && data[1].length > 0) {
      const dictLines = [];
      for (const entry of data[1].slice(0, 3)) {
        if (Array.isArray(entry) && entry[0] && Array.isArray(entry[1])) {
          const words = entry[1].filter((w) => typeof w === 'string').slice(0, 4);
          if (words.length > 0) {
            dictLines.push(`• ${entry[0]}：${words.join('、')}`);
          }
        }
      }
      if (dictLines.length > 0) {
        return `${mainText}\n${dictLines.join('\n')}`;
      }
    }

    return mainText;
  }

  async function translateViaLingva(clean, tgtCode) {
    const lingvaTarget =
      tgtCode === 'zh-TW' ? 'zh_HANT' :
      tgtCode === 'zh-CN' ? 'zh' :
      tgtCode === 'pt-PT' ? 'pt' : 'en';

    const mirrors = [
      'https://lingva.ml',
      'https://translate.plausibility.cloud'
    ];

    for (const host of mirrors) {
      try {
        const url = `${host}/api/v1/auto/${lingvaTarget}/${encodeURIComponent(clean)}`;
        const res = await fetch(url);
        if (!res.ok) continue;
        const data = await res.json();
        if (data && data.translation) return data.translation.trim();
      } catch (_) {}
    }
    throw new Error('Lingva mirrors unavailable');
  }

  async function translateViaMyMemory(clean, tgtCode) {
    let srcCode = detectSourceLangForFreeApi(clean);
    if (srcCode === tgtCode) srcCode = 'en';

    const chunks = [];
    if (clean.length <= 420) {
      chunks.push(clean);
    } else {
      const parts = clean.split(/(?<=[.!?。！？])\s+/);
      let buf = '';
      for (const s of parts) {
        if ((buf + ' ' + s).length > 420 && buf) {
          chunks.push(buf.trim());
          buf = s;
        } else {
          buf = buf ? buf + ' ' + s : s;
        }
      }
      if (buf.trim()) chunks.push(buf.trim());
    }

    const results = [];
    for (const chunk of chunks) {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(srcCode + '|' + tgtCode)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);
      const data = await res.json();
      if (data && Number(data.responseStatus) === 429) {
        throw new Error('MyMemory quota reached');
      }
      const translated = data && data.responseData && data.responseData.translatedText;
      if (!translated) throw new Error('Empty MyMemory response');
      results.push(translated);
    }
    return results.join(' ');
  }

  async function translateWithFreeFallback(text, targetLang, isWordLookup = false) {
    const clean = text.trim();
    if (!clean) return { text: '', engine: '' };

    const tgtCode = mapTargetLangToCode(targetLang);

    // Tier 1: Google GTX (high speed, full paragraph support + dictionary POS for words)
    try {
      const gtxText = await translateViaGoogleGtx(clean, tgtCode, isWordLookup);
      return {
        text: gtxText,
        engine: '免 Key 快速翻譯 (Google)'
      };
    } catch (_) {}

    // Tier 2: Lingva public mirrors
    try {
      const lvText = await translateViaLingva(clean, tgtCode);
      return {
        text: lvText,
        engine: '免 Key 備援翻譯 (Lingva)'
      };
    } catch (_) {}

    // Tier 3: MyMemory fallback
    try {
      const mmText = await translateViaMyMemory(clean, tgtCode);
      return {
        text: mmText,
        engine: '免 Key 備援翻譯 (MyMemory)'
      };
    } catch (_) {}

    throw new Error('所有免 Key 翻譯線路暫時忙碌，建議於右上角「⚙️ AI / 外觀」填入免費 Groq 或智譜 GLM API Key');
  }

  // Call OpenAI-compatible Chat Completions (direct browser fetch first, automatic server proxy fallback)
  async function callOpenAiCompatible(messages, settings, temperature = 0.2) {
    const baseUrl = settings.aiBaseUrl.trim().replace(/\/+$/, '');
    const endpoint = baseUrl.endsWith('/chat/completions')
      ? baseUrl
      : `${baseUrl}/chat/completions`;
    const apiKey = (settings.aiApiKey || '').trim();
    const model = (settings.aiModel || 'llama-3.3-70b-versatile').trim();

    const payload = {
      model,
      messages,
      temperature,
      max_tokens: 1024
    };

    const isLocalOllamaFromRemotePhone =
      /localhost:11434|127\.0\.0\.1:11434/i.test(endpoint) &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1';

    if (!isLocalOllamaFromRemotePhone) {
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
        if (endpoint.includes('openrouter.ai')) {
          headers['HTTP-Referer'] = window.location.origin;
          headers['X-Title'] = 'LingoRead Reader';
        }

        const directResp = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });

        const data = await directResp.json();
        if (!directResp.ok) {
          const msg = (data && data.error && (data.error.message || JSON.stringify(data.error))) || `HTTP ${directResp.status}`;
          throw new Error(msg);
        }
        const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (!content) throw new Error('AI 回傳內容為空');
        return content.trim();
      } catch (err) {
        // Only fallback to local server proxy on network/CORS TypeError
        if (!(err instanceof TypeError)) {
          throw err;
        }
      }
    }

    // Fallback: route via ReaderServer.exe /api/proxy-ai (handles CORS & mobile-to-PC local Ollama)
    const proxyResp = await fetch('/api/proxy-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: endpoint,
        apiKey,
        payload
      })
    });

    const proxyData = await proxyResp.json();
    if (!proxyResp.ok) {
      const msg = (proxyData && proxyData.error && (proxyData.error.message || proxyData.error)) || `Proxy HTTP ${proxyResp.status}`;
      throw new Error(msg);
    }

    const content = proxyData.choices && proxyData.choices[0] && proxyData.choices[0].message && proxyData.choices[0].message.content;
    if (!content) throw new Error('AI 代理回傳內容為空');
    return content.trim();
  }

  async function lookupSelection(selectedText, contextSentence, settings) {
    const targetLang = (settings && settings.targetLang) || '繁體中文';
    const trimmed = selectedText.trim();
    if (!trimmed) return { text: '', engine: '' };

    const wordCount = trimmed.split(/\s+/).length;
    const isShortTerm = wordCount <= 4 && trimmed.length <= 36;

    if (!isAiConfigured(settings)) {
      return await translateWithFreeFallback(trimmed, targetLang, wordCount <= 2 && trimmed.length <= 24);
    }

    const systemPrompt = isShortTerm
      ? `你是一位精通多國語言（含英文、葡文、日文與${targetLang}）的專業閱讀詞典助手。請針對使用者選取的單字或片語，輸出精簡實用的查詞卡（使用${targetLang}）：
1. 第一行：音標或發音提示 + 詞性 + 最核心的 1~3 個意思
2. 第二行：【語境義】結合原句說明它在此處的確切意思。
請保持簡潔直接，不要多餘寒暄。`
      : `你是一位專業文學與文件翻譯家。請將使用者選取的句子精準、自然地翻譯為「${targetLang}」。只輸出譯文，不要額外解釋。`;

    const userPrompt = isShortTerm && contextSentence
      ? `選取詞彙：「${trimmed}」\n所在原句：「${contextSentence}」`
      : trimmed;

    const answer = await callOpenAiCompatible(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      settings,
      0.2
    );

    const presetInfo = PRESETS[settings.aiPreset];
    return {
      text: answer,
      engine: presetInfo ? presetInfo.name : settings.aiModel
    };
  }

  async function explainGrammarAndContext(selectedText, contextSentence, settings) {
    const targetLang = (settings && settings.targetLang) || '繁體中文';
    if (!isAiConfigured(settings)) {
      return '💡 提示：目前處於「免 Key 基礎翻譯」模式。請點選右上角「⚙️ AI / 外觀」，任選一個澳門免 VPN 免費 AI 平台（如 Groq、智譜 GLM-4-Flash 或硅基流動）填入免費 API Key，即可解鎖 AI 深度文法拆解與語境教學！';
    }

    const systemPrompt = `你是一位貼心的外語精讀助教。請以「${targetLang}」針對使用者選取的片段與所在原句，用條列式簡明解析：
• 句型/文法結構拆解（若有特殊時態、子句或葡/英語法變化請點出）
• 關鍵片語或專有名詞用法
• 整句自然語意小結
篇幅控制在 160 字以內，清晰易讀。`;

    const userPrompt = `選取片段：「${selectedText.trim()}」\n完整原句：「${(contextSentence || selectedText).trim()}」`;

    return await callOpenAiCompatible(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      settings,
      0.3
    );
  }

  async function translateParagraph(paragraphText, settings) {
    const targetLang = (settings && settings.targetLang) || '繁體中文';
    const trimmed = paragraphText.trim();
    if (!trimmed) return { text: '', engine: '' };

    if (!isAiConfigured(settings)) {
      return await translateWithFreeFallback(trimmed, targetLang);
    }

    const systemPrompt = `你是一位專業雙語書籍譯者。請將以下段落忠實、流暢優雅地翻譯成「${targetLang}」（採用港澳與台灣自然的繁體書面語）。請直接輸出翻譯後的段落文字，絕對不要加上任何前言、引號或註解。`;

    const answer = await callOpenAiCompatible(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: trimmed }
      ],
      settings,
      0.25
    );

    const presetInfo = PRESETS[settings.aiPreset];
    return {
      text: answer,
      engine: presetInfo ? presetInfo.name : settings.aiModel
    };
  }

  return {
    PRESETS,
    isAiConfigured,
    lookupSelection,
    explainGrammarAndContext,
    translateParagraph
  };
})();
