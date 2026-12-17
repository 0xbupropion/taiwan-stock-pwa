# 資料管線筆記（給 README 整合用）

`python3 scripts/update_data.py`（Python 3 標準函式庫，無需安裝套件）從
TWSE / TPEx 官方開放資料抓取盤後資料，計算評分與各項排行，輸出
`data/*.json`。GitHub Actions（`.github/workflows/update.yml`）於台北時間
平日 15:40 與 18:30 自動執行、commit 資料並部署 GitHub Pages。

## 資料來源（皆為官方免費端點，無需金鑰）

| 資料 | 上市 (TWSE OpenAPI) | 上櫃 (TPEx OpenAPI) |
|---|---|---|
| 每日行情 | `openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL` | `tpex.org.tw/openapi/v1/tpex_mainboard_quotes` |
| 本益比/股價淨值比/殖利率 | `.../exchangeReport/BWIBBU_ALL` | `.../tpex_mainboard_peratio_analysis` |
| 月營收 | `.../opendata/t187ap05_L` | `.../mopsfin_t187ap05_O` |
| 公司基本資料（含實收資本額、產業別） | `.../opendata/t187ap03_L` | `.../mopsfin_t187ap03_O` |
| 綜合損益表（毛利率） | `.../opendata/t187ap06_L_ci` | `.../mopsfin_t187ap06_O_ci` |
| 資產負債表（負債比、股本備援） | `.../opendata/t187ap07_L_ci` | `.../mopsfin_t187ap07_O_ci` |
| EPS/稅後淨利 | `.../opendata/t187ap14_L` | `.../mopsfin_t187ap14_O` |
| 投信買賣超 | `twse.com.tw/rwd/zh/fund/T86?date=YYYYMMDD&selectType=ALLBUT0999`（可查歷史日） | `tpex.org.tw/openapi/v1/tpex_3insti_daily_trading`（最新日）+ 網站歷史查詢 |

股票母體 = 公司基本資料中的普通股（上市+上櫃），不含 ETF、權證。
財報為累計（YTD）數字；ROE 以累計稅後淨利/權益總計年化（×4/季別）。

## 投本比

投本比 (%) = 投信買賣超張數 ÷ 股本張數 × 100；
股本張數 = 實收資本額 ÷ 面額 10 元 ÷ 1000（資產負債表股本為備援）。
每日投信買賣超快取於 `data/cache/trust_YYYYMMDD.json`（隨 repo commit），
重跑只補缺日；1/5/10/20 日排行由最近 20 個交易日快取累加，
各取買超/賣超前 100 名（以投本比排序）。

## 評分模型（0–100，規則式，非投資建議）

| 面向 | 權重 | 依據 |
|---|---|---|
| 成長 growth | 30% | 月營收年增率（80%）+ 月增率（20%），分段線性映射 |
| 獲利 profitability | 30% | 累計 EPS（40%）、毛利率（30%）、年化 ROE（30%）；無財報時以本益比倒數（盈餘殖利率）推估 |
| 估值 valuation | 25% | 本益比（50%）、股價淨值比（25%）、殖利率（25%） |
| 安全 safety | 15% | 負債比（60%）、成交金額流動性（40%，log 尺度） |

缺資料的面向以中性 50 分計並在 risks 註明。標籤：≥75 強力關注、
≥62 關注、≥48 中性、≥35 保守、<35 謹慎。reasons/risks 為依門檻產生的
中文短句（各最多 4 條）。

## 輸出檔案

- `data/meta.json`：產生時間、資料日期、營收月份、財報季別、檔數、來源、備註
- `data/stocks.json`：全市場個股（依分數排序）
- `data/overview.json`：漲跌家數/分布、熱力圖名單（成交額/量/漲跌停/強弱勢各 60 檔）、產業別（全部/上市/上櫃）
- `data/trust.json`：投本比 1/5/10/20 日買賣超排行
- `data/industries.json`：產業平均分數/估值/營收年增與代表股

## 可靠性設計

- 任一必要來源失敗或檔數異常（總數 <1500、上市 <800、上櫃 <600、
  有價檔數 <1400）→ 非零結束且**不覆寫**既有好資料。
- 抓取失敗自動重試（指數退避）；JSON 以暫存檔 + rename 原子寫入。
- 非交易日執行時保留最近交易日資料（data_date 為行情實際日期）。
- 上市/上櫃行情日期不一致時，data_date 取較舊者並在 meta.notes 說明
  （TWSE 每日行情公布較晚，18:30 的排程即為補抓）。

## 限制

- 盤後資料，非即時行情；GitHub Actions 排程可能延遲。
- 上櫃投信歷史日用 TPEx 網站查詢
  `tpex.org.tw/www/zh-tw/insti/dailyTrade?date=YYYY/MM/DD&type=Daily&sect=AL`
  （第 13 欄為投信買賣超，已與 OpenAPI 最新日交叉驗證一致），
  OpenAPI 最新日為備援。TPEx 端點偶有逾時/520/525，管線會重試；
  抓失敗的那天不寫快取，下次執行自動補抓。
- 首次執行需回補 20 個交易日投信資料，TPEx 較慢時可能需數分鐘；
  之後每日只抓 1 天。快取保留 90 天。
- 金融業等特殊產業財報欄位不同，毛利率等指標可能缺漏（以中性分計）。
- 評分是透明的規則模型，不含法人共識、籌碼面（除投本比）與技術面。
