// Copies core.js into bot/worker.js (the Worker has no bundler). Run after editing core.js:  node scripts/sync-core.mjs
import fs from 'node:fs';
const core = fs.readFileSync(new URL('../core.js', import.meta.url), 'utf8').trimEnd();
const p = new URL('../bot/worker.js', import.meta.url), w = fs.readFileSync(p, 'utf8');
const i = w.indexOf('\nconst C = module.exports;');
if (!w.startsWith('var module') || i < 0) throw new Error('worker.js layout changed');
fs.writeFileSync(p, 'var module={exports:{}};\n' + core + w.slice(i));
console.log('bot/worker.js: core.js synced');
