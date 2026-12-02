/**
 * 灰度保护网页应用：Vanilla TypeScript + Canvas 2D。
 * 所有业务判定都委托给 src/core 纯逻辑，本文件只负责状态、DOM 与画布交互。
 */

import {
  MAX_BOXES,
  MAX_SAMPLES,
  STOP_LEVELS,
  solveOptions,
  type SolveOptionsInput,
  type SolveOptionsResult,
  type StopChange,
  type StopPlan,
} from '../core/solver';
import {
  clamp,
  normalizeRect,
  rectContains,
  type Rect,
  type Vec,
} from '../core/geometry';
import { evaluateSample, type SampleEvaluation } from '../core/evaluate';
import { extractGrayImage, grayAt, type GrayImage } from '../core/gray';
import { formatNum } from '../core/solver';

const PALETTE = [
  '#ef4444',
  '#f59e0b',
  '#10b981',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#f97316',
];

type Tool = 'select' | 'box' | 'sample';

interface UiBox extends Rect {
  id: string;
  stop: number;
  color: string;
}

interface UiSample {
  id: string;
  x: number;
  y: number;
  gray: number;
  low: number | null;
  high: number | null;
}

interface OptionsCache {
  revision: number;
  boxId: string;
  result: SolveOptionsResult;
}

interface AppliedInfo {
  boxId: string;
  stop: number;
  partnerCost: number;
  changes: StopChange[];
}

type DragState =
  | { kind: 'rect'; ax: number; ay: number; cx: number; cy: number; startClientX: number; startClientY: number }
  | {
      kind: 'move-box';
      id: string;
      startX: number;
      startY: number;
      orig: Rect;
      moved: boolean;
      startClientX: number;
      startClientY: number;
    }
  | {
      kind: 'move-sample';
      id: string;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      moved: boolean;
      startClientX: number;
      startClientY: number;
    };

function fmtStop(k: number): string {
  return k > 0 ? `+${k}` : String(k);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hexToRgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败（浏览器无法解析该 PNG）'));
    img.src = url;
  });
}

export class GrayProtectApp {
  private readonly fileInput = document.getElementById('fileInput') as HTMLInputElement;
  private readonly loadBtn = document.getElementById('loadBtn') as HTMLButtonElement;
  private readonly clearBtn = document.getElementById('clearBtn') as HTMLButtonElement;
  private readonly stageMeta = document.getElementById('stageMeta') as HTMLDivElement;
  private readonly canvasWrap = document.getElementById('canvasWrap') as HTMLDivElement;
  private readonly canvas = document.getElementById('canvas') as HTMLCanvasElement;
  private readonly ctx = this.canvas.getContext('2d') as CanvasRenderingContext2D;
  private readonly dropHint = document.getElementById('dropHint') as HTMLDivElement;
  private readonly statusbar = document.getElementById('statusbar') as HTMLDivElement;
  private readonly boxCount = document.getElementById('boxCount') as HTMLSpanElement;
  private readonly boxList = document.getElementById('boxList') as HTMLDivElement;
  private readonly sampleCount = document.getElementById('sampleCount') as HTMLSpanElement;
  private readonly sampleList = document.getElementById('sampleList') as HTMLDivElement;
  private readonly solverSel = document.getElementById('solverSel') as HTMLSpanElement;
  private readonly applyBanner = document.getElementById('applyBanner') as HTMLDivElement;
  private readonly solverBody = document.getElementById('solverBody') as HTMLDivElement;

  private image: HTMLImageElement | null = null;
  private gray: GrayImage | null = null;

  private boxes: UiBox[] = [];
  private samples: UiSample[] = [];
  private tool: Tool = 'select';

  private selectedBoxId: string | null = null;
  private selectedSampleId: string | null = null;

  /** 任意业务状态变更都 +1，用于作废旧选项缓存。 */
  private revision = 0;
  private options: OptionsCache | null = null;
  private applied: AppliedInfo | null = null;

  private drag: DragState | null = null;
  private idSeq = 0;

  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  private resizeRaf = 0;

  private readonly resizeObserver: ResizeObserver;

  constructor() {
    this.resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(this.resizeRaf);
      this.resizeRaf = requestAnimationFrame(() => this.resizeCanvas());
    });
    this.resizeObserver.observe(this.canvasWrap);

    this.bindEvents();
    this.renderAll();
    this.setStatus('准备就绪：请先载入一张 8 位灰度 PNG。');
  }

  // ---------------------------------------------------------------- 事件绑定

  private bindEvents(): void {
    this.loadBtn.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.handleFile(file);
    });
    this.clearBtn.addEventListener('click', () => this.clearAll());

    document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => this.setTool(btn.dataset.tool as Tool));
    });

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);

    this.boxList.addEventListener('click', this.onBoxListClick);
    this.boxList.addEventListener('change', this.onBoxListChange);
    this.sampleList.addEventListener('click', this.onSampleListClick);
    this.sampleList.addEventListener('input', this.onSampleInput);
    this.solverBody.addEventListener('click', this.onSolverClick);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.handleFile(file);
    });

    this.canvasWrap.addEventListener('dragenter', () => this.dropHint.classList.add('drag-over'));
    this.canvasWrap.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) this.dropHint.classList.remove('drag-over');
    });
    this.canvasWrap.addEventListener('drop', () => this.dropHint.classList.remove('drag-over'));
  }

  // ---------------------------------------------------------------- 文件载入

  private async handleFile(file: File): Promise<void> {
    const isPng = file.type === 'image/png' || /\.png$/i.test(file.name);
    if (!isPng) {
      this.setStatus('仅支持 PNG 文件，请选择 8 位灰度 PNG。', 'error');
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const off = document.createElement('canvas');
      off.width = img.naturalWidth;
      off.height = img.naturalHeight;
      const octx = off.getContext('2d', { willReadFrequently: true });
      if (!octx) throw new Error('无法创建 2D 画布上下文');
      octx.drawImage(img, 0, 0);
      const imageData = octx.getImageData(0, 0, off.width, off.height);
      const gray = extractGrayImage(imageData);

      this.image = img;
      this.gray = gray;
      this.boxes = [];
      this.samples = [];
      this.selectedBoxId = null;
      this.selectedSampleId = null;
      this.options = null;
      this.applied = null;
      this.revision = 0;
      this.drag = null;

      this.dropHint.classList.add('hidden');
      this.clearBtn.disabled = false;
      this.stageMeta.textContent = `${file.name} · ${gray.width}×${gray.height} · ${
        gray.neutral ? '8 位灰度' : '非中性 PNG，已按亮度取灰'
      }`;
      this.setStatus(
        `已载入 ${file.name}（${gray.width}×${gray.height}）。请切换到「画曝光框」，在图上拖出最多 8 个可重叠矩形。`,
        'ok',
      );
      this.setTool('box');
      this.resizeCanvas();
      this.renderAll();
    } catch (err) {
      this.setStatus(`PNG 载入失败：${(err as Error).message}`, 'error');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private clearAll(): void {
    if (this.boxes.length === 0 && this.samples.length === 0) return;
    if (!window.confirm('确定清空全部曝光框与保护样点吗？（已载入的图片保留）')) return;
    this.boxes = [];
    this.samples = [];
    this.selectedBoxId = null;
    this.selectedSampleId = null;
    this.options = null;
    this.applied = null;
    this.revision += 1;
    this.renderAll();
    this.setStatus('已清空全部框与样点。');
  }

  // ---------------------------------------------------------------- 工具与状态

  private setTool(tool: Tool): void {
    this.tool = tool;
    document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    });
    this.canvas.classList.remove('tool-select', 'tool-box', 'tool-sample', 'dragging');
    this.canvas.classList.add(`tool-${tool}`);
  }

  private setStatus(message: string, kind: 'info' | 'ok' | 'error' = 'info'): void {
    this.statusbar.textContent = message;
    this.statusbar.classList.remove('ok', 'error');
    if (kind !== 'info') this.statusbar.classList.add(kind);
  }

  private nextId(prefix: string): string {
    this.idSeq += 1;
    return `${prefix}${this.idSeq}`;
  }

  /** 业务数据变更：版本号 +1 并作废已缓存的选项。 */
  private invalidateOptions(): void {
    this.revision += 1;
    this.options = null;
  }

  private boxIndex(id: string): number {
    return this.boxes.findIndex((b) => b.id === id);
  }

  private intervalReady(s: UiSample): boolean {
    return s.low !== null && s.high !== null && Number.isFinite(s.low) && Number.isFinite(s.high) && s.low <= s.high;
  }

  private evalFor(s: UiSample): SampleEvaluation {
    return evaluateSample(
      { id: s.id, x: s.x, y: s.y, gray: s.gray, low: s.low ?? Number.NaN, high: s.high ?? Number.NaN },
      this.boxes,
    );
  }

  // ---------------------------------------------------------------- 画布尺寸与坐标

  private resizeCanvas(): void {
    if (!this.gray) return;
    const cssW = Math.max(80, this.canvas.clientWidth || this.canvasWrap.clientWidth - 28);
    const cssH = Math.max(60, Math.round((cssW * this.gray.height) / this.gray.width));
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.round(cssW * this.dpr);
    this.canvas.height = Math.round(cssH * this.dpr);
    this.canvas.style.height = `${cssH}px`;
    this.renderCanvas();
  }

  private toImageCoords(e: PointerEvent): Vec {
    const rect = this.canvas.getBoundingClientRect();
    const w = this.gray?.width ?? 1;
    const h = this.gray?.height ?? 1;
    return {
      x: ((e.clientX - rect.left) / rect.width) * w,
      y: ((e.clientY - rect.top) / rect.height) * h,
    };
  }

  private pixelIndex(v: number, size: number): number {
    return clamp(Math.floor(v), 0, size - 1);
  }

  private viewScale(): number {
    return this.gray ? this.cssW / this.gray.width : 1;
  }

  private hitSample(p: Vec): UiSample | null {
    const tol = 10 / this.viewScale();
    for (let i = this.samples.length - 1; i >= 0; i -= 1) {
      const s = this.samples[i];
      if (Math.hypot(p.x - (s.x + 0.5), p.y - (s.y + 0.5)) <= tol) return s;
    }
    return null;
  }

  private hitBox(p: Vec): UiBox | null {
    const pad = 3 / this.viewScale();
    for (let i = this.boxes.length - 1; i >= 0; i -= 1) {
      const b = this.boxes[i];
      if (rectContains({ x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad }, p.x, p.y)) {
        return b;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- 指针交互

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.gray || e.button !== 0) return;
    e.preventDefault();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* 某些环境下 capture 可能失败，不影响绘制 */
    }
    this.canvas.classList.add('dragging');

    const p = this.toImageCoords(e);
    const px = this.pixelIndex(p.x, this.gray.width);
    const py = this.pixelIndex(p.y, this.gray.height);

    if (this.tool === 'box') {
      this.drag = { kind: 'rect', ax: px, ay: py, cx: px, cy: py, startClientX: e.clientX, startClientY: e.clientY };
      return;
    }

    if (this.tool === 'sample') {
      if (this.samples.length >= MAX_SAMPLES) {
        this.setStatus('保护样点已达上限 24 个，请删除部分样点后再添加。', 'error');
        this.canvas.classList.remove('dragging');
        return;
      }
      const g = grayAt(this.gray, px, py);
      const sample: UiSample = { id: this.nextId('s'), x: px, y: py, gray: g, low: g, high: g };
      this.samples.push(sample);
      this.selectedSampleId = sample.id;
      this.invalidateOptions();
      this.renderAll();
      requestAnimationFrame(() => {
        const input = this.sampleList.querySelector<HTMLInputElement>(
          `input[data-sample-id="${sample.id}"][data-interval="low"]`,
        );
        input?.focus();
        input?.select();
      });
      this.setStatus(
        `已添加样点 ${this.samples.length}（像素 ${px},${py}，原灰度 ${g}）；默认闭区间 [${g}, ${g}]，可直接修改。`,
        'ok',
      );
      return;
    }

    // select 工具：优先命中样点，其次命中框。
    const hitSample = this.hitSample(p);
    if (hitSample) {
      this.selectedSampleId = hitSample.id;
      this.renderSampleList();
      this.renderCanvas();
      this.drag = {
        kind: 'move-sample',
        id: hitSample.id,
        startX: p.x,
        startY: p.y,
        origX: hitSample.x,
        origY: hitSample.y,
        moved: false,
        startClientX: e.clientX,
        startClientY: e.clientY,
      };
      return;
    }

    const hitBox = this.hitBox(p);
    if (hitBox) {
      this.selectBox(hitBox.id);
      this.drag = {
        kind: 'move-box',
        id: hitBox.id,
        startX: p.x,
        startY: p.y,
        orig: { x0: hitBox.x0, y0: hitBox.y0, x1: hitBox.x1, y1: hitBox.y1 },
        moved: false,
        startClientX: e.clientX,
        startClientY: e.clientY,
      };
      return;
    }

    this.selectedBoxId = null;
    this.selectedSampleId = null;
    this.options = null;
    this.renderAll();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || !this.gray) return;
    const p = this.toImageCoords(e);

    if (d.kind === 'rect') {
      d.cx = this.pixelIndex(p.x, this.gray.width);
      d.cy = this.pixelIndex(p.y, this.gray.height);
      this.renderCanvas();
      return;
    }

    if (d.kind === 'move-box') {
      if (!d.moved && Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) < 4) return;
      if (!d.moved) {
        d.moved = true;
        this.invalidateOptions();
        this.renderSolver();
      }
      const b = this.boxes.find((x) => x.id === d.id);
      if (!b) return;
      const dx = Math.round(p.x - d.startX);
      const dy = Math.round(p.y - d.startY);
      const w = d.orig.x1 - d.orig.x0;
      const h = d.orig.y1 - d.orig.y0;
      const nx0 = clamp(d.orig.x0 + dx, 0, this.gray.width - 1 - w);
      const ny0 = clamp(d.orig.y0 + dy, 0, this.gray.height - 1 - h);
      b.x0 = nx0;
      b.y0 = ny0;
      b.x1 = nx0 + w;
      b.y1 = ny0 + h;
      this.renderCanvas();
      this.updateAllSampleStatuses();
      return;
    }

    // move-sample
    if (!d.moved && Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) < 4) return;
    if (!d.moved) {
      d.moved = true;
      this.invalidateOptions();
      this.renderSolver();
    }
    const s = this.samples.find((x) => x.id === d.id);
    if (!s) return;
    s.x = this.pixelIndex(p.x, this.gray.width);
    s.y = this.pixelIndex(p.y, this.gray.height);
    this.renderCanvas();
    this.updateSampleStatus(s.id);
  };

  private onPointerUp = (e: PointerEvent): void => {
    const d = this.drag;
    this.drag = null;
    this.canvas.classList.remove('dragging');
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (!d) return;

    if (d.kind === 'rect') {
      const r = normalizeRect(d.ax, d.ay, d.cx, d.cy);
      if (this.boxes.length >= MAX_BOXES) {
        this.setStatus('曝光框已达上限 8 个，请删除或移动现有框后再画。', 'error');
        this.renderCanvas();
        return;
      }
      const box: UiBox = {
        id: this.nextId('b'),
        ...r,
        stop: 0,
        color: PALETTE[this.boxes.length % PALETTE.length],
      };
      this.boxes.push(box);
      this.selectedBoxId = box.id;
      this.selectedSampleId = null;
      this.invalidateOptions();
      this.renderAll();
      this.recomputeOptions();
      this.setStatus(
        `已创建框 ${this.boxes.length}（像素 ${r.x0},${r.y0} → ${r.x1},${r.y1}），默认 0 档；可在右侧设置现用档。`,
        'ok',
      );
      return;
    }

    if (d.moved) {
      this.renderBoxList();
      this.renderSampleList();
      this.setStatus('位置已更新，相关旧选项已作废；选中框后可重新计算。');
    }
  };

  // ---------------------------------------------------------------- 侧栏事件

  private onBoxListClick = (e: MouseEvent): void => {
    const target = e.target as HTMLElement;
    const del = target.closest<HTMLElement>('[data-del-box]');
    if (del) {
      this.deleteBox(del.dataset.delBox as string);
      return;
    }
    const select = target.closest<HTMLElement>('[data-select-box]');
    if (select) this.selectBox(select.dataset.selectBox as string);
  };

  private onBoxListChange = (e: Event): void => {
    const target = e.target as HTMLElement;
    const select = target.closest<HTMLSelectElement>('select[data-stop]');
    if (!select) return;
    this.changeBoxStop(select.dataset.stop as string, Number(select.value));
  };

  private onSampleListClick = (e: MouseEvent): void => {
    const target = e.target as HTMLElement;
    const del = target.closest<HTMLElement>('[data-del-sample]');
    if (del) {
      this.deleteSample(del.dataset.delSample as string);
      return;
    }
    const row = target.closest<HTMLElement>('[data-sample-row]');
    if (row) {
      this.selectedSampleId = row.dataset.sampleRow as string;
      this.renderSampleList();
      this.renderCanvas();
    }
  };

  private onSampleInput = (e: Event): void => {
    const target = e.target as HTMLInputElement;
    if (target.dataset.interval !== 'low' && target.dataset.interval !== 'high') return;
    const id = target.dataset.sampleId as string;
    const sample = this.samples.find((s) => s.id === id);
    if (!sample) return;
    const raw = target.value.trim();
    const value = raw === '' ? null : Number(raw);
    sample[target.dataset.interval] = value !== null && Number.isFinite(value) ? value : null;
    this.invalidateOptions();
    this.updateSampleStatus(id);
    this.renderCanvas();
    this.renderSolver();
  };

  private onSolverClick = (e: MouseEvent): void => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-recompute],[data-apply]');
    if (!el) return;
    if (el.hasAttribute('data-recompute')) {
      this.recomputeOptions();
      this.setStatus('已按当前状态重新计算可用档。');
      return;
    }
    const stop = Number((el as HTMLButtonElement).dataset.apply);
    const cache = this.options;
    if (
      !cache ||
      cache.revision !== this.revision ||
      cache.boxId !== this.selectedBoxId ||
      !Number.isInteger(stop)
    ) {
      this.setStatus('选项已随状态变更作废，请点击「重新计算」。', 'error');
      this.renderSolver();
      return;
    }
    const option = cache.result.options.find((o) => o.stop === stop);
    if (!option || !option.feasible || !option.plan) {
      this.setStatus('该档位在当前状态下不可用。', 'error');
      return;
    }
    this.applyPlan(option.plan);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.selectedSampleId) {
        this.deleteSample(this.selectedSampleId);
        e.preventDefault();
      } else if (this.selectedBoxId) {
        this.deleteBox(this.selectedBoxId);
        e.preventDefault();
      }
    } else if (e.key === 'Escape') {
      this.selectedBoxId = null;
      this.selectedSampleId = null;
      this.options = null;
      this.renderAll();
    }
  };

  // ---------------------------------------------------------------- 状态动作

  private selectBox(id: string): void {
    if (!this.boxes.some((b) => b.id === id)) return;
    this.selectedBoxId = id;
    this.selectedSampleId = null;
    this.renderBoxList();
    this.renderSampleList();
    this.renderCanvas();
    this.recomputeOptions();
  }

  private changeBoxStop(id: string, stop: number): void {
    const box = this.boxes.find((b) => b.id === id);
    if (!box) return;
    if (!STOP_LEVELS.includes(stop)) {
      this.setStatus('档位必须是 -3 到 3 的整数。', 'error');
      return;
    }
    if (box.stop === stop) return;
    box.stop = stop;
    this.invalidateOptions();
    this.renderCanvas();
    this.updateAllSampleStatuses();
    this.renderSolver();
    this.setStatus(`框 ${this.boxIndex(id) + 1} 的现用档改为 ${fmtStop(stop)}；旧选项已作废。`);
  }

  private deleteBox(id: string): void {
    const idx = this.boxIndex(id);
    if (idx === -1) return;
    this.boxes.splice(idx, 1);
    if (this.selectedBoxId === id) {
      this.selectedBoxId = null;
      this.options = null;
    }
    this.invalidateOptions();
    this.renderAll();
    this.setStatus(`已删除框 ${idx + 1}；相关旧选项已作废。`);
  }

  private deleteSample(id: string): void {
    const idx = this.samples.findIndex((s) => s.id === id);
    if (idx === -1) return;
    this.samples.splice(idx, 1);
    if (this.selectedSampleId === id) this.selectedSampleId = null;
    this.invalidateOptions();
    this.renderAll();
    this.setStatus(`已删除样点 ${idx + 1}；相关旧选项已作废。`);
  }

  private recomputeOptions(): void {
    if (!this.selectedBoxId) {
      this.options = null;
      this.renderSolver();
      return;
    }
    if (!this.boxes.some((b) => b.id === this.selectedBoxId)) {
      this.selectedBoxId = null;
      this.options = null;
      this.renderAll();
      return;
    }
    const input: SolveOptionsInput = {
      selectedBoxId: this.selectedBoxId,
      boxes: this.boxes,
      samples: this.samples.map((s) => ({
        id: s.id,
        x: s.x,
        y: s.y,
        gray: s.gray,
        low: s.low ?? Number.NaN,
        high: s.high ?? Number.NaN,
      })),
    };
    const result = solveOptions(input);
    this.options = { revision: this.revision, boxId: this.selectedBoxId, result };
    this.renderSolver();
  }

  private applyPlan(plan: StopPlan): void {
    for (const change of plan.changes) {
      const box = this.boxes.find((b) => b.id === change.boxId);
      if (box) box.stop = change.to;
    }
    this.applied = {
      boxId: plan.selectedBoxId,
      stop: plan.stop,
      partnerCost: plan.partnerCost,
      changes: plan.changes.slice(),
    };
    this.invalidateOptions();
    this.renderAll();
    const linkedText =
      plan.linkedChanges.length === 0
        ? '其余框无需改档'
        : plan.linkedChanges
            .map((c) => `框 ${this.boxIndex(c.boxId) + 1} ${fmtStop(c.from)}→${fmtStop(c.to)}`)
            .join('、');
    this.setStatus(
      `已应用框 ${this.boxIndex(plan.selectedBoxId) + 1} = ${fmtStop(plan.stop)} 档；联动：${linkedText}；其余框改档绝对值之和 = ${plan.partnerCost}。`,
      'ok',
    );
  }

  // ---------------------------------------------------------------- 渲染：侧栏

  private renderAll(): void {
    this.renderBoxList();
    this.renderSampleList();
    this.renderAppliedBanner();
    this.renderSolver();
    this.renderCanvas();
    this.boxCount.textContent = `${this.boxes.length} / ${MAX_BOXES}`;
    this.sampleCount.textContent = `${this.samples.length} / ${MAX_SAMPLES}`;
    this.clearBtn.disabled = this.boxes.length === 0 && this.samples.length === 0;
  }

  private renderBoxList(): void {
    if (this.boxes.length === 0) {
      this.boxList.innerHTML = `<div class="empty">还没有曝光框。切换到「画曝光框」工具，在图片上按住拖拽画出矩形；最多 8 个，彼此可以重叠。</div>`;
      return;
    }
    this.boxList.innerHTML = this.boxes
      .map((b, i) => {
        const selected = b.id === this.selectedBoxId ? ' selected' : '';
        const options = STOP_LEVELS.map(
          (k) => `<option value="${k}"${k === b.stop ? ' selected' : ''}>${fmtStop(k)}</option>`,
        ).join('');
        return `
          <div class="box-row${selected}" style="--c:${b.color}">
            <button type="button" class="box-select" data-select-box="${b.id}" title="选中框 ${i + 1} 并计算可用档">
              <span class="swatch"></span>
              <span style="min-width:0">
                <span class="box-name">框 ${i + 1}</span>
                <span class="box-coord" style="display:block">${b.x0},${b.y0} → ${b.x1},${b.y1}</span>
              </span>
            </button>
            <label class="stop-field">现档
              <select data-stop="${b.id}" aria-label="框 ${i + 1} 当前档位">${options}</select>
            </label>
            <button type="button" class="icon-btn" data-del-box="${b.id}" title="删除框 ${i + 1}" aria-label="删除框 ${i + 1}">✕</button>
          </div>`;
      })
      .join('');
  }

  private dotClass(evalResult: SampleEvaluation, ready: boolean): string {
    if (!ready) return 'invalid';
    return evalResult.pass ? 'pass' : 'fail';
  }

  private evalLineHtml(s: UiSample, evalResult: SampleEvaluation): string {
    const ready = this.intervalReady(s);
    if (!ready) {
      return `<span class="badge invalid">区间无效</span><span>请填写下限与上限，并保证下限 ≤ 上限。</span>`;
    }
    const badge = evalResult.pass
      ? `<span class="badge pass">合格</span>`
      : `<span class="badge fail">超区间</span>`;
    return `${badge}<span>未舍入灰度 <span class="eval-value">${formatNum(evalResult.value)}</span>
      （${s.gray} × 2<sup>${evalResult.totalStops}</sup>）</span>`;
  }

  private renderSampleList(): void {
    if (this.samples.length === 0) {
      this.sampleList.innerHTML = `<div class="empty">还没有保护样点。切换到「加保护样点」工具后在图上点击；最多 24 个。每个样点默认区间等于该像素原灰度（要求精确保住），可改成自己试好的闭区间。</div>`;
      return;
    }
    this.sampleList.innerHTML = this.samples
      .map((s, i) => {
        const evalResult = this.evalFor(s);
        const ready = this.intervalReady(s);
        const selected = s.id === this.selectedSampleId ? ' selected' : '';
        return `
          <div class="sample-row${selected}" data-sample-row="${s.id}">
            <div class="sample-head">
              <span class="sample-dot ${this.dotClass(evalResult, ready)}" data-dot="${s.id}" title="当前现档下是否合格"></span>
              <span class="sample-title">样点 ${i + 1}</span>
              <span class="sample-meta">(${s.x}, ${s.y}) · g=${s.gray} · S=${fmtStop(evalResult.totalStops)}</span>
              <button type="button" class="icon-btn" data-del-sample="${s.id}" title="删除样点 ${i + 1}" aria-label="删除样点 ${i + 1}">✕</button>
            </div>
            <div class="interval-inputs">
              <span>下限</span>
              <input type="number" step="any" inputmode="decimal" data-interval="low" data-sample-id="${s.id}"
                value="${s.low === null ? '' : String(s.low)}" aria-label="样点 ${i + 1} 灰度区间下限" />
              <span>上限</span>
              <input type="number" step="any" inputmode="decimal" data-interval="high" data-sample-id="${s.id}"
                value="${s.high === null ? '' : String(s.high)}" aria-label="样点 ${i + 1} 灰度区间上限" />
            </div>
            <div class="eval-line" data-eval="${s.id}">${this.evalLineHtml(s, evalResult)}</div>
          </div>`;
      })
      .join('');
  }

  private updateSampleStatus(id: string): void {
    const s = this.samples.find((x) => x.id === id);
    if (!s) return;
    const evalResult = this.evalFor(s);
    const ready = this.intervalReady(s);
    const dot = this.sampleList.querySelector<HTMLSpanElement>(`[data-dot="${id}"]`);
    if (dot) dot.className = `sample-dot ${this.dotClass(evalResult, ready)}`;
    const line = this.sampleList.querySelector<HTMLDivElement>(`[data-eval="${id}"]`);
    if (line) line.innerHTML = this.evalLineHtml(s, evalResult);
  }

  private updateAllSampleStatuses(): void {
    for (const s of this.samples) this.updateSampleStatus(s.id);
  }

  private renderAppliedBanner(): void {
    if (!this.applied) {
      this.applyBanner.innerHTML = '';
      return;
    }
    const a = this.applied;
    const selectedChange = a.changes.find((c) => c.role === 'selected');
    const linkedItems =
      a.changes
        .filter((c) => c.role === 'partner')
        .map((c) => {
          const idx = this.boxIndex(c.boxId) + 1;
          return `<li>框 ${idx}：${fmtStop(c.from)} → ${fmtStop(c.to)}（${c.delta > 0 ? '+' : ''}${c.delta}）</li>`;
        })
        .join('') || '<li>其余框均保持现档，无联动改档。</li>';
    const selectedText =
      selectedChange && selectedChange.from !== selectedChange.to
        ? `（框 ${this.boxIndex(a.boxId) + 1} 由 ${fmtStop(selectedChange.from)} 改为 ${fmtStop(a.stop)}）`
        : `（框 ${this.boxIndex(a.boxId) + 1} 维持 ${fmtStop(a.stop)} 档）`;
    this.applyBanner.innerHTML = `
      <div class="apply-banner">
        <h3>✔ 已应用档 ${fmtStop(a.stop)} ${selectedText}</h3>
        <div>联动改档的框（其余框改档绝对值之和最小 = ${a.partnerCost}）：</div>
        <ul>${linkedItems}</ul>
        <div class="muted">本次应用后状态已变更，候选选项按规则作废；如需再调，请重新计算。</div>
      </div>`;
  }

  // ---------------------------------------------------------------- 渲染：求解面板

  private renderSolver(): void {
    const selBox = this.selectedBoxId ? this.boxes.find((b) => b.id === this.selectedBoxId) : null;
    if (!selBox) {
      this.solverSel.textContent = '未选框';
      this.solverBody.innerHTML = `<div class="solver-hint">
        先在右侧「曝光框」列表点选一个框，或用「选择/移动」工具点击图中的框。<br/>
        系统会列出 <strong>−3…3</strong> 中、在其余框配合下能让<strong>全部样点</strong>合格的档位；
        点选可用档后，会以「其余框改档绝对值之和最小」同时更新所有框，并列出联动改档的框。
      </div>`;
      return;
    }

    const idx = this.boxIndex(selBox.id) + 1;
    this.solverSel.textContent = `框 ${idx} · 现档 ${fmtStop(selBox.stop)}`;

    const incomplete = this.samples.filter((s) => !this.intervalReady(s));
    if (incomplete.length > 0) {
      this.solverBody.innerHTML = `
        <div class="no-solution-banner">
          有 ${incomplete.length} 个样点的区间未填完整或下限大于上限。请先补全所有样点的闭区间，再计算可用档。
        </div>
        <div class="stale-box" style="margin-top:10px">
          <button type="button" class="btn primary" data-recompute>重新计算可用档</button>
        </div>`;
      return;
    }

    const cache = this.options;
    if (cache && cache.revision === this.revision && cache.boxId === selBox.id) {
      this.renderOptions(cache.result, idx);
      return;
    }

    this.solverBody.innerHTML = `
      <div class="stale-box">
        <div>状态已变更（改框、改档，或更改样点 / 区间），<strong>旧选项已作废</strong>。</div>
        <button type="button" class="btn primary" data-recompute>重新计算「框 ${idx}」的可用档</button>
      </div>`;
  }

  private optButtonHtml(option: SolveOptionsResult['options'][number]): string {
    if (!option.feasible || !option.plan) {
      return `
        <button type="button" class="opt-btn" disabled>
          <span class="opt-stop">${fmtStop(option.stop)}<span class="opt-tag">无配合</span></span>
          <span class="opt-linked">其余框无法配合出合格分配</span>
        </button>`;
    }
    const plan = option.plan;
    const linked =
      plan.linkedChanges.length === 0
        ? '<span class="opt-linked">其余框保持现档</span>'
        : `<span class="opt-linked">${plan.linkedChanges
            .map((c) => {
              const bi = this.boxIndex(c.boxId) + 1;
              return `<span class="link-change">框${bi} ${fmtStop(c.from)}→${fmtStop(c.to)}（${c.delta > 0 ? '+' : ''}${c.delta}）</span>`;
            })
            .join('；')}</span>`;
    return `
      <button type="button" class="opt-btn" data-apply="${option.stop}">
        <span class="opt-stop">${fmtStop(option.stop)} 档<span class="opt-tag">可用</span></span>
        ${linked}
        <span class="opt-cost">最小联动代价 Σ|Δ其余| = ${plan.partnerCost}</span>
      </button>`;
  }

  private renderOptions(result: SolveOptionsResult, selectedIndex: number): void {
    const diagHtml =
      result.diagnostics.length > 0
        ? `<ul class="diag-list">${result.diagnostics.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
        : '';

    if (!result.anyFeasible) {
      this.solverBody.innerHTML = `
        <div class="no-solution-banner">
          <strong>无可用档。</strong>选中框「框 ${selectedIndex}」的七个候选档在其余框配合下都不能让全部样点合格。
          按规则<strong>保留各框现档</strong>，不做任何联动更新。
          ${diagHtml}
        </div>
        <div class="stale-box" style="margin-top:10px">
          <button type="button" class="btn" data-recompute>重新计算</button>
        </div>`;
      return;
    }

    this.solverBody.innerHTML = `
      ${result.diagnostics.length > 0 ? `<div class="no-solution-banner" style="border-color:rgba(96,165,250,.5);background:rgba(96,165,250,.08);color:#bfdbfe">计算说明：${diagHtml}</div>` : ''}
      <div class="opt-grid" style="margin-top:10px">
        ${result.options.map((o) => this.optButtonHtml(o)).join('')}
      </div>
      <p class="empty" style="margin-top:8px">
        绿色为可用档；按钮上预览该档下代价最小的联动方案。点击后同时更新全部框，
        目标是其余框改档绝对值之和最小；平局依次按「联动框数更少 → 框序档位字典序」确定。
      </p>`;
  }

  // ---------------------------------------------------------------- 渲染：画布

  private roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  private static readonly LABEL_FONT = `700 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif`;

  private measureChip(text: string): { w: number; h: number } {
    const ctx = this.ctx;
    ctx.font = GrayProtectApp.LABEL_FONT;
    return { w: ctx.measureText(text).width + 14, h: 20 };
  }

  /**
   * 在期望位置附近为标签找一个不与已放置芯片重叠的位置
   * （同角点的重叠框标签会自动错开到下一车道）。
   */
  private placeChip(
    text: string,
    px: number,
    py: number,
    occupied: Array<{ x: number; y: number; w: number; h: number }>,
  ): { x: number; y: number; w: number; h: number } {
    const { w, h } = this.measureChip(text);
    const candidates: Array<[number, number]> = [[px, py]];
    for (let k = 1; k <= 5; k += 1) candidates.push([px, py + k * 22]);
    candidates.push([px, py - 24]);
    for (let k = 1; k <= 3; k += 1) candidates.push([px + k * (w + 8), py]);

    for (const [cx0, cy0] of candidates) {
      const r = {
        x: clamp(cx0, 2, Math.max(2, this.cssW - w - 2)),
        y: clamp(cy0, 2, Math.max(2, this.cssH - h - 2)),
        w,
        h,
      };
      const overlap = occupied.some(
        (o) => !(r.x + r.w < o.x || o.x + o.w < r.x || r.y + r.h < o.y || o.y + o.h < r.y),
      );
      if (!overlap) {
        occupied.push(r);
        return r;
      }
    }
    const r = {
      x: clamp(px, 2, Math.max(2, this.cssW - w - 2)),
      y: clamp(py, 2, Math.max(2, this.cssH - h - 2)),
      w,
      h,
    };
    occupied.push(r);
    return r;
  }

  private drawLabel(
    text: string,
    px: number,
    py: number,
    bg: string,
    fg: string,
    occupied: Array<{ x: number; y: number; w: number; h: number }>,
  ): void {
    const ctx = this.ctx;
    const r = this.placeChip(text, px, py, occupied);
    this.roundRectPath(ctx, r.x, r.y, r.w, r.h, 6);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.font = GrayProtectApp.LABEL_FONT;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, r.x + 7, r.y + r.h / 2 + 0.5);
  }

  private renderCanvas(): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.gray || !this.image || this.cssW === 0) return;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.image, 0, 0, this.cssW, this.cssH);

    const sx = this.cssW / this.gray.width;
    const sy = this.cssH / this.gray.height;
    const chipOccupied: Array<{ x: number; y: number; w: number; h: number }> = [];

    // 曝光框
    this.boxes.forEach((b, i) => {
      const x = b.x0 * sx;
      const y = b.y0 * sy;
      const w = (b.x1 - b.x0 + 1) * sx;
      const h = (b.y1 - b.y0 + 1) * sy;
      const selected = b.id === this.selectedBoxId;

      ctx.fillStyle = hexToRgba(b.color, selected ? 0.2 : 0.12);
      ctx.fillRect(x, y, w, h);

      ctx.lineWidth = selected ? 3 : 1.8;
      ctx.strokeStyle = b.color;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));

      if (selected) {
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.strokeRect(x + 2.5, y + 2.5, Math.max(1, w - 5), Math.max(1, h - 5));
        ctx.setLineDash([]);
      }

      this.drawLabel(`框${i + 1} · ${fmtStop(b.stop)}档`, x + 4, y + 4, b.color, '#101216', chipOccupied);
    });

    // 正在拖拽绘制的临时矩形
    if (this.drag && this.drag.kind === 'rect') {
      const r = normalizeRect(this.drag.ax, this.drag.ay, this.drag.cx, this.drag.cy);
      const x = r.x0 * sx;
      const y = r.y0 * sy;
      const w = (r.x1 - r.x0 + 1) * sx;
      const h = (r.y1 - r.y0 + 1) * sy;
      ctx.fillStyle = 'rgba(245,181,68,0.16)';
      ctx.fillRect(x, y, w, h);
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#f5b544';
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      ctx.setLineDash([]);
      this.drawLabel(
        `新框 ${r.x1 - r.x0 + 1}×${r.y1 - r.y0 + 1}px`,
        x + 4,
        y + 4,
        '#f5b544',
        '#241a04',
        chipOccupied,
      );
    }

    // 保护样点
    this.samples.forEach((s, i) => {
      const cx = (s.x + 0.5) * sx;
      const cy = (s.y + 0.5) * sy;
      const evalResult = this.evalFor(s);
      const ready = this.intervalReady(s);
      const color = !ready ? '#9ca3af' : evalResult.pass ? '#34d399' : '#f87171';
      const selected = s.id === this.selectedSampleId;

      if (selected) {
        ctx.beginPath();
        ctx.arc(cx, cy, 11, 0, Math.PI * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#60a5fa';
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.stroke();

      this.drawLabel(
        `样${i + 1} g=${s.gray}`,
        cx + 9,
        cy - 22,
        'rgba(15,17,21,0.82)',
        '#f3f4f6',
        chipOccupied,
      );
    });
  }
}
