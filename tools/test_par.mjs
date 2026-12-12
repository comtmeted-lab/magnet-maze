// 판 동시 검사: tools/test_game.mjs 를 판마다 따로 띄워서 여러 개를 동시에 돌려요 (결과는 같고 시간만 줄어요)
// 사용법: node tools/test_par.mjs [게임파일.html] [-j 동시개수]
//   예) node tools/test_par.mjs                 → index.html 모든 판
//       node tools/test_par.mjs w7-12.html      → 7~12월드 작업 파일
//       LV=7-1,7-2 node tools/test_par.mjs w7-12.html   → 고른 판만
// 시험 판·기믹 검사는 따로 한 번만 돌려요. 판 하나라도 실패하면 exit 1
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const ji = args.indexOf('-j');
const jobsN = ji >= 0 ? Math.max(1, +args[ji + 1] || 1) : Math.max(1, Math.min(8, os.cpus().length - 1));
const file = path.resolve(args.find((a, i) => !a.startsWith('-') && (ji < 0 || i !== ji + 1)) || path.join(here, '..', 'index.html'));

// 게임 파일에서 판 이름표(월드-번호)만 뽑아요
function levelTags() {
  const html = fs.readFileSync(file, 'utf8');
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  const noop = () => {}, ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (t[k] = () => ({ addColorStop: noop }))), set: (t, k, v) => ((t[k] = v), true) });
  const els = {}, el = () => ({ getContext: () => ctx2d, addEventListener: noop, classList: { add: noop, remove: noop, toggle: noop }, querySelectorAll: () => [], setPointerCapture: noop, set innerHTML(v) {}, onclick: null, style: {} });
  const win = { document: { getElementById: id => (els[id] ||= el()), addEventListener: noop, hidden: false }, innerWidth: 390, innerHeight: 844, devicePixelRatio: 1,
    addEventListener: noop, localStorage: { getItem: () => null, setItem: noop }, performance: { now: () => 0 }, requestAnimationFrame: noop, setTimeout: noop, navigator: {}, Math, JSON, console };
  win.window = win; vm.createContext(win); vm.runInContext(code, win);
  const L = win.__game.LEVELS, cnt = {};
  return L.map(o => `${o.w}-${(cnt[o.w] = (cnt[o.w] || 0) + 1)}`);
}

// 자식 하나 돌리기: 출력과 종료 코드를 모아요
function run(env) {
  return new Promise(res => {
    const t0 = Date.now(), ch = spawn(process.execPath, [path.join(here, 'test_game.mjs'), file], { env: { ...process.env, ...env } });
    let out = ''; ch.stdout.on('data', d => (out += d)); ch.stderr.on('data', d => (out += d));
    ch.on('close', code => res({ code, out, sec: (Date.now() - t0) / 1000 }));
  });
}

let tags = levelTags();
if (process.env.LV) { const want = process.env.LV.split(','); tags = tags.filter(t => want.includes(t)); }
console.log(`판 동시 검사: ${path.basename(file)} · 판 ${tags.length}개 · 동시 ${jobsN}개`);
const T0 = Date.now(), results = new Map();
const queue = [...tags.map(t => ({ key: t, env: { LV: t, NO_EXTRA: '1' } })), { key: '시험', env: { LV: '0-0' } }];
let done = 0;
async function worker() {
  for (let j; (j = queue.shift()); ) {
    const r = await run(j.env); results.set(j.key, r); done++;
    const line = (r.out.split('\n').find(l => /^[✓✗] /.test(l)) || '').slice(0, 70);
    console.log(`  [${done}/${tags.length + 1}] ${j.key} ${r.code ? '실패' : '통과'} (${r.sec.toFixed(0)}초) ${j.key === '시험' ? '' : line}`);
  }
}
await Promise.all(Array.from({ length: jobsN }, worker));

// 판 순서대로 자세한 결과
console.log('\n── 판별 결과 (판 순서) ──');
let bad = 0;
for (const t of tags) {
  const r = results.get(t), lines = r.out.split('\n').filter(l => /^[✓✗] |^ {3}- /.test(l));
  console.log(lines.length ? lines.join('\n') : `✗ ${t} 출력 없음 (exit ${r.code})\n${r.out.trim().slice(-400)}`);
  if (r.code) bad++;
}
const ex = results.get('시험');
console.log('\n── 시험 판·기믹 검사 ──');
console.log(ex.out.split('\n').filter(l => /^[✓✗] |^ {3}- |검사/.test(l)).join('\n'));
console.log(`\n${bad ? `문제 있는 판 ${bad}개` : '모든 판 통과'}${ex.code ? ' · 시험 판·기믹 검사 문제 있음' : ''} · 걸린 시간 ${((Date.now() - T0) / 60000).toFixed(1)}분`);
process.exitCode = bad || ex.code ? 1 : 0;
