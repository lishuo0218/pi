# webui 前端与 bridge 正确性审计报告

审计对象：`D:\download\pi\webui`（`src/**` 约 17,637 行，`bridge/**` 约 4,838 行）。
审计范围：聊天页、Git 视图、文件树/预览、侧栏与右侧面板、bridge 全部 HTTP/WS 端点与 git 操作层。
结论形式：每条问题给出文件:行号、严重度、复现路径、原因与影响、修复建议。

本次审计只读，未修改任何代码。

## 基线

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npx tsc --noEmit` | 通过（0 错误） |
| 单元/集成测试 | `node node_modules/vitest/dist/cli.js --run` | 40 文件 / 365 用例全部通过 |

基线干净，因此以下问题都不是类型或测试能发现的，属于语义、竞态与跨模块约定层面的缺陷。

## 问题统计

| 严重度 | 数量 | 说明 |
| --- | --- | --- |
| P0 高 | 3 | 功能整体失效、越界销毁用户数据、静默显示错误内容 |
| P1 中 | 12 | 竞态回退、交互误伤、边界判定、错误被吞 |
| P2 低 | 8 | 性能、缓存、体验一致性 |

---

# P0 — 高

## 1. 启用 `--token` 后所有 HTTP API 返回 403，文件树/预览/Git 全部失效

- 位置：`src/app.tsx:48-54`（token 只拼进 WS URL）；`bridge/server.ts:96,107,118,127,206-208`（`browserRequestAllowed` 只从 query 读 token）
- 复现：

  ```bash
  npm run bridge -- --token abc
  # 打开 http://127.0.0.1:<port>/?token=abc
  ```

  聊天可用（WS 带 token），但 `/api/list-dir`、`/api/file-preview`、`/api/file-ops`、`/api/edit-preview`、`/api/git`、`/api/git/events`、`/api/git/draft` 全部 403。

- 现象：文件树为空，Git 视图报"加载历史失败/无法连接"，预览报错；界面没有任何"token 未生效"的提示，用户只会认为功能坏了。
- 原因：前端只有 `wsUrl()` 一处拼接 token；`callGit`、`readPreview`、`listDir`、`readImage`、`new EventSource("/api/git/events")` 全是裸相对 URL。服务端 `checkToken` 也只接受 `?token=`，没有 header 通道。
- 修复建议：抽一个 `withToken(url)` 或 `fetch` 拦截器统一附加 token；`checkToken` 同时接受 `x-pi-token` 请求头，避免 token 出现在 URL、日志与 Referer 中。

## 2. "丢弃已暂存改动"连带销毁工作区未暂存改动，对新文件则直接删除磁盘文件

- 位置：`src/git/changes.tsx:296-300`（index 行传 `scope: "all"`）→ `bridge/git/write.ts:55-63`（`git restore --staged --worktree`）
- 复现（已在本机验证）：

  ```bash
  git init; git config user.email a@b.c; git config user.name a
  echo base > b.txt; git add .; git commit -qm b
  echo staged   > b.txt; git add b.txt
  echo worktree > b.txt            # status 为 MM（部分暂存）
  git restore --staged --worktree -- b.txt
  cat b.txt                        # base —— 未暂存的 "worktree" 内容丢失
  ```

  新文件路径：

  ```bash
  echo two > new.txt; git add new.txt
  git restore --staged --worktree -- new.txt   # new.txt 从磁盘消失
  ```

- 影响：`changes.tsx:1-3` 的文件头注释声明"每行只作用于自己那一侧"，但 index 侧的实现把两侧一起 restore。部分暂存文件点"丢弃已暂存改动"会连未暂存的编辑一起丢；暂存的新文件点同一按钮会**直接删除文件**，git 无法恢复（从未进入对象库）。
- 修复建议：index 侧改用 `git restore --staged --`（只撤销暂存，保留工作区），或把动作拆成"取消暂存 / 丢弃两侧"并区分文案；暂存的新文件走 `git rm --cached` 并在确认框里明确写"会从磁盘删除"。

## 3. 会话切换后文件树不清缓存，同名相对路径会读到另一个项目的文件

- 位置：`src/file-tree.tsx:223-255`（`CachedListing` 只按 `getTreeRevision()` 失效）、`src/file-tree.tsx:412`（`openPreview(path)` 传相对路径）、`src/file-tree.tsx:97`（唯一的手动 bump 入口）；`src/file-preview.tsx:108-116`；bridge 侧 `scopePath(attached.cwd, path)`
- 复现：会话 A（cwd=`/projA`）展开 `src/`，切到会话 B（cwd=`/projB`）：树仍列出 A 的 `src/` 条目；点其中 `app.ts`，预览读的是 `/projB/src/app.ts`（或 404）。
- 原因：`app.tsx:340` 在 `pi_started` 时 `setPiCwd`，但 tree 的 revision 只由"磁盘改动"（`file-tree-edits.ts`、`file-menu.tsx`）与刷新按钮递增；`treeStatus` 的徽标同样停留在 A 的仓库状态。
- 影响：静默出现"名字来自 A、内容来自 B"的错配，是审计中最危险的一类错误（用户会对着错误文件做判断）。
- 修复建议：`onPiCwdChange` 时 `bumpTreeRevision()` 并重置 `treeStatus`；或把 cwd 作为列表缓存的 key（`${cwd}\0${path}`）。

---

# P1 — 中

## 4. `refreshStatus` 没有序号守卫，并发响应可回退到旧状态

- 位置：`src/git/store.ts:166-180`；触发源 `:131`（文件监听）、`:137`（`focus`）、`:140-143`（`STATUS_POLL_MS` 轮询）、`:424`（写后刷新）
- 复现：大仓库下 `status`（`--untracked-files=all` + 两轮 numstat）单次耗时可达数百毫秒；`focus` 与轮询的两次请求乱序返回时，后到的**旧**结果覆盖新结果，变更列表/徽标短时间退回旧内容，直到下一次刷新。
- 说明：`fetchDiff` 已用 `diffSeq`（`:360-386`）防了同一问题，`refreshStatus` 与 `loadRefs` 没有。
- 修复建议：加 `statusSeq`/`refsSeq`，只接受最新一代的响应。

## 5. 并发写被静默丢弃，界面无任何反馈

- 位置：`src/git/store.ts:409-411`（`if (this.writing) return false;`）
- 复现：点文件 A 的"暂存"，在 store 完成 emit 之前点 B 的"暂存"；或打开丢弃确认框期间另一个写已经在飞，确认后 `runWrite` 直接返回 `false`——按钮恢复、什么也没发生、没有 toast。
- 修复建议：返回失败并 `notify("上一个 Git 操作还在进行中", "error")`，或在本地排队。

## 6. Escape 在冒泡层未消费，连带中止正在运行的 agent

- 位置：`src/sidebar.tsx:418`（会话菜单 `close()`）、`src/sidebar.tsx:512`（重命名输入 `setRenaming(null)`）、`src/context-menu.tsx:46-50`（右键菜单 `closeRef.current()`）
- 对照：`src/app.tsx:496-508` 的 abort 处理挂在冒泡阶段，只检查 `e.defaultPrevented`
- 复现：agent 运行中按 Esc 关闭会话下拉菜单 / 取消重命名 / 关闭右键菜单 → 菜单关了，同时发出 `abort`，整轮对话被中止。
- 说明：其它层（`src/git/diff-view.tsx:269`、`src/git/git-view.tsx:87`、`src/code-viewer.tsx:107`、`src/file-preview.tsx:140`、`src/model-picker.tsx:84`）都走 capture 阶段并 `preventDefault()`，只有这三处漏了。
- 修复建议：这三处改为 capture 注册，或至少补 `event.preventDefault()`。

## 7. 变更行"打开"忽略自己所属的 side，同一文件两侧同时高亮

- 位置：`src/git/changes.tsx:232-233`（`open()` 只用 `store.selectFile(file)`）、`:127-130`（`isOpen` 只比较 `path`）、`:1-3`（注释声称 opens on its own side）；`src/git/store.ts:220-229`、`:236-250`（`modeFor(file, this.diffMode)` 使用视图级 mode）
- 复现：部分暂存文件（MM）在"已暂存"和"更改"各占一行，两行同时高亮；点击"已暂存"行，右侧打开的是 `diffMode`（默认 `head`）的合并补丁，与行上的 `+n −n` 不是同一个东西。
- 修复建议：`selectFile(file, side?)` 显式接受侧别覆盖；或修正注释并用 `path + mode` 判定高亮。

## 8. `scopePath` 拒绝名字以 `..` 开头的合法路径

- 位置：`bridge/cwd-path.ts:16`（`rel.startsWith("..")`）
- 复现：在 cwd 下建 `..notes/x.md` 或文件 `..env`，文件树能列出，预览/编辑返回 `outside working directory`。
- 修复建议：改为 `rel === ".." || rel.startsWith(".." + sep)`。

## 9. `RpcConnection.open` 不关闭旧 socket，旧 socket 的 `onclose` 会清掉新连接

- 位置：`src/rpc-connection.ts:71-78`（直接覆盖 `this.ws`）、`:110-118`（`this.ws = null`、settle 全部 pending、再排重连）
- 复现：`connect()` 与重连定时器重叠调用一次 `open()`：旧 socket 关闭时把所有在飞命令判为"连接已断开"，并把 `this.ws` 置为 `null`；此后 `command()` 永远立即失败，界面显示已断开，而当前 socket 实际是通的。
- 修复建议：`open()` 先关闭旧 socket，事件回调捕获局部 `ws`，进入时先判 `this.ws === ws` 再改状态与 settle。

## 10. `/api/*` 不存在时返回 `index.html` + 200

- 位置：`bridge/static-server.ts:64-73`（无扩展名 → SPA 回退）；`bridge/server.ts:175`
- 影响：任何 API 路径笔误或未来新增端点未注册，前端会拿到 HTML 200，`res.json()` 抛 `Unexpected token '<'`，错误信息与真实原因无关，排查成本高。
- 修复建议：`url` 以 `/api/` 开头且未命中路由时直接返回 404 JSON。

## 11. `checkOrigin` 只认 127.0.0.1 / localhost / [::1]

- 位置：`bridge/origin.ts:8`、`:29-31`
- 复现：用 Vite 的局域网地址（`http://192.168.x.x:5173`）打开页面，代理转发 `Origin: http://192.168.x.x:5173` → 所有 POST 与 WS 握手 403，页面停在"连接中"。
- 修复建议：允许与请求 `Host` 同名的 origin（同源判定），或提供 `--allow-origin` 白名单。

## 12. Git 补丁搜索命中数无上限

- 位置：`src/git/diff-rows.ts:146-176`（`findHits` 收集全部命中，逐行 `pattern.exec` 循环）
- 复现：在几万行补丁里搜索空格或常见字母，命中数万条，每次按键重建命中数组并逐行做标记，输入明显卡顿。
- 修复建议：设置命中上限（如 2000）并提示"命中过多，请细化关键词"。

## 13. 历史列表的 IntersectionObserver 用视口当 root

- 位置：`src/git/history.tsx:79-91`（未传 `root`，滚动容器是 `.gv-history-body`）
- 影响：`rootMargin: "240px"` 对滚动容器无效，分页触发点比注释声明的更晚；长历史滚到底先看到空尾再加载。
- 修复建议：传 `root: bodyRef.current`。

## 14. 未跟踪文件在变更列表里不显示行数

- 位置：`bridge/git/status.ts:157-166`（`worktreeStats: null`）
- 影响：新文件行只有 `?` 字母，没有 `+n`；而右侧补丁是由 `newFileDiff` 合成的，行数本来可数，属信息不一致。
- 修复建议：对 untracked 用合成补丁统计，或在 `changes.tsx` 标注"新文件"。

## 15. 前端 markdown / 图片缓存无上限且不失效

- 位置：`src/markdown.ts:60-85`（`renderCache` 200 条，按**整段文本**缓存，流式输出时每段新文本都写入一次）、`src/markdown-preview.tsx:24-51`（`imageCache` 40 条 base64，单条约 1 MB，编辑图片后不失效）
- 影响：长会话内存持续增长（几十 MB 量级）；图片改动后预览仍显示旧图。
- 修复建议：改为按字符总量预算的 LRU；`imageCache` 以 mtime 或 tree revision 作 key。

---

# P2 — 低 / 建议

16. `src/git/diff-rows.ts:183-193`：`itemOf` 每次跳转线性扫描全部行，大补丁下每次 F3 一帧卡顿；可只扫命中文件段。
17. `src/git/store.ts:137`：`focus` 只 `refreshStatus` 不 `fetchDiff`，外部 `git add` 让 `reconcileSelection` 改了 mode 后，右侧补丁仍是旧 mode 的内容，直到下一个轮询。
18. `bridge/git/exec.ts:80-90`：超时只 `child.kill()` 直接子进程，git 派生的 `git-remote-https`/`ssh` 会留在后台继续跑（Windows 更明显），可能长时间占用凭据与连接。
19. `src/git/history.tsx:129-136`：`End` 只跳到"已加载的最后一页"，历史未分页完时与直觉不符。
20. `src/git/lanes.ts:26-32` + `lane-graph.ts:28-30`：`reserveColumns` 随窗口增长，后续页引入新 lane 时 `svg` 宽度变化，行文字整列轻微位移（lane 的 x 坐标不变，只有容器宽变）。
21. `src/git/diff-rows.ts:167-171`：零宽匹配（如 `^\s*`）会让该行后续命中全部丢失（`match[0] !== ""` 直接跳出循环）；跳过零宽后应 `lastIndex += 1` 继续。
22. `bridge/server.ts:74-81`：`checkToken` 用 `URLSearchParams` 取 token，token 会进入日志/Referer；建议优先读 header。
23. `src/file-tree.tsx:236-255`：目录关掉后 `cached` 与 `listing` 保留（注释说明是有意的），但 `Collapse` 关闭时子项仍会被渲染并逐个调用 `treeStatus.mark`，大目录下折叠的分支仍有遍历成本。

---

# 已核对、确认无问题的部分

以下高风险点专门核对过，未发现问题，记录以免重复排查：

- `bridge/git/exec.ts`：`GIT_TERMINAL_PROMPT=0`、stdin 立即 EOF、`GIT_EDITOR=true`、`GIT_OPTIONAL_LOCKS=0`、1 MB 输出上限、本地 30s / 网络 120s 超时齐全，不会因凭据或编辑器提示挂死。
- `bridge/git/patch.ts` / `diff.ts`：截断补丁不会被按块应用（`diff.ts:134` 直接拒绝并给出"diff 过长，无法按块应用"），untracked 的合成 diff 与 `--unified=200000` 归一路径正确。
- `bridge/git/status.ts`：`--porcelain=v2 -z` 解析对含空格/前导空格的路径能正确还原（`slice(n).join(" ")`），rename 的 `index += 1` 正确消耗两段记录，7 种冲突码映射正确。
- `bridge/git/write.ts:13-25`：按仓库根串行化（`previous.then(task, task)` + 尾部清理）正确；unborn HEAD 的 unstage 退化路径正确。
- `src/git/api.ts`：`parseResult` 对每个字段做类型守卫，wire 边界的严格校验到位；`parseDraftFrame` 的 SSE 多行 `data:` 拼合与注释/心跳处理正确。
- `src/markdown.ts`：HTML profile + `target/rel` hook + `isSupported` 兜底，`dangerouslySetInnerHTML` 前的清洗链路完整；`marked` 的 `breaks: false` 覆盖生效；`hljs` 输出为转义后的 HTML。
- `prompt` 使用 30s 默认超时是安全的：`packages/coding-agent/docs/rpc-commands.md:9` 明确响应在"接受、排队或处理后"立即发出，不会等到回合结束。
- Escape 分层整体成立：capture 先于 bubble，`app.tsx` 的 `defaultPrevented` 守卫方向正确，`git/git-view.tsx` 的 `data-esc` 分级（confirm → selection → close）也正确；只有第 6 条列出的三处例外。
- `src/rpc-connection.ts`：pending 命令在 `onclose` 时全部 settle、超时与长任务超时区分、`bridge_error` 兜底，均不会让调用方永久挂起。
- `src/git/diff-view.tsx` 的 `LINE_HEIGHT=22` 与 `style.css` 的 `--gv-row-h:22px`、`.gv-commit` 40px 与 `ROW_HEIGHT=40` 一致；`syncHalf` 左右半栏滚动镜像与 `syncVisible` 粘性文件头逻辑正确。

---

# 修复建议顺序

1. **第 1 条**：token 覆盖全部 API（功能整体失效，且失败是静默的）。
2. **第 2 条**：index 侧丢弃语义（不可恢复的数据丢失、删除文件）。
3. **第 3 条**：cwd 变化时重置文件树（静默显示错误内容）。
4. **第 5 条 / 第 4 条**：写操作反馈与状态刷新竞态（短时间内用户看到的状态与实际不符）。
5. **第 6 条 / 第 7 条**：Escape 误伤、行与补丁不对应（交互层面高频踩到）。
6. 其余 P1、P2 可随后成批处理。

---

本报告由代码审计得出，结论均可通过文中给出的命令或操作路径复现。