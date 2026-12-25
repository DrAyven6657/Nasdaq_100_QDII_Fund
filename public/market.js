(() => {
  'use strict';
  const proxy = 'https://yingman.chitong-indextracking.xyz/';
  const apQuote = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol' +
    '?requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&symbols=.N225%7C.KS11%7C.TWII';
  const markets = {
    us: ['America/New_York', [[570, 960]]],
    cn: ['Asia/Shanghai', [[570, 690], [780, 900]]],
    hk: ['Asia/Hong_Kong', [[570, 720], [780, 960]]],
    tw: ['Asia/Taipei', [[540, 810]]],
    kr: ['Asia/Seoul', [[540, 930]]],
    jp: ['Asia/Tokyo', [[540, 690], [750, 930]]]
  };
  const cards = [
    ['ndx', '纳指100', 'us', 'gb_ndx'], ['spx', '标普500', 'us', 'gb_inx'], ['dji', '道琼斯', 'us', 'gb_dji'],
    ['qqq', 'QQQ', 'us', 'gb_qqq'], ['voo', 'VOO', 'us', 'gb_voo'], ['dia', 'DIA', 'us', 'gb_dia'],
    ['sh', '上证指数', 'cn', 'sh000001', '1.000001'], ['cyb', '创业板指', 'cn', 'sz399006', '0.399006'],
    ['hs', '恒生科技', 'hk', 'rt_hkHSTECH', '124.HSTECH'], ['dv', '南方红利低波50', 'cn', 'sh515450', '1.515450'],
    ['twii', '台湾加权', 'tw', '.TWII'], ['ks11', '韩国综合', 'kr', '.KS11'], ['n225', '日经225', 'jp', '.N225']
  ].map(([id, name, market, code, secid]) => {
    const [tz, blocks] = markets[market];
    const price = document.getElementById('price-' + id), change = document.getElementById('change-' + id);
    const head = price.parentElement.querySelector('.quote-name');
    const badge = head.querySelector('.rt-badge') || head.appendChild(document.createElement('span'));
    const svg = price.parentElement.nextElementSibling?.querySelector('svg.spark');
    if (svg) svg.id = 'spark-' + id;
    const us = market === 'us', ap = code.startsWith('.');
    const city = us ? '美东' : change.querySelector('.rt-city') && price.closest('.quote-card').dataset.city;
    const clock = city && document.createElement('span');
    if (clock) clock.className = us ? 'rt-ny' : 'rt-city';
    return { id, name, market, code, secid, tz, blocks, price, change, badge, svg, us, ap, city, clock,
      symbol: ap ? code : us && svg ? name : '', start: blocks[0][0], end: blocks.at(-1)[1],
      length: blocks.reduce((n, [a, b]) => n + b - a, 0) };
  });

  const formats = new Map();
  function local(tz, ms = Date.now()) {
    if (!formats.has(tz)) formats.set(tz, new Intl.DateTimeFormat('sv-SE', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
    }));
    return formats.get(tz).format(ms).replace(' ', 'T');
  }
  const minute = stamp => +stamp.slice(11, 13) * 60 + +stamp.slice(14, 16);
  const number = raw => raw == null || raw === '' ? NaN : Number(String(raw).replace(/,/g, '').replace(/%$/, ''));
  const positive = value => Number.isFinite(value) && value > 0;
  const validDay = day => /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
  function slot(m, t) {
    let elapsed = 0;
    for (const [a, b] of m.blocks) {
      if (t >= a && t <= b) return elapsed + t - a;
      elapsed += b - a;
    }
    return -1;
  }
  function session(m) {
    const now = local(m.tz), day = now.slice(0, 10), t = minute(now);
    const date = new Date(day), wd = date.getUTCDay(), weekday = wd > 0 && wd < 6;
    const today = weekday && t >= m.start;
    if (!today) {
      do { date.setUTCDate(date.getUTCDate() - 1); } while ([0, 6].includes(date.getUTCDay()));
    }
    const target = date.toISOString().slice(0, 10);
    const open = weekday && m.blocks.some(([a, b]) => t >= a && t < b);
    const lunch = today && !open && t < m.end;
    const expected = open ? t : lunch ? m.blocks[0][1] : m.end;
    let phase = open ? '实时' : lunch ? '午休' : '收盘';
    if (m.us && m.svg && !open) {
      if (weekday && t < 570) phase = t < 240 ? '夜盘' : '盘前';
      else if (weekday && t < 1200) phase = '盘后';
      else if (wd <= 4 && t >= 1200) phase = '夜盘';
    }
    const active = !['收盘', '午休'].includes(phase);
    return { now, day, target, t, today, open, lunch, phase, active, expected,
      key: target + ':' + (open ? 'open' : lunch ? 'lunch' : 'closed') };
  }

  function draw(m, line, ref) {
    const svg = m.svg, points = line.pts;
    const W = 120, H = 40, P = 3;
    const x = i => (P + slot(m, line.times[i]) / m.length * (W - 2 * P)).toFixed(2);
    const lo = Math.min(...points, ref ?? Infinity), hi = Math.max(...points, ref ?? -Infinity);
    const y = v => (hi === lo ? H / 2 : H - P - (v - lo) * (H - 2 * P) / (hi - lo)).toFixed(2);
    const last = points.length - 1;
    const color = ref == null ? '#64748b' : points[last] >= ref ? '#dc2626' : '#16a34a';
    const gid = 'sg-' + svg.id;
    let path = '', area = '', start = 0;
    for (let i = 0; i <= last; i++) {
      const gap = i && slot(m, line.times[i]) - slot(m, line.times[i - 1]) > 1;
      if (gap) {
        area += ` L${x(i - 1)},37 L${x(start)},37 Z`;
        start = i;
      }
      const cmd = `${i === start ? 'M' : 'L'}${x(i)},${y(points[i])}`;
      path += cmd;
      area += cmd;
    }
    area += ` L${x(last)},37 L${x(start)},37 Z`;
    const rect = svg.getBoundingClientRect();
    svg.innerHTML = `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="${color}" stop-opacity=".26"/><stop offset="1" stop-color="${color}" stop-opacity=".03"/></linearGradient></defs>` +
      `<path d="${area}" fill="url(#${gid})"/>` +
      (ref == null ? '' : `<path d="M3,${y(ref)} L117,${y(ref)}" stroke="#9aa4b2" stroke-width=".8" stroke-dasharray="3,2.4" fill="none" vector-effect="non-scaling-stroke"/>`) +
      `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` +
      `<ellipse cx="${x(last)}" cy="${y(points[last])}" rx="${(2 * W / (rect.width || W)).toFixed(2)}" ry="${(2 * H / (rect.height || H)).toFixed(2)}" fill="${color}"/>`;
    svg.dataset.day = line.day;
    svg.dataset.count = points.length;
    svg.dataset.last = points[last];
    svg.dataset.tail = line.times[last];
  }

  function normalize(m, rows, pre, source, s) {
    const values = new Map();
    for (const [day, t, v] of rows) {
      if (day !== s.target || !Number.isInteger(t) || slot(m, t) < 0 || !positive(v)) continue;
      if (s.today && t > s.t) continue;
      values.set(t, v);
    }
    const times = [...values.keys()].sort((a, b) => a - b);
    if (times.length < 2) return null;
    const tail = times.at(-1);
    if (s.open && slot(m, s.expected) - slot(m, tail) > (m.ap ? 30 : 10)) return null;
    const delayed = m.ap && s.today && s.t - s.expected <= 35 && tail >= s.expected - 30;
    if (!s.open && ((!delayed && tail < s.expected) || times[0] > m.start + 1 || times.length < slot(m, tail) * 0.95)) return null;
    return { day: s.target, source, times, pts: times.map(t => values.get(t)), pre: positive(pre) ? pre : null };
  }

  function parseChina(m, data, s) {
    const code = m.code.replace(/^rt_/, ''), node = data?.[code];
    const rows = [];
    if (node) {
      const day = String(node.data?.date).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
      const raw = node.data?.data;
      for (const row of typeof raw === 'string' ? raw.split(';') : raw || []) {
        const [time, price] = String(row).trim().split(/\s+/);
        if (/^\d{1,2}[0-5]\d$/.test(time)) rows.push([day, +time.slice(0, -2) * 60 + +time.slice(-2), number(price)]);
      }
      return normalize(m, rows, number(node.qt?.[code]?.[4]), '腾讯', s);
    }
    for (const row of data?.trends || []) {
      const [stamp, price] = row.split(',');
      if (/^\d{4}-\d\d-\d\d[ T]\d\d:[0-5]\d/.test(stamp)) rows.push([stamp.slice(0, 10), minute(stamp), number(price)]);
    }
    return normalize(m, rows, number(data?.preClose || data?.prePrice), '东财', s);
  }

  function parseBars(m, bars, s) {
    const rows = [];
    for (const b of bars || []) {
      const ms = Number(b.tradeTimeinMills);
      if (!positive(ms) || ms > Date.now() + 60000) continue;
      const stamp = local(m.tz, ms), day = stamp.slice(0, 10), t = minute(stamp);
      if (day === s.target && t >= m.start && positive(number(b.close))) rows.push([day, t, number(b.close), number(b.open)]);
    }
    rows.sort((a, b) => a[1] - b[1]);
    const q = m.quote?.asof?.slice(0, 10) === s.target ? m.quote : null;
    if (['tw', 'kr'].includes(m.market) && rows[0]?.[1] === 560 && positive(q?.open) && rows[0][3] === q.open) {
      for (const row of rows) row[1] -= 20;
    }
    if (m.ap && q && minute(q.asof) >= m.end && !s.open && !s.lunch) rows.push([s.target, m.end, q.price]);
    return normalize(m, rows, null, 'CNBC', s);
  }

  const blocked = new Map();
  const visible = () => !document.hidden && document.body.dataset.sec === 'monitor' && navigator.onLine;
  async function request(url, text = false) {
    const host = new URL(url).host;
    if (!visible() || blocked.get(host) > Date.now()) throw Error('暂停请求');
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const response = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if ([403,429].includes(response.status)) {
        const wait = Number(response.headers.get('Retry-After'));
        blocked.set(host, Date.now() + Math.max(900, wait || 0)*1000);
      }
      if (!response.ok) throw Object.assign(Error(String(response.status)),{status:response.status});
      return await (text ? response.text() : response.json());
    } finally { clearTimeout(timer); }
  }

  function candidates(m) {
    if (m.symbol) {
      const end = Math.floor(Date.now() / 1000), query = '?symbol=' + encodeURIComponent(m.symbol);
      const start = end - (m.us ? 36 : 20) * 3600;
      return [proxy + 'apchart' + query, `https://ts-api.cnbc.com/harmony/app/charts/unix/${start}/${end}.json${query}`];
    }
    const code=m.code.replace(/^rt_/, '');
    return ['https://web.ifzq.gtimg.cn/appstock/app/minute/query?code='+code, proxy + 'tminute?code=' + code, proxy + 'trends?secid=' + m.secid,
      'https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=' + m.secid + '&fields1=f1,f2,f3,f7,f8&fields2=f51,f53,f56,f58&ndays=1&iscr=0'];
  }

  function parseQuote(m, raw) {
    if (m.ap) {
      return { asof: String(raw.last_time || '').slice(0, 16), source: 'CNBC', open: number(raw.open),
        price: number(raw.last), change: number(raw.change), pct: number(raw.change_pct) };
    }
    const f = raw.split(',');
    if (m.us) {
      const ms = Date.parse(f[3]?.replace(' ', 'T') + '+08:00');
      return { asof: Number.isFinite(ms) ? local(m.tz, ms) : '', source: '新浪',
        price: number(f[1]), change: number(f[4]), pct: number(f[2]) };
    }
    const hk = m.market === 'hk';
    const stamp = (hk ? f[17] + 'T' + f[18] : f[30] + 'T' + f[31]).replace(/\//g, '-');
    const price = number(f[hk ? 6 : 3]), prev = number(f[hk ? 3 : 2]);
    if (!positive(prev) || !positive(number(f[hk ? 2 : 1]))) return null;
    return { asof: stamp.slice(0, 16), source: '新浪', price, change: price - prev, pct: (price - prev) / prev * 100 };
  }

  function acceptQuote(m, q, cached = false) {
    if (!positive(q?.price) || !Number.isFinite(q.change) || !Number.isFinite(q.pct)) return false;
    const stamp = q.asof || '';
    if (!stamp && !cached) return false;
    if (stamp && (!validDay(stamp.slice(0, 10)) || !/T([01]\d|2[0-3]):[0-5]\d$/.test(stamp) || stamp > local(m.tz))) return false;
    if (m.quote && ((m.quote.asof || '') > stamp || (cached && !m.quote.cached))) return false;
    m.quote = { ...q, asof: stamp, cached };
    if (!cached) m.failed = false;
    const digits = m.id === 'dv' ? 3 : 2;
    const signed = (v, n) => (v > 0 ? '+' : '') + v.toFixed(n);
    m.price.className = 'quote-price';
    m.price.textContent = q.price.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    if (m.id === 'dv' || (m.us && m.svg)) {
      const cur = m.price.appendChild(document.createElement('i'));
      cur.className = 'cur';
      cur.textContent = m.us ? '$' : '￥';
    }
    m.change.textContent = signed(q.change, digits) + '　' + signed(q.pct, 2) + '%';
    m.change.className = 'quote-change ' + (q.change > 0 ? 'up' : q.change < 0 ? 'down' : 'flat');
    if (m.clock) m.change.appendChild(m.clock);
    return true;
  }

  function status(m, s) {
    const q = m.quote, day = q?.asof.slice(0, 10);
    let label = s.phase;
    if (!q) {
      label = '暂无';
      m.price.textContent = '暂无数据';
    } else if (q.cached || m.failed || !day || day < s.target) label = '缓存';
    else if (s.active && (day !== s.day || s.t - minute(q.asof) > 3)) label = '延迟';
    else if (!s.active && day === s.target && minute(q.asof) < s.expected) label = '延迟';
    m.badge.textContent = label;
    m.badge.className = 'rt-badge ' + (label === '实时' ? 'open' : ['盘后', '夜盘', '盘前'].includes(label) ? 'ext' : 'closed');
    if (m.clock) m.clock.textContent = m.city + ' ' + s.now.slice(11);
    m.badge.title = `市场：${s.phase} · ${q?.source || '行情'} ${q?.asof.replace('T', ' ') || '无时间戳'}（当地时间）`;
    m.price.title = m.badge.title;
  }

  function renderLine(m, s) {
    if (!m.svg) return;
    const box = m.svg.parentElement;
    const hint = box.querySelector('.spark-hint') || box.appendChild(document.createElement('div'));
    hint.className = 'spark-hint';
    box.classList.remove('legacy-axis');
    if ((!m.line || m.line.day !== s.target) && !s.open && !s.lunch && m.history && m.history.day < s.target) {
      const line=m.history;
      hint.style.display='none';
      draw(m,line,line.pre);
      const note=box.querySelector('.line-note') || box.appendChild(document.createElement('span'));
      note.className='line-note';
      note.textContent=line.day+' 历史';
      box.title=line.source+' · '+line.day+' 历史分时，非今日行情';
      return;
    }
    // 旧文件没有交易日期或分钟戳，只在休市期间按采样序号预览，不伪造分钟时间。
    if ((!m.line || m.line.day !== s.target) && !s.open && !s.lunch && m.legacy) {
      box.classList.add('legacy-axis');
      const pts = m.legacy, low = Math.min(...pts), span = Math.max(...pts) - low;
      const points = pts.map((v,i) => (3 + 114*i/(pts.length-1)).toFixed(2)+','+
        (span ? 37 - 34*(v-low)/span : 20).toFixed(2)).join(' ');
      m.svg.innerHTML = '<polyline points="'+points+'" fill="none" stroke="#8795a9" stroke-width="1.5" vector-effect="non-scaling-stroke"/>';
      box.title = '历史缓存缺交易日和分钟戳，按样本顺序展示，不代表今日分时';
      hint.style.display = 'none';
      const note = box.querySelector('.line-note') || box.appendChild(document.createElement('span'));
      note.className='line-note';
      note.textContent='旧缓存 · 日期未知';
      return;
    }
    if (!m.line || m.line.day !== s.target) {
      m.line = null;
      m.svg.replaceChildren();
      box.querySelector('.line-note')?.remove();
      for (const key of ['day', 'count', 'last', 'tail']) delete m.svg.dataset[key];
      box.title = '';
      hint.textContent = s.open && s.t === m.start ? '等待开盘分时' : '暂无分时';
      hint.style.display = 'flex';
      return;
    }
    hint.style.display = 'none';
    const line = m.line, q = m.quote;
    let ref = line.pre;
    const t = q?.asof ? minute(q.asof) : -1;
    const sameDay = q?.asof.slice(0, 10) === line.day;
    const regular = sameDay && t >= m.start && (!m.us || t < m.end);
    if (regular && !ref && positive(q.price - q.change)) ref = q.price - q.change;
    if (ref) line.pre = ref;
    let shown = line;
    const last = line.times.at(-1), time = Math.min(t, m.end);
    // 快照只追加到实际报价分钟；不改写更早的柱，也不把盘外价塞进常规分时。
    if (regular && !q.cached && time >= last && slot(m, time) >= 0 &&
        (!ref || Math.abs((q.price - q.change) / ref - 1) <= 0.004)) {
      const n = line.pts.length - (last === time ? 1 : 0);
      const swing = Math.max(...line.pts) - Math.min(...line.pts);
      const confirmed = !m.us && time === m.end && !s.open;
      if (confirmed || Math.abs(q.price - line.pts.at(-1)) <= Math.max(swing * 0.35, q.price * 0.002)) {
        shown = { ...line, times: [...line.times.slice(0, n), time], pts: [...line.pts.slice(0, n), q.price] };
      }
    }
    const tail = shown.times.at(-1);
    const stale = slot(m, s.expected) - slot(m, tail) > 3;
    const hhmm = String(Math.floor(tail / 60)).padStart(2, '0') + ':' + String(tail % 60).padStart(2, '0');
    box.title = `${m.us ? '常规时段 · ' : ''}${line.source} ${line.day} ${hhmm}（当地时间）` +
      (line.cached ? ' · 缓存' : stale ? ' · 分时延迟' : '') + (ref == null ? ' · 暂无可靠昨收' : '');
    const text = line.cached ? '分时缓存' : stale ? '分时延迟' : '';
    let note = box.querySelector('.line-note');
    if (!text) {
      note?.remove();
    } else {
      if (!note) {
        note = document.createElement('span');
        note.className = 'line-note';
        box.prepend(note);
      }
      note.textContent = text;
    }
    draw(m, shown, ref);
  }

  function seed() {
    const data = window.FUND_DATA || {};
    for (const m of cards) {
      const s = session(m), saved = data.index_minutes?.[m.name];
      if (!saved?.day && saved?.pts?.length>1 && saved.pts.every(positive)) m.legacy=saved.pts;
      acceptQuote(m, data.index_quotes?.[m.name], true);
      if (m.svg && validDay(saved?.day) && saved.day<=s.target &&
          Array.isArray(saved.times) && saved.times.length === saved.pts?.length) {
        const rows = saved.times.map((t, i) => [saved.day, t, saved.pts[i]]);
        const line = normalize(m, rows, saved.pre, saved.source, {
          target:saved.day, today:false, open:false, expected:m.end
        });
        if (line) {
          m.history={...line,cached:true,official:saved.official};
          if(!m.line && !s.open && !s.lunch && line.day===s.target) m.line=m.history;
        }
      }
      status(m, s);
      renderLine(m, s);
    }
  }

  async function confirmClose(m, line) {
    const end = Math.floor(Date.now() / 1000);
    const url = `https://ts-api.cnbc.com/harmony/app/charts/unix/${end - 360 * 86400}/${end}.json?symbol=${m.symbol}`;
    try {
      const daily = (await request(url)).barData.priceBars;
      const closes = new Map();
      for (const bar of daily) {
        const stamp = String(bar.tradeTime);
        if (/^\d{8}000000$/.test(stamp) && positive(number(bar.close))) closes.set(stamp.slice(0, 8), number(bar.close));
      }
      const day = line.day.replace(/-/g, '');
      if (m.line !== line || !closes.has(day) || session(m).target !== line.day) return;
      line.pts[line.pts.length - 1] = closes.get(day);
      const prev = [...closes.keys()].filter(d => d < day).sort().at(-1);
      line.pre = closes.get(prev) || line.pre;
      line.official = true;
      renderLine(m, session(m));
    } catch { /* 没有同日日线时保留分钟行情，不借用盘外涨跌基准 */ }
  }

  async function pullLine(m, s) {
    const serial = ++m.serial;
    let gotTencent=false;
    for (const url of candidates(m)) {
      if(gotTencent && url.startsWith(proxy+'tminute')) continue;
      try {
        const json = await request(url);
        if(url.startsWith('https://web.ifzq.gtimg.cn/') && json?.data?.[m.code.replace(/^rt_/, '')]?.data) gotTencent=true;
        const current = session(m);
        if (serial !== m.serial || current.key !== s.key) return;
        const line = m.symbol ? parseBars(m, json.barData?.priceBars, current) : parseChina(m, json.data, current);
        if (!line || (m.line?.day === line.day && line.times.at(-1) < m.line.times.at(-1))) continue;
        if (!line.pre && m.line?.day === line.day) line.pre = m.line.pre;
        if (m.us && m.line?.day === line.day && m.line.official) {
          line.pts[line.pts.length - 1] = m.line.pts.at(-1);
          line.official = true;
        }
        m.line = line;
        if (line.times.at(-1)===m.end && line.times.length>=m.length*.95) m.history=line;
        m.legacy = null;
        renderLine(m, current);
        if (m.us && !current.open && !line.official) confirmClose(m, line);
        return;
      } catch (err) {
        if ([403,429].includes(err.status) || blocked.get(new URL(url).host)>Date.now()) break;
      }
    }
    if (serial === m.serial) renderLine(m, session(m));
  }

  async function pullQuotes(group) {
    const ap = group[0].ap;
    const pending = new Set(group);
    for (const url of ap ? [proxy + 'apquote', apQuote] : [proxy]) {
      try {
        const data = await request(url, !ap);
        for (const m of pending) {
          const raw = ap ? data.FormattedQuoteResult?.FormattedQuote?.find(q => q.symbol === m.code)
            : data.match(new RegExp('hq_str_' + m.code + '="([^"]*)"'))?.[1];
          if (raw && acceptQuote(m, parseQuote(m, raw))) pending.delete(m);
        }
        if (!pending.size) break;
      } catch (err) { if ([403,429].includes(err.status)) break; }
    }
    for (const m of group) {
      m.failed = pending.has(m);
      const s = session(m);
      status(m, s);
      renderLine(m, s);
    }
  }

  // 阶段切换独立于常规轮询：午休与收盘各有一轮补拉，延迟市场允许等候半小时。
  const groups = [false, true].map(ap => ({ cards: cards.filter(m => m.ap === ap), failures: 0, next: 0 }));
  function tick(force = false) {
    if (!visible()) return;
    const now = Date.now();
    for (const group of groups) {
      const due = [], lines = [];
      if (group.busy && !force) continue;
      for (const m of group.cards) {
        const s = session(m), changed = m.key !== s.key;
        if (changed || force) {
          m.serial = (m.serial || 0) + 1;
          m.key = s.key;
          m.nextLine = m.nextClose = m.attempts = 0;
          renderLine(m, s);
        }
        status(m, s);
        const settling = !s.open && s.today && s.t - s.expected <= 35;
        const incomplete = !m.quote || m.failed || m.quote.cached || m.quote.asof.slice(0, 10) < s.target ||
          (m.quote.asof.slice(0, 10) === s.target && minute(m.quote.asof) < s.expected);
        const retry = now >= m.nextClose && (settling || m.attempts < 3);
        if (changed || force || (s.active && now >= group.next) || (retry && incomplete)) due.push(m);
        if (m.us && m.svg && !s.open && retry && !changed && !force && m.line?.times.at(-1) === m.end && !m.line.official) {
          confirmClose(m, m.line);
        }
        if (m.svg && (changed || force || (s.open && now >= m.nextLine) ||
            (!s.open && retry && (!m.line || m.line.cached || m.line.times.at(-1) < s.expected)))) {
          lines.push([m, s]);
          const opening = s.open && !m.line && s.t - m.start < 2;
          m.nextLine = now + (opening ? 30000 : m.ap ? 60000 : 120000);
        }
        if (retry || changed || force) {
          m.nextClose = now + 60000;
          m.attempts++;
        }
      }
      if (due.length && !group.busy) {
        group.busy = pullQuotes(due).finally(() => {
          group.failures = due.every(m => m.failed) ? group.failures + 1 : 0;
          group.next = Date.now() + (group.failures >= 3 ? 30000 : 5000);
          group.busy = null;
        });
      }
      for (const [m, s] of lines) {
        const run = () => { if (session(m).key === s.key) return pullLine(m, s); };
        if (m.ap && group.busy) group.busy.then(run);
        else run();
      }
    }
  }
  window.addEventListener('market-cache-ready', seed);
  window.addEventListener('online', () => tick(true));
  document.addEventListener('visibilitychange', () => tick());
  new MutationObserver(() => tick()).observe(document.body,{attributes:true,attributeFilter:['data-sec']});
  const resize = new ResizeObserver(entries => {
    for (const entry of entries) {
      const m = cards.find(card => card.svg === entry.target);
      if (m?.line && entry.contentRect.width) renderLine(m, session(m));
    }
  });
  for (const m of cards) if (m.svg) resize.observe(m.svg);
  seed();
  tick();
  setInterval(tick, 5000);
})();
