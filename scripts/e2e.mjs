/**
 * 浏览器端到端自测入口。
 *
 * 前置（一次性）：
 *   npm install
 *   npm run build
 *   npm i -D playwright && npx playwright install chromium
 *
 * 然后：
 *   npm run preview &        # 或：BASE_URL=http://127.0.0.1:4173 npm run e2e
 *   npm run e2e
 *
 * 若 4173 没有服务，本脚本会尝试自行启动 `vite preview` 并在结束后关闭。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:4173';
const FIXTURE = process.env.FIXTURE_PNG || join(ROOT, 'fixtures', 'test-gray.png');

async function isUp(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

let previewChild = null;
if (!(await isUp(BASE_URL))) {
  console.log(`未检测到 ${BASE_URL}，尝试启动 vite preview …`);
  previewChild = spawn('npm', ['run', 'preview'], { cwd: ROOT, stdio: 'inherit', shell: true });
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    if (await isUp(BASE_URL)) break;
  }
}

let playwright;
try {
  playwright = await import('playwright');
} catch {
  console.error('未安装 playwright。请先执行：npm i -D playwright && npx playwright install chromium');
  if (previewChild) previewChild.kill();
  process.exit(2);
}

const { runE2E } = await import('./e2e-scenario.mjs');
try {
  const result = await runE2E({
    chromium: playwright.chromium,
    baseUrl: BASE_URL,
    fixturePath: FIXTURE,
  });
  if (result.pageErrors.length > 0) process.exitCode = 1;
} catch {
  process.exitCode = 1;
} finally {
  if (previewChild) previewChild.kill();
}
