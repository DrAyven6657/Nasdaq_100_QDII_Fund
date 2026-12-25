(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const funds = window.ETF_DATA?.funds || [];
  const list = $('etfRows'), status = $('etfStatus'), refresh = $('etfRefresh');
  if (!funds.length) {
    status.textContent='暂无基金目录，请运行 etf_data.py 更新。';
    refresh.disabled=true;
    return;
  }
  const batch='https://qt.gtimg.cn/q='+funds.map(f=>f.symbol).join(',');
  const minutes='https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=';
  const visible=()=>document.body.dataset.sec==='etf' && !document.hidden;
  let group='全部', busy=false, next=0, failures=0, message='本地快照', minuteBusy=false;
  let nextMinute=0, minuteFailures=0, lastPhase='', limitedUntil=0;
  const stamp=()=>new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' ');
  function session(){
    const now=stamp(), day=now.slice(0,10), wd=new Date(day).getUTCDay();
    const t=Number(now.slice(11,13))*60+Number(now.slice(14,16));
    const phase=wd===0||wd===6||t<570?'closed':t<690?'am':t<780?'lunch':t<900?'pm':'end';
    return {day,t,phase,open:phase==='am'||phase==='pm'};
  }
  const positive=n=>Number.isFinite(n)&&n>0;
  const signed=n=>(n>0?'+':'')+n.toFixed(2)+'%';
  const hhmm=t=>String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0');
  const slot=t=>t<=690?t-570:t-660;
  const change=f=>f.quote?(f.quote.price/f.quote.prev-1)*100:null;
  function premium(f) {
    if(!f.quote || !positive(f.nav?.value)) return null;
    const age=Date.parse(f.quote.stamp.slice(0,10))-Date.parse(f.nav.date);
    return age>=0 && age<=7*86400000 ? (f.quote.price/f.nav.value-1)*100 : null;
  }
  function selected(){
    const key=$('etfSort').value;
    return funds.filter(f=>group==='全部'||f.group===group).sort((a,b)=>{
      if(key==='premium') return (premium(a)??Infinity)-(premium(b)??Infinity);
      if(key==='change') return (change(b)??-Infinity)-(change(a)??-Infinity);
      return a.code.localeCompare(b.code);
    });
  }
  function parseQuotes(text){
    let count=0;
    for(const [,symbol,data] of text.matchAll(/v_((?:sh|sz)\d{6})="([^"]+)"/g)){
      const f=funds.find(x=>x.symbol===symbol), fields=data.split('~');
      if(!f||fields[2]!==f.code||!/^\d{14}$/.test(fields[30])) continue;
      const time=fields[30].replace(/(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/,'$1-$2-$3 $4:$5:$6');
      const [price,prev,high,low]=[3,4,33,34].map(i=>Number(fields[i]));
      if(![price,prev,high,low].every(positive)||low>price||high<price||time<(f.quote?.stamp||'')||
        !Number.isFinite(Date.parse(time.replace(' ','T')+'+08:00'))||time>stamp()) continue;
      f.quote={price,prev,high,low,stamp:time};
      f.received=true;
      count++;
    }
    return count;
  }
  function parseLine(f,json){
    const data=json?.data?.[f.symbol]?.data, s=session();
    const day=String(data?.date).replace(/^(\d{4})(\d\d)(\d\d)$/,'$1-$2-$3');
    if(day!==f.quote?.stamp.slice(0,10)) return null;
    const raw=data?.data, values=new Map();
    let firstTrade=null;
    for(const row of typeof raw==='string'?raw.split(';'):raw||[]){
      const [hh,price,volume]=String(row).trim().split(/\s+/);
      if(!/^\d{1,2}[0-5]\d$/.test(hh)||!positive(+price)) continue;
      const t=+hh.slice(0,-2)*60+Number(hh.slice(-2));
      if(t>=570 && t<=900 && +volume>0 && firstTrade==null)firstTrade=t;
      if((t>=570&&t<=690||t>=780&&t<=900) && (day!==s.day||t<=s.t)) values.set(t,+price);
    }
    const times=[...values.keys()].sort((a,b)=>a-b);
    if(times.length<2||times[0]>571||times.length<.95*slot(times.at(-1))) return null;
    if(f.line?.day===day && f.line.times.at(-1)>times.at(-1)) return null;
    if(firstTrade==null)return null;
    return {day,times,pts:times.map(t=>values.get(t)),firstTrade};
  }
  function draw(box,f){
    const q=f.quote, line=f.line;
    if(!line || line.day!==q.stamp.slice(0,10)){
      box.textContent='暂无同日分时';
      return;
    }
    const start=line.firstTrade?line.times.indexOf(line.firstTrade):0;
    const times=line.times.slice(Math.max(start,0)),pts=line.pts.slice(Math.max(start,0));
    const lo=Math.min(...pts,q.prev), hi=Math.max(...pts,q.prev);
    const x=t=>2+slot(t)/240*296, y=v=>hi===lo?40:74-68*(v-lo)/(hi-lo);
    const color=pts.at(-1)>=q.prev?'var(--up)':'var(--down)';
    let path='';
    times.forEach((t,i)=>{
      const cmd=i===0||slot(t)-slot(times[i-1])>1?'M':'L';
      path+=cmd+x(t).toFixed(1)+','+y(pts[i]).toFixed(1);
    });
    const id='area'+f.code;
    box.innerHTML='<svg viewBox="0 0 300 80" preserveAspectRatio="none" aria-hidden="true">'+
      '<defs><linearGradient id="'+id+'" x1="0" x2="0" y1="0" y2="1"><stop stop-color="'+color+'" stop-opacity=".18"/><stop offset="1" stop-color="'+color+'" stop-opacity=".01"/></linearGradient></defs>'+
      '<path d="M2 '+y(q.prev)+'H298 M150 2V78" stroke="var(--muted)" stroke-dasharray="3 4" opacity=".4"/>'+
      (path.indexOf('M',1)<0?'<path d="'+path+'L'+x(times.at(-1))+' 80H'+x(times[0])+'Z" fill="url(#'+id+')"/>':'')+
      '<path d="'+path+'" stroke="'+color+'" stroke-width="1.5" vector-effect="non-scaling-stroke" fill="none"/>'+
      '<circle cx="'+x(times.at(-1))+'" cy="'+y(pts.at(-1))+'" r="2.8" fill="'+color+'"/></svg><output hidden></output>';
    box.setAttribute('aria-label',line.day+' 分时至 '+hhmm(times.at(-1))+'，昨收 '+q.prev.toFixed(3));
    if(times[0]>=620){
      const label=document.createElement('span');
      label.className='no-trades';
      label.textContent='无成交';
      label.style.width=slot(times[0])/2.4+'%';
      box.append(label);
    }
    const tip=box.querySelector('output');
    box.onpointermove=event=>{
      const rect=box.getBoundingClientRect(), pos=(event.clientX-rect.left)/rect.width;
      const i=times.findIndex(t=>slot(t)>=Math.round(pos*240));
      tip.hidden=i<0||pos*240<slot(times[0])-1;
      if(tip.hidden)return;
      tip.textContent=hhmm(times[i])+'  '+pts[i].toFixed(3);
      tip.style.left=Math.min(65,Math.max(0,pos*100-15))+'%';
    };
    box.onpointerleave=()=>tip.hidden=true;
  }
  function card(f){
    const el=document.createElement('article');
    el.className='sheet etf-card';
    el.id='fund-'+f.code;
    const q=f.quote, diff=change(f), rate=premium(f);
    el.innerHTML='<div class="row"><h3></h3><small></small></div>';
    el.querySelector('h3').textContent=f.name;
    el.querySelector('small').textContent=f.symbol.toUpperCase();
    if(!q){el.append('等待报价');return el;}
    const age=Date.now()-Date.parse(q.stamp.replace(' ','T')+'+08:00');
    const state=!f.received?'快照':session().open?(age>180000?'延迟':'盘中'):'报价';
    const nav=f.nav;
    const tail=f.line?.day===q.stamp.slice(0,10)?f.line.times.at(-1):null;
    el.insertAdjacentHTML('beforeend',
      '<div class="etf-main"><strong>'+q.price.toFixed(3)+'</strong><b style="color:var(--'+(diff>0?'up':diff<0?'down':'muted')+')">'+signed(diff)+'</b>'+
      '<div>参考折溢价<b>'+(rate==null?'—':signed(rate))+'</b></div></div>'+
      '<div class="etf-spark"></div><div class="row etf-axis"><span>09:30</span><span>'+(tail?hhmm(f.line.firstTrade||570)+' – '+hhmm(tail):'')+'</span><span>15:00</span></div>'+
      '<div class="row etf-range"><span>低 '+q.low.toFixed(3)+'</span><i></i><span>高 '+q.high.toFixed(3)+'</span></div>'+
      '<div class="row etf-foot"><span>'+state+' '+q.stamp.slice(5,16)+'</span><span>'+(nav?nav.date.slice(5)+' 净值 '+nav.value.toFixed(4):'暂无净值')+'</span></div>');
    el.querySelector('i').style.setProperty('--position',(q.high===q.low?50:100*(q.price-q.low)/(q.high-q.low))+'%');
    draw(el.querySelector('.etf-spark'),f);
    return el;
  }
  function paint(){
    const shown=selected();
    list.replaceChildren(...shown.map(card));
    const activity=!navigator.onLine||limitedUntil>Date.now()||failures?'':session().open?' · 盘中每 30 秒批量刷新':' · 非连续交易时段';
    status.textContent='显示 '+shown.length+' / '+funds.length+' 只 · '+message+activity;
    $('etfSource').textContent='目录与净值来自天天基金，报价与分时来自腾讯行情。目录日期 '+window.ETF_DATA.directory+'，时间均为北京时间。';
    refresh.disabled=busy||!navigator.onLine||Date.now()<Math.max(next,limitedUntil);
  }

  async function request(url,asJSON){
    const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),8000);
    try{
      const r=await fetch(url,{signal:ctrl.signal,cache:'no-store',credentials:'omit'});
      if([403,429].includes(r.status)){
        const retry=r.headers.get('Retry-After');
        limitedUntil=Date.now()+Math.max(900000,Number(retry)*1000||Date.parse(retry)-Date.now()||0);
        try{localStorage.setItem('etf.pause',String(limitedUntil));}catch{}
      }
      if(!r.ok) throw Error('HTTP '+r.status);
      return await (asJSON?r.json():r.text());
    }finally{clearTimeout(timer);}
  }
  async function quotes(){
    busy=true;
    refresh.disabled=true;
    funds.forEach(f=>f.received=false);
    try{
      const count=parseQuotes(await request(batch,false));
      if(!count)throw Error('无有效报价');
      failures=0;
      message='腾讯行情 · '+stamp().slice(11)+' 检查';
      if(count<funds.length)message+='，'+(funds.length-count)+' 只沿用快照';
    }catch{
      failures++;
      message=limitedUntil>Date.now()?'上游限制，已暂停请求':'行情暂不可用，保留上次报价';
    }finally{
      next=Date.now()+(failures?Math.min(900000,60000*2**(failures-1)):30000);
      busy=false;
      paint();
    }
  }
  // 单队列更新当前筛选范围，避免同时请求多只分时。休市时完整缓存不重拉。
  async function updateOne(s){
    const f=selected().filter(f=>{
      if(!f.received||Date.now()<(f.nextLine||0))return false;
      const day=f.quote.stamp.slice(0,10);
      if(!s.open && f.lastPhase===s.phase)return false;
      return f.line?.day!==day || f.line.times.at(-1)<900;
    }).sort((a,b)=>(a.nextLine||0)-(b.nextLine||0))[0];
    if(!f)return;
    minuteBusy=true;
    try{
      const line=parseLine(f,await request(minutes+f.symbol,true));
      if(!line)throw Error('无完整分时');
      f.line=line;
      minuteFailures=0;
      $('fund-'+f.code)?.replaceWith(card(f));
    }catch{minuteFailures++;}
    finally{
      if(!minuteFailures && ((s.phase==='lunch' && f.line.times.at(-1)>=690)||f.line.times.at(-1)===900)) f.lastPhase=s.phase;
      if(!s.open && (f.closeAttempts=(f.closeAttempts||0)+1)>=3) f.lastPhase=s.phase;
      f.nextLine=Date.now()+120000;
      nextMinute=Date.now()+(minuteFailures?Math.min(600000,30000*2**(minuteFailures-1)):10000);
      minuteBusy=false;
    }
  }
  function tick(manual=false){
    if(!visible())return;
    const s=session(), now=Date.now(), phase=s.day+s.phase;
    try{limitedUntil=Math.max(limitedUntil,+localStorage.getItem('etf.pause')||0);}catch{}
    if(limitedUntil>now){
      message='请求暂停至 '+new Date(limitedUntil).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'});
      if(!refresh.disabled||!status.textContent.includes(message))paint();
      return;
    }
    if(limitedUntil){ limitedUntil=0; lastPhase=''; }
    refresh.disabled=busy||now<next||!navigator.onLine;
    if(!navigator.onLine){if(message!=='离线 · 上次快照'){message='离线 · 上次快照';paint();}return;}
    if(!busy&&now>=next&&(manual||s.open||lastPhase!==phase||failures>0&&failures<3)){
      if(lastPhase!==phase)funds.forEach(f=>{f.closeAttempts=0; f.lastPhase='';});
      lastPhase=phase;
      quotes();
    }else if(!minuteBusy&&!busy&&now>=nextMinute&&!failures)updateOne(s);
  }
  $('etfTabs').onclick=e=>{
    const b=e.target.closest('[data-group]');
    if(!b)return;
    group=b.dataset.group;
    for(const item of $('etfTabs').children)item.setAttribute('aria-pressed',String(item===b));
    paint();
  };
  $('etfSort').onchange=paint;
  refresh.onclick=()=>tick(true);
  const enter=()=>{if(visible()){paint();tick();}};
  new MutationObserver(enter).observe(document.body,{attributes:true,attributeFilter:['data-sec']});
  document.addEventListener('visibilitychange',enter);
  window.addEventListener('offline',()=>tick());
  window.addEventListener('online',()=>tick(true));
  setInterval(tick,5000);
  enter();
})();
