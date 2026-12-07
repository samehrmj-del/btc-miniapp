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

  var API={TF_SEC:TF_SEC,TF_NAME:TF_NAME,TR_FA:TR_FA,toFa:toFa,fmt:fmt,fmtPrice:fmtPrice,fmtPct:fmtPct,moneyText:moneyText,
    parseUDF:parseUDF,parseNobitexStats:parseNobitexStats,aggregate:aggregate,closedOnly:closedOnly,
    sma:sma,ema:ema,rsi:rsi,macd:macd,atr:atr,swings:swings,levels:levels,trendRule:trendRule,trend:trend,pctPerDay:pctPerDay,
    analyze:analyze,summary:summary,summary3d:summary3d,signals4h:signals4h,diffSignals:diffSignals,eventText:eventText,
    scanHistory:scanHistory,change24h:change24h,ageText:ageText,countdown:countdown,FNG_FA:FNG_FA};
  if(typeof module!=='undefined' && module.exports) module.exports=API; else root.CORE=API;
})(typeof window!=='undefined'?window:this);
