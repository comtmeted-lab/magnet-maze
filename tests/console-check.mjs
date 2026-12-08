#!/usr/bin/env node
/**
 * tests/console-check.mjs — 브라우저 콘솔 오류만 자동으로 검사합니다.
 *
 * 게임 안전 키트(tests/smoke.mjs)의 "브라우저 콘솔 검사" 부분만 떼어 낸 버전입니다.
 * 다른 점: Playwright 없이, 이 PC에 이미 깔린 Chrome(없으면 Edge)을 헤드리스로 직접 띄웁니다.
 * 그래서 npm 설치나 package.json 이 필요 없고 Node.js 만 있으면 됩니다.
 *
 * 하는 일
 *   1) 이 폴더를 임시 로컬 서버(http://127.0.0.1:<빈 포트>)로 엽니다.
 *   2) 헤드리스 브라우저로 index.html 을 열고 몇 초 기다립니다.
 *   3) 그동안 나온 console.error, 잡히지 않은 오류(예외), 파일 못 불러옴 같은 브라우저 오류를 모읍니다.
 *   4) 첫 실행 때 나온 오류는 "기존 오류"로 tests/.console-baseline.json 에 적고, 다음부터는 새 오류만 실패로 봅니다.
 *
 * 하지 않는 일
 *   - 게임 파일을 고치거나 지우지 않습니다. (읽기만)
 *   - 게임을 플레이하지 않습니다. "열었을 때 오류 없이 뜨는지"까지만 봅니다.
 *   - 새로 만드는 파일은 tests/.console-baseline.json 하나뿐입니다. (브라우저 임시 프로필은 끝나면 지웁니다)
 *
 * 실행
 *   node tests/console-check.mjs                    일반 검사
 *   node tests/console-check.mjs --update-baseline  지금 오류를 "기존 오류"로 다시 저장
 *   node tests/console-check.mjs --wait=5000        열고 기다리는 시간(밀리초, 기본 3000)
 *
 * 종료 코드: 0 = 통과, 2 = 새 콘솔 오류 있음, 1 = 검사기 자체 문제(브라우저를 못 찾음 등)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'index.html');
const BASELINE = path.join(ROOT, 'tests', '.console-baseline.json');

const ARGS = process.argv.slice(2);
const UPDATE_BASELINE = ARGS.includes('--update-baseline');
const WAIT_MS = Number((ARGS.find((a) => a.startsWith('--wait=')) || '').split('=')[1]) || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};

const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.error(`[console-check] ${msg}`);
  process.exit(1);
}

/* ───────────── 임시 로컬 서버 (읽기만) ───────────── */

function startServer() {
  const prefix = ROOT + path.sep;
  const server = http.createServer((req, res) => {
    let urlPath = String(req.url || '/').split('?')[0].split('#')[0];
    try { urlPath = decodeURIComponent(urlPath); } catch { /* 그대로 */ }
    let target = urlPath === '/' ? ENTRY : path.join(ROOT, urlPath.replace(/^\/+/, ''));
    if (!target.startsWith(prefix)) return res.writeHead(403).end();
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
    if (!fs.existsSync(target)) {
      // 브라우저가 알아서 찾는 favicon 은 게임 오류가 아니므로 조용히 넘긴다.
      return res.writeHead(urlPath === '/favicon.ico' ? 204 : 404).end();
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(target).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/* ───────────── 헤드리스 브라우저 + DevTools 연결 ───────────── */

async function launchBrowser() {
  const exe = BROWSERS.find((p) => fs.existsSync(p));
  if (!exe) fail('Chrome 이나 Edge 를 찾지 못했습니다. CHROME_PATH 환경변수로 브라우저 위치를 알려 주세요.');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'console-check-'));
  const proc = spawn(exe, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ], { stdio: 'ignore' });

  // 브라우저가 고른 디버깅 포트는 프로필 폴더의 DevToolsActivePort 파일에 적힌다.
  const portFile = path.join(profile, 'DevToolsActivePort');
  let port = 0;
  for (let i = 0; i < 100 && !port; i += 1) {
    await sleep(100);
    try { port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch { /* 아직 */ }
  }
  const close = async () => {
    try { proc.kill(); } catch { /* 이미 꺼짐 */ }
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 잠긴 파일은 무시 */ }
  };
  if (!port) { await close(); fail(`브라우저(${path.basename(exe)})를 띄우지 못했습니다.`); }
  return { exe, port, close };
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  });
  return new Promise((resolve, reject) => {
    ws.addEventListener('error', () => reject(new Error('DevTools 연결 실패')));
    ws.addEventListener('open', () => resolve({
      send: (method, params = {}) => new Promise((res) => {
        const id = nextId++;
        pending.set(id, res);
        ws.send(JSON.stringify({ id, method, params }));
      }),
      on: (fn) => listeners.push(fn),
      close: () => ws.close(),
    }));
  });
}

/* ───────────── 오류 모으기 ───────────── */

function shortUrl(url) {
  return String(url || '').replace(/^https?:\/\/127\.0\.0\.1:\d+\//, '');
}

async function collectErrors(pageUrl) {
  const browser = await launchBrowser();
  const found = [];
  try {
    const target = await (await fetch(`http://127.0.0.1:${browser.port}/json/new?about:blank`, { method: 'PUT' })).json();
    const cdp = await connect(target.webSocketDebuggerUrl);

    cdp.on(({ method, params }) => {
      if (method === 'Runtime.consoleAPICalled' && (params.type === 'error' || params.type === 'assert')) {
        const text = params.args.map((a) => a.value ?? a.description ?? '').join(' ');
        const f = params.stackTrace && params.stackTrace.callFrames[0];
        found.push({ kind: 'console.error', text, where: f ? `${shortUrl(f.url)}:${f.lineNumber + 1}` : '' });
      } else if (method === 'Runtime.exceptionThrown') {
        const d = params.exceptionDetails;
        const text = (d.exception && d.exception.description ? d.exception.description.split('\n')[0] : '') || d.text;
        found.push({ kind: '잡히지 않은 오류', text, where: d.url ? `${shortUrl(d.url)}:${d.lineNumber + 1}` : '' });
      } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
        const e = params.entry;
        found.push({ kind: `브라우저 ${e.source}`, text: e.text, where: shortUrl(e.url) });
      }
    });

    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: pageUrl });
    await sleep(WAIT_MS); // 첫 화면·초기화 중에 나는 오류까지 기다린다
    cdp.close();
  } finally {
    await browser.close();
  }
  return { found, browserName: path.basename(browser.exe) };
}

/* ───────────── 기준선 ───────────── */

const keyOf = (e) => `${e.kind}::${String(e.text).replace(/\s+/g, ' ').trim().slice(0, 200)}`;

function readBaseline() {
  try {
    const data = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
    return Array.isArray(data.errors) ? new Set(data.errors) : null;
  } catch {
    return null;
  }
}

function writeBaseline(keys) {
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(BASELINE, JSON.stringify({
    note: '첫 검사 때 이미 있던 브라우저 콘솔 오류 목록입니다. 여기 있는 오류는 실패로 보지 않습니다. 지우면 다음 검사 때 다시 만들어집니다.',
    createdAt: new Date().toISOString(),
    errors: [...new Set(keys)].sort(),
  }, null, 2) + '\n', 'utf8');
}

/* ───────────── 실행 ───────────── */

async function main() {
  if (!fs.existsSync(ENTRY)) fail(`index.html 이 없습니다: ${ENTRY}`);

  const server = await startServer();
  let result;
  try {
    result = await collectErrors(`http://127.0.0.1:${server.address().port}/index.html`);
  } finally {
    server.close();
  }
  const { found, browserName } = result;

  const groups = new Map();
  for (const e of found) {
    const k = keyOf(e);
    if (!groups.has(k)) groups.set(k, { e, count: 0 });
    groups.get(k).count += 1;
  }

  const out = ['', '━━━━━━ 브라우저 콘솔 오류 검사 ━━━━━━',
    `검사 위치 : ${ROOT}`,
    `브라우저  : ${browserName} (헤드리스), 연 뒤 ${WAIT_MS / 1000}초 관찰`,
    `관측 오류 : ${found.length}건`];

  const baseline = readBaseline();
  const newOnes = [];
  if (!baseline || UPDATE_BASELINE) {
    writeBaseline([...groups.keys()]);
    out.push(UPDATE_BASELINE
      ? `[안내] 지금 오류 ${groups.size}종을 기준선으로 다시 저장했습니다 (tests/.console-baseline.json).`
      : `[안내] 첫 검사입니다. 지금 있던 오류 ${groups.size}종을 "기존 오류"로 기록했습니다 (tests/.console-baseline.json). 다음부터는 새 오류만 실패로 봅니다.`);
    for (const { e, count } of groups.values()) {
      out.push(`  · 기존 오류로 기록: ${e.kind} — ${String(e.text).slice(0, 160)}${count > 1 ? ` (${count}회)` : ''}`);
    }
  } else {
    for (const [k, g] of groups) if (!baseline.has(k)) newOnes.push(g);
    for (const { e, count } of newOnes) {
      out.push(`[실패] ${e.kind}: ${String(e.text).slice(0, 400)}${e.where ? ` (${e.where})` : ''}${count > 1 ? ` — ${count}회 반복` : ''}`);
    }
    const known = found.length - newOnes.reduce((s, g) => s + g.count, 0);
    if (known > 0) out.push(`[안내] 기준선에 있던 기존 오류 ${known}건은 통과 처리했습니다.`);
  }

  out.push('', newOnes.length === 0 ? '결과: 통과 (새 콘솔 오류 0건)' : `결과: 실패 (새 콘솔 오류 ${newOnes.length}종)`, '');
  console.log(out.join('\n'));
  process.exit(newOnes.length === 0 ? 0 : 2);
}

main().catch((err) => fail(`검사기 자체 오류: ${(err && err.stack) || err}`));
