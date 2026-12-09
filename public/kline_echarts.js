/* 指数日K线渲染模块 —— index.html 与 kline.html 共用
 * 渲染引擎：Apache ECharts 5（本地 echarts.min.js，无 CDN 依赖）
 * 数据来源：window.KLINE_DATA（由 scrape.py / kline_data.py 生成）
 *
 * 用法：
   *   KLINE_ECHARTS.init({
   *     idx: '纳指100',                 // KLINE_DATA 的键，同时用于拼接元素 id
   *     elId: 'wrap-纳指100',           // 图表容器（需有高度，css 里给定）
   *     priceId: 'price-纳指100',       // 图头最新价元素
   *     chgId: 'chg-纳指100',           // 图头涨跌幅元素
   *     maIds: { ma5: 'ma5-纳指100', ma20: 'ma20-纳指100', ma50: 'ma50-纳指100', ma200: 'ma200-纳指100' },
   *     rangeBoxId: 'range-纳指100',    // 时间区间按钮容器
   *   });
 * 注意：容器初始为 display:none 时不会立即创建图表，
 *       变为可见后调用 KLINE_ECHARTS.resizeAll() 即自动补建/重算尺寸。
 */
(function () {
  'use strict';

  const MAX_POINTS = 1000;   // 超过则聚合，保证渲染流畅
  const DEFAULT_RANGE = 126;
  const RANGES = [
    { label: '近1月', days: 22 }, { label: '3月', days: 66 }, { label: '半年', days: 126 },
    { label: '1年', days: 252 }, { label: '3年', days: 756 }, { label: '5年', days: 1260 },
    { label: '10年', days: 2520 }, { label: '成立来', days: 0 },
  ];
  const MA = { ma5: { n: 5, color: '#f59e0b' }, ma20: { n: 20, color: '#7c3aed' }, ma50: { n: 50, color: '#db2777' }, ma200: { n: 200, color: '#0d9488' } };
  const UP = '#dc2626', DOWN = '#16a34a';

  /* 亮暗双色板：跟随 html.dark 类取值；主题切换后各图按新板 setOption 重画。
     浅色值即历史用色；暗色只提轴/网格/滑杆与蜡烛的明度，红涨绿跌色相不变 */
  function palette() {
    const dark = document.documentElement.classList.contains('dark');
    return dark ? {
      axisLine: '#2c3a55', label: '#94a3b8', split: 'rgba(148,163,184,.14)',
      candleUp: '#ef4444', candleDown: '#4ade80',
      upVol: 'rgba(248,113,113,.45)', downVol: 'rgba(74,222,128,.40)',
      zoomBorder: '#2c3a55', zoomFiller: 'rgba(96,165,250,.12)',
      zoomText: '#94a3b8', zoomHandle: '#60a5fa',
      zoomBgLine: '#3d4d6d', zoomBgArea: 'rgba(148,163,184,.12)',
      zoomSelLine: '#60a5fa', zoomSelArea: 'rgba(96,165,250,.18)',
    } : {
      axisLine: '#e5e7eb', label: '#9ca3af', split: '#f1f2f4',
      candleUp: UP, candleDown: DOWN,
      upVol: 'rgba(220,38,38,.5)', downVol: 'rgba(22,163,74,.5)',
      zoomBorder: '#e5e7eb', zoomFiller: 'rgba(37,99,235,.07)',
      zoomText: '#9ca3af', zoomHandle: '#2563eb',
      zoomBgLine: '#d1d5db', zoomBgArea: 'rgba(209,213,219,.25)',
      zoomSelLine: '#2563eb', zoomSelArea: 'rgba(37,99,235,.12)',
    };
  }

  const states = {};

  function fmtNum(v, d) { return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function fmtVol(v) {
    const n = Number(v);
    if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿';
    if (n >= 1e4) return (n / 1e4).toFixed(1) + '万';
    return String(Math.round(n));
  }
  function calcMA(rows, n) {
    const out = new Array(rows.length).fill(null);
    let sum = 0;
    for (let i = 0; i < rows.length; i++) { sum += rows[i].c; if (i >= n) sum -= rows[i - n].c; if (i >= n - 1) out[i] = sum / n; }
    return out;
  }
  // 把多根日K聚合成一根（保留首开/末收/最高/最低/量合计），用于超长区间
  function aggregate(rows, maxPoints) {
    if (rows.length <= maxPoints) return rows;
    const bucket = Math.ceil(rows.length / maxPoints);
    const out = [];
    for (let i = 0; i < rows.length; i += bucket) {
      const c = rows.slice(i, i + bucket);
      out.push({ d: c[0].d, o: c[0].o, c: c[c.length - 1].c, h: Math.max(...c.map(r => r.h)), l: Math.min(...c.map(r => r.l)), v: c.reduce((s, r) => s + r.v, 0) });
    }
    return out;
  }
  function downsampleLast(arr, bucket) {
    const out = [];
    for (let i = 0; i < arr.length; i += bucket) out.push(arr[Math.min(i + bucket - 1, arr.length - 1)]);
    return out;
  }

  // 数据行读取：兼容数组 [日期,开,收,高,低,量]（新版，体积更小）与对象格式（旧版），按指数缓存
  const rowCache = {};
  function getRows(idx) {
    if (!(idx in rowCache)) {
      const raw = (window.KLINE_DATA || {})[idx] || [];
      rowCache[idx] = (raw.length && Array.isArray(raw[0]))
        ? raw.map(r => ({ d: r[0], o: r[1], c: r[2], h: r[3], l: r[4], v: r[5] }))
        : raw;
    }
    return rowCache[idx];
  }

  function buildData(idx, days) {
    const rows = getRows(idx);
    if (!rows.length) return null;
    const maFull = {};
    for (const k in MA) maFull[k] = calcMA(rows, MA[k].n);
    let data = days > 0 ? rows.slice(-days) : rows.slice();
    const startIdx = rows.length - data.length;
    let ma = {};
    for (const k in MA) ma[k] = maFull[k].slice(startIdx);
    if (data.length > MAX_POINTS) {
      const bucket = Math.ceil(data.length / MAX_POINTS);
      data = aggregate(data, MAX_POINTS);
      for (const k in MA) ma[k] = downsampleLast(ma[k], bucket);
    }
    return { data, ma, maFull };
  }

  // 容器有尺寸才创建 ECharts 实例（隐藏状态下初始化会得到 0 宽画布）
  function ensureChart(st) {
    if (st.chart) return true;
    if (!window.echarts) {
      const el = document.getElementById(st.elId);
      if (el) el.innerHTML = '<div style="padding:20px;text-align:center;color:#9ca3af">加载图表组件失败：未找到 echarts.min.js</div>';
      return false;
    }
    const el = document.getElementById(st.elId);
    if (!el || el.clientWidth === 0) return false;
    st.chart = echarts.init(el);
    return true;
  }

  function updateHeader(st, bd) {
    const rows = bd.data;
    const last = rows[rows.length - 1], prev = rows[rows.length - 2];
    const chg = prev ? last.c - prev.c : 0;
    const pct = prev ? chg / prev.c * 100 : 0;
    const cls = chg >= 0 ? 'up' : 'down';
    const priceEl = document.getElementById(st.priceId);
    const chgEl = document.getElementById(st.chgId);
    if (priceEl) { priceEl.textContent = fmtNum(last.c, 2); priceEl.className = 'chart-price ' + cls; }
    if (chgEl) {
      chgEl.textContent = `${chg >= 0 ? '+' : ''}${chg.toFixed(2)} (${chg >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      chgEl.className = 'chart-chg ' + cls;
    }
    // 开高低收信息行（页面传 infoId 时填充）
    const infoEl = document.getElementById(st.infoId);
    if (infoEl && rows.length) {
      const amp = prev ? (last.h - last.l) / prev.c * 100 : 0;
      infoEl.innerHTML = `<b>开</b> ${fmtNum(last.o, 2)}　<b>高</b> ${fmtNum(last.h, 2)}　<b>低</b> ${fmtNum(last.l, 2)}　<b>振幅</b> ${amp.toFixed(2)}%`;
    }
    for (const k of Object.keys(MA)) {
      const el = document.getElementById(st.maIds[k]);
      if (!el) continue;
      const v = bd.maFull[k][bd.maFull[k].length - 1];
      el.textContent = (v === null || v === undefined) ? '—' : fmtNum(v, 2);
    }
  }

  function makeOption(st, bd) {
    const rows = bd.data, ma = bd.ma;
    const P = palette();
    const dates = rows.map(r => r.d);
    const candles = rows.map(r => [r.o, r.c, r.l, r.h]);
    const volData = rows.map(r => ({ value: r.v, itemStyle: { color: r.c >= r.o ? P.upVol : P.downVol } }));
    const maSeries = Object.keys(MA).map(k => ({
      name: k.toUpperCase(), type: 'line', xAxisIndex: 0, yAxisIndex: 0,
      data: ma[k], symbol: 'none', silent: true, connectNulls: false,
      lineStyle: { width: 1.2, color: MA[k].color },
    }));
    return {
      animation: false,
      grid: [
        { left: 56, right: 64, top: 14, height: '56%' },
        { left: 56, right: 64, top: '73%', height: '16%' },
      ],
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', label: { backgroundColor: '#111827' } },
        backgroundColor: 'rgba(17,24,39,.92)', borderWidth: 0,
        textStyle: { color: '#fff', fontSize: 12 },
        formatter: function (params) {
          if (!Array.isArray(params)) params = [params];
          const c = params.find(x => x.seriesType === 'candlestick') || params[0];
          const di = c.dataIndex;
          const row = st.rows[di];
          if (!row) return '';
          const prev = di > 0 ? st.rows[di - 1] : null;
          const pct = prev ? (row.c - prev.c) / prev.c * 100 : 0;
          const line = (lb, v, color) =>
            `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:#9ca3af">${lb}</span><span${color ? ` style="color:${color}"` : ''}>${v}</span></div>`;
          let html = line(row.d, (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%', pct >= 0 ? '#fca5a5' : '#86efac');
          html += line('开', fmtNum(row.o, 2)) + line('高', fmtNum(row.h, 2))
                + line('低', fmtNum(row.l, 2)) + line('收', fmtNum(row.c, 2));
          for (const k of Object.keys(MA)) {
            const v = st.ma[k][di];
            if (v !== null && v !== undefined) html += line(k.toUpperCase(), fmtNum(v, 2), MA[k].color);
          }
          html += line('成交量', fmtVol(row.v));
          return html;
        },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      xAxis: [
        { type: 'category', data: dates, gridIndex: 0, boundaryGap: true,
          axisLine: { lineStyle: { color: P.axisLine } }, axisTick: { show: false },
          axisLabel: { show: false }, splitLine: { show: false } },
        { type: 'category', data: dates, gridIndex: 1, boundaryGap: true,
          axisLine: { lineStyle: { color: P.axisLine } }, axisTick: { show: false },
          axisLabel: { color: P.label, fontSize: 10 }, splitLine: { show: false } },
      ],
      yAxis: [
        { scale: true, gridIndex: 0, position: 'right',
          splitLine: { lineStyle: { color: P.split } },
          axisLabel: { color: P.label, fontSize: 10, formatter: v => fmtNum(v, v >= 1000 ? 0 : 2) } },
        { scale: true, gridIndex: 1, position: 'right', splitNumber: 2,
          splitLine: { show: false },
          axisLabel: { color: P.label, fontSize: 10, formatter: fmtVol } },
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1], start: 0, end: 100, zoomOnMouseWheel: true },
        { type: 'slider', xAxisIndex: [0, 1], start: 0, end: 100, height: 18, bottom: 4,
          borderColor: P.zoomBorder, fillerColor: P.zoomFiller,
          handleStyle: { color: P.zoomHandle }, moveHandleSize: 5,
          textStyle: { color: P.zoomText, fontSize: 10 },
          dataBackground: { lineStyle: { color: P.zoomBgLine }, areaStyle: { color: P.zoomBgArea } },
          selectedDataBackground: { lineStyle: { color: P.zoomSelLine }, areaStyle: { color: P.zoomSelArea } } },
      ],
      series: [
        { name: '日K', type: 'candlestick', xAxisIndex: 0, yAxisIndex: 0, data: candles, barMaxWidth: 22,
          itemStyle: { color: P.candleUp, color0: P.candleDown, borderColor: P.candleUp, borderColor0: P.candleDown } },
        ...maSeries,
        { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: volData, barMaxWidth: 22 },
      ],
    };
  }

  function render(idx) {
    const st = states[idx];
    if (!st) return;
    const bd = buildData(st.idx, st.days);
    if (!bd) {
      const el = document.getElementById(st.elId);
      if (el) el.innerHTML = '<div style="padding:20px;text-align:center;color:#9ca3af">暂无数据：请先运行 scrape.py 或 kline_data.py 生成 kline_data.js</div>';
      return;
    }
    st.rows = bd.data;
    st.ma = bd.ma;
    st.dirty = true;
    updateHeader(st, bd);
    if (ensureChart(st)) {
      st.chart.setOption(makeOption(st, bd), true);
      st.dirty = false;
    }
    // 容器不可见时先记 dirty，等 resizeAll() 时再补建
  }

  function setDays(idx, days) {
    const st = states[idx];
    if (!st) return;
    st.days = days;
    const rangeBox = document.getElementById(st.rangeBoxId);
    if (rangeBox) rangeBox.querySelectorAll('button').forEach(b => b.classList.toggle('active', Number(b.dataset.days) === days));
    render(idx);
  }

  function init(opt) {
    states[opt.idx] = {
      idx: opt.idx, elId: opt.elId, priceId: opt.priceId, chgId: opt.chgId, infoId: opt.infoId || '',
      maIds: opt.maIds, rangeBoxId: opt.rangeBoxId,
      days: opt.defaultDays || DEFAULT_RANGE, chart: null, dirty: false, rows: [], ma: null,
    };
    const st = states[opt.idx];
    const rangeBox = document.getElementById(opt.rangeBoxId);
    if (rangeBox) {
      RANGES.forEach(r => {
        const b = document.createElement('button');
        b.textContent = r.label;
        b.dataset.days = r.days;
        if (r.days === st.days) b.classList.add('active');
        b.addEventListener('click', () => setDays(opt.idx, r.days));
        rangeBox.appendChild(b);
      });
    }
    render(opt.idx);
  }

  // 显示状态切换 / 窗口尺寸变化后调用：重建或重算所有图表
  function resizeAll() {
    for (const idx of Object.keys(states)) {
      const st = states[idx];
      const el = document.getElementById(st.elId);
      if (st.chart) {
        if (el && el.clientWidth > 0) st.chart.resize();
      } else if (el && el.clientWidth > 0 && st.dirty) {
        render(idx);
      }
    }
  }

  window.addEventListener('resize', resizeAll);
  /* 亮暗切换后用新色板整表重画；容器此刻不可见的，render 记 dirty、
     等 resizeAll() 补建——与首屏懒建同一套脾气 */
  window.addEventListener('themechange', function () {
    Object.keys(states).forEach(function (idx) {
      const st = states[idx];
      if (st.chart || st.dirty) render(idx);
    });
  });

  window.KLINE_ECHARTS = { init, render, resizeAll, RANGES, DEFAULT_RANGE };
})();
