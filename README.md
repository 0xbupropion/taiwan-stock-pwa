# 台股自動選股 PWA（布布版 🐻）

一個可以加入 iPhone 主畫面、全螢幕開啟的台股盤後分析 App。
**所有功能每天自動更新**：GitHub Actions 在每個交易日台北時間 **15:40** 與 **18:30**
自動抓證交所／櫃買中心盤後資料、重新計算評分與排行、commit 資料並部署網站，
你什麼都不用做，打開 App 就是最新盤後資料。

功能：總覽盤後熱力圖／市場漲跌／類股、自動選股（評分＋強力關注～謹慎標籤）、
投本比排行（1/5/10/20 日）、產業比較＋最多 6 家公司同圖比較、自選股、
個股頁（週 K 在最前、月單位基本面圖含存銷比、法人／資券／股利／財報）。
App 圖示是布布小熊（拿玫瑰和 520 氣球那隻）。

---

## 上線步驟（只要做一次，約 5 分鐘）

你已經有 GitHub 帳號 `0xbupropion`，也建好公開 repo
[`0xbupropion/taiwan-stock-pwa`](https://github.com/0xbupropion/taiwan-stock-pwa) 了。
剩下三步：

### 1. 把這個套件的檔案放進 repo

方法 A（不用打指令，推薦）：

1. 解壓縮 `taiwan-stock-pwa.zip`。
2. 打開 repo 頁面 → **Add file → Upload files**。
3. 把解壓後**資料夾裡面的所有檔案和資料夾**拖進去
   （`index.html`、`assets/`、`data/`、`icons/`、`scripts/`、`.github/`、
   `manifest.webmanifest`、`sw.js`、`README.md` 等，全部都要；
   注意 `.github` 是隱藏資料夾，拖曳時確認有一起進去）。
4. 按 **Commit changes**。

方法 B（有 git 的電腦）：

```bash
git clone https://github.com/0xbupropion/taiwan-stock-pwa.git
# 把套件內容複製進 taiwan-stock-pwa/ 後：
cd taiwan-stock-pwa
git add -A && git commit -m "initial commit" && git push
```

### 2. 開啟 GitHub Pages（選 GitHub Actions）

Repo 頁面 → **Settings → Pages** → Build and deployment → Source 選
**GitHub Actions**。

### 3. 確認 Actions 權限並手動跑第一次

1. Repo 頁面 → **Settings → Actions → General** →
   Workflow permissions 選 **Read and write permissions** → Save。
   （這樣每日更新才能把新資料 commit 回 repo。）
2. Repo 頁面 → **Actions** 分頁 → 左邊選 **Update data and deploy Pages**
   → **Run workflow** → Run。
3. 等它跑完變綠色勾勾（第一次約幾分鐘），網站就上線了：
   **https://0xbupropion.github.io/taiwan-stock-pwa/**

之後每個交易日 15:40、18:30 會自動更新＋部署，不用再管它。
（15:40 那班先抓到上櫃和投信資料；證交所每日行情公布較晚，
18:30 那班會把上市行情補齊。假日自動跳過、保留最近交易日資料。）

> 小提醒：GitHub 的排程偶爾會延遲幾分鐘到幾十分鐘，屬正常現象。
> 如果 repo 連續 60 天完全沒活動，GitHub 會暫停排程——
> 但每日資料 commit 本身就是活動，正常使用不會被停。

---

## 加入 iPhone 主畫面

1. 用 iPhone 的 **Safari** 打開 https://0xbupropion.github.io/taiwan-stock-pwa/
   （不要用 LINE 等 App 內建瀏覽器）。
2. 點下方**分享按鈕**（方框加箭頭）。
3. 往下滑選「**加入主畫面**」→ 名稱「台股」→ 加入。
4. 桌面出現布布小熊圖示，點開就是全螢幕 App。

Android：用 Chrome 打開網址，選單 →「安裝應用程式」或頁面右上角的
「加入主畫面」按鈕。電腦瀏覽器直接開網址也能用（寬螢幕版面）。

自選股存在你手機瀏覽器裡（localStorage），不會上傳到任何地方；
換手機或清除瀏覽器資料會消失。

---

## 每日更新是怎麼運作的

```
GitHub Actions（平日 15:40 / 18:30 台北時間）
  → python3 scripts/update_data.py
      抓 TWSE + TPEx 官方盤後資料（行情、估值、月營收、財報、投信買賣超）
      計算評分、熱力圖、市場廣度、類股、投本比排行、產業聚合
      輸出 data/*.json
  → 資料有變就 commit 回 repo
  → 同一個流程部署 GitHub Pages
你的手機打開 App → 讀最新 data/*.json（service worker 網路優先，離線用快取）
個股明細（週K、基本面圖、法人、資券、股利、財報）
  → 打開時即時向 FinMind 抓該股最新資料，所以也永遠是最新盤後
```

可靠性設計：任一必要來源失敗或檔數異常時，管線會直接失敗並
**保留舊資料不覆寫**，網站不會變空白；下一個排程會自動再試。
投信每日買賣超快取在 `data/cache/`（隨 repo 保存），
1/5/10/20 日投本比由最近 20 個交易日累加。

## 資料來源與限制（老實說）

- 全市場資料：臺灣證券交易所、櫃買中心官方開放資料（免費、無需金鑰），
  盤後更新，**非即時行情**。股票母體為上市＋上櫃普通股（約 1,998 家），
  不含 ETF、權證。
- 個股明細：FinMind 公開 API（瀏覽器直接抓取）。
- 評分是透明的規則模型（成長 30／獲利 30／估值 25／安全 15），
  標籤 強力關注～謹慎，**僅供參考，不是投資建議**，不保證獲利。
- 付費資料拿不到、也不假裝有：IBES 法人預估／分析師評等、
  券商分點主力追蹤、集保大戶持股分散，介面會標示「未提供（付費資料）」。
- 存銷比＝最新一季存貨 ÷ 近三個月營收，存貨本身每季才公布一次，
  圖上會註明。股利殖利率／配發率／填息、ROIC 為公開資料推估，圖上標註算法。

## 本機執行（想自己跑資料更新時）

```bash
python3 scripts/update_data.py     # 只用 Python 標準函式庫，不用安裝套件
python3 -m http.server 8000        # 然後開 http://localhost:8000
```

## 檔案結構

```
index.html                  App 主頁
assets/app.js, charts.js    前端邏輯與自寫 canvas 圖表（零外部相依）
assets/app.css              深色儀表板樣式（紅漲綠跌）
manifest.webmanifest        PWA 設定（名稱「台股」、standalone）
sw.js                       Service worker（離線快取）
icons/                      布布小熊圖示（192/512/apple-touch/maskable/favicon）
data/*.json                 每日管線產生的全市場資料
data/cache/                 投信買賣超每日快取（投本比用）
scripts/update_data.py      資料管線
.github/workflows/update.yml 每日更新＋部署（單一 workflow）
PIPELINE_NOTES.md           管線端點、評分公式與限制細節
```
