(() => {
  const byId = id => document.getElementById(id);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const paths = {
    home:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    monitor:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18',
    etf:'M3 4h18v16H3zM3 9h18M8 9v11M11 16l3-3 2 2 3-4',
    fund:'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
    holdings:'M10 3a9 9 0 1 0 11 11H10zM14 2v8h8a9 9 0 0 0-8-8',
    kline:'M5 5v4m0 7v4M3 9h4v7H3zM12 2v3m0 8v4M10 5h4v8h-4zM19 7v4m0 7v4M17 11h4v7h-4z',
    dca:'M3 3v18h18M7 15l5-6 3 3 6-7m-5 0h5v5',
    buy:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0m5 0 3 3 5-6',
    pause:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0m7-3v6m4-6v6',
    limit:'M4 6h16v14H4zM4 6l13-3v3m3 5h-6v4h6'
  };
  const icon = key => '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+paths[key]+'"/></svg>';
  document.querySelectorAll('.side-item').forEach(b => b.querySelector('.ic').innerHTML = icon(b.dataset.sec));
  document.querySelector('.brand').onclick = () => document.body.classList.remove('side-open');
  const filter = byId('availability');
  filter.addEventListener('change', render);
  function showFunds(mode, index='all') {
    filter.value = mode;
    document.querySelector(`[data-filter="idx"][data-val="${index}"]`).click();
    location.hash = 'fund';
  }
  byId('viewFunds').onclick = () => showFunds('all');
  function roll(el, value, decimals=0) {
    const start = performance.now();
    function tick(now) {
      const t = reduced.matches ? 1 : Math.min(1, Math.max(0,now-start)/650);
      el.textContent = (value*(1-(1-t)**3)).toFixed(decimals);
      if(t<1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
  byId('allBuy').onclick = () => showFunds('buy');
  function dailyLimit(f) {
    const amount = limitToNum(f.otc_limit);
    return fundState(f)==='limit' && amount>0 ? amount : null;
  }
  function quotaCard(buy,index) {
    const funds=buy.filter(f=>f.index===index);
    const amounts=funds.map(dailyLimit).filter(n=>n!=null);
    const total=amounts.reduce((sum,n)=>sum+n,0);
    const partial=amounts.length<funds.length;
    const caption=partial ? amounts.length+' / '+funds.length+' 只限额已知' : funds.length+' 只可申购';
    return ['limit',index+(partial?' 已知额度':' 日额度'),partial&&!amounts.length?null:total,'元',caption,'buy',index];
  }
  function quotaList(buy) {
    const list=byId('quotaList');
    list.replaceChildren();
    if(!buy.length) { list.textContent='暂无可申购基金'; return; }
    const max=Math.max(1,...buy.map(dailyLimit));
    const ordered=[...buy].sort((a,b)=>dailyLimit(b)-dailyLimit(a));
    for(const f of ordered) {
      const amount=dailyLimit(f);
      const row=document.createElement('div');
      row.className='quota-line';
      row.innerHTML='<span></span><b></b><code></code><i></i><strong></strong>';
      row.querySelector('span').textContent=f.index;
      row.querySelector('b').textContent=f.company;
      row.title=f.name;
      row.querySelector('code').textContent=f.code;
      row.querySelector('i').style.setProperty('--amount',(100*amount/max)+'%');
      row.querySelector('strong').textContent=amount!=null?amount+' 元':fundState(f)==='open'?'开放申购':'未公布';
      list.append(row);
    }
  }
  function summary() {
    const {funds,updated} = window.FUND_DATA || {};
    if (!funds) return;
    const count = key => funds.filter(f => fundState(f)===key).length;
    const buy = funds.filter(isBuyable);
    const limits = new Map();
    buy.forEach(f=>{
      const n = limitToNum(f.otc_limit);
      if(n>0 && fundState(f)==='limit') limits.set(n,(limits.get(n)||0)+1);
    });
    const levels = [...limits.keys()].sort((a,b)=>a-b);
    byId('stamp').textContent = updated || '—';
    byId('sourceNote').textContent = '天天基金渠道 · 基金数据更新于 '+(updated || '—')+' · QDII 净值滞后 T+1/T+2';
    const total = funds.length;
    const cards = [
      ['fund','监测基金',total,'只','覆盖 '+new Set(funds.map(f=>f.index)).size+' 个指数','all'],
      ['buy','可申购',buy.length,'只','其中 '+count('limit')+' 只限额申购','buy'],
      ['pause','暂停申购',count('pause'),'只','占比 '+(100*count('pause')/(total||1)).toFixed(1)+'%','pause'],
      quotaCard(buy,'纳指100'), quotaCard(buy,'标普500')
    ];
    quotaList(buy);
    byId('kpis').replaceChildren();
    cards.forEach(([key,label,num,unit,note,mode,index])=>{
      const b = document.createElement('button');
      b.className='sheet metric metric-'+key;
      b.innerHTML='<i>'+icon(key)+'</i>'+label+'<div><strong>—</strong> '+unit+'</div><small>'+note+'</small>';
      if(index) {
        b.title=index==='纳指100'?'仅纳指100，不含纳指科技':'仅标普500，不含等权指数';
        b.querySelector('small').textContent=note+(index==='纳指100'?' · 不含科技':' · 不含等权');
      }
      b.onclick=()=>showFunds(mode,index);
      byId('kpis').append(b);
      if(num!=null) roll(b.querySelector('strong'),num,Number.isInteger(num)?0:2);
    });
    const byIndex = [...new Set(buy.map(f=>f.index))].map(name=>name+' '+buy.filter(f=>f.index===name).length+' 只').join('　·　');
    const quotas = levels.map(n=>n+' 元 × '+limits.get(n)+' 只').join('　·　');
    byId('digest').innerHTML = '<button data-mode="buy">可申购基金<b>'+(byIndex||'暂无可申购基金')+'</b></button>'+
      '<button data-mode="limit">单日限额<b>'+(quotas||'暂无明确限额')+'</b></button>'+
      '<a href="#monitor">市场情绪<b id="emotion">等待行情</b></a>';
    const colors = ['#12b8a0','#6089fc','#f3a656','#99a7bb'];
    const modes = ['limit','open','pause','other'];
    let start = 0;
    const stops = [], lines = [];
    modes.forEach((m,i)=>{
      const n=count(m);
      if(!n && i===3) return;
      const end = start+360*n/(total||1);
      stops.push(colors[i]+' '+start+'deg '+end+'deg');
      start=end;
      lines.push('<button data-mode="'+(m==='other'?'all':m)+'"><i style="background:'+colors[i]+'"></i>'+['限额申购','开放申购','暂停申购','其他'][i]+'<b>'+n+' 只</b></button>');
    });
    byId('mix').innerHTML='<div class="ring" style="background:conic-gradient('+stops.join(',')+')"><span>'+total+'<small>只基金</small></span></div><div>'+lines.join('')+'</div>';
    document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>showFunds(b.dataset.mode));
    gauge();
  }

  // VIX 表盘按指数点位标尺绘制，百分位另按日线样本计算。
  const point = (v,r) => [130-r*Math.cos(v*Math.PI/60),128-r*Math.sin(v*Math.PI/60)];
  const stops = [0,15,20,30,45,60];
  const palette = ['#12ba9a','#80cc86','#f5c352','#fb914e','#ec606d'];
  let arc = '';
  stops.forEach((n,i)=>{
    const [x,y]=point(n,87);
    arc+='<text x="'+x+'" y="'+(y+4)+'" fill="var(--muted)" text-anchor="middle" font-size="11">'+n+'</text>';
    if(i<5) arc+='<path d="M'+point(n+.22,110)+' A110 110 0 0 1 '+point(stops[i+1]-.22,110)+'" fill="none" stroke="'+palette[i]+'" stroke-width="15"/>';
  });
  byId('arc').innerHTML=arc+'<circle id="marker" cx="20" cy="128" r="8" fill="var(--strong)" stroke="var(--card)" stroke-width="4"/>';
  let previous;
  function gauge(){
    if(!window.compassVix) return;
    const {q,closes,band}=window.compassVix;
    const value=Number(q.last);
    if(previous!==value) {
      if(previous==null) roll(byId('vol'),value,2);
      else byId('vol').textContent=value.toFixed(2);
      previous=value;
    }
    byId('marker').style.transform='rotate('+Math.min(180,value*3)+'deg)';
    byId('band').textContent=band;
    byId('band').style.color=palette[stops.slice(1,5).filter(s=>value>=s).length];
    const pct=closes.length>=30 ? (100*closes.filter(v=>v<value).length/closes.length).toFixed(1)+'%' : '—';
    byId('rank').textContent=pct;
    byId('vdate').textContent=(q.baked?'历史收盘':'行情报价')+' · '+(q.day||'')+' · 美东';
    byId('rank').title='最近 '+closes.length+' 个交易日中，VIX 低于当前值的比例';
    if(byId('emotion')) byId('emotion').textContent='VIX '+value.toFixed(2)+' · '+band+'　历史百分位 '+pct;
  }
  window.addEventListener('vixchange',gauge);
  window.addEventListener('market-cache-ready',summary);
  summary();

  let chart, days=63;
  const select=byId('benchmark'), plot=byId('historyPlot');
  function draw(){
    if(!window.KLINE_DATA || !window.echarts || (!plot.clientWidth && !chart)) return;
    if(!select.options.length){
      for(const name of ['纳指100','标普500','道琼斯','上证指数','创业板指','恒生科技','红利低波50']){
        if(window.KLINE_DATA[name]?.length) select.add(new Option(name==='纳指100'?'纳斯达克100':name,name));
      }
    }
    const rows=window.KLINE_DATA[select.value]?.slice(-days-1);
    if(!rows?.length) return;
    const last=rows.at(-1), delta=100*(last[2]/rows[0][2]-1);
    byId('closeVal').textContent=last[2].toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
    byId('move').textContent=(delta>=0?'+':'')+delta.toFixed(2)+'%';
    byId('move').style.color=delta>=0?'var(--up)':'var(--down)';
    byId('asof').textContent=last[0]+' 收盘';
    chart ||= echarts.init(plot);
    const style=getComputedStyle(document.documentElement);
    const color=style.getPropertyValue('--ink').trim();
    chart.setOption({
      animationDuration:reduced.matches?0:850,
      grid:{left:6,right:14,top:18,bottom:4,containLabel:true},
      tooltip:{trigger:'axis',confine:true,backgroundColor:style.getPropertyValue('--card'),textStyle:{color:style.getPropertyValue('--text')}},
      xAxis:{type:'category',boundaryGap:false,data:rows.map(r=>r[0]),axisTick:{show:false},axisLine:{show:false},
        axisLabel:{color:style.getPropertyValue('--muted'),formatter:v=>v.slice(5),hideOverlap:true,margin:14}},
      yAxis:{type:'value',scale:true,splitNumber:4,axisLabel:{color:style.getPropertyValue('--muted')},
        splitLine:{lineStyle:{color:style.getPropertyValue('--border'),type:'dashed'}}},
      series:[{type:'line',name:select.value,data:rows.map(r=>r[2]),showSymbol:false,symbol:'circle',symbolSize:8,color,
        lineStyle:{width:2.4},areaStyle:{color:new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:color+'66'},{offset:1,color:color+'02'}])}}]
    },true);
  }
  document.querySelectorAll('[data-days]').forEach(b=>b.onclick=()=>{
    document.querySelector('.ranges .chosen').classList.remove('chosen');
    b.classList.add('chosen');
    days=Number(b.dataset.days);
    draw();
  });
  select.onchange=draw;
  window.addEventListener('themechange',draw);
  // 左侧使用本地最近 20 个交易日收盘价，涨跌幅只比较最后两个交易日。
  function watchlist() {
    const panel=byId('watch');
    panel.innerHTML='<div>指数收盘 <small>单日涨跌</small></div>';
    for (const key of ['纳指100','标普500','上证指数','恒生科技']) {
      const rows=window.KLINE_DATA?.[key]?.slice(-20);
      if(!rows || rows.length<2) continue;
      const prices=rows.map(r=>r[2]), low=Math.min(...prices);
      const span=Math.max(...prices)-low;
      const points=prices.map((v,i)=>[1+64*i/(prices.length-1),span?23-20*(v-low)/span:13].join(',')).join(' ');
      const change=100*(prices.at(-1)/prices.at(-2)-1);
      const button=document.createElement('button');
      button.style.setProperty('--trend',change>0?'var(--up)':change<0?'var(--down)':'var(--muted)');
      button.innerHTML='<span>'+key+'</span><b>'+(change>0?'+':'')+change.toFixed(2)+'%</b>'+
        '<small>'+rows.at(-1)[0].slice(5)+'</small><svg aria-hidden="true" viewBox="0 0 66 26"><polyline stroke="currentColor" stroke-width="1.6" fill="none" points="'+points+'"/></svg>';
      button.title=rows.at(-1)[0]+' 收盘 '+prices.at(-1)+' · 查看近一个月走势';
      button.onclick=()=>{
        document.body.classList.remove('side-open');
        document.querySelector('.side-item[data-sec=home]').click();
        requestAnimationFrame(()=>{
          draw();
          select.value=key;
          document.querySelector('[data-days="21"]').click();
          byId('benchmark').scrollIntoView({block:'center',behavior:reduced.matches?'instant':'smooth'});
        });
      };
      panel.append(button);
    }
    panel.hidden=panel.children.length<2;
  }
  window.addEventListener('klinedata-ready',watchlist);
  watchlist();
  window.addEventListener('klinedata-ready',draw);
  new ResizeObserver(()=>{
    if(plot.clientWidth) chart?chart.resize():draw();
  }).observe(plot);
  draw();
  document.querySelectorAll('.quote-price').forEach(el=>{
    let previous=el.textContent;
    new MutationObserver(()=>{
      if(!reduced.matches && previous!==el.textContent) el.animate([{opacity:.45},{opacity:1}],420);
      previous=el.textContent;
    }).observe(el,{childList:true,characterData:true,subtree:true});
  });
})();


(() => {
  const data = window.COMPASS_NEWS;
  const lead = document.getElementById('leadNews');
  const list = document.getElementById('otherNews');
  const more = document.getElementById('moreNews');
  const items = (data?.items || []).filter(item => /^https:\/\/finance\.sina\.com\.cn\//.test(item.url));
  if (!items.length) {
    if(data?.updated) lead.textContent = '本次未筛到重点新闻 · '+data.updated;
    more.hidden = true;
    return;
  }
  lead.replaceChildren();
  items.forEach((item, i) => {
    const a = document.createElement('a');
    a.href = item.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = item.title + ' · 新浪财经 · ' + item.time;
    const tag = document.createElement('span');
    tag.textContent = item.topic;
    const title = document.createElement('b');
    title.textContent = item.title;
    const time = document.createElement('time');
    time.textContent = item.time.slice(5);
    a.append(tag, title, time);
    (i ? list : lead).append(a);
  });
  const source = document.createElement('small');
  source.textContent = '新浪财经 · 近 72 小时 · 休市、利率决议和重大产业政策优先，兼顾半导体、AI 算力等板块动态 · 按标题筛选，同级按时间排序 · 最多 5 条 · 北京时间 ' + data.updated + ' 更新';
  list.append(source);
  function toggle(open) {
    list.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    more.textContent = open ? '收起 ↑' : items.length===1 ? '筛选说明 ↓' : '全部 ' + items.length + ' 条 ↓';
  }
  toggle(false);
  more.onclick = () => toggle(list.hidden);
})();
