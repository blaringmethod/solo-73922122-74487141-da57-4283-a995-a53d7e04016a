/**
 * 用当前各框现用档核算单个样点的实际灰度（与求解器同一套未舍入规则）。
 */
import { rectContains } from './geometry';
import type { ExposureBoxInput, ProtectionSampleInput } from './solver';

export interface SampleEvaluation {
  /** 覆盖该点的各框档位之和 */
  totalStops: number;
  /** 未舍入的变换后灰度 g * 2^S */
  value: number;
  /** 区间输入是否有效且闭区间判定通过 */
  pass: boolean;
  /** 覆盖该点的框 id（按 boxes 顺序） */
  coveredBoxIds: string[];
}

export function evaluateSample(
  sample: ProtectionSampleInput,
  boxes: readonly ExposureBoxInput[],
): SampleEvaluation {
  let totalStops = 0;
  const coveredBoxIds: string[] = [];
  for (const b of boxes) {
    if (rectContains(b, sample.x, sample.y)) {
      totalStops += b.stop;
      coveredBoxIds.push(b.id);
    }
  }
  const value = sample.gray * 2 ** totalStops;
  const intervalValid =
    Number.isFinite(sample.low) && Number.isFinite(sample.high) && sample.low <= sample.high;
  const pass = intervalValid && value >= sample.low && value <= sample.high;
  return { totalStops, value, pass, coveredBoxIds };
}
