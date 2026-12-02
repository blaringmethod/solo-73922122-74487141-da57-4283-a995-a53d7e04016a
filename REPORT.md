# 收尾报告：实现、实测结果与余项

日期：2026-12-02。工作目录 `/workspace`，分支 `main`（初始提交 `e53d26d`）。

## 1. 需求对照与实现位置

| 需求 | 实现 | 验证 |
| --- | --- | --- |
| Vite + TypeScript 网页 | Vite 5.4 + TS 5.6 严格模式，Vanilla TS，`npm run build` 通过 | `tsc --noEmit && vite build` ✅ |
| 载入 8 位灰度 PNG | `<input type=file accept="image/png">` + 拖拽；`<img>` → 离屏 canvas `getImageData` → `src/core/gray.ts` 取灰度（灰度 PNG R=G=B 精确取 R；非中性图 Rec.709 兜底并在状态栏注明） | Playwright 真实加载 `fixtures/test-gray.png` ✅ |
| 最多 8 个可重叠矩形曝光框 | `src/ui/app.ts` Canvas 拖拽画框；计数 `n/8`，第 9 个被拒；颜色板 8 色；支持选择/拖动移动、列表选中、删除、Delete 键 | E2E 画 2 个重叠框 ✅；求解器 `MAX_BOXES=8` 满规模测试 ✅ |
| 各框现用档 −3…3 整数 | 每个框行 `<select>` 七档；核心常量 `STOP_LEVELS`；非法值拒绝 | E2E 设置 B=+2 ✅ |
| 最多 24 个保护样点 + 各自灰度闭区间 | 样点工具点击放置（`n/24` 上限）；每行下限/上限数字输入；默认 `[g,g]`；支持拖动/选中/删除 | E2E 放 2 点、改区间 ✅ |
| 灰度 = 原灰度 × 2^总档数，总档=覆盖框档数之和 | `src/core/evaluate.ts` 与 `solver.ts` 同一口径；覆盖用闭区间包含 + 位掩码 | 单测 + E2E 中 `128×2⁰`、`64×2¹` 显示正确 ✅ |
| 未舍入核对区间 | 直接 `g * 2 ** S` 与闭区间比较，从不取整；`allowedTotalStopRange` 枚举整数 S 反推允许总档区间 | 专门用例：`g=3,S=-1 → 1.5`，`[1.5,1.5]` 过、`[2,2]` 不过 ✅ |
| 选框后列出其余框配合下全部合格的档 | `solveOptions` 对 7 个候选档各求一次可行分配；面板 7 张卡片，可用/无配合 | 重叠场景恰有 1 个可用档（+1），其余 6 个禁用 ✅ |
| 点选后同时更新各框，其余框改档绝对值之和最小 | 每候选档 DFS + 代价分支限界求 `Σ_{j≠sel}|Δ|` 最小方案；`applyPlan` 一次性写入所有变化框；横幅与卡片列出联动框 | 场景：A 选 +1，B 现档 +2 → 最优 B=−1，代价 3；E2E 断言 A=+1、B=−1、横幅 `框2：+2 → -1（-3）`、两点合格 ✅ |
| 无可用档保留现档 | 全部候选不可行时不产生 plan、不写入状态；面板明示保留现档 | E2E 改出无解区间后断言 A=1/B=−1 不变、无选项网格 ✅ |
| 改框/改档/改样点/区间后旧选项作废 | `revision` 版本号 + `options` 缓存；任何变更 `invalidateOptions()`；面板显示“旧选项已作废/重新计算”，点击旧缓存应用会被拒绝 | E2E 应用后出现重算按钮；改区间后重算进入无解分支 ✅ |
| Docker Compose 启动 | `Dockerfile`（node:22-alpine 构建 → nginx:1.27-alpine 运行）、`docker-compose.yml`（web 8080:80，`PORT` 可覆盖；`test` profile 跑容器内自测）、`nginx.conf`、`.dockerignore` | YAML 经 js-yaml 解析通过；构建步骤在主机等价验证（见 §3、§5）；**本沙箱无 Docker daemon，未能实际 `compose up`（余项）** |
| 自测重叠补偿与无解 | `scripts/selfcheck.ts` 16 个测试组 | 全部通过（见 §4） |

## 2. 核心算法说明

`src/core/solver.ts` 是无 DOM 依赖的纯函数，可被网页与 Node 自测共用：

1. **区间→总档整数范围**：对每个样点在 `S∈[−3n,3n]` 上计算未舍入值 `g·2^S`
   （二次幂缩放对整数 g 是精确的 IEEE-754 操作），取所有落入闭区间的 S 的最小/最大值
   作为允许区间 `[lo,hi]`；`g=0` 时变换值恒为 0，单独判定；区间非法直接判无解。
2. **逐候选档 DFS**：固定选中框为 k 并先计入各样点和；其余 ≤7 框按索引序枚举
   `7^7=823,543` 个分配/候选（7 候选合计最坏 5.76M 叶子）。维护样点当前档和与
   “剩余未分配覆盖框数 r”，用可达范围 `[sum−3r, sum+3r]` 与 `[lo,hi]` 求交剪枝。
3. **最小联动代价**：分支按“距现档最近优先”排序，首个叶子通常即零/小代价解；
   配合 `accCost > best.cost` 及平局联动框数的安全分支限界。
4. **确定性平局**：`partnerCost` → `linkedChanges.length` → 档位向量按框序字典序。
5. 输出每个 k 的 `feasible` 与最优 `StopPlan`（含全框新档位、代价、选中/联动变更明细）。

性能实测（Node 22，本机）：最坏宽区间、选中最后一个框的基准场景，重构前旧单棵 DFS
约 **5169 ms/次**（会冻结 UI）；改为“逐候选固定选中框 + 近现档枚举 + 限界”后
约 **0.5 ms/次**；8 框×24 样点满规模自测中求解 **0–7 ms**。

## 3. 实测结果

### 3.1 构建与类型

```
$ node -v / npm -v
v22.23.4 / 10.9.9
$ npm ci --no-audit --no-fund
added 14 packages in 4s
$ npm run build
> tsc --noEmit && vite build
✓ 9 modules transformed.
dist/index.html                  3.84 kB │ gzip:  1.71 kB
dist/assets/index-DNC1Da2i.css  11.12 kB │ gzip:  3.01 kB
dist/assets/index-DMm3-TZV.js   29.06 kB │ gzip: 11.16 kB │ gzip gzip: 11.16 kB
✓ built
$ npm run typecheck:scripts      # scripts/selfcheck.ts 严格类型检查：OK
```

`docker-compose.yml` 经 `js-yaml` 解析：services = `web, selftest`，
web 端口 `${PORT:-8080}:80`，selftest 位于 `profiles: ["test"]`。

### 3.2 核心自测 `npm run selftest`

结果：**16 个测试组全部通过**，整套（含两次 7^8 暴力对拍）墙钟约 1.1 s。覆盖：

- 未舍入：`g=3,S=−1 → 1.5` 满足 `[1.5,1.5]` 但不满足 `[2,2]`；`g=100,S=−1 → 50` 闭区间；
- **重叠补偿**：
  - 两框完全重叠、样点要求总档 0：选 A 的 7 档全可行，k=+2 时 B 最优 `0→−2`（代价 2）；
  - 重叠点要求 `kA+kB=0`、A 独占点（g=64→128）要求 `kA=+1`：**仅 +1 可行**，
    B 现档 +2 联动到 −1（代价 3），选中框自身 `0→+1` 不计入目标；
  - 三框重叠精确区间、A 选 0：`B+C=0`，代价最小为 1 的两个平局中按规则选
    `[A,B,C]=[0,+1,−1]`（仅 B 2→1）；
  - 零样点：7 档全可行且其余框保持现档（代价 0）；
- **无解**：
  - `g=100,[201,300]`：相邻整数档给出 200 与 400，空档无整数 S；
  - 同一框上两点分别要求 S=0 与 S=1（g=128→128 与 g=64→128）需求冲突；
  - 样点不被任何框覆盖且区间不含原灰度；
  - g=0 时 `[0,0]` 恒合格、`[1,2]` 恒无解；
  - 下限>上限的非法区间；选中框 id 不存在；
- **随机对拍**：240 组随机实例（n=1…5、m=0…12、随机矩形/现档/三种区间生成模式、
  随机选中框），与独立的 7^n 暴力枚举逐候选比较**可行集合与每档最小代价**，
  并校验返回方案满足全部样点、代价重算一致、两次求解结果确定；
- **满规模**：8 框×24 样点宽区间（求解 < 5 s 断言，实测毫秒级）；
  另一个 8 框×10 样点场景与 7^8 独立递归枚举逐档核对可行性与代价一致。

测试中发现并修正了自测脚本自身的一个参数错位（n=8 用例 `box()` 多传一个坐标，
使“现用档”误传为 40–60；esbuild 不做类型检查故运行期未报错，已由
`tsconfig.scripts.json` 类型检查捕获并修复，修复后复跑全绿）。

### 3.3 测试 PNG 夹具

`npm run fixture` 零依赖生成 `fixtures/test-gray.png`（240×160，8-bit grayscale，
1382 字节），并用 Node zlib 回读校验关键像素：
`(60,80)=128`、`(180,80)=64`、`(120,30)=32`、`(120,130)=200` 全部 ✓。

### 3.4 真实浏览器 E2E（Playwright + Chromium 130）

本环境无浏览器与系统库，我在 `/tmp/pw` 隔离安装 Playwright，
并用 `apt-get download` 拉取 51 个 Debian bookworm .deb 解包到临时目录、
以 `LD_LIBRARY_PATH` 补齐 Chromium 依赖（未污染项目依赖与 Docker 构建）。
对 `vite preview` 生产产物运行 `scripts/e2e-scenario.mjs`，
**19 项断言全部通过、无页面错误**，关键链路实测：

```
✓ PNG 载入并识别为 240×160 灰度图
✓ 画出 2 个曝光框 / 框计数 2 / 8
✓ 放置 2 个保护样点 / 样点计数 2 / 24（坐标映射与灰度提取正确）
✓ 框 B 现用档改为 +2
✓ 选中 A 后恰有 1 个可用档（enabled=1, disabled=6）
✓ 唯一可用档是 +1 且预览联动 B 2→-1（-3），代价 3
✓ 应用横幅列出联动框 2：2 → -1；框 A=+1、框 B=-1
✓ 两个样点在新档位下均合格（pass badges=2）
✓ 应用后旧选项作废并提供重新计算
✓ 无解时显示「无可用档 / 保留各框现档」；不渲染选项网格；A=1、B=-1 不变
✓ 下限大于上限时提示区间无效
✓ 浏览器无未捕获页面错误
E2E 场景完成：19 项断言全部通过。
```

另用带中文字体（文泉驿）的无头 Chromium 截图人工核对排版：
`docs/screenshot-options.png`（选 A 后仅 +1 可用、卡片预览联动）、
`docs/screenshot-applied.png`（应用后横幅、样点全绿、作废重算面板）。
截图中还发现并修复了两个 UI 细节：同角点重叠框的标签芯片重叠（已加碰撞避让、
自动错开车道）、可用档卡片代价文案换行（已缩短为单行）。修复后重新构建并复跑 E2E 全绿。

## 4. 改动核对

- 新增/修改均在 `/workspace`：`src/`（core 4 个模块 + UI + 样式 + 入口）、
  `index.html`、`package.json`/`package-lock.json`、`tsconfig*.json`、
  `vite.config.ts`、`Dockerfile`、`nginx.conf`、`docker-compose.yml`、`.dockerignore`、
  `README.md`、`REPORT.md`、`scripts/`（selfcheck、fixture、e2e）、
  `fixtures/test-gray.png`、`docs/*.png`。
- `.gitignore` 已排除 `node_modules/ dist/ tmp/`；`git status` 无意外产物入库。
- 未执行 git commit（按约定仅在用户要求时提交）。

## 5. 余项与已知限制

1. **Docker Compose 未在本机实际启动**：该沙箱没有 `docker`/`podman` CLI、
   没有 `/var/run/docker.sock`，且当前用户无 sudo/root，无法运行 daemon。
   已完成的等价验证：Compose YAML 语法/服务结构校验、Dockerfile 中
   `npm ci` 与 `npm run build` 在主机 Node 22 下实际通过、nginx 配置为标准静态托管
   （生产产物已由 `vite preview` 等价验证并通过浏览器 E2E）。
   在带 Docker 的环境执行 `docker compose up --build` 后访问 `http://localhost:8080`
   即为最终交付形态；若构建环境无法访问 npm registry，需配置内网镜像或预置
   `node_modules`（当前构建依赖仅 vite/typescript/esbuild/@types/node）。
2. **PNG 解码依赖浏览器 Canvas**：目标输入为标准 8 位灰度 PNG（color type 0），
   该路径像素字节精确；若载入带异常 ICC/色彩管理块或彩色 PNG，浏览器可能做色彩转换，
   代码对非中性像素用 Rec.709 兜底并在元信息栏提示“非中性”，但这不是本任务的目标输入。
3. **E2E 依赖可选的 Playwright**：未将 Playwright 写入项目 `devDependencies`
   （避免 Docker 构建与普通安装拉取浏览器）；`npm run e2e` 需使用者自行
   `npm i -D playwright && npx playwright install chromium`，
   在精简 Linux 上还需 Playwright 列出的系统库（本次已验证可用 deb 解包 +
   `LD_LIBRARY_PATH` 方式在无 root 环境跑通）。
4. **无持久化/撤销栈**：刷新页面状态清空；误操作可删除框/样点或“清空全部”
   （清空保留已载入图片，并有确认对话框）。画布支持拖动移动框与样点、Delete 删除、
   Esc 取消选择；未做矩形缩放手柄（可删除重画）。
5. **坐标约定**：矩形与样点均为整数像素索引、矩形闭区间包含边界；
   若后续需要亚像素/矢量框，需扩展几何与覆盖口径。
6. 端口默认宿主 `8080`→容器 `80`，可用 `PORT` 环境变量调整；开发服务器端口 5173。
