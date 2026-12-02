# 灰度保护 · 曝光框联动调档

翻印黑白照片时，摄影师想改一处曝光，同时保住已经试好的灰度。
本项目是一个 **Vite + TypeScript（Vanilla TS + Canvas 2D）** 网页工具：

- 载入 **8 位灰度 PNG**，在图上画 **最多 8 个可重叠的矩形曝光框**；
- 为每个框设置**现用档**（整数 **−3 … +3**）；
- 在图上点选 **最多 24 个保护样点**，并为每个样点填写**灰度闭区间** `[下限, 上限]`；
- 样点变换灰度严格按 **未舍入值** 计算：`g′ = g × 2^S`，其中
  `S = 覆盖该点的各框档位之和`；
- 选中一个框，列出在**其余框配合**下能让全部样点合格的档位；
- 点选可用档后，**同时更新所有框**，使**其余框改档绝对值之和最小**，
  并列出所有联动改档的框；平局按「联动框数更少 → 框序档位字典序」确定；
- 没有任何可用档时**保留各框现档**；
- 任何**改框、改档、增删/移动样点、修改区间**都会使旧选项立即作废，需重新计算。

## 快速开始（Docker Compose，推荐）

```bash
docker compose up --build
# 浏览器打开 http://localhost:8080
```

- 宿主端口可用 `PORT=9090 docker compose up --build` 覆盖；
- 镜像为多阶段构建：`node:22-alpine` 执行 `npm ci` + `tsc --noEmit` + `vite build`，
  产物由 `nginx:1.27-alpine` 托管（配置见 `nginx.conf`）；
- 可选：在容器内运行核心自测：

```bash
docker compose --profile test run --rm selftest
```

## 本地开发

```bash
npm install
npm run dev          # http://localhost:5173 （绑定 0.0.0.0）
npm run build        # 严格类型检查 + 生产构建到 dist/
npm run preview      # 预览生产产物 http://localhost:4173
```

## 自测

```bash
npm run selftest            # 核心求解器 16 组测试（含重叠补偿、无解、240 组暴力对拍、8×24 满规模）
npm run typecheck:scripts   # 自测脚本自身的严格类型检查
npm run fixture             # 生成并回读校验 fixtures/test-gray.png（240×160 灰度测试图）
```

浏览器端到端测试（可选，需要 Playwright）：

```bash
npm run build && npm run preview &
npm i -D playwright && npx playwright install chromium   # 仅首次
npm run e2e               # 19 项断言：载入 PNG→画重叠框→放样点→填区间→选档→应用→无解保留现档
```

`scripts/e2e-scenario.mjs` 是与 Playwright 解耦的场景脚本，
可在任意装有 Playwright 的环境中通过 `runE2E({ chromium, baseUrl, fixturePath })` 复用。

## 操作流程

1. 点击右上角「载入灰度 PNG」（或把 PNG 拖入画布）。仓库自带 `fixtures/test-gray.png`，
   其中 `(60,80)=128` 与 `(180,80)=64` 两个已知灰度点对应一个重叠补偿演示场景。
2. 选择「▭ 画曝光框」，在图上拖拽出矩形；最多 8 个，可任意重叠。
   用「选择/移动」工具可拖动已有框或样点；列表行可选中、改档、删除（Delete 键删除选中项）。
3. 在右侧「曝光框」列表为每个框选择现用档（−3…+3）。
4. 选择「◎ 加保护样点」，在图上点击放置样点（最多 24 个）。
   每个样点默认区间为 `[原灰度, 原灰度]`（要求精确保住），可改成试好的闭区间；
   列表实时显示当前档位下的总档数 `S`、未舍入灰度 `g·2^S` 与合格/超区间状态。
5. 点击某个曝光框行（或用选择工具点图中的框），求解面板列出 7 个候选档：
   绿色「可用」卡片预览该档下代价最小的联动方案；灰色「无配合」表示其余框无法配合。
6. 点击可用档即应用：所有框一次性更新，绿色横幅与卡片列出联动改档的框
   （`旧档 → 新档（Δ）`）与最小代价 `Σ|Δ其余|`。
7. 若全部候选都不可行，面板显示「无可用档，保留各框现档」，任何框都不会被修改。
8. 之后若改动任何框/档/样点/区间，候选缓存立即作废，面板出现「重新计算」按钮。

## 目录结构

```
index.html                  页面骨架（中文 UI）
src/main.ts                 入口
src/style.css               深色暗房风格样式
src/core/geometry.ts        像素坐标/矩形包含/位掩码
src/core/solver.ts          区间折算 + DFS 求解 + 最小联动方案（纯函数）
src/core/evaluate.ts        当前现档下的样点未舍入核算
src/core/gray.ts            Canvas ImageData → 8 位灰度
src/ui/app.ts               状态管理、Canvas 绘制与指针交互、侧栏渲染
scripts/selfcheck.ts        核心自测（esbuild 打包后由 Node 运行）
scripts/make-fixture.mjs    生成测试灰度 PNG（零依赖 PNG 编码 + 回读校验）
scripts/e2e-scenario.mjs    Playwright 端到端场景
scripts/e2e.mjs             E2E 入口
Dockerfile / nginx.conf / docker-compose.yml / .dockerignore
docs/                       实测截图与报告
REPORT.md                   实现说明、实测结果与余项
```

## 规则口径

- 坐标：图像像素索引；矩形为闭区间整数像素 `x0..x1, y0..y1`，样点为像素点。
- 判定：`g·2^S` 与 `[low, high]` 做**闭区间**比较，全程不四舍五入；
  `2^S`（S 为 −24…24 的整数）与整数灰度的乘积是精确的二进制缩放。
- 求解域：每框档位整数 −3…3；8 框时总档数范围 −24…24。
- 代价只统计**除选中框外**各框 `|新档−现档|` 之和；选中框自身按点选目标档固定。
