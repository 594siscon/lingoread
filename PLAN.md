# 閱譯 (LingoRead) — 電腦 × 手機同步 AI 翻譯閱讀器實作計劃

## 1. 系統架構總覽

針對 Windows 電腦與手機（iOS / Android）跨裝置同步及澳門網路環境設計，採用 **「離線優先 PWA 前端 + 零依賴原生同步伺服器 + 免費雲端 Gist 跨網同步」** 三合一架構：

```mermaid
flowchart TD
    PC["電腦瀏覽器 / 桌面端"] <-->|"即時雙向同步"| SyncEngine["本地 IndexedDB 與合併引擎"]
    Phone["手機 PWA (掃描 QR Code 加入主畫面)"] <-->|"即時雙向同步"| SyncEngine

    SyncEngine <-->|"通道 1: 同 Wi-Fi 毫秒級同步"| LocalServer["ReaderServer.exe (Windows 原生輕量同步伺服器)"]
    SyncEngine <-->|"通道 2: 出門在外 4G/5G 跨網同步"| Gist["GitHub Gist 免費私人雲端同步"]

    PC --> Trans["雙引擎智慧翻譯器"]
    Phone --> Trans
    Trans --> FastAI["劃詞極速引擎 (Groq / 免 Key 備援)"]
    Trans --> DeepAI["段落精翻與語法引擎 (SiliconFlow / 智譜 GLM / OpenRouter / Mistral / Ollama)"]
```

## 2. 核心模組清單

1. **`server/ReaderServer.cs` & `ReaderServer.exe`**：
   - 使用 Windows 內建 .NET C# 編譯器直接編譯為單一輕量執行檔，無需安裝 Node.js 或 Python，雙擊 `啟動閱讀器.bat` 即可運行。
   - 使用非特權 `TcpListener` 綁定區網連接埠（預設 `8787`），免系統管理員權限即可讓同 Wi-Fi 手機直接連線。
   - 提供 `/api/info`（自動偵測電腦 Wi-Fi 區網 IP）、`/api/sync`（基於時間戳 `updatedAt` 的書籍、進度、翻譯快取、生字本雙向增量合併儲存）與 `/api/proxy-ai`（解決跨網域 CORS 並讓手機也能呼叫電腦本機的 Ollama 模型）。
2. **`web/` 響應式 PWA 閱讀器前端**：
   - **多格式解析 (`js/parsers.js`)**：支援原生 `.epub`（純前端 ZIP + `DecompressionStream` 解壓與 OPF 章節提取）、`.md`、`.txt` 與直接貼上外文文章。
   - **翻譯與學習 (`js/translator.js`)**：內建澳門免 VPN 免費 AI 平台預設範本（Groq、硅基流動 SiliconFlow、智譜 GLM-4-Flash、OpenRouter `:free`、Mistral AI、本地 Ollama），並附帶免 Key 開箱即用翻譯備援。
   - **跨裝置同步 (`js/storage-sync.js` & `js/qrcode.js`)**：自動產生區網連線 SVG QR Code、跨裝置閱讀進度接續提示、GitHub Gist 外網免費雲端同步、JSON 備份匯出入。
   - **生字本與抽認卡**：儲存單字、音標/釋義、原句上下文與 AI 語境筆記，支援翻牌複習與匯出 Anki CSV / Markdown。
