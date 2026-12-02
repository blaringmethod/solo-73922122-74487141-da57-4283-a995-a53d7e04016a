/**
 * 核心逻辑自测（Node 直接运行，由 esbuild 打包后执行）：
 *  1. 未舍入灰度核对（含四舍五入陷阱）
 *  2. 重叠补偿的确定场景（双框重叠、三框最小联动平局）
 *  3. 无解场景（区间空档、同框冲突需求、未覆盖点、零灰度、非法区间）
 *  4. 随机实例与独立暴力枚举对拍（可行档集合 + 最小代价）
 *  5. 8 框 × 24 样点满规模性能
 *
 * 运行：npm run selftest
 */

import assert from 'node:assert/strict';
import {
  STOP_LEVELS,
  solveOptions,
  type ExposureBoxInput,
  type ProtectionSampleInput,
  type StopPlan,
  type SolveOptionsInput,
} from '../src/core/solver';
import { evaluateSample } from '../src/core/evaluate';
import { rectContains } from '../src/core/geometry';

let passed = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push(name);
    console.error(`  ✗ ${name}`);
    console.error(`    ${(err as Error).stack ?? err}`);
  }
}

/** 独立暴力枚举：7^n 全分配，逐样点用未舍入值判定，统计每档最小代价。 */
function bruteForceOracle(input: SolveOptionsInput): {
  feasible: boolean[];
  minCost: number[];
} {
  const n = input.boxes.length;
  const selIdx = input.boxes.findIndex((b) => b.id === input.selectedBoxId);
  const cover: number[][] = input.samples.map((s) =>
    input.boxes.map((b, j) => (rectContains(b, s.x, s.y) ? j : -1)).filter((j) => j >= 0),
  );
  const feasible = new Array<boolean>(7).fill(false);
  const minCost = new Array<number>(7).fill(Number.POSITIVE_INFINITY);
  const assignment = new Array<number>(n).fill(0);
  const total = 7 ** n;

  for (let code = 0; code < total; code += 1) {
    let c = code;
    for (let j = 0; j < n; j += 1) {
      assignment[j] = STOP_LEVELS[c % 7];
      c = Math.floor(c / 7);
    }
    let ok = true;
    for (let i = 0; i < input.samples.length; i += 1) {
      const s = input.samples[i];
      let totalStops = 0;
      for (const j of cover[i]) totalStops += assignment[j];
      const value = s.gray * 2 ** totalStops;
      if (!(value >= s.low && value <= s.high)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const ki = assignment[selIdx] + 3;
    feasible[ki] = true;
    let cost = 0;
    input.boxes.forEach((b, j) => {
      if (j !== selIdx) cost += Math.abs(assignment[j] - b.stop);
    });
    if (cost < minCost[ki]) minCost[ki] = cost;
  }
  return { feasible, minCost };
}

/** 断言方案满足全部样点，且代价与方案记录一致。 */
function assertPlanValid(input: SolveOptionsInput, plan: StopPlan): void {
  const selIdx = input.boxes.findIndex((b) => b.id === input.selectedBoxId);
  assert.equal(plan.nextStops.length, input.boxes.length);
  input.boxes.forEach((b, j) => {
    assert.ok(STOP_LEVELS.includes(plan.nextStops[j]), '新档位必须在 -3..3');
  });
  for (const s of input.samples) {
    let totalStops = 0;
    input.boxes.forEach((b, j) => {
      if (rectContains(b, s.x, s.y)) totalStops += plan.nextStops[j];
    });
    const value = s.gray * 2 ** totalStops;
    assert.ok(
      value >= s.low && value <= s.high,
      `方案不满足样点 ${s.id}: g=${s.gray} S=${totalStops} v=${value} interval=[${s.low},${s.high}]`,
    );
  }
  let cost = 0;
  input.boxes.forEach((b, j) => {
    if (j !== selIdx) cost += Math.abs(plan.nextStops[j] - b.stop);
  });
  assert.equal(plan.partnerCost, cost, 'partnerCost 必须等于其余框 |Δ| 之和');
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const box = (id: string, x0: number, y0: number, x1: number, y1: number, stop: number): ExposureBoxInput => ({
  id,
  x0,
  y0,
  x1,
  y1,
  stop,
});

const sample = (
  id: string,
  x: number,
  y: number,
  gray: number,
  low: number,
  high: number,
): ProtectionSampleInput => ({ id, x, y, gray, low, high });

// ---------------------------------------------------------------- 1. 未舍入

console.log('\n[1] 未舍入灰度核对');

test('g=3、总档 -1 的未舍入值是 1.5，闭区间 [1.5,1.5] 合格', () => {
  const b = box('A', 0, 0, 4, 4, -1);
  const ev = evaluateSample(sample('s', 0, 0, 3, 1.5, 1.5), [b]);
  assert.equal(ev.totalStops, -1);
  assert.equal(ev.value, 1.5);
  assert.equal(ev.pass, true);
});

test('同一未舍入值 1.5 不满足整数区间 [2,2]（防止先取整的错误）', () => {
  const b = box('A', 0, 0, 4, 4, -1);
  const ev = evaluateSample(sample('s', 0, 0, 3, 2, 2), [b]);
  assert.equal(ev.value, 1.5);
  assert.equal(ev.pass, false);
});

test('g=100、S=-1 精确等于 50，[50,50] 闭区间合格', () => {
  const b = box('A', 0, 0, 4, 4, -1);
  const ev = evaluateSample(sample('s', 1, 1, 100, 50, 50), [b]);
  assert.equal(ev.value, 50);
  assert.equal(ev.pass, true);
});

// ---------------------------------------------------------------- 2. 重叠补偿

console.log('\n[2] 重叠补偿');

test('两框完全重叠、样点要求总档 0：选 A 的 7 个档都可由 B 反号配合', () => {
  const input: SolveOptionsInput = {
    boxes: [box('A', 0, 0, 10, 10, 1), box('B', 0, 0, 10, 10, 0)],
    samples: [sample('p1', 1, 1, 128, 128, 128)],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  assert.deepEqual(
    res.options.map((o) => o.feasible),
    [true, true, true, true, true, true, true],
  );
  const k2 = res.options.find((o) => o.stop === 2);
  assert.ok(k2?.plan);
  assert.equal(k2.plan.partnerCost, 2);
  assert.deepEqual(
    k2.plan.linkedChanges.map((c) => [c.boxId, c.from, c.to]),
    [['B', 0, -2]],
  );
  assertPlanValid(input, k2.plan);

  const km3 = res.options.find((o) => o.stop === -3);
  assert.ok(km3?.plan);
  assert.equal(km3.plan.partnerCost, 3);
  assert.deepEqual(
    km3.plan.linkedChanges.map((c) => c.to),
    [3],
  );
});

test('重叠点保总档 0 + A 独占点要求 A=+1：只有 k=1 可行，B 联动 2→-1', () => {
  const input: SolveOptionsInput = {
    boxes: [box('A', 0, 0, 10, 10, 0), box('B', 0, 0, 2, 2, 2)],
    samples: [
      sample('s1', 1, 1, 128, 128, 128), // A∩B：kA+kB=0
      sample('s2', 5, 5, 64, 128, 128), // 仅 A：64*2^kA=128 → kA=1
    ],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  assert.equal(res.anyFeasible, true);
  assert.deepEqual(
    res.options.filter((o) => o.feasible).map((o) => o.stop),
    [1],
  );
  const plan = res.options[4].plan; // stop=1 位于索引 1+3=4
  assert.ok(plan);
  assert.equal(plan.partnerCost, 3);
  assert.deepEqual(
    plan.linkedChanges.map((c) => [c.boxId, c.from, c.to, c.delta]),
    [['B', 2, -1, -3]],
  );
  // 选中框自身 0→1 出现在 changes 但不计入 partnerCost
  const selectedChange = plan.changes.find((c) => c.role === 'selected');
  assert.deepEqual([selectedChange?.from, selectedChange?.to], [0, 1]);
  assertPlanValid(input, plan);
});

test('三框重叠、最小联动平局：代价同为 1 时按联动框数与字典序选定 B 2→1', () => {
  const input: SolveOptionsInput = {
    boxes: [
      box('A', 0, 0, 20, 20, 0),
      box('B', 0, 0, 20, 20, 2),
      box('C', 0, 0, 20, 20, -1),
    ],
    samples: [sample('p', 3, 3, 128, 128, 128)],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  const k0 = res.options[3]; // stop=0
  assert.ok(k0.feasible && k0.plan);
  assert.deepEqual(k0.plan.nextStops, [0, 1, -1]);
  assert.equal(k0.plan.partnerCost, 1);
  assert.deepEqual(
    k0.plan.linkedChanges.map((c) => c.boxId),
    ['B'],
  );
  assertPlanValid(input, k0.plan);
});

test('零样点时所有档可行且其余框保持现档（代价 0）', () => {
  const input: SolveOptionsInput = {
    boxes: [box('A', 0, 0, 5, 5, 2), box('B', 0, 0, 5, 5, -2)],
    samples: [],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  assert.equal(res.anyFeasible, true);
  for (const o of res.options) {
    assert.ok(o.feasible && o.plan);
    assert.equal(o.plan.partnerCost, 0);
    assert.deepEqual(o.plan.nextStops, [o.stop, -2]);
    assert.equal(o.plan.linkedChanges.length, 0);
  }
});

// ---------------------------------------------------------------- 3. 无解

console.log('\n[3] 无解场景');

test('区间 [201,300] 对 g=100 落在相邻整数档 200 与 400 之间：无可用档且保留现档语义', () => {
  const input: SolveOptionsInput = {
    boxes: [box('A', 0, 0, 8, 8, 0)],
    samples: [sample('s', 0, 0, 100, 201, 300)],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  assert.equal(res.anyFeasible, false);
  assert.ok(res.options.every((o) => !o.feasible));
  assert.ok(res.diagnostics.some((d) => d.includes('没有任何整数总档')));
});

test('同一框上两个样点要求总档分别为 0 与 1：需求冲突，无解', () => {
  const input: SolveOptionsInput = {
    boxes: [box('A', 0, 0, 10, 10, 0)],
    samples: [
      sample('p1', 0, 0, 128, 128, 128), // S=0
      sample('p2', 1, 1, 64, 128, 128), // S=1
    ],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  assert.equal(res.anyFeasible, false);
  assert.ok(res.options.every((o) => o.plan === undefined));
});

test('样点不被任何框覆盖时总档恒为 0，区间不含原灰度则无解', () => {
  const input: SolveOptionsInput = {
    boxes: [box('A', 50, 50, 60, 60, 3)],
    samples: [sample('p', 0, 0, 10, 20, 20)],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  assert.equal(res.anyFeasible, false);
});

test('灰度 0 的样点：[0,0] 恒合格；[1,2] 恒不合格', () => {
  const ok: SolveOptionsInput = {
    boxes: [box('A', 0, 0, 4, 4, 3)],
    samples: [sample('z', 0, 0, 0, 0, 0)],
    selectedBoxId: 'A',
  };
  assert.equal(solveOptions(ok).anyFeasible, true);

  const bad: SolveOptionsInput = {
    ...ok,
    samples: [sample('z', 0, 0, 0, 1, 2)],
  };
  assert.equal(solveOptions(bad).anyFeasible, false);
});

test('非法区间（下限 > 上限）视为无解并给出诊断', () => {
  const input: SolveOptionsInput = {
    boxes: [box('A', 0, 0, 4, 4, 0)],
    samples: [sample('s', 0, 0, 128, 200, 100)],
    selectedBoxId: 'A',
  };
  const res = solveOptions(input);
  assert.equal(res.anyFeasible, false);
  assert.ok(res.diagnostics.length >= 1);
});

test('选中框 id 不存在：返回全不可行', () => {
  const res = solveOptions({
    boxes: [box('A', 0, 0, 4, 4, 0)],
    samples: [],
    selectedBoxId: 'ghost',
  });
  assert.equal(res.anyFeasible, false);
  assert.equal(res.options.length, 7);
});

// ---------------------------------------------------------------- 4. 随机对拍

console.log('\n[4] 随机实例与暴力枚举对拍（240 组，n≤5）');

test('求解器可行档集合与每档最小代价 == 独立暴力枚举', () => {
  const rnd = mulberry32(20261202);
  for (let trial = 0; trial < 240; trial += 1) {
    const n = 1 + Math.floor(rnd() * 5);
    const boxes: ExposureBoxInput[] = [];
    for (let j = 0; j < n; j += 1) {
      const ax = Math.floor(rnd() * 64);
      const ay = Math.floor(rnd() * 64);
      const bx = Math.floor(rnd() * 64);
      const by = Math.floor(rnd() * 64);
      boxes.push(
        box(
          `b${j}`,
          Math.min(ax, bx),
          Math.min(ay, by),
          Math.max(ax, bx),
          Math.max(ay, by),
          STOP_LEVELS[Math.floor(rnd() * 7)],
        ),
      );
    }
    const m = Math.floor(rnd() * 13);
    const samples: ProtectionSampleInput[] = [];
    for (let i = 0; i < m; i += 1) {
      const x = Math.floor(rnd() * 64);
      const y = Math.floor(rnd() * 64);
      const gray = Math.floor(rnd() * 256);
      const mode = trial % 3;
      let low: number;
      let high: number;
      if (mode === 0) {
        low = rnd() * 240;
        high = low + rnd() * 240;
      } else {
        const sStar = STOP_LEVELS[Math.floor(rnd() * 7)];
        const center = gray * 2 ** sStar;
        if (mode === 1) {
          low = center;
          high = center;
        } else {
          low = center * (1 - rnd() * 0.25);
          high = center * (1 + rnd() * 0.25);
        }
      }
      samples.push(sample(`s${i}`, x, y, gray, low, high));
    }
    const selectedBoxId = boxes[Math.floor(rnd() * n)].id;
    const input: SolveOptionsInput = { boxes, samples, selectedBoxId };

    const res = solveOptions(input);
    const oracle = bruteForceOracle(input);

    for (let ki = 0; ki < 7; ki += 1) {
      const stop = STOP_LEVELS[ki];
      const opt = res.options[ki];
      assert.equal(
        opt.feasible,
        oracle.feasible[ki],
        `trial ${trial} n=${n} k=${stop}: 可行集合不一致`,
      );
      if (oracle.feasible[ki]) {
        assert.ok(opt.plan, `trial ${trial} k=${stop} 应有方案`);
        assert.equal(
          opt.plan.partnerCost,
          oracle.minCost[ki],
          `trial ${trial} k=${stop}: 最小代价 ${opt.plan.partnerCost} != 暴力 ${oracle.minCost[ki]}`,
        );
        assertPlanValid(input, opt.plan);
      } else {
        assert.equal(opt.plan, undefined, `trial ${trial} k=${stop} 不应有方案`);
      }
    }

    // 确定性：同输入两次求解的档位向量完全一致
    const res2 = solveOptions(input);
    assert.deepEqual(
      res2.options.map((o) => o.plan?.nextStops ?? null),
      res.options.map((o) => o.plan?.nextStops ?? null),
      `trial ${trial} 结果不确定`,
    );
  }
});

// ---------------------------------------------------------------- 5. 满规模

console.log('\n[5] 满规模（8 框 / 24 样点）');

test('8 框 × 24 样点宽区间：7^8 全枚举规模下求解在 5s 内完成且方案有效', () => {
  const boxes: ExposureBoxInput[] = Array.from({ length: 8 }, (_, j) =>
    box(`b${j}`, 0, 0, 100, 100, STOP_LEVELS[j % 7]),
  );
  const samples: ProtectionSampleInput[] = Array.from({ length: 24 }, (_, i) =>
    sample(`s${i}`, i % 100, Math.floor(i / 24) * 50, 1 + ((i * 37) % 255), 0, 1e12),
  );
  const input: SolveOptionsInput = { boxes, samples, selectedBoxId: 'b0' };
  const t0 = performance.now();
  const res = solveOptions(input);
  const ms = performance.now() - t0;
  console.log(`    （满规模求解耗时 ${ms.toFixed(0)} ms，anyFeasible=${res.anyFeasible}）`);
  assert.ok(ms < 5000, `求解过慢: ${ms}ms`);
  assert.equal(res.anyFeasible, true);
  for (const o of res.options) {
    assert.ok(o.feasible && o.plan);
    assertPlanValid(input, o.plan);
  }
});

test('8 框重叠补偿大场景与独立递归枚举一致（含代价）', () => {
  const rnd = mulberry32(99);
  const boxes: ExposureBoxInput[] = Array.from({ length: 8 }, (_, j) =>
    box(
      `b${j}`,
      0,
      0,
      40 + (j % 3) * 10,
      40 + ((j + 1) % 3) * 10,
      STOP_LEVELS[Math.floor(rnd() * 7)],
    ),
  );
  const samples: ProtectionSampleInput[] = Array.from({ length: 10 }, (_, i) => {
    const gray = 20 + i * 20;
    // 混合：精确目标与随机宽区间
    if (i % 2 === 0) return sample(`s${i}`, 5 + i, 5, gray, gray * 2 ** (i % 5 - 2), gray * 2 ** (i % 5 - 2));
    return sample(`s${i}`, 10 + i, 10, gray, 0, 1e6);
  });
  const input: SolveOptionsInput = { boxes, samples, selectedBoxId: 'b7' };
  const res = solveOptions(input);
  const oracle = bruteForceOracle(input); // 7^8 = 5.76M
  for (let ki = 0; ki < 7; ki += 1) {
    assert.equal(res.options[ki].feasible, oracle.feasible[ki], `k=${STOP_LEVELS[ki]} 可行性不一致`);
    if (oracle.feasible[ki]) {
      assert.equal(res.options[ki].plan?.partnerCost, oracle.minCost[ki], `k=${STOP_LEVELS[ki]} 代价不一致`);
      assertPlanValid(input, res.options[ki].plan as StopPlan);
    }
  }
});

// ---------------------------------------------------------------- 汇总

console.log(`\n==================================================`);
if (failures.length === 0) {
  console.log(`自测全部通过：${passed} 个测试组。`);
  process.exit(0);
} else {
  console.error(`自测失败：${failures.length} 个组失败：${failures.join('; ')}`);
  process.exit(1);
}
