/* 輕量 canvas 圖表（無外部相依）：折線/長條雙軸 + 週K蠟燭圖，含十字線 tooltip */
(function () {
  'use strict';
  var GRID = 'rgba(147,164,186,.14)', AXIS = '#93a4ba', CROSS = 'rgba(232,238,246,.35)';

  function fmtNum(v) {
    if (v == null || !isFinite(v)) return '—';
    var a = Math.abs(v);
    if (a >= 10000) return v.toLocaleString('zh-TW', { maximumFractionDigits: 0 });
    if (a >= 100) return v.toFixed(0);
    if (a >= 10) return v.toFixed(1);
    return v.toFixed(2).replace(/\.?0+$/, '');
  }

  function setup(canvas) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = canvas.clientWidth || canvas.parentElement.clientWidth || 320;
    var h = parseInt(canvas.getAttribute('height'), 10) || 300;
    canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '11px -apple-system,"PingFang TC","Microsoft JhengHei",sans-serif';
    return { ctx: ctx, w: w, h: h };
  }

  function scaleOf(values, includeZero) {
    var min = Infinity, max = -Infinity;
    values.forEach(function (v) {
      if (v == null || !isFinite(v)) return;
      if (v < min) min = v;
      if (v > max) max = v;
    });
    if (!isFinite(min)) { min = 0; max = 1; }
    if (includeZero) { min = Math.min(min, 0); max = Math.max(max, 0); }
    if (min === max) { min -= 1; max += 1; }
    var pad = (max - min) * 0.08;
    return { min: min - (includeZero && min === 0 ? 0 : pad), max: max + (includeZero && max === 0 ? 0 : pad) };
  }

  function tipEl(canvas) {
    var wrap = canvas.closest('.chart-wrap');
    return wrap ? wrap.querySelector('.chart-tip') : null;
  }
  function showTip(canvas, html, x, y) {
    var tip = tipEl(canvas);
    if (!tip) return;
    tip.innerHTML = html;
    tip.hidden = false;
    var wrapW = canvas.parentElement.clientWidth;
    var tw = tip.offsetWidth;
    tip.style.left = Math.max(4, Math.min(x + 14, wrapW - tw - 4)) + 'px';
    tip.style.top = Math.max(4, y - 10) + 'px';
  }
  function hideTip(canvas) { var t = tipEl(canvas); if (t) t.hidden = true; }

  function bindHover(canvas, state, redraw, tipHtml) {
    if (canvas._twBound) { canvas._twState = state; return; }
    canvas._twBound = true;
    canvas._twState = state;
    function onMove(e) {
      var st = canvas._twState;
      if (!st || !st.plot) return;
      var rect = canvas.getBoundingClientRect();
      var x = e.clientX - rect.left, y = e.clientY - rect.top;
      var n = st.count;
      if (!n) return;
      var i = Math.round((x - st.plot.x0) / st.plot.step - (st.centered ? 0.5 : 0));
      i = Math.max(0, Math.min(n - 1, i));
      st.hover = i;
      redraw(st);
      var html = tipHtml(st, i);
      if (html) showTip(canvas, html, x, y); else hideTip(canvas);
      if (st.onHover) st.onHover(i);
    }
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerdown', onMove);
    canvas.addEventListener('pointerleave', function () {
      var st = canvas._twState;
      if (st) { st.hover = -1; redraw(st); if (st.onHover) st.onHover(-1); }
      hideTip(canvas);
    });
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(function () {
        var st = canvas._twState;
        if (st && canvas.clientWidth && Math.abs(canvas.clientWidth - (st.lastW || 0)) > 2) redraw(st);
      });
      ro.observe(canvas);
    }
  }

  /* opts: {labels:[], series:[{name,color,type:'line'|'bar',axis:'l'|'r',data:[],dash,fill,width,colorFn,fmt}],
            formatL, formatR, zeroL, zeroR, onHover} */
  function lineBar(canvas, opts) {
    var labels = opts.labels || [];
    var series = (opts.series || []).filter(function (s) { return s.data && s.data.length; });
    var n = labels.length || (series[0] ? series[0].data.length : 0);
    var state = { opts: opts, labels: labels, series: series, count: n, hover: -1, centered: true, onHover: opts.onHover };
    canvas._twState = state;

    function draw(st) {
      var s = setup(canvas), ctx = s.ctx, W = s.w, H = s.h;
      st.lastW = W;
      ctx.clearRect(0, 0, W, H);
      var hasR = series.some(function (x) { return x.axis === 'r'; });
      var hasR2 = series.some(function (x) { return x.axis === 'r2'; });
      var padL = 54, padR = hasR2 ? 104 : (hasR ? 54 : 14), padT = 12, padB = 26;
      var pw = W - padL - padR, ph = H - padT - padB;
      if (pw < 40 || ph < 40 || !n) {
        ctx.fillStyle = AXIS; ctx.textAlign = 'center';
        ctx.fillText('無資料', W / 2, H / 2);
        return;
      }
      var step = pw / n;
      st.plot = { x0: padL, step: step };
      var valsL = [], valsR = [], valsR2 = [];
      series.forEach(function (x) {
        var arr = x.axis === 'r' ? valsR : (x.axis === 'r2' ? valsR2 : valsL);
        arr.push.apply(arr, x.data);
      });
      var barL = series.some(function (x) { return x.type === 'bar' && x.axis !== 'r'; });
      var barR = series.some(function (x) { return x.type === 'bar' && x.axis === 'r'; });
      var scL = scaleOf(valsL, barL || opts.zeroL);
      var scR = hasR ? scaleOf(valsR, barR || opts.zeroR) : null;
      var scR2 = hasR2 ? scaleOf(valsR2, false) : null;
      function X(i) { return padL + step * (i + 0.5); }
      function Y(v, axis) {
        var sc = axis === 'r' ? scR : (axis === 'r2' ? scR2 : scL);
        return padT + ph * (1 - (v - sc.min) / (sc.max - sc.min));
      }
      // grid + y labels
      ctx.textBaseline = 'middle';
      for (var g = 0; g <= 4; g++) {
        var y = padT + ph * g / 4;
        ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        var vL = scL.max - (scL.max - scL.min) * g / 4;
        ctx.fillStyle = AXIS; ctx.textAlign = 'right';
        ctx.fillText((opts.formatL || fmtNum)(vL), padL - 6, y);
        if (scR) {
          var vR = scR.max - (scR.max - scR.min) * g / 4;
          ctx.textAlign = 'left';
          ctx.fillText((opts.formatR || fmtNum)(vR), padL + pw + 6, y);
        }
        if (scR2) {
          var vR2 = scR2.max - (scR2.max - scR2.min) * g / 4;
          ctx.textAlign = 'left';
          ctx.fillStyle = '#7ee2ff';
          ctx.fillText((opts.formatR2 || fmtNum)(vR2), padL + pw + 56, y);
          ctx.fillStyle = AXIS;
        }
      }
      // zero lines
      [['l', scL], ['r', scR], ['r2', scR2]].forEach(function (p) {
        if (p[1] && p[1].min < 0 && p[1].max > 0) {
          ctx.strokeStyle = 'rgba(232,238,246,.35)';
          ctx.beginPath(); ctx.moveTo(padL, Y(0, p[0])); ctx.lineTo(padL + pw, Y(0, p[0])); ctx.stroke();
        }
      });
      // x labels
      ctx.fillStyle = AXIS; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      var every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(pw / 74))));
      for (var i = 0; i < n; i += every) {
        if (labels[i]) ctx.fillText(labels[i], X(i), padT + ph + 6);
      }
      // bars (grouped when several bar series share an axis)
      var barSeries = series.filter(function (x) { return x.type === 'bar'; });
      barSeries.forEach(function (bs, bi) {
        var sameAxis = barSeries.filter(function (x) { return (x.axis || 'l') === (bs.axis || 'l'); });
        var gi = sameAxis.indexOf(bs), gc = sameAxis.length;
        var bw = Math.max(1.5, Math.min(16, (step * 0.72) / gc));
        var y0 = Y(0, bs.axis);
        bs.data.forEach(function (v, i) {
          if (v == null || !isFinite(v)) return;
          var cx = X(i) + (gi - (gc - 1) / 2) * bw;
          ctx.fillStyle = bs.colorFn ? bs.colorFn(i, v) : bs.color;
          var yv = Y(v, bs.axis);
          ctx.fillRect(cx - bw / 2, Math.min(y0, yv), bw, Math.max(1, Math.abs(y0 - yv)));
        });
      });
      // lines
      series.filter(function (x) { return x.type !== 'bar'; }).forEach(function (ls) {
        ctx.strokeStyle = ls.color; ctx.lineWidth = ls.width || 2;
        ctx.setLineDash(ls.dash || []);
        ctx.beginPath();
        var started = false;
        ls.data.forEach(function (v, i) {
          if (v == null || !isFinite(v)) { started = false; return; }
          var x = X(i), y = Y(v, ls.axis);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
        if (ls.fill) {
          ctx.lineTo(X(ls.data.length - 1), padT + ph);
          ctx.lineTo(X(0), padT + ph);
          ctx.closePath();
          ctx.fillStyle = ls.fill; ctx.fill();
        }
        // last point dot
        for (var i = ls.data.length - 1; i >= 0; i--) {
          if (ls.data[i] != null && isFinite(ls.data[i])) {
            ctx.fillStyle = ls.color;
            ctx.beginPath(); ctx.arc(X(i), Y(ls.data[i], ls.axis), 3, 0, Math.PI * 2); ctx.fill();
            break;
          }
        }
      });
      // crosshair
      if (st.hover >= 0 && st.hover < n) {
        var hx = X(st.hover);
        ctx.strokeStyle = CROSS; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, padT + ph); ctx.stroke();
        ctx.setLineDash([]);
        series.forEach(function (x) {
          var v = x.data[st.hover];
          if (v == null || !isFinite(v) || x.type === 'bar') return;
          ctx.fillStyle = x.color;
          ctx.beginPath(); ctx.arc(hx, Y(v, x.axis), 4, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = '#0b0f14'; ctx.lineWidth = 1.5; ctx.stroke();
        });
      }
    }
    draw(state);
    bindHover(canvas, state, draw, function (st, i) {
      var rows = series.map(function (x) {
        var v = x.data[i];
        var f = x.fmt || (x.axis === 'r' ? (opts.formatR || fmtNum) : (opts.formatL || fmtNum));
        return '<span style="color:' + x.color + '">●</span> ' + x.name + '：<b>' +
          (v == null || !isFinite(v) ? '—' : f(v)) + '</b>';
      }).join('<br>');
      return '<b>' + (labels[i] || '') + '</b><br>' + rows;
    });
    return state;
  }

  /* opts: {data:[{label,o,h,l,c,v}], ma:[{name,color,data:[]}], onHover(i)} 紅漲綠跌 */
  function candle(canvas, opts) {
    var data = opts.data || [];
    var n = data.length;
    var state = { opts: opts, count: n, hover: -1, centered: true, onHover: opts.onHover };
    canvas._twState = state;
    var UP = '#f23645', DOWN = '#0ecb81';

    function draw(st) {
      var s = setup(canvas), ctx = s.ctx, W = s.w, H = s.h;
      st.lastW = W;
      ctx.clearRect(0, 0, W, H);
      var padL = 54, padR = 14, padT = 12, padB = 26;
      var pw = W - padL - padR, ph = H - padT - padB;
      if (!n || pw < 40) {
        ctx.fillStyle = AXIS; ctx.textAlign = 'center'; ctx.fillText('無資料', W / 2, H / 2);
        return;
      }
      var volH = ph * 0.16, priceH = ph - volH - 8;
      var step = pw / n;
      st.plot = { x0: padL, step: step };
      var sc = scaleOf(data.reduce(function (a, d) { return a.concat([d.h, d.l]); }, []), false);
      var vmax = Math.max.apply(null, data.map(function (d) { return d.v || 0; }).concat([1]));
      function X(i) { return padL + step * (i + 0.5); }
      function Y(v) { return padT + priceH * (1 - (v - sc.min) / (sc.max - sc.min)); }
      ctx.textBaseline = 'middle';
      for (var g = 0; g <= 4; g++) {
        var y = padT + priceH * g / 4;
        ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.fillStyle = AXIS; ctx.textAlign = 'right';
        ctx.fillText(fmtNum(sc.max - (sc.max - sc.min) * g / 4), padL - 6, y);
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = AXIS;
      var every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(pw / 74))));
      for (var i = 0; i < n; i += every) ctx.fillText(data[i].label, X(i), padT + ph + 6);
      var bw = Math.max(1.5, Math.min(14, step * 0.68));
      data.forEach(function (d, i) {
        var col = d.c >= d.o ? UP : DOWN;
        var x = X(i);
        ctx.strokeStyle = col; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, Y(d.h)); ctx.lineTo(x, Y(d.l)); ctx.stroke();
        ctx.fillStyle = col;
        var yo = Y(d.o), yc = Y(d.c);
        ctx.fillRect(x - bw / 2, Math.min(yo, yc), bw, Math.max(1.2, Math.abs(yo - yc)));
        // volume
        var vh = volH * (d.v || 0) / vmax;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(x - bw / 2, padT + priceH + 8 + (volH - vh), bw, vh);
        ctx.globalAlpha = 1;
      });
      (opts.ma || []).forEach(function (m) {
        ctx.strokeStyle = m.color; ctx.lineWidth = 1.4; ctx.beginPath();
        var started = false;
        m.data.forEach(function (v, i) {
          if (v == null || !isFinite(v)) { started = false; return; }
          if (!started) { ctx.moveTo(X(i), Y(v)); started = true; } else ctx.lineTo(X(i), Y(v));
        });
        ctx.stroke();
      });
      ctx.fillStyle = AXIS; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
      ctx.fillText('量', padL - 6, padT + priceH + 8);
      if (st.hover >= 0 && st.hover < n) {
        var hx = X(st.hover);
        ctx.strokeStyle = CROSS; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, padT + ph); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    draw(state);
    bindHover(canvas, state, draw, function (st, i) {
      var d = data[i];
      if (!d) return '';
      var chg = d.o ? (d.c / d.o - 1) * 100 : 0;
      return '<b>' + d.label + ' 週</b><br>開 ' + fmtNum(d.o) + '　高 ' + fmtNum(d.h) +
        '<br>低 ' + fmtNum(d.l) + '　收 <b>' + fmtNum(d.c) + '</b>' +
        '<br><span style="color:' + (chg >= 0 ? UP : DOWN) + '">' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%</span>　量 ' +
        Math.round((d.v || 0) / 1000).toLocaleString('zh-TW') + ' 張';
    });
    return state;
  }

  window.TWCharts = { lineBar: lineBar, candle: candle, fmtNum: fmtNum };
})();
