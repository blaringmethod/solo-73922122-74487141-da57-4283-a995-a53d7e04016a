/**
 * 曝光档求解器（纯函数，不依赖 DOM，可直接被 Node 自测复用）。
 *
 * 业务规则：
 *  - 每框档位为 -3..3 的整数；最多 8 框、最多 24 样点。
 *  - 样点 i 的总档数 S_i = 覆盖该点的各框档位之和。
 *  - 样点变换后灰度 v_i = gray_i * 2^S_i，必须落在用户给定的闭区间 [low, high]。
 *    2 的整数次幂与整数灰度相乘在 IEEE-754 下是精确的二进制缩放，
 *    因此这里直接用未舍入值比较，绝不先把 v 取整。
 *  - 选中框 sel 固定为候选档 k 时，其余框可任意取 -3..3；
 *    求使 Σ_{j≠sel} |next_j - current_j| 最小的联动方案。
 *
 * 算法（每个候选档 k 独立求解一次）：
 *  1. 把每个样点的区间约束折算成「允许的总档整数区间 [lo, hi]」
 *     （在 -3n..3n 上逐档计算精确灰度；gray=0 单独处理）。
 *  2. 先把选中框固定为 k 并计入各样点之和；对其余至多 7 个框做 DFS
 *     （7^7 = 823,543 个叶子/候选档，7 个候选合计最坏 5.76M）。
 *  3. 维护样点当前档和与「剩余未分配覆盖框数」，用可达区间
 *     [sum-3r, sum+3r] 与 [lo,hi] 求交剪枝。
 *  4. 分支按「距现档最近优先」枚举，使最小联动代价解尽早出现；
 *     配合代价分支限界（含平局联动框数的安全剪枝），宽区间场景接近 O(7n)。
 *  5. 每个 k 维护最优方案；平局规则确定性：联动框数更少 → 档位向量字典序更小。
 */

import { popcount, rectContains } from './geometry';

export const STOP_MIN = -3;
export const STOP_MAX = 3;
export const STOP_LEVELS: readonly number[] = [-3, -2, -1, 0, 1, 2, 3];
export const MAX_BOXES = 8;
export const MAX_SAMPLES = 24;

/** 8 框全部覆盖时总档数的理论上下界。 */
export const TOTAL_STOP_MIN = STOP_MIN * MAX_BOXES; // -24
export const TOTAL_STOP_MAX = STOP_MAX * MAX_BOXES; // 24

export interface ExposureBoxInput {
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 现用档（-3..3 整数） */
  stop: number;
}

export interface ProtectionSampleInput {
  id: string;
  x: number;
  y: number;
  /** 该像素的原始 8 位灰度 0..255 */
  gray: number;
  /** 保护灰度闭区间下界（未舍入判定） */
  low: number;
  /** 保护灰度闭区间上界 */
  high: number;
}

export interface StopChange {
  boxId: string;
  /** 改动前档位 */
  from: number;
  /** 改动后档位 */
  to: number;
  delta: number;
  /** selected = 用户点选的框；partner = 配合联动的其余框 */
  role: 'selected' | 'partner';
}

export interface StopPlan {
  selectedBoxId: string;
  /** 选中框被点选的目标档 */
  stop: number;
  /** 所有框的新档位，顺序与输入 boxes 一致 */
  nextStops: number[];
  /** 优化目标：其余框改档绝对值之和（不含选中框自身） */
  partnerCost: number;
  /** 所有发生变化的框（含选中框） */
  changes: StopChange[];
  /** 其余框中实际联动改档的框 */
  linkedChanges: StopChange[];
}

export interface StopOption {
  /** 选中框的候选档 */
  stop: number;
  /** 在其余框配合下是否存在让全部样点合格的分配 */
  feasible: boolean;
  /** 该档下代价最小的联动方案（feasible=true 时存在） */
  plan?: StopPlan;
}

export interface SolveOptionsInput {
  boxes: readonly ExposureBoxInput[];
  samples: readonly ProtectionSampleInput[];
  selectedBoxId: string;
}

export interface SolveOptionsResult {
  selectedBoxId: string;
  /** 按 -3,-2,-1,0,1,2,3 顺序排列的七个候选 */
  options: StopOption[];
  anyFeasible: boolean;
  /** 不可行原因（用于界面提示与自测断言） */
  diagnostics: string[];
}

interface SampleConstraint {
  id: string;
  mask: number;
  /** 允许的总档数闭区间；valid=false 表示区间本身无解 */
  lo: number;
  hi: number;
  valid: boolean;
}

/**
 * 计算样点允许的整数总档区间。
 * 直接枚举总档 S 并用未舍入值 g*2^S 与闭区间比较。
 */
export function allowedTotalStopRange(
  gray: number,
  low: number,
  high: number,
  bound: number = TOTAL_STOP_MAX,
): { lo: number; hi: number; ok: boolean } {
  if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) {
    return { lo: 1, hi: 0, ok: false };
  }
  if (!Number.isFinite(gray) || gray < 0) {
    return { lo: 1, hi: 0, ok: false };
  }
  if (gray === 0) {
    // 0 乘以任何 2^S 都是 0，与档位无关。
    return low <= 0 && 0 <= high
      ? { lo: -bound, hi: bound, ok: true }
      : { lo: 1, hi: 0, ok: false };
  }
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let s = -bound; s <= bound; s += 1) {
    const value = gray * 2 ** s; // 2^s 为精确二次幂，乘法为精确指数缩放
    if (value >= low && value <= high) {
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return { lo: 1, hi: 0, ok: false };
  }
  return { lo, hi, ok: true };
}

function buildPlan(
  boxes: readonly ExposureBoxInput[],
  selectedIndex: number,
  targetStop: number,
  nextStops: readonly number[],
): StopPlan {
  const changes: StopChange[] = [];
  const linkedChanges: StopChange[] = [];
  let partnerCost = 0;
  boxes.forEach((b, j) => {
    const to = nextStops[j];
    if (to !== b.stop) {
      const change: StopChange = {
        boxId: b.id,
        from: b.stop,
        to,
        delta: to - b.stop,
        role: j === selectedIndex ? 'selected' : 'partner',
      };
      changes.push(change);
      if (j !== selectedIndex) {
        linkedChanges.push(change);
        partnerCost += Math.abs(to - b.stop);
      }
    }
  });
  return {
    selectedBoxId: boxes[selectedIndex].id,
    stop: targetStop,
    nextStops: nextStops.slice(),
    partnerCost,
    changes,
    linkedChanges,
  };
}

/** 确定性平局比较：代价 → 联动框数 → 档位向量字典序（按框索引）。 */
function planBetter(candidate: StopPlan, current: StopPlan | null, n: number): boolean {
  if (current === null) return true;
  if (candidate.partnerCost !== current.partnerCost) {
    return candidate.partnerCost < current.partnerCost;
  }
  if (candidate.linkedChanges.length !== current.linkedChanges.length) {
    return candidate.linkedChanges.length < current.linkedChanges.length;
  }
  for (let i = 0; i < n; i += 1) {
    if (candidate.nextStops[i] !== current.nextStops[i]) {
      return candidate.nextStops[i] < current.nextStops[i];
    }
  }
  return false;
}

/**
 * 求解选中框的全部可用档及每档最优联动方案。
 * 结果确定性：同输入同输出。
 */
export function solveOptions(input: SolveOptionsInput): SolveOptionsResult {
  const { boxes, samples } = input;
  const diagnostics: string[] = [];
  const infeasibleOptions = (): StopOption[] =>
    STOP_LEVELS.map((stop) => ({ stop, feasible: false }));

  const selectedIndex = boxes.findIndex((b) => b.id === input.selectedBoxId);
  if (selectedIndex === -1) {
    return {
      selectedBoxId: input.selectedBoxId,
      options: infeasibleOptions(),
      anyFeasible: false,
      diagnostics: ['未找到选中的曝光框。'],
    };
  }

  const n = boxes.length;
  const totalBound = STOP_MAX * n;
  const allBitsMask = (1 << n) - 1;
  const selectedBit = 1 << selectedIndex;
  const partnerMask = allBitsMask & ~selectedBit;

  // 零样点：任何候选档都可行；其余框保持现档代价为 0，显然最优。
  if (samples.length === 0) {
    const options: StopOption[] = STOP_LEVELS.map((stop) => {
      const next = boxes.map((b, j) => (j === selectedIndex ? stop : b.stop));
      return { stop, feasible: true, plan: buildPlan(boxes, selectedIndex, stop, next) };
    });
    return { selectedBoxId: input.selectedBoxId, options, anyFeasible: true, diagnostics };
  }

  const constraints: SampleConstraint[] = samples.map((s) => {
    let mask = 0;
    boxes.forEach((b, j) => {
      if (rectContains(b, s.x, s.y)) mask |= 1 << j;
    });
    const range = allowedTotalStopRange(s.gray, s.low, s.high, totalBound);
    if (!range.ok) {
      diagnostics.push(
        `样点 ${s.id}：原灰度 ${formatNum(s.gray)}，闭区间 [${formatNum(s.low)}, ${formatNum(s.high)}] 没有任何整数总档可以满足。`,
      );
    }
    return { id: s.id, mask, lo: range.lo, hi: range.hi, valid: range.ok };
  });

  // 存在非法/无解区间：任何档位组合都不可能合格。
  if (constraints.some((c) => !c.valid)) {
    return {
      selectedBoxId: input.selectedBoxId,
      options: infeasibleOptions(),
      anyFeasible: false,
      diagnostics,
    };
  }

  // 其余框按索引升序参与 DFS（字典序平局规则依赖该顺序）。
  const partnerOrder = boxes.map((_, j) => j).filter((j) => j !== selectedIndex);
  const partnerCount = partnerOrder.length;

  // 每个 partner 框的分支值按「距现档最近、再按档位升序」排列，
  // 使代价 0 / 小代价解尽量成为第一个叶子，激活分支限界。
  const valueOrder: number[][] = partnerOrder.map((j) =>
    STOP_LEVELS.slice()
      .sort((a, b) => Math.abs(a - boxes[j].stop) - Math.abs(b - boxes[j].stop) || a - b),
  );

  const options: StopOption[] = STOP_LEVELS.map((targetStop) => {
    const stops = boxes.map((b) => b.stop);
    stops[selectedIndex] = targetStop;

    // sums[i]：当前已分配框对样点 i 的总档贡献（先计入选中框）。
    const sums = new Array<number>(constraints.length).fill(0);
    // rem[i]：尚未分配的 partner 框中覆盖样点 i 的数量。
    const rem = new Array<number>(constraints.length).fill(0);
    constraints.forEach((c, i) => {
      if (c.mask & selectedBit) sums[i] += targetStop;
      rem[i] = popcount(c.mask & partnerMask);
    });

    let best: StopPlan | null = null;

    const dfs = (depth: number, accCost: number, accChanged: number): void => {
      // 代价分支限界（未来每框代价非负；联动框数也只增不减）。
      if (best !== null) {
        if (accCost > best.partnerCost) return;
        if (accCost === best.partnerCost && accChanged > best.linkedChanges.length) return;
      }

      // 可达区间剪枝：剩余覆盖框各贡献 [-3,3]，总档可达
      // [sums[i]-3rem[i], sums[i]+3rem[i]]。
      for (let i = 0; i < constraints.length; i += 1) {
        const c = constraints[i];
        const reachLo = sums[i] - STOP_MAX * rem[i];
        const reachHi = sums[i] + STOP_MAX * rem[i];
        if (reachHi < c.lo || reachLo > c.hi) return;
      }

      if (depth === partnerCount) {
        for (let i = 0; i < constraints.length; i += 1) {
          const c = constraints[i];
          if (sums[i] < c.lo || sums[i] > c.hi) return;
        }
        const candidate = buildPlan(boxes, selectedIndex, targetStop, stops);
        if (planBetter(candidate, best, n)) best = candidate;
        return;
      }

      const j = partnerOrder[depth];
      const currentStop = boxes[j].stop;
      for (const v of valueOrder[depth]) {
        stops[j] = v;
        const touched: number[] = [];
        for (let i = 0; i < constraints.length; i += 1) {
          if (constraints[i].mask & (1 << j)) {
            sums[i] += v;
            rem[i] -= 1;
            touched.push(i);
          }
        }
        dfs(
          depth + 1,
          accCost + Math.abs(v - currentStop),
          accChanged + (v !== currentStop ? 1 : 0),
        );
        for (const i of touched) {
          sums[i] -= v;
          rem[i] += 1;
        }
      }
    };

    dfs(0, 0, 0);

    return best ? { stop: targetStop, feasible: true, plan: best } : { stop: targetStop, feasible: false };
  });

  if (!options.some((o) => o.feasible) && diagnostics.length === 0) {
    diagnostics.push('在 -3..3 档位范围内，不存在能同时满足全部样点闭区间的档位组合。');
  }

  return {
    selectedBoxId: input.selectedBoxId,
    options,
    anyFeasible: options.some((o) => o.feasible),
    diagnostics,
  };
}

/** 把数字格式化为可读字符串（保留未舍入的最短表示）。 */
export function formatNum(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return String(v);
}
