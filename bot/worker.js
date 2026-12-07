var module={exports:{}};
/* Shared pure logic: used by index.html (browser) and scripts/alerts.mjs (Node, GitHub Actions).
   Trend rule (same as the Home panel): up = price > EMA21 > EMA50; down = price < EMA21 < EMA50; else sideways. */
(function(root){
  var TF_SEC = {'1h':3600,'4h':14400,'1d':86400,'3d':259200};
  var TF_NAME = {'1h':'۱ ساعته','4h':'۴ ساعته','1d':'روزانه','3d':'سه‌روزه'};
  var TR_FA = {up:'صعودی',down:'نزولی',flat:'خنثی'};

  function toFa(s){ return String(s).replace(/[0-9]/g,function(d){return '۰۱۲۳۴۵۶۷۸۹'[d];}); }
  function fmt(n, dec){
    if(n==null || !isFinite(n)) return '—';
    dec = dec==null ? 0 : dec;
    var s = Number(n).toFixed(dec);
    var parts = s.split('.'); var neg = parts[0][0]==='-'; var ip = neg?parts[0].slice(1):parts[0];
    ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
    return toFa((neg?'-':'') + ip + (parts[1] ? '٫'+parts[1] : ''));
  }
  function fmtPrice(n, cur){ return fmt(n, cur==='usd' && Math.abs(n)<1000 ? 2 : 0); }
  function fmtPct(p){
    if(p==null || !isFinite(p)) return '—';
    return (p>0?'▲ ':p<0?'▼ ':'') + fmt(Math.abs(p),2) + '٪';
  }
  // price in words for summary sentences: «۴۲٬۵۰۰ دلار» / «۱۲٫۵۰ میلیارد تومان»
  function moneyText(v, cur){
    if(v==null || !isFinite(v)) return '—';
    if(cur==='usd') return fmt(v, Math.abs(v)<1000?2:0)+' دلار';
    if(Math.abs(v)>=1e9) return fmt(v/1e9,2)+' میلیارد تومان';
    if(Math.abs(v)>=1e6) return fmt(v/1e6,1)+' میلیون تومان';
    return fmt(v,0)+' تومان';
  }

  // ---- parsers: [{t,o,h,l,c}] ascending, t = unix seconds ----
  function parseUDF(j){ // Nobitex UDF: BTCIRT already in TOMAN, BTCUSDT in USDT
    if(!j || j.s!=='ok' || !j.t) throw new Error('udf: '+(j&&j.s));
    return j.t.map(function(t,i){return {t:+t,o:+j.o[i],h:+j.h[i],l:+j.l[i],c:+j.c[i]};});
  }
  function parseNobitexStats(j){ // *-rls: rial -> toman (/10); btc-usdt: already in USDT
    if(!j || j.status!=='ok' || !j.stats) throw new Error('nobitex stats');
    function g(key, div){ var s=j.stats[key]; if(!s || s.isClosed || !(+s.latest>0)) return null;
      return {price:+s.latest/div, change:+s.dayChange, high:+s.dayHigh/div, low:+s.dayLow/div}; }
    return {btc:g('btc-rls',10), usdt:g('usdt-rls',10), btcUsdt:g('btc-usdt',1)};
  }

  function aggregate(c, period, offset, dropFirstPartial){
    offset = offset||0; var out=[], cur=null, step = c.length>1 ? c[1].t-c[0].t : period;
    c.forEach(function(x){
      var b = Math.floor((x.t+offset)/period)*period - offset;
      if(!cur || cur.t!==b){ cur={t:b,o:x.o,h:x.h,l:x.l,c:x.c,n:1}; out.push(cur); }
      else { cur.h=Math.max(cur.h,x.h); cur.l=Math.min(cur.l,x.l); cur.c=x.c; cur.n++; }
    });
    if(dropFirstPartial && out.length && out[0].n < Math.round(period/step)) out.shift();
    return out.map(function(x){return {t:x.t,o:x.o,h:x.h,l:x.l,c:x.c};});
  }
  // candles whose period has finished at time nowSec
  function closedOnly(c, periodSec, nowSec){
    if(!c || !c.length) return [];
    var n=c.length; return (c[n-1].t + periodSec > nowSec) ? c.slice(0,n-1) : c.slice();
  }

  // ---- indicators ----
  function sma(v,n){ var out=new Array(v.length).fill(null), s=0;
    for(var i=0;i<v.length;i++){ s+=v[i]; if(i>=n) s-=v[i-n]; if(i>=n-1) out[i]=s/n; } return out; }
  function ema(v,n){ // SMA seed; skips leading nulls
    var out=new Array(v.length).fill(null), st=0; while(st<v.length && v[st]==null) st++;
    if(v.length-st<n) return out;
    var k=2/(n+1), s=0; for(var i=st;i<st+n;i++) s+=v[i]; var e=s/n; out[st+n-1]=e;
    for(i=st+n;i<v.length;i++){ e=v[i]*k+e*(1-k); out[i]=e; } return out; }
  function rsi(v,n){ n=n||14; var out=new Array(v.length).fill(null); if(v.length<=n) return out;
    var g=0,l=0; for(var i=1;i<=n;i++){ var d=v[i]-v[i-1]; if(d>0) g+=d; else l-=d; }
    g/=n; l/=n; out[n]= l===0 ? 100 : 100-100/(1+g/l);
    for(i=n+1;i<v.length;i++){ d=v[i]-v[i-1];
      g=(g*(n-1)+(d>0?d:0))/n; l=(l*(n-1)+(d<0?-d:0))/n;
      out[i]= l===0 ? 100 : 100-100/(1+g/l); }
    return out; }
  function macd(v, f, s, sig){ f=f||12; s=s||26; sig=sig||9;
    var ef=ema(v,f), es=ema(v,s), line=v.map(function(_,i){ return (ef[i]==null||es[i]==null)?null:ef[i]-es[i]; });
    var sg=ema(line,sig), hist=line.map(function(x,i){ return (x==null||sg[i]==null)?null:x-sg[i]; });
    return {line:line, signal:sg, hist:hist}; }
  function atr(c, n){ n=n||14; var out=new Array(c.length).fill(null); if(c.length<=n) return out;
    var tr=c.map(function(x,i){ if(i===0) return x.h-x.l; var p=c[i-1].c; return Math.max(x.h-x.l, Math.abs(x.h-p), Math.abs(x.l-p)); });
    var s=0; for(var i=1;i<=n;i++) s+=tr[i]; var a=s/n; out[n]=a;
    for(i=n+1;i<c.length;i++){ a=(a*(n-1)+tr[i])/n; out[i]=a; } return out; }
  function last(a){ for(var i=a.length-1;i>=0;i--) if(a[i]!=null) return a[i]; return null; }
  function lastIdx(a){ for(var i=a.length-1;i>=0;i--) if(a[i]!=null) return i; return -1; }

  function swings(c, k, lookback){
    k=k||3; lookback=lookback||120; var s=Math.max(0,c.length-lookback), hi=[], lo=[];
    for(var i=s+k;i<c.length-k;i++){
      var isH=true,isL=true;
      for(var j=i-k;j<=i+k;j++){ if(j===i) continue; if(c[j].h>c[i].h) isH=false; if(c[j].l<c[i].l) isL=false; }
      if(isH) hi.push(c[i].h); if(isL) lo.push(c[i].l);
    }
    return {highs:hi, lows:lo};
  }
  function levels(c, price){
    var sw=swings(c,3,120), sup=null, res=null;
    sw.lows.forEach(function(x){ if(x<price && (sup==null||x>sup)) sup=x; });
    sw.highs.forEach(function(x){ if(x>price && (res==null||x<res)) res=x; });
    var rec=c.slice(-120), supRecent=false, resRecent=false;
    if(sup==null){ var mn=Math.min.apply(null,rec.map(function(x){return x.l;})); if(mn<price){ sup=mn; supRecent=true; } }
    if(res==null){ var mx=Math.max.apply(null,rec.map(function(x){return x.h;})); if(mx>price){ res=mx; resRecent=true; } }
    return {support:sup, resistance:res, supRecent:supRecent, resRecent:resRecent};
  }

  // THE trend rule (Home panel): price vs EMA21 / EMA50
  function trendRule(price, e21, e50){
    if(price==null || e21==null || e50==null) return null;
    if(price>e21 && e21>e50) return 'up';
    if(price<e21 && e21<e50) return 'down';
    return 'flat';
  }
  function trend(closes, price){
    var e21=ema(closes,21), e50=ema(closes,50), n=closes.length;
    return trendRule(price==null?closes[n-1]:price, e21[n-1], e50[n-1]);
  }
  // linear-regression slope of the last `days` daily closes, as % of the fitted last value per day
  function pctPerDay(daily, days){
    days=days||30; var d=daily.slice(-days-1); if(d.length<10) return null;
    var n=d.length, sx=0, sy=0, sxx=0, sxy=0;
    d.forEach(function(x,i){ sx+=i; sy+=x.c; sxx+=i*i; sxy+=i*x.c; });
    var m=(n*sxy-sx*sy)/(n*sxx-sx*sx), b=(sy-m*sx)/n, fit=b+m*(n-1);
    return fit>0 ? m/fit*100 : null;
  }

  function analyze(c, livePrice){
    if(!c || c.length<2) return null;
    var cl=c.map(function(x){return x.c;});
    var price = livePrice!=null ? livePrice : cl[cl.length-1];
    var e9=ema(cl,9), e21=ema(cl,21), e50=ema(cl,50), e200=ema(cl,200), r=rsi(cl,14), m=macd(cl,12,26,9), at=atr(c,14);
    var hi=lastIdx(m.hist), rv=last(r), lv=levels(c,price);
    var n=cl.length;
    return {
      price:price, n:c.length,
      candleChg: c.length>1 ? (price/c[c.length-2].c-1)*100 : null,
      rsi:rv, rsiState: rv==null?null : rv>=70?'ob' : rv<=30?'os' : 'mid',
      ema9:e9[n-1], ema21:e21[n-1], ema50:e50[n-1], ema200:e200[n-1],
      macd: hi<0 ? null : {line:m.line[hi], signal:m.signal[hi], hist:m.hist[hi], prev: hi>0 ? m.hist[hi-1] : null,
        rising: hi>0 && m.hist[hi-1]!=null ? m.hist[hi] > m.hist[hi-1] : null},
      atr:last(at),
      trend:trendRule(price, e21[n-1], e50[n-1]),
      support:lv.support, resistance:lv.resistance, supRecent:lv.supRecent, resRecent:lv.resRecent,
      series:{ema9:e9, ema21:e21, ema50:e50}
    };
  }

  // rule-based Persian summary, Home-panel style
  function summary(a, tf, cur, other){ // other = {tf, trend} for the alignment sentence (optional)
    if(!a) return '';
    var s='', name=TF_NAME[tf]||tf;
    if(a.trend) s+='روند '+name+' '+TR_FA[a.trend]+' است؛ ';
    else s+='داده برای تشخیص روند '+name+' کافی نیست؛ ';
    if(a.ema21!=null && a.ema50!=null){
      var p21=a.price>a.ema21, p50=a.price>a.ema50;
      if(p21===p50) s+='قیمت '+(p21?'بالای':'زیر')+' EMA 21 و EMA 50 قرار دارد. ';
      else s+='قیمت '+(p21?'بالای':'زیر')+' EMA 21 و '+(p50?'بالای':'زیر')+' EMA 50 قرار دارد. ';
    }
    var parts=[];
    if(a.rsi!=null){
      var rt=fmt(a.rsi,1);
      parts.push(a.rsi>=70 ? 'RSI '+rt+' در ناحیه اشباع خرید است' : a.rsi<=30 ? 'RSI '+rt+' در ناحیه اشباع فروش است' :
        'RSI '+rt+' '+(a.rsi>=50?'بالای':'زیر')+' ۵۰ است');
    }
    if(a.macd){
      var mm='MACD '+(a.macd.line>=a.macd.signal?'بالای':'زیر')+' خط سیگنال';
      if(a.macd.rising!=null) mm+=' و هیستوگرام رو به '+(a.macd.rising?'افزایش':'کاهش');
      parts.push(mm+' است');
    }
    if(parts.length) s+=parts.join(' و ')+'. ';
    if(a.support!=null && a.resistance!=null) s+='حمایت نزدیک '+moneyText(a.support,cur)+' و مقاومت '+moneyText(a.resistance,cur)+' است.';
    else if(a.support!=null) s+='حمایت نزدیک '+moneyText(a.support,cur)+' است و مقاومت نزدیکی در داده‌ها دیده نمی‌شود.';
    else if(a.resistance!=null) s+='مقاومت نزدیک '+moneyText(a.resistance,cur)+' است و حمایت نزدیکی در داده‌ها دیده نمی‌شود.';
    if(other && other.trend && a.trend)
      s+=' این تایم با روند '+(TF_NAME[other.tf]||other.tf)+' '+(other.trend===a.trend?'هم‌جهت است.':'هم‌جهت نیست.');
    return s.trim();
  }
  function summary3d(a, cur, ppd){
    if(!a) return '';
    var dir = ppd==null ? null : ppd>0.1 ? 'صعودی' : ppd<-0.1 ? 'نزولی' : 'تقریباً خنثی';
    var s='در تایم‌فریم سه‌روزه، ';
    s+= dir ? 'روند ۳۰ روز اخیر '+dir+' است (حدود '+(ppd<0?'منفی ':'')+fmt(Math.abs(ppd),2)+' درصد در روز)' : 'شیب ۳۰ روزه در دسترس نیست';
    if(a.rsi!=null) s+= a.rsi>=70 ? ' و RSI با '+fmt(a.rsi,1)+' در ناحیه اشباع خرید قرار دارد' :
      a.rsi<=30 ? ' و RSI با '+fmt(a.rsi,1)+' در ناحیه اشباع فروش قرار دارد' : ' و RSI '+fmt(a.rsi,1)+' است';
    s+='. ';
    if(a.trend) s+='جایگاه قیمت نسبت به EMA 21 و EMA 50 سه‌روزه، روند را '+TR_FA[a.trend]+' نشان می‌دهد. ';
    if(a.support!=null) s+='حمایت سه‌روزه '+moneyText(a.support,cur);
    if(a.resistance!=null) s+=(a.support!=null?' و ':'')+'مقاومت '+moneyText(a.resistance,cur);
    if(a.support!=null || a.resistance!=null) s+=' است.';
    return s.trim();
  }

  // ---- 4H alert signals (closed candles only) ----
  function sgn(x){ return x>=0 ? 1 : -1; }
  function signalsAt(closes, i){ // signals at candle index i of a closes array
    var e9=ema(closes.slice(0,i+1),9), e21=ema(closes.slice(0,i+1),21), e50=ema(closes.slice(0,i+1),50);
    var a=e9[i], b=e21[i], c=e50[i]; if(a==null||b==null||c==null) return null;
    return {trend:trendRule(closes[i],b,c), x921:sgn(a-b), x2150:sgn(b-c), close:closes[i], ema9:a, ema21:b, ema50:c};
  }
  function signals4h(candles, nowSec){ // -> {t, trend, x921, x2150, close} on the last CLOSED 4H candle
    var c=closedOnly(candles, 14400, nowSec==null?Math.floor(Date.now()/1000):nowSec);
    if(c.length<60) return null;
    var cl=c.map(function(x){return x.c;}), s=signalsAt(cl, cl.length-1); if(!s) return null;
    s.t=c[c.length-1].t; return s;
  }
  // compare previous saved state with the new one -> list of events
  function diffSignals(prev, cur){
    if(!prev || !cur || cur.t < prev.t) return [];
    var ev=[];
    if(prev.trend && cur.trend && prev.trend!==cur.trend) ev.push({kind:'trend', from:prev.trend, to:cur.trend});
    if(prev.x921 && cur.x921!==prev.x921) ev.push({kind:'x921', dir:cur.x921>0?'up':'down'});
    if(prev.x2150 && cur.x2150!==prev.x2150) ev.push({kind:'x2150', dir:cur.x2150>0?'up':'down'});
    return ev;
  }
  function eventText(e, marketFa){
    if(e.kind==='trend') return 'روند ۴ ساعته '+marketFa+' از «'+TR_FA[e.from]+'» به «'+TR_FA[e.to]+'» تغییر کرد';
    var pair = e.kind==='x921' ? 'EMA9 و EMA21' : 'EMA21 و EMA50';
    return 'تقاطع '+(e.dir==='up'?'صعودی':'نزولی')+' '+pair+' در نمودار ۴ ساعته '+marketFa;
  }
  // replay over history: every event that would have fired on closed candles
  function scanHistory(candles, fromSec){
    var cl=candles.map(function(x){return x.c;}), e9=ema(cl,9), e21=ema(cl,21), e50=ema(cl,50), prev=null, out=[];
    for(var i=0;i<cl.length;i++){
      if(e9[i]==null||e21[i]==null||e50[i]==null) continue;
      var s={t:candles[i].t, trend:trendRule(cl[i],e21[i],e50[i]), x921:sgn(e9[i]-e21[i]), x2150:sgn(e21[i]-e50[i]), close:cl[i]};
      if(prev && s.t>=fromSec) diffSignals(prev,s).forEach(function(e){ e.t=s.t; e.close=s.close; out.push(e); });
      prev=s;
    }
    return out;
  }

  function change24h(c1h, price){
    if(!c1h || c1h.length<25) return null;
    var base=c1h[c1h.length-25].c; price = price==null ? c1h[c1h.length-1].c : price;
    return (price/base-1)*100;
  }
  function ageText(sec){
    if(sec<60) return 'همین الان';
    var m=Math.floor(sec/60); if(m<60) return toFa(m)+' دقیقه پیش';
    var h=Math.floor(m/60); if(h<48) return toFa(h)+' ساعت پیش';
    return toFa(Math.floor(h/24))+' روز پیش';
  }
  function countdown(sec){
    if(sec<=0) return 'گذشته';
    var d=Math.floor(sec/86400), h=Math.floor(sec%86400/3600), m=Math.floor(sec%3600/60);
    if(d>0) return toFa(d)+' روز و '+toFa(h)+' ساعت دیگر';
    if(h>0) return toFa(h)+' ساعت و '+toFa(m)+' دقیقه دیگر';
    return toFa(Math.max(1,m))+' دقیقه دیگر';
  }
  var FNG_FA={'Extreme Fear':'ترس شدید','Fear':'ترس','Neutral':'خنثی','Greed':'طمع','Extreme Greed':'طمع شدید'};


  // ---- rule-based trade signal (closed candles only; deterministic & backtestable) ----
  // signal(ctx, opts): opts.tf = '4h' (default) or '1h'.
  //  4h: primary 4H, higher-TF filter 1D (ctx.c1d), timing 1H (ctx.c1h); event gate = Fed/CPI in the next 24h (or the last 1h).
  //  1h: primary 1H, higher-TF filter 4H (ctx.c4h), timing 15m (ctx.c15m, optional); event gate = Fed/CPI within 2h before / 1h after.
  // ctx: {c4h, c1d, c1h, c15m: candle arrays, now: unix sec, cur:'usd'|'irt', fng: number|null, biasKey:'up'|'down'|'flat'|null,
  //       events:[{at, title}] (at = ISO string or ms), riskPct (default 1), noHtf (backtest only: drop the higher-TF gate)}
  // Regime (spot trader): buy only when higher TF and primary TF are both up; sell (= exit / avoid long, no shorting) only when
  // primary is down and higher TF is not up; anything else is "mixed" -> wait. Gates: HTF alignment, R:R>=2, no Fed/CPI, stop defined.
  var SIG_W = {d1:25, h4:15, x921:10, macd:10, hist:5, rsi:10, rsi50:5, sr:8, h1:5, fng:5, fund:5};
  var SIG_MAX = 25+15+10+10+5+10+8+5+5+5; // 98 (rsi zone and rsi50 are exclusive)
  var SIG_TH = 30, ACT_FA = {buy:'خرید', sell:'فروش / خروج از پوزیشن', wait:'صبر'};
  var EVENT_RX = /فدرال|نرخ بهره|FOMC|Fed\b|CPI|تورم/i;
  var SIG_TF = {
    '4h': {tf:'4h', sec:14400, key:'c4h', name:'۴ ساعته', hKey:'c1d', hSec:86400, hName:'روزانه', hTf:'1d', lKey:'c1h', lSec:3600, lName:'۱ ساعته', lTf:'1h',
           evBefore:86400, evAfter:3600, evIn:'در ۲۴ ساعت آینده', tk:{h:'d1', p:'h4', l:'h1'}},
    '1h': {tf:'1h', sec:3600, key:'c1h', name:'۱ ساعته', hKey:'c4h', hSec:14400, hName:'۴ ساعته', hTf:'4h', lKey:'c15m', lSec:900, lName:'۱۵ دقیقه‌ای', lTf:'15m',
           evBefore:7200, evAfter:3600, evIn:'در ۲ ساعت آینده یا ۱ ساعت گذشته', tk:{h:'h4', p:'h1', l:'m15'}}
  };
  function sliceClosed(c, sec, now){ return c && c.length ? closedOnly(c, sec, now) : []; }
  function signal(ctx, opts){
    var F = SIG_TF[(opts && opts.tf) || ctx.tf || '4h'] || SIG_TF['4h'];
    var now = ctx.now==null ? Math.floor(Date.now()/1000) : ctx.now, cur = ctx.cur || 'usd';
    var c4 = sliceClosed(ctx[F.key], F.sec, now), cD = sliceClosed(ctx[F.hKey], F.hSec, now), cH = sliceClosed(ctx[F.lKey], F.lSec, now);
    if(c4.length < 60) return null;
    var a4 = analyze(c4), aD = cD.length >= 50 ? analyze(cD) : null, aH = cH.length >= 50 ? analyze(cH) : null;
    var M = function(v){ return moneyText(v, cur); };
    var MV = function(v){ return cur==='irt' ? fmt(v/1e6,0)+' میلیون' : fmt(v,0); };
    var P = F.name, HN = F.hName;
    var px = a4.price, at = a4.atr, R = [], score = 0;
    function add(w, text){ score += w; R.push({w:w, text:text}); }
    // 1) higher-timeframe trend
    var tD = aD && aD.trend, t4 = a4.trend, tH = aH && aH.trend;
    if(tD) add(tD==='up'?SIG_W.d1:tD==='down'?-SIG_W.d1:0, 'روند '+HN+' '+TR_FA[tD]+' است (بستهٔ '+HN+' '+M(aD.price)+'، EMA21 '+M(aD.ema21)+'، EMA50 '+M(aD.ema50)+')');
    add(t4==='up'?SIG_W.h4:t4==='down'?-SIG_W.h4:0, 'روند '+P+' '+TR_FA[t4]+' است (قیمت '+M(px)+'، EMA21 '+M(a4.ema21)+'، EMA50 '+M(a4.ema50)+')');
    // 2) EMA9/21 cross state (+ how fresh)
    var cl = c4.map(function(x){return x.c;}), e9 = a4.series.ema9, e21 = a4.series.ema21, n = cl.length, age = 0;
    var side = e9[n-1] >= e21[n-1] ? 1 : -1;
    while(age < 30 && n-2-age >= 0 && e9[n-2-age]!=null && e21[n-2-age]!=null && (e9[n-2-age] >= e21[n-2-age] ? 1 : -1) === side) age++;
    add(side*SIG_W.x921, 'EMA9 '+(side>0?'بالای':'زیر')+' EMA21 است'+(age < 3 ? ' (تقاطع '+(side>0?'صعودی':'نزولی')+' تازه، '+toFa(age+1)+' کندل پیش)' : ''));
    // 3) MACD
    var mc = a4.macd;
    if(mc){
      var above = mc.line >= mc.signal;
      add(above?SIG_W.macd:-SIG_W.macd, 'MACD '+(above?'بالای':'زیر')+' خط سیگنال است (MACD '+MV(mc.line)+'، سیگنال '+MV(mc.signal)+')');
      if(mc.rising!=null) add(mc.rising?SIG_W.hist:-SIG_W.hist, 'هیستوگرام MACD رو به '+(mc.rising?'افزایش':'کاهش')+' است ('+MV(mc.prev)+' ← '+MV(mc.hist)+')');
    }
    // 4) RSI
    var rv = a4.rsi;
    if(rv!=null){
      if(rv < 30) add(SIG_W.rsi, 'RSI '+P+' '+fmt(rv,1)+' در اشباع فروش (زیر ۳۰) است؛ احتمال برگشت');
      else if(rv > 70) add(-SIG_W.rsi, 'RSI '+P+' '+fmt(rv,1)+' در اشباع خرید (بالای ۷۰) است؛ ریسک اصلاح');
      else add(rv>=50?SIG_W.rsi50:-SIG_W.rsi50, 'RSI '+P+' '+fmt(rv,1)+' '+(rv>=50?'بالای':'زیر')+' خط ۵۰ است');
    }
    // 5) location vs support / resistance (ATR units)
    var dS = (a4.support!=null && at) ? (px - a4.support)/at : null, dR = (a4.resistance!=null && at) ? (a4.resistance - px)/at : null;
    if(dS!=null && dS <= 1) add(SIG_W.sr, 'قیمت نزدیک حمایت '+M(a4.support)+' است ('+fmt(dS,1)+' برابر ATR)');
    else if(dR!=null && dR <= 1) add(-SIG_W.sr, 'قیمت نزدیک مقاومت '+M(a4.resistance)+' است ('+fmt(dR,1)+' برابر ATR)');
    // 6) lower-TF timing
    if(tH) add(tH==='up'?SIG_W.h1:tH==='down'?-SIG_W.h1:0, 'روند '+F.lName+' (زمان‌بندی) '+TR_FA[tH]+' است');
    // 7) sentiment & fundamentals (small weights)
    if(ctx.fng!=null && isFinite(ctx.fng)){
      if(ctx.fng <= 20) add(SIG_W.fng, 'شاخص ترس و طمع '+toFa(ctx.fng)+' (ترس شدید)؛ نگاه خلاف جمع، وزن کم');
      else if(ctx.fng >= 80) add(-SIG_W.fng, 'شاخص ترس و طمع '+toFa(ctx.fng)+' (طمع شدید)؛ نگاه خلاف جمع، وزن کم');
    }
    if(ctx.biasKey==='up' || ctx.biasKey==='down') add(ctx.biasKey==='up'?SIG_W.fund:-SIG_W.fund, 'جهت کلی تحلیل بنیادی '+TR_FA[ctx.biasKey]+' است (وزن کم)');
    R = R.filter(function(r){ return r.w!==0 || /روند/.test(r.text); }).sort(function(x,y){ return Math.abs(y.w)-Math.abs(x.w); });

    // lean & regime (ctx.th: optional per-call threshold, used by the alert hysteresis)
    var th = ctx.th!=null ? ctx.th : SIG_TH;
    var thB = ctx.thBuy!=null ? ctx.thBuy : th, thS = ctx.thSell!=null ? ctx.thSell : th;
    var lean = score >= thB ? 'buy' : score <= -thS ? 'sell' : 'wait';
    var hUp = ctx.noHtf ? true : tD==='up', hNotUp = ctx.noHtf ? true : tD!=='up';
    var regime = (hUp && t4==='up') ? 'up' : (t4==='down' && hNotUp) ? 'down' : 'mixed';
    // levels (long-side plan for buy, protective plan for sell)
    var plan = null;
    // structural targets: nearest swing level at least 1 ATR away (a level hugging price is not a target)
    var sw = swings(c4, 3, 120), rec = c4.slice(-120);
    function farLevel(dir){
      var best = null, minD = at || 0;
      (dir>0 ? sw.highs : sw.lows).forEach(function(x){ var d = (x - px)*dir; if(d >= minD && (best==null || (x - px)*dir < (best - px)*dir)) best = x; });
      if(best==null){ var ext = dir>0 ? Math.max.apply(null, rec.map(function(x){return x.h;})) : Math.min.apply(null, rec.map(function(x){return x.l;}));
        if((ext - px)*dir >= minD) best = ext; }
      return best;
    }
    if(at){
      if(lean !== 'sell'){
        var st = (a4.support!=null && px - a4.support <= 3*at) ? a4.support - 0.5*at : px - 1.5*at;
        st = Math.min(st, px - at);
        var risk = px - st, structT = farLevel(1), t2R = px + 2*risk;
        var tg = [t2R, structT!=null ? structT : px + 3*risk]; tg.sort(function(x,y){return x-y;});
        plan = {side:'long', entryLo:px - 0.5*at, entryHi:px, entry:px, stop:st, targets:tg, structTarget:structT,
          rr: structT!=null ? (structT - px)/risk : 2, openSky: structT==null, stopPct: risk/px*100};
      } else {
        var inv = (a4.resistance!=null && a4.resistance - px <= 3*at) ? a4.resistance + 0.5*at : px + 1.5*at;
        inv = Math.max(inv, px + at);
        var rk = inv - px, sT = farLevel(-1), d2R = px - 2*rk;
        var tg2 = [d2R, sT!=null ? sT : px - 3*rk]; tg2.sort(function(x,y){return y-x;});
        plan = {side:'exit', entryLo:px, entryHi:px + 0.5*at, entry:px, stop:inv, targets:tg2, structTarget:sT,
          rr: sT!=null ? (px - sT)/rk : 2, openSky: sT==null, stopPct: rk/px*100};
      }
      var riskPct = ctx.riskPct || 1;
      plan.sizePct = plan.side==='long' ? Math.min(100, riskPct/plan.stopPct*100) : 0;
    }
    // Fed/CPI events inside the no-trade window
    var evs = (ctx.events||[]).map(function(e){ var t = typeof e.at==='number' ? e.at/1000 : Date.parse(e.at)/1000; return {t:t, title:e.title}; })
      .filter(function(e){ return isFinite(e.t) && EVENT_RX.test(e.title||'') && e.t > now - F.evAfter && e.t <= now + F.evBefore; });
    var evOk = 'رویداد مهم (فدرال رزرو/CPI) '+F.evIn+' نیست', evBad = 'رویداد مهم '+F.evIn+': '+evs.map(function(e){return e.title;}).join('، ');
    // discipline gates
    var G = [];
    if(lean==='buy'){
      G.push({key:'trend', ok: hUp && t4==='up', label: ctx.noHtf ? 'روند '+P+' صعودی (بدون فیلتر '+HN+')' : 'هم‌جهتی با روند '+HN+' ('+HN+' و '+P+' هر دو صعودی)'});
      G.push({key:'rr', ok: !!plan && plan.rr!=null && plan.rr >= 2, label:'نسبت سود به ضرر تا مقاومت دست‌کم ۲'+(!plan ? '' : plan.openSky ? ' (مقاومتی بالای قیمت نیست؛ هدف ۲R)' : ' (الان '+fmt(plan.rr,1)+')')});
      G.push({key:'event', ok: !evs.length, label: evs.length ? evBad : evOk});
      G.push({key:'stop', ok: !!plan && plan.stop > 0 && plan.stop < px, label:'حد ضرر مشخص است'});
    } else if(lean==='sell'){
      G.push({key:'trend', ok: t4==='down' && hNotUp, label:'هم‌جهتی با روند '+HN+' ('+P+' نزولی و '+HN+' صعودی نیست)'});
      G.push({key:'rr', ok:null, label:'نسبت سود به ضرر: برای خروج از پوزیشن لازم نیست'});
      G.push({key:'event', ok:null, label: evs.length ? 'رویداد مهم پیش رو ('+evs.map(function(e){return e.title;}).join('، ')+')؛ دلیل بیشتر برای کم کردن ریسک' : 'رویداد مهم: برای خروج مانع نیست'});
      G.push({key:'stop', ok: !!plan, label:'سطح ابطال (برگشت به بالای آن یعنی سیگنال باطل) مشخص است'});
    } else {
      G.push({key:'trend', ok: regime!=='mixed' ? true : false, label: regime==='mixed' ? 'روند '+HN+' و '+P+' هم‌جهت نیستند (بازار مختلط)' : 'روندها هم‌جهت‌اند ولی هم‌گرایی کافی نیست'});
      G.push({key:'event', ok: !evs.length, label: evs.length ? evBad : evOk});
    }
    var failed = G.filter(function(g){ return g.ok===false; });
    var action = lean;
    if(lean!=='wait' && failed.length) action = 'wait';
    var conf = Math.max(0, Math.min(100, Math.round(Math.abs(score)/SIG_MAX*100)));
    var why;
    if(action==='buy') why = 'هم‌گرایی صعودی با روند '+HN+' هم‌جهت است و همهٔ شرط‌های ورود برقرارند.';
    else if(action==='sell') why = 'هم‌گرایی نزولی است؛ برای معامله‌گر اسپات یعنی خروج از پوزیشن خرید یا خرید نکردن (فروش استقراضی در نظر نیست).';
    else if(lean!=='wait') why = 'تمایل '+ACT_FA[lean]+' است ولی شرط '+failed.map(function(g){return '«'+g.label+'»';}).join(' و ')+' برقرار نیست؛ پس صبر.';
    else why = regime==='mixed' ? 'روند '+HN+' و '+P+' هم‌جهت نیستند و امتیاز هم‌گرایی ('+toFa(score)+') به آستانهٔ ±'+toFa(SIG_TH)+' نرسیده؛ صبر.'
      : 'امتیاز هم‌گرایی ('+toFa(score)+') به آستانهٔ ±'+toFa(SIG_TH)+' نرسیده؛ صبر.';
    var trends = {}; trends[F.tk.h] = tD||null; trends[F.tk.p] = t4||null; trends[F.tk.l] = tH||null;
    var out = {action:action, lean:lean, actionFa:ACT_FA[action], score:score, confidence:conf, regime:regime,
      t:c4[c4.length-1].t, closeAt:c4[c4.length-1].t+F.sec, price:px, atr:at, cur:cur,
      trends:trends, plan:plan, reasons:R, gates:G, failed:failed.map(function(g){return g.key;}),
      events:evs, why:why};
    if(F.tf!=='4h'){ out.tf = F.tf; out.tfName = P; out.htfName = HN; out.timing = !!aH; }
    return out;
  }

  // Score hysteresis for alerts: a new lean needs |score| >= TH+margin, an existing lean holds while |score| >= TH-margin.
  function hysteresisTh(prevLean, margin){
    margin = margin==null ? 5 : margin;
    return {thBuy: prevLean==='buy' ? SIG_TH-margin : SIG_TH+margin, thSell: prevLean==='sell' ? SIG_TH-margin : SIG_TH+margin};
  }

  // replay signal() on every closed primary candle of the window; count new buy/sell signals (action changes)
  // and whether target1 was hit before the stop (same-candle touch of both counts as a loss).
  // backtestSignal(c4h, c1d, c1h, opts) keeps the original 4H call; for 1H pass opts.tf='1h' and opts.c4h/opts.c15m with c1h as primary:
  //   backtestSignal(null, null, c1h, {tf:'1h', c4h, c15m, window:1000, noHtf, hysteresis})
  function backtestSignal(c4h, c1d, c1h, opts){
    opts = opts || {}; var F = SIG_TF[opts.tf || '4h'];
    var src = {c4h: c4h || opts.c4h, c1d: c1d || opts.c1d, c1h: c1h || opts.c1h, c15m: opts.c15m};
    var P = src[F.key], HC = src[F.hKey], LC = src[F.lKey];
    var win = opts.window || 300, maxHold = opts.maxHold || 60, out = [], prev = null, prevLean = 'wait', changes = 0;
    var start = Math.max(60, P.length - win), lMin = F.lSec*400, hMin = F.hSec*600;
    var hi0 = 0, li0 = 0, hi1 = 0, li1 = 0; // sliding pointers (arrays are ascending)
    for(var i=start;i<P.length;i++){
      var tEnd = P[i].t + F.sec;
      var d = [], h = [];
      if(HC){ while(hi1 < HC.length && HC[hi1].t + F.hSec <= tEnd) hi1++; while(hi0 < hi1 && HC[hi0].t <= tEnd - hMin) hi0++; d = HC.slice(F.tf==='4h'?0:hi0, hi1); }
      if(LC){ while(li1 < LC.length && LC[li1].t + F.lSec <= tEnd) li1++; while(li0 < li1 && LC[li0].t <= tEnd - lMin) li0++; h = LC.slice(li0, li1); }
      var ctx = {now:tEnd, cur:opts.cur, noHtf:opts.noHtf}; ctx[F.key] = P.slice(Math.max(0, F.tf==='4h' ? 0 : i-600), i+1); ctx[F.hKey] = d; ctx[F.lKey] = h;
      if(opts.hysteresis){ var hy = hysteresisTh(prevLean, opts.hysteresis); ctx.thBuy = hy.thBuy; ctx.thSell = hy.thSell; }
      var s = signal(ctx, {tf:F.tf});
      if(!s) continue;
      prevLean = s.lean;
      if(s.action!=='wait' && s.action!==prev && s.plan){
        var t1 = s.plan.targets[0], st = s.plan.stop, res = 'open', bars = 0;
        for(var j=i+1;j<P.length && j<=i+maxHold;j++){
          bars++; var k = P[j];
          var hitStop = s.action==='buy' ? k.l <= st : k.h >= st, hitT = s.action==='buy' ? k.h >= t1 : k.l <= t1;
          if(hitStop){ res = 'loss'; break; } if(hitT){ res = 'win'; break; }
        }
        out.push({t:s.t, action:s.action, price:s.price, stop:st, t1:t1, rr:s.plan.rr, result:res, bars:bars, score:s.score});
      }
      if(opts.trace) opts.trace.push({t:s.t, action:s.action, score:s.score});
      if(prev!=null && s.action!==prev) changes++;
      prev = s.action;
    }
    function agg(act){ var x = out.filter(function(o){return o.action===act;}), w = x.filter(function(o){return o.result==='win';}).length,
      l = x.filter(function(o){return o.result==='loss';}).length; return {count:x.length, win:w, loss:l, open:x.length-w-l, hitRate: (w+l) ? w/(w+l) : null}; }
    return {signals:out, buy:agg('buy'), sell:agg('sell'), changes:changes, from: P[start] && P[start].t, to: P[P.length-1].t};
  }

  // Telegram-HTML signal box (bot /signal + GitHub Actions alerts)
  var tehranFmt = null;
  function tehranStr(sec){
    try{ if(!tehranFmt) tehranFmt = new Intl.DateTimeFormat('fa-IR',{timeZone:'Asia/Tehran',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
      return tehranFmt.format(new Date(sec*1000)); }catch(e){ return new Date(sec*1000).toISOString(); }
  }
  var SIG_DISC = 'سیگنال الگوریتمی و آموزشی است، نه توصیهٔ مالی شخصی؛ تصمیم و مسئولیت با خودت است.';
  var SIG_ICON = {buy:'🟢', sell:'🔴', wait:'⚪️'};
  function escH(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
  function signalTelegram(s, marketFa, opts){
    opts = opts || {}; if(!s) return '<b>'+escH(marketFa)+'</b>: داده برای سیگنال کافی نیست.';
    var M = function(v){ return moneyText(v, s.cur); }, p = s.plan, L = [];
    L.push(SIG_ICON[s.action]+' <b>'+escH(marketFa)+': '+s.actionFa+'</b>  ·  اطمینان '+toFa(s.confidence)+'٪'+(s.action==='wait' && s.lean!=='wait' ? ' (تمایل: '+ACT_FA[s.lean]+')' : ''));
    L.push('<i>'+escH(s.why)+'</i>');
    if(p && (s.action!=='wait' || s.lean!=='wait')){
      if(p.side==='long'){
        L.push('ناحیهٔ ورود: '+M(p.entryLo)+' تا '+M(p.entryHi));
        L.push('حد ضرر: '+M(p.stop)+' ('+fmt(p.stopPct,1)+'٪)');
        L.push('هدف‌ها: '+p.targets.map(M).join(' / '));
        L.push('سود به ضرر: '+(p.rr!=null?fmt(p.rr,1):'—')+'  ·  حجم پیشنهادی: '+fmt(p.sizePct,0)+'٪ سرمایه (ریسک ۱٪)');
      } else {
        L.push('خروج/فروش در ناحیهٔ '+M(p.entryLo)+' تا '+M(p.entryHi)+' (فقط خروج از پوزیشن خرید؛ فروش استقراضی نه)');
        L.push('سطح ابطال: '+M(p.stop)+'  ·  هدف‌های نزولی: '+p.targets.map(M).join(' / '));
        L.push('خرید جدید: پیشنهاد نمی‌شود');
      }
    }
    var top = s.reasons.slice(0, opts.maxReasons || 6);
    L.push('<b>دلایل</b> (امتیاز '+(s.score>0?'+':'')+toFa(s.score)+'):');
    top.forEach(function(r){ L.push((r.w>0?'➕':r.w<0?'➖':'▫️')+' '+escH(r.text)); });
    L.push('<b>چک‌لیست</b>:');
    s.gates.forEach(function(g){ L.push((g.ok===true?'✅':g.ok===false?'❌':'➖')+' '+escH(g.label)); });
    L.push('کندل '+(s.tfName||'۴ ساعته')+' بسته‌شده: '+tehranStr(s.closeAt)+' (تهران)');
    return L.join('\n');
  }

  var API={TF_SEC:TF_SEC,TF_NAME:TF_NAME,TR_FA:TR_FA,toFa:toFa,fmt:fmt,fmtPrice:fmtPrice,fmtPct:fmtPct,moneyText:moneyText,
    parseUDF:parseUDF,parseNobitexStats:parseNobitexStats,aggregate:aggregate,closedOnly:closedOnly,
    sma:sma,ema:ema,rsi:rsi,macd:macd,atr:atr,swings:swings,levels:levels,trendRule:trendRule,trend:trend,pctPerDay:pctPerDay,
    analyze:analyze,summary:summary,summary3d:summary3d,signals4h:signals4h,diffSignals:diffSignals,eventText:eventText,
    scanHistory:scanHistory,change24h:change24h,ageText:ageText,countdown:countdown,FNG_FA:FNG_FA,
    signal:signal,backtestSignal:backtestSignal,hysteresisTh:hysteresisTh,SIG_TH:SIG_TH,SIG_TF:SIG_TF,signalTelegram:signalTelegram,SIG_DISC:SIG_DISC,SIG_ACT_FA:ACT_FA,tehranStr:tehranStr};
  if(typeof module!=='undefined' && module.exports) module.exports=API; else root.CORE=API;
})(typeof window!=='undefined'?window:this);
const C = module.exports;
const APP = 'https://samehrmj-del.github.io/btc-miniapp/';
const RAW = 'https://raw.githubusercontent.com/samehrmj-del/btc-miniapp/main/data/';
const HOSTS = ['https://apiv2.nobitex.ir', 'https://api.nobitex.ir'];
const DISC = '\n\n<i>صرفاً آموزشی؛ پیشنهاد خرید/فروش نیست.</i>';
const MK = [{ sym: 'BTCUSDT', fa: 'تتر (دلار)', cur: 'usd' }, { sym: 'BTCIRT', fa: 'تومان', cur: 'irt' }];
const RES = { '15m': 15, '1h': 60, '4h': 240, '1d': 'D' };
const SEC = { '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ICON = { up: '🟢', down: '🔴', flat: '⚪️' };

async function j(url, ms = 8000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'btc-miniapp-bot' }, cf: { cacheTtl: 30 } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function nbx(path) { let e; for (const h of HOSTS) { try { return await j(h + path); } catch (x) { e = x; } } throw e; }
async function candles(sym, tf) {
  const to = Math.floor(Date.now() / 1000), sec = SEC[tf];
  const c = C.parseUDF(await nbx(`/market/udf/history?symbol=${sym}&resolution=${RES[tf]}&from=${to - sec * 300}&to=${to}`));
  return c;
}
async function stats() { return C.parseNobitexStats(await nbx('/market/stats?srcCurrency=btc,usdt&dstCurrency=rls,usdt')); }
const live = (s, m) => m.cur === 'usd' ? (s.btcUsdt && s.btcUsdt.price) : (s.btc && s.btc.price);

const kb = (extra) => ({ inline_keyboard: [[{ text: '📊 باز کردن مینی‌اپ', web_app: { url: APP } }], ...(extra || [[
  { text: '💰 قیمت', callback_data: '/price' }, { text: '🧭 روند', callback_data: '/trend' }],
  [{ text: '۱ ساعته', callback_data: '/1h' }, { text: '۴ ساعته', callback_data: '/4h' }, { text: 'روزانه', callback_data: '/1d' }],
  [{ text: '📰 اخبار', callback_data: '/news' }, { text: '🏛 بنیادی', callback_data: '/fundamental' }, { text: '😨 ترس و طمع', callback_data: '/fear' }],
  [{ text: '🎯 سیگنال ۱س+۴س', callback_data: '/signal' }, { text: '⏱ سیگنال ۱ ساعته', callback_data: '/s1h' }, { text: '🕓 سیگنال ۴ ساعته', callback_data: '/s4h' }],
  [{ text: '🔔 اعلان‌ها', callback_data: '/alerts' }]])] });

async function cmdPrice() {
  const s = await stats(); const L = [];
  if (s.btcUsdt) L.push(`🇺🇸 بیت‌کوین/تتر: <b>${C.fmtPrice(s.btcUsdt.price, 'usd')}</b> دلار  ${C.fmtPct(s.btcUsdt.change)}`);
  if (s.btc) L.push(`🇮🇷 بیت‌کوین/تومان: <b>${C.moneyText(s.btc.price, 'irt')}</b>  ${C.fmtPct(s.btc.change)}`);
  if (s.usdt) L.push(`💵 تتر: <b>${C.fmt(s.usdt.price)}</b> تومان  ${C.fmtPct(s.usdt.change)}`);
  if (s.btc) L.push(`\nبازهٔ ۲۴ ساعت (تومان): ${C.moneyText(s.btc.low, 'irt')} تا ${C.moneyText(s.btc.high, 'irt')}`);
  return '💰 <b>قیمت لحظه‌ای (نوبیتکس)</b>\n\n' + (L.join('\n') || 'نوبیتکس در دسترس نیست.');
}
async function cmdTrend() {
  const s = await stats().catch(() => ({})); const L = ['🧭 <b>روند بیت‌کوین (EMA21/EMA50، با قیمت لحظه‌ای)</b>'];
  for (const m of MK) {
    const row = [];
    for (const tf of ['1h', '4h', '1d']) {
      try { const a = C.analyze(await candles(m.sym, tf), live(s, m)); row.push(`${C.TF_NAME[tf]}: ${ICON[a.trend] || ''} ${C.TR_FA[a.trend] || '—'}`); }
      catch (e) { row.push(`${C.TF_NAME[tf]}: —`); }
    }
    L.push(`\n<b>${m.fa}</b>\n` + row.join('\n'));
  }
  return L.join('\n') + DISC;
}
async function cmdTF(tf) {
  const s = await stats().catch(() => ({})); const L = [`📈 <b>تحلیل ${C.TF_NAME[tf]}</b>`];
  for (const m of MK) {
    try {
      const a = C.analyze(await candles(m.sym, tf), live(s, m)); const cur = m.cur; const F = v => cur === 'usd' ? C.fmtPrice(v, cur) : C.moneyText(v, cur);
      L.push(`\n<b>${m.fa}</b> ${ICON[a.trend] || ''}\nقیمت: ${C.moneyText(a.price, cur)}\nEMA9: ${F(a.ema9)}\nEMA21: ${F(a.ema21)}\nEMA50: ${F(a.ema50)}\nRSI: ${C.fmt(a.rsi, 1)} | ATR: ${F(a.atr)}` +
        (a.macd ? `\nMACD: ${a.macd.line >= a.macd.signal ? 'بالای' : 'زیر'} سیگنال، هیستوگرام ${a.macd.rising ? 'رو به افزایش' : 'رو به کاهش'}` : '') +
        `\nحمایت: ${a.support != null ? C.moneyText(a.support, cur) : '—'} | مقاومت: ${a.resistance != null ? C.moneyText(a.resistance, cur) : '—'}\n<i>${esc(C.summary(a, tf, cur))}</i>`);
    } catch (e) { L.push(`\n<b>${m.fa}</b>: داده در دسترس نیست.`); }
  }
  return L.join('\n') + DISC;
}
// trade signals: 1H = trading timeframe (4H trend filter, 15m timing); 4H = swing view (1D filter, 1H timing)
async function sigData() {
  const [mk, fd] = await Promise.all([j(RAW + 'market.json').catch(() => ({})), j(RAW + 'fundamental.json').catch(() => ({}))]);
  return { fng: mk.fearGreed && mk.fearGreed.value, fd, now: Math.floor(Date.now() / 1000) };
}
async function sigFor(m, tf, d) {
  const need = tf === '1h' ? ['1h', '4h', '15m'] : ['4h', '1d', '1h'];
  const got = await Promise.all(need.map(t => candles(m.sym, t).catch(e => { if (t === '15m') return []; throw e; })));
  const ctx = { now: d.now, cur: m.cur, fng: d.fng, biasKey: d.fd.biasKey, events: d.fd.events };
  need.forEach((t, i) => { ctx['c' + t] = got[i]; });
  return C.signal(ctx, { tf });
}
const SIG_HEAD = { '1h': '⏱ <b>پیشنهاد معاملاتی ۱ ساعته (تایم معامله؛ فیلتر روند: ۴ ساعته)</b>', '4h': '🕓 <b>پیشنهاد معاملاتی ۴ ساعته (فیلتر روند: روزانه)</b>' };
const SIG_NOTE = '\nروی نوبیتکس معمولاً فروش استقراضی نداری؛ «فروش» یعنی خروج از پوزیشن خرید یا خرید نکردن.';
async function cmdSignalTF(tf) {
  const d = await sigData(), L = [SIG_HEAD[tf]];
  for (const m of MK) {
    try { L.push('\n' + C.signalTelegram(await sigFor(m, tf, d), 'بیت‌کوین/' + m.fa)); }
    catch (e) { L.push(`\n<b>${m.fa}</b>: داده در دسترس نیست.`); }
  }
  L.push(SIG_NOTE);
  return L.join('\n') + '\n\n<i>' + C.SIG_DISC + '</i>';
}
const SIG_IC = { buy: '🟢', sell: '🔴', wait: '⚪️' };
async function cmdSignal() { // full 1H boxes + one-line 4H summary per market
  const d = await sigData(), L = [SIG_HEAD['1h']];
  const s4 = await Promise.all(MK.map(m => sigFor(m, '4h', d).catch(() => null)));
  for (const m of MK) {
    try { L.push('\n' + C.signalTelegram(await sigFor(m, '1h', d), 'بیت‌کوین/' + m.fa, { maxReasons: 5 })); }
    catch (e) { L.push(`\n<b>${m.fa}</b>: داده در دسترس نیست.`); }
  }
  L.push('\n🕓 <b>خلاصهٔ ۴ ساعته</b> (روند بزرگ‌تر)');
  MK.forEach((m, i) => { const s = s4[i];
    L.push(s ? `${SIG_IC[s.action]} ${m.fa}: <b>${s.actionFa}</b> · اطمینان ${C.toFa(s.confidence)}٪ · امتیاز ${s.score > 0 ? '+' : ''}${C.toFa(s.score)}` +
      (s.action === 'wait' && s.lean !== 'wait' ? ` (تمایل: ${C.SIG_ACT_FA[s.lean]})` : '') : `${m.fa}: داده در دسترس نیست.`); });
  L.push('\nجزئیات کامل: /s1h (۱ ساعته) · /s4h (۴ ساعته)', SIG_NOTE);
  return L.join('\n') + '\n\n<i>' + C.SIG_DISC + '</i>';
}
async function cmdNews() {
  const d = await j(RAW + 'news.json'); const it = (d.items || []).slice(0, 7);
  return '📰 <b>تازه‌ترین اخبار</b>\n\n' + it.map((x, i) => `${C.toFa(i + 1)}. <a href="${esc(x.link)}">${esc(x.title)}</a>${x.source ? ' — ' + esc(x.source) : ''}`).join('\n');
}
async function cmdFund() {
  const d = await j(RAW + 'fundamental.json'); const now = Date.now() / 1000;
  const ev = (d.events || []).map(e => `• ${esc(e.title)} — ${esc(e.when || '')}${e.at ? ' (' + C.countdown(Date.parse(e.at) / 1000 - now) + ')' : ''}`).join('\n');
  return `🏛 <b>تحلیل بنیادی</b>\nجهت کلی: <b>${esc(d.bias || '—')}</b>\n${esc(d.biasLine || '')}\n\n<b>ETF:</b> ${esc(d.etf || '—')}\n\n<b>کلان:</b> ${esc(d.macro || '—')}\n\n<b>آن‌چین:</b> ${esc(d.onchain || '—')}\n\n<b>رویدادهای پیش رو</b>\n${ev}` + DISC;
}
async function cmdFear() {
  const d = await j(RAW + 'market.json'); const f = d.fearGreed || {};
  const h = (f.history || []).slice(0, 6).map(x => C.toFa(x.value)).join('، ');
  return `😨 <b>شاخص ترس و طمع</b>\n\nامروز: <b>${C.toFa(f.value ?? '—')}</b> — ${C.FNG_FA[f.classification] || f.classification || ''}\nروزهای قبل: ${h}`;
}
async function cmdAlerts() {
  const d = await j(RAW + 'alert-state.json'); const L = ['🔔 <b>اعلان‌ها</b>', ''];
  for (const m of MK) { const s = (d.markets || {})[m.sym]; if (s) L.push(`${m.fa}: روند فعلی ${ICON[s.trend] || ''} ${C.TR_FA[s.trend] || '—'}`); }
  const h = (d.history || []).slice(0, 5);
  L.push('', h.length ? '<b>آخرین اعلان‌ها:</b>\n' + h.map(x => '• ' + esc(x.text)).join('\n') : 'هنوز اعلانی ثبت نشده.');
  L.push('', 'وقتی روند ۴ ساعته عوض شود، EMA9×21 یا EMA21×50 تقاطع بدهند، یا سیگنال معاملاتی ۴ ساعته یا ۱ ساعته تغییر کند (مثلاً صبر→خرید)، خودکار همین‌جا پیام می‌آید (هر ۱۵ دقیقه بررسی می‌شود؛ برای ۱ ساعته دست‌کم ۲ ساعت فاصله بین دو اعلان هر بازار).');
  return L.join('\n');
}
const HELP = '👋 <b>سلام! ربات تحلیل بیت‌کوین</b>\n\nداده‌ها از نوبیتکس (تتر و تومان).\n\n/price قیمت لحظه‌ای\n/trend روند همهٔ تایم‌فریم‌ها\n/1h /4h /1d تحلیل کامل هر تایم\n/news اخبار\n/fundamental تحلیل بنیادی و رویدادها\n/fear شاخص ترس و طمع\n/signal پیشنهاد معاملاتی ۱ ساعته + خلاصهٔ ۴ ساعته\n/s1h سیگنال کامل ۱ ساعته\n/s4h سیگنال کامل ۴ ساعته\n/alerts وضعیت و آخرین اعلان‌ها\n/app باز کردن مینی‌اپ\n\nیا از دکمه‌های زیر استفاده کن.';

async function route(cmd) {
  cmd = (cmd || '').trim().split(/\s|@/)[0].toLowerCase();
  switch (cmd) {
    case '/start': case '/help': case '/menu': return HELP;
    case '/app': return '📊 برای باز کردن مینی‌اپ دکمهٔ زیر را بزن.';
    case '/price': return cmdPrice();
    case '/trend': return cmdTrend();
    case '/1h': return cmdTF('1h'); case '/4h': return cmdTF('4h'); case '/1d': return cmdTF('1d');
    case '/news': return cmdNews();
    case '/fundamental': case '/fund': return cmdFund();
    case '/fear': return cmdFear();
    case '/alerts': return cmdAlerts();
    case '/signal': case '/signals': return cmdSignal();
    case '/s1h': case '/signal1h': return cmdSignalTF('1h');
    case '/s4h': case '/signal4h': return cmdSignalTF('4h');
    default: return 'دستور ناشناخته است.\n\n' + HELP;
  }
}

// ---- public market-data proxy for the mini app (Binance/Coinbase are unreachable from Iran) ----
// GET /api/klines?symbol=BTCUSDT&interval=1h&limit=N  -> Binance kline array format
// GET /api/ticker24h?symbol=BTCUSDT                    -> Binance 24hr ticker fields
// Order: data-api.binance.vision -> api.exchange.coinbase.com -> OKX -> Bitstamp. Cached 30-60s in caches.default. CORS *.
const PX_IV = { '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '3d': 259200 };
const PX_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Expose-Headers': 'X-Source' };
async function pxJ(url, ms = 6000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'btc-miniapp-bot', 'Accept': 'application/json' } });
  if (!r.ok) throw new Error(url.split('/')[2] + ' HTTP ' + r.status);
  return r.json();
}
const pxK = (tSec, o, h, l, c, v, sec) => [tSec * 1000, String(o), String(h), String(l), String(c), String(v || 0), tSec * 1000 + sec * 1000 - 1, '0', 0, '0', '0', '0'];
function pxAgg(rows, sec) { // rows: [{t,o,h,l,c,v}] ascending -> buckets of sec aligned to epoch (as Binance)
  const out = []; let cur = null;
  for (const x of rows) { const b = Math.floor(x.t / sec) * sec;
    if (!cur || cur.t !== b) { cur = { t: b, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v || 0 }; out.push(cur); }
    else { cur.h = Math.max(cur.h, x.h); cur.l = Math.min(cur.l, x.l); cur.c = x.c; cur.v += x.v || 0; } }
  return out;
}
async function pxBinanceK(iv, limit) {
  const a = await pxJ(`https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=${iv}&limit=${limit}`);
  if (!Array.isArray(a) || !a.length) throw new Error('binance empty'); return a;
}
async function pxCoinbaseK(iv, limit) { // granularities: 900, 3600, 86400 (4h/3d aggregated); 300 per page
  const base = { '15m': 900, '1h': 3600, '4h': 3600, '1d': 86400, '3d': 86400 }[iv], sec = PX_IV[iv];
  const need = Math.min(1500, Math.ceil(limit * sec / base) + sec / base), pages = Math.min(5, Math.ceil(need / 300));
  const now = Math.floor(Date.now() / 1000), m = {};
  const res = await Promise.all(Array.from({ length: pages }, (_, i) => { const end = now - i * base * 300, st = end - base * 300;
    return pxJ(`https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=${base}&start=${new Date(st * 1000).toISOString()}&end=${new Date(end * 1000).toISOString()}`); }));
  res.forEach(a => a.forEach(k => { m[k[0]] = { t: k[0], o: +k[3], h: +k[2], l: +k[1], c: +k[4], v: +k[5] }; }));
  let rows = Object.values(m).sort((a, b) => a.t - b.t); if (!rows.length) throw new Error('coinbase empty');
  if (sec !== base) { rows = pxAgg(rows, sec); rows.shift(); } // drop the leading partial bucket
  return rows.slice(-limit).map(x => pxK(x.t, x.o, x.h, x.l, x.c, x.v, sec));
}
async function pxOkxK(iv, limit) { // newest first, 300 per page, paged with `after`
  const bar = { '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1Dutc', '3d': '3Dutc' }[iv], sec = PX_IV[iv], m = {};
  let after = '';
  for (let p = 0; p < 4 && Object.keys(m).length < limit; p++) {
    const u = `https://www.okx.com/api/v5/market/candles?instId=BTC-USDT&bar=${bar}&limit=300${after ? '&after=' + after : ''}`;
    let j; for (let t = 0; ; t++) { try { j = await pxJ(u); break; } catch (e) {
      if (t < 2 && /HTTP 429/.test(e.message)) { await new Promise(r => setTimeout(r, 400 * (t + 1))); continue; }
      if (p > 0 && Object.keys(m).length >= 100) { j = null; break; } throw e; } }
    if (!j) break;
    if (!j || j.code !== '0' || !j.data || !j.data.length) break;
    j.data.forEach(k => { m[k[0]] = pxK(Math.floor(+k[0] / 1000), k[1], k[2], k[3], k[4], k[5], sec); });
    after = j.data[j.data.length - 1][0];
  }
  const rows = Object.values(m).sort((a, b) => a[0] - b[0]); if (!rows.length) throw new Error('okx empty');
  return rows.slice(-limit);
}
async function pxBitstampK(iv, limit) { // ascending; steps include 3d; up to 1000
  const sec = PX_IV[iv], j = await pxJ(`https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=${sec}&limit=${limit}`);
  const a = j && j.data && j.data.ohlc; if (!a || !a.length) throw new Error('bitstamp empty');
  return a.map(k => pxK(+k.timestamp, k.open, k.high, k.low, k.close, k.volume, sec));
}
async function pxTicker() {
  const srcs = [
    ['binance', async () => { const j = await pxJ('https://data-api.binance.vision/api/v3/ticker/24hr?symbol=BTCUSDT');
      if (!(+j.lastPrice > 0)) throw new Error('binance ticker'); return j; }],
    ['coinbase', async () => { const j = await pxJ('https://api.exchange.coinbase.com/products/BTC-USD/stats'); const last = +j.last, open = +j.open;
      if (!(last > 0)) throw new Error('coinbase ticker');
      return { symbol: 'BTCUSDT', lastPrice: String(last), openPrice: String(open), highPrice: j.high, lowPrice: j.low, volume: j.volume,
        priceChange: String(last - open), priceChangePercent: String(((last / open - 1) * 100).toFixed(3)) }; }],
    ['okx', async () => { const j = await pxJ('https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT'); const d = j && j.data && j.data[0];
      if (!d || !(+d.last > 0)) throw new Error('okx ticker'); const last = +d.last, open = +d.open24h;
      return { symbol: 'BTCUSDT', lastPrice: d.last, openPrice: d.open24h, highPrice: d.high24h, lowPrice: d.low24h, volume: d.vol24h,
        priceChange: String(last - open), priceChangePercent: String(((last / open - 1) * 100).toFixed(3)) }; }],
    ['bitstamp', async () => { const j = await pxJ('https://www.bitstamp.net/api/v2/ticker/btcusd/'); const last = +j.last, open = +j.open_24;
      if (!(last > 0)) throw new Error('bitstamp ticker');
      return { symbol: 'BTCUSDT', lastPrice: j.last, openPrice: j.open_24, highPrice: j.high, lowPrice: j.low, volume: j.volume,
        priceChange: String(last - open), priceChangePercent: String(((last / open - 1) * 100).toFixed(3)) }; }]];
  const errs = []; for (const [n, f] of srcs) { try { return [n, await f(), errs]; } catch (e) { errs.push(n + ': ' + (e && e.message)); } } throw new Error(errs.join('; '));
}
async function pxKlines(iv, limit) {
  const errs = []; for (const [n, f] of [['binance', pxBinanceK], ['coinbase', pxCoinbaseK], ['okx', pxOkxK], ['bitstamp', pxBitstampK]]) {
    try { return [n, await f(iv, limit), errs]; } catch (e) { errs.push(n + ': ' + (e && e.message)); } } throw new Error(errs.join('; '));
}
async function proxyApi(req, url, ctx) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...PX_CORS, 'Access-Control-Max-Age': '86400' } });
  const bad = (msg, st = 400) => new Response(JSON.stringify({ error: msg }), { status: st, headers: { ...PX_CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const sym = (url.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  if (sym !== 'BTCUSDT') return bad('only symbol=BTCUSDT is supported');
  let key, ttl, job;
  if (url.pathname === '/api/klines') {
    const iv = url.searchParams.get('interval') || '1h', limit = Math.max(1, Math.min(1000, parseInt(url.searchParams.get('limit') || '500', 10) || 500));
    if (!PX_IV[iv]) return bad('interval must be one of ' + Object.keys(PX_IV).join(','));
    key = `${url.origin}/api/klines?symbol=BTCUSDT&interval=${iv}&limit=${limit}`; ttl = PX_IV[iv] <= 3600 ? 30 : 60; job = () => pxKlines(iv, limit);
  } else { key = `${url.origin}/api/ticker24h?symbol=BTCUSDT`; ttl = 30; job = pxTicker; }
  const cache = caches.default, ck = new Request(key, { method: 'GET' });
  const hit = await cache.match(ck);
  if (hit) { const r = new Response(hit.body, hit); r.headers.set('X-Cache', 'HIT'); return r; }
  try {
    const [src, data, errs] = await job();
    const r = new Response(JSON.stringify(data), { headers: { ...PX_CORS, 'content-type': 'application/json', 'cache-control': 'public, max-age=' + ttl, 'X-Source': src, 'X-Cache': 'MISS' } });
    if (errs && errs.length) r.headers.set('X-Skipped', errs.join('; ').slice(0, 300));
    ctx.waitUntil(cache.put(ck, r.clone()));
    return r;
  } catch (e) { return bad('all upstream sources failed: ' + (e && e.message), 502); }
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'GET' || req.method === 'OPTIONS') {
      const url = new URL(req.url);
      if (url.pathname === '/api/klines' || url.pathname === '/api/ticker24h') return proxyApi(req, url, ctx);
    }
    if (req.method !== 'POST') return new Response('ok');
    if (env.WEBHOOK_SECRET && req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
    const u = await req.json().catch(() => ({}));
    let chat, cmd, cbId;
    if (u.message && u.message.text) { chat = u.message.chat.id; cmd = u.message.text.startsWith('/') ? u.message.text : '/help'; }
    else if (u.callback_query) { chat = u.callback_query.message && u.callback_query.message.chat.id; cmd = u.callback_query.data; cbId = u.callback_query.id; }
    if (!chat) return new Response('ok');
    let text;
    try { text = await route(cmd); } catch (e) { text = 'الان نتوانستم داده را بگیرم؛ چند لحظه بعد دوباره امتحان کن.'; }
    // Webhook-reply: Telegram executes this method; no bot token stored in the worker.
    // (callback queries: answered implicitly by the new message; spinner times out on its own)
    return new Response(JSON.stringify({ method: 'sendMessage', chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: kb() }),
      { headers: { 'content-type': 'application/json' } });
  },
  // Cron Trigger: GitHub's own schedule never fires for this repo, so the worker dispatches the workflows.
  async scheduled(ev, env, ctx) {
    if (!env.GH_TOKEN) return;
    const wf = ev.cron === '12 * * * *' ? 'news.yml' : 'alerts.yml';
    ctx.waitUntil(fetch('https://api.github.com/repos/samehrmj-del/btc-miniapp/actions/workflows/' + wf + '/dispatches', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + env.GH_TOKEN, 'Accept': 'application/vnd.github+json', 'User-Agent': 'btc-miniapp-bot', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify({ ref: 'main' })
    }));
  }
};
