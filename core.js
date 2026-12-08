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
    return j.t.map(function(t,i){ var x={t:+t,o:+j.o[i],h:+j.h[i],l:+j.l[i],c:+j.c[i]}; if(j.v) x.v=+j.v[i]||0; return x; });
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
      if(!cur || cur.t!==b){ cur={t:b,o:x.o,h:x.h,l:x.l,c:x.c,v:x.v,n:1}; out.push(cur); }
      else { cur.h=Math.max(cur.h,x.h); cur.l=Math.min(cur.l,x.l); cur.c=x.c; if(cur.v!=null && x.v!=null) cur.v+=x.v; else cur.v=undefined; cur.n++; }
    });
    if(dropFirstPartial && out.length && out[0].n < Math.round(period/step)) out.shift();
    return out.map(function(x){ var y={t:x.t,o:x.o,h:x.h,l:x.l,c:x.c}; if(x.v!=null) y.v=x.v; return y; });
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
  // confirmed 1H regime: flips only when 2 consecutive CLOSED 1H candles agree (price vs EMA21/50 and EMA9 vs EMA21)
  function regimeScan(candles){
    var cl=candles.map(function(x){return x.c;}), e9=ema(cl,9), e21=ema(cl,21), e50=ema(cl,50), reg=null, out=[], prevSide=null;
    for(var i=0;i<cl.length;i++){
      if(e9[i]==null||e21[i]==null||e50[i]==null){ prevSide=null; continue; }
      var tr=trendRule(cl[i],e21[i],e50[i]), side = (tr==='up'&&e9[i]>e21[i])?'up':(tr==='down'&&e9[i]<e21[i])?'down':null;
      if(side && side===prevSide && side!==reg){ out.push({t:candles[i].t, from:reg, to:side, close:cl[i], ema21:e21[i], ema50:e50[i]}); reg=side; }
      prevSide=side;
    }
    return {regime:reg, flips:out};
  }
  function regime1h(candles, nowSec){
    var c=closedOnly(candles, 3600, nowSec==null?Math.floor(Date.now()/1000):nowSec); if(c.length<80) return null;
    var r=regimeScan(c), last=r.flips[r.flips.length-1]||null;
    return {t:c[c.length-1].t, regime:r.regime, close:c[c.length-1].c, last:last};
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

  // ---- English helpers (used only by /en/; Persian output above is unchanged) ----
  var TR_EN = {up:'up',down:'down',flat:'sideways'};
  var TF_EN = {'1h':'1H','4h':'4H','1d':'daily','3d':'3-day','15m':'15m'};
  function fmtEn(n, dec){
    if(n==null || !isFinite(n)) return '—';
    dec = dec==null ? 0 : dec;
    return Number(n).toLocaleString('en-US',{minimumFractionDigits:dec, maximumFractionDigits:dec});
  }
  function moneyEn(v){ if(v==null || !isFinite(v)) return '—'; var d=Math.abs(v)<1000?2:0; return (v<0?'-$':'$')+fmtEn(Math.abs(v),d); }
  function fmtPctEn(p){ if(p==null || !isFinite(p)) return '—'; return (p>0?'▲ ':p<0?'▼ ':'') + fmtEn(Math.abs(p),2) + '%'; }
  function ageTextEn(sec){
    if(sec<60) return 'just now';
    var m=Math.floor(sec/60); if(m<60) return m+' min ago';
    var h=Math.floor(m/60); if(h<48) return h+' h ago';
    return Math.floor(h/24)+' days ago';
  }
  function countdownEn(sec){
    if(sec<=0) return 'passed';
    var d=Math.floor(sec/86400), h=Math.floor(sec%86400/3600), m=Math.floor(sec%3600/60);
    if(d>0) return 'in '+d+'d '+h+'h';
    if(h>0) return 'in '+h+'h '+m+'m';
    return 'in '+Math.max(1,m)+'m';
  }
  function summaryEn(a, tf, other){
    if(!a) return '';
    var s='', name=TF_EN[tf]||tf;
    if(a.trend) s+='The '+name+' trend is '+TR_EN[a.trend]+'. ';
    else s+='Not enough data to judge the '+name+' trend. ';
    if(a.ema21!=null && a.ema50!=null){
      var p21=a.price>a.ema21, p50=a.price>a.ema50;
      if(p21===p50) s+='Price is '+(p21?'above':'below')+' EMA 21 and EMA 50. ';
      else s+='Price is '+(p21?'above':'below')+' EMA 21 and '+(p50?'above':'below')+' EMA 50. ';
    }
    var parts=[];
    if(a.rsi!=null){
      var rt=fmtEn(a.rsi,1);
      parts.push(a.rsi>=70 ? 'RSI '+rt+' is overbought' : a.rsi<=30 ? 'RSI '+rt+' is oversold' : 'RSI '+rt+' is '+(a.rsi>=50?'above':'below')+' 50');
    }
    if(a.macd){
      var mm='MACD is '+(a.macd.line>=a.macd.signal?'above':'below')+' its signal line';
      if(a.macd.rising!=null) mm+=' with the histogram '+(a.macd.rising?'rising':'falling');
      parts.push(mm);
    }
    if(parts.length) s+=parts.join(', and ')+'. ';
    if(a.support!=null && a.resistance!=null) s+='Nearest support is '+moneyEn(a.support)+' and resistance '+moneyEn(a.resistance)+'.';
    else if(a.support!=null) s+='Nearest support is '+moneyEn(a.support)+'; no nearby resistance in the data.';
    else if(a.resistance!=null) s+='Nearest resistance is '+moneyEn(a.resistance)+'; no nearby support in the data.';
    if(other && other.trend && a.trend)
      s+=' This timeframe is '+(other.trend===a.trend?'aligned':'not aligned')+' with the '+(TF_EN[other.tf]||other.tf)+' trend.';
    return s.trim();
  }
  function summary3dEn(a, ppd){
    if(!a) return '';
    var dir = ppd==null ? null : ppd>0.1 ? 'up' : ppd<-0.1 ? 'down' : 'roughly flat';
    var s='On the 3-day chart, ';
    s+= dir ? 'the 30-day trend is '+dir+' (about '+(ppd<0?'-':'')+fmtEn(Math.abs(ppd),2)+'% per day)' : 'the 30-day slope is not available';
    if(a.rsi!=null) s+= a.rsi>=70 ? ' and RSI '+fmtEn(a.rsi,1)+' is overbought' : a.rsi<=30 ? ' and RSI '+fmtEn(a.rsi,1)+' is oversold' : ' and RSI is '+fmtEn(a.rsi,1);
    s+='. ';
    if(a.trend) s+='By price vs the 3-day EMA 21 and EMA 50, the trend is '+TR_EN[a.trend]+'. ';
    if(a.support!=null) s+='3-day support is '+moneyEn(a.support);
    if(a.resistance!=null) s+=(a.support!=null?' and resistance ':'3-day resistance is ')+moneyEn(a.resistance);
    if(a.support!=null || a.resistance!=null) s+='.';
    return s.trim();
  }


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
  var ACT_EN = {buy:'Buy', sell:'Sell / exit position', wait:'Wait'};
  var EVENT_RX = /فدرال|نرخ بهره|FOMC|Fed\b|CPI|تورم/i;
  var SIG_TF_EN = {'4h':{name:'4H', hName:'daily', lName:'1H', evIn:'in the next 24h'}, '1h':{name:'1H', hName:'4H', lName:'15m', evIn:'within 2h ahead or 1h past'}};
  var SIG_TF = {
    '4h': {tf:'4h', sec:14400, key:'c4h', name:'۴ ساعته', hKey:'c1d', hSec:86400, hName:'روزانه', hTf:'1d', lKey:'c1h', lSec:3600, lName:'۱ ساعته', lTf:'1h',
           evBefore:86400, evAfter:3600, evIn:'در ۲۴ ساعت آینده', tk:{h:'d1', p:'h4', l:'h1'}},
    '1h': {tf:'1h', sec:3600, key:'c1h', name:'۱ ساعته', hKey:'c4h', hSec:14400, hName:'۴ ساعته', hTf:'4h', lKey:'c15m', lSec:900, lName:'۱۵ دقیقه‌ای', lTf:'15m',
           evBefore:7200, evAfter:3600, evIn:'در ۲ ساعت آینده یا ۱ ساعت گذشته', tk:{h:'h4', p:'h1', l:'m15'}, minBuy:50}
  };
  function sliceClosed(c, sec, now){ return c && c.length ? closedOnly(c, sec, now) : []; }
  function signal(ctx, opts){
    var F = SIG_TF[(opts && opts.tf) || ctx.tf || '4h'] || SIG_TF['4h'];
    var now = ctx.now==null ? Math.floor(Date.now()/1000) : ctx.now, cur = ctx.cur || 'usd';
    var EN = ctx.lang==='en', FE = SIG_TF_EN[F.tf], ME = moneyEn, fE = fmtEn;
    function T(fa, en){ return EN ? en : fa; }
    var c4 = sliceClosed(ctx[F.key], F.sec, now), cD = sliceClosed(ctx[F.hKey], F.hSec, now), cH = sliceClosed(ctx[F.lKey], F.lSec, now);
    if(c4.length < 60) return null;
    var a4 = analyze(c4), aD = cD.length >= 50 ? analyze(cD) : null, aH = cH.length >= 50 ? analyze(cH) : null;
    var M = function(v){ return moneyText(v, cur); };
    var MV = function(v){ return cur==='irt' ? fmt(v/1e6,0)+' میلیون' : fmt(v,0); };
    var P = F.name, HN = F.hName, PE = FE.name, HE = FE.hName;
    var px = a4.price, at = a4.atr, R = [], score = 0;
    function add(w, text){ score += w; R.push({w:w, text:text}); }
    // 1) higher-timeframe trend
    var tD = aD && aD.trend, t4 = a4.trend, tH = aH && aH.trend;
    if(tD) add(tD==='up'?SIG_W.d1:tD==='down'?-SIG_W.d1:0, T('روند '+HN+' '+TR_FA[tD]+' است (بستهٔ '+HN+' '+M(aD.price)+'، EMA21 '+M(aD.ema21)+'، EMA50 '+M(aD.ema50)+')',
      HE.charAt(0).toUpperCase()+HE.slice(1)+' trend is '+TR_EN[tD]+' ('+HE+' close '+ME(aD.price)+', EMA21 '+ME(aD.ema21)+', EMA50 '+ME(aD.ema50)+')'));
    add(t4==='up'?SIG_W.h4:t4==='down'?-SIG_W.h4:0, T('روند '+P+' '+TR_FA[t4]+' است (قیمت '+M(px)+'، EMA21 '+M(a4.ema21)+'، EMA50 '+M(a4.ema50)+')',
      PE+' trend is '+TR_EN[t4]+' (price '+ME(px)+', EMA21 '+ME(a4.ema21)+', EMA50 '+ME(a4.ema50)+')'));
    // 2) EMA9/21 cross state (+ how fresh)
    var cl = c4.map(function(x){return x.c;}), e9 = a4.series.ema9, e21 = a4.series.ema21, n = cl.length, age = 0;
    var side = e9[n-1] >= e21[n-1] ? 1 : -1;
    while(age < 30 && n-2-age >= 0 && e9[n-2-age]!=null && e21[n-2-age]!=null && (e9[n-2-age] >= e21[n-2-age] ? 1 : -1) === side) age++;
    add(side*SIG_W.x921, T('EMA9 '+(side>0?'بالای':'زیر')+' EMA21 است'+(age < 3 ? ' (تقاطع '+(side>0?'صعودی':'نزولی')+' تازه، '+toFa(age+1)+' کندل پیش)' : ''),
      'EMA9 is '+(side>0?'above':'below')+' EMA21'+(age < 3 ? ' (fresh '+(side>0?'bullish':'bearish')+' cross, '+(age+1)+' candle'+(age?'s':'')+' ago)' : '')));
    // 3) MACD
    var mc = a4.macd;
    if(mc){
      var above = mc.line >= mc.signal;
      add(above?SIG_W.macd:-SIG_W.macd, T('MACD '+(above?'بالای':'زیر')+' خط سیگنال است (MACD '+MV(mc.line)+'، سیگنال '+MV(mc.signal)+')',
        'MACD is '+(above?'above':'below')+' its signal line (MACD '+fE(mc.line,0)+', signal '+fE(mc.signal,0)+')'));
      if(mc.rising!=null) add(mc.rising?SIG_W.hist:-SIG_W.hist, T('هیستوگرام MACD رو به '+(mc.rising?'افزایش':'کاهش')+' است ('+MV(mc.prev)+' ← '+MV(mc.hist)+')',
        'MACD histogram is '+(mc.rising?'rising':'falling')+' ('+fE(mc.prev,0)+' → '+fE(mc.hist,0)+')'));
    }
    // 4) RSI
    var rv = a4.rsi;
    if(rv!=null){
      if(rv < 30) add(SIG_W.rsi, T('RSI '+P+' '+fmt(rv,1)+' در اشباع فروش (زیر ۳۰) است؛ احتمال برگشت', PE+' RSI '+fE(rv,1)+' is oversold (below 30); bounce possible'));
      else if(rv > 70) add(-SIG_W.rsi, T('RSI '+P+' '+fmt(rv,1)+' در اشباع خرید (بالای ۷۰) است؛ ریسک اصلاح', PE+' RSI '+fE(rv,1)+' is overbought (above 70); pullback risk'));
      else add(rv>=50?SIG_W.rsi50:-SIG_W.rsi50, T('RSI '+P+' '+fmt(rv,1)+' '+(rv>=50?'بالای':'زیر')+' خط ۵۰ است', PE+' RSI '+fE(rv,1)+' is '+(rv>=50?'above':'below')+' 50'));
    }
    // 5) location vs support / resistance (ATR units)
    var dS = (a4.support!=null && at) ? (px - a4.support)/at : null, dR = (a4.resistance!=null && at) ? (a4.resistance - px)/at : null;
    if(dS!=null && dS <= 1) add(SIG_W.sr, T('قیمت نزدیک حمایت '+M(a4.support)+' است ('+fmt(dS,1)+' برابر ATR)', 'Price is near support '+ME(a4.support)+' ('+fE(dS,1)+'× ATR)'));
    else if(dR!=null && dR <= 1) add(-SIG_W.sr, T('قیمت نزدیک مقاومت '+M(a4.resistance)+' است ('+fmt(dR,1)+' برابر ATR)', 'Price is near resistance '+ME(a4.resistance)+' ('+fE(dR,1)+'× ATR)'));
    // 6) lower-TF timing
    if(tH) add(tH==='up'?SIG_W.h1:tH==='down'?-SIG_W.h1:0, T('روند '+F.lName+' (زمان‌بندی) '+TR_FA[tH]+' است', FE.lName+' trend (timing) is '+TR_EN[tH]));
    // 7) sentiment & fundamentals (small weights)
    if(ctx.fng!=null && isFinite(ctx.fng)){
      if(ctx.fng <= 20) add(SIG_W.fng, T('شاخص ترس و طمع '+toFa(ctx.fng)+' (ترس شدید)؛ نگاه خلاف جمع، وزن کم', 'Fear & Greed '+ctx.fng+' (extreme fear); contrarian, low weight'));
      else if(ctx.fng >= 80) add(-SIG_W.fng, T('شاخص ترس و طمع '+toFa(ctx.fng)+' (طمع شدید)؛ نگاه خلاف جمع، وزن کم', 'Fear & Greed '+ctx.fng+' (extreme greed); contrarian, low weight'));
    }
    if(ctx.biasKey==='up' || ctx.biasKey==='down') add(ctx.biasKey==='up'?SIG_W.fund:-SIG_W.fund, T('جهت کلی تحلیل بنیادی '+TR_FA[ctx.biasKey]+' است (وزن کم)', 'Overall fundamental bias is '+(ctx.biasKey==='up'?'bullish':'bearish')+' (low weight)'));
    R = R.filter(function(r){ return r.w!==0 || (EN ? /trend/i.test(r.text) : /روند/.test(r.text)); }).sort(function(x,y){ return Math.abs(y.w)-Math.abs(x.w); });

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
    var evOk = T('رویداد مهم (فدرال رزرو/CPI) '+F.evIn+' نیست', 'No major event (Fed/CPI) '+FE.evIn),
      evBad = T('رویداد مهم '+F.evIn+': '+evs.map(function(e){return e.title;}).join('، '), 'Major event '+FE.evIn+': '+evs.map(function(e){return e.title;}).join(', '));
    // discipline gates
    var G = [];
    if(lean==='buy'){
      G.push({key:'trend', ok: hUp && t4==='up', label: T(ctx.noHtf ? 'روند '+P+' صعودی (بدون فیلتر '+HN+')' : 'هم‌جهتی با روند '+HN+' ('+HN+' و '+P+' هر دو صعودی)',
        ctx.noHtf ? PE+' trend up (no '+HE+' filter)' : 'Aligned with the '+HE+' trend ('+HE+' and '+PE+' both up)')});
      G.push({key:'rr', ok: !!plan && plan.rr!=null && plan.rr >= 2, label:T('نسبت سود به ضرر تا مقاومت دست‌کم ۲'+(!plan ? '' : plan.openSky ? ' (مقاومتی بالای قیمت نیست؛ هدف ۲R)' : ' (الان '+fmt(plan.rr,1)+')'),
        'Reward:risk to resistance at least 2'+(!plan ? '' : plan.openSky ? ' (no resistance above; 2R target)' : ' (now '+fE(plan.rr,1)+')'))});
      G.push({key:'event', ok: !evs.length, label: evs.length ? evBad : evOk});
      G.push({key:'stop', ok: !!plan && plan.stop > 0 && plan.stop < px, label:T('حد ضرر مشخص است', 'Stop-loss is defined')});
      // 1H: buy only on strong confluence (backtest 2026-12-08: score >= 50 lifted toman win rate 50% -> 59%)
      if(F.minBuy) G.push({key:'strength', ok: score >= F.minBuy, label:T('امتیاز هم‌گرایی دست‌کم '+toFa(F.minBuy)+' (الان '+toFa(score)+')', 'Confluence score at least '+F.minBuy+' (now '+score+')')});
    } else if(lean==='sell'){
      G.push({key:'trend', ok: t4==='down' && hNotUp, label:T('هم‌جهتی با روند '+HN+' ('+P+' نزولی و '+HN+' صعودی نیست)', 'Aligned with the '+HE+' trend ('+PE+' down and '+HE+' not up)')});
      G.push({key:'rr', ok:null, label:T('نسبت سود به ضرر: برای خروج از پوزیشن لازم نیست', 'Reward:risk: not required to exit a position')});
      G.push({key:'event', ok:null, label: evs.length ? T('رویداد مهم پیش رو ('+evs.map(function(e){return e.title;}).join('، ')+')؛ دلیل بیشتر برای کم کردن ریسک', 'Major event ahead ('+evs.map(function(e){return e.title;}).join(', ')+'); more reason to reduce risk') : T('رویداد مهم: برای خروج مانع نیست', 'Major events: no obstacle to exiting')});
      G.push({key:'stop', ok: !!plan, label:T('سطح ابطال (برگشت به بالای آن یعنی سیگنال باطل) مشخص است', 'Invalidation level is defined (a move back above it voids the signal)')});
    } else {
      G.push({key:'trend', ok: regime!=='mixed' ? true : false, label: regime==='mixed' ? T('روند '+HN+' و '+P+' هم‌جهت نیستند (بازار مختلط)', HE.charAt(0).toUpperCase()+HE.slice(1)+' and '+PE+' trends disagree (mixed market)') : T('روندها هم‌جهت‌اند ولی هم‌گرایی کافی نیست', 'Trends agree but confluence is not strong enough')});
      G.push({key:'event', ok: !evs.length, label: evs.length ? evBad : evOk});
    }
    var failed = G.filter(function(g){ return g.ok===false; });
    var action = lean;
    if(lean!=='wait' && failed.length) action = 'wait';
    var conf = Math.max(0, Math.min(100, Math.round(Math.abs(score)/SIG_MAX*100)));
    var why;
    if(EN){
      if(action==='buy') why = 'Bullish confluence aligned with the '+HE+' trend, and every entry condition is met.';
      else if(action==='sell') why = 'Bearish confluence; for a spot trader this means exit longs or stay out (no shorting).';
      else if(lean!=='wait') why = 'Leaning '+ACT_EN[lean].toLowerCase()+', but '+failed.map(function(g){return '"'+g.label+'"';}).join(' and ')+' is not met; so wait.';
      else why = regime==='mixed' ? 'The '+HE+' and '+PE+' trends disagree and the confluence score ('+score+') has not reached ±'+SIG_TH+'; wait.'
        : 'The confluence score ('+score+') has not reached ±'+SIG_TH+'; wait.';
    }
    else if(action==='buy') why = 'هم‌گرایی صعودی با روند '+HN+' هم‌جهت است و همهٔ شرط‌های ورود برقرارند.';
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
    if(EN){ out.lang = 'en'; out.actionText = ACT_EN[action]; out.leanText = ACT_EN[lean]; out.tfName = PE; out.htfName = HE; }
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


  // =====================================================================================================
  // ---- trader confirmation tools (display-only; signal() rules and score are NOT affected) ----
  // All functions are pure. Candles: [{t,o,h,l,c,v?}] ascending. Labels: Persian (fa) + English (en).
  // =====================================================================================================
  function pctRank(arr, x){ // % of values in arr that are <= x (0..100)
    var a = arr.filter(function(v){ return v!=null && isFinite(v); }); if(!a.length || x==null) return null;
    var k = 0; a.forEach(function(v){ if(v <= x) k++; }); return k/a.length*100;
  }
  // ---- 1) order book pressure ----
  // book: {bids:[[price,qty]...] best first, asks:[[price,qty]...] best first} (numbers or strings)
  function obNorm(rows, div){ return (rows||[]).map(function(r){ return [+r[0]/(div||1), +r[1]]; }).filter(function(r){ return r[0]>0 && r[1]>0; }); }
  function parseNobitexBook(j, div){ if(!j || j.status!=='ok') throw new Error('nobitex book'); return {bids:obNorm(j.bids,div), asks:obNorm(j.asks,div), src:'nobitex'}; }
  function obPressure(book, price){
    if(!book) return null;
    var bids = obNorm(book.bids).sort(function(a,b){ return b[0]-a[0]; }), asks = obNorm(book.asks).sort(function(a,b){ return a[0]-b[0]; });
    if(!bids.length || !asks.length) return null;
    var mid = (bids[0][0] + asks[0][0]) / 2, ref = price>0 ? price : mid;
    function band(rows, side, pct){ var lim = side<0 ? ref*(1-pct/100) : ref*(1+pct/100), q = 0;
      rows.forEach(function(r){ if(side<0 ? r[0] >= lim : r[0] <= lim) q += r[1]; }); return q; }
    function wall(rows, side){ var w = null, lim = side<0 ? ref*0.99 : ref*1.01;
      rows.forEach(function(r){ if((side<0 ? r[0] >= lim : r[0] <= lim) && (!w || r[1] > w.q)) w = {p:r[0], q:r[1]}; }); return w; }
    var b05 = band(bids,-1,0.5), a05 = band(asks,1,0.5), b1 = band(bids,-1,1), a1 = band(asks,1,1);
    var imb = function(b,a){ return (b+a) > 0 ? (b-a)/(b+a)*100 : null; };
    var i05 = imb(b05,a05), i1 = imb(b1,a1);
    // depth actually covered by the snapshot (Nobitex returns ~24 levels): % distance of the farthest level
    var cover = Math.min((ref - bids[bids.length-1][0])/ref*100, (asks[asks.length-1][0] - ref)/ref*100);
    var key = i1==null ? null : i1 >= 15 ? 'buy' : i1 <= -15 ? 'sell' : 'flat';
    return {mid:mid, ref:ref, spreadPct:(asks[0][0]-bids[0][0])/mid*100, b05:b05, a05:a05, b1:b1, a1:a1, imb05:i05, imb1:i1,
      bidWall:wall(bids,-1), askWall:wall(asks,1), cover:cover, key:key, vote: key==='buy'?1:key==='sell'?-1:0};
  }
  var OB_FA = {buy:'فشار خرید', sell:'فشار فروش', flat:'متعادل'}, OB_EN = {buy:'Buy pressure', sell:'Sell pressure', flat:'Balanced'};

  // ---- 2) regular RSI / MACD divergence (pivot based) ----
  // pivots of a numeric getter over [from, to] with k bars each side (only confirmed pivots)
  function pivotIdx(c, from, k, get, isHigh){
    var out = [];
    for(var i=Math.max(from,k); i<c.length-k; i++){
      var v = get(i), ok = v!=null;
      for(var j=i-k; ok && j<=i+k; j++){ if(j===i) continue; var w = get(j); if(w==null){ ok=false; break; }
        if(isHigh ? w > v : w < v) ok = false; }
      if(ok) out.push(i);
    }
    return out;
  }
  // divergence(c, {lookback:40, k:3, minGap:5, maxAge:12}) -> {rsi:{type,...}|null, macd:{type,...}|null, type:'bull'|'bear'|null, age}
  //  bull: price makes a lower low, indicator a higher low; bear: price higher high, indicator lower high.
  //  The second pivot must be at most maxAge candles before the last candle (so the divergence is still "live").
  function divergence(c, o){
    o = o || {}; var lb = o.lookback || 40, k = o.k || 3, minGap = o.minGap || 5, maxAge = o.maxAge || 12;
    if(!c || c.length < 60) return null;
    var cl = c.map(function(x){ return x.c; }), R = rsi(cl,14), M = macd(cl,12,26,9).hist, n = c.length, from = n - lb;
    function find(ind){
      var res = null;
      [['bull',false],['bear',true]].forEach(function(d){
        var hi = d[1], P = pivotIdx(c, from, k, function(i){ return hi ? c[i].h : c[i].l; }, hi);
        for(var a=P.length-1; a>=1; a--){ var i2 = P[a];
          if(n-1-i2 > maxAge) break;
          for(var b=a-1; b>=0; b--){ var i1 = P[b]; if(i2 - i1 < minGap) continue;
            var p1 = hi ? c[i1].h : c[i1].l, p2 = hi ? c[i2].h : c[i2].l, v1 = ind[i1], v2 = ind[i2];
            if(v1==null || v2==null) continue;
            var ok = hi ? (p2 > p1 && v2 < v1) : (p2 < p1 && v2 > v1);
            if(ok){ var r = {type:d[0], i1:i1, i2:i2, t1:c[i1].t, t2:c[i2].t, p1:p1, p2:p2, v1:v1, v2:v2, age:n-1-i2};
              if(!res || r.i2 > res.i2) res = r; break; }
          }
          if(res && res.type===d[0]) break;
        }
      });
      return res;
    }
    var r = find(R), m = find(M), type = null, age = null;
    [r, m].forEach(function(x){ if(x && (age==null || x.age < age)){ type = x.type; age = x.age; } });
    if(r && m && r.type !== m.type) type = r.age <= m.age ? r.type : m.type;
    return {rsi:r, macd:m, type:type, age:age, vote: type==='bull'?1:type==='bear'?-1:0};
  }
  function divText(d, lang){
    var EN = lang==='en';
    if(!d) return EN ? 'not enough data' : 'داده کافی نیست';
    if(!d.rsi && !d.macd) return EN ? 'No divergence in the last 40 candles' : 'واگرایی در ۴۰ کندل اخیر دیده نمی‌شود';
    var parts = [];
    [['RSI',d.rsi],['MACD',d.macd]].forEach(function(x){ var v = x[1]; if(!v) return;
      parts.push(EN ? (v.type==='bull' ? 'Bullish '+x[0]+' divergence (price lower low, '+x[0]+' higher low; '+v.age+' candles ago)'
                                        : 'Bearish '+x[0]+' divergence (price higher high, '+x[0]+' lower high; '+v.age+' candles ago)')
        : (v.type==='bull' ? 'واگرایی مثبت '+x[0]+' (کف پایین‌تر قیمت، کف بالاتر '+x[0]+'؛ '+toFa(v.age)+' کندل پیش)'
                           : 'واگرایی منفی '+x[0]+' (سقف بالاتر قیمت، سقف پایین‌تر '+x[0]+'؛ '+toFa(v.age)+' کندل پیش)'));
    });
    return parts.join(EN ? '; ' : '؛ ');
  }

  // ---- 3) volatility: Bollinger bandwidth percentile + ATR% percentile over 120 candles ----
  function bbands(cl, n, k){ n=n||20; k=k||2; var m = sma(cl,n), up=[], lo=[], bw=[];
    for(var i=0;i<cl.length;i++){ if(m[i]==null){ up.push(null); lo.push(null); bw.push(null); continue; }
      var s=0; for(var j=i-n+1;j<=i;j++) s+=(cl[j]-m[i])*(cl[j]-m[i]); var sd=Math.sqrt(s/n);
      up.push(m[i]+k*sd); lo.push(m[i]-k*sd); bw.push(m[i] ? 2*k*sd/m[i]*100 : null); }
    return {mid:m, up:up, lo:lo, bw:bw}; }
  function volatility(c, o){
    o = o || {}; var win = o.window || 120;
    if(!c || c.length < 40) return null;
    var cl = c.map(function(x){ return x.c; }), bb = bbands(cl,20,2), at = atr(c,14), n = c.length;
    var atrPct = at.map(function(a,i){ return a==null ? null : a/cl[i]*100; });
    var bw = bb.bw[n-1], ap = atrPct[n-1];
    var bwR = pctRank(bb.bw.slice(-win), bw), apR = pctRank(atrPct.slice(-win), ap);
    var squeeze = bwR!=null && bwR <= 10;
    var level = apR==null ? null : apR < 25 ? 'low' : apR > 75 ? 'high' : 'normal';
    return {bw:bw, bwPctile:bwR, atrPct:ap, atrPctile:apR, squeeze:squeeze, level:level,
      upper:bb.up[n-1], lower:bb.lo[n-1], mid:bb.mid[n-1]};
  }
  var VOL_FA = {low:'نوسان کم', normal:'نوسان عادی', high:'نوسان زیاد'}, VOL_EN = {low:'Low volatility', normal:'Normal volatility', high:'High volatility'};

  // ---- 4) VWAP anchored to the start of the Tehran day + volume confirmation ----
  var TEHRAN_OFF = 12600;
  function dayStartTehran(sec){ return Math.floor((sec + TEHRAN_OFF)/86400)*86400 - TEHRAN_OFF; }
  // vwap(candles, nowSec): from 00:00 Tehran of nowSec's day (includes the forming candle). Returns null without volume.
  function vwap(c, nowSec, anchor){
    if(!c || !c.length) return null;
    nowSec = nowSec==null ? c[c.length-1].t : nowSec; anchor = anchor==null ? dayStartTehran(nowSec) : anchor;
    var pv = 0, vv = 0, k = 0;
    c.forEach(function(x){ if(x.t >= anchor && x.t <= nowSec && x.v > 0){ var tp = (x.h + x.l + x.c)/3; pv += tp*x.v; vv += x.v; k++; } });
    if(!(vv > 0)) return null;
    return {vwap:pv/vv, anchor:anchor, n:k, vol:vv};
  }
  // volume on the last CLOSED candle vs the SMA20 of the 20 candles before it; breakout = close beyond the prior 20-candle range
  function volumeConfirm(c, periodSec, nowSec){
    var cc = periodSec ? closedOnly(c, periodSec, nowSec==null ? Math.floor(Date.now()/1000) : nowSec) : c;
    if(!cc || cc.length < 22) return null;
    var n = cc.length, L = cc[n-1], prev = cc.slice(n-21, n-1);
    if(!prev.every(function(x){ return x.v!=null; }) || L.v==null) return null;
    var avg = prev.reduce(function(s,x){ return s + x.v; }, 0)/20; if(!(avg > 0)) return null;
    var ratio = L.v/avg, hi = Math.max.apply(null, prev.map(function(x){ return x.h; })), lo = Math.min.apply(null, prev.map(function(x){ return x.l; }));
    var brk = L.c > hi ? 'up' : L.c < lo ? 'down' : null, dir = L.c > L.o ? 1 : L.c < L.o ? -1 : 0;
    var weak = !!brk && ratio < 1.2;
    var vote = ratio >= 1.2 ? dir : 0;
    return {ratio:ratio, vol:L.v, avg:avg, t:L.t, dir:dir, breakout:brk, weak:weak, vote:vote};
  }

  // ---- 5) derivatives sentiment ----
  // d = {funding: fraction per 8h (0.0001 = 0.01%), oiChg24: %, lsr: long/short account ratio, priceChg24: %}
  function derivRead(d){
    if(!d) return null;
    var f = d.funding, fk = null, fv = 0;
    if(f!=null && isFinite(f)){
      if(f >= 0.0005){ fk = 'hot'; fv = -1; } else if(f >= 0.0002){ fk = 'warm'; fv = 0; }
      else if(f < -0.0001){ fk = 'neg'; fv = 1; } else if(f < 0){ fk = 'negsoft'; fv = 0; } else { fk = 'normal'; fv = 0; }
    }
    var oi = d.oiChg24, pc = d.priceChg24, ov = 0, ok = null;
    if(oi!=null && isFinite(oi) && pc!=null && isFinite(pc)){
      if(oi >= 2 && pc > 0.3){ ok = 'longsIn'; ov = 1; } else if(oi >= 2 && pc < -0.3){ ok = 'shortsIn'; ov = -1; }
      else if(oi <= -2){ ok = 'unwind'; ov = 0; } else ok = 'flat';
    }
    var l = d.lsr, lk = null, lv = 0;
    if(l!=null && isFinite(l)){ if(l >= 2.5){ lk = 'crowdLong'; lv = -1; } else if(l <= 0.9){ lk = 'crowdShort'; lv = 1; } else lk = 'normal'; }
    return {fundKey:fk, fundVote:fv, oiKey:ok, oiVote:ov, lsrKey:lk, lsrVote:lv};
  }
  var FUND_FA = {hot:'فاندینگ مثبت شدید: لانگ‌ها شلوغ‌اند (احتیاط)', warm:'فاندینگ مثبت بالا: تمایل خرید اهرمی', normal:'فاندینگ عادی',
    negsoft:'فاندینگ کمی منفی', neg:'فاندینگ منفی: شورت‌ها شلوغ‌اند (ریسک اسکوئیز صعودی)'};
  var FUND_EN = {hot:'Extreme positive funding: crowded longs (caution)', warm:'Elevated funding: leveraged buying', normal:'Normal funding',
    negsoft:'Slightly negative funding', neg:'Negative funding: crowded shorts (short-squeeze risk)'};
  var OI_FA = {longsIn:'OI و قیمت هر دو بالا: پول تازهٔ خرید', shortsIn:'OI بالا و قیمت پایین: شورت‌های تازه', unwind:'OI در حال کاهش: بستن پوزیشن‌ها', flat:'تغییر OI ناچیز'};
  var OI_EN = {longsIn:'OI and price up: fresh longs', shortsIn:'OI up, price down: fresh shorts', unwind:'OI falling: positions closing', flat:'Little OI change'};
  var LSR_FA = {crowdLong:'اکثریت لانگ (خلاف جمع: منفی)', crowdShort:'اکثریت شورت (خلاف جمع: مثبت)', normal:'نسبت لانگ/شورت عادی'};
  var LSR_EN = {crowdLong:'Crowd is long (contrarian bearish)', crowdShort:'Crowd is short (contrarian bullish)', normal:'Normal long/short ratio'};

  // ---- 6) Tether premium of the toman BTC market (Iran) ----
  // implied USDT rate = BTCIRT / BTCUSDT; premium = implied / USDTIRT - 1
  function tetherPremium(btcIrt, btcUsdt, usdtIrt){
    if(!(btcIrt > 0) || !(btcUsdt > 0) || !(usdtIrt > 0)) return null;
    var implied = btcIrt/btcUsdt, prem = (implied/usdtIrt - 1)*100;
    var key = prem >= 0.5 ? 'premium' : prem <= -0.5 ? 'discount' : 'flat';
    return {implied:implied, usdt:usdtIrt, prem:prem, key:key, vote: key==='premium'?1:key==='discount'?-1:0};
  }
  var PREM_FA = {premium:'بیت‌کوین در بازار تومانی گران‌تر از معادل تتری است (تقاضای داخلی/فرصت آربیتراژ)',
    discount:'بیت‌کوین در بازار تومانی ارزان‌تر از معادل تتری است (فشار فروش داخلی/فرصت آربیتراژ)', flat:'قیمت تومانی با معادل تتری هم‌خوان است'};

  // ---- 7) confluence: each factor vs the current signal direction ----
  // tools = {ob, div, vol (volumeConfirm), vw:{vwap, price}, deriv (derivRead), lsr}
  function sigDir(s){ if(!s) return 0; if(s.action==='buy' || (s.action==='wait' && s.lean==='buy')) return 1;
    if(s.action==='sell' || (s.action==='wait' && s.lean==='sell')) return -1; return s.score > 0 ? 1 : s.score < 0 ? -1 : 0; }
  function confluence(s, T, lang){
    var EN = lang==='en', d = sigDir(s), F = [];
    function add(key, fa, en, vote, has, detailFa, detailEn){
      F.push({key:key, label: EN ? en : fa, vote: has ? vote : null, detail: EN ? detailEn : detailFa,
        mark: !has ? 'na' : (vote===0 || d===0) ? 'neutral' : vote*d > 0 ? 'ok' : 'bad'}); }
    var ob = T.ob, dv = T.div, vc = T.vol, vw = T.vw, dr = T.deriv;
    add('ob','دفتر سفارش','Order book', ob&&ob.vote, !!(ob && ob.imb1!=null),
      ob ? OB_FA[ob.key]+' ('+fmtPctS(ob.imb1)+')' : 'نامشخص', ob ? OB_EN[ob.key]+' ('+fmtPctEnS(ob.imb1)+')' : 'n/a');
    var rv = dv && dv.rsi ? (dv.rsi.type==='bull'?1:-1) : 0, mv = dv && dv.macd ? (dv.macd.type==='bull'?1:-1) : 0;
    add('rsiDiv','واگرایی RSI','RSI divergence', rv, !!dv, !dv?'نامشخص': dv.rsi ? (dv.rsi.type==='bull'?'مثبت':'منفی') : 'ندارد',
      !dv?'n/a': dv.rsi ? (dv.rsi.type==='bull'?'bullish':'bearish') : 'none');
    add('macdDiv','واگرایی MACD','MACD divergence', mv, !!dv, !dv?'نامشخص': dv.macd ? (dv.macd.type==='bull'?'مثبت':'منفی') : 'ندارد',
      !dv?'n/a': dv.macd ? (dv.macd.type==='bull'?'bullish':'bearish') : 'none');
    add('vol','تأیید حجم','Volume', vc&&vc.vote, !!vc,
      vc ? fmt(vc.ratio,2)+'× میانگین'+(vc.weak?' (شکست بدون حجم: ضعیف)':vc.ratio>=1.2?' (کندل '+(vc.dir>0?'سبز':'قرمز')+')':'') : 'نامشخص',
      vc ? fmtEn(vc.ratio,2)+'× avg'+(vc.weak?' (breakout without volume: weak)':vc.ratio>=1.2?' ('+(vc.dir>0?'green':'red')+' candle)':'') : 'n/a');
    var vv = 0; if(vw && vw.vwap){ var dd = (vw.price/vw.vwap - 1)*100; vv = dd > 0.1 ? 1 : dd < -0.1 ? -1 : 0; }
    add('vwap','VWAP روزانه','Daily VWAP', vv, !!(vw && vw.vwap),
      vw&&vw.vwap ? 'قیمت '+(vv>0?'بالای':vv<0?'زیر':'روی')+' VWAP' : 'نامشخص', vw&&vw.vwap ? 'Price '+(vv>0?'above':vv<0?'below':'at')+' VWAP' : 'n/a');
    add('fund','فاندینگ','Funding', dr&&dr.fundVote, !!(dr && dr.fundKey), dr&&dr.fundKey ? FUND_FA[dr.fundKey].split(':')[0] : 'نامشخص', dr&&dr.fundKey ? FUND_EN[dr.fundKey].split(':')[0] : 'n/a');
    add('oi','اپن اینترست','Open interest', dr&&dr.oiVote, !!(dr && dr.oiKey), dr&&dr.oiKey ? OI_FA[dr.oiKey].split(':')[0] : 'نامشخص', dr&&dr.oiKey ? OI_EN[dr.oiKey].split(':')[0] : 'n/a');
    add('lsr','نسبت لانگ/شورت','Long/short ratio', dr&&dr.lsrVote, !!(dr && dr.lsrKey), dr&&dr.lsrKey ? LSR_FA[dr.lsrKey] : 'نامشخص', dr&&dr.lsrKey ? LSR_EN[dr.lsrKey] : 'n/a');
    var ok = F.filter(function(f){ return f.mark==='ok'; }).length, bad = F.filter(function(f){ return f.mark==='bad'; }).length;
    var dirFa = d>0 ? 'صعودی' : d<0 ? 'نزولی' : 'خنثی', dirEn = d>0 ? 'bullish' : d<0 ? 'bearish' : 'neutral';
    var head = EN ? ok+' of '+F.length+' factors agree' : toFa(ok)+' از '+toFa(F.length)+' عامل موافق';
    return {dir:d, factors:F, ok:ok, bad:bad, total:F.length, head:head, dirText: EN ? dirEn : dirFa};
  }
  function fmtPctS(p){ return p==null||!isFinite(p) ? '—' : (p>0?'+':p<0?'-':'')+fmt(Math.abs(p),0)+'٪'; }
  function fmtPctEnS(p){ return p==null||!isFinite(p) ? '—' : (p>0?'+':p<0?'-':'')+fmtEn(Math.abs(p),0)+'%'; }
  var CF_IC = {ok:'✅', bad:'⚠️', neutral:'➖', na:'➖'};
  // one Telegram line: "🧩 تأیید چندگانه ۱ ساعته: ۵ از ۸ عامل موافق، ۲ مخالف (نسبت به تمایل صعودی)"
  function confluenceTelegram(cf, tfName, full){
    if(!cf) return '';
    var L = ['🧩 <b>تأیید چندگانه '+escH(tfName)+'</b>: '+cf.head+(cf.bad?'، '+toFa(cf.bad)+' مخالف':'')+' (نسبت به جهت '+cf.dirText+')'];
    if(full) cf.factors.forEach(function(f){ L.push(CF_IC[f.mark]+' '+escH(f.label)+': '+escH(f.detail)); });
    else L.push(cf.factors.map(function(f){ return CF_IC[f.mark]+escH(f.label); }).join(' · '));
    return L.join('\n');
  }
  // compute every candle-based tool for one market & timeframe
  function tfTools(c, sec, nowSec){
    var cc = closedOnly(c, sec, nowSec==null ? Math.floor(Date.now()/1000) : nowSec);
    return {div: divergence(cc), vola: volatility(cc), vol: volumeConfirm(c, sec, nowSec)};
  }
  function obText(ob, cur, lang){
    if(!ob) return lang==='en' ? 'n/a' : 'نامشخص';
    var M = lang==='en' ? moneyEn : function(v){ return moneyText(v, cur); }, F2 = lang==='en' ? fmtEn : fmt;
    return lang==='en'
      ? OB_EN[ob.key]+' · ±0.5%: bids '+F2(ob.b05,2)+' / asks '+F2(ob.a05,2)+' BTC ('+fmtPctEnS(ob.imb05)+') · ±1%: '+F2(ob.b1,2)+' / '+F2(ob.a1,2)+' ('+fmtPctEnS(ob.imb1)+')'
      : OB_FA[ob.key]+' · ±۰٫۵٪: خرید '+F2(ob.b05,3)+' / فروش '+F2(ob.a05,3)+' BTC ('+fmtPctS(ob.imb05)+') · ±۱٪: '+F2(ob.b1,3)+' / '+F2(ob.a1,3)+' ('+fmtPctS(ob.imb1)+')';
  }

  var API={TF_SEC:TF_SEC,TF_NAME:TF_NAME,TR_FA:TR_FA,toFa:toFa,fmt:fmt,fmtPrice:fmtPrice,fmtPct:fmtPct,moneyText:moneyText,
    parseUDF:parseUDF,parseNobitexStats:parseNobitexStats,aggregate:aggregate,closedOnly:closedOnly,
    sma:sma,ema:ema,rsi:rsi,macd:macd,atr:atr,swings:swings,levels:levels,trendRule:trendRule,trend:trend,pctPerDay:pctPerDay,
    analyze:analyze,summary:summary,summary3d:summary3d,signals4h:signals4h,regimeScan:regimeScan,regime1h:regime1h,diffSignals:diffSignals,eventText:eventText,
    scanHistory:scanHistory,change24h:change24h,ageText:ageText,countdown:countdown,FNG_FA:FNG_FA,
    TR_EN:TR_EN,TF_EN:TF_EN,fmtEn:fmtEn,moneyEn:moneyEn,fmtPctEn:fmtPctEn,ageTextEn:ageTextEn,countdownEn:countdownEn,summaryEn:summaryEn,summary3dEn:summary3dEn,SIG_ACT_EN:ACT_EN,
    signal:signal,backtestSignal:backtestSignal,hysteresisTh:hysteresisTh,SIG_TH:SIG_TH,SIG_TF:SIG_TF,signalTelegram:signalTelegram,SIG_DISC:SIG_DISC,SIG_ACT_FA:ACT_FA,tehranStr:tehranStr,
    pctRank:pctRank,parseNobitexBook:parseNobitexBook,obPressure:obPressure,OB_FA:OB_FA,OB_EN:OB_EN,pivotIdx:pivotIdx,divergence:divergence,divText:divText,
    bbands:bbands,volatility:volatility,VOL_FA:VOL_FA,VOL_EN:VOL_EN,dayStartTehran:dayStartTehran,vwap:vwap,volumeConfirm:volumeConfirm,
    derivRead:derivRead,FUND_FA:FUND_FA,FUND_EN:FUND_EN,OI_FA:OI_FA,OI_EN:OI_EN,LSR_FA:LSR_FA,LSR_EN:LSR_EN,tetherPremium:tetherPremium,PREM_FA:PREM_FA,
    sigDir:sigDir,confluence:confluence,confluenceTelegram:confluenceTelegram,CF_IC:CF_IC,tfTools:tfTools,obText:obText,fmtPctS:fmtPctS,fmtPctEnS:fmtPctEnS};
  if(typeof module!=='undefined' && module.exports) module.exports=API; else root.CORE=API;
})(typeof window!=='undefined'?window:this);
