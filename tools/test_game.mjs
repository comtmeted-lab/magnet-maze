// 사용법: node tools/test_game.mjs [index.html]
// 브라우저 없이 index.html의 게임 코드를 그대로 돌려서 판을 검사해요.
//  1) 시작점·깃발이 도형에 너무 가깝지 않은지, 도형끼리 겹치지 않는지
//  2) 가만히 3초 있어도 안 붙는지
//  3) 길 찾기: 당기는 힘이 조이스틱보다 약한 칸만 지나서 출구까지 갈 수 있는지 (처음 배치 기준)
//  4) 자동 플레이: 길을 따라 조이스틱으로 실제로 움직여서 탈출하는지, 몇 번 철컥하는지
import fs from 'node:fs';
import vm from 'node:vm';

const file = process.argv[2] || new URL('../index.html', import.meta.url);
const html = fs.readFileSync(file, 'utf8');
const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');

const noop = () => {};
const ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (t[k] = () => ({ addColorStop: noop }))), set: (t, k, v) => ((t[k] = v), true) });
const el = () => ({ getContext: () => ctx2d, addEventListener: noop, classList: { add: noop, remove: noop }, querySelectorAll: () => [], setPointerCapture: noop, set innerHTML(v) {}, onclick: null });
const els = {};
const win = {
  document: { getElementById: id => (els[id] ||= el()), addEventListener: noop, hidden: false },
  innerWidth: 390, innerHeight: 844, devicePixelRatio: 1,
  addEventListener: noop, localStorage: { getItem: () => null, setItem: noop },
  performance: { now: () => 0 }, requestAnimationFrame: noop, setTimeout: noop, navigator: {}, Math, JSON, console,
};
win.window = win;
vm.createContext(win);
vm.runInContext(code, win);
const G = win.__game;
const STEP = 4, SAFE = G.PR + 5, MAXPULL = G.JOY * 0.8;

function grid() {
  const S = G.S, cols = Math.floor(G.W / STEP) + 1, rows = Math.floor(S.h / STEP) + 1;
  const cost = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = c * STEP, y = r * STEP;
    if (x < G.PR || x > G.W - G.PR || (y < G.PR + 2 && !(x > G.DOOR[0] + G.PR && x < G.DOOR[1] - G.PR))) { cost[r * cols + c] = Infinity; continue; }
    let d = 1e9;
    for (const s of S.shapes) if (Math.abs(s.y - y) < s.r + 40) d = Math.min(d, G.nearest(x, y, s)[0]);
    const p = G.pullAt(x, y, 0), f = Math.hypot(p.fx, p.fy);
    cost[r * cols + c] = d <= SAFE || f >= MAXPULL ? Infinity : 1 + f / 30;
  }
  return { cols, rows, cost };
}
// 가장 덜 당겨지는 길 (다익스트라). 목표: 출구(맨 위)
function path(gr, sx, sy) {
  const { cols, rows, cost } = gr, N = cols * rows, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const s0 = Math.round(sy / STEP) * cols + Math.round(sx / STEP);
  dist[s0] = 0; const heap = [[0, s0]];
  const push = (d, i) => { heap.push([d, i]); let k = heap.length - 1; while (k) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
  while (heap.length) {
    const [d, i] = pop(); if (d > dist[i]) continue;
    const r = Math.floor(i / cols), c = i % cols;
    if (r === 0) { const out = []; for (let k = i; k >= 0; k = prev[k]) out.push([(k % cols) * STEP, Math.floor(k / cols) * STEP]); return out.reverse(); }
    for (const [dr, dc, w] of [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.41], [1, -1, 1.41], [-1, 1, 1.41], [-1, -1, 1.41]]) {
      const rr = r + dr, cc = c + dc; if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
      const j = rr * cols + cc, cj = cost[j]; if (cj === Infinity) continue;
      const nd = d + cj * w; if (nd < dist[j]) { dist[j] = nd; prev[j] = i; push(nd, j); }
    }
  }
  return null;
}
function bot(i) {
  G.load(i); G.hide();
  const S = () => G.S;
  let pts = null, k = 0, replans = 0;
  for (let f = 0; f < 60 * 180; f++) {
    if (S().won) return { won: true, count: S().count, time: S().time, replans };
    if (S().caught || S().inv > 0) { pts = null; G.joy.vx = G.joy.vy = 0; G.update(1 / 60); continue; }
    if (!pts || f % 60 === 0) { pts = path(grid(), S().p.x, S().p.y); k = 0; replans++; if (!pts) { G.joy.vx = 0; G.joy.vy = -1; G.update(1 / 60); continue; } }
    while (k < pts.length - 1 && Math.hypot(pts[k][0] - S().p.x, pts[k][1] - S().p.y) < 10) k++;
    const t = pts[Math.min(pts.length - 1, k + 2)], dx = t[0] - S().p.x, dy = (k >= pts.length - 3 ? -20 : t[1]) - S().p.y, l = Math.hypot(dx, dy) || 1;
    G.joy.vx = dx / l; G.joy.vy = dy / l; G.update(1 / 60);
  }
  return { won: false, count: S().count, time: S().time, y: Math.round(S().p.y), replans };
}

let bad = 0;
G.LEVELS.forEach((L, i) => {
  const out = [];
  G.load(i); const S = G.S;
  for (const q of [L.start, ...L.flags]) for (const s of S.shapes) { const d = G.nearest(q[0], q[1], s)[0]; if (d < G.PR + 30) out.push(`점 ${q} 이 도형(n${s.n} @${s.x.toFixed(0)},${s.y}) 에 가까움 d=${d.toFixed(1)}`); }
  for (let a = 0; a < S.shapes.length; a++) for (let b = a + 1; b < S.shapes.length; b++) if (G.overlap(S.shapes[a], S.shapes[b])) out.push(`도형 ${a},${b} 겹침`);
  G.hide(); for (let k = 0; k < 180; k++) G.update(1 / 60); if (G.S.count) out.push('가만히 있어도 붙음');
  G.load(i); const gr = grid(), p = path(gr, L.start[0], L.start[1]);
  if (!p) out.push('길 없음 (처음 배치에서 출구까지 안전한 길이 없음)');
  const b = bot(i);
  const tag = `${L.w}-${G.LEVELS.slice(0, i + 1).filter(o => o.w === L.w).length} ${L.name} (h=${L.h}, 도형 ${L.shapes.length}개)`;
  console.log(`${out.length ? '✗' : '✓'} ${tag}  길:${p ? '있음' : '없음'}  자동플레이: ${b.won ? '탈출' : '실패 y=' + b.y} 철컥 ${b.count}번 ${b.time.toFixed(1)}초`);
  for (const o of out) console.log('   - ' + o);
  if (out.length || !b.won) bad++;
});
console.log(bad ? `\n문제 있는 판 ${bad}개` : '\n모든 판 통과');
process.exitCode = bad ? 1 : 0;
