// Builds data/news-en.json (English crypto headlines) for the English app (/en/). Node 20+, no deps.
// Run on its own or imported at the end of scripts/news.mjs; a failure here never affects the Persian news.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'data');
mkdirSync(DATA, { recursive: true });

const KEY = /bitcoin|\bbtc\b|crypto|ether|\beth\b|blockchain|stablecoin|\betf|token|coin|defi|solana|\bxrp\b|binance|tether|\bsec\b|\bfed\b|miner|saylor|strategy|wallet|web3/i;
const FEEDS = [
  { url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', source: 'CoinDesk' },
  { url: 'https://cointelegraph.com/rss', source: 'Cointelegraph' },
  { url: 'https://decrypt.co/feed', source: 'Decrypt', filter: true }, // general tech/AI too: keep crypto items only
];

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
    const t = Date.parse(tagv(b, 'pubDate') || tagv(b, 'dc:date'));
    return { title: tagv(b, 'title'), link: tagv(b, 'link'), source: feed.source, time: isFinite(t) ? new Date(t).toISOString() : null };
  }).filter(x => x.title && /^https?:\/\//.test(x.link) && x.time)
    .filter(x => !feed.filter || KEY.test(x.title));
}

export async function buildEnglishNews() {
  const all = [], sources = [];
  for (const f of FEEDS) {
    try { const items = parse(await text(f.url), f); all.push(...items); sources.push({ source: f.source, url: f.url, ok: true, items: items.length }); }
    catch (e) { sources.push({ source: f.source, url: f.url, ok: false, error: String(e.message || e) }); console.warn('en feed failed', f.url, e.message); }
  }
  const seen = new Set();
  const items = all.sort((a, b) => b.time.localeCompare(a.time))
    .filter(x => { const k = x.title.toLowerCase().replace(/\W/g, ''); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 20);
  const p = join(DATA, 'news-en.json');
  const prev = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {};
  const same = prev.items && JSON.stringify(prev.items.map(x => x.link)) === JSON.stringify(items.map(x => x.link));
  if (items.length && same) console.log('en news unchanged');
  else if (items.length) { writeFileSync(p, JSON.stringify({ updatedAt: new Date().toISOString(), sources, items }, null, 2) + '\n'); console.log('en news items:', items.length); }
  else console.warn('no English news items; keeping previous news-en.json');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await buildEnglishNews();
