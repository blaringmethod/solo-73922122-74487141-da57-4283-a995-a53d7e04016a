/**
 * 浏览器端到端场景（Playwright）：在真实 Chromium 中走完整工作流，
 * 重点核对「重叠补偿」与「无解保留现档」两条主路径，以及画布坐标映射、
 * 区间输入、选项作废/重算、应用联动等 UI 链路。
 *
 * 由 scripts/e2e.mjs 或外部 runner 调用；不直接 import playwright，
 * 以便在隔离目录安装的 Playwright 中复用同一份场景。
 */

import { writeFileSync } from 'node:fs';

export const FIXTURE_W = 240;
export const FIXTURE_H = 160;

// 与 scripts/make-fixture.mjs 约定的场景坐标
const P1 = { x: 60, y: 80, gray: 128 }; // 框 A∩B 重叠点
const P2 = { x: 180, y: 80, gray: 64 }; // 仅框 A

export async function runE2E({ chromium, baseUrl, fixturePath, log = console.log }) {
  const checks = [];
  const check = (name, cond, extra = '') => {
    checks.push({ name, ok: Boolean(cond), extra });
    log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
    if (!cond) throw new Error(`E2E 断言失败：${name} ${extra}`);
  };

  const browser = await chromium.launch({
    headless: true,
    // 容器/CI 中常以非 root 且受限用户命名空间运行，关闭沙箱并使用 /tmp 共享内存
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`);
  });

  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('#loadBtn', { timeout: 10000 });

    // 1) 载入灰度 PNG（成功后 dropHint 会被加上 hidden 类，display:none）
    await page.setInputFiles('#fileInput', fixturePath);
    await page.waitForFunction(
      () => document.getElementById('dropHint')?.classList.contains('hidden') === true,
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () => document.getElementById('stageMeta')?.textContent?.includes('240×160'),
      { timeout: 10000 },
    );
    const canvas = page.locator('#canvas');
    await canvas.waitFor({ state: 'visible' });
    check('PNG 载入并识别为 240×160 灰度图', true);

    const canvasBox = await canvas.boundingBox();
    const toClient = (ix, iy) => ({
      x: canvasBox.x + ((ix + 0.5) / FIXTURE_W) * canvasBox.width,
      y: canvasBox.y + ((iy + 0.5) / FIXTURE_H) * canvasBox.height,
    });
    const dragRect = async (x0, y0, x1, y1) => {
      const a = toClient(x0, y0);
      const b = toClient(x1, y1);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 16 });
      await page.mouse.up();
      await page.waitForTimeout(60);
    };
    const clickImage = async (ix, iy) => {
      const p = toClient(ix, iy);
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(60);
    };

    // 2) 画两个重叠框：A 大框覆盖 P1/P2；B 小框只覆盖 P1
    await page.click('button[data-tool="box"]');
    await dragRect(30, 40, 210, 120); // 框 1 = A
    await page.waitForSelector('.box-row', { count: 1 });
    await dragRect(30, 40, 100, 120); // 框 2 = B（与 A 重叠）
    await page.waitForSelector('.box-row', { count: 2 });
    check('画出 2 个曝光框', (await page.locator('.box-row').count()) === 2);
    check('框计数显示 2 / 8', (await page.locator('#boxCount').textContent()).includes('2 / 8'));

    // 3) 放置两个保护样点（默认区间=原灰度）
    await page.click('button[data-tool="sample"]');
    await clickImage(P1.x, P1.y);
    await page.waitForSelector('.sample-row', { count: 1 });
    await clickImage(P2.x, P2.y);
    await page.waitForSelector('.sample-row', { count: 2 });
    check('放置 2 个保护样点', (await page.locator('.sample-row').count()) === 2);
    check('样点计数显示 2 / 24', (await page.locator('#sampleCount').textContent()).includes('2 / 24'));

    // P2 原灰度 64，把它的闭区间改成 [128,128]（与 P1 一致，形成补偿约束）
    const rows = page.locator('.sample-row');
    await rows.nth(1).locator('input[data-interval="low"]').fill('128');
    await rows.nth(1).locator('input[data-interval="high"]').fill('128');
    await page.waitForTimeout(120);

    // 4) 把框 B（第 2 行）现用档设为 +2
    await page.locator('.box-row').nth(1).locator('select[data-stop]').selectOption('2');
    await page.waitForTimeout(120);
    check(
      '框 B 现用档改为 +2',
      (await page.locator('.box-row').nth(1).locator('select[data-stop]').inputValue()) === '2',
    );

    // 5) 选中框 A（第 1 行）→ 应只有 +1 档可行
    await page.locator('.box-row').nth(0).locator('.box-select').click();
    await page.waitForSelector('.opt-btn', { timeout: 5000 });
    const enabledOpts = page.locator('.opt-btn:not([disabled])');
    const disabledOpts = page.locator('.opt-btn[disabled]');
    const enabledCount = await enabledOpts.count();
    const disabledCount = await disabledOpts.count();
    check('选中 A 后恰有 1 个可用档', enabledCount === 1, `enabled=${enabledCount}, disabled=${disabledCount}`);
    const optText = (await enabledOpts.first().innerText()).replace(/\s+/g, ' ');
    check('唯一可用档是 +1 且预览联动 B 2→-1', optText.includes('+1') && optText.includes('框2') && optText.includes('2→-1'), optText);

    // 6) 点选 +1 → 同时更新；断言横幅与两个下拉框、样点合格状态
    await enabledOpts.first().click();
    await page.waitForSelector('.apply-banner', { timeout: 5000 });
    const banner = (await page.locator('.apply-banner').innerText()).replace(/\s+/g, ' ');
    check('应用横幅列出联动框 2：2 → -1', banner.includes('框 2') && banner.includes('2 → -1'), banner.slice(0, 200));
    check('横幅给出最小联动代价 3', banner.includes('Σ|Δ') === false ? banner.includes('= 3') : banner.includes('= 3'), 'cost=3');
    const aStop = await page.locator('.box-row').nth(0).locator('select[data-stop]').inputValue();
    const bStop = await page.locator('.box-row').nth(1).locator('select[data-stop]').inputValue();
    check('框 A 已更新为 +1', aStop === '1', `A=${aStop}`);
    check('框 B 已联动为 -1', bStop === '-1', `B=${bStop}`);
    await page.waitForTimeout(100);
    const passBadges = await page.locator('.sample-row .badge.pass').count();
    check('两个样点在新档位下均合格', passBadges === 2, `pass badges=${passBadges}`);

    // 应用后旧选项作废：求解面板应出现「重新计算」
    await page.waitForSelector('[data-recompute]', { timeout: 5000 });
    check('应用后旧选项作废并提供重新计算', true);

    // 7) 无解路径：把 P2 区间改成 [400,500]，g=64 无整数总档可落入
    await rows.nth(1).locator('input[data-interval="low"]').fill('400');
    await rows.nth(1).locator('input[data-interval="high"]').fill('500');
    await page.waitForTimeout(120);
    await page.locator('[data-recompute]').first().click();
    await page.waitForSelector('.no-solution-banner', { timeout: 5000 });
    const noSol = (await page.locator('.solver-panel .no-solution-banner').first().innerText()).replace(/\s+/g, ' ');
    check('无解时显示「无可用档 / 保留各框现档」', noSol.includes('无可用档') && noSol.includes('保留各框现档'), noSol.slice(0, 160));
    check('无解时不渲染可用档网格', (await page.locator('.opt-grid').count()) === 0);
    const aStop2 = await page.locator('.box-row').nth(0).locator('select[data-stop]').inputValue();
    const bStop2 = await page.locator('.box-row').nth(1).locator('select[data-stop]').inputValue();
    check('无可用档时保留现档（A=1, B=-1）', aStop2 === '1' && bStop2 === '-1', `A=${aStop2} B=${bStop2}`);

    // 8) 非法区间（下限>上限）给出校验提示，且不崩溃
    await rows.nth(1).locator('input[data-interval="low"]').fill('300');
    await rows.nth(1).locator('input[data-interval="high"]').fill('100');
    await page.waitForTimeout(120);
    const invalidHint = await page.locator('.solver-panel .no-solution-banner').first().innerText();
    check('下限大于上限时提示区间无效', invalidHint.includes('下限大于上限'), invalidHint.slice(0, 120));

    check('浏览器无未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
  } catch (err) {
    await page.screenshot({ path: '/tmp/pw/e2e-fail.png', fullPage: true }).catch(() => {});
    await page.content().then((html) => writeFileSync('/tmp/pw/e2e-fail.html', html)).catch(() => {});
    throw err;
  } finally {
    await page.close();
    await browser.close();
  }

  log(`\nE2E 场景完成：${checks.length} 项断言全部通过。`);
  return { checks, pageErrors };
}
