using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace LingoReadServer
{
    class Program
    {
        private static string BaseDir;
        private static string WebDir;
        private static string DataDir;
        private static string SyncFilePath;
        private static readonly object SyncLock = new object();
        private static int Port = 8787;
        private static bool OpenBrowser = true;

        static void Main(string[] args)
        {
            // Enable TLS 1.2 and TLS 1.3 (if available on OS) for outbound HTTPS AI proxy requests
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768;
                try { ServicePointManager.SecurityProtocol |= (SecurityProtocolType)12288; } catch { }
            }
            catch { }

            BaseDir = AppDomain.CurrentDomain.BaseDirectory;
            // If compiled into root workspace, web/ and data/ are right next to exe
            WebDir = Path.Combine(BaseDir, "web");
            DataDir = Path.Combine(BaseDir, "data");
            if (!Directory.Exists(DataDir)) Directory.CreateDirectory(DataDir);
            SyncFilePath = Path.Combine(DataDir, "sync-store.json");

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--port" && i + 1 < args.Length)
                {
                    int.TryParse(args[i + 1], out Port);
                    i++;
                }
                else if (args[i] == "--no-browser")
                {
                    OpenBrowser = false;
                }
            }

            InitializeSyncStore();

            TcpListener listener = null;
            int attempts = 0;
            while (attempts < 10)
            {
                try
                {
                    listener = new TcpListener(IPAddress.Any, Port);
                    listener.Start();
                    break;
                }
                catch (SocketException)
                {
                    Port++;
                    attempts++;
                }
            }

            if (listener == null)
            {
                Console.WriteLine("無法啟動同步伺服器：連接埠被佔用。");
                return;
            }

            List<string> lanIps = GetLanIPv4Addresses();
            string primaryLanUrl = lanIps.Count > 0
                ? string.Format("http://{0}:{1}", lanIps[0], Port)
                : string.Format("http://localhost:{0}", Port);

            try { Console.OutputEncoding = Encoding.UTF8; } catch { }
            Console.WriteLine("==========================================================");
            Console.WriteLine("  閱譯 LingoRead — 電腦 × 手機同步 AI 翻譯閱讀器已啟動！");
            Console.WriteLine("==========================================================");
            Console.WriteLine("  電腦本機開啟 : http://localhost:" + Port);
            foreach (string ip in lanIps)
            {
                Console.WriteLine("  手機同步網址 : http://" + ip + ":" + Port + " (請連相同 Wi-Fi)");
            }
            Console.WriteLine("  同步資料目錄 : " + DataDir);
            Console.WriteLine("----------------------------------------------------------");
            Console.WriteLine("  提示：在網頁右上角點擊「同步」即可顯示手機掃描 QR Code。");
            Console.WriteLine("  關閉此視窗或按 Ctrl+C 即可停止伺服器。");
            Console.WriteLine("==========================================================");

            if (OpenBrowser)
            {
                string targetUrl = string.Format("http://localhost:{0}", Port);
                try
                {
                    Process.Start(new ProcessStartInfo(targetUrl) { UseShellExecute = true });
                }
                catch
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo("cmd.exe", "/c start \"\" \"" + targetUrl + "\"")
                        {
                            CreateNoWindow = true,
                            UseShellExecute = false
                        });
                    }
                    catch { }
                }
            }

            while (true)
            {
                try
                {
                    TcpClient client = listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClient, client);
                }
                catch (Exception ex)
                {
                    Console.WriteLine("連線處理錯誤: " + ex.Message);
                }
            }
        }

        private static void InitializeSyncStore()
        {
            lock (SyncLock)
            {
                if (!File.Exists(SyncFilePath))
                {
                    var emptyStore = new Dictionary<string, object>
                    {
                        { "version", 1 },
                        { "updatedAt", GetUnixMs() },
                        { "books", new Dictionary<string, object>() },
                        { "progress", new Dictionary<string, object>() },
                        { "translations", new Dictionary<string, object>() },
                        { "vocab", new Dictionary<string, object>() },
                        { "settings", new Dictionary<string, object>() }
                    };
                    var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                    File.WriteAllText(SyncFilePath, serializer.Serialize(emptyStore), Encoding.UTF8);
                }
            }
        }

        private static long GetUnixMs()
        {
            return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }

        private static List<string> GetLanIPv4Addresses()
        {
            var result = new List<string>();
            var fallback = new List<string>();
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    string desc = (ni.Description + " " + ni.Name).ToLowerInvariant();
                    bool isVirtual = desc.Contains("virtual") || desc.Contains("vmware") || desc.Contains("vbox") || desc.Contains("WSL") || desc.Contains("hyper-v") || desc.Contains("docker");

                    foreach (UnicastIPAddressInformation ip in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (ip.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(ip.Address))
                        {
                            string ipStr = ip.Address.ToString();
                            if (ipStr.StartsWith("169.254.")) continue;
                            if (!isVirtual && (ipStr.StartsWith("192.168.") || ipStr.StartsWith("10.") || ipStr.StartsWith("172.")))
                            {
                                result.Add(ipStr);
                            }
                            else
                            {
                                fallback.Add(ipStr);
                            }
                        }
                    }
                }
            }
            catch { }

            foreach (var f in fallback)
            {
                if (!result.Contains(f)) result.Add(f);
            }
            return result;
        }

        private static void HandleClient(object obj)
        {
            TcpClient client = (TcpClient)obj;
            client.ReceiveTimeout = 30000;
            client.SendTimeout = 30000;
            try
            {
                using (client)
                using (NetworkStream stream = client.GetStream())
                {
                    HttpRequestData req = ParseHttpRequest(stream);
                    if (req == null) return;

                    // Handle CORS Preflight
                    if (req.Method == "OPTIONS")
                    {
                        WriteResponse(stream, 204, "No Content", "text/plain", new byte[0]);
                        return;
                    }

                    if (req.Path == "/api/info" && req.Method == "GET")
                    {
                        HandleApiInfo(stream);
                        return;
                    }

                    if (req.Path == "/api/sync" && req.Method == "GET")
                    {
                        HandleGetSync(stream);
                        return;
                    }

                    if (req.Path == "/api/sync" && req.Method == "POST")
                    {
                        HandlePostSync(stream, req.BodyText);
                        return;
                    }

                    if (req.Path == "/api/proxy-ai" && req.Method == "POST")
                    {
                        HandleProxyAi(stream, req.BodyText);
                        return;
                    }

                    if (req.Method == "GET" || req.Method == "HEAD")
                    {
                        ServeStaticFile(stream, req.Path, req.Method == "HEAD");
                        return;
                    }

                    WriteJsonResponse(stream, 404, "{\"error\":\"Not Found\"}");
                }
            }
            catch
            {
                // Ignore client disconnect errors
            }
        }

        private class HttpRequestData
        {
            public string Method;
            public string Path;
            public string Query;
            public Dictionary<string, string> Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            public byte[] BodyBytes;
            public string BodyText
            {
                get { return BodyBytes != null ? Encoding.UTF8.GetString(BodyBytes) : ""; }
            }
        }

        private static HttpRequestData ParseHttpRequest(NetworkStream stream)
        {
            var headerBytes = new List<byte>();
            int b;
            int matchState = 0; // looking for \r\n\r\n
            while ((b = stream.ReadByte()) != -1)
            {
                headerBytes.Add((byte)b);
                if (headerBytes.Count > 65536) return null; // Header too large

                if ((matchState == 0 || matchState == 2) && b == '\r') matchState++;
                else if ((matchState == 1 || matchState == 3) && b == '\n') matchState++;
                else matchState = (b == '\r') ? 1 : 0;

                if (matchState == 4) break;
            }

            if (headerBytes.Count == 0) return null;
            string headerText = Encoding.UTF8.GetString(headerBytes.ToArray());
            string[] lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.None);
            if (lines.Length == 0 || string.IsNullOrEmpty(lines[0])) return null;

            string[] firstLine = lines[0].Split(' ');
            if (firstLine.Length < 2) return null;

            var req = new HttpRequestData();
            req.Method = firstLine[0].ToUpperInvariant();
            string rawUrl = firstLine[1];
            int qIdx = rawUrl.IndexOf('?');
            if (qIdx >= 0)
            {
                req.Path = Uri.UnescapeDataString(rawUrl.Substring(0, qIdx));
                req.Query = rawUrl.Substring(qIdx + 1);
            }
            else
            {
                req.Path = Uri.UnescapeDataString(rawUrl);
                req.Query = "";
            }

            for (int i = 1; i < lines.Length; i++)
            {
                if (string.IsNullOrEmpty(lines[i])) break;
                int cIdx = lines[i].IndexOf(':');
                if (cIdx > 0)
                {
                    string k = lines[i].Substring(0, cIdx).Trim();
                    string v = lines[i].Substring(cIdx + 1).Trim();
                    req.Headers[k] = v;
                }
            }

            int contentLength = 0;
            if (req.Headers.ContainsKey("Content-Length"))
            {
                int.TryParse(req.Headers["Content-Length"], out contentLength);
            }

            if (contentLength > 0)
            {
                if (contentLength > 60 * 1024 * 1024) return null; // Cap at 60 MB
                req.BodyBytes = new byte[contentLength];
                int readTotal = 0;
                while (readTotal < contentLength)
                {
                    int n = stream.Read(req.BodyBytes, readTotal, contentLength - readTotal);
                    if (n <= 0) break;
                    readTotal += n;
                }
            }
            else
            {
                req.BodyBytes = new byte[0];
            }

            return req;
        }

        private static void HandleApiInfo(NetworkStream stream)
        {
            var ips = GetLanIPv4Addresses();
            var urls = new List<string>();
            foreach (var ip in ips)
            {
                urls.Add(string.Format("http://{0}:{1}", ip, Port));
            }

            var info = new Dictionary<string, object>
            {
                { "ok", true },
                { "port", Port },
                { "machineName", Environment.MachineName },
                { "lanIps", ips },
                { "lanUrls", urls },
                { "primaryUrl", urls.Count > 0 ? urls[0] : string.Format("http://localhost:{0}", Port) },
                { "serverTime", GetUnixMs() }
            };

            var serializer = new JavaScriptSerializer();
            WriteJsonResponse(stream, 200, serializer.Serialize(info));
        }

        private static void HandleGetSync(NetworkStream stream)
        {
            string json;
            lock (SyncLock)
            {
                InitializeSyncStore();
                json = File.ReadAllText(SyncFilePath, Encoding.UTF8);
            }
            WriteJsonResponse(stream, 200, json);
        }

        private static void HandlePostSync(NetworkStream stream, string bodyJson)
        {
            try
            {
                var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                var incoming = serializer.Deserialize<Dictionary<string, object>>(bodyJson);
                if (incoming == null)
                {
                    WriteJsonResponse(stream, 400, "{\"ok\":false,\"error\":\"Invalid JSON\"}");
                    return;
                }

                string mergedJson;
                lock (SyncLock)
                {
                    InitializeSyncStore();
                    string currentText = File.ReadAllText(SyncFilePath, Encoding.UTF8);
                    var store = serializer.Deserialize<Dictionary<string, object>>(currentText)
                                ?? new Dictionary<string, object>();

                    MergeCollection(store, incoming, "books");
                    MergeCollection(store, incoming, "progress");
                    MergeCollection(store, incoming, "translations");
                    MergeCollection(store, incoming, "vocab");
                    MergeCollection(store, incoming, "settings");

                    store["updatedAt"] = GetUnixMs();
                    mergedJson = serializer.Serialize(store);
                    File.WriteAllText(SyncFilePath, mergedJson, Encoding.UTF8);
                }

                WriteJsonResponse(stream, 200, mergedJson);
            }
            catch (Exception ex)
            {
                var serializer = new JavaScriptSerializer();
                var err = new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } };
                WriteJsonResponse(stream, 500, serializer.Serialize(err));
            }
        }

        private static void MergeCollection(Dictionary<string, object> store, Dictionary<string, object> incoming, string key)
        {
            if (!incoming.ContainsKey(key) || incoming[key] == null) return;
            var inDict = incoming[key] as Dictionary<string, object>;
            if (inDict == null) return;

            Dictionary<string, object> storeDict = null;
            if (store.ContainsKey(key) && store[key] is Dictionary<string, object>)
            {
                storeDict = (Dictionary<string, object>)store[key];
            }
            else
            {
                storeDict = new Dictionary<string, object>();
                store[key] = storeDict;
            }

            foreach (var kv in inDict)
            {
                var inItem = kv.Value as Dictionary<string, object>;
                if (inItem == null)
                {
                    storeDict[kv.Key] = kv.Value;
                    continue;
                }

                if (!storeDict.ContainsKey(kv.Key) || !(storeDict[kv.Key] is Dictionary<string, object>))
                {
                    storeDict[kv.Key] = inItem;
                    continue;
                }

                var curItem = (Dictionary<string, object>)storeDict[kv.Key];
                long inTs = ExtractTimestamp(inItem);
                long curTs = ExtractTimestamp(curItem);

                // Special optimization: if incoming book summary omits heavy chapters array when unchanged, preserve chapters
                if (key == "books" && inTs >= curTs)
                {
                    if (!inItem.ContainsKey("chapters") && curItem.ContainsKey("chapters"))
                    {
                        inItem["chapters"] = curItem["chapters"];
                    }
                    storeDict[kv.Key] = inItem;
                }
                else if (inTs >= curTs)
                {
                    storeDict[kv.Key] = inItem;
                }
            }
        }

        private static long ExtractTimestamp(Dictionary<string, object> item)
        {
            if (item == null || !item.ContainsKey("updatedAt") || item["updatedAt"] == null) return 0;
            try
            {
                return Convert.ToInt64(item["updatedAt"]);
            }
            catch
            {
                return 0;
            }
        }

        private static void HandleProxyAi(NetworkStream stream, string bodyJson)
        {
            try
            {
                var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                var reqObj = serializer.Deserialize<Dictionary<string, object>>(bodyJson);
                if (reqObj == null || !reqObj.ContainsKey("url"))
                {
                    WriteJsonResponse(stream, 400, "{\"error\":\"Missing target url\"}");
                    return;
                }

                string targetUrl = Convert.ToString(reqObj["url"]);
                Uri uri;
                if (!Uri.TryCreate(targetUrl, UriKind.Absolute, out uri) || (uri.Scheme != "https" && uri.Scheme != "http"))
                {
                    WriteJsonResponse(stream, 400, "{\"error\":\"Invalid URL scheme\"}");
                    return;
                }

                // Restrict local HTTP calls strictly to Ollama default port 11434 to prevent SSRF to arbitrary internal services
                if (uri.IsLoopback && uri.Port != 11434)
                {
                    WriteJsonResponse(stream, 403, "{\"error\":\"Loopback proxy only permitted for local Ollama port 11434\"}");
                    return;
                }

                string apiKey = reqObj.ContainsKey("apiKey") ? Convert.ToString(reqObj["apiKey"]) : "";
                string payload = reqObj.ContainsKey("payload") ? serializer.Serialize(reqObj["payload"]) : "{}";

                HttpWebRequest webReq = (HttpWebRequest)WebRequest.Create(targetUrl);
                webReq.Method = "POST";
                webReq.ContentType = "application/json; charset=utf-8";
                webReq.Accept = "application/json";
                webReq.UserAgent = "LingoRead-Reader/1.0";
                webReq.Timeout = 45000;

                if (!string.IsNullOrEmpty(apiKey))
                {
                    webReq.Headers["Authorization"] = "Bearer " + apiKey;
                }

                // OpenRouter optional headers
                if (targetUrl.Contains("openrouter.ai"))
                {
                    webReq.Headers["HTTP-Referer"] = "http://localhost:8787";
                    webReq.Headers["X-Title"] = "LingoRead Reader";
                }

                byte[] payloadBytes = Encoding.UTF8.GetBytes(payload);
                webReq.ContentLength = payloadBytes.Length;
                using (Stream reqStream = webReq.GetRequestStream())
                {
                    reqStream.Write(payloadBytes, 0, payloadBytes.Length);
                }

                try
                {
                    using (HttpWebResponse resp = (HttpWebResponse)webReq.GetResponse())
                    using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string respBody = reader.ReadToEnd();
                        WriteJsonResponse(stream, (int)resp.StatusCode, respBody);
                    }
                }
                catch (WebException wex)
                {
                    if (wex.Response != null)
                    {
                        using (HttpWebResponse errResp = (HttpWebResponse)wex.Response)
                        using (StreamReader reader = new StreamReader(errResp.GetResponseStream(), Encoding.UTF8))
                        {
                            string errBody = reader.ReadToEnd();
                            WriteJsonResponse(stream, (int)errResp.StatusCode, errBody);
                        }
                    }
                    else
                    {
                        var err = new Dictionary<string, object> { { "error", wex.Message } };
                        WriteJsonResponse(stream, 502, serializer.Serialize(err));
                    }
                }
            }
            catch (Exception ex)
            {
                var serializer = new JavaScriptSerializer();
                var err = new Dictionary<string, object> { { "error", ex.Message } };
                WriteJsonResponse(stream, 500, serializer.Serialize(err));
            }
        }

        private static void ServeStaticFile(NetworkStream stream, string urlPath, bool headOnly)
        {
            if (string.IsNullOrEmpty(urlPath) || urlPath == "/") urlPath = "/index.html";
            string cleanRel = urlPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);

            string fullPath = Path.GetFullPath(Path.Combine(WebDir, cleanRel));
            string fullWebRoot = Path.GetFullPath(WebDir);

            // Prevent path traversal
            if (!fullPath.StartsWith(fullWebRoot, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
            {
                WriteResponse(stream, 404, "Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("404 Not Found"));
                return;
            }

            string ext = Path.GetExtension(fullPath).ToLowerInvariant();
            string mime = GetMimeType(ext);
            byte[] bytes = File.ReadAllBytes(fullPath);
            WriteResponse(stream, 200, "OK", mime, headOnly ? new byte[0] : bytes, bytes.Length);
        }

        private static string GetMimeType(string ext)
        {
            switch (ext)
            {
                case ".html": return "text/html; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".svg": return "image/svg+xml";
                case ".png": return "image/png";
                case ".ico": return "image/x-icon";
                case ".webmanifest": return "application/manifest+json; charset=utf-8";
                default: return "application/octet-stream";
            }
        }

        private static void WriteJsonResponse(NetworkStream stream, int statusCode, string json)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            WriteResponse(stream, statusCode, GetStatusText(statusCode), "application/json; charset=utf-8", bytes, bytes.Length);
        }

        private static string GetStatusText(int code)
        {
            switch (code)
            {
                case 200: return "OK";
                case 204: return "No Content";
                case 400: return "Bad Request";
                case 403: return "Forbidden";
                case 404: return "Not Found";
                case 502: return "Bad Gateway";
                default: return "Internal Server Error";
            }
        }

        private static void WriteResponse(NetworkStream stream, int statusCode, string statusText, string contentType, byte[] body, int? explicitLength = null)
        {
            int len = explicitLength.HasValue ? explicitLength.Value : (body != null ? body.Length : 0);
            StringBuilder sb = new StringBuilder();
            sb.AppendFormat("HTTP/1.1 {0} {1}\r\n", statusCode, statusText);
            sb.AppendFormat("Content-Type: {0}\r\n", contentType);
            sb.AppendFormat("Content-Length: {0}\r\n", len);
            sb.Append("Access-Control-Allow-Origin: *\r\n");
            sb.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
            sb.Append("Access-Control-Allow-Headers: Content-Type, Authorization\r\n");
            sb.Append("Cache-Control: no-cache\r\n");
            sb.Append("Connection: close\r\n\r\n");

            byte[] headerBytes = Encoding.UTF8.GetBytes(sb.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            if (body != null && body.Length > 0)
            {
                stream.Write(body, 0, body.Length);
            }
            stream.Flush();
        }
    }
}
