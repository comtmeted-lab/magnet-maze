// 사용법: node tools/test_game.mjs [index.html]
// 브라우저 없이 index.html의 게임 코드를 그대로 돌려서 판을 검사해요.
//  1) 시작점·깃발이 도형에 너무 가깝지 않은지, 도형끼리 겹치지 않는지
//  2) 가만히 3초 있어도 안 붙는지
//  3) 길 찾기: 당기는 힘이 조이스틱보다 약한 칸만 지나서 출구까지 갈 수 있는지 (처음 배치 기준)
//  4) 자동 플레이: 길을 따라 조이스틱으로 실제로 움직여서 탈출하는지, 몇 번 철컥하는지
//  5) 경사·구멍: 길 찾기와 봇이 경사 힘과 구멍을 고려해요. 테스트 전용 시험 판(게임에는 없음)으로 따로 검사해요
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
const STEP = 4, SAFE = G.PR + 5, MAXPULL = G.JOY * 0.8, HOLE_SAFE = 8;

// 도는 도형이 한 바퀴 돌며 쓸고 가는 원의 반지름 (가장 먼 꼭짓점까지)
const sweep = s => Math.max(...G.verts(s).map(v => Math.hypot(v[0] - s.x, v[1] - s.y)));
// 도는 도형의 축 둘레 (어느 쪽으로 돌아도 늘 막혀 있는 가운데 원의 반지름 = 가운데에서 가장 가까운 변까지)
const core = s => { const v = G.verts(s); return Math.min(...v.map((a, i) => { const b = v[(i + 1) % v.length]; return Math.hypot(...G.segPt(s.x, s.y, a, b).map((q, k) => q - [s.x, s.y][k])); })); };
// mode 'disc' = 도는 도형을 "다 막는 원판"으로 봐요 (회전이 꼭 필요한 판인지 검사)
// mode 'open' = 도는 도형을 축만 남기고 열렸다고 봐요 (돌려서 열면 길이 있는지, 봇이 돌리러 갈 길)
// mode 'near' = 쇠구슬(높이 ny) 위아래 200 안의 도는 도형은 지금 모양 그대로, 더 먼 것은 열렸다고 봐요 (봇이 지금 문을 지날 수 있는지)
function grid(mode, ny) {
  const disc = mode === 'disc';
  const S = G.S, cols = Math.floor(G.W / STEP) + 1, rows = Math.floor(S.h / STEP) + 1;
  const cost = new Float32Array(cols * rows), ffx = new Float32Array(cols * rows), ffy = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = c * STEP, y = r * STEP;
    if (x < G.PR || x > G.W - G.PR || (y < G.PR + 2 && !(x > G.DOOR[0] + G.PR && x < G.DOOR[1] - G.PR))) { cost[r * cols + c] = Infinity; continue; }
    // 막힌 칸: 도형 안이나 몸통에 닿는 칸, 또는 변 가운데(자석 자리)에 가까운 칸. 모서리 쪽은 닿아도 안 붙어서 지나갈 수 있음
    let blocked = false;
    for (const s of S.shapes) if (Math.abs(s.y - y) < s.r + 40) {
      const open = mode === 'open' || (mode === 'near' && Math.abs(s.y - ny) > 200);
      if ((disc || open) && !s.lock) { if (Math.hypot(x - s.x, y - s.y) <= (disc ? sweep(s) : core(s)) + G.PR + 1) blocked = true; continue; }
      const h = G.touch(x, y, s); if (h.ins || h.d <= G.PR + 1 || (h.mag && h.d <= SAFE)) blocked = true; }
    // 구멍 안이나 바로 옆 칸은 못 지나감
    if (S.holes.some(o => Math.hypot(o.x - x, o.y - y) < o.r + HOLE_SAFE)) { cost[r * cols + c] = Infinity; continue; }
    // 자석 힘 + 경사(바닥) 힘을 합쳐서, 같은 쪽으로 당기면 더 세짐
    const p = G.pullAt(x, y, 0), fl = G.floorAt(x, y), f = Math.hypot(p.fx + fl.fx, p.fy + fl.fy);
    ffx[r * cols + c] = fl.fx; ffy[r * cols + c] = fl.fy;
    cost[r * cols + c] = blocked || f >= MAXPULL ? Infinity : 1 + f / 30;
  }
  return { cols, rows, cost, ffx, ffy };
}
// 가장 덜 당겨지는 길 (다익스트라). 목표: 출구(맨 위), goal 을 주면 그 점
function path(gr, sx, sy, goal) {
  const { cols, rows, cost, ffx, ffy } = gr, N = cols * rows, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const s0 = Math.round(sy / STEP) * cols + Math.round(sx / STEP);
  dist[s0] = 0; const heap = [[0, s0]];
  const push = (d, i) => { heap.push([d, i]); let k = heap.length - 1; while (k) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
  while (heap.length) {
    const [d, i] = pop(); if (d > dist[i]) continue;
    const r = Math.floor(i / cols), c = i % cols;
    if (goal ? Math.abs(c * STEP - goal[0]) <= STEP && Math.abs(r * STEP - goal[1]) <= STEP : r === 0) { const out = []; for (let k = i; k >= 0; k = prev[k]) out.push([(k % cols) * STEP, Math.floor(k / cols) * STEP]); return out.reverse(); }
    for (const [dr, dc, w] of [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.41], [1, -1, 1.41], [-1, 1, 1.41], [-1, -1, 1.41]]) {
      const rr = r + dr, cc = c + dc; if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
      const j = rr * cols + cc, cj = cost[j]; if (cj === Infinity) continue;
      // 경사를 거슬러 가면 비싸고, 경사를 타고 가면 싸요 (경사 없는 칸은 그대로)
      let m = 1; const ax = ffx[j], ay = ffy[j];
      if (ax || ay) m = G.JOY / Math.max(G.JOY * 0.25, G.JOY + (ax * dc + ay * dr) / Math.hypot(dc, dr));
      const nd = d + cj * w * m; if (nd < dist[j]) { dist[j] = nd; prev[j] = i; push(nd, j); }
    }
  }
  return null;
}
// 도형의 자석(변 가운데)들: [x, y, 축에서 거리, 각도]
const magsOf = s => { const v = G.verts(s); return v.map((p, i) => { const q = v[(i + 1) % v.length], x = (p[0] + q[0]) / 2, y = (p[1] + q[1]) / 2; return [x, y, Math.hypot(x - s.x, y - s.y), Math.atan2(y - s.y, x - s.x)]; }); };
// 열렸다고 본 길(op)이 처음 지나가는, 지금 닫혀 있는 도는 도형
const blocker = op => { for (const [x, y] of op) for (const s of G.S.shapes) if (!s.lock && Math.hypot(x - s.x, y - s.y) <= sweep(s) + G.PR + 1) return s; return null; };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
// 막대 꾀기: 막대 끝 자석 중 아래쪽(90도)에 가까운 끝을 찾아, 그 끝보다 조금 아래쪽으로 앞선 자리(쓸고 가는 원 바로 바깥)를 돌려줘요.
// 자석은 쇠구슬 쪽으로 돌아오므로 쇠구슬이 원을 따라 아래로 돌면 막대가 따라 돌아 세로로 서요. done = 거의 섰음
function lureAt(sh) {
  const ms = magsOf(sh), R = Math.max(...ms.map(m => m[2]));
  const e = ms.filter(m => m[2] > R - 1).map(m => m[3]).sort((p, q) => Math.abs(wrap(Math.PI / 2 - p)) - Math.abs(wrap(Math.PI / 2 - q)))[0];
  const d = wrap(Math.PI / 2 - e), ta = e + Math.max(-0.35, Math.min(0.35, d)), rr = sweep(sh) + 24;
  return { p: [sh.x + rr * Math.cos(ta), sh.y + rr * Math.sin(ta)], done: Math.abs(d) < 0.2 };
}
function bot(i) {
  G.load(i); G.hide();
  const S = () => G.S;
  let pts = null, k = 0, replans = 0, lureS = null, next = 0;
  for (let f = 0; f < 60 * 180; f++) {
    if (S().won) return { won: true, count: S().count, time: S().time, replans };
    if (S().caught || S().inv > 0) { pts = null; lureS = null; next = f + 1; G.joy.vx = G.joy.vy = 0; G.update(1 / 60); continue; }
    // 길 찾기: 가까운 문은 지금 모양대로 보고 길을 찾아요. 없으면(문이 닫힘) 막고 있는 막대를 꾀어 세워요 (lureAt). 꾀는 동안은 자주 다시 찾아요
    if (f >= next) {
      next = f + (lureS ? 20 : 60); replans++; k = 0;
      pts = path(grid('near', S().p.y), S().p.x, S().p.y);
      if (pts) lureS = null;
      else {
        if (!lureS) { const op = path(grid('open'), S().p.x, S().p.y); lureS = op && blocker(op); if (!lureS) pts = op; }
        if (lureS) { const L = lureAt(lureS); pts = Math.hypot(L.p[0] - S().p.x, L.p[1] - S().p.y) > 30 ? path(grid('near', S().p.y), S().p.x, S().p.y, L.p) : null; }
      }
    }
    if (!pts && !lureS) { G.joy.vx = 0; G.joy.vy = -1; G.update(1 / 60); continue; }
    let jx, jy;
    const L = lureS && lureAt(lureS);
    if (L && (!pts || Math.hypot(L.p[0] - S().p.x, L.p[1] - S().p.y) < 30)) {   // 꾀는 자리 가까이: 용수철처럼 그 자리를 따라가며 버팀
      const dx = L.p[0] - S().p.x, dy = L.p[1] - S().p.y; jx = dx / 12 - S().pull[0] / G.JOY; jy = dy / 12 - S().pull[1] / G.JOY;
      const m = Math.hypot(jx, jy); if (m > 1) { jx /= m; jy /= m; }
      if (L.done && next > f + 5) next = f + 5;   // 거의 섰으면 곧 길을 다시 찾아요
    } else {
      while (k < pts.length - 1 && Math.hypot(pts[k][0] - S().p.x, pts[k][1] - S().p.y) < 10) k++;
      const t = pts[Math.min(pts.length - 1, k + 2)], dx = t[0] - S().p.x, dy = (!lureS && k >= pts.length - 3 ? -20 : t[1]) - S().p.y, l = Math.hypot(dx, dy) || 1;
      jx = dx / l; jy = dy / l;
    }
    // 사람처럼 경사 위에서는 (경사 + 자석) 힘에 맞서 조이스틱을 기울여 버팀 (경사·구멍 없는 곳에서는 그대로)
    const fl = G.floorAt(S().p.x, S().p.y);
    if (fl.fx || fl.fy) { const fx = fl.fx + S().pull[0], fy = fl.fy + S().pull[1]; jx -= fx / G.JOY; jy -= fy / G.JOY; const m = Math.hypot(jx, jy); if (m > 1) { jx /= m; jy /= m; } }
    G.joy.vx = jx; G.joy.vy = jy; G.update(1 / 60);
  }
  return { won: false, count: S().count, time: S().time, y: Math.round(S().p.y), replans };
}

// 판 하나 검사: i = 판 번호 또는 판 객체(시험 판). 문제 있으면 true
function checkLevel(L, i, tag) {
  const out = [];
  G.load(i); const S = G.S;
  for (const q of [L.start, ...L.flags]) for (const s of S.shapes) { const d = G.nearest(q[0], q[1], s)[0]; if (d < G.PR + 30) out.push(`점 ${q} 이 도형(n${s.n} @${s.x.toFixed(0)},${s.y}) 에 가까움 d=${d.toFixed(1)}`); }
  for (const q of [L.start, ...L.flags]) for (const o of S.holes) { const d = Math.hypot(q[0] - o.x, q[1] - o.y) - o.r; if (d < G.PR + 30) out.push(`점 ${q} 이 구멍(@${o.x},${o.y}) 에 가까움 d=${d.toFixed(1)}`); }
  for (const o of S.slopes) if (!['left', 'right', 'up', 'down'].includes(o.dir)) out.push(`경사(@${o.x},${o.y}) 방향 dir='${o.dir}' 을 모름`);
  for (let a = 0; a < S.shapes.length; a++) for (let b = a + 1; b < S.shapes.length; b++) if (G.overlap(S.shapes[a], S.shapes[b])) out.push(`도형 ${a},${b} 겹침`);
  // 회전 판: 도는 도형을 원판으로 보면 길이 없어야 함(돌려야만 지나감), 도는 도형은 이웃에 안 부딪히고 한 바퀴 돌아야 함
  const spin = S.shapes.filter(s => !s.lock);
  if (spin.length) {
    if (path(grid('disc'), L.start[0], L.start[1])) out.push('회전 없이도 길 있음 (도는 도형을 원판으로 봐도 출구까지 감)');
    for (const s of spin) {
      const a0 = s.ang; let hit = 0;
      for (let k = 0; k < 72; k++) { s.ang = a0 + k * Math.PI / 36; if (G.S.shapes.some(o => o !== s && G.overlap(s, o))) hit++; }
      s.ang = a0; if (hit) out.push(`도는 도형(@${s.x},${s.y}) 이 한 바퀴 못 돎 (72 각도 중 ${hit}곳에서 부딪힘)`);
    }
  }
  G.hide(); for (let k = 0; k < 180; k++) G.update(1 / 60); if (G.S.count) out.push('가만히 있어도 붙음');
  // 길 검사: 회전 판은 도는 도형을 돌려서 열었다고 보고 찾아요 (처음엔 닫혀 있는 게 정상)
  G.load(i); const gr = grid(spin.length ? 'open' : undefined), p = path(gr, L.start[0], L.start[1]);
  if (!p) out.push(spin.length ? '길 없음 (도는 도형을 다 열어도 출구까지 안전한 길이 없음)' : '길 없음 (처음 배치에서 출구까지 안전한 길이 없음)');
  const b = bot(i);
  console.log(`${out.length ? '✗' : '✓'} ${tag}  길:${p ? '있음' : '없음'}  자동플레이: ${b.won ? '탈출' : '실패 y=' + b.y} 철컥 ${b.count}번 ${b.time.toFixed(1)}초`);
  for (const o of out) console.log('   - ' + o);
  return out.length > 0 || !b.won;
}

let bad = 0;
G.LEVELS.forEach((L, i) => {
  const tag = `${L.w}-${G.LEVELS.slice(0, i + 1).filter(o => o.w === L.w).length} ${L.name} (h=${L.h}, 도형 ${L.shapes.length}개)`;
  if (checkLevel(L, i, tag)) bad++;
});
console.log(bad ? `\n문제 있는 판 ${bad}개` : '\n모든 판 통과');

/* ---------- 시험 판: 경사·구멍 동작 확인용. 테스트 안에서만 쓰고 게임 LEVELS 에는 없음 ---------- */
const sq = (x, y, r = 34) => ({ n: 4, x, y, r, a: 45, lock: 1 }), hx = (x, y, r = 34) => ({ n: 6, x, y, r, a: 0, lock: 1 });
const TEST_LEVELS = [
  { name: '경사 시험', h: 1500, start: [180, 1450], flags: [[180, 820]],
    shapes: [hx(30, 1150), sq(330, 1150), sq(180, 980), hx(40, 560), hx(320, 560), sq(180, 260)],
    slopes: [{ x: 0, y: 1080, w: 360, h: 150, dir: 'left' },    // 옆으로 미는 띠 (왼쪽 자석 쪽으로)
             { x: 90, y: 600, w: 180, h: 160, dir: 'down' },     // 거슬러 올라가야 하는 경사
             { x: 0, y: 380, w: 360, h: 120, dir: 'right' },
             { x: 120, y: 60, w: 120, h: 120, dir: 'up' }] },   // 출구 쪽으로 밀어 주는 경사
  { name: '구멍 시험', h: 1500, start: [180, 1450], flags: [[180, 850], [180, 520]],
    shapes: [hx(30, 1000), hx(330, 1000), sq(180, 250)],
    holes: [{ x: 180, y: 1150, r: 32 }, { x: 90, y: 700, r: 28 }, { x: 270, y: 700, r: 28 }, { x: 180, y: 680, r: 24 }, { x: 100, y: 380, r: 30 }],
    slopes: [{ x: 160, y: 330, w: 200, h: 100, dir: 'left' }] },    // 구멍 쪽으로 미는 경사
];
console.log('\n── 시험 판 (테스트 전용, 게임에는 없음) ──');
let tbad = 0;
TEST_LEVELS.forEach((L, i) => {
  G.joy.vx = G.joy.vy = 0;   // 앞 판 봇이 남긴 조이스틱 값을 지움 ("가만히" 검사가 진짜 가만히 있도록)
  if (checkLevel(L, L, `시험-${i + 1} ${L.name} (h=${L.h}, 도형 ${L.shapes.length}개, 경사 ${(L.slopes || []).length}개, 구멍 ${(L.holes || []).length}개)`)) tbad++;
});
// 기믹 단위 검사: 실제 게임 update() 로 경사·구멍이 정말 그렇게 움직이는지
const unit = [];
{ // 경사: 손 놓고 있으면 dir 쪽으로 미끄러짐
  G.load(TEST_LEVELS[0]); G.hide(); const S = G.S; G.joy.vx = G.joy.vy = 0; S.p.x = 200; S.p.y = 1100; S.inv = 0;
  for (let k = 0; k < 30; k++) G.update(1 / 60);
  const dx = S.p.x - 200, dy = S.p.y - 1100;
  unit.push([dx < -25 && Math.abs(dy) < 1, `경사(left) 0.5초 손 놓음 → x ${dx.toFixed(1)}, y ${dy.toFixed(1)} (왼쪽으로 약 35 기대)`]);
}
{ // 경사 + 조이스틱 반대로 → 버틸 수 있음
  G.load(TEST_LEVELS[0]); G.hide(); const S = G.S; G.joy.vx = 1; G.joy.vy = 0; S.p.x = 200; S.p.y = 1100; S.inv = 0;
  for (let k = 0; k < 30; k++) G.update(1 / 60);
  unit.push([S.p.x > 200, `경사(left)에서 오른쪽으로 밀면 → x ${(S.p.x - 200).toFixed(1)} (앞으로 가야 함)`]); G.joy.vx = 0;
}
{ // 구멍: 빠지면 쏙 → 철컥 1번 → 체크포인트로
  G.load(TEST_LEVELS[1]); G.hide(); const S = G.S; G.joy.vx = 0; G.joy.vy = -1; S.p.x = 180; S.p.y = 1200; S.inv = 0;
  let fell = false; for (let k = 0; k < 60 && !fell; k++) { G.update(1 / 60); fell = !!S.caught?.hole; }
  const c = S.count; G.joy.vy = 0; for (let k = 0; k < 60; k++) G.update(1 / 60);
  unit.push([fell && c === 1 && S.p.x === 180 && S.p.y === 1450 && !S.caught, `구멍에 빠짐=${fell}, 철컥 ${c}번, 돌아간 곳 ${Math.round(S.p.x)},${Math.round(S.p.y)} (시작점 180,1450 기대)`]);
}
{ // 모서리 규칙: 꼭짓점에 닿으면 안 붙고 밀려남 / 변 가운데에 닿으면 철컥
  const one = { name: '모서리 시험', h: 1000, start: [180, 950], flags: [], shapes: [{ n: 4, x: 180, y: 500, r: 40, a: 45, lock: 1 }] };
  G.load(one); G.hide(); let S = G.S; S.shapes[0].ang = Math.PI / 2;   // 꼭짓점이 정확히 아래를 향함
  const vy = Math.max(...G.verts(S.shapes[0]).map(v => v[1]));
  S.p.x = 180; S.p.y = vy + 20; S.inv = 0; G.joy.vx = 0; G.joy.vy = -1;
  for (let k = 0; k < 20; k++) G.update(1 / 60);
  const d1 = G.touch(S.p.x, S.p.y, S.shapes[0]);
  unit.push([S.count === 0 && !d1.ins && d1.d >= G.PR - 0.01, `모서리 규칙: 꼭짓점으로 밀고 들어가도 철컥 ${S.count}번, 도형까지 ${d1.d.toFixed(1)} (0번, ${G.PR} 이상 기대)`]);
  G.load(one); G.hide(); S = G.S; S.shapes[0].ang = Math.PI / 4;   // 변이 아래를 향함(평평)
  const vy2 = Math.max(...G.verts(S.shapes[0]).map(v => v[1]));
  S.p.x = 180; S.p.y = vy2 + 20; S.inv = 0; G.joy.vy = -1;
  let hit = false; for (let k = 0; k < 30 && !hit; k++) { G.update(1 / 60); hit = !!S.caught; }
  unit.push([hit && S.count === 1, `모서리 규칙: 변 가운데로 가면 철컥=${hit} (true 기대)`]); G.joy.vy = 0;
}
{ // 기존 판에는 경사·구멍 힘이 없음
  G.load(0); let z = true; for (let y = 0; y < G.S.h; y += 50) for (let x = 0; x <= G.W; x += 30) { const f = G.floorAt(x, y); if (f.fx || f.fy) z = false; }
  unit.push([z, '경사·구멍 없는 판(1-1)에서 바닥 힘이 모두 0']);
}
for (const [ok, msg] of unit) { console.log(`${ok ? '✓' : '✗'} 기믹 검사: ${msg}`); if (!ok) tbad++; }
console.log(tbad ? `\n시험 판·기믹 검사 문제 ${tbad}개` : '\n시험 판·기믹 검사 모두 통과');
process.exitCode = bad || tbad ? 1 : 0;
