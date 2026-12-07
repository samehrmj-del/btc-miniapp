/* Live Nobitex chart for the Persian app, drawn with TradingView Lightweight Charts™ v4.2.3
   (Apache-2.0, self-hosted in vendor/). Read-only view: it never touches the signal or alert logic.
   window.LIVECHART.init({nbxGet, core}) once, then mount(placeholder, opts) on every render.
   The chart DOM node is created once and moved into each new placeholder, so zoom/pan survive re-renders. */
(function(){
  var LW = window.LightweightCharts, C = null, nbxGet = null;
  var TZ = 12600;               // Tehran UTC+3:30 (no DST): times are shifted so the axis reads Tehran time
  var POLL_MS = 7000;
  var TFS = [['15m','15m'],['1h','1H'],['4h','4H'],['1d','1D'],['3d','3D']];
  var RES = {'15m':['15',900], '1h':['60',3600], '4h':['240',14400], '1d':['D',86400], '3d':['D',86400]};
  var SEC = {'15m':900,'1h':3600,'4h':14400,'1d':86400,'3d':259200};
  var COL = {up:'#22b07d', down:'#ef5350', e9:'#3d9bff', e21:'#f0a020', e50:'#b07cff'};
  var st = {cur:'usd', tf:'4h', tab:null, key:'', raw:[], bars:[], loading:0, timer:null, polling:false, lv:null, plan:null,
            showLv: ls('btc_lc_lv','1')==='1', showSig: ls('btc_lc_sig','1')==='1', showVw: ls('btc_lc_vw','0')==='1', showDiv: ls('btc_lc_div','0')==='1', lines:[], hover:null, getOv:null};
  var wrap, box, chart, sC, sV, sVw, sE = {}, ohlc, tfRow, credit, cache = {};

  function ls(k,d){ try{ var v=localStorage.getItem(k); return v==null?d:v; }catch(e){ return d; } }
  function lsSet(k,v){ try{ localStorage.setItem(k,v); }catch(e){} }

  // ---------- number formats (LTR, Latin digits inside the chart) ----------
  function grp(n, dec){ return Number(n).toLocaleString('en-US',{minimumFractionDigits:dec, maximumFractionDigits:dec}); }
  function fmtP(v){
    if(v==null || !isFinite(v)) return '—';
    if(st.cur==='irt'){ var m=v/1e6; return grp(m, Math.abs(m)>=1000?0:Math.abs(m)>=10?1:2)+'M'; }
    return grp(v, Math.abs(v)>=1000?0:2);
  }
  function fmtV(v){ if(v==null||!isFinite(v)) return '—'; return v>=100?grp(v,0):v>=1?grp(v,2):grp(v,3); }

  // ---------- data ----------
  function parse(j){
    if(!j || j.s!=='ok' || !j.t) throw new Error('udf: '+(j&&j.s));
    return j.t.map(function(t,i){ return {t:+t, o:+j.o[i], h:+j.h[i], l:+j.l[i], c:+j.c[i], v:+(j.v?j.v[i]:0)||0}; });
  }
  function sym(cur){ return cur==='usd' ? 'BTCUSDT' : 'BTCIRT'; }
  function fetchUdf(cur, tf, from, to){
    var r = RES[tf];
    return nbxGet('/market/udf/history?symbol='+sym(cur)+'&resolution='+r[0]+'&from='+from+'&to='+to).then(parse);
  }
  function merge(raw, add){
    if(!add.length) return raw;
    var out = raw.slice(), idx = {};
    for(var i=Math.max(0,out.length-10); i<out.length; i++) idx[out[i].t]=i;
    add.forEach(function(x){
      if(idx[x.t]!=null) out[idx[x.t]] = x;
      else if(!out.length || x.t > out[out.length-1].t){ out.push(x); idx[x.t]=out.length-1; }
    });
    return out;
  }
  function derive(raw, tf){
    if(tf!=='3d') return raw;
    var out=[], cur=null, P=259200;
    raw.forEach(function(x){ var b=Math.floor((x.t+TZ)/P)*P-TZ;
      if(!cur || cur.t!==b){ cur={t:b,o:x.o,h:x.h,l:x.l,c:x.c,v:x.v,n:1}; out.push(cur); }
      else { cur.h=Math.max(cur.h,x.h); cur.l=Math.min(cur.l,x.l); cur.c=x.c; cur.v+=x.v; cur.n++; } });
    if(out.length && out[0].n<3) out.shift();
    return out;
  }
  function loadHist(cur, tf){
    var k = cur+tf, c = cache[k];
    if(c && Date.now()-c.at < 10*60000) return Promise.resolve(c.raw);
    var now = Math.floor(Date.now()/1000), sec = RES[tf][1];
    return fetchUdf(cur, tf, now-sec*500, now).then(function(raw){
      if(!raw.length) throw new Error('chart: empty '+k);
      cache[k] = {raw:raw, at:Date.now()}; return raw; });
  }

  // ---------- chart ----------
  function emaPts(bars, n){
    var e = C.ema(bars.map(function(b){ return b.c; }), n), out=[];
    for(var i=0;i<bars.length;i++) if(e[i]!=null) out.push({time:bars[i].t+TZ, value:e[i]});
    return out;
  }
  function cPt(b){ return {time:b.t+TZ, open:b.o, high:b.h, low:b.l, close:b.c}; }
  function vPt(b){ return {time:b.t+TZ, value:b.v, color: b.c>=b.o ? 'rgba(34,176,125,.45)' : 'rgba(239,83,80,.45)'}; }

  function cssVar(n, d){ try{ return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d; }catch(e){ return d; } }
  function theme(){
    return {
      layout:{background:{type:'solid', color:cssVar('--card','#1a2129')}, textColor:cssVar('--hint','#8a96a3'), fontSize:11,
        fontFamily:'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif', attributionLogo:true},
      grid:{vertLines:{color:'rgba(128,128,128,.10)'}, horzLines:{color:'rgba(128,128,128,.10)'}},
      rightPriceScale:{borderColor:'rgba(128,128,128,.25)'},
      timeScale:{borderColor:'rgba(128,128,128,.25)'}
    };
  }
  function build(){
    wrap = document.createElement('div'); wrap.className='lc'; wrap.dir='ltr';
    wrap.innerHTML =
      '<div class="lc-bar"><div class="lc-tfs"></div><div class="lc-ov">'+
        '<button data-ov="lv" title="Support / resistance">S/R</button><button data-ov="sig" title="Signal entry / stop / targets">Signal</button>'+
        '<button data-ov="vw" title="Daily VWAP (from 00:00 Tehran; 15m/1H)">VWAP</button><button data-ov="div" title="RSI/MACD divergence (last 40 closed candles)">Div</button></div></div>'+
      '<div class="lc-leg"><span class="lc-ema"><i style="background:'+COL.e9+'"></i>EMA 9<i style="background:'+COL.e21+'"></i>EMA 21<i style="background:'+COL.e50+'"></i>EMA 50</span><span class="lc-ohlc"></span></div>'+
      '<div class="lc-box"><div class="lc-load">…</div></div>'+
      '<div class="lc-cr"></div>';
    tfRow = wrap.querySelector('.lc-tfs'); box = wrap.querySelector('.lc-box'); ohlc = wrap.querySelector('.lc-ohlc'); credit = wrap.querySelector('.lc-cr');
    tfRow.innerHTML = TFS.map(function(t){ return '<button data-tf="'+t[0]+'">'+t[1]+'</button>'; }).join('');
    tfRow.addEventListener('click', function(e){ var b=e.target.closest('[data-tf]'); if(!b) return; setKey(st.cur, b.dataset.tf); });
    wrap.querySelector('.lc-ov').addEventListener('click', function(e){ var b=e.target.closest('[data-ov]'); if(!b) return;
      var k = b.dataset.ov;
      if(k==='lv'){ st.showLv=!st.showLv; lsSet('btc_lc_lv', st.showLv?'1':'0'); }
      else if(k==='vw'){ st.showVw=!st.showVw; lsSet('btc_lc_vw', st.showVw?'1':'0'); }
      else if(k==='div'){ st.showDiv=!st.showDiv; lsSet('btc_lc_div', st.showDiv?'1':'0'); }
      else { st.showSig=!st.showSig; lsSet('btc_lc_sig', st.showSig?'1':'0'); }
      overlays(); studies(); bar(); });

    var narrow = (window.innerWidth||400) < 480;
    box.style.height = (narrow?360:410)+'px';
    var o = theme();
    o.autoSize = true;
    o.crosshair = {mode: LW.CrosshairMode.Normal};
    o.handleScroll = {mouseWheel:true, pressedMouseMove:true, horzTouchDrag:true, vertTouchDrag:false};
    o.handleScale = {axisPressedMouseMove:true, mouseWheel:true, pinch:true};
    o.timeScale.timeVisible = true; o.timeScale.secondsVisible = false; o.timeScale.rightOffset = 4;
    o.localization = {priceFormatter: fmtP, locale:'en-US'};
    chart = LW.createChart(box, o);
    var pf = {type:'custom', formatter:fmtP, minMove:0.01};
    sC = chart.addCandlestickSeries({upColor:COL.up, downColor:COL.down, borderVisible:false, wickUpColor:COL.up, wickDownColor:COL.down, priceFormat:pf});
    sC.priceScale().applyOptions({scaleMargins:{top:0.06, bottom:0.24}});
    sV = chart.addHistogramSeries({priceFormat:{type:'volume'}, priceScaleId:'vol', lastValueVisible:false, priceLineVisible:false});
    chart.priceScale('vol').applyOptions({scaleMargins:{top:0.8, bottom:0}, visible:false});
    [['e9',COL.e9],['e21',COL.e21],['e50',COL.e50]].forEach(function(x){
      sE[x[0]] = chart.addLineSeries({color:x[1], lineWidth:x[0]==='e50'?2:1.5, priceFormat:pf, lastValueVisible:false, priceLineVisible:false,
        crosshairMarkerVisible:false}); });
    sVw = chart.addLineSeries({color:'#e0e0e0', lineWidth:1.5, lineStyle:LW.LineStyle.Dotted, priceFormat:pf, lastValueVisible:false, priceLineVisible:false, crosshairMarkerVisible:false});
    chart.subscribeCrosshairMove(function(p){
      var d = p && p.time!=null && p.seriesData ? p.seriesData.get(sC) : null;
      st.hover = d ? {o:d.open,h:d.high,l:d.low,c:d.close, v:(p.seriesData.get(sV)||{}).value} : null; readout(); });
    credit.innerHTML = 'Chart: <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener" data-ext="1">TradingView Lightweight Charts™</a> · data: Nobitex';
  }
  function readout(){
    var b = st.hover, L = st.bars[st.bars.length-1];
    if(!b && L) b = {o:L.o,h:L.h,l:L.l,c:L.c,v:L.v};
    if(!b){ ohlc.innerHTML=''; return; }
    var cls = b.c>=b.o ? 'up' : 'down';
    ohlc.innerHTML = '<span>O <b class="'+cls+'">'+fmtP(b.o)+'</b></span><span>H <b class="'+cls+'">'+fmtP(b.h)+'</b></span>'+
      '<span>L <b class="'+cls+'">'+fmtP(b.l)+'</b></span><span>C <b class="'+cls+'">'+fmtP(b.c)+'</b></span>'+
      (b.v!=null?'<span>V <b>'+fmtV(b.v)+'</b></span>':'');
  }
  function bar(){
    Array.prototype.forEach.call(tfRow.children, function(b){ b.classList.toggle('on', b.dataset.tf===st.tf); });
    wrap.querySelector('[data-ov="lv"]').classList.toggle('on', st.showLv);
    wrap.querySelector('[data-ov="sig"]').classList.toggle('on', st.showSig);
    wrap.querySelector('[data-ov="vw"]').classList.toggle('on', st.showVw);
    wrap.querySelector('[data-ov="div"]').classList.toggle('on', st.showDiv);
  }
  function setAll(fit){
    var b = st.bars;
    sC.setData(b.map(cPt)); sV.setData(b.map(vPt));
    sE.e9.setData(emaPts(b,9)); sE.e21.setData(emaPts(b,21)); sE.e50.setData(emaPts(b,50));
    st.lastT = b.length ? b[b.length-1].t : 0;
    studies();
    if(fit){ var n=b.length; chart.timeScale().setVisibleLogicalRange({from:Math.max(0,n-(box.clientWidth<480?90:140)), to:n+4}); }
    readout();
  }
  function updLast(){ // live update: only bars at/after the series' last time (LWC cannot edit older bars)
    var b = st.bars, n = b.length; if(!n) return;
    var cl = b.map(function(x){return x.c;}), e9 = C.ema(cl,9), e21 = C.ema(cl,21), e50 = C.ema(cl,50);
    var i = n-1; while(i>0 && b[i-1].t >= st.lastT) i--;
    for(; i<n; i++){
      var t=b[i].t+TZ; sC.update(cPt(b[i])); sV.update(vPt(b[i]));
      if(e9[i]!=null) sE.e9.update({time:t, value:e9[i]});
      if(e21[i]!=null) sE.e21.update({time:t, value:e21[i]});
      if(e50[i]!=null) sE.e50.update({time:t, value:e50[i]});
    }
    st.lastT = b[n-1].t;
    studies();
    readout();
  }
  // VWAP (resets at 00:00 Tehran; intraday TFs only) and divergence markers (closed candles only)
  function studies(){
    var b = st.bars, intraday = st.tf==='15m' || st.tf==='1h', vw = [];
    if(st.showVw && intraday && b.length){
      var day = null, pv = 0, vv = 0;
      b.forEach(function(x){ var d = Math.floor((x.t+TZ)/86400); if(d!==day){ day=d; pv=0; vv=0; }
        if(x.v>0){ pv += (x.h+x.l+x.c)/3*x.v; vv += x.v; } if(vv>0) vw.push({time:x.t+TZ, value:pv/vv}); });
    }
    try{ sVw.setData(vw); }catch(e){}
    var mk = [];
    if(st.showDiv && C && C.divergence && b.length > 60){
      var sec = SEC[st.tf], closed = (b[b.length-1].t + sec > Date.now()/1000) ? b.slice(0, -1) : b, d = C.divergence(closed);
      if(d) [['RSI', d.rsi], ['MACD', d.macd]].forEach(function(x){ var v = x[1]; if(!v) return; var bull = v.type==='bull';
        [v.t1, v.t2].forEach(function(t, k){ mk.push({time:t+TZ, position: bull?'belowBar':'aboveBar', color: bull?COL.up:COL.down,
          shape: bull?'arrowUp':'arrowDown', text: k ? (bull?'+':'−')+'Div '+x[0] : ''}); }); });
      mk.sort(function(a,b){ return a.time-b.time; });
    }
    try{ sC.setMarkers(mk); }catch(e){}
  }
  function overlays(){
    st.lines.forEach(function(l){ try{ sC.removePriceLine(l); }catch(e){} }); st.lines=[];
    var ov = st.getOv ? st.getOv(st.cur, st.tf) : null; if(!ov) return;
    function add(p, color, title, style, w){ if(p==null || !isFinite(p)) return;
      st.lines.push(sC.createPriceLine({price:p, color:color, lineWidth:w||1, lineStyle:style, axisLabelVisible:true, title:title})); }
    if(st.showLv && ov.lv){ add(ov.lv.support, 'rgba(34,176,125,.8)', 'S', LW.LineStyle.Dashed); add(ov.lv.resistance, 'rgba(239,83,80,.8)', 'R', LW.LineStyle.Dashed); }
    var p = ov.plan;
    if(st.showSig && p){
      var long = p.side==='long', tag = ov.planTf ? ov.planTf.toUpperCase()+' ' : '';
      add(p.entry, '#3d9bff', tag+(long?'Entry':'Exit'), LW.LineStyle.Solid, 1);
      add(p.stop, '#ef5350', long?'Stop':'Invalid', LW.LineStyle.LargeDashed, 1);
      if(p.targets){ add(p.targets[0], '#22b07d', 'T1', LW.LineStyle.LargeDashed); add(p.targets[1], '#22b07d', 'T2', LW.LineStyle.LargeDashed); }
    }
  }

  function setKey(cur, tf){
    var key = cur+tf; if(key===st.key) return;
    st.cur=cur; st.tf=tf; st.key=key; st.hover=null; bar();
    var my = ++st.loading, ld = box.querySelector('.lc-load');
    if(ld){ ld.textContent='…'; ld.style.display=''; }
    loadHist(cur, tf).then(function(raw){
      if(my!==st.loading) return;
      st.raw = raw.slice(); st.bars = derive(st.raw, tf);
      if(ld) ld.style.display='none';
      setAll(true); overlays(); poll(true);
    }, function(e){
      if(my!==st.loading) return;
      if(window.console) console.warn('chart load failed:', e && e.message || e);
      if(ld){ ld.textContent='نمودار در دسترس نیست'; ld.style.display=''; }
      st.key=''; st.bars=[]; setAll(false);
    });
  }

  // ---------- live polling ----------
  function active(){ return wrap && wrap.isConnected && !document.hidden && st.bars.length; }
  function poll(now){
    clearTimeout(st.timer);
    var go = function(){
      if(!active() || st.polling){ schedule(); return; }
      st.polling = true;
      var key = st.key, tf = st.tf, cur = st.cur, sec = RES[tf][1], t = Math.floor(Date.now()/1000);
      fetchUdf(cur, tf, t - sec*(tf==='3d'?4:3), t).then(function(add){
        st.polling = false; if(key!==st.key || !add.length){ schedule(); return; }
        var last0 = st.bars.length ? st.bars[st.bars.length-1].t : 0;
        st.raw = merge(st.raw, add); st.bars = derive(st.raw, tf);
        if(cache[key]) cache[key] = {raw:st.raw, at:cache[key].at};
        try{ updLast(); if(st.bars.length && st.bars[st.bars.length-1].t !== last0) overlays(); }
        catch(e){ if(window.console) console.warn('chart update:', e && e.message || e); try{ setAll(false); }catch(x){} }
        schedule();
      }, function(e){ st.polling=false; if(window.console) console.warn('chart poll failed:', e && e.message || e); schedule(); });
    };
    if(now) go(); else schedule();
    function schedule(){ clearTimeout(st.timer); st.timer = setTimeout(go, POLL_MS); }
  }
  document.addEventListener('visibilitychange', function(){ if(!document.hidden && wrap && wrap.isConnected && st.bars.length) poll(true); });

  window.LIVECHART = {
    init: function(o){ nbxGet = o.nbxGet; C = o.core; st.getOv = o.overlays || null; },
    ok: function(){ return !!(LW && LW.createChart); },
    // opts: {cur, tab} — tab is the app's timeframe tab; the chart follows it whenever the tab changes
    mount: function(ph, opts){
      if(!LW || !nbxGet) return false;
      if(!wrap) build();
      if(wrap.parentNode !== ph) ph.appendChild(wrap);
      var tf = st.tf;
      if(opts.tab !== st.tab){ st.tab = opts.tab; tf = opts.tab; }
      if(opts.cur+tf !== st.key) setKey(opts.cur, tf);
      else { overlays(); bar(); if(st.bars.length) poll(true); }
      return true;
    },
    applyTheme: function(){ if(chart) chart.applyOptions(theme()); },
    _state: st,
    _range: function(){ var r = chart && chart.timeScale().getVisibleLogicalRange(); return r ? [Math.round(r.from*10)/10, Math.round(r.to*10)/10] : null; },
    _dropLast: function(){ st.raw.pop(); st.bars = derive(st.raw, st.tf); setAll(false); return st.bars.length; } // test hook
  };
})();
