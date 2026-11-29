# pi WebUI 前端审计报告

- 审计日期：2026-11-29
- 代码基线：`main` @ `37f7f632a`（含工作区未提交改动）
- 范围：`src/`（前端）、`bridge/`（Node 侧 RPC/HTTP 服务）、`test/`（vitest）、`src/style.css`、`scripts/`、`index.html`、构建与测试配置
- 技术栈：Preact 10.29 + Vite 6.4 + TypeScript 5.9（`strict`、`noUncheckedIndexedAccess`、`verbatimModuleSyntax`）、highlight.js、marked、ws、vitest
- 方法：先完整通读全部源码，再运行 `npm run check` 与 `npx vitest run`，最后用 grep 统计可达性/焦点/监听器覆盖情况
- 结论有效性：逻辑与风险判定为静态分析结果；未做浏览器运行时复现（下文 S1、C1、C2 给出可用 CDP 复现的路径）

## 验证状态

| 检查 | 结果 |
| --- | --- |
| `npm run check`（`tsc --noEmit`） | 通过，0 错误 0 警告 |
| `npx vitest run` | 通过，34 个文件 / 301 个用例 / 约 6.5s |
| 未提交改动 | `src/git/*`、`bridge/git/*`、`src/style.css`、`test/git/*` 等 15 个文件修改；`src/git/diff-parse.ts`、`test/git/parse.test.ts` 已删除；`bridge/git/patch.ts`、`src/git/diff-rows.ts` 等新增 |

## 问题总览

| 编号 | 级别 | 主题 | 位置 |
| --- | --- | --- | --- |
| S1 | 高 | markdown 消毒器 scheme 校验可绕过，模型输出可执行 JS | `src/markdown.ts:37-43` |
| S2 | 中 | `/api/edit-preview` 不收敛路径，接受绝对路径与 `..` | `bridge/edit-preview.ts:106` |
| S3 | 低 | 会话路径用字符串前缀判断，无 realpath/大小写归一 | `bridge/ws-bridge.ts:169,196` |
| S4 | 低 | WebSocket 无 `maxPayload` | `bridge/server.ts` |
| C1 | 高 | 查找栏 capture 阶段吞 Enter，composer 出现「一跳一发送」 | `src/code-viewer.tsx:99`、`src/git/diff-view.tsx:261` |
| C2 | 高 | Esc 关 Git 面板同时 abort 运行中的任务 | `src/git/git-view.tsx:71`、`src/app.tsx:565` |
| C3 | 中 | 拖拽调宽只监听 `pointerup`，无 `pointercancel` 兜底 | `src/sidebar.tsx:748`、`src/right-panel.tsx:107` |
| M1 | 中 | 高亮/渲染缓存是 FIFO 且键为整行/全文 | `src/highlight.ts:44`、`src/markdown.ts:106` |
| M2 | 低 | wrap 模式每次渲染全量测量行高 | `src/virtual-lines.ts:133` |
| M3 | 低 | 导出 waiter 与长命令 promise 永久悬挂 | `bridge/server.ts:264`、`src/rpc-connection.ts:120` |
| P1 | 高 | 主链路零 `useMemo`，每个流式 token 全量重算 | `src/app.tsx:127,941` |
| P2 | 高 | `sessionFiles` 每次 write 重算全文件 Myers 差分 | `src/session-files.ts:70` |
| P3 | 中 | 自动滚动 effect 无依赖，滚动 handler 未合帧 | `src/app.tsx:1036,1039` |
| A1 | 高 | 7 个可点击 `<div>` 无键盘通路 | 见正文 |
| A2 | 高 | `outline: none` 无替代焦点指示 | `src/style.css` |
| A3 | 中 | toast 无 `aria-live` | `src/app.tsx:839` |
| A4 | 中 | 语义化覆盖偏低 | 全仓 |
| A5 | 低 | 10-11px 小字号与动效未覆盖 `reduced-motion` | `src/style.css` |
| Q1 | 中 | 死代码 `src/tmp-test-edit-card.tsx` 已入库 | `src/tmp-test-edit-card.tsx` |
| Q2 | 低 | `.tmp-*` 临时文件未忽略 | `.gitignore` |
| Q3 | 中 | 安全边界与核心组件无测试 | `test/`、`vitest.config.ts` |
| Q4 | 低 | `app.tsx` 1485 行、ref 声明晚于引用 | `src/app.tsx:565` |

级别定义：高 = 用户可感知的错误行为或可被模型输出触发的安全后果；中 = 特定条件下必然发生或明显劣化；低 = 卫生、可维护性与边缘场景。

---

## 1. 安全

### S1 [高] markdown 消毒器的 scheme 校验可被换行/制表符绕过

`src/markdown.ts:37-43`

```ts
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

function urlAllowed(value: string, isImageSrc: boolean): boolean {
  const match = SCHEME.exec(value.trim());
  const scheme = match?.[1]?.toLowerCase();
  if (!scheme) return true;
  ...
```

`trim()` 只删首尾空白，而 WHATWG URL 解析器会删掉 URL 内部的全部 TAB/LF/CR。因此 `href="java&#x0a;script:alert(1)"`（或内联 HTML `<a href="java\nscript:alert(1)">`）在正则里匹配失败，`match === null` 被判成「相对 URL」放行；点击时浏览器按 `javascript:` 执行。

触发链：助手文本是模型输出（提示注入可写任意内联 HTML，marked 默认透传 HTML）→ `renderMarkdown()` → `dangerouslySetInnerHTML`（`src/messages.tsx:87`、`src/messages.tsx:166`、`src/markdown-preview.tsx:95`）。脚本与页面同源，可直接驱动 `RpcConnection` 向 pi 发任意协议命令、读取当前预览与会话内容并外发。

同类残余风险（同一函数）：

- 采用黑名单 `STRIP_TAGS`（`script/iframe/object/embed/style/link/meta/base/form`），`svg`、`math`、`animate`、`foreignObject`、`template` 全部放行。`querySelectorAll("*")` 不会进入 `template.content`；SVG `animate` 能在运行时改写 `href`。
- 消毒结果经 `doc.body.innerHTML` 重新序列化，等于让浏览器二次解析，属于 mXSS 的经典入口。
- `data:` 仅允许图片 `src`，`srcset`/`formaction` 等已剥离，这部分处理是正确的。

修复建议：

1. 匹配前剥离控制字符与空白（`value.replace(/[\u0000-\u0020]/g, "")`），或改用 `new URL(value, location.href)` 判断 `protocol` 白名单。
2. 把标签/属性检查改成白名单（或直接引入 DOMPurify）。
3. 在 `bridge/static-server.ts` 与 `index.html` 增加 CSP：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'`。当前没有任何 CSP。
4. 补 `test/markdown.test.ts` 的 payload 用例表（见 Q3）。

### S2 [中] `/api/edit-preview` 不收敛路径，接受绝对路径与 `..`

`bridge/edit-preview.ts:106`

```ts
const abs = isAbsolute(req.path) ? req.path : join(cwd, req.path);
```

文件头注释声明「Reads files relative to the current pi working directory」，实现既没有 `resolve` 也没有包含校验。所有其他端点（`bridge/file-preview.ts`、`bridge/file-ops.ts`、`bridge/list-dir.ts`）都走 `bridge/cwd-path.ts:scopePath`（resolve + realpath 双重包含校验），这里是唯一例外。

可利用性有限但非零：响应只返回 diff，但 `error: "oldText not found or not unique"` 与成功/失败的分支差异，加上 diff 的前后 4 行上下文，构成针对任意磁盘文件的子串存在性 oracle，可逐次猜读。触发面为本机能通过 origin 校验的页面，或 S1 的 XSS。

修复建议：把绝对路径先 `relative(cwd, path)` 再用 `scopePath` 校验，或明确把端点语义收窄为「只读 cwd 内文件」并同步注释。

### S3 [低] 会话路径用字符串前缀判断

`bridge/ws-bridge.ts:169-171`、`bridge/ws-bridge.ts:196-198`

```ts
const allowed = target.endsWith(".jsonl") && target.startsWith(root + sep);
```

`resolve` 会消掉 `..`，但不会解析符号链接；Windows 下大小写不同的合法路径会被误拒（`C:\Users\X` vs `c:\users\x`）。删除走回收站（`bridge/recycle-bin.ts`）且会先停 runtime，风险面不大。建议对齐 `scopePath` 的做法，顺带修掉大小写误拒。

### S4 [低] WebSocket 无 `maxPayload`

`bridge/server.ts` 构造 `WebSocketServer` 时未设 `maxPayload`（`ws` 默认 100 MiB），前端 `command()` 也不限制参数长度。本机自用可接受，但与 S1 组合后形成本地 OOM/DoS 面。

### 安全正面项（无需改动）

- `bridge/origin.ts:checkOrigin`：只允许 `127.0.0.1`/`localhost`/`[::1]`，拒绝非 http(s) 来源；无 Origin（curl/测试）放行是明确决策。
- `bridge/git/exec.ts:runGit`：argv 调用（不经 shell）、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、`OUTPUT_CAP=1_000_000`、本地 30s/网络 120s 超时、失败以值返回。
- `bridge/git/validate.ts`：拒绝绝对路径、`-` 开头、含 `..` 段、NUL；SHA 正则、消息 100k、路径数 5000、单路径 4096 上限。
- `bridge/git/write.ts:serializeWrite`：按仓库串行化写操作，避免并发点击竞争 index。
- `bridge/cwd-path.ts:scopePath`：resolve + realpath 双重包含校验，拒绝 `..` 逃逸、绝对路径与指向 cwd 外的符号链接。
- `bridge/recycle-bin.ts`：PowerShell 单引号转义正确。
- `bridge/file-preview.ts`：文本 1MB、图片 8MB 上限，8000 字节 NUL 嗅探判二进制。
- `src/highlight.ts`、`src/diff-engine.ts` 的输出一律先 `escapeHtml` 再拼进 `dangerouslySetInnerHTML`；`src/file-icon.tsx` 使用构建期生成的内联 SVG，属可信资产。
- `src/record-binder.ts`、`src/git/api.ts` 对浏览器→bridge 的字段做逐项类型校验，而 bridge→浏览器方向按协议契约断言，方向划分是合理的。

---

## 2. 正确性 / 交互缺陷

### C1 [高] 查找栏在 capture 阶段吞掉 Enter，composer 出现「一跳一发送」

`src/code-viewer.tsx:99-102`、`src/git/diff-view.tsx:261-264`

```ts
window.addEventListener("keydown", onKey, true);
...
if (event.key === "Enter") {
  event.preventDefault();
  step(event.shiftKey ? -1 : 1);
}
```

handler 既不检查 `event.target` 是否为查找输入框，也不 `stopPropagation()`：

- 预览/差异面板开着查找栏时，在 composer 按 Enter：capture 先执行 `step()` 跳到下一个命中，事件继续冒泡到 `src/app.tsx:1415` 的 composer handler，消息**照常发送** —— 搜索跳转与发送同时发生。
- 同一状态下在 git 提交信息 textarea（`src/git/commit.tsx`）按 Enter 期望换行：被 `preventDefault` 吃掉。
- `src/git/history.tsx:213` 的搜索框按 Enter 也被抢走。

修复建议：处理分支加 `if (event.target instanceof HTMLElement && event.target.closest(".viewer-find, .gv-find"))`，或处理完 `stopPropagation()`。

### C2 [高] Esc 关闭 Git 面板会同时中止正在运行的任务

`src/git/git-view.tsx:71-77` 在 capture 阶段 `preventDefault()` 但没有 `stopPropagation()`；`src/app.tsx:565-574` 的 abort handler 只判 `matchesKey(e, abort)`，不判 `event.defaultPrevented`。

结果：agent 运行中按 Esc 想收起 Git 面板，运行被中止。`data-esc` 这类「让出 Esc」的机制只存在于 git view，根 App 不知道。

修复建议：App 的 handler 开头加 `if (e.defaultPrevented) return;`。

### C3 [中] 拖拽调宽只监听 `pointerup`

`src/sidebar.tsx:748-761`、`src/right-panel.tsx:107-122`

```ts
const up = () => {
  window.removeEventListener("pointermove", move);
  window.removeEventListener("pointerup", up);
  saveSidebarWidth();
};
window.addEventListener("pointermove", move);
window.addEventListener("pointerup", up);
```

触屏/笔或浏览器丢失指针时只有 `pointercancel`，`up` 永不执行：`pointermove` 监听器永久留在 window 上，之后每次移动都继续改宽并写存储。两处实现相同。

修复建议：用 `setPointerCapture`，或补 `pointercancel` 与 `window.blur` 清理。

---

## 3. 内存 / 资源

### M1 [中] 高亮与渲染缓存是 FIFO 且键过大

- `src/highlight.ts:44-62`：`hlCache` 的键是 `` `${lang}\u0000${整行文本}` ``，上限 1000 条，淘汰策略为 FIFO（`keys().next()`），不是 LRU。差异视图与代码查看器反复复用的热点行恰好是被先挤掉的那批；长行文件下 1000 条可占几十 MB。
- `src/markdown.ts:106-118`：`renderCache`/`fileCache` 各存 200 条**完整 HTML**，键为全文，同样 FIFO。

组合 P1（每 token 触发渲染）时，缓存命中率下降会直接放大 CPU 消耗。

### M2 [低] wrap 模式每次渲染全量测量行高

`src/virtual-lines.ts:133-160`：无依赖数组的 `useLayoutEffect`，在 wrap 模式下每次渲染 `querySelectorAll("[data-line]")` 并逐行读 `offsetHeight`，强制同步重排。滚动/搜索高亮期间相当于每帧一次全量测量。非 wrap 模式（算术偏移）不受影响。

### M3 [低] 导出 waiter 与长命令 promise 永久悬挂

- `bridge/server.ts:264,368`：`exportWaiters` 在 pi 中途崩溃、永不回包时不会被清理，每次导出泄漏一条。
- `src/rpc-connection.ts:120-129`：`LONG_RUNNING_COMMANDS` 不挂定时器，pi 崩溃后前端 `export_html`/`compact` 等 promise 永久 pending。`src/sidebar.tsx:382` 的导出没有 loading 态，表现为静默无响应。

---

## 4. 性能

### P1 [高] 主链路零 `useMemo`，每个流式 token 全量重算

`src/app.tsx:127-134` 同时订阅 `store.version` 与 `tools.version`（每个 `message_update` 都会变）。`MessageStream`（`src/app.tsx:941-1010`）完全没有 memoization，每 token 重跑：

`renderedRows` → `duplicateBashRows` → `groupActivities` → turnEnd 遍历 + forkOccurrence 遍历 → `sessionFiles(tools)`。

整个 `app.tsx`（1485 行）中 `useMemo` 出现次数为 **0**。长会话下这是最主要的卡顿来源。

### P2 [高] `sessionFiles` 每次 write 都重算全文件差分

`src/session-files.ts:70-77`：`execDiff` 对 `write` 调 `formatLineDiff("", content)`，无缓存；`mergeDiff`（同文件 `79-82`）用字符串拼接累积，同一文件多次编辑时是 O(n²) 拷贝。叠加 P1 等于每个 token 重做一遍全量 Myers 差分（`MYERS_CELL_LIMIT=40_000` 以上退化为全删全加，成本更高）。

修复建议：`sessionFiles` 结果按 `tools.version` 缓存，或把派生 diff 放进 `ToolExecution` 一次性算好。

### P3 [中] 自动滚动与滚动测量未合帧

- `src/app.tsx:1036-1037`：无依赖数组的 effect，每次渲染写 `el.scrollTop = el.scrollHeight`，读 `scrollHeight` 强制布局。
- `src/app.tsx:1039-1044`：`onScroll` 在滚动事件里直接读 `scrollHeight/clientHeight`，未做 rAF 合并；而 `virtual-lines.ts`、`git/diff-view.tsx` 的滚动 handler 都用 rAF，风格不一致，长会话滚动时出现布局抖动。

### P4 [低] 逐行高亮的固有代价

`src/highlight.ts:markedLineHtml` 每次渲染对每个可见行调用 `hljs.highlight`。`code-viewer.tsx` 有 `MAX_HIGHLIGHT` 与 `hlCache` 兜底，`git/diff-view.tsx` 有 `MAX_HIGHLIGHT=4000`。单行高亮会丢失跨行语法状态（块注释、模板字符串后半段着色错误），这是有意的权衡，不必改，但值得在注释里写明。

---

## 5. 可访问性

### A1 [高] 7 个可点击 `<div>` 没有键盘通路

| 位置 | 元素 |
| --- | --- |
| `src/activity-group.tsx:36` | `.activity-head` 折叠头 |
| `src/bash-card.tsx:126` | `.bash-bar` |
| `src/bash-card.tsx:173` | `.bash-preview` |
| `src/edit-card.tsx:154` | `.edit-bar` |
| `src/write-card.tsx:48` | `.edit-bar` |
| `src/messages.tsx:82` | thinking `.summary` |
| `src/tool-frame.tsx:53` | `.frame-bar` |

均无 `role`/`tabIndex`/`onKeyDown`。全仓库 `role="button"` 仅 2 处、`tabIndex={0}` 仅 2 处（`src/git/diff-view.tsx` 的文件头是正确示范）。这些卡片只能鼠标展开。

### A2 [高] `outline: none` 无替代焦点指示

`src/style.css` 中 16 处 `outline: none`，而 `:focus-visible` 规则只有 7 条（`.file-item`、`.gv-scope`、`.gv-history-body`、`.gv-main-close`、`.gv-file`、`.gv-detail-file`、`.gv-commit`）。确认无任何替代的：

- `.modal-editor`（1716-1729，扩展 UI 的 editor 对话框主体，纯 textarea）
- `.tree-input`（3378，文件树重命名）
- `.panel-rename-input`（2312，预览面板重命名）
- `.gv-commit-input`（3955）

`.draft`（695）靠父容器 `.composer.focus` 的 ring 提供反馈，但那是 `--c-fg` 4% 透明度，对比度偏弱。

### A3 [中] toast 无 `aria-live`

`src/app.tsx:839-845` 的 `.toast-stack` 没有 `role="status"` / `aria-live="polite"`。运行开始/结束、错误、只读接管、排队状态等**主要反馈通道**对读屏用户完全不可见。

### A4 [中] 语义化覆盖偏低

全仓库 `aria-` 属性 21 处、`role=` 6 处，对照 4641 行样式与 100+ 组件。大量纯图标按钮只有 `title` 没有 `aria-label`，`title` 作为可访问名在部分读屏/浏览器组合下不稳定。

### A5 [低] 小字号与动效

- 39 处 `font-size: 10px|11px`（路径、统计、时间戳），在 `--content-max` 布局下难以阅读。
- `@media (prefers-reduced-motion: reduce)` 仅覆盖 `.collapse`、`.caret`、`.tree-glyph`；`breathe`（运行光点）、`spin`（spinner）、`fade-swap` 及各 `transition` 未覆盖。

---

## 6. 代码质量与工程卫生

### Q1 [中] 死代码已入库

`src/tmp-test-edit-card.tsx` 由 `git ls-files` 可见（已跟踪），全仓库无任何 import，文件内注释指向 `npx vite --port 5175` + `node tmp-cdp-test.mjs` 的临时调试流程。建议删除。

### Q2 [低] 临时文件未被忽略

工作区存在 `.tmp-cdp.mjs`、`.tmp-measure.mjs`、`.tmp-probe.mjs`、`.tmp-split.html`（untracked）。`.gitignore` 只有 4 行：`node_modules/`、`dist/`、`*.log`、`.workbuddy/`。建议补 `.tmp-*`。

### Q3 [中] 安全边界与核心组件无测试

无测试的模块包括 `src/markdown.ts`（XSS 边界）、`src/highlight.ts`（HTML 拼接）、`src/virtual-lines.ts`（滚动数学）、`src/code-viewer.tsx`、`src/file-tree.tsx`、`src/git/diff-view.tsx`，以及 1485 行的 `src/app.tsx`。

`vitest.config.ts` 固定 `environment: "node"`，`test/**/*.test.ts` 只收 `.ts`，因此依赖 DOM 的模块在现有配置下无法测试。建议：

1. 为 markdown 消毒器单开 jsdom/happy-dom 环境，用 payload 用例表覆盖 `javascript:`、`java\nscript:`、`data:`、`srcset`、`svg`/`math`、`template`、mXSS 序列化。
2. 把 `virtual-lines` 的偏移/二分数学抽成纯函数，纳入 node 环境测试。

### Q4 [低] `app.tsx` 结构与顺序

1485 行的单文件承载 App、Topbar、QueueBar、MessageStream、RowView、Composer 六个组件；`runningRef`/`readOnlyRef` 声明在引用它们的 `useEffect`（565 行）之后，运行正确但读起来像 TDZ 缺陷；`void version; void toolVersion;` 这类显式 re-render 触发点缺少注释。

### 待处理的工作区状态

`src/git/diff-parse.ts` 与 `test/git/parse.test.ts` 已删除，新增 `bridge/git/patch.ts`、`src/git/diff-rows.ts`、`src/git/diff-prefs.ts` 及对应测试，`src/style.css`、`bridge/git/{diff,index,types,validate}.ts` 等 15 个文件已修改但未提交。建议先提交这批重构，再处理本报告的修复项，避免修复 diff 与重构 diff 混在一起。

---

## 7. 修复优先级

1. **S1 + CSP + markdown 测试**：安全边界，改动局部，收益最大。
2. **C1、C2**：各 1-2 行，消除两个高频误操作（误发送、误中止）。
3. **P1 + P2**：给 `sessionFiles` 加版本缓存，再给 `MessageStream` 的关键派生加 `useMemo`，直接改善长会话流畅度。
4. **S2**：`edit-preview` 改走 `scopePath`。
5. **A1、A2、A3**：卡片改 `<button>`、补 `:focus-visible`、toast 加 `aria-live`。
6. **M1、M3、C3**：缓存换 LRU、清理悬挂 promise、拖拽补 pointer capture。
7. **卫生项**：删 `src/tmp-test-edit-card.tsx`、`.gitignore` 加 `.tmp-*`、先提交现有 git 重构。

## 8. 审计未覆盖的部分

- 未做浏览器运行时验证（性能数据、S1 的实际执行、C1/C2 的实际按键路径）。可用仓库现有 CDP 脚本（`.tmp-cdp.mjs` 一类的 Chrome DevTools Protocol 驱动）复现，S1 建议直接以「内联 HTML 锚点 + Enter/点击」在 `src/markdown.ts` 的 payload 表里固定下来。
- 未审计 `dist/` 产物、`scripts/*.mjs`（dev/start/generate-icons）与 `bridge/pick-dir.ts`、`bridge/pins.ts`、`bridge/models.ts` 的完整实现细节，仅通过调用点确认了它们的输入校验存在。
- 未评估 pi 协议本身（`src/protocol.ts` 之外的 agent 侧）的正确性与安全性。