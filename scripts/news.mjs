// Builds data/news.json (Persian crypto headlines from Iranian RSS feeds) and data/market.json
// (Fear & Greed from alternative.me), so the app reads both from github.io. Node 20+, no deps.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'data');
mkdirSync(DATA, { recursive: true });

const FEEDS = [
  { url: 'https://arzdigital.com/feed/', source: 'ارزدیجیتال', filter: false },
  { url: 'https://ramzarz.news/feed/', source: 'رمزارز نیوز', filter: false },
  { url: 'https://www.tejaratnews.com/feed', source: 'تجارت‌نیوز', filter: true }, // general economy site: keep crypto items only
];
const KEY = /بیت[‌\s-]?کوین|بیتکوین|کریپتو|رمز[‌\s]?ارز|ارز(?:های)?[‌\s]دیجیتال|اتریوم|تتر|بلاک[‌\s]?چین|آلت[‌\s]?کوین|استیبل[‌\s]?کوین|ETF|bitcoin|crypto|\bBTC\b|نوبیتکس|صرافی/i;

async function text(url, ms = 20000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'Mozilla/5.0 (btc-miniapp news bot)', Accept: 'application/rss+xml,application/xml,text/xml,*/*' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
function decode(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;|&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
function tagv(block, tag) { const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i')); return m ? decode(m[1]) : ''; }
function parse(xml, feed) {
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  return items.map(b => {
    const cats = (b.match(/<category[^>]*>[\s\S]*?<\/category>/gi) || []).map(c => decode(c));
    const t = Date.parse(tagv(b, 'pubDate') || tagv(b, 'dc:date'));
    return { title: tagv(b, 'title'), link: tagv(b, 'link'), source: feed.source, time: isFinite(t) ? new Date(t).toISOString() : null, cats };
  }).filter(x => x.title && /^https?:\/\//.test(x.link) && x.time)
    .filter(x => !feed.filter || KEY.test(x.title) || x.cats.some(c => KEY.test(c)));
}

const all = [], sources = [];
for (const f of FEEDS) {
  try { const items = parse(await text(f.url), f); all.push(...items); sources.push({ source: f.source, url: f.url, ok: true, items: items.length }); }
  catch (e) { sources.push({ source: f.source, url: f.url, ok: false, error: String(e.message || e) }); console.warn('feed failed', f.url, e.message); }
}
const seen = new Set();
const items = all.sort((a, b) => b.time.localeCompare(a.time))
  .filter(x => { const k = x.title.replace(/\s/g, ''); if (seen.has(k)) return false; seen.add(k); return true; })
  .slice(0, 15).map(({ cats, ...x }) => x);

const newsPath = join(DATA, 'news.json');
const prevNews = existsSync(newsPath) ? JSON.parse(readFileSync(newsPath, 'utf8')) : {};
const sameNews = prevNews.items && JSON.stringify(prevNews.items.map(x => x.link)) === JSON.stringify(items.map(x => x.link));
if (items.length && sameNews) console.log('news unchanged');
else if (items.length) {
  writeFileSync(newsPath, JSON.stringify({ updatedAt: new Date().toISOString(), sources, items }, null, 2) + '\n');
  console.log('news items:', items.length);
} else console.warn('no news items; keeping previous news.json');

// Fear & Greed
const marketPath = join(DATA, 'market.json');
try {
  const j = JSON.parse(await text('https://api.alternative.me/fng/?limit=8'));
  const d = j.data.map(x => ({ value: +x.value, classification: x.value_classification, time: new Date(+x.timestamp * 1000).toISOString() }));
  const prev = existsSync(marketPath) ? JSON.parse(readFileSync(marketPath, 'utf8')) : {};
  const out = { updatedAt: new Date().toISOString(), fearGreed: { ...d[0], history: d.slice(1), source: 'alternative.me' } };
  // only rewrite when the index itself changed, so an hourly run does not commit an unchanged file
  if (!prev.fearGreed || prev.fearGreed.time !== out.fearGreed.time || prev.fearGreed.value !== out.fearGreed.value) {
    writeFileSync(marketPath, JSON.stringify(out, null, 2) + '\n'); console.log('market.json written', d[0]);
  } else console.log('fng unchanged');
} catch (e) { console.warn('fng failed', e.message); }

// English headlines for /en/ (isolated: never breaks the Persian news above)
try { const { buildEnglishNews } = await import('./news-en.mjs'); await buildEnglishNews(); }
catch (e) { console.warn('English news failed', e.message); }
