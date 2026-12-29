/* 台股 PWA 主程式：盤後總覽 / 選股 / 投本比 / 產業比較 / 自選 / 個股基本面
   全市場資料讀 data/*.json（每日管線產生）；個股即時抓 FinMind 盤後資料。 */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var isNum = function (v) { return v != null && isFinite(v); };
  var dash = function (v, f) { return isNum(v) ? f(v) : '—'; };
  var fmt2 = function (v) { return dash(v, function (x) { return x.toFixed(2).replace(/\.?0+$/, ''); }); };
  var fmt1 = function (v) { return dash(v, function (x) { return x.toFixed(1); }); };
  var fmtInt = function (v) { return dash(v, function (x) { return Math.round(x).toLocaleString('zh-TW'); }); };
  var pct = function (v, digits) {
    return dash(v, function (x) { return (x > 0 ? '+' : '') + x.toFixed(digits == null ? 2 : digits) + '%'; });
  };
  var cls = function (v) { return !isNum(v) || v === 0 ? '' : (v > 0 ? 'up' : 'down'); };
  var fmtMoney = function (v) { /* 元 → 億/萬 */
    return dash(v, function (x) {
      if (Math.abs(x) >= 1e8) return (x / 1e8).toFixed(1) + ' 億';
      if (Math.abs(x) >= 1e4) return (x / 1e4).toFixed(0) + ' 萬';
      return Math.round(x).toLocaleString('zh-TW');
    });
  };
  var debounce = function (fn, ms) {
    var t; return function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(function () { fn.apply(s, a); }, ms); };
  };

  var state = {
    meta: null, stocks: [], byId: {}, overview: null, trust: null, industries: null,
    chain: null, chainByStock: {}, chainZone: '', chainSort: 'order', chainQ: '',
    dataDate: null, loaded: {}, watch: new Set(), compare: [], compareMetric: 'rev_yoy',
    heatMode: 'turnover', sectorMarket: '全部', trustPeriod: '1', trustSide: 'buy', trustMarket: '',
    listShown: 0, listFiltered: [], currentStock: null
  };
  try { state.watch = new Set(JSON.parse(localStorage.getItem('twstock-watchlist') || '[]')); } catch (e) { /* ignore */ }
  function saveWatch() {
    try { localStorage.setItem('twstock-watchlist', JSON.stringify(Array.from(state.watch))); } catch (e) { /* ignore */ }
    var c = $('#watch-count'); if (c) c.textContent = state.watch.size || '';
  }
  var CMP_COLORS = ['#4da3ff', '#ffb020', '#f23645', '#0ecb81', '#b388ff', '#ff8a5c'];

  /* ---------- 資料載入 ---------- */
  function fetchJSON(path) {
    return fetch('./' + path, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(path + ' HTTP ' + r.status);
      return r.json();
    });
  }
  function showBanner(html) { var b = $('#banner'); b.innerHTML = html; b.hidden = !html; }

  function init() {
    saveWatch();
    Promise.allSettled([fetchJSON('data/meta.json'), fetchJSON('data/stocks.json'), fetchJSON('data/overview.json'), fetchJSON('data/chain.json')])
      .then(function (res) {
        if (res[0].status === 'fulfilled') state.meta = res[0].value;
        if (res[3].status === 'fulfilled') setChain(res[3].value);
        if (res[1].status === 'fulfilled') {
          state.stocks = res[1].value.stocks || [];
          state.dataDate = res[1].value.data_date;
          state.byId = {};
          state.stocks.forEach(function (s) { state.byId[s.id] = s; });
        }
        if (res[2].status === 'fulfilled') state.overview = res[2].value;
        if (!state.dataDate && state.meta) state.dataDate = state.meta.data_date;
        if (!state.dataDate && state.overview) state.dataDate = state.overview.data_date;

        var dd = $('#data-date');
        if (state.dataDate) {
          dd.textContent = '盤後資料 ' + state.dataDate + (state.stocks.length ? '・' + state.stocks.length.toLocaleString('zh-TW') + ' 檔' : '');
        } else dd.textContent = '尚無盤後資料';

        if (!state.stocks.length) {
          showBanner('還沒有盤後資料檔案（<b>data/*.json</b>）。請先讓每日資料管線跑一次產生資料後再重新整理；' +
            '個股頁的 FinMind 即時查詢不受影響（需先有股票清單才能點選）。');
        } else showBanner('');

        populateFilters();
        renderHeatmap(); renderBreadth(); renderSectors(); renderMeta();
        applyScreener(true); renderWatchlist(); renderChain();
      });
  }

  function renderMeta() {
    if (!state.meta) return;
    var m = state.meta, rows = [];
    if (m.data_date) rows.push('資料日期：' + esc(m.data_date) + '（盤後）');
    if (m.revenue_month) rows.push('月營收月份：' + esc(m.revenue_month));
    if (m.financial_quarter) rows.push('財報季度：' + esc(m.financial_quarter));
    if (isNum(m.stock_count)) rows.push('股票檔數：' + fmtInt(m.stock_count) +
      (isNum(m.listed_count) ? '（上市 ' + fmtInt(m.listed_count) + '、上櫃 ' + fmtInt(m.otc_count) + '）' : ''));
    if (m.generated_at) rows.push('產生時間：' + esc(String(m.generated_at).replace('T', ' ').slice(0, 16)));
    if (m.sources && m.sources.length) rows.push('來源：' + m.sources.map(esc).join('、'));
    var notes = (m.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    $('#meta-info').innerHTML = rows.map(function (r) { return '<div>' + r + '</div>'; }).join('') +
      (notes ? '<ul>' + notes + '</ul>' : '');
    $('#meta-card').hidden = false;
  }

  /* ---------- Tabs ---------- */
  $$('.tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      $$('.tab').forEach(function (t) { t.classList.toggle('active', t === tab); });
      $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + tab.dataset.tab); });
      window.scrollTo({ top: 0 });
      if (tab.dataset.tab === 'trust') loadTrust();
      if (tab.dataset.tab === 'industry') loadIndustries();
      if (tab.dataset.tab === 'chain') renderChain();
      if (tab.dataset.tab === 'watchlist') renderWatchlist();
      if (tab.dataset.tab === 'overview') renderHeatmap();
    });
  });
  function segWire(id, attr, cb) {
    var el = $(id); if (!el) return;
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      $$('button', el).forEach(function (x) { x.classList.toggle('active', x === b); });
      cb(b.dataset[attr]);
    });
  }

  /* ---------- 總覽：熱力圖 ---------- */
  function heatColor(p) {
    if (!isNum(p)) return '#2c3747';
    var t = Math.min(Math.abs(p) / 10, 1);
    if (p > 0) return 'rgb(' + Math.round(105 + 137 * t) + ',' + Math.round(32 + 22 * t) + ',' + Math.round(40 + 29 * t) + ')';
    if (p < 0) return 'rgb(' + Math.round(16 - 6 * t) + ',' + Math.round(84 + 119 * t) + ',' + Math.round(66 + 63 * t) + ')';
    return '#3a4658';
  }
  /* squarified treemap */
  function treemap(items, x, y, w, h, out) {
    if (!items.length || w <= 0 || h <= 0) return;
    if (items.length === 1) { out.push({ item: items[0], x: x, y: y, w: w, h: h }); return; }
    var total = items.reduce(function (a, i) { return a + i.value; }, 0);
    var horizontal = w >= h;
    var side = horizontal ? h : w;
    var row = [], rowSum = 0, best = Infinity, idx = 0;
    function worst(sum, maxV, minV) {
      var s2 = side * side, t2 = sum * sum;
      return Math.max(s2 * maxV / t2, t2 / (s2 * minV));
    }
    while (idx < items.length) {
      var v = items[idx].value;
      var cand = row.concat([items[idx]]);
      var candSum = rowSum + v;
      var vals = cand.map(function (i) { return i.value; });
      var wv = worst(candSum, Math.max.apply(null, vals), Math.min.apply(null, vals));
      if (row.length && wv > best) break;
      row = cand; rowSum = candSum; best = wv; idx++;
    }
    var frac = rowSum / total;
    var rest = items.slice(row.length);
    if (horizontal) {
      var rw = w * frac, cy = y;
      row.forEach(function (it) { var ih = h * it.value / rowSum; out.push({ item: it, x: x, y: cy, w: rw, h: ih }); cy += ih; });
      treemap(rest, x + rw, y, w - rw, h, out);
    } else {
      var rh = h * frac, cx = x;
      row.forEach(function (it) { var iw = w * it.value / rowSum; out.push({ item: it, x: cx, y: y, w: iw, h: rh }); cx += iw; });
      treemap(rest, x, y + rh, w, h - rh, out);
    }
  }
  function renderHeatmap() {
    var box = $('#heatmap');
    if (!state.overview || !state.overview.heatmap) {
      box.innerHTML = '<div class="empty">尚無總覽資料（等每日管線產生 data/overview.json）</div>';
      return;
    }
    var ids = state.overview.heatmap[state.heatMode] || [];
    var items = ids.map(function (id) { return state.byId[id]; }).filter(Boolean).map(function (s) {
      var v = state.heatMode === 'volume' ? s.volume_lots : (isNum(s.turnover) && s.turnover > 0 ? s.turnover : s.volume_lots);
      return { stock: s, value: isNum(v) && v > 0 ? v : 0 };
    }).filter(function (i) { return i.value > 0; })
      .sort(function (a, b) { return b.value - a.value; }).slice(0, 70);
    if (!items.length) { box.innerHTML = '<div class="empty">此分類目前沒有股票</div>'; return; }
    var W = box.clientWidth || 340, H = box.clientHeight || 400;
    /* squarified treemap 需先把數值正規化成面積，否則長寬比判斷會失真 */
    var totalV = items.reduce(function (a, i) { return a + i.value; }, 0);
    items.forEach(function (i) { i.value = i.value / totalV * W * H; });
    var tiles = [];
    treemap(items, 0, 0, W, H, tiles);
    box.innerHTML = tiles.map(function (t) {
      var s = t.item.stock;
      var showName = t.w > 52 && t.h > 30, showPct = t.w > 46 && t.h > 50, showId = t.w > 76 && t.h > 72;
      var fs = Math.max(11, Math.min(19, Math.sqrt(t.w * t.h) / 7));
      return '<div class="tile" data-stock="' + esc(s.id) + '" title="' + esc(s.id + ' ' + s.name + ' ' + pct(s.change_pct)) + '"' +
        ' style="left:' + t.x.toFixed(1) + 'px;top:' + t.y.toFixed(1) + 'px;width:' + t.w.toFixed(1) + 'px;height:' + t.h.toFixed(1) +
        'px;background:' + heatColor(s.change_pct) + '">' +
        (showName ? '<span class="t-name" style="font-size:' + fs.toFixed(0) + 'px">' + esc(s.name) + '</span>' : '') +
        (showPct ? '<span class="t-pct" style="font-size:' + Math.max(11, fs - 3).toFixed(0) + 'px">' + pct(s.change_pct) + '</span>' : '') +
        (showId ? '<span class="t-id">' + esc(s.id) + '</span>' : '') + '</div>';
    }).join('');
  }
  segWire('#heatmap-seg', 'mode', function (m) { state.heatMode = m; renderHeatmap(); });
  var resizeT;
  window.addEventListener('resize', function () {
    clearTimeout(resizeT);
    resizeT = setTimeout(function () { if ($('#view-overview').classList.contains('active')) renderHeatmap(); }, 180);
  });

  /* ---------- 總覽：廣度與類股 ---------- */
  function renderBreadth() {
    var el = $('#breadth');
    if (!state.overview || !state.overview.breadth) { el.innerHTML = '<div class="empty">尚無資料</div>'; return; }
    var b = state.overview.breadth;
    var nums = [
      ['上漲', b.up, 'up'], ['下跌', b.down, 'down'], ['平盤', b.flat, ''],
      ['漲停', b.limit_up, 'up'], ['跌停', b.limit_down, 'down'], ['總家數', b.total, '']
    ].map(function (r) {
      return '<div class="bnum"><b class="' + r[2] + '">' + fmtInt(r[1]) + '</b><span>' + r[0] + '</span></div>';
    }).join('');
    var buckets = b.buckets || [];
    var maxC = Math.max.apply(null, buckets.map(function (x) { return x.count || 0; }).concat([1]));
    var bars = buckets.map(function (bk, i) {
      var label = String(bk.label || '');
      var color = '#3a4658';
      if (/漲停/.test(label)) color = '#f23645';
      else if (/跌停/.test(label)) color = '#0ecb81';
      else if (/^\+|漲|>|～.*\+/.test(label) && !/^-/.test(label)) color = '#c92a3a';
      else if (/^-|跌|</.test(label)) color = '#0a9d6c';
      else if (/平|0/.test(label)) color = '#3a4658';
      else color = i < buckets.length / 2 ? '#0a9d6c' : '#c92a3a';
      return '<div class="bucket-row"><span>' + esc(label) + '</span>' +
        '<span class="bar"><i style="width:' + ((bk.count || 0) / maxC * 100).toFixed(1) + '%;background:' + color + '"></i></span>' +
        '<span class="cnt">' + fmtInt(bk.count) + '</span></div>';
    }).join('');
    el.innerHTML = '<div class="breadth-nums">' + nums + '</div>' + bars +
      (isNum(b.no_data) && b.no_data ? '<p class="hint">無成交/無資料：' + fmtInt(b.no_data) + ' 家</p>' : '');
  }
  function renderSectors() {
    var el = $('#sectors');
    if (!state.overview || !state.overview.sectors || !state.overview.sectors.length) {
      el.innerHTML = '<div class="empty">尚無資料</div>'; return;
    }
    var rows;
    if (state.sectorMarket === '全部') {
      var map = {};
      state.overview.sectors.forEach(function (s) {
        var m = map[s.industry] || (map[s.industry] = { industry: s.industry, count: 0, turnover: 0, up: 0, down: 0, wsum: 0, w: 0 });
        m.count += s.count || 0; m.turnover += s.turnover || 0; m.up += s.up || 0; m.down += s.down || 0;
        if (isNum(s.avg_change_pct)) { var wgt = s.turnover > 0 ? s.turnover : (s.count || 1); m.wsum += s.avg_change_pct * wgt; m.w += wgt; }
      });
      rows = Object.keys(map).map(function (k) {
        var m = map[k]; m.avg_change_pct = m.w ? m.wsum / m.w : null; return m;
      });
    } else {
      rows = state.overview.sectors.filter(function (s) { return s.market === state.sectorMarket; });
    }
    rows = rows.filter(function (s) { return isNum(s.avg_change_pct); })
      .sort(function (a, b) { return b.avg_change_pct - a.avg_change_pct; });
    if (!rows.length) { el.innerHTML = '<div class="empty">此市場尚無類股資料</div>'; return; }
    var maxAbs = Math.max.apply(null, rows.map(function (s) { return Math.abs(s.avg_change_pct); }).concat([1]));
    el.innerHTML = rows.map(function (s) {
      var v = s.avg_change_pct, wPct = Math.abs(v) / maxAbs * 50;
      var bar = v >= 0
        ? '<i style="left:50%;width:' + wPct + '%;background:#f23645"></i>'
        : '<i style="right:50%;width:' + wPct + '%;background:#0ecb81"></i>';
      return '<div class="sector-row"><span class="s-name">' + esc(s.industry) + '</span>' +
        '<span class="sector-bar"><span class="zero"></span>' + bar + '</span>' +
        '<span class="s-val ' + cls(v) + '">' + pct(v) +
        '<span class="s-sub">' + fmtInt(s.count) + ' 家・漲 ' + fmtInt(s.up) + ' 跌 ' + fmtInt(s.down) + '</span></span></div>';
    }).join('');
  }
  segWire('#sector-seg', 'market', function (m) { state.sectorMarket = m; renderSectors(); });

  /* ---------- 股票卡片 ---------- */
  function labelClass(label) {
    if (!label) return 'lbl-mid';
    if (/強力|強勢/.test(label)) return 'lbl-strong';
    if (/關注|看好|優/.test(label)) return 'lbl-good';
    if (/謹慎|避開|弱/.test(label)) return 'lbl-bad';
    if (/中性|普通|觀望/.test(label)) return 'lbl-mid';
    return 'lbl-weak';
  }
  function stockCard(s) {
    var reasons = (s.reasons || []).slice(0, 3).map(function (r) { return '<span class="r">▲ ' + esc(r) + '</span>'; }).join('　');
    var risks = (s.risks || []).slice(0, 2).map(function (r) { return '<span class="k">▼ ' + esc(r) + '</span>'; }).join('　');
    return '<article class="stock-card" data-stock="' + esc(s.id) + '">' +
      '<div class="sc-top"><div><span class="sc-name">' + esc(s.name) + '</span> ' +
      '<span class="sc-meta">' + esc(s.id) + '・' + esc(s.market || '') + (s.industry ? '・' + esc(s.industry) : '') + '</span>' +
      '<div style="margin-top:5px"><span class="score-badge ' + labelClass(s.label) + '">' +
      '<span class="sc-score">' + dash(s.score, function (x) { return Math.round(x); }) + '</span>' + esc(s.label || '') + '</span></div></div>' +
      '<div class="sc-price"><button class="star' + (state.watch.has(s.id) ? ' on' : '') + '" data-star="' + esc(s.id) +
      '" aria-label="自選">' + (state.watch.has(s.id) ? '★' : '☆') + '</button>' +
      '<div class="sc-close">' + fmt2(s.close) + '</div>' +
      '<div class="sc-chg ' + cls(s.change_pct) + '">' + pct(s.change_pct) + '</div></div></div>' +
      '<div class="sc-metrics">' +
      '<span>本益比 <b>' + fmt1(s.pe) + '</b></span><span>淨值比 <b>' + fmt2(s.pb) + '</b></span>' +
      '<span>殖利率 <b>' + dash(s.dividend_yield, function (x) { return x.toFixed(2) + '%'; }) + '</b></span>' +
      '<span>營收年增 <b class="' + cls(s.rev_yoy) + '">' + pct(s.rev_yoy, 1) + '</b></span>' +
      '<span>月增 <b class="' + cls(s.rev_mom) + '">' + pct(s.rev_mom, 1) + '</b></span>' +
      '<span>成交值 <b>' + fmtMoney(s.turnover) + '</b></span></div>' +
      ((reasons || risks) ? '<div class="sc-reasons">' + reasons + (reasons && risks ? '　' : '') + risks + '</div>' : '') +
      '</article>';
  }
  document.addEventListener('click', function (e) {
    var star = e.target.closest('[data-star]');
    if (star) {
      e.stopPropagation();
      toggleWatch(star.dataset.star);
      return;
    }
    var card = e.target.closest('[data-stock]');
    if (card) openStock(card.dataset.stock);
  });
  function toggleWatch(id) {
    if (state.watch.has(id)) state.watch.delete(id); else state.watch.add(id);
    saveWatch();
    $$('[data-star="' + id + '"]').forEach(function (b) {
      b.classList.toggle('on', state.watch.has(id));
      b.textContent = state.watch.has(id) ? '★' : '☆';
    });
    var ob = $('#stock-star');
    if (state.currentStock === id && ob) {
      ob.classList.toggle('on', state.watch.has(id));
      ob.textContent = state.watch.has(id) ? '★' : '☆';
    }
    if ($('#view-watchlist').classList.contains('active')) renderWatchlist();
  }

  /* ---------- 選股 ---------- */
  function populateFilters() {
    var inds = {}, labels = {};
    state.stocks.forEach(function (s) { if (s.industry) inds[s.industry] = 1; if (s.label) labels[s.label] = 1; });
    $('#f-industry').innerHTML = '<option value="">全部產業</option>' +
      Object.keys(inds).sort().map(function (i) { return '<option>' + esc(i) + '</option>'; }).join('');
    var order = ['強力關注', '值得關注', '中性', '觀望', '謹慎'];
    var sortedLabels = Object.keys(labels).sort(function (a, b) {
      var ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    $('#f-label').innerHTML = '<option value="">全部評級</option>' +
      sortedLabels.map(function (l) { return '<option>' + esc(l) + '</option>'; }).join('');
  }
  var PAGE = 60;
  function applyScreener(reset) {
    var q = $('#q').value.trim().toLowerCase();
    var market = $('#f-market').value, ind = $('#f-industry').value, label = $('#f-label').value;
    var minScore = +$('#f-score').value || 0;
    var maxPe = parseFloat($('#f-pe').value), minYield = parseFloat($('#f-yield').value), minYoy = parseFloat($('#f-yoy').value);
    var sort = $('#f-sort').value;
    var list = state.stocks.filter(function (s) {
      if (q && s.id.toLowerCase().indexOf(q) < 0 && String(s.name).toLowerCase().indexOf(q) < 0) return false;
      if (market && s.market !== market) return false;
      if (ind && s.industry !== ind) return false;
      if (label && s.label !== label) return false;
      if (minScore && !(isNum(s.score) && s.score >= minScore)) return false;
      if (isFinite(maxPe) && !(isNum(s.pe) && s.pe > 0 && s.pe <= maxPe)) return false;
      if (isFinite(minYield) && !(isNum(s.dividend_yield) && s.dividend_yield >= minYield)) return false;
      if (isFinite(minYoy) && !(isNum(s.rev_yoy) && s.rev_yoy >= minYoy)) return false;
      return true;
    });
    var key = { score: 'score', change_pct: 'change_pct', pe: 'pe', dividend_yield: 'dividend_yield', rev_yoy: 'rev_yoy', turnover: 'turnover' }[sort];
    list.sort(function (a, b) {
      var av = a[key], bv = b[key];
      if (!isNum(av) && !isNum(bv)) return 0;
      if (!isNum(av)) return 1;
      if (!isNum(bv)) return -1;
      return sort === 'pe' ? av - bv : bv - av;
    });
    state.listFiltered = list;
    state.listShown = 0;
    $('#stock-list').innerHTML = '';
    $('#screener-count').textContent = state.stocks.length
      ? '符合 ' + list.length.toLocaleString('zh-TW') + ' 檔（共 ' + state.stocks.length.toLocaleString('zh-TW') + ' 檔，盤後 ' + (state.dataDate || '') + '）'
      : '';
    renderMore();
  }
  function renderMore() {
    var next = state.listFiltered.slice(state.listShown, state.listShown + PAGE);
    if (!next.length && state.listShown === 0) {
      $('#stock-list').innerHTML = '<div class="empty">' +
        (state.stocks.length ? '沒有符合條件的股票，試著放寬篩選。' : '尚無股票資料，等每日管線產生 data/stocks.json。') + '</div>';
    } else if (next.length) {
      $('#stock-list').insertAdjacentHTML('beforeend', next.map(stockCard).join(''));
      state.listShown += next.length;
    }
    $('#load-more').hidden = state.listShown >= state.listFiltered.length;
  }
  $('#load-more').addEventListener('click', renderMore);
  if (window.IntersectionObserver) {
    new IntersectionObserver(function (es) {
      if (es[0].isIntersecting && $('#view-screener').classList.contains('active')) renderMore();
    }, { rootMargin: '600px' }).observe($('#list-sentinel'));
  }
  $('#q').addEventListener('input', debounce(function () { applyScreener(true); }, 200));
  ['f-market', 'f-industry', 'f-label', 'f-sort'].forEach(function (id) {
    $('#' + id).addEventListener('change', function () { applyScreener(true); });
  });
  ['f-pe', 'f-yield', 'f-yoy'].forEach(function (id) {
    $('#' + id).addEventListener('input', debounce(function () { applyScreener(true); }, 300));
  });
  $('#f-score').addEventListener('input', function () {
    $('#f-score-v').textContent = this.value;
    debounce(function () { applyScreener(true); }, 200)();
  });
  $('#presets').addEventListener('click', function (e) {
    var b = e.target.closest('[data-preset]'); if (!b) return;
    var p = b.dataset.preset;
    if (p === 'clear') {
      $('#q').value = ''; $('#f-market').value = ''; $('#f-industry').value = ''; $('#f-label').value = '';
      $('#f-score').value = 0; $('#f-score-v').textContent = '0';
      $('#f-pe').value = ''; $('#f-yield').value = ''; $('#f-yoy').value = ''; $('#f-sort').value = 'score';
    } else if (p === 'strong') { $('#f-score').value = 75; $('#f-score-v').textContent = '75'; $('#f-sort').value = 'score'; }
    else if (p === 'yield') { $('#f-yield').value = 4; $('#f-sort').value = 'dividend_yield'; }
    else if (p === 'growth') { $('#f-yoy').value = 20; $('#f-sort').value = 'rev_yoy'; }
    else if (p === 'value') { $('#f-pe').value = 12; $('#f-sort').value = 'pe'; }
    applyScreener(true);
  });

  /* ---------- 投本比 ---------- */
  function loadTrust() {
    if (state.loaded.trust) { renderTrust(); return; }
    state.loaded.trust = true;
    fetchJSON('data/trust.json').then(function (d) { state.trust = d; renderTrust(); })
      .catch(function () {
        state.loaded.trust = false;
        $('#trust-list').innerHTML = '<div class="empty">尚無投本比資料（等每日管線產生 data/trust.json）</div>';
      });
  }
  function renderTrust() {
    var el = $('#trust-list');
    if (!state.trust || !state.trust.periods) { el.innerHTML = '<div class="empty">尚無資料</div>'; return; }
    var period = state.trust.periods[state.trustPeriod] || {};
    var rows = (period[state.trustSide] || []).filter(function (r) {
      return !state.trustMarket || r.market === state.trustMarket;
    });
    if (!rows.length) { el.innerHTML = '<div class="empty">此期間/市場沒有資料</div>'; return; }
    var maxAbs = Math.max.apply(null, rows.map(function (r) { return Math.abs(r.ratio_pct || 0); }).concat([0.01]));
    var buy = state.trustSide === 'buy';
    el.innerHTML = rows.map(function (r, i) {
      var s = state.byId[r.id];
      return '<div class="trust-row" data-stock="' + esc(r.id) + '">' +
        '<span class="trust-rank">' + (i + 1) + '</span>' +
        '<span class="trust-main"><span class="trust-name">' + esc(r.name || (s && s.name) || '') +
        ' <span class="muted">' + esc(r.id) + '・' + esc(r.market || '') + '</span></span>' +
        '<span class="trust-bar"><i style="width:' + (Math.abs(r.ratio_pct || 0) / maxAbs * 100).toFixed(1) +
        '%;background:' + (buy ? '#f23645' : '#0ecb81') + '"></i></span></span>' +
        '<span class="trust-vals"><span class="trust-ratio ' + (buy ? 'up' : 'down') + '">' + pct(r.ratio_pct, 3) + '</span>' +
        '<span class="trust-sub" style="display:block">淨' + (buy ? '買' : '賣') + ' ' + fmtInt(Math.abs(r.net_lots || 0)) +
        ' 張／股本 ' + fmtInt(r.capital_lots) + ' 張</span></span></div>';
    }).join('') + '<p class="hint">資料日期 ' + esc(state.trust.data_date || state.dataDate || '') + '（盤後）</p>';
  }
  segWire('#trust-period', 'period', function (p) { state.trustPeriod = p; renderTrust(); });
  segWire('#trust-side', 'side', function (s) { state.trustSide = s; renderTrust(); });
  segWire('#trust-market', 'market', function (m) { state.trustMarket = m; renderTrust(); });

  /* ---------- 產業 ---------- */
  function loadIndustries() {
    if (state.loaded.industries) { renderIndustries(); return; }
    state.loaded.industries = true;
    fetchJSON('data/industries.json').then(function (d) { state.industries = d; renderIndustries(); })
      .catch(function () {
        state.loaded.industries = false;
        $('#industry-grid').innerHTML = '<div class="empty">尚無產業資料（等每日管線產生 data/industries.json）</div>';
      });
  }
  function renderIndustries() {
    var el = $('#industry-grid');
    if (!state.industries || !state.industries.industries) { el.innerHTML = '<div class="empty">尚無資料</div>'; return; }
    var sort = $('#ind-sort').value;
    var rows = state.industries.industries.slice().sort(function (a, b) {
      var av = a[sort], bv = b[sort];
      if (!isNum(av) && !isNum(bv)) return 0;
      if (!isNum(av)) return 1;
      if (!isNum(bv)) return -1;
      return sort === 'avg_pe' ? av - bv : bv - av;
    });
    el.innerHTML = rows.map(function (r) {
      return '<button class="ind-card" type="button" data-industry="' + esc(r.industry) + '">' +
        '<div class="ind-name">' + esc(r.industry) + ' <span class="muted" style="font-weight:400;font-size:12px">' + fmtInt(r.count) + ' 家</span></div>' +
        '<span class="score-badge ' + labelClass(isNum(r.avg_score) && r.avg_score >= 70 ? '強力關注' : r.avg_score >= 55 ? '值得關注' : '中性') + '">' +
        '<span class="sc-score">' + dash(r.avg_score, function (x) { return Math.round(x); }) + '</span>平均分</span>' +
        '<div class="ind-stats">' +
        '<span>本益比 <b>' + fmt1(r.avg_pe) + '</b></span><span>淨值比 <b>' + fmt2(r.avg_pb) + '</b></span>' +
        '<span>殖利率 <b>' + dash(r.avg_yield, function (x) { return x.toFixed(2) + '%'; }) + '</b></span>' +
        '<span>營收年增 <b class="' + cls(r.avg_rev_yoy) + '">' + pct(r.avg_rev_yoy, 1) + '</b></span>' +
        '<span>成交值 <b>' + fmtMoney(r.turnover) + '</b></span></div></button>';
    }).join('');
  }
  $('#ind-sort').addEventListener('change', renderIndustries);
  $('#industry-grid').addEventListener('click', function (e) {
    var card = e.target.closest('[data-industry]'); if (!card) return;
    $$('.ind-card').forEach(function (c) { c.classList.toggle('selected', c === card); });
    var ind = (state.industries.industries || []).filter(function (r) { return r.industry === card.dataset.industry; })[0];
    var ids = (ind && ind.top_ids || []).slice(0, 4);
    if (!ids.length) {
      ids = state.stocks.filter(function (s) { return s.industry === card.dataset.industry; })
        .sort(function (a, b) { return (b.score || 0) - (a.score || 0); }).slice(0, 4).map(function (s) { return s.id; });
    }
    state.compare = ids;
    renderCompare();
    $('#compare-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  /* ---------- 多公司比較 ---------- */
  function renderCompareChips() {
    $('#cmp-chips').innerHTML = state.compare.map(function (id, i) {
      var s = state.byId[id];
      return '<span class="chip"><span class="dot" style="background:' + CMP_COLORS[i % 6] + '"></span>' +
        esc(id + ' ' + (s ? s.name : '')) + '<button type="button" data-cmp-remove="' + esc(id) + '" aria-label="移除">✕</button></span>';
    }).join('') || '<span class="muted" style="font-size:13px">尚未加入公司：點上方產業，或搜尋加入。</span>';
  }
  $('#cmp-chips').addEventListener('click', function (e) {
    var b = e.target.closest('[data-cmp-remove]'); if (!b) return;
    state.compare = state.compare.filter(function (id) { return id !== b.dataset.cmpRemove; });
    renderCompare();
  });
  var cmpSuggest = $('#cmp-suggest');
  $('#cmp-q').addEventListener('input', debounce(function () {
    var q = this.value.trim().toLowerCase();
    if (!q) { cmpSuggest.hidden = true; return; }
    var hits = state.stocks.filter(function (s) {
      return s.id.toLowerCase().indexOf(q) >= 0 || String(s.name).toLowerCase().indexOf(q) >= 0;
    }).slice(0, 8);
    cmpSuggest.innerHTML = hits.map(function (s) {
      return '<button type="button" data-cmp-add="' + esc(s.id) + '">' + esc(s.id + ' ' + s.name) +
        ' <span class="muted">' + esc(s.market || '') + '・' + esc(s.industry || '') + '</span></button>';
    }).join('') || '<button type="button" disabled>找不到</button>';
    cmpSuggest.hidden = false;
  }, 180));
  cmpSuggest.addEventListener('click', function (e) {
    var b = e.target.closest('[data-cmp-add]'); if (!b) return;
    if (state.compare.indexOf(b.dataset.cmpAdd) < 0) {
      if (state.compare.length >= 6) { $('#cmp-status').textContent = '最多同時比較 6 家，請先移除一家。'; return; }
      state.compare.push(b.dataset.cmpAdd);
    }
    $('#cmp-q').value = ''; cmpSuggest.hidden = true;
    renderCompare();
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('.compare-search')) cmpSuggest.hidden = true;
  });
  $('#cmp-metric').addEventListener('change', function () { state.compareMetric = this.value; renderCompare(); });

  var compareCache = {}; /* id -> Promise<parsed> */
  function stockSeries(id) {
    if (!compareCache[id]) {
      compareCache[id] = Promise.allSettled([
        finmind('TaiwanStockPrice', id, yearsAgo(4)),
        finmind('TaiwanStockMonthRevenue', id, yearsAgo(5)),
        finmind('TaiwanStockFinancialStatements', id, yearsAgo(5)),
        finmind('TaiwanStockBalanceSheet', id, yearsAgo(5))
      ]).then(function (res) {
        var get = function (i) { return res[i].status === 'fulfilled' ? res[i].value : []; };
        return parseFundamentals(get(0), get(1), get(2), get(3), []);
      });
    }
    return compareCache[id];
  }
  function metricSeries(p, metric, months) {
    return months.map(function (ym) {
      if (metric === 'rev_yoy') { var r = p.rev[ym]; return r ? r.yoy : null; }
      if (metric === 'revenue') { var r2 = p.rev[ym]; return r2 && isNum(r2.revenue) ? r2.revenue / 1e8 : null; }
      if (metric === 'gross_margin') return stepAt(p.grossMarginQ, ym);
      if (metric === 'eps') return stepAt(p.epsQ, ym);
      if (metric === 'inv_sales') return p.invSales[ym] != null ? p.invSales[ym] : null;
      if (metric === 'price_index') return p.monthClose[ym] != null ? p.monthClose[ym] : null;
      return null;
    });
  }
  function renderCompare() {
    renderCompareChips();
    var canvas = $('#cmp-chart'), status = $('#cmp-status'), legend = $('#cmp-legend');
    if (!state.compare.length) {
      TWCharts.lineBar(canvas, { labels: [], series: [] });
      legend.innerHTML = '';
      status.textContent = '近 36 個月，資料即時抓自 FinMind（盤後）。';
      return;
    }
    status.innerHTML = '<span class="spinner"></span>抓取 FinMind 資料中…';
    var ids = state.compare.slice(), metric = state.compareMetric;
    Promise.all(ids.map(stockSeries)).then(function (parsed) {
      if (ids.join() !== state.compare.join() || metric !== state.compareMetric) return;
      var monthSet = {};
      parsed.forEach(function (p) {
        Object.keys(p.rev).forEach(function (ym) { monthSet[ym] = 1; });
        Object.keys(p.monthClose).forEach(function (ym) { monthSet[ym] = 1; });
      });
      var months = Object.keys(monthSet).sort().slice(-36);
      var labels = months.map(ymLabel);
      var series = parsed.map(function (p, i) {
        var data = metricSeries(p, metric, months);
        if (metric === 'price_index') {
          var base = null;
          data = data.map(function (v) {
            if (base == null && isNum(v)) base = v;
            return isNum(v) && base ? v / base * 100 : null;
          });
        }
        var s = state.byId[ids[i]];
        return { name: ids[i] + ' ' + (s ? s.name : ''), color: CMP_COLORS[i % 6], type: 'line', data: data, width: 2.2 };
      });
      var unit = { rev_yoy: '%', revenue: ' 億', gross_margin: '%', eps: ' 元', inv_sales: '', price_index: '' }[metric];
      TWCharts.lineBar(canvas, {
        labels: labels, series: series,
        formatL: function (v) { return TWCharts.fmtNum(v) + unit; },
        zeroL: metric === 'rev_yoy' || metric === 'eps'
      });
      legend.innerHTML = series.map(function (s) {
        var last = null;
        for (var i = s.data.length - 1; i >= 0; i--) if (isNum(s.data[i])) { last = s.data[i]; break; }
        return '<span><span class="dot" style="background:' + s.color + '"></span>' + esc(s.name) +
          ' <b>' + (isNum(last) ? TWCharts.fmtNum(last) + unit : '—') + '</b></span>';
      }).join('');
      status.textContent = '近 36 個月・FinMind 盤後資料' +
        (metric === 'gross_margin' || metric === 'eps' ? '（季資料，以階梯方式呈現於月份軸）' : '') +
        (metric === 'inv_sales' ? '（存貨每季更新 ÷ 近三月營收）' : '');
    }).catch(function () {
      status.textContent = 'FinMind 資料抓取失敗，請稍後再試（可能達免費額度上限）。';
    });
  }

  /* ---------- 產業鏈地圖（AI 機櫃 14 站） ----------
     結構資料讀 data/chain.json（人工整理、少變動）；股價/分數/營收年增
     直接讀每日盤後 stocks 資料，所以地圖每天跟著更新。 */
  function setChain(d) {
    state.chain = d;
    state.chainByStock = {};
    (d.stages || []).forEach(function (st) {
      (st.companies || []).forEach(function (c) {
        (state.chainByStock[c[0]] = state.chainByStock[c[0]] || []).push({ stage: st, role: c[2] });
      });
    });
  }
  function bottleneckClass(b) {
    if (b === '最高') return 'bn-max';
    if (b === '高') return 'bn-high';
    if (b === '中高') return 'bn-midhigh';
    return 'bn-mid';
  }
  function chainStageStats(st) {
    var rows = (st.companies || []).map(function (c) { return state.byId[c[0]]; }).filter(Boolean);
    function avg(key) {
      var vals = rows.map(function (s) { return s[key]; }).filter(isNum);
      return vals.length ? vals.reduce(function (a, v) { return a + v; }, 0) / vals.length : null;
    }
    return { n: rows.length, avgChange: avg('change_pct'), avgScore: avg('score'), avgYoy: avg('rev_yoy') };
  }
  function renderChain() {
    var moneyEl = $('#chain-money'), stagesEl = $('#chain-stages');
    if (!moneyEl || !stagesEl) return;
    if (!state.chain) {
      moneyEl.innerHTML = '<div class="empty">產業鏈資料載入失敗，請重新整理。</div>';
      stagesEl.innerHTML = '';
      return;
    }
    var d = state.chain;
    $('#chain-updated').textContent = '結構整理 ' + (d.updated || '') + '・盤後 ' + (state.dataDate || '—');
    $('#chain-note').textContent = d.source_note || '';
    var colors = ['#f23645', '#ffb020', '#4da3ff', '#3a4658'];
    moneyEl.innerHTML =
      '<div class="chain-money-title">一座機櫃的錢怎麼分（每 100 元）</div>' +
      '<div class="chain-money-bar">' + (d.money_split || []).map(function (m, i) {
        return '<span style="width:' + m.pct + '%;background:' + colors[i % colors.length] + '" title="' +
          esc(m.label) + ' ' + m.pct + ' 元"></span>';
      }).join('') + '</div>' +
      '<div class="chain-money-legend">' + (d.money_split || []).map(function (m, i) {
        return '<span><span class="dot" style="background:' + colors[i % colors.length] + '"></span>' +
          esc(m.label) + ' <b>' + m.pct + ' 元</b><span class="muted">（' + esc(m.note) + '）</span></span>';
      }).join('') + '</div>';

    var q = state.chainQ.trim().toLowerCase();
    var html = (d.stages || []).filter(function (st) {
      return !state.chainZone || st.zone === state.chainZone;
    }).map(function (st) {
      var companies = (st.companies || []).filter(function (c) {
        if (!q) return true;
        return c[0].indexOf(q) >= 0 || c[1].toLowerCase().indexOf(q) >= 0 ||
          c[2].toLowerCase().indexOf(q) >= 0 || st.name.toLowerCase().indexOf(q) >= 0;
      });
      if (q && !companies.length) return '';
      if (state.chainSort !== 'order') {
        var key = state.chainSort === 'score' ? 'score' : 'change_pct';
        companies = companies.slice().sort(function (a, b) {
          var sa = state.byId[a[0]], sb = state.byId[b[0]];
          return ((sb && sb[key]) || -999) - ((sa && sa[key]) || -999);
        });
      }
      var stats = chainStageStats(st);
      var rows = companies.map(function (c) {
        var s = state.byId[c[0]];
        return '<button class="chain-row" data-stock="' + esc(c[0]) + '" type="button">' +
          '<span class="chain-co"><b>' + esc(c[1]) + '</b> <span class="muted">' + esc(c[0]) + '</span>' +
          '<span class="chain-role">' + esc(c[2]) + '</span></span>' +
          '<span class="chain-nums">' +
          (s ? '<b>' + fmt2(s.close) + '</b> <span class="' + cls(s.change_pct) + '">' + pct(s.change_pct, 1) + '</span>' +
            '<span class="chain-sub">分數 ' + dash(s.score, function (x) { return Math.round(x); }) +
            '・營收年增 ' + pct(s.rev_yoy, 0) + '</span>'
            : '<span class="muted">不在盤後清單</span>') +
          '</span></button>';
      }).join('');
      return '<div class="card chain-stage">' +
        '<div class="chain-stage-head"><span class="chain-ep">' + esc(st.ep) + '</span>' +
        '<h2>' + esc(st.name) + '</h2><span class="pill">' + esc(st.zone) + '</span>' +
        '<span class="bn ' + bottleneckClass(st.bottleneck) + '">瓶頸 ' + esc(st.bottleneck) + '</span></div>' +
        '<p class="chain-q">' + esc(st.question) + '</p>' +
        '<p class="chain-one">' + esc(st.one_liner) + '</p>' +
        '<div class="chain-meta"><span>錢：<b>' + esc(st.money) + '</b></span>' +
        '<span>' + stats.n + ' 家台股・平均漲跌 <b class="' + cls(stats.avgChange) + '">' + pct(stats.avgChange, 1) + '</b></span>' +
        '<span>平均分數 <b>' + dash(stats.avgScore, function (x) { return Math.round(x); }) + '</b></span>' +
        '<span>平均營收年增 <b>' + pct(stats.avgYoy, 0) + '</b></span></div>' +
        '<p class="hint">卡關點：' + esc(st.bottleneck_note) + '</p>' +
        '<div class="chain-rows">' + rows + '</div></div>';
    }).join('');
    stagesEl.innerHTML = html || '<div class="empty">找不到符合的公司或零件，換個關鍵字試試。</div>';
  }
  segWire('#chain-zone', 'zone', function (z) { state.chainZone = z; renderChain(); });
  segWire('#chain-sort', 'sort', function (s) { state.chainSort = s; renderChain(); });
  var chainQEl = $('#chain-q');
  if (chainQEl) chainQEl.addEventListener('input', debounce(function () {
    state.chainQ = chainQEl.value; renderChain();
  }, 200));
  /* 個股頁的產業鏈位置卡（不在鏈上就不顯示） */
  function chainPositionHtml(id) {
    var hits = state.chainByStock[id];
    if (!hits || !hits.length) return '';
    return '<div class="card"><div class="card-head"><h2>產業鏈位置</h2>' +
      '<span class="pill">AI 機櫃地圖</span></div>' + hits.map(function (h) {
        var peers = (h.stage.companies || []).filter(function (c) { return c[0] !== id; });
        return '<p class="chain-one"><b>' + esc(h.stage.ep) + ' ' + esc(h.stage.name) + '</b>（' +
          esc(h.stage.zone) + '）・做：' + esc(h.role) +
          '<span class="bn ' + bottleneckClass(h.stage.bottleneck) + '">瓶頸 ' + esc(h.stage.bottleneck) + '</span></p>' +
          '<p class="hint">' + esc(h.stage.one_liner) + ' 錢：' + esc(h.stage.money) + '。</p>' +
          (peers.length ? '<div class="chain-peers"><span class="muted">同站公司：</span>' +
            peers.map(function (c) {
              return '<button class="chain-peer" data-stock="' + esc(c[0]) + '" type="button">' +
                esc(c[1]) + ' ' + esc(c[0]) + '</button>';
            }).join('') + '</div>' : '');
      }).join('') +
      '<p class="hint">只列分工，不代表供應特定客戶；完整地圖在「產業鏈」分頁。</p></div>';
  }

  /* ---------- 自選 ---------- */
  function renderWatchlist() {
    var el = $('#watch-list');
    var ids = Array.from(state.watch);
    if (!ids.length) {
      el.innerHTML = '<div class="empty">還沒有自選股。<br>在選股或個股頁點 ☆ 就能加入。</div>';
      return;
    }
    el.innerHTML = ids.map(function (id) {
      var s = state.byId[id];
      if (s) return stockCard(s);
      return '<article class="stock-card" data-stock="' + esc(id) + '"><div class="sc-top"><div>' +
        '<span class="sc-name">' + esc(id) + '</span><div class="sc-meta">不在目前盤後清單中（可能已下市或資料未更新）</div></div>' +
        '<button class="star on" data-star="' + esc(id) + '">★</button></div></article>';
    }).join('');
  }

  /* ---------- 加入主畫面 ---------- */
  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredPrompt = e; });
  function openInstall() {
    var ua = navigator.userAgent;
    var isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    var body = $('#install-body');
    if (standalone) {
      body.innerHTML = '<p>你已經是從主畫面開啟的 App 模式囉，不用再安裝。</p>';
    } else if (deferredPrompt) {
      body.innerHTML = '<p>把「台股」加到主畫面，之後點熊熊圖示就能直接開啟，全螢幕使用。</p>' +
        '<button class="btn primary" id="install-go" type="button">安裝到主畫面</button>';
      $('#install-go').addEventListener('click', function () {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then(function () { deferredPrompt = null; $('#install-sheet').hidden = true; });
      });
    } else if (isIOS) {
      body.innerHTML = '<p>iPhone / iPad 用 Safari 加入主畫面：</p><ol>' +
        '<li>點 Safari 下方的 <span class="kbd">分享</span> 按鈕（方框加向上箭頭）</li>' +
        '<li>往下滑，點 <span class="kbd">加入主畫面</span></li>' +
        '<li>名稱確認為「台股」，點右上角 <span class="kbd">新增</span></li></ol>' +
        '<p class="hint">完成後主畫面會出現熊熊圖示，點它就是全螢幕 App。若你現在不是用 Safari 開，請先複製網址到 Safari 再操作。</p>';
    } else {
      body.innerHTML = '<p>Android 用 Chrome 加入主畫面：</p><ol>' +
        '<li>點右上角 <span class="kbd">⋮</span> 選單</li>' +
        '<li>點 <span class="kbd">安裝應用程式</span> 或 <span class="kbd">加到主畫面</span></li>' +
        '<li>確認名稱「台股」後新增</li></ol>' +
        '<p class="hint">桌機 Chrome/Edge 可點網址列右邊的安裝圖示。</p>';
    }
    $('#install-sheet').hidden = false;
  }
  $('#install-btn').addEventListener('click', openInstall);
  $('#install-close').addEventListener('click', function () { $('#install-sheet').hidden = true; });
  $('#install-sheet').addEventListener('click', function (e) { if (e.target === this) this.hidden = true; });
  $('#refresh-btn').addEventListener('click', function () {
    state.loaded = {}; compareCache = {};
    init();
    if ($('#view-trust').classList.contains('active')) loadTrust();
    if ($('#view-industry').classList.contains('active')) loadIndustries();
  });

  /* ---------- Service Worker（相對路徑，支援 GitHub Pages 子路徑） ---------- */
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(function () { /* 離線功能不可用時不影響使用 */ });
    });
  }

  /* ---------- FinMind 即時查詢（盤後，CORS 開放） ---------- */
  function yearsAgo(n) {
    var d = new Date(); d.setFullYear(d.getFullYear() - n);
    return d.toISOString().slice(0, 10);
  }
  var fmMem = {};
  function finmind(dataset, id, startDate) {
    var key = dataset + ':' + id + ':' + startDate;
    if (fmMem[key]) return fmMem[key];
    var today = new Date().toISOString().slice(0, 10);
    try {
      var cached = JSON.parse(localStorage.getItem('fm1:' + key) || 'null');
      if (cached && cached.d === today && Array.isArray(cached.rows)) {
        fmMem[key] = Promise.resolve(cached.rows);
        return fmMem[key];
      }
    } catch (e) { /* ignore */ }
    var url = 'https://api.finmindtrade.com/api/v4/data?dataset=' + encodeURIComponent(dataset) +
      '&data_id=' + encodeURIComponent(id) + '&start_date=' + encodeURIComponent(startDate);
    fmMem[key] = fetch(url).then(function (r) {
      return r.json().catch(function () { throw new Error('FinMind 回應異常（HTTP ' + r.status + '）'); })
        .then(function (j) {
          if (!r.ok || (j.status && j.status !== 200) || !Array.isArray(j.data)) {
            throw new Error('FinMind：' + (j.msg || ('HTTP ' + r.status)));
          }
          try {
            localStorage.setItem('fm1:' + key, JSON.stringify({ d: today, rows: j.data }));
          } catch (e) {
            try {
              Object.keys(localStorage).filter(function (k) { return k.indexOf('fm1:') === 0; })
                .forEach(function (k) { localStorage.removeItem(k); });
              localStorage.setItem('fm1:' + key, JSON.stringify({ d: today, rows: j.data }));
            } catch (e2) { /* 快取失敗不影響顯示 */ }
          }
          return j.data;
        });
    }).catch(function (err) { delete fmMem[key]; throw err; });
    return fmMem[key];
  }

  /* ---------- 月份工具 ---------- */
  function ymAdd(ym, delta) {
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + delta;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return y + '-' + String(m + 1).padStart(2, '0');
  }
  function ymLabel(ym) { return ym.slice(2, 4) + '/' + ym.slice(5, 7); }
  function stepAt(qArr, ym) {
    var v = null;
    for (var i = 0; i < qArr.length; i++) {
      if (qArr[i].ym <= ym) v = qArr[i].value; else break;
    }
    return v;
  }
  function pickType(obj, patterns) {
    for (var i = 0; i < patterns.length; i++) {
      var keys = Object.keys(obj);
      for (var j = 0; j < keys.length; j++) {
        if (patterns[i].test(keys[j]) && isNum(obj[keys[j]])) return obj[keys[j]];
      }
    }
    return null;
  }
  function sumTypes(obj, pattern) {
    var sum = null;
    Object.keys(obj).forEach(function (k) {
      if (pattern.test(k) && isNum(obj[k])) sum = (sum || 0) + obj[k];
    });
    return sum;
  }

  /* 把 FinMind 原始列整理成月/季序列 */
  function parseFundamentals(priceRows, revRows, finRows, balRows, cfRows) {
    var daily = (priceRows || []).filter(function (r) { return isNum(r.close); })
      .map(function (r) {
        return { date: r.date, o: r.open, h: r.max, l: r.min, c: r.close, v: r.Trading_Volume || 0 };
      }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var monthClose = {}, dailyClose = {};
    daily.forEach(function (d) { monthClose[d.date.slice(0, 7)] = d.c; dailyClose[d.date] = d.c; });

    var rev = {};
    (revRows || []).forEach(function (r) {
      var ym = (r.revenue_year && r.revenue_month)
        ? r.revenue_year + '-' + String(r.revenue_month).padStart(2, '0')
        : String(r.date || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym) && isNum(r.revenue)) rev[ym] = { revenue: r.revenue };
    });
    Object.keys(rev).forEach(function (ym) {
      var prevY = rev[ymAdd(ym, -12)], prevM = rev[ymAdd(ym, -1)];
      rev[ym].yoy = prevY && prevY.revenue > 0 ? (rev[ym].revenue / prevY.revenue - 1) * 100 : null;
      rev[ym].mom = prevM && prevM.revenue > 0 ? (rev[ym].revenue / prevM.revenue - 1) * 100 : null;
    });

    function byDate(rows) {
      var map = {};
      (rows || []).forEach(function (r) {
        if (!r.date || !r.type) return;
        (map[r.date] = map[r.date] || {})[r.type] = r.value;
      });
      return Object.keys(map).sort().map(function (d) { return { date: d, ym: d.slice(0, 7), v: map[d] }; });
    }
    var finQ = byDate(finRows), balQ = byDate(balRows), cfQ = byDate(cfRows);
    function qSeries(qs, fn) {
      return qs.map(function (q) { return { date: q.date, ym: q.ym, value: fn(q.v) }; })
        .filter(function (x) { return isNum(x.value); });
    }
    var revenueQ = qSeries(finQ, function (v) { return pickType(v, [/^Revenue$/]); });
    var grossQ = qSeries(finQ, function (v) { return pickType(v, [/^GrossProfit$/]); });
    var opIncQ = qSeries(finQ, function (v) { return pickType(v, [/^OperatingIncome$/]); });
    var preTaxQ = qSeries(finQ, function (v) { return pickType(v, [/^IncomeBeforeTax$/]); });
    var netQ = qSeries(finQ, function (v) { return pickType(v, [/^IncomeAfterTaxes$/, /ProfitLoss/]); });
    var epsQ = qSeries(finQ, function (v) { return pickType(v, [/^EPS$/]); });
    var grossMarginQ = finQ.map(function (q) {
      var r = pickType(q.v, [/^Revenue$/]), g = pickType(q.v, [/^GrossProfit$/]);
      if (!isNum(g)) { var cogs = pickType(q.v, [/CostOfGoodsSold/]); if (isNum(r) && isNum(cogs)) g = r - cogs; }
      return { date: q.date, ym: q.ym, value: isNum(r) && r > 0 && isNum(g) ? g / r * 100 : null };
    }).filter(function (x) { return isNum(x.value); });

    var inventoriesQ = qSeries(balQ, function (v) { return pickType(v, [/^Inventories$/, /Inventor/]); });
    var contractQ = qSeries(balQ, function (v) { return sumTypes(v, /ContractLiabilities/); });
    var equityQ = qSeries(balQ, function (v) { return pickType(v, [/^Equity$/, /TotalEquity/]); });
    var noncurrLiabQ = qSeries(balQ, function (v) { return pickType(v, [/^NoncurrentLiabilities$/]); });

    /* 資本支出：現金流量表多為年初累計，先還原單季再算近四季合計 */
    var capexRaw = qSeries(cfQ, function (v) {
      return pickType(v, [/AcquisitionOfPropertyPlantAndEquipment/, /PropertyPlantAndEquipment/, /CapitalExpenditure/]);
    }).map(function (x) { return { date: x.date, ym: x.ym, value: Math.abs(x.value) }; });
    var capexQ = [];
    capexRaw.forEach(function (x, i) {
      var prev = capexRaw[i - 1];
      var single = x.value;
      if (prev && prev.date.slice(0, 4) === x.date.slice(0, 4) && x.value >= prev.value) single = x.value - prev.value;
      capexQ.push({ date: x.date, ym: x.ym, value: single });
    });
    var capexTTM = capexQ.map(function (x, i) {
      if (i < 3) return { date: x.date, ym: x.ym, value: null };
      var s = 0;
      for (var k = i - 3; k <= i; k++) s += capexQ[k].value;
      return { date: x.date, ym: x.ym, value: s };
    }).filter(function (x) { return isNum(x.value); });

    /* 存銷比 = 最新季存貨 ÷ 近三月營收（每月重算；存貨每季更新） */
    var invSales = {};
    Object.keys(rev).sort().forEach(function (ym) {
      var inv = stepAt(inventoriesQ, ym);
      var r0 = rev[ym], r1 = rev[ymAdd(ym, -1)], r2 = rev[ymAdd(ym, -2)];
      if (isNum(inv) && r0 && r1 && r2) {
        var denom = r0.revenue + r1.revenue + r2.revenue;
        if (denom > 0) invSales[ym] = inv / denom;
      }
    });

    /* ROIC（近似）= 近四季營業利益 ×(1−20% 稅) ÷（權益＋非流動負債） */
    var roicQ = opIncQ.map(function (x, i) {
      if (i < 3) return { date: x.date, ym: x.ym, value: null };
      var ttm = 0;
      for (var k = i - 3; k <= i; k++) ttm += opIncQ[k].value;
      var eq = stepAt(equityQ, x.ym), nl = stepAt(noncurrLiabQ, x.ym);
      var capital = isNum(eq) ? eq + (isNum(nl) ? nl : 0) : null;
      return { date: x.date, ym: x.ym, value: capital && capital > 0 ? ttm * 0.8 / capital * 100 : null };
    }).filter(function (x) { return isNum(x.value); });

    return {
      daily: daily, monthClose: monthClose, dailyClose: dailyClose, rev: rev,
      finQ: finQ, revenueQ: revenueQ, grossQ: grossQ, opIncQ: opIncQ, preTaxQ: preTaxQ,
      netQ: netQ, epsQ: epsQ, grossMarginQ: grossMarginQ, inventoriesQ: inventoriesQ,
      contractQ: contractQ, capexTTM: capexTTM, invSales: invSales, roicQ: roicQ
    };
  }

  /* ---------- 個股頁 ---------- */
  var stockObserver = null;
  function closeStock() {
    $('#stock-overlay').hidden = true;
    state.currentStock = null;
    if (stockObserver) { stockObserver.disconnect(); stockObserver = null; }
    document.body.style.overflow = '';
  }
  $('#stock-back').addEventListener('click', closeStock);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeStock(); $('#install-sheet').hidden = true; }
  });
  $('#stock-star').addEventListener('click', function () {
    if (state.currentStock) toggleWatch(state.currentStock);
  });

  function lazyRender(root, selector, renderFn) {
    var els = $$(selector, root);
    if (!window.IntersectionObserver) { els.forEach(renderFn); return; }
    if (!stockObserver) {
      stockObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting && en.target._render && !en.target._done) {
            en.target._done = true;
            en.target._render();
            stockObserver.unobserve(en.target);
          }
        });
      }, { rootMargin: '240px' });
    }
    els.forEach(function (el) { el._render = function () { renderFn(el); }; stockObserver.observe(el); });
  }

  function legendHtml(series) {
    return series.map(function (s) {
      var last = null;
      for (var i = s.data.length - 1; i >= 0; i--) if (isNum(s.data[i])) { last = s.data[i]; break; }
      var f = s.fmt || TWCharts.fmtNum;
      return '<span><span class="dot" style="background:' + s.color + '"></span>' + esc(s.name) +
        ' <b>' + (isNum(last) ? f(last) : '—') + '</b></span>';
    }).join('');
  }

  function openStock(id) {
    state.currentStock = id;
    var s = state.byId[id] || { id: id, name: '' };
    var overlay = $('#stock-overlay'), body = $('#stock-body');
    overlay.hidden = false;
    overlay.scrollTop = 0;
    document.body.style.overflow = 'hidden';
    $('#stock-title').textContent = id + ' ' + (s.name || '');
    var starBtn = $('#stock-star');
    starBtn.classList.toggle('on', state.watch.has(id));
    starBtn.textContent = state.watch.has(id) ? '★' : '☆';
    if (stockObserver) { stockObserver.disconnect(); stockObserver = null; }

    var sub = s.subscores || {};
    var subRows = [['成長', sub.growth], ['獲利', sub.profitability], ['評價', sub.valuation], ['安全', sub.safety]]
      .filter(function (r) { return isNum(r[1]); })
      .map(function (r) {
        return '<div class="subscore"><span>' + r[0] + '</span><span class="bar"><i style="width:' +
          Math.max(0, Math.min(100, r[1])) + '%"></i></span><span>' + Math.round(r[1]) + '</span></div>';
      }).join('');
    var summary =
      '<div class="card"><div class="card-head"><h2>' + esc(s.name || id) +
      ' <span class="muted" style="font-weight:400;font-size:13px">' + esc(id) + '・' + esc(s.market || '') +
      (s.industry ? '・' + esc(s.industry) : '') + '</span></h2>' +
      (isNum(s.score) ? '<span class="score-badge ' + labelClass(s.label) + '"><span class="sc-score">' +
        Math.round(s.score) + '</span>' + esc(s.label || '') + '</span>' : '') + '</div>' +
      '<div class="metric-grid">' +
      [['收盤', fmt2(s.close)], ['漲跌幅', '<span class="' + cls(s.change_pct) + '">' + pct(s.change_pct) + '</span>'],
       ['本益比', fmt1(s.pe)], ['股價淨值比', fmt2(s.pb)],
       ['殖利率', dash(s.dividend_yield, function (x) { return x.toFixed(2) + '%'; })],
       ['營收年增', '<span class="' + cls(s.rev_yoy) + '">' + pct(s.rev_yoy, 1) + '</span>'],
       ['營收月增', '<span class="' + cls(s.rev_mom) + '">' + pct(s.rev_mom, 1) + '</span>'],
       ['成交量（張）', fmtInt(s.volume_lots)], ['成交值', fmtMoney(s.turnover)]]
        .map(function (m) { return '<div class="metric"><span>' + m[0] + '</span><b>' + m[1] + '</b></div>'; }).join('') +
      '</div>' + subRows +
      ((s.reasons && s.reasons.length) ? '<div class="sc-reasons">' +
        s.reasons.map(function (r) { return '<span class="r">▲ ' + esc(r) + '</span>'; }).join('　') + '</div>' : '') +
      ((s.risks && s.risks.length) ? '<div class="sc-reasons">' +
        s.risks.map(function (r) { return '<span class="k">▼ ' + esc(r) + '</span>'; }).join('　') + '</div>' : '') +
      '<p class="hint">盤後 ' + esc(state.dataDate || '') + '・分數僅供參考，不構成投資建議</p></div>';

    body.innerHTML = summary + chainPositionHtml(id) +
      '<div class="card"><div class="card-head"><h2>週 K 線</h2>' +
      '<div class="seg" id="k-range">' +
      '<button data-years="1" type="button">1年</button><button data-years="2" class="active" type="button">2年</button>' +
      '<button data-years="3" type="button">3年</button><button data-years="5" type="button">5年</button></div></div>' +
      '<div class="ohlc-readout" id="k-readout">載入中…</div>' +
      '<div class="chart-wrap"><canvas id="k-chart" class="chart" height="340"></canvas><div class="chart-tip" hidden></div></div>' +
      '<div class="chart-legend"><span><span class="dot" style="background:#f23645"></span>紅漲</span>' +
      '<span><span class="dot" style="background:#0ecb81"></span>綠跌</span>' +
      '<span><span class="dot" style="background:#ffb020"></span>5週均</span>' +
      '<span><span class="dot" style="background:#4da3ff"></span>10週均</span>' +
      '<span><span class="dot" style="background:#b388ff"></span>20週均</span></div></div>' +
      '<div id="fund-charts"><div class="loading"><span class="spinner"></span>抓取 FinMind 基本面資料中…</div></div>' +
      '<div class="card"><div class="card-head"><h2>籌碼與財報</h2>' +
      '<div class="seg" id="stock-tabs">' +
      '<button data-stab="inst" class="active" type="button">法人</button>' +
      '<button data-stab="margin" type="button">資券</button>' +
      '<button data-stab="dividend" type="button">股利</button>' +
      '<button data-stab="financial" type="button">財報</button></div></div>' +
      '<div id="stock-tab-body"><div class="loading"><span class="spinner"></span>載入中…</div></div></div>' +
      '<div class="card"><div class="card-head"><h2>未提供（付費資料）</h2></div>' +
      '<div class="paid-note">法人預估（IBES 共識）、券商分點主力進出、集保大戶持股分散為付費資料來源，' +
      '公開資料無法取得，本 App 不提供、也不推估假造。</div></div>';

    var jobs = [
      ['price', finmind('TaiwanStockPrice', id, yearsAgo(6))],
      ['revenue', finmind('TaiwanStockMonthRevenue', id, yearsAgo(7))],
      ['financial', finmind('TaiwanStockFinancialStatements', id, yearsAgo(7))],
      ['balance', finmind('TaiwanStockBalanceSheet', id, yearsAgo(7))],
      ['cashflow', finmind('TaiwanStockCashFlowsStatement', id, yearsAgo(7))],
      ['institutional', finmind('TaiwanStockInstitutionalInvestorsBuySell', id, yearsAgo(1))],
      ['margin', finmind('TaiwanStockMarginPurchaseShortSale', id, yearsAgo(1))],
      ['dividend', finmind('TaiwanStockDividend', id, yearsAgo(13))]
    ];
    Promise.allSettled(jobs.map(function (j) { return j[1]; })).then(function (res) {
      if (state.currentStock !== id) return;
      var data = {}, errors = {};
      jobs.forEach(function (j, i) {
        if (res[i].status === 'fulfilled') data[j[0]] = res[i].value;
        else { data[j[0]] = []; errors[j[0]] = res[i].reason && res[i].reason.message || '抓取失敗'; }
      });
      var p = parseFundamentals(data.price, data.revenue, data.financial, data.balance, data.cashflow);
      renderWeeklyK(p, errors.price);
      renderFundCharts(p, errors);
      renderStockTabs(p, data, errors, id);
    });
  }

  function weeklyBars(daily) {
    var weeks = [], cur = null;
    daily.forEach(function (d) {
      var dt = new Date(d.date + 'T00:00:00');
      var dow = (dt.getDay() + 6) % 7; /* 週一=0 */
      var monday = new Date(dt); monday.setDate(dt.getDate() - dow);
      var key = monday.toISOString().slice(0, 10);
      if (!cur || cur.key !== key) {
        cur = { key: key, label: key.slice(2, 4) + '/' + key.slice(5, 7) + '/' + key.slice(8, 10),
                o: d.o, h: d.h, l: d.l, c: d.c, v: d.v || 0 };
        weeks.push(cur);
      } else {
        cur.h = Math.max(cur.h, d.h); cur.l = Math.min(cur.l, d.l); cur.c = d.c; cur.v += d.v || 0;
      }
    });
    return weeks;
  }
  function ma(data, n) {
    return data.map(function (_, i) {
      if (i < n - 1) return null;
      var s = 0;
      for (var k = i - n + 1; k <= i; k++) s += data[k].c;
      return s / n;
    });
  }
  function renderWeeklyK(p, err) {
    var canvas = $('#k-chart'), readout = $('#k-readout');
    if (!canvas) return;
    if (!p.daily.length) {
      readout.innerHTML = '';
      canvas.parentElement.insertAdjacentHTML('beforebegin',
        '<div class="error-box">股價資料抓取失敗' + (err ? '（' + esc(err) + '）' : '') +
        '，可能是 FinMind 免費額度用完，請稍後重開個股頁再試。</div>');
      TWCharts.candle(canvas, { data: [] });
      return;
    }
    var weeks = weeklyBars(p.daily);
    var years = 2;
    function draw() {
      var slice = weeks.slice(-52 * years);
      var offset = weeks.length - slice.length;
      var mas = [
        { name: '5週', color: '#ffb020', data: ma(weeks, 5).slice(offset) },
        { name: '10週', color: '#4da3ff', data: ma(weeks, 10).slice(offset) },
        { name: '20週', color: '#b388ff', data: ma(weeks, 20).slice(offset) }
      ];
      function show(i) {
        var d = i >= 0 ? slice[i] : slice[slice.length - 1];
        if (!d) return;
        var chg = d.o ? (d.c / d.o - 1) * 100 : 0;
        readout.innerHTML = esc(d.label) + ' 週　開 ' + fmt2(d.o) + '　高 ' + fmt2(d.h) + '　低 ' + fmt2(d.l) +
          '　收 <b>' + fmt2(d.c) + '</b>　<span class="' + cls(chg) + '">' + pct(chg) + '</span>　量 ' +
          fmtInt(d.v / 1000) + ' 張';
      }
      TWCharts.candle(canvas, { data: slice, ma: mas, onHover: show });
      show(-1);
    }
    draw();
    segWire('#k-range', 'years', function (y) { years = +y; draw(); });
  }

  /* 基本面月圖：每張可開關月收盤價疊圖（預設開） */
  function renderFundCharts(p, errors) {
    var host = $('#fund-charts');
    if (!host) return;
    var monthSet = {};
    Object.keys(p.rev).forEach(function (ym) { monthSet[ym] = 1; });
    Object.keys(p.monthClose).forEach(function (ym) { monthSet[ym] = 1; });
    var months = Object.keys(monthSet).sort().slice(-60);
    if (!months.length) {
      host.innerHTML = '<div class="card"><div class="error-box">基本面資料抓取失敗' +
        (errors.revenue ? '（' + esc(errors.revenue) + '）' : '') + '，請稍後重開個股頁再試。</div></div>';
      return;
    }
    var labels = months.map(ymLabel);
    var priceSeries = {
      name: '月收盤價', color: '#ffb020', type: 'line', axis: 'r', dash: [5, 4], width: 1.8,
      data: months.map(function (ym) { return p.monthClose[ym] != null ? p.monthClose[ym] : null; })
    };
    var defs = [
      { key: 'rev', title: '月營收與年增率', note: '長條＝月營收（億元，左軸）；藍線＝年增率（右軸）。',
        build: function (showPrice) {
          var series = [
            { name: '月營收', color: '#4da3ff', type: 'bar',
              data: months.map(function (ym) { return p.rev[ym] ? p.rev[ym].revenue / 1e8 : null; }),
              fmt: function (v) { return TWCharts.fmtNum(v) + ' 億'; } },
            { name: '年增率', color: '#7ee2ff', type: 'line', axis: showPrice ? 'r2' : 'r',
              data: months.map(function (ym) { return p.rev[ym] ? p.rev[ym].yoy : null; }),
              fmt: function (v) { return pct(v, 1); } }
          ];
          if (showPrice) series.push(priceSeries);
          return { series: series, formatL: function (v) { return TWCharts.fmtNum(v) + '億'; } };
        } },
      { key: 'inv', title: '存銷比', note: '存貨（每季更新）÷ 近三月營收合計，每月重算。比率下降通常代表去化順利。',
        build: function (showPrice) {
          var series = [{ name: '存銷比', color: '#4da3ff', type: 'line', width: 2.2,
            data: months.map(function (ym) { return p.invSales[ym] != null ? p.invSales[ym] : null; }) }];
          if (showPrice) series.push(priceSeries);
          return { series: series };
        } },
      { key: 'margin-eps', title: '毛利率與 EPS', note: '長條＝單季 EPS（元，左軸）；藍線＝毛利率（%，右軸）；季資料以階梯呈現。',
        build: function (showPrice) {
          var series = [
            { name: 'EPS', color: '#4da3ff', type: 'bar',
              data: months.map(function (ym) { return stepAt(p.epsQ, ym); }),
              colorFn: function (i, v) { return v >= 0 ? '#f23645' : '#0ecb81'; },
              fmt: function (v) { return TWCharts.fmtNum(v) + ' 元'; } },
            { name: '毛利率', color: '#7ee2ff', type: 'line', axis: showPrice ? 'r2' : 'r',
              data: months.map(function (ym) { return stepAt(p.grossMarginQ, ym); }),
              fmt: function (v) { return v.toFixed(1) + '%'; } }
          ];
          if (showPrice) series.push(priceSeries);
          return { series: series, zeroL: true };
        } },
      { key: 'contract', title: '合約負債', note: '流動＋非流動合約負債（億元，季資料階梯呈現）；上升常代表訂單/預收款增加。',
        build: function (showPrice) {
          var series = [{ name: '合約負債', color: '#b388ff', type: 'bar',
            data: months.map(function (ym) { var v = stepAt(p.contractQ, ym); return isNum(v) ? v / 1e8 : null; }),
            fmt: function (v) { return TWCharts.fmtNum(v) + ' 億'; } }];
          if (showPrice) series.push(priceSeries);
          return { series: series, formatL: function (v) { return TWCharts.fmtNum(v) + '億'; } };
        } },
      { key: 'capex', title: '資本支出（近四季）', note: '購置不動產廠房設備現金流出，近四季合計（億元）。',
        build: function (showPrice) {
          var series = [{ name: '資本支出', color: '#ff8a5c', type: 'bar',
            data: months.map(function (ym) { var v = stepAt(p.capexTTM, ym); return isNum(v) ? v / 1e8 : null; }),
            fmt: function (v) { return TWCharts.fmtNum(v) + ' 億'; } }];
          if (showPrice) series.push(priceSeries);
          return { series: series, formatL: function (v) { return TWCharts.fmtNum(v) + '億'; } };
        } },
      { key: 'roic', title: 'ROIC（近似）', note: '近四季營業利益×(1−20%稅) ÷（權益＋非流動負債），季資料階梯呈現；資料不足時不顯示。',
        build: function (showPrice) {
          var series = [{ name: 'ROIC', color: '#0ecb81', type: 'line', width: 2.2,
            data: months.map(function (ym) { return stepAt(p.roicQ, ym); }),
            fmt: function (v) { return v.toFixed(1) + '%'; } }];
          if (showPrice) series.push(priceSeries);
          return { series: series, formatL: function (v) { return TWCharts.fmtNum(v) + '%'; } };
        } }
    ];
    host.innerHTML = defs.map(function (d) {
      return '<div class="card fund-card" data-fund="' + d.key + '">' +
        '<div class="card-head"><h2>' + d.title + '</h2>' +
        '<label class="toggle"><input type="checkbox" class="price-toggle" checked>月收盤價疊圖</label></div>' +
        '<div class="chart-wrap"><canvas class="chart fund-canvas" height="260"></canvas><div class="chart-tip" hidden></div></div>' +
        '<div class="chart-legend fund-legend"></div><p class="hint">' + d.note + '</p></div>';
    }).join('');
    defs.forEach(function (d) {
      var card = host.querySelector('[data-fund="' + d.key + '"]');
      var canvas = card.querySelector('.fund-canvas');
      var legend = card.querySelector('.fund-legend');
      var toggle = card.querySelector('.price-toggle');
      function draw() {
        var cfg = d.build(toggle.checked);
        var hasData = cfg.series.some(function (s) {
          return s.name !== '月收盤價' && s.data.some(isNum);
        });
        TWCharts.lineBar(canvas, {
          labels: labels, series: cfg.series, formatL: cfg.formatL, zeroL: cfg.zeroL,
          formatR: function (v) { return TWCharts.fmtNum(v); }
        });
        legend.innerHTML = legendHtml(cfg.series) +
          (hasData ? '' : '<span class="muted">（此指標資料不足，無法計算）</span>');
      }
      toggle.addEventListener('change', draw);
      card._draw = draw;
    });
    lazyRender(host, '.fund-card', function (card) { card._draw(); });
  }

  /* ---------- 個股頁：法人 / 資券 / 股利 / 財報 ---------- */
  function tabError(name, err, id) {
    return '<div class="error-box">' + name + '資料抓取失敗' + (err ? '（' + esc(err) + '）' : '') +
      '，可能是 FinMind 免費額度用完。<button class="btn" type="button" data-retry="' + esc(id) +
      '" style="margin-left:8px">重試</button></div>';
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-retry]');
    if (b) { compareCache = {}; openStock(b.dataset.retry); }
  });

  function renderInstitutional(p, rows, err, id) {
    if (!rows || !rows.length) return tabError('法人買賣超', err, id);
    var byDate = {};
    rows.forEach(function (r) {
      var net = ((r.buy || 0) - (r.sell || 0)) / 1000; /* 張 */
      var d = byDate[r.date] || (byDate[r.date] = { date: r.date, foreign: 0, trust: 0, dealer: 0 });
      if (/Foreign/.test(r.name)) d.foreign += net;
      else if (/Investment_Trust/.test(r.name)) d.trust += net;
      else if (/Dealer/.test(r.name)) d.dealer += net;
    });
    var days = Object.keys(byDate).sort().map(function (k) { return byDate[k]; }).slice(-60);
    var sum = function (arr, key) { return arr.reduce(function (a, d) { return a + d[key]; }, 0); };
    var f5 = sum(days.slice(-5), 'foreign'), t5 = sum(days.slice(-5), 'trust'), d5 = sum(days.slice(-5), 'dealer');
    var local5 = t5 + d5;
    var reading;
    if (f5 > 0 && local5 < 0) reading = '近 5 日外資買超、投信＋自營賣超，呈現「土洋對做」（外資偏多、內資調節）。';
    else if (f5 < 0 && local5 > 0) reading = '近 5 日外資賣超、投信＋自營買超，呈現「土洋對做」（內資承接外資賣壓）。';
    else if (f5 > 0 && local5 > 0) reading = '近 5 日外資與內資同步買超，籌碼偏多方共識。';
    else if (f5 < 0 && local5 < 0) reading = '近 5 日外資與內資同步賣超，籌碼偏空方調節。';
    else reading = '近 5 日法人買賣互抵，方向不明確。';
    var fmtNet = function (v) {
      return '<span class="' + cls(v) + '">' + (v > 0 ? '+' : '') + fmtInt(v) + ' 張</span>';
    };
    var html = '<div class="metric-grid">' +
      [['外資 5日', fmtNet(f5)], ['投信 5日', fmtNet(t5)], ['自營 5日', fmtNet(d5)],
       ['外資 20日', fmtNet(sum(days.slice(-20), 'foreign'))],
       ['投信 20日', fmtNet(sum(days.slice(-20), 'trust'))],
       ['三大 20日', fmtNet(sum(days.slice(-20), 'foreign') + sum(days.slice(-20), 'trust') + sum(days.slice(-20), 'dealer'))]]
        .map(function (m) { return '<div class="metric"><span>' + m[0] + '</span><b style="font-size:14px">' + m[1] + '</b></div>'; }).join('') +
      '</div><div class="reading">' + reading + '</div>' +
      '<div class="chart-wrap"><canvas class="chart" id="inst-chart" height="300"></canvas><div class="chart-tip" hidden></div></div>' +
      '<div class="chart-legend" id="inst-legend"></div>' +
      '<p class="hint">近 60 個交易日法人買賣超（張，紅買綠賣）與收盤價（黃虛線，右軸）。</p>';
    return { html: html, draw: function () {
      var labels = days.map(function (d) { return d.date.slice(5).replace('-', '/'); });
      var mk = function (name, key, color) {
        return { name: name, color: color, type: 'bar', data: days.map(function (d) { return d[key]; }),
          colorFn: function (i, v) { return v >= 0 ? color : '#0ecb81'; },
          fmt: function (v) { return (v > 0 ? '+' : '') + fmtInt(v) + ' 張'; } };
      };
      var series = [mk('外資', 'foreign', '#f23645'), mk('投信', 'trust', '#ffb020'), mk('自營', 'dealer', '#4da3ff'),
        { name: '收盤價', color: '#e8eef6', type: 'line', axis: 'r', dash: [5, 4], width: 1.6,
          data: days.map(function (d) { return p.dailyClose[d.date] != null ? p.dailyClose[d.date] : null; }) }];
      TWCharts.lineBar($('#inst-chart'), { labels: labels, series: series });
      $('#inst-legend').innerHTML = legendHtml(series);
    } };
  }

  function renderMargin(p, rows, err, id) {
    if (!rows || !rows.length) return tabError('融資融券', err, id);
    var days = rows.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }).slice(-120).map(function (r) {
      var margin = isNum(r.MarginPurchaseTodayBalance) ? r.MarginPurchaseTodayBalance / 1000 : null;
      var short = isNum(r.ShortSaleTodayBalance) ? r.ShortSaleTodayBalance / 1000 : null;
      return { date: r.date, margin: margin, short: short,
               ratio: isNum(margin) && margin > 0 && isNum(short) ? short / margin * 100 : null };
    });
    var last = days[days.length - 1] || {};
    var html = '<div class="metric-grid">' +
      [['融資餘額', fmtInt(last.margin) + ' 張'], ['融券餘額', fmtInt(last.short) + ' 張'],
       ['券資比', dash(last.ratio, function (x) { return x.toFixed(2) + '%'; })],
       ['資料日期', esc(last.date || '—')]]
        .map(function (m) { return '<div class="metric"><span>' + m[0] + '</span><b style="font-size:14px">' + m[1] + '</b></div>'; }).join('') +
      '</div><div class="chart-wrap"><canvas class="chart" id="margin-chart" height="300"></canvas><div class="chart-tip" hidden></div></div>' +
      '<div class="chart-legend" id="margin-legend"></div>' +
      '<p class="hint">近 120 個交易日融資/融券餘額（張，左軸）與券資比（%，右軸）。</p>';
    return { html: html, draw: function () {
      var series = [
        { name: '融資餘額', color: '#f23645', type: 'line', width: 2,
          data: days.map(function (d) { return d.margin; }), fmt: function (v) { return fmtInt(v) + ' 張'; } },
        { name: '融券餘額', color: '#0ecb81', type: 'line', width: 2,
          data: days.map(function (d) { return d.short; }), fmt: function (v) { return fmtInt(v) + ' 張'; } },
        { name: '券資比', color: '#ffb020', type: 'line', axis: 'r', dash: [5, 4],
          data: days.map(function (d) { return d.ratio; }), fmt: function (v) { return v.toFixed(2) + '%'; } }
      ];
      TWCharts.lineBar($('#margin-chart'), {
        labels: days.map(function (d) { return d.date.slice(5).replace('-', '/'); }), series: series,
        formatR: function (v) { return TWCharts.fmtNum(v) + '%'; }
      });
      $('#margin-legend').innerHTML = legendHtml(series);
    } };
  }

  function renderDividend(p, rows, err, id) {
    if (!rows || !rows.length) return tabError('股利', err, id);
    var byYear = {};
    rows.forEach(function (r) {
      var year = r.year || String(r.date || '').slice(0, 4);
      if (!year) return;
      var y = byYear[year] || (byYear[year] = { year: year, cash: 0, stock: 0, exDate: null });
      y.cash += (r.CashEarningsDistribution || 0) + (r.CashStatutorySurplus || 0) +
        (r.CashCapitalReduction || 0);
      y.stock += (r.StockEarningsDistribution || 0) + (r.StockStatutorySurplus || 0);
      if (r.CashExDividendTradingDate && r.CashExDividendTradingDate !== '0') y.exDate = r.CashExDividendTradingDate;
      else if (r.StockExDividendTradingDate && r.StockExDividendTradingDate !== '0') y.exDate = r.StockExDividendTradingDate;
    });
    var years = Object.keys(byYear).sort().map(function (k) { return byYear[k]; })
      .filter(function (y) { return y.cash > 0 || y.stock > 0; }).slice(-10);
    if (!years.length) return '<div class="empty">近十年無配息紀錄</div>';
    var lastClose = p.daily.length ? p.daily[p.daily.length - 1].c : null;
    /* 年度 EPS（前一年度四季合計）估配發率 */
    function annualEps(year) {
      var qs = p.epsQ.filter(function (q) { return q.date.slice(0, 4) === String(year); });
      return qs.length === 4 ? qs.reduce(function (a, q) { return a + q.value; }, 0) : null;
    }
    function fillInfo(exDate) {
      if (!exDate || !p.daily.length) return null;
      var idx = -1;
      for (var i = 0; i < p.daily.length; i++) if (p.daily[i].date >= exDate) { idx = i; break; }
      if (idx <= 0) return null;
      var pre = p.daily[idx - 1].c;
      for (var j = idx; j < Math.min(p.daily.length, idx + 60); j++) {
        if (p.daily[j].c >= pre) return { filled: true, days: j - idx + 1 };
      }
      return { filled: false, days: null };
    }
    years.forEach(function (y) {
      var epsPrev = annualEps(+y.year - 1);
      y.payout = epsPrev && epsPrev > 0 && y.cash > 0 ? y.cash / epsPrev * 100 : null;
      var refPrice = null;
      if (y.exDate) {
        for (var i = p.daily.length - 1; i >= 0; i--) {
          if (p.daily[i].date < y.exDate) { refPrice = p.daily[i].c; break; }
        }
      }
      y.yieldPct = y.cash > 0 && (refPrice || lastClose) ? y.cash / (refPrice || lastClose) * 100 : null;
      y.fill = fillInfo(y.exDate);
    });
    var table = '<div class="table-scroll"><table class="fin"><thead><tr><th>年度</th><th>現金股利</th>' +
      '<th>股票股利</th><th>殖利率</th><th>配發率</th><th>除息日</th><th>填息（60日內）</th></tr></thead><tbody>' +
      years.slice().reverse().map(function (y) {
        return '<tr><td>' + esc(y.year) + '</td><td>' + fmt2(y.cash) + '</td><td>' + fmt2(y.stock) + '</td>' +
          '<td>' + dash(y.yieldPct, function (x) { return x.toFixed(2) + '%'; }) + '</td>' +
          '<td>' + dash(y.payout, function (x) { return x.toFixed(0) + '%'; }) + '</td>' +
          '<td>' + esc(y.exDate || '—') + '</td>' +
          '<td>' + (y.fill ? (y.fill.filled ? '<span class="up">已填息（' + y.fill.days + ' 日）</span>' : '<span class="down">未填息</span>') : '—') +
          '</td></tr>';
      }).join('') + '</tbody></table></div>';
    var html = '<div class="chart-wrap"><canvas class="chart" id="div-chart" height="280"></canvas><div class="chart-tip" hidden></div></div>' +
      '<div class="chart-legend" id="div-legend"></div>' + table +
      '<p class="hint">殖利率以除息前一交易日收盤（無則以最新收盤）估算；配發率＝現金股利 ÷ 前一年度 EPS 合計；' +
      '填息＝除息後 60 個交易日內收盤回到除息前價格。</p>';
    return { html: html, draw: function () {
      var series = [
        { name: '現金股利', color: '#f23645', type: 'bar', data: years.map(function (y) { return y.cash; }),
          fmt: function (v) { return TWCharts.fmtNum(v) + ' 元'; } },
        { name: '股票股利', color: '#4da3ff', type: 'bar', data: years.map(function (y) { return y.stock; }),
          fmt: function (v) { return TWCharts.fmtNum(v) + ' 元'; } },
        { name: '殖利率', color: '#ffb020', type: 'line', axis: 'r', data: years.map(function (y) { return y.yieldPct; }),
          fmt: function (v) { return v.toFixed(2) + '%'; } }
      ];
      TWCharts.lineBar($('#div-chart'), {
        labels: years.map(function (y) { return String(y.year); }), series: series,
        formatR: function (v) { return TWCharts.fmtNum(v) + '%'; }
      });
      $('#div-legend').innerHTML = legendHtml(series);
    } };
  }

  function renderFinancial(p, err, id) {
    if (!p.finQ.length) return tabError('財報', err, id);
    var qs = p.finQ.slice(-8);
    var rowsDef = [
      ['營業收入（億）', function (v) { return pickType(v, [/^Revenue$/]); }, 'money'],
      ['營業毛利（億）', function (v) { return pickType(v, [/^GrossProfit$/]); }, 'money'],
      ['毛利率', function (v) {
        var r = pickType(v, [/^Revenue$/]), g = pickType(v, [/^GrossProfit$/]);
        return isNum(r) && r > 0 && isNum(g) ? g / r * 100 : null;
      }, 'pct'],
      ['營業利益（億）', function (v) { return pickType(v, [/^OperatingIncome$/]); }, 'money'],
      ['稅前淨利（億）', function (v) { return pickType(v, [/^IncomeBeforeTax$/]); }, 'money'],
      ['稅後淨利（億）', function (v) { return pickType(v, [/^IncomeAfterTaxes$/, /ProfitLoss/]); }, 'money'],
      ['EPS（元）', function (v) { return pickType(v, [/^EPS$/]); }, 'num']
    ];
    var table = '<div class="table-scroll"><table class="fin"><thead><tr><th>項目＼季</th>' +
      qs.map(function (q) { return '<th>' + esc(q.date.slice(0, 7)) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rowsDef.map(function (rd) {
        return '<tr><td>' + rd[0] + '</td>' + qs.map(function (q) {
          var v = rd[1](q.v);
          if (!isNum(v)) return '<td>—</td>';
          var txt = rd[2] === 'money' ? TWCharts.fmtNum(v / 1e8) : rd[2] === 'pct' ? v.toFixed(1) + '%' : TWCharts.fmtNum(v);
          return '<td class="' + (v < 0 ? 'down' : '') + '">' + txt + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>';
    var html = '<div class="chart-wrap"><canvas class="chart" id="fin-chart" height="280"></canvas><div class="chart-tip" hidden></div></div>' +
      '<div class="chart-legend" id="fin-legend"></div>' + table +
      '<p class="hint">單季損益（FinMind 財務報表）；長條＝營收（億元），線＝EPS（元，右軸）。</p>';
    return { html: html, draw: function () {
      var chartQs = p.finQ.slice(-20);
      var series = [
        { name: '營收', color: '#4da3ff', type: 'bar',
          data: chartQs.map(function (q) { var v = pickType(q.v, [/^Revenue$/]); return isNum(v) ? v / 1e8 : null; }),
          fmt: function (v) { return TWCharts.fmtNum(v) + ' 億'; } },
        { name: 'EPS', color: '#ffb020', type: 'line', axis: 'r', width: 2.2,
          data: chartQs.map(function (q) { return pickType(q.v, [/^EPS$/]); }),
          fmt: function (v) { return TWCharts.fmtNum(v) + ' 元'; } }
      ];
      TWCharts.lineBar($('#fin-chart'), {
        labels: chartQs.map(function (q) { return ymLabel(q.ym); }), series: series,
        formatL: function (v) { return TWCharts.fmtNum(v) + '億'; }
      });
      $('#fin-legend').innerHTML = legendHtml(series);
    } };
  }

  function renderStockTabs(p, data, errors, id) {
    var bodyEl = $('#stock-tab-body');
    if (!bodyEl) return;
    var renderers = {
      inst: function () { return renderInstitutional(p, data.institutional, errors.institutional, id); },
      margin: function () { return renderMargin(p, data.margin, errors.margin, id); },
      dividend: function () { return renderDividend(p, data.dividend, errors.dividend, id); },
      financial: function () { return renderFinancial(p, errors.financial, id); }
    };
    function show(tab) {
      var out = renderers[tab]();
      if (typeof out === 'string') { bodyEl.innerHTML = out; return; }
      bodyEl.innerHTML = out.html;
      requestAnimationFrame(out.draw);
    }
    segWire('#stock-tabs', 'stab', show);
    /* 法人分頁等捲到附近再畫（lazy-load） */
    lazyRender(document, '#stock-tab-body', function () { show('inst'); });
  }

  init();
})();
