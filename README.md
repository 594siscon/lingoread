# 閱譯 LingoRead — 電腦 × 手機同步 AI 翻譯閱讀器

專為澳門網路環境與跨裝置閱讀設計的雙語智慧閱讀器，無需安裝 Node.js 或 Python，雙擊即可啟動。

## 一、快速啟動方式

1. 在電腦資料夾中雙擊執行 **`啟動閱讀器.bat`**（或直接執行 **`ReaderServer.exe`**）。
2. 電腦瀏覽器會自動開啟 `http://localhost:8787`。
3. **🔐 Firebase Google 帳號跨裝置即時同步（支援 4G / 5G / Wi-Fi 毫秒級同步）**：
   - 前往 `console.firebase.google.com` 建立免費專案 → 在 **Authentication → Sign-in method** 啟用 **Google**，並於 **Authorized domains** 加入 `594siscon.github.io`；接著建立 **Realtime Database** 並貼上專屬 `$uid === auth.uid` 安全規則（同步視窗內可一鍵複製）。
   - 在電腦端貼上一次專案的 `firebaseConfig`，點擊 **「使用 Google 帳號登入」**。
   - 用手機掃描自動產生的 QR Code 即可免打字帶入專案設定，在手機點一下 **「使用 Google 帳號登入」** 登入同一個 Google 帳號，所有書籍、閱讀進度、譯文快取與生字本即刻永久雙向同步！
4. **🏠 同 Wi-Fi 本地伺服器直連（免外部帳號備用方案）**：
   - 在電腦執行 `啟動閱讀器.bat` 後，同一個 Wi-Fi 下的手機亦可直接連入電腦區網網址雙向同步。

## 二、核心功能

- **多格式匯入**：支援 `.pdf` 論文/文件（自動修復 PDF 斷行合併為完整段落，並提取目錄書籤）、`.epub` 電子書、`.md` Markdown、`.txt` 小說/文件（自動辨識 UTF-8 / Big5 / GBK 編碼與自動分章），亦可直接貼上英文、葡文、日文等外文文章。
- **反白即時查詞與語音朗讀**：電腦滑鼠反白或手機長按選字，自動彈出翻譯字卡，支援 **發音朗讀 (TTS)**、**一鍵收藏至生字本** 與 **AI 語境與文法結構拆解**。
- **沉浸式段落雙語對照**：一鍵開啟本章雙語對照，電腦翻過的段落會自動快取並同步到手機，不重複消耗免費 API 額度。
- **生字本與抽認卡**：自動記錄單字與原句上下文，內建翻牌抽認卡複習模式，並支援匯出 **Anki CSV** 與 **Markdown**。

## 三、澳門免 VPN 免費 AI API 設定建議

點擊右上角 **「⚙️ AI / 外觀」** 即可一鍵切換：
- **🆓 免 Key 開箱即用翻譯**：預設啟用，免註冊任何帳號即可直接體驗劃詞與段落翻譯。
- **⚡ Groq (`console.groq.com`)**：澳門免 VPN 直連，LPU 超高速免費額度，最適合「劃詞秒翻」。
- **📘 智譜 GLM-4-Flash (`open.bigmodel.cn`) / 🇨🇳 硅基流動 (`cloud.siliconflow.cn`)**：港澳直連極快，提供常態免費模型，中文譯文最自然。
- **🇵🇹 Mistral AI (`console.mistral.ai`)**：歐洲 AI 官方免費層，英文與**葡文 (Portuguese)** 語法解析表現極佳。
- **🌐 OpenRouter (`openrouter.ai`)**：挑選帶有 `:free` 標籤的模型即可免費呼叫。
- **💻 本地 Ollama**：若電腦本機有跑 Ollama，手機連同 Wi-Fi 也能透過電腦伺服器代理直接使用本機模型！
