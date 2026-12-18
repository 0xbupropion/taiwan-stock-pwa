#!/usr/bin/env python3
"""Taiwan stock PWA data pipeline (stdlib only).

Fetches TWSE + TPEx official open data, computes scores / breadth /
heatmap / sector & industry aggregates / investment-trust (投信) 投本比
rankings, and writes compact JSON into ../data/.

Run from package root:  python3 scripts/update_data.py
Exit code 0 on success; nonzero (keeping previous good data) on failure.
See PIPELINE_NOTES.md for endpoints, scoring formula and limitations.
"""
import csv
import io
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
CACHE_DIR = os.path.join(DATA_DIR, "cache")
TZ_TPE = timezone(timedelta(hours=8))
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36 "
      "taiwan-stock-pwa-data-pipeline/1.0")

TWSE = "https://openapi.twse.com.tw/v1"
TPEX = "https://www.tpex.org.tw/openapi/v1"

ENDPOINTS = {
    # key: (url, required?, min_rows)
    "twse_quotes":   (f"{TWSE}/exchangeReport/STOCK_DAY_ALL", True, 800),
    "twse_valuation": (f"{TWSE}/exchangeReport/BWIBBU_ALL", True, 800),
    "twse_revenue":  (f"{TWSE}/opendata/t187ap05_L", True, 800),
    "twse_company":  (f"{TWSE}/opendata/t187ap03_L", True, 800),
    "twse_income":   (f"{TWSE}/opendata/t187ap06_L_ci", False, 500),
    "twse_balance":  (f"{TWSE}/opendata/t187ap07_L_ci", False, 500),
    "twse_eps":      (f"{TWSE}/opendata/t187ap14_L", False, 500),
    "tpex_quotes":   (f"{TPEX}/tpex_mainboard_quotes", True, 600),
    "tpex_valuation": (f"{TPEX}/tpex_mainboard_peratio_analysis", True, 600),
    "tpex_revenue":  (f"{TPEX}/mopsfin_t187ap05_O", True, 600),
    "tpex_company":  (f"{TPEX}/mopsfin_t187ap03_O", True, 600),
    "tpex_income":   (f"{TPEX}/mopsfin_t187ap06_O_ci", False, 400),
    "tpex_balance":  (f"{TPEX}/mopsfin_t187ap07_O_ci", False, 400),
    "tpex_eps":      (f"{TPEX}/mopsfin_t187ap14_O", False, 400),
}

# TWSE/TPEx industry code -> name (fallback when revenue row is missing)
INDUSTRY_CODES = {
    "01": "水泥工業", "02": "食品工業", "03": "塑膠工業", "04": "紡織纖維",
    "05": "電機機械", "06": "電器電纜", "08": "玻璃陶瓷", "09": "造紙工業",
    "10": "鋼鐵工業", "11": "橡膠工業", "12": "汽車工業", "14": "建材營造",
    "15": "航運業", "16": "觀光餐旅", "17": "金融保險", "18": "貿易百貨",
    "20": "其他", "21": "化學工業", "22": "生技醫療業", "23": "油電燃氣業",
    "24": "半導體業", "25": "電腦及週邊設備業", "26": "光電業",
    "27": "通信網路業", "28": "電子零組件業", "29": "電子通路業",
    "30": "資訊服務業", "31": "其他電子業", "32": "文化創意業",
    "33": "農業科技", "34": "電子商務", "35": "綠能環保", "36": "數位雲端",
    "37": "運動休閒", "38": "居家生活",
}


# ---------------------------------------------------------------- utilities
def log(*a):
    print("[update_data]", *a, flush=True)


class _Redirect307(urllib.request.HTTPRedirectHandler):
    # TWSE occasionally answers 307; urllib does not follow it by default.
    def http_error_307(self, req, fp, code, msg, headers):
        return self.http_error_302(req, fp, code, msg, headers)

    http_error_308 = http_error_307


_OPENER = urllib.request.build_opener(_Redirect307)


def fetch_json(url, retries=4, timeout=60):
    """GET JSON with exponential backoff. Returns parsed object or raises."""
    import gzip
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA, "Accept": "application/json",
                "Accept-Encoding": "gzip"})
            with _OPENER.open(req, timeout=timeout) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            return json.loads(raw.decode("utf-8-sig"))
        except Exception as e:  # noqa: BLE001 - retry any transport/parse error
            last = e
            wait = min(30, 3 * (2 ** i))
            log(f"  retry {i + 1}/{retries} {url} ({e}); sleep {wait}s")
            if i < retries - 1:
                time.sleep(wait)
    raise RuntimeError(f"fetch failed: {url}: {last}")


def num(v):
    """Parse a number from TWSE/TPEx string fields; None if absent/'--'."""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    s = str(v).strip().replace(",", "").replace("+", "")
    if s in ("", "-", "--", "---", "N/A", "null"):
        return None
    try:
        f = float(s)
    except ValueError:
        return None
    return f if math.isfinite(f) else None


def rnd(v, nd=2):
    if v is None:
        return None
    r = round(float(v), nd)
    return int(r) if r == int(r) and nd == 0 else r


def roc_to_date(s):
    """'1151216' -> date(2026,12,16); also accepts '20261216'."""
    s = re.sub(r"\D", "", str(s or ""))
    if len(s) == 7:  # ROC yyyMMdd
        return date(int(s[:3]) + 1911, int(s[3:5]), int(s[5:7]))
    if len(s) == 8:
        return date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    return None


def roc_to_month(s):
    """'11511' -> '2026-11'."""
    s = re.sub(r"\D", "", str(s or ""))
    if len(s) == 5:
        return f"{int(s[:3]) + 1911:04d}-{int(s[3:5]):02d}"
    if len(s) == 6:
        return f"{int(s[:4]):04d}-{int(s[4:6]):02d}"
    return None


def atomic_write_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    os.replace(tmp, path)


def clamp(v, lo=0.0, hi=100.0):
    return max(lo, min(hi, v))


def scale(v, points):
    """Piecewise-linear map v through [(x, score), ...] sorted by x."""
    if v is None:
        return None
    if v <= points[0][0]:
        return points[0][1]
    if v >= points[-1][0]:
        return points[-1][1]
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if x0 <= v <= x1:
            return y0 + (y1 - y0) * (v - x0) / (x1 - x0)
    return points[-1][1]


def avg(vals):
    vals = [v for v in vals if v is not None]
    return sum(vals) / len(vals) if vals else None


# ------------------------------------------------------------------- scoring
def score_stock(s):
    """Return (score, label, subscores, reasons, risks).

    Weights: growth 30, profitability 30, valuation 25, safety 15.
    A missing subscore is replaced by neutral 50 and noted as a risk.
    """
    reasons, risks = [], []

    # --- growth: monthly revenue YoY (main) + MoM (minor)
    g_yoy = scale(s["rev_yoy"], [(-50, 5), (-20, 20), (0, 45), (10, 60),
                                  (30, 78), (60, 90), (100, 97)])
    g_mom = scale(s["rev_mom"], [(-30, 25), (0, 50), (20, 72), (50, 88)])
    growth = None
    if g_yoy is not None and g_mom is not None:
        growth = 0.8 * g_yoy + 0.2 * g_mom
    elif g_yoy is not None:
        growth = g_yoy
    if s["rev_yoy"] is not None:
        if s["rev_yoy"] >= 30:
            reasons.append(f"月營收年增 {s['rev_yoy']:.0f}% 強勁")
        elif s["rev_yoy"] >= 10:
            reasons.append(f"月營收年增 {s['rev_yoy']:.0f}%")
        elif s["rev_yoy"] <= -20:
            risks.append(f"月營收年減 {abs(s['rev_yoy']):.0f}%")
    else:
        risks.append("無月營收資料")

    # --- profitability: EPS (YTD, annualised-ish), gross margin, ROE, net margin
    prof_parts = []
    eps_s = scale(s.get("_eps"), [(-2, 5), (0, 30), (1, 50), (3, 68),
                                   (6, 82), (10, 92), (20, 98)])
    if eps_s is not None:
        prof_parts.append((eps_s, 0.4))
        if s["_eps"] >= 3:
            reasons.append(f"累計EPS {s['_eps']:.2f} 元")
        elif s["_eps"] < 0:
            risks.append(f"累計EPS {s['_eps']:.2f} 元虧損")
    gm_s = scale(s.get("_gross_margin"), [(0, 20), (10, 42), (20, 58),
                                           (35, 75), (50, 88), (65, 96)])
    if gm_s is not None:
        prof_parts.append((gm_s, 0.3))
        if s["_gross_margin"] >= 40:
            reasons.append(f"毛利率 {s['_gross_margin']:.0f}% 高")
    roe_s = scale(s.get("_roe"), [(-10, 8), (0, 32), (5, 52), (10, 68),
                                   (20, 85), (30, 95)])
    if roe_s is not None:
        prof_parts.append((roe_s, 0.3))
        if s["_roe"] >= 15:
            reasons.append(f"ROE {s['_roe']:.0f}% 佳")
        elif s["_roe"] < 0:
            risks.append("ROE 為負")
    profitability = None
    if prof_parts:
        profitability = (sum(v * w for v, w in prof_parts)
                         / sum(w for _, w in prof_parts))
    elif s["pe"] is not None and s["pe"] > 0:
        # PE-implied fallback: earnings yield as profitability proxy
        profitability = scale(100.0 / s["pe"],
                              [(0, 25), (2, 42), (5, 60), (8, 74), (12, 86)])
        risks.append("無財報資料，以本益比推估獲利")
    else:
        risks.append("無獲利資料")

    # --- valuation: PE (main), PB, dividend yield
    val_parts = []
    if s["pe"] is not None:
        if s["pe"] <= 0:
            val_parts.append((12.0, 0.5))
            risks.append("本益比為負（虧損）")
        else:
            val_parts.append((scale(s["pe"], [(5, 95), (10, 84), (15, 70),
                                               (20, 57), (30, 40), (50, 24),
                                               (80, 12)]), 0.5))
            if s["pe"] <= 12:
                reasons.append(f"本益比 {s['pe']:.1f} 倍偏低")
            elif s["pe"] >= 40:
                risks.append(f"本益比 {s['pe']:.0f} 倍偏高")
    if s["pb"] is not None and s["pb"] > 0:
        val_parts.append((scale(s["pb"], [(0.5, 92), (1, 78), (2, 60),
                                           (4, 42), (8, 24), (15, 12)]), 0.25))
        if s["pb"] < 1:
            reasons.append(f"股價淨值比 {s['pb']:.2f} 低於1")
    if s["dividend_yield"] is not None:
        val_parts.append((scale(s["dividend_yield"],
                                 [(0, 38), (2, 55), (4, 72), (6, 85),
                                  (8, 93)]), 0.25))
        if s["dividend_yield"] >= 5:
            reasons.append(f"殖利率 {s['dividend_yield']:.1f}% 高")
    valuation = None
    if val_parts:
        valuation = (sum(v * w for v, w in val_parts)
                     / sum(w for _, w in val_parts))

    # --- safety: debt ratio, current ratio proxy (equity ratio), liquidity
    safe_parts = []
    dr_s = scale(s.get("_debt_ratio"), [(20, 92), (40, 78), (55, 62),
                                         (70, 42), (85, 22), (100, 8)])
    if dr_s is not None:
        safe_parts.append((dr_s, 0.6))
        if s["_debt_ratio"] >= 70:
            risks.append(f"負債比 {s['_debt_ratio']:.0f}% 偏高")
        elif s["_debt_ratio"] <= 35:
            reasons.append(f"負債比 {s['_debt_ratio']:.0f}% 低")
    # turnover liquidity: NT$10M/day ~ neutral
    liq_s = scale(math.log10(s["turnover"]) if s["turnover"] else None,
                  [(5, 18), (6, 38), (7, 58), (8, 78), (9, 92)])
    if liq_s is not None:
        safe_parts.append((liq_s, 0.4))
        if s["turnover"] and s["turnover"] < 1_000_000:
            risks.append("成交金額低、流動性差")
    safety = None
    if safe_parts:
        safety = (sum(v * w for v, w in safe_parts)
                  / sum(w for _, w in safe_parts))

    subs = {"growth": growth, "profitability": profitability,
            "valuation": valuation, "safety": safety}
    weights = {"growth": 0.30, "profitability": 0.30,
               "valuation": 0.25, "safety": 0.15}
    score = sum((subs[k] if subs[k] is not None else 50.0) * weights[k]
                for k in weights)
    score = clamp(score)
    label = ("強力關注" if score >= 75 else "關注" if score >= 62 else
             "中性" if score >= 48 else "保守" if score >= 35 else "謹慎")
    return (rnd(score, 1), label,
            {k: (rnd(clamp(v), 1) if v is not None else None)
             for k, v in subs.items()},
            reasons[:4], risks[:4])


# ------------------------------------------------------------- trust （投信）
def fetch_twse_trust(day):
    """TWSE T86 for one date -> {code: net_shares} or None if no data."""
    url = ("https://www.twse.com.tw/rwd/zh/fund/T86?response=json"
           f"&date={day:%Y%m%d}&selectType=ALLBUT0999")
    j = fetch_json(url, retries=3, timeout=45)
    if not isinstance(j, dict) or j.get("stat") != "OK" or not j.get("data"):
        return None
    fields = j.get("fields") or []
    try:
        i_code = fields.index("證券代號")
        i_net = fields.index("投信買賣超股數")
    except ValueError:
        return None
    out = {}
    for row in j["data"]:
        code = str(row[i_code]).strip()
        v = num(row[i_net])
        if v is not None and re.fullmatch(r"[0-9]{4}[A-Z]?", code):
            out[code] = v
    return out or None


def parse_tpex_trust_rows(rows):
    """TPEx 3insti rows -> {code: net_shares}; flexible key matching."""
    out = {}
    for r in rows:
        code = str(r.get("SecuritiesCompanyCode", "")).strip()
        if not code:
            continue
        for k, v in r.items():
            lk = k.lower()
            if "trust" in lk and "difference" in lk:
                n = num(v)
                if n is not None:
                    out[code] = n
                break
    return out


def fetch_tpex_trust(day):
    """TPEx institutional detail for one date -> {code: net_shares} or None.

    Primary: TPEx website dailyTrade JSON (historical). Fallback handled by
    caller via openapi latest-day snapshot.
    """
    url = ("https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade"
           f"?date={day:%Y/%m/%d}&type=Daily&sect=AL&id=&response=json")
    j = fetch_json(url, retries=3, timeout=60)
    rows = None
    if isinstance(j, dict):
        # Verified shape: {"tables":[{"date":"115/12/17","fields":[...24 cols],
        # "data":[[...]]}]}. Columns: 0代號 1名稱, then buy/sell/net triples
        # for 外資及陸資（不含自營）, 外資自營商, 外資合計, 投信 (11/12/13),
        # 自營商（自行）, 自營商（避險）, 自營商合計, 23三大法人合計.
        # Cross-checked 2026-12-17 6488: col13 = 118,656 = OpenAPI
        # SecuritiesInvestmentTrustCompanies-Difference.
        for t in j.get("tables") or []:
            fields = [str(f) for f in (t.get("fields") or [])]
            data = t.get("data") or []
            if roc_to_date(t.get("date")) != day:
                continue  # holiday: TPEx returns another day / empty
            if len(fields) >= 24 and fields[0] == "代號" \
                    and fields[13] == "買賣超股數" and data:
                out = {}
                for row in data:
                    if isinstance(row, list) and len(row) > 13:
                        code = str(row[0]).strip()
                        v = num(row[13])
                        if v is not None and re.fullmatch(r"[0-9]{4}[A-Z]?", code):
                            out[code] = v
                if out:
                    return out
        if isinstance(j.get("aaData"), list):
            rows = j["aaData"]
    if isinstance(j, list):
        rows = j
    if rows and isinstance(rows[0], dict):
        out = parse_tpex_trust_rows(rows)
        return out or None
    return None


def collect_trust(today, notes):
    """Accumulate last 20 trading days of 投信 net buy/sell, with cache.

    Cache file data/cache/trust_YYYYMMDD.json:
      {"date": "YYYY-MM-DD", "twse": {code: net_shares}, "tpex": {...}}
    A cached day is never refetched. Non-trading days cache as empty marker
    only when both sources positively report no data AND the day is in the
    past (today may simply not be published yet).
    Returns list of (date, {code: net_shares}) newest first, <=20 entries.
    """
    os.makedirs(CACHE_DIR, exist_ok=True)
    # prune cache older than 90 days so the repo does not grow forever
    for name in os.listdir(CACHE_DIR):
        m = re.fullmatch(r"trust_(\d{8})\.json", name)
        if m:
            try:
                fd = datetime.strptime(m.group(1), "%Y%m%d").date()
            except ValueError:
                continue
            if (today - fd).days > 90:
                os.remove(os.path.join(CACHE_DIR, name))
    days = []
    # TPEx openapi latest snapshot (fallback for the most recent day)
    tpex_latest = {}
    tpex_latest_date = None
    try:
        rows = fetch_json(f"{TPEX}/tpex_3insti_daily_trading",
                          retries=3, timeout=60)
        if isinstance(rows, list) and rows:
            tpex_latest = parse_tpex_trust_rows(rows)
            tpex_latest_date = roc_to_date(rows[0].get("Date"))
            log(f"tpex 3insti openapi: {len(tpex_latest)} rows, "
                f"date={tpex_latest_date}")
    except Exception as e:  # noqa: BLE001
        notes.append(f"TPEx 三大法人 OpenAPI 取得失敗：{e}")
        log("tpex 3insti openapi failed:", e)

    # Candidate weekdays: last 34 calendar days (~24 weekdays, covers
    # holidays). Fetch missing days with a small thread pool (TPEx daily
    # query is slow); cached days are never refetched, so daily runs only
    # fetch 1 new day.
    from concurrent.futures import ThreadPoolExecutor

    def load_or_fetch(d):
        cache_path = os.path.join(CACHE_DIR, f"trust_{d:%Y%m%d}.json")
        if os.path.exists(cache_path):
            try:
                with open(cache_path, encoding="utf-8") as f:
                    return d, json.load(f)
            except Exception:  # noqa: BLE001
                pass
        twse = tpex = None
        ok = True
        try:
            twse = fetch_twse_trust(d)
        except Exception as e:  # noqa: BLE001
            ok = False
            log(f"TWSE T86 {d} failed: {e}")
        try:
            tpex = fetch_tpex_trust(d)
        except Exception as e:  # noqa: BLE001
            ok = False
            log(f"TPEx insti {d} failed: {e}")
        if not tpex and tpex_latest_date == d and tpex_latest:
            tpex = tpex_latest
            ok = twse is not None or ok
        entry = {"date": d.isoformat(), "twse": twse or {}, "tpex": tpex or {}}
        # Cache only a complete day (both sources answered; empty = holiday)
        # so a transient failure is retried next run instead of being frozen
        # into the cache. Never cache an empty "today" (may publish later).
        if ok and (twse or tpex or d < today):
            atomic_write_json(cache_path, entry)
        return d, entry

    candidates = [today - timedelta(days=i) for i in range(34)]
    candidates = [d for d in candidates if d.weekday() < 5]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(load_or_fetch, candidates))
    for d, entry in sorted(results, key=lambda x: x[0], reverse=True):
        merged = {}
        merged.update(entry.get("tpex") or {})
        merged.update(entry.get("twse") or {})
        if merged:
            days.append((d, merged))
        if len(days) >= 20:
            break
    if len(days) < 20:
        notes.append(f"投信資料僅取得 {len(days)} 個交易日"
                     "（快取累積中，20 日排行以現有天數計算）")
    return days


def trust_rankings(days, stocks_by_id, capital_lots):
    periods = {}
    for p in (1, 5, 10, 20):
        agg = defaultdict(float)
        for _, m in days[:p]:
            for code, net in m.items():
                agg[code] += net
        rows = []
        for code, net_shares in agg.items():
            st = stocks_by_id.get(code)
            cap = capital_lots.get(code)
            if st is None or not cap:
                continue
            net_lots = net_shares / 1000.0
            rows.append({
                "id": code, "name": st["name"], "market": st["market"],
                "net_lots": rnd(net_lots, 1),
                "capital_lots": rnd(cap, 0),
                "ratio_pct": rnd(net_lots / cap * 100.0, 3),
                "_sort": net_lots / cap,
            })
        buy = sorted([r for r in rows if r["net_lots"] > 0],
                     key=lambda r: -r["_sort"])[:100]
        sell = sorted([r for r in rows if r["net_lots"] < 0],
                      key=lambda r: r["_sort"])[:100]
        for r in buy + sell:
            r.pop("_sort", None)
        periods[str(p)] = {"buy": buy, "sell": sell}
    return periods


def fetch_twse_quotes_rwd():
    """Same-day listed quotes from TWSE website endpoint.

    The OpenAPI STOCK_DAY_ALL snapshot lags one trading day (still shows
    yesterday late at night), while rwd/zh/afterTrading/STOCK_DAY_ALL has
    today's post-market rows by evening. Returns rows in OpenAPI shape.
    """
    today = datetime.now(TZ_TPE).date()
    for back in range(5):
        day = today - timedelta(days=back)
        if day.weekday() >= 5:
            continue
        url = ("https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL"
               f"?date={day:%Y%m%d}&response=json")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with _OPENER.open(req, timeout=60) as r:
                text = r.read().decode("utf-8-sig", "replace")
            rows = []
            for rec in csv.DictReader(io.StringIO(text)):
                code = (rec.get("證券代號") or "").strip()
                if not code:
                    continue
                rows.append({
                    "Date": (rec.get("日期") or "").strip(),
                    "Code": code,
                    "Name": (rec.get("證券名稱") or "").strip(),
                    "TradeVolume": rec.get("成交股數"),
                    "TradeValue": rec.get("成交金額"),
                    "ClosingPrice": rec.get("收盤價"),
                    "Change": rec.get("漲跌價差"),
                })
            if len(rows) >= 800:
                log(f"twse_quotes_rwd: {len(rows)} rows date={day}")
                return rows, url
            log(f"twse_quotes_rwd {day}: only {len(rows)} rows, trying earlier")
        except Exception as e:  # noqa: BLE001
            log(f"twse_quotes_rwd {day} failed: {e}")
    return None, None


# ---------------------------------------------------------------------- main
def main():
    started = time.time()
    os.makedirs(DATA_DIR, exist_ok=True)
    notes, sources = [], []
    raw = {}
    for key, (url, required, min_rows) in ENDPOINTS.items():
        try:
            j = fetch_json(url)
            if not isinstance(j, list) or len(j) < min_rows:
                raise RuntimeError(
                    f"unexpected payload: {type(j).__name__} "
                    f"len={len(j) if isinstance(j, list) else '-'}")
            raw[key] = j
            sources.append(url)
            log(f"{key}: {len(j)} rows")
        except Exception as e:  # noqa: BLE001
            log(f"{key} FAILED: {e}")
            if required:
                print(f"ERROR: required source {key} failed ({e}); "
                      "keeping previous data files.", file=sys.stderr)
                return 1
            notes.append(f"選用資料來源 {key} 取得失敗，相關欄位以替代方式計算")
            raw[key] = []

    # OpenAPI listed quotes lag one trading day; prefer same-day rwd rows.
    rwd_rows, rwd_url = fetch_twse_quotes_rwd()
    if rwd_rows:
        def _max_date(rows):
            ds = [roc_to_date(r.get("Date")) for r in rows]
            ds = [d for d in ds if d]
            return max(ds) if ds else None
        if (_max_date(rwd_rows) or date.min) >= (_max_date(raw["twse_quotes"]) or date.min):
            raw["twse_quotes"] = rwd_rows
            sources.append(rwd_url)

    stocks = {}          # code -> dict (internal fields prefixed _)
    capital_lots = {}    # code -> lots (股本張數）

    def base_stock(code, name, market):
        return stocks.setdefault(code, {
            "id": code, "name": name, "market": market, "industry": None,
            "close": None, "change_pct": None, "volume_lots": None,
            "turnover": None, "pe": None, "pb": None,
            "dividend_yield": None, "rev_yoy": None, "rev_mom": None,
            "_eps": None, "_gross_margin": None, "_roe": None,
            "_debt_ratio": None,
        })

    # ---- company info first: defines universe (common stocks, no ETF/warrant)
    company_codes = {"上市": set(), "上櫃": set()}
    for r in raw["twse_company"]:
        code = str(r.get("公司代號", "")).strip()
        if not code:
            continue
        company_codes["上市"].add(code)
        s = base_stock(code, str(r.get("公司簡稱") or r.get("公司名稱", "")).strip(), "上市")
        s["industry"] = INDUSTRY_CODES.get(str(r.get("產業別", "")).strip())
        cap = num(r.get("實收資本額"))
        if cap:
            capital_lots[code] = cap / 10.0 / 1000.0  # par NT$10 -> lots
    for r in raw["tpex_company"]:
        code = str(r.get("SecuritiesCompanyCode", "")).strip()
        if not code:
            continue
        company_codes["上櫃"].add(code)
        s = base_stock(code, str(r.get("CompanyAbbreviation")
                                 or r.get("CompanyName", "")).strip(), "上櫃")
        s["industry"] = INDUSTRY_CODES.get(
            str(r.get("SecuritiesIndustryCode", "")).strip())
        cap = num(r.get("Paidin.Capital.NTDollars"))
        if cap:
            capital_lots[code] = cap / 10.0 / 1000.0

    # ---- quotes
    quote_dates = {}
    for r in raw["twse_quotes"]:
        code = str(r.get("Code", "")).strip()
        if code not in company_codes["上市"]:
            continue
        s = stocks[code]
        s["name"] = str(r.get("Name", s["name"])).strip() or s["name"]
        close, change = num(r.get("ClosingPrice")), num(r.get("Change"))
        s["close"] = close
        if close is not None and change is not None and close - change > 0:
            s["change_pct"] = change / (close - change) * 100.0
        vol = num(r.get("TradeVolume"))
        s["volume_lots"] = vol / 1000.0 if vol is not None else None
        s["turnover"] = num(r.get("TradeValue"))
        d = roc_to_date(r.get("Date"))
        if d:
            quote_dates["上市"] = max(d, quote_dates.get("上市", d))
    for r in raw["tpex_quotes"]:
        code = str(r.get("SecuritiesCompanyCode", "")).strip()
        if code not in company_codes["上櫃"]:
            continue
        s = stocks[code]
        s["name"] = str(r.get("CompanyName", s["name"])).strip() or s["name"]
        close, change = num(r.get("Close")), num(r.get("Change"))
        s["close"] = close
        if close is not None and change is not None and close - change > 0:
            s["change_pct"] = change / (close - change) * 100.0
        vol = num(r.get("TradingShares"))
        s["volume_lots"] = vol / 1000.0 if vol is not None else None
        s["turnover"] = num(r.get("TransactionAmount"))
        d = roc_to_date(r.get("Date"))
        if d:
            quote_dates["上櫃"] = max(d, quote_dates.get("上櫃", d))

    # ---- valuation
    for r in raw["twse_valuation"]:
        code = str(r.get("Code", "")).strip()
        if code in stocks:
            stocks[code]["pe"] = num(r.get("PEratio"))
            stocks[code]["pb"] = num(r.get("PBratio"))
            stocks[code]["dividend_yield"] = num(r.get("DividendYield"))
    for r in raw["tpex_valuation"]:
        code = str(r.get("SecuritiesCompanyCode", "")).strip()
        if code in stocks:
            stocks[code]["pe"] = num(r.get("PriceEarningRatio"))
            stocks[code]["pb"] = num(r.get("PriceBookRatio"))
            stocks[code]["dividend_yield"] = num(r.get("YieldRatio"))

    # ---- monthly revenue (+ industry name, authoritative)
    revenue_month = None
    for key in ("twse_revenue", "tpex_revenue"):
        for r in raw[key]:
            code = str(r.get("公司代號", "")).strip()
            if code not in stocks:
                continue
            stocks[code]["rev_yoy"] = num(r.get("營業收入-去年同月增減(%)"))
            stocks[code]["rev_mom"] = num(r.get("營業收入-上月比較增減(%)"))
            ind = str(r.get("產業別", "")).strip()
            if ind:
                stocks[code]["industry"] = ind
            m = roc_to_month(r.get("資料年月"))
            if m:
                revenue_month = max(m, revenue_month or m)

    # ---- quarterly financials (YTD cumulative)
    fin_quarter = None
    for key in ("twse_income", "tpex_income"):
        for r in raw[key]:
            code = str(r.get("公司代號") or r.get("SecuritiesCompanyCode", "")).strip()
            if code not in stocks:
                continue
            rev, gross = num(r.get("營業收入")), num(r.get("營業毛利（毛損）淨額"))
            if gross is None:
                gross = num(r.get("營業毛利（毛損）"))
            if rev and gross is not None:
                stocks[code]["_gross_margin"] = gross / rev * 100.0
            yr = r.get("年度") or r.get("Year")
            q = r.get("季別") or r.get("Season")
            if yr and q:
                fq = f"{int(yr) + 1911}Q{int(q)}"
                fin_quarter = max(fq, fin_quarter or fq)
    equity = {}
    for key in ("twse_balance", "tpex_balance"):
        for r in raw[key]:
            code = str(r.get("公司代號") or r.get("SecuritiesCompanyCode", "")).strip()
            if code not in stocks:
                continue
            assets = num(r.get("資產總計"))
            liab = num(r.get("負債總計"))
            eq = num(r.get("權益總計"))
            if assets and liab is not None:
                stocks[code]["_debt_ratio"] = liab / assets * 100.0
            if eq:
                equity[code] = eq  # NT$ thousands
            # balance-sheet 股本 (NT$ thousands) as capital fallback
            if code not in capital_lots:
                cap = num(r.get("股本"))
                if cap:
                    capital_lots[code] = cap * 1000.0 / 10.0 / 1000.0
    net_income = {}
    for key in ("twse_eps", "tpex_eps"):
        for r in raw[key]:
            code = str(r.get("公司代號") or r.get("SecuritiesCompanyCode", "")).strip()
            if code not in stocks:
                continue
            # TWSE key 基本每股盈餘(元); TPEx key 基本每股盈餘
            stocks[code]["_eps"] = num(r.get("基本每股盈餘(元)")
                                       or r.get("基本每股盈餘"))
            ni = num(r.get("稅後淨利"))
            if ni is not None:
                net_income[code] = ni  # NT$ thousands, YTD
            yr = r.get("年度") or r.get("Year")
            q = r.get("季別") or r.get("Season")
            if yr and q:
                fq = f"{int(yr) + 1911}Q{int(q)}"
                fin_quarter = max(fq, fin_quarter or fq)
    # ROE annualised from YTD net income / equity
    qnum = int(fin_quarter[-1]) if fin_quarter else 4
    for code, ni in net_income.items():
        if equity.get(code):
            stocks[code]["_roe"] = ni / equity[code] * 100.0 * (4.0 / qnum)

    # ---- keep only stocks with a quote row (close may still be null)
    listed = [s for s in stocks.values() if s["market"] == "上市"]
    otc = [s for s in stocks.values() if s["market"] == "上櫃"]
    all_stocks = listed + otc
    if len(all_stocks) < 1500 or len(listed) < 800 or len(otc) < 600:
        print(f"ERROR: stock count too low (total={len(all_stocks)} "
              f"listed={len(listed)} otc={len(otc)}); keeping previous data.",
              file=sys.stderr)
        return 1
    with_close = sum(1 for s in all_stocks if s["close"] is not None)
    if with_close < 1400:
        print(f"ERROR: only {with_close} stocks have prices; "
              "keeping previous data.", file=sys.stderr)
        return 1

    data_date = min(quote_dates.values()) if quote_dates else date.today()
    if len(set(quote_dates.values())) > 1:
        notes.append("上市/上櫃行情日期不一致：" + "、".join(
            f"{k} {v.isoformat()}" for k, v in sorted(quote_dates.items()))
            + f"，data_date 以較舊者 {data_date.isoformat()} 為準")

    # ---- score every stock
    out_stocks = []
    for s in all_stocks:
        score, label, subs, reasons, risks = score_stock(s)
        out_stocks.append({
            "id": s["id"], "name": s["name"], "market": s["market"],
            "industry": s["industry"] or "其他",
            "close": rnd(s["close"], 2),
            "change_pct": rnd(s["change_pct"], 2),
            "volume_lots": rnd(s["volume_lots"], 0),
            "turnover": rnd(s["turnover"], 0),
            "pe": rnd(s["pe"], 2), "pb": rnd(s["pb"], 2),
            "dividend_yield": rnd(s["dividend_yield"], 2),
            "rev_yoy": rnd(s["rev_yoy"], 2), "rev_mom": rnd(s["rev_mom"], 2),
            "score": score, "label": label,
            "reasons": reasons, "risks": risks, "subscores": subs,
        })
    out_stocks.sort(key=lambda x: (-x["score"], x["id"]))
    by_id = {s["id"]: s for s in out_stocks}

    # ---- breadth / heatmap / sectors
    def chg(s):
        return s["change_pct"]

    up = sum(1 for s in out_stocks if chg(s) is not None and chg(s) > 0)
    down = sum(1 for s in out_stocks if chg(s) is not None and chg(s) < 0)
    flat = sum(1 for s in out_stocks if chg(s) == 0)
    no_data = sum(1 for s in out_stocks if chg(s) is None)
    limit_up = [s for s in out_stocks if chg(s) is not None and chg(s) >= 9.5]
    limit_down = [s for s in out_stocks if chg(s) is not None and chg(s) <= -9.5]
    bucket_defs = [("漲停 ≥9.5%", 9.5, None), ("漲 5~9.5%", 5, 9.5),
                   ("漲 2~5%", 2, 5), ("漲 0~2%", 0, 2), ("平盤", 0, 0),
                   ("跌 0~2%", -2, 0), ("跌 2~5%", -5, -2),
                   ("跌 5~9.5%", -9.5, -5), ("跌停 ≤-9.5%", None, -9.5)]
    def in_bucket(c, lo, hi):
        if c is None:
            return False
        if lo == 0 and hi == 0:
            return c == 0
        if lo is None:
            return c <= hi
        if hi is None:
            return c >= lo
        if lo >= 0:      # [lo, hi) except 0~2% excludes flat 0
            return (lo < c < hi) if lo == 0 else (lo <= c < hi)
        return (lo < c < hi) if hi == 0 else (lo < c <= hi)

    buckets = [{"label": label,
                "count": sum(1 for s in out_stocks
                             if in_bucket(chg(s), lo, hi))}
               for label, lo, hi in bucket_defs]

    def top_ids(key, n=60, reverse=True, pool=None):
        pool = pool if pool is not None else out_stocks
        cand = [s for s in pool if s.get(key) is not None]
        cand.sort(key=lambda s: s[key], reverse=reverse)
        return [s["id"] for s in cand[:n]]

    heatmap = {
        "turnover": top_ids("turnover"),
        "volume": top_ids("volume_lots"),
        "limit_up": [s["id"] for s in sorted(
            limit_up, key=lambda s: -(s["turnover"] or 0))[:60]],
        "strong": top_ids("change_pct"),
        "limit_down": [s["id"] for s in sorted(
            limit_down, key=lambda s: -(s["turnover"] or 0))[:60]],
        "weak": top_ids("change_pct", reverse=False),
    }

    sectors = []
    for market in ("全部", "上市", "上櫃"):
        groups = defaultdict(list)
        for s in out_stocks:
            if market == "全部" or s["market"] == market:
                groups[s["industry"]].append(s)
        for ind, members in groups.items():
            sectors.append({
                "industry": ind, "market": market, "count": len(members),
                "avg_change_pct": rnd(avg([m["change_pct"] for m in members]), 2),
                "turnover": rnd(sum(m["turnover"] or 0 for m in members), 0),
                "up": sum(1 for m in members
                          if m["change_pct"] is not None and m["change_pct"] > 0),
                "down": sum(1 for m in members
                            if m["change_pct"] is not None and m["change_pct"] < 0),
            })
    sectors.sort(key=lambda x: (x["market"] != "全部", -(x["turnover"] or 0)))

    # ---- industries
    ind_groups = defaultdict(list)
    for s in out_stocks:
        ind_groups[s["industry"]].append(s)
    industries = []
    for ind, members in ind_groups.items():
        pos_pe = [m["pe"] for m in members if m["pe"] and m["pe"] > 0]
        industries.append({
            "industry": ind, "count": len(members),
            "avg_score": rnd(avg([m["score"] for m in members]), 1),
            "avg_pe": rnd(avg(pos_pe), 2),
            "avg_pb": rnd(avg([m["pb"] for m in members]), 2),
            "avg_yield": rnd(avg([m["dividend_yield"] for m in members]), 2),
            "avg_rev_yoy": rnd(avg([m["rev_yoy"] for m in members]), 2),
            "turnover": rnd(sum(m["turnover"] or 0 for m in members), 0),
            "top_ids": [m["id"] for m in sorted(
                members, key=lambda m: -m["score"])[:5]],
        })
    industries.sort(key=lambda x: -(x["avg_score"] or 0))

    # ---- trust 投本比
    today_tpe = datetime.now(TZ_TPE).date()
    trust_days = collect_trust(today_tpe, notes)
    trust_date = trust_days[0][0] if trust_days else data_date
    periods = trust_rankings(trust_days, by_id, capital_lots)
    sources.append("https://www.twse.com.tw/rwd/zh/fund/T86 (投信買賣超)")
    sources.append(f"{TPEX}/tpex_3insti_daily_trading (上櫃投信買賣超)")

    # ---- write outputs (all validated above; atomic per file)
    now = datetime.now(TZ_TPE)
    meta = {
        "generated_at": now.isoformat(timespec="seconds"),
        "data_date": data_date.isoformat(),
        "revenue_month": revenue_month,
        "financial_quarter": fin_quarter,
        "stock_count": len(out_stocks),
        "listed_count": len(listed),
        "otc_count": len(otc),
        "sources": sources,
        "notes": notes + [
            "盤後資料，非即時行情；評分為規則式模型，僅供參考，非投資建議。",
            "投本比 = 投信買賣超張數 / 股本張數（實收資本額/面額10元/1000）。",
        ],
    }
    atomic_write_json(os.path.join(DATA_DIR, "meta.json"), meta)
    atomic_write_json(os.path.join(DATA_DIR, "stocks.json"),
                      {"data_date": data_date.isoformat(), "stocks": out_stocks})
    atomic_write_json(os.path.join(DATA_DIR, "overview.json"), {
        "data_date": data_date.isoformat(),
        "breadth": {"up": up, "down": down, "flat": flat,
                    "limit_up": len(limit_up), "limit_down": len(limit_down),
                    "no_data": no_data, "total": len(out_stocks),
                    "buckets": buckets},
        "heatmap": heatmap, "sectors": sectors,
    })
    atomic_write_json(os.path.join(DATA_DIR, "trust.json"),
                      {"data_date": trust_date.isoformat(), "periods": periods})
    atomic_write_json(os.path.join(DATA_DIR, "industries.json"),
                      {"data_date": data_date.isoformat(),
                       "industries": industries})
    log(f"done in {time.time() - started:.1f}s: {len(out_stocks)} stocks "
        f"(上市 {len(listed)} / 上櫃 {len(otc)}), data_date={data_date}, "
        f"revenue_month={revenue_month}, quarter={fin_quarter}, "
        f"trust days={len(trust_days)} latest={trust_date}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
