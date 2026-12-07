// 4H trend-change + EMA-cross alerts, 4H and 1H trade-signal changes -> Telegram. Runs in GitHub Actions (Node 20+, no npm deps).
// State: data/alert-state.json (committed back by the workflow).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const C = createRequire(import.meta.url)(join(ROOT, 'core.js'));
const STATE = join(ROOT, 'data', 'alert-state.json');
const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const ENV_CHAT = (process.env.TELEGRAM_CHAT_ID || '').trim();
const DRY = process.env.DRY_RUN === '1';
// GitHub runners are outside Iran: apiv2 answers foreign IPs, api.* is tried second.
const HOSTS = ['https://apiv2.nobitex.ir', 'https://api.nobitex.ir'];
const MARKETS = [
  { sym: 'BTCUSDT', fa: 'بیت‌کوین/تتر (دلار)', cur: 'usd' },
  { sym: 'BTCIRT', fa: 'بیت‌کوین/تومان', cur: 'irt' },
];

if (!TOKEN && !DRY) { console.log('TELEGRAM_BOT_TOKEN not set — skipping.'); process.exit(0); }

async function getJSON(url, ms = 15000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'btc-miniapp-alerts' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}
async function nbx(path) {
  let err;
  for (const h of HOSTS) { try { return await getJSON(h + path); } catch (e) { err = e; console.warn('nobitex fail', h, e.message); } }
  throw err;
}
async function candles4h(sym) {
  const to = Math.floor(Date.now() / 1000);
  try {
    const c = C.parseUDF(await nbx(`/market/udf/history?symbol=${sym}&resolution=240&from=${to - 14400 * 300}&to=${to}`));
    if (c.length >= 60) return c;
  } catch (e) { console.warn('4h native failed', sym, e.message); }
  const h = C.parseUDF(await nbx(`/market/udf/history?symbol=${sym}&resolution=60&from=${to - 3600 * 500}&to=${to}`));
  return C.aggregate(h, 14400, 12600, true); // Nobitex 4H buckets start at Tehran midnight
}

async function candlesTF(sym, res, sec, n) {
  const to = Math.floor(Date.now() / 1000);
  return C.parseUDF(await nbx(`/market/udf/history?symbol=${sym}&resolution=${res}&from=${to - sec * n}&to=${to}`));
}
const readJSON = f => { try { return JSON.parse(readFileSync(join(ROOT, 'data', f), 'utf8')); } catch { return {}; } };

const tehran = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', dateStyle: 'medium', timeStyle: 'short' });
async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description || r.status}`);
  return j.result;
}
async function send(chatId, text, html) {
  if (DRY) { console.log('--- DRY message ---\n' + text); return; }
  await tg('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...(html ? { parse_mode: 'HTML' } : {}) });
}
async function findChat() {
  try {
    const me = await tg('getMe');
    const wh = await tg('getWebhookInfo').catch(() => ({}));
    console.log(`bot @${me.username}; webhook: ${wh.url ? 'SET (blocks getUpdates)' : 'none'}; pending: ${wh.pending_update_count ?? '?'}`);
    const ups = await tg('getUpdates', { limit: 100 });
    console.log('getUpdates:', ups.length, 'updates', JSON.stringify(ups.map(u => Object.keys(u).filter(k => k !== 'update_id'))));
    const chats = ups.map(u => (u.message || u.edited_message || u.my_chat_member || (u.callback_query && u.callback_query.message) || {}).chat)
      .filter(c => c && c.type === 'private');
    return chats.length ? String(chats[chats.length - 1].id) : null;
  } catch (e) { console.warn('getUpdates failed:', e.message); return null; }
}

const DISC = 'صرفاً آموزشی؛ پیشنهاد خرید/فروش نیست.';
function message(m, ev, s) {
  return ['🔔 ' + C.eventText(ev, m.fa),
    'بازار: ' + m.sym + ' (نوبیتکس)',
    'قیمت بسته‌شدن کندل: ' + C.moneyText(s.close, m.cur),
    'روند فعلی ۴ ساعته: ' + C.TR_FA[s.trend],
    'زمان کندل بسته‌شده: ' + tehran.format(new Date((s.t + 14400) * 1000)) + ' (تهران)',
    '', DISC].join('\n');
}

const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
state.markets = state.markets || {};
state.history = state.history || [];
state.signals = state.signals || {};
let changed = false;

let chatId = ENV_CHAT || state.chatId || null;
let newlyLinked = false;
if (!chatId && !DRY) {
  chatId = await findChat();
  if (chatId) { state.chatId = chatId; newlyLinked = true; changed = true; console.log('linked chat from getUpdates'); }
  else console.log('No chat id yet: send /start to the bot.');
}

const now = Math.floor(Date.now() / 1000), status = [];
for (const m of MARKETS) {
  let s, c4;
  try { c4 = await candles4h(m.sym); s = C.signals4h(c4, now); } catch (e) { console.warn('candles failed', m.sym, e.message); continue; }
  if (!s) { console.warn('not enough candles', m.sym); continue; }
  const cur = { t: s.t, trend: s.trend, x921: s.x921, x2150: s.x2150, close: s.close };
  status.push(`${m.fa}: روند ${C.TR_FA[s.trend]}، EMA9 ${s.x921 > 0 ? 'بالای' : 'زیر'} EMA21، EMA21 ${s.x2150 > 0 ? 'بالای' : 'زیر'} EMA50`);
  const prev = state.markets[m.sym];
  const events = C.diffSignals(prev, cur);
  console.log(m.sym, JSON.stringify(cur), 'events:', events.length);
  let ok = true;
  for (const ev of events) {
    const text = message(m, ev, cur);
    if (chatId) {
      try { await send(chatId, text); } catch (e) { ok = false; console.error(e.message); break; }
    }
    state.history.unshift({ at: new Date().toISOString(), candle: cur.t, market: m.sym, kind: ev.kind, text: C.eventText(ev, m.fa), price: cur.close, sent: !!chatId });
  }
  if (!ok) continue; // keep old state so the next run retries the send
  if (!prev || prev.t !== cur.t || events.length) {
    // only rewrite state when the closed candle moved or something fired (avoids a commit every 15 min)
    if (!prev || events.length || prev.trend !== cur.trend || prev.x921 !== cur.x921 || prev.x2150 !== cur.x2150) changed = true;
    state.markets[m.sym] = cur;
  }
}
// ---- confirmed 1H trend change (2 closed 1H candles agree on price vs EMA21/50 and EMA9 vs EMA21) ----
state.regime1h = state.regime1h || {};
const REG_FA = { up: 'صعودی', down: 'نزولی' };
for (const m of MARKETS) {
  let r;
  try { r = C.regime1h(await candlesTF(m.sym, '60', 3600, 400), now); } catch (e) { console.warn('1h regime failed', m.sym, e.message); continue; }
  if (!r || !r.regime) continue;
  const prev = state.regime1h[m.sym];
  console.log(m.sym, '1h regime', r.regime, 'prev', prev && prev.regime);
  if (prev && prev.regime && prev.regime !== r.regime && r.last && r.last.t > (prev.flipT || 0)) {
    const L = r.last, up = r.regime === 'up';
    const text = [(up ? '🟢' : '🔴') + ' تغییر روند تأییدشده ۱ ساعته — ' + m.fa,
      'از «' + REG_FA[prev.regime] + '» به «' + REG_FA[r.regime] + '» (دو کندل ۱ ساعته پشت سر هم تأیید کردند)',
      'قیمت بسته‌شدن: ' + C.moneyText(L.close, m.cur),
      'EMA21: ' + C.moneyText(L.ema21, m.cur) + ' · EMA50 (سطح ابطال تقریبی): ' + C.moneyText(L.ema50, m.cur),
      'زمان: ' + tehran.format(new Date((L.t + 3600) * 1000)) + ' (تهران)',
      '', DISC].join('\n');
    if (chatId) { try { await send(chatId, text); } catch (e) { console.error(e.message); continue; } }
    state.history.unshift({ at: new Date().toISOString(), candle: L.t, market: m.sym, kind: 'trend1h', text: 'تغییر روند تأییدشده ۱ ساعته ' + m.fa + ' از «' + REG_FA[prev.regime] + '» به «' + REG_FA[r.regime] + '»', from: prev.regime, to: r.regime, price: L.close, sent: !!chatId });
    changed = true;
  }
  if (!prev || prev.regime !== r.regime) { state.regime1h[m.sym] = { regime: r.regime, flipT: r.last ? r.last.t : 0 }; changed = true; }
}
// ---- trade signal (rule-based box): notify only when the action changes on a newly closed 4H candle ----
const fund = readJSON('fundamental.json'), mkt = readJSON('market.json');
for (const m of MARKETS) {
  let sig;
  try {
    const [c4h, c1d, c1h] = await Promise.all([candles4h(m.sym), candlesTF(m.sym, 'D', 86400, 400), candlesTF(m.sym, '60', 3600, 400)]);
    sig = C.signal({ c4h, c1d, c1h, now, cur: m.cur, fng: mkt.fearGreed && mkt.fearGreed.value, biasKey: fund.biasKey, events: fund.events });
  } catch (e) { console.warn('signal failed', m.sym, e.message); continue; }
  if (!sig) { console.warn('signal: not enough data', m.sym); continue; }
  const prev = state.signals[m.sym], cur = { t: sig.t, action: sig.action, score: sig.score, confidence: sig.confidence, price: sig.price };
  console.log('signal', m.sym, JSON.stringify(cur), 'prev:', JSON.stringify(prev || null));
  if (!prev) { state.signals[m.sym] = cur; changed = true; continue; } // first run: remember silently
  if (cur.t <= prev.t || cur.action === prev.action) continue;      // once per closed candle, only on change
  const head = `🎯 تغییر سیگنال ۴ ساعته ${m.fa}: ${C.SIG_ACT_FA[prev.action]} ← ${C.SIG_ACT_FA[cur.action]}`;
  const text = `<b>${head}</b>\n\n${C.signalTelegram(sig, m.fa)}\n\n<i>${C.SIG_DISC}</i>`;
  if (chatId) { try { await send(chatId, text, true); } catch (e) { console.error(e.message); continue; } } // keep old state -> retry next run
  state.history.unshift({ at: new Date().toISOString(), candle: cur.t, market: m.sym, kind: 'signal', from: prev.action, to: cur.action,
    text: `سیگنال ۴ ساعته ${m.fa} از «${C.SIG_ACT_FA[prev.action]}» به «${C.SIG_ACT_FA[cur.action]}» تغییر کرد (اطمینان ${C.toFa(cur.confidence)}٪)`, price: cur.price, sent: !!chatId });
  state.signals[m.sym] = cur; changed = true;
}
// ---- 1H trade signal: notify when the 1H action changes on a newly closed 1H candle ----
// Anti-spam: score hysteresis (a new lean needs |score| >= 35, an existing one holds while >= 25) and a 2h cooldown
// per market (a change inside the cooldown is not stored, so it is sent later if it still holds).
state.signals1h = state.signals1h || {};
const COOLDOWN_1H = 2 * 3600;
for (const m of MARKETS) {
  let sig;
  const prev = state.signals1h[m.sym];
  try {
    const [c1h, c4h, c15m] = await Promise.all([candlesTF(m.sym, '60', 3600, 499), candles4h(m.sym),
      candlesTF(m.sym, '15', 900, 499).catch(e => { console.warn('15m failed', m.sym, e.message); return []; })]);
    const hy = C.hysteresisTh(prev ? prev.lean : 'wait', 5);
    sig = C.signal({ c1h, c4h, c15m, now, cur: m.cur, fng: mkt.fearGreed && mkt.fearGreed.value, biasKey: fund.biasKey, events: fund.events,
      thBuy: hy.thBuy, thSell: hy.thSell }, { tf: '1h' });
  } catch (e) { console.warn('1h signal failed', m.sym, e.message); continue; }
  if (!sig) { console.warn('1h signal: not enough data', m.sym); continue; }
  const cur = { t: sig.t, action: sig.action, lean: sig.lean, score: sig.score, confidence: sig.confidence, price: sig.price, alertAt: prev ? prev.alertAt || 0 : 0 };
  console.log('signal1h', m.sym, JSON.stringify(cur), 'prev:', JSON.stringify(prev || null));
  if (!prev) { state.signals1h[m.sym] = cur; changed = true; continue; }   // first run: remember silently
  if (cur.t <= prev.t) continue;                                        // once per closed 1H candle
  if (cur.action === prev.action) {                                     // no alert; keep the lean for the hysteresis
    if (cur.lean !== prev.lean) { state.signals1h[m.sym] = cur; changed = true; }
    continue;
  }
  if (now - (prev.alertAt || 0) < COOLDOWN_1H) { console.log('1h change inside cooldown, deferred', m.sym); continue; }
  const head = `⏱ تغییر سیگنال ۱ ساعته ${m.fa}: ${C.SIG_ACT_FA[prev.action]} ← ${C.SIG_ACT_FA[cur.action]}`;
  const text = `<b>${head}</b>\n\n${C.signalTelegram(sig, m.fa)}\n\n<i>${C.SIG_DISC}</i>`;
  if (chatId) { try { await send(chatId, text, true); } catch (e) { console.error(e.message); continue; } } // keep old state -> retry next run
  state.history.unshift({ at: new Date().toISOString(), candle: cur.t, market: m.sym, kind: 'signal1h', tf: '1h', from: prev.action, to: cur.action,
    text: `سیگنال ۱ ساعته ${m.fa} از «${C.SIG_ACT_FA[prev.action]}» به «${C.SIG_ACT_FA[cur.action]}» تغییر کرد (اطمینان ${C.toFa(cur.confidence)}٪)`, price: cur.price, sent: !!chatId });
  cur.alertAt = now; state.signals1h[m.sym] = cur; changed = true;
}
state.history = state.history.slice(0, 30);

if (newlyLinked && chatId) {
  try {
    await send(chatId, ['اتصال اعلان‌های بیت‌کوین برقرار شد ✅', 'از این پس تغییر روند ۴ ساعته و تقاطع EMA9/EMA21 و EMA21/EMA50 (دلار و تومان) اینجا فرستاده می‌شود.', '', ...status, '', DISC].join('\n'));
  } catch (e) { console.error(e.message); }
}

if (changed && DRY) console.log('DRY_RUN: state not written');
else if (changed) {
  state.updatedAt = new Date().toISOString();
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');
  console.log('state written');
} else console.log('no state change');
