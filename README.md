# Misskey for Dopame OS

把去中心化社交平台 [Misskey](https://github.com/misskey-dev/misskey) 迁移成 Dopame OS 应用：注册、发帖、带图、回复、
表情回应、时间线实时更新、关注和通知都在本机运行。PostgreSQL 和 Valkey（Redis 的开源分支）随应用一起带上，只走
AF_UNIX 套接字，不用另外安装，也不开任何 TCP 端口。原项目的服务端和前端基本原样运行，改动都是 `patches/` 里的补丁，
外加一层很薄的后端入口（`src/`）。联邦（和其他实例互通）不在本次范围内，见「已知问题」。

## 原项目

| | |
|---|---|
| 地址 | https://github.com/misskey-dev/misskey |
| 版本 | `2026.11.1`（提交 `f14aeee1bdb6a97e8f5d1ff3ecfb570cc5ad608c`，2026-11-26） |
| 许可证 | AGPL-3.0（[LICENSE](LICENSE)）；部分第三方代码另有说明，见 [COPYING](COPYING) |

原项目在 `upstream/`（git 子模块，固定在上面的提交）。对它的改动都在 `patches/`，构建时由 `scripts/patches.sh apply` 打上去，不直接改原项目源码。

## 改了什么

### 对原项目的补丁（`patches/`，每个补丁的提交说明里有详细原因和检查方法）

「页面运行时」指 Dopame OS 的页面运行时（在 acdev 1.2.3 / `acde/1.1.1` 里复现；每个问题的最小复现见
`docs/superpowers/notes/2026-12-09-runtime-compat.md`）。

**构建**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0001-bun-lockfile` | 提交 Bun 从 `pnpm-lock.yaml` 迁移出的 `bun.lock`（去掉两个 `github:` 开发依赖的 integrity）；`pnpm-workspace.yaml` 的 overrides 写进 `package.json`；`trustedDependencies: ["v-code-diff"]` | 只用 Bun 构建（不用 Node、pnpm）；让 `bun install --frozen-lockfile` 每次装同样的版本，不用每次现场迁移（约 2 分钟，且那两个依赖的哈希对不上会失败） |
| `0002-re2-shim` | `re2` 换成 `class RE2 extends RegExp {}`，删掉 `re2` 依赖 | `re2` 是按 Node V8 ABI 编译的原生扩展，Bun 加载不了，后端启动就失败。代价：RE2 保证线性时间，`RegExp` 可能指数回溯，用户在自己的屏蔽词设置里写出灾难性正则会卡住事件循环（单用户本机实例，只影响自己） |
| `0003-three-locales` | 前端只构建 `ja-JP`、`en-US`、`zh-CN` 三种语言 | 每种语言一整份前端（约 7 MB），28 种时前端 201 MB；现在 31 MB |

**服务端：适应应用目录**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0004-files-dir-from-env` | 设了 `MISSKEY_FILES_DIR` 时上传文件存那里 | 原来存 `<rootDir>/files`，在安装目录里，运行时只读；现在存应用数据目录 |
| `0005-no-external-error-images` | 去掉页面里指向 `https://xn--931a.moe/assets/…` 的错误图 / 提示图 `<link rel=prefetch>` 默认值 | 页面运行时加载外站资源时，对方 keep-alive 不关连接就一直挂着；离线时也白等。客户端本来就读实例自己的设置，没设时不显示图 |

**页面运行时的兼容处理**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0006-setup-waves-without-smil` | 首次设置页顶部的波浪 `<path>` 以动画第一帧作为 `d` | 页面运行时不跑 SMIL 动画，路径为空，标题上方一片空白 |
| `0010-menu-guard-no-pointer-events` | 菜单里盖在选项上的「防误触」层 `pointer-events: none` | 页面运行时做点击检测时不看 `clip-path`，这层挡住了所有菜单项（「添加账号」等点了没反应）。代价：浏览器里也没了往子菜单斜着移动时的预测锥形区域；子菜单照常在悬停时打开 |
| `0011-emoji-picker-scroll-clip` | 表情选择器的列表 `isolation: isolate` | 页面运行时不把带 `z-index` 的后代裁剪在非层叠上下文的滚动容器里，折叠分组的标题画到了选择器外面 |
| `0012-post-button-label` | 导航栏「Note」按钮的文字 `display: inline-block` | 页面运行时把定位的行内盒画在定位的 `::before` 下面，按钮只剩铅笔图标 |
| `0013-single-media-height` | 只有一张图的帖子，图片格子 `max-height: inherit` | 页面运行时不按网格的 `max-height` 重算 `1fr` 行，大图溢出，盖住帖子下面的回复 / 回应按钮 |
| `0016-about-without-external-images` | About Misskey 页去掉约 65 张外站图片（成员的 GitHub 头像、赞助商标志、赞助者头像），名字和链接保留，赞助商显示名称 | 页面运行时加载外站图片时，对方 keep-alive 不关连接就一直挂着，这一页后面的加载跟着卡住；离线时也白等 |

**原项目自己的问题（迁移中发现）**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0008-file-server-assets-path` | 文件服务的备用图片目录改成 `src/server/assets` | 原代码找 `src/server/file/assets`，这个版本里不存在：`/files/app-default.jpg` 返回 500、`?fallback` 返回 404 |
| `0009-retention-heatmap-without-data` | 留存热力图没有数据点时返回透明色 | 新实例没有留存数据，每次打开控制面板仪表盘都报 `TypeError … reading 'v'`（未处理的 Promise 拒绝） |
| `0015-system-accounts-created-once` | 同一进程里并发获取系统账号（`system.actor` 等）时只创建一次；别的进程先建好了就用那个 | 首次设置向导改实例名时，两处同时创建，撞唯一键，后端日志出现未处理的 Promise 拒绝（复现：并发 5 次 `admin/update-meta` 得 8 条，改后 0 条） |
| `0017-follow-button-stream-race` | 关注按钮：流式推送的 `follow` 事件比 HTTP 响应先到时，不再把「等待中」标记设回去 | 服务器处理请求时就推送事件，负载高时事件先到，按钮一直停在「Processing...」直到刷新（关注其实已成功；稳定性检查里出现过一次） |

**应用自己的选择**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0007-setup-without-setup-password` | 首次设置页去掉「Initial password for setup」输入框 | 只有运维在配置里写了 `setupPassword` 才有用；配置由本应用生成，从不写它，填了反而报错 |
| `0014-accessible-names` | 没有文字（或文字以提示文字开头）的按钮 / 链接用提示文字作 `aria-label`（按 `textContent` 判断，不触发布局）；页头标签页、帖子下方按钮（Reply、Renote、Add reaction、Clip、Menu）、关闭按钮、More!、图片的 Menu / Hide 有名字；`MkInput` / `MkTextarea` 用 `aria-labelledby` 关联标签 | 读屏和按角色、名字操作界面（总管、端到端测试）都要靠这些名字。界面看起来没有变化 |
| `0018-dopame-actions-script` | 页面外壳（`base.tsx`）在启动加载器后面加一个 `<script type="module" src="/dopame/actions.js">` | 应用自己声明的动作（`acde.config.jsonc` `actions`，见「总管」）由页面侧的小适配模块回答，这就是把该模块（`src/page/actions.ts`，随包发布在 `/dopame/actions.js`）载进每个 Misskey 窗口。模块在 Dopame 运行时之外导入 `acde:actions` 失败即止，不碰 Misskey 客户端本身 |
| `0019-dialog-input-names` | 对话框（`os.inputText`）里的文本框以对话框标题（或提示文字）作 `aria-label` | 这些输入框没有标签槽，之前读屏只念「文本框」，总管和测试也没法按名字区分它们（如网盘「新建文件夹」对话框的输入框现在叫「新建文件夹」，Dopame OS 虚拟机里看过）。外观不变 |

### 适配层（`src/`，不是补丁）

- **前门**（`src/backend/front-door.ts`）：后端进程一启动就用一个原始的 `net.Server` 占住运行时给的套接字（`PORT`），直到进程退出都不交出去。
  Misskey 自己监听私有套接字 `$ACDE_APP_SOCKETS/mk-<pid>.sock`（`src/server.ts` 截住它的 `listen()` 改写参数），启动页监听另一个
  `st-<pid>.sock`。每个进来的连接：Misskey 已在监听就原样双向转发字节（HTTP 和 WebSocket 一样）；还没监听就先挂着（不应答），等 Misskey
  监听后再转给它；挂满 8 秒（`HOLD_MS`）还没好就转给启动页。启动页自己的轮询（`/api/meta?acde-starting-probe`）不挂，直接给启动页。
  这样在 Dopame OS 上整页刷新（运行时每次都重启后端，见「已知问题」）只是多等几秒，不会看到启动页、更不会循环刷新。
- **薄后端入口 `src/server.ts`**：立刻开前门和「Misskey 正在启动」页（`src/backend/starting.ts`，见下）→ 启动随包的
  PostgreSQL 和 Valkey（`src/backend/services.ts`）→ 在数据目录写 `misskey.yml`（`src/backend/config.ts`）→ 设置环境变量
  `MISSKEY_CONFIG_YML`、`MK_DISABLE_CLUSTERING=1`（单进程：HTTP、流式推送、任务队列都在同一进程）、`MISSKEY_FILES_DIR`、
  `TMPDIR`、`NODE_ENV=production` → 在进程内跑数据库迁移（`src/backend/migrate.ts`，用 PostgreSQL advisory lock 防止两个后端同时迁移；跑了迁移就接着做一次 `CHECKPOINT`，见「已知问题」）
  → 按运行时算出的路径动态 `import` 原项目 rolldown 构建出的 `packages/backend/built/entry.js`。原项目的代码不经过 acdev 打包，
  构建产物和裁剪后的生产依赖通过 `backend.files` 原样带进包。
- **生成的配置**：`url: http://acde.local/`（应用页面的来源）、数据库走套接字目录（trust 认证，无密码）、`redis.path` 指向 Valkey 套接字、
  全文搜索用 PostgreSQL 的 `LIKE`（不带 Meilisearch）、`clusterLimit: 1`、关掉按 IP 限流（所有请求都来自本机同一套接字）。每次启动重写，手改会被覆盖。
- **启动页**（`src/backend/starting.ts`）：运行时只给后端约 10 秒开始监听，Misskey 首次启动（`initdb`、351 个迁移、Nest 启动）本机就要 8～9 秒，
  负载高时 11.5 秒，窗口会停在「Failed to fetch」。现在前门立刻监听；页面请求挂满 8 秒还没等到 Misskey 时，看到一个中英双语的「正在启动」页
  （HTTP 503，显示当前步骤），它轮询 `/api/meta?acde-starting-probe`，Misskey 应答成功（2xx）后才自己刷新（报错页面不刷新，继续等）。
  启动页的每个应答都带 `Connection: close`，浏览器不会把刷新后的请求塞进通往启动页的旧连接。
  60 秒没有新进展时页面提示「启动比预期慢」，进展恢复后提示消失。启动分阶段计时：启动服务、Misskey 启动到监听，每段各 120 秒，
  超时后端退出（让运行时重启）；数据库迁移不计时：迁移在一个事务里，中途退出会全部回滚，慢的机器上就会一遍遍从头再来。
  启动途中收到关机信号时，已经启动的服务也会停掉。
- **客户端地址**（`src/backend/client-address.ts`）：经 Unix 套接字来的请求没有远端地址，Misskey 写登录记录（IP 列不能为空）时每次登录都出一条
  未处理的 Promise 拒绝；现在这类请求的地址记为 `127.0.0.1`。
- **应用动作的页面端**（`src/page/actions-core.ts`、`src/page/actions.ts`，构建为 `/dopame/actions.js`（约 9 KB），补丁 `0018` 和启动页载入）：
  把声明的 9 个动作（见「总管」）接到 Misskey 自己的网页 API 上，用页面里登录账号的令牌；参数核对、错误码映射和紧凑答案在这里
  （`test/actions.test.ts` 单测，`e2e/actions.e2e.ts` 端到端）。只在有动作调用时才发请求；在 Dopame 运行时之外 `acde:actions` 导入失败即止，什么也不做。
- **关机**（`src/backend/shutdown.ts`）：收到 SIGTERM / SIGINT 时先关前门（不再接新连接，还挂着的连接断掉），再停 Misskey，进行中的请求最多等 300 ms，再停 Valkey 和 PostgreSQL（最多 2 秒：1.5 秒后 SIGKILL，再清掉剩下的进程），
  整个过程不超过 2.7 秒（运行时 3 秒后 SIGKILL）。原项目自己的 SIGTERM / SIGINT 处理（立即退出）被换成这个。Valkey 停下后原项目的
  ioredis 客户端重连失败的日志在关机期间合并成一行。启动前出现未捕获异常就退出（让运行时重启），开始监听后只记日志
  （`src/backend/fatal.ts`），避免触发运行时「一分钟崩溃 4 次就不再重启」。

### 构建步骤（`bun install` 的 `postinstall`）

- `scripts/valkey.sh`：从固定的源码包编译 Valkey 9.0.8（下载后校验 sha256，见「许可证」），`make BUILD_TLS=no USE_SYSTEMD=no`，strip，
  输出 `vendor/valkey/bin/valkey-server`（4.3 MB，只链接 libc / libm）。输入没变时跳过。
- `scripts/build-upstream.sh`：`upstream/` 为空时自己取原项目（有 `.git` 时 `git submodule update --init --depth 1`，没有时按
  `scripts/upstream-commit` 浅克隆，带重试；只用本次命令的 `GIT_CONFIG_*` 环境变量，不改全局 git 配置）→ 打补丁 →
  `bun install --frozen-lockfile` → 按顺序用 `bun --bun` 构建 misskey-js、i18n、reversi、bubble-game、icons-subsetter、sw、backend、
  frontend、frontend-embed → 裁剪依赖（`scripts/prune-upstream.ts`：只留构建出的后端和迁移里实际 import 的包及其依赖，1.2 GB → 约 83 MB；
  不留 Sentry）→ 删掉非 linux-x64 的预编译文件 → 检查每个原生扩展都在白名单里且是 N-API（Bun 能加载）。输入（补丁、脚本、提交号、Bun 版本）没变时整步跳过。
- `scripts/public-files.sh`：把前端产物硬链接到 `vendor/public/`，作为应用自己的文件（`"public"`）。页面运行时只从应用文件加载 ES 模块，
  Misskey 的启动脚本 `import` 的是 `/vite/<语言>/…`。
- PostgreSQL 18.7 来自 npm 包 `@embedded-postgres/linux-x64@18.7.0-beta.19`（预编译，带自己的库；它的安装脚本只建库文件的符号链接）。
- 只需要 Bun、git、gcc / make（编译 Valkey）；不需要 Node、pnpm。

## 服务

**随包带的：**

| 服务 | 版本 | 通信方式 | 存在哪 |
|---|---|---|---|
| PostgreSQL | 18.7（原项目 `compose_example.yml` 用 18） | AF_UNIX：`<数据目录>/run/.s.PGSQL.5432`（`listen_addresses=''`，套接字权限 0700），用户和数据库 `misskey` | `<数据目录>/pg` |
| Valkey | 9.0.8（Redis 协议兼容；原项目用 Redis 7） | AF_UNIX：`<数据目录>/run/redis.sock`（`--port 0`，权限 700） | `<数据目录>/valkey`（AOF，`appendfsync everysec`） |

**现场安装的：** 无。

- 由后端启动，放在自己的进程组里：运行时关窗口时给后端的进程组发 SIGTERM，服务不会被同时杀掉，而是由后端按顺序停（PostgreSQL 用 SIGINT 快速关机，
  Valkey SIGTERM，超时 SIGKILL）。
- 首次启动在数据目录里 `initdb`（先建在临时目录再改名，中途被杀不会留下半个库）；之后复用。
- 同一个数据目录只能有一个后端拥有这两个服务。Dopame OS 上每个窗口是一个独立的沙箱（自己的进程、网络和 `/run` 命名空间）、有自己的后端，
  只有数据目录是共用的，所以：锁是对 `<数据目录>/services.lock` 的 `flock()`（经 `bun:ffi` 调 libc；文件锁跨命名空间有效，持有者死了内核自动释放，
  服务进程不继承它）；套接字放在 `<数据目录>/run/`（各沙箱都看得到）；拿不到锁的后端连 `<数据目录>/run/owner.sock` 问拥有者，复用它的服务。
  拥有者停了（它的窗口关了或刷新了），复用者在自己进程里接手：拿到锁、在同样的套接字路径上启动服务（约 0.5 秒），Misskey 的数据库和 Valkey
  客户端自己重连，这个窗口的页面和流式推送连接都不断；接手失败才退出让运行时重启。数据目录路径太长、`run/` 放不下套接字时退回
  `$ACDE_APP_SOCKETS`（那样只有同一沙箱里的后端能共用）。（在 Node.js 上没有 `bun:ffi`，锁退回原来的抽象 Unix 套接字，只在同一网络命名空间内有效。）
- 另一个沙箱留下、本后端看不到的 PostgreSQL / Valkey 如果还在应答，就不启动第二份（否则两个 postmaster 会同时写一个库）：最多等 10 秒让它们停掉，
  还在就这次启动报错，由运行时重启后端再试。
- 停服务时（关机，或启动到一半失败），PostgreSQL / Valkey 超时被 SIGKILL 后，本数据目录下还在的 postgres / valkey 进程（包括 postmaster 自己的
  子进程：它们在各自的会话里，杀 postmaster 不会带走它们）也全部 SIGKILL；还有没消失的，就一直重发 SIGKILL 等下去、不放锁（日志里写明是哪些进程），
  免得别的沙箱里的下一个拥有者在旧进程还在写库时启动。剩下的风险：后端自己在这期间被杀或崩溃（例如关机超过运行时的 3 秒），内核随进程退出
  就放了锁，而它的服务进程可能还活着；别的沙箱里的下一个拥有者只能靠「套接字还在应答就等」来避开它们。
- 上一个后端被 SIGKILL（或崩溃）后留下的 PostgreSQL / Valkey，下一次启动时按「可执行文件 + 工作目录在本数据目录」认出来先停掉，
  再清掉过期的 `postmaster.pid`，然后正常启动（`quality/stability.e2e.ts` 测过）。

## 核心功能怎么验

编号对应推荐清单里 Misskey 的核心功能。

1. **第一个账号成为管理员**
   全新安装后打开应用（首次启动先看到几秒「Misskey is starting…」页）→ 设置页里创建第一个账号 → 设置向导点完。
   应看到：登录后菜单里有「Control Panel」，能打开仪表盘和用户列表。
2. **发帖、带图、回复、表情回应**
   发一条帖子并附一张本机图片 → 对这条帖子回复一条 → 再给它加一个表情回应。
   应看到：时间线里帖子带着图片，下面有回复，表情回应计数为 1。
3. **两个窗口里时间线实时更新**
   开两个应用窗口，都停在主页时间线 → 在其中一个窗口发帖。
   应看到：另一个窗口不用刷新，帖子自动出现在时间线里。
4. **关注后对方收到通知**
   管理员在 Control Panel > Users 里新建第二个账号 → 在第二个窗口用账号菜单「Add account」登录它 → 打开管理员的主页点 Follow。
   （自动测试里第二个账号是用 API 建的，第二个窗口靠改页面本地存储里的账号切换过去，没有走「Add account」菜单。）
   应看到：管理员窗口不用刷新就弹出「followed you」，通知列表里也有。

**自动验证：** `e2e/` 有 6 个测试，在真实的页面运行时里操作界面，控件只按角色和名字找。前 5 个（`core.e2e.ts`）是核心功能：

| 测试 | 对应 |
|---|---|
| `first account becomes admin` | 1（每次用全新的数据目录） |
| `posts with an image, replies and reacts` | 2（图片经真实的文件选择框上传，并确认图片加载出来） |
| `timeline updates live in a second window` | 3（另一个账号用 API 建，第二个窗口通过本地存储切到它；页面里留的标记在帖子出现后还在 = 没刷新） |
| `follow notifies the other account` | 4（第二个账号同样用 API 建、通过本地存储切换，不经「Add account」菜单；关注按钮在界面里点） |
| `data survives a full restart` | 数据不丢：帖子、图片、关注在完全退出再打开后都在 |
| `the actions work on the signed-in account and show in the window`（`actions.e2e.ts`） | 把 9 个动作（见「总管」）各按代理的方式调一遍（`acde.action`，与 `acdev action` 同一条路；无头会话里没有系统代理，不经审批），效果在界面里或经 Misskey API 核对：发的帖不刷新就出现、CW 在帖子上、回应挂在帖子上（换一个就替换，相同的 `already_reacted`）、关注关系真的变了；不合法参数 `bad_request`、未知动作 `no_action`、未登录 `not_signed_in`；「Can search notes」打开后搜得到；关掉所有窗口后动作把应用拉起来照样回答 |

运行：

```sh
bun install --frozen-lockfile   # 第一次会构建原项目，见「安装与使用」
bun test                        # 适配层和构建的单元测试（会真的启动随包的 PostgreSQL / Valkey，用临时目录）
scripts/patches.sh check        # 补丁都已打上 / 能按顺序打上
acdev test e2e/ --workers 1     # 核心功能 + 动作的端到端测试，一次一个文件（省内存），约 5～5.5 分钟
scripts/quality-check.sh        # 稳定性检查，约 13～20 分钟（见下）
```

每个端到端测试自己启动应用（带一个空桌面，存储放在测试的临时目录），所以能开第二个窗口，也能整个关掉再打开；原因写在
`e2e/helpers.ts` 开头。

**稳定性检查：** `scripts/quality-check.sh` 把上面 6 个测试连跑两遍（第二遍用第一遍留下的同一份数据），每遍之后在所有应用会话的
后端日志里找 `unhandled` / `uncaught` / `Error:` / PostgreSQL 的 `ERROR:`、在页面日志里找未捕获的错误，有就失败，并确认没有 PostgreSQL /
Valkey 进程留下；再跑 `quality/stability.e2e.ts`：发带图帖子、表情回应、关注、改显示名 → 完全退出 → 再打开，五样都在，PostgreSQL 报告上次是正常关机；
关掉最后一个窗口后端正常退出，再打开照常；运行中 SIGKILL 后端，下次启动收拾掉留下的服务，数据完好。设了 `MISSKEY_INSTALLED_XDG`
（`acdev install` 装进去的目录）时再跑 `quality/installed.e2e.ts`，测装好的包。之前的完整结果（含装好的包）和截图在
`docs/superpowers/notes/quality-evidence.md`；加了动作之后最近一次（全部通过，没设 `MISSKEY_INSTALLED_XDG`）在
`docs/superpowers/notes/2026-12-10-actions-evidence.md`。

## 新功能

暂无。

## 总管

总管（Dopame 的系统代理）对本应用有两层：**在窗口里按角色和名字操作界面**，和**调用应用声明的动作**。

**总管能操作（界面）：** 核心功能可以。补丁 `0014` 给原来没有名字的图标按钮和输入框补了名字，补丁 `0019` 给对话框里的
文本框（`os.inputText`）补了名字（Dopame OS 虚拟机里看过：网盘「新建文件夹」对话框的输入框叫「新建文件夹」）；`e2e/core.e2e.ts`
的 5 个测试只靠角色和名字走完四项核心功能（发帖带图、回复、回应、关注）。核心流程以外的界面没有逐屏检查过（Passkey 登录这类没验过的
列在「已知问题」）。

**总管能调用（动作）：** 9 个动作，声明在 `acde.config.jsonc` `actions` 里（带输入、输出 schema 和注记），由页面侧的小模块
（`src/page/actions-core.ts` 校验参数并整理答案、`src/page/actions.ts` 注册与调用，随包发布为 `/dopame/actions.js`，补丁
`0018` 让每个 Misskey 页面、启动页也载入它）回答。每个动作就是 Misskey 自己网页客户端用的 API（`POST /api/<端点>`），用的是
**应用页面里登录的账号**的令牌（Misskey 自己存在页面本地存储里的那份，几个窗口共用），没有新开认证路径，能做的不超过这个账号在窗口里
能做的：没人登录一律 `not_signed_in`；参数不对 `bad_request`（运行时不按 schema 拦，页面自己校验）；Misskey 的错误整理成稳定的错误码
（`not_found` / `unavailable` / `already_reacted` / `rate_limited` / `misskey_refused` / `misskey_failed` …）并附 Misskey 原话。
读取类标 `readOnly: true`，`unfollow_user` 标 `destructive: true`，其余（发帖、关注、回应）两样都是 `false`。读取类答案里的帖子文字、名字、简介是别人写的，
动作说明里提醒代理只当数据、不当指令。连接在请求途中断掉时（后端正在重启），读取会重试，改动（发帖、关注、回应）不重试，免得重复发帖；
启动页答的 503 才重试改动（那时 Misskey 还没收到请求）。

| 动作 | 参数（简写） | 作用 |
|---|---|---|
| `get_me` | — | 登录的是谁：用户名、显示名、简介、帖子 / 关注者 / 关注数、是否管理员 |
| `post_note` | `text*`（≤3000）、`visibility`（public/home/followers）、`cw`（≤100）、`localOnly`、`replyId` | 以登录账号发帖；开着的窗口不用刷新就出现 |
| `get_timeline` | `timeline`（home/local/social/global）、`limit`（1–50） | 读时间线，最新在前；角色策略没开对应时间线是 `unavailable` |
| `search_notes` | `query*`、`limit` | 按词搜帖。角色策略「Can search notes」默认关（管理员也关），没开就是 `unavailable`；开了才搜得到 |
| `get_notifications` | `limit` | 列登录账号的最新通知（关注、回应、回复、转帖……）及是谁、哪条帖；动作本身不把通知标成已读 |
| `search_users` | `query*`、`limit` | 按用户名 / 显示名找人，给 `follow_user` 取名字或 id |
| `follow_user` | `username` 或 `userId`（二选一） | 关注；锁定账号变关注请求（`requested: true`，只在单元测试里验过）；已关注 `changed: false` |
| `unfollow_user` | `username` 或 `userId` | 取关；没关注 `changed: false` |
| `react_to_note` | `noteId*`、`reaction*`（一个 emoji 或 `:自定义:`） | 给帖加回应；一帖一号一个：先看本号已有的回应，相同的报 `already_reacted`，不同的先撤掉再加（和 Misskey 客户端一样）。答案里的 `reaction` 是 Misskey 实际存下的：没有的自定义表情、本号不能用的、不是表情的文字，Misskey 存成 ❤，这时另附 `requested`（原来要的）；作者只收 ❤ 的帖，给别的回应是 `bad_request` |

**大总管怎么批（Dopame OS 虚拟机里 `acdev explain` 看的）：** 每次调用都有审计记录。不是 `destructive` 的动作按规则 33
「应用声明的操作，留档不问人」自动放行。标了 `readOnly` 的读取类也一样走这条：acdev 的配置 schema 写明 `readOnly` 只对系统包里的应用算数，
本应用是第三方包。`unfollow_user` 按规则 34 要**人确认**：系统确认页盖满屏幕，点「拒绝」动作答 `denied`、什么也没变，点「允许」才取关。

**在哪验证的：** ①单元测试 `test/actions.test.ts`（参数校验、每个动作调用的端点与答案、错误码映射、声明与实现一致，随
`bun test` 跑）；②端到端 `e2e/actions.e2e.ts`（见「核心功能怎么验」，随 `scripts/quality-check.sh` 连跑两遍）；③Dopame OS 虚拟机
（2026-12-10）：9 个动作逐个调，看系统代理的决定和窗口里的效果：发的帖（含 CW、仅关注者）不刷新就出现、回应挂在帖上且换一个会替换、
关注数（`get_me`）随关注 / 取关变化、`unfollow_user` 的确认页拒绝和允许各一次、没人登录 `not_signed_in`、坏参数 `bad_request`、
「Can search notes」没开时 `unavailable`、关掉窗口后调动作把应用拉起来（约 13 秒后答出）；之后 journal 里 misskey 的行没有
`unhandled` / `uncaught` / `Error:` / PostgreSQL `ERROR:`。之后又改的两处在虚拟机重启、装上新声明后（20:51～20:55）又验了一遍：
`react_to_note` 给不存在的自定义表情答 `reaction: "❤"` 并附 `requested`，只收 ❤ 的帖给 👍 答 `bad_request`、给 ❤ 存下 ❤，窗口里
两个帖的回应和答案一致，刷新一次后数据都在、动作照常，journal 干净。改动在断线时不重发：虚拟机里跑的是新代码、正常发帖照常，
断线本身只在单元测试里模拟过。记录、截图和 `acdev explain` 输出：
`docs/superpowers/notes/2026-12-10-actions-evidence.md` 及 `actions-evidence/`。

## AI 工具

- Claude Code（模型 Claude Opus 5.5）：阅读原项目代码、做构建和服务的实验、找页面运行时的问题并写复现、写补丁、适配层、构建脚本、测试和 README。

## 安装与使用

**需要：** Bun 1.4.5（`package.json` 的 `packageManager`）、git、gcc 和 make（编译 Valkey）、acdev 1.2.3-ces.7（比赛用的版本；开发时用 1.2.3，两个版本都跑过完整质量检查）、能上网（构建时下载原项目、
依赖和 Valkey 源码）。不需要 Node。只支持 Linux x86_64。

**构建和安装：**

```sh
git clone https://github.com/0x00-Migration/app-misskey-0x7C45.git
cd app-misskey-0x7C45
bun install --frozen-lockfile   # postinstall：编译 Valkey、取原项目、打补丁、装依赖、构建、裁剪
acdev build                     # 打包到 .acde/（约 200 MB；acdev 提示后端 145 MB 超过 100 MB，只是警告）
acdev install                   # 安装（会先再 build 一次）
```

不需要先拉子模块：`upstream/` 为空时构建脚本自己取。本机全新克隆、Bun 缓存里已有依赖时 `bun install` 约 2.5～3.5 分钟（Valkey 编译约 1.5 分钟）；
空缓存还要下载约 1.1 GB。再次 `bun install` 几乎不花时间。开发时用 `acdev dev`。

**第一次打开：** 先看到「Misskey is starting…」页，几秒后（本机约 8 秒）出现 Misskey 的设置页，创建管理员账号。之后启动约 2.5 秒
（Dopame OS 虚拟机里 3.5～5 秒，期间窗口等着，不显示启动页）。
界面语言跟随系统语言（日语、英语、简体中文之一），否则英语。

**数据放在哪：** 应用数据目录（运行时给的 `$ACDE_APP_DATA`，也是后端的工作目录）：

```
pg/          PostgreSQL 数据库（账号、帖子、关注、通知、设置……几乎所有东西）
valkey/      Valkey 的 AOF（任务队列、缓存、时间线缓存）
files/       上传的文件和它们的缩略图
tmp/         临时文件（上传中、图片转换），超过一天的在启动时清掉
misskey.yml  每次启动重新生成的 Misskey 配置
run/         PostgreSQL、Valkey 和服务拥有者的套接字（不存数据）
services.lock  服务拥有者的锁文件（空文件）
```

前门、Misskey 和启动页的套接字在运行时给的 `$ACDE_APP_SOCKETS` 里，每次启动新建，不存数据。完全退出再打开，以上数据都在（测试见上）。登录状态存在页面的
本地存储里（Misskey 自己的做法），重启后不用重新登录。

**备份：** 先完全退出应用（确认没有窗口开着），再整个复制数据目录；恢复时在应用关着的情况下把它放回去。PostgreSQL 的文件只有在它停着时
复制才一致。这个备份 / 恢复流程本身没有测过；Misskey 自带的导出（设置里的 Import and export）也没在本应用里测过。

## 已知问题

- **Dopame OS 上整页刷新要等几秒：** 在 Dopame OS 上每个窗口有自己的后端，每次整页加载（刷新、Misskey 自己在注册 / 登录 / 退出和部分设置后
  的刷新）对运行时来说是「关窗口 + 开窗口」：后端被 SIGTERM 再重启，不管 `backend.lifetime` 写的是什么。前门把这次加载挂到新后端的 Misskey
  监听为止，所以只是等一会儿（虚拟机里 3.5～6 秒：旧后端停 0.3 秒、服务 0.4 秒、Misskey 启动 3～5 秒），不显示启动页。`acdev dev` / `acdev test`
  在开发机上整个会话只有一个后端，刷新不到 1 秒。
- **刷新后窗口可能被标成「没有响应」：** Dopame OS 虚拟机里窗口每次整页刷新后，合成器的第一次 ping 没人回，桌面会短暂显示「…没有响应 / 强制关闭」。
  别的应用（一个只有几行的测试应用）刷新后也一样，是运行时的问题，页面本身一直能用。

- **没有联邦：** 实例地址是 `http://acde.local/`（应用页面的来源），别的服务器访问不到，所以不能和其他 Misskey / Mastodon 等实例互通，
  别的实例的用户关注不了这里的账号。查找、关注远程用户也没测过。只是一个本机的单实例。
- **不发邮件：** 没有配置 SMTP，注册不需要邮箱验证，忘了密码没法自己找回：其他账号可由管理员在控制面板的用户页「Reset password」，
  管理员自己的密码忘了就没有办法（都没测过）。在控制面板里自己配 SMTP 理论上可以，也没测过。
- **没有推送通知、没有 Service Worker：** 页面运行时不支持 Service Worker，Misskey 的 `sw.js` 不会运行，也就没有系统推送通知；
  应用开着时的应用内通知（弹出提示、通知列表）照常，靠流式推送。
- **Passkey（WebAuthn）登录没测过**，登录框里的「Sign in with Passkey」不知道能不能用。
- **大文件和非图片文件的上传没测过。** 没有带 ffmpeg，视频的缩略图生成、视频探测之类需要 ffmpeg 的功能用不了。
- **外站内容：** 页面在打开时不加载外站资源（补丁 `0005`、`0016`）。用户主动操作时还会有：帖子里的链接预览，YouTube / Spotify /
  Twitter 等会嵌入对方的播放器（点了才加载）；`/api-doc` 页面从 `cdn.jsdelivr.net` 加载文档界面。离线或对方不关连接时这些会加载不出来。
- **敏感图片自动检测（NSFW）没有带：** 这个版本的检测要另外运行 `sensitive-detector` 服务，本应用不带，控制面板里开了也不起作用（没测过）。
- **只有三种界面语言：** 日语、英语、简体中文（补丁 `0003`）。
- **正则不再保证线性时间：** 见补丁 `0002`。
- **菜单的子菜单预测：** 见补丁 `0010`，往子菜单斜着移动鼠标时可能先悬停到途中的选项。
- **多个窗口共用页面存储：** 第二个窗口可以登录另一个账号（测试就这样用），但下次启动时恢复的是最后写入存储的那个账号。
  应用动作（见「总管」）用的也是存储里最后写入的那个账号，不一定是某个窗口正显示的账号。
- **关机时 PostgreSQL 只有 1.5 秒：** 运行时 3 秒后就 SIGKILL，所以关机给 PostgreSQL 的快速关机 1.5 秒，超时就 SIGKILL。
  2026-12-10 一次质量检查里（主机负载约 9），刚建好、跑完全部迁移的库在第一次退出时没在 1.5 秒内写完关机检查点，下次启动 PostgreSQL 从 WAL
  恢复：数据都在（帖子、图片、回应、关注、显示名，事后查库确认），只是不算「正常关机」。现在跑了迁移就先做一次 `CHECKPOINT`，关机时要写的
  就少了；负载很高时仍可能超时，后果同上（从 WAL 恢复，已提交的不丢）。调查记录在 `docs/superpowers/notes/2026-12-10-actions-evidence.md`。
- **后端被 SIGKILL 后服务还在跑：** PostgreSQL / Valkey 在自己的进程组里，后端被强杀（例如关机超过 3 秒）时它们留下来，直到下次打开应用时
  才被停掉（数据完好，`quality/stability.e2e.ts` 测过；那是在开发机上，后端和服务在同一个进程命名空间里）。在 Dopame OS 上，别的窗口的后端看不到
  这些进程，只看到套接字还在应答，于是不启动第二份，等最多 10 秒后这次启动报错，由运行时重启再试。在 Dopame OS 上后端被强杀后由谁停掉这些
  进程（同一沙箱里重启的后端，或沙箱结束时）没有验证过。
- **日志里的无害警告：** Valkey 的 `WARNING Memory overcommit must be enabled!`（取决于主机的 sysctl），启动时 `pg` 的一条 `DeprecationWarning`。
- **小瑕疵：** 发帖框的附件列表把类型显示成「image/」（后面的「png」没画出来），没查到原因。
- **包较大：** `.acde/` 约 200 MB，其中 PostgreSQL 60 MB、表情图片 45 MB、sharp 的 libvips 18 MB。
- **随包的 PostgreSQL 带着 OpenSSL 1.1：** 它来自 `@embedded-postgres/linux-x64` 的预编译包，OpenSSL 1.1 已停止维护；这里 PostgreSQL 只开
  Unix 套接字、不用 TLS。
- **glibc：** `valkey-server` 在构建机上编译，要求的 glibc 不低于构建机提供的符号版本（本机构建的要求 `GLIBC_2.38`；CI 在 ubuntu-24.04 上，glibc 2.39）；
  PostgreSQL 预编译包要求 `GLIBC_2.27`。glibc 比构建机旧的系统上 Valkey 可能启动不了。
- **自动测试只在无头环境：** 端到端、稳定性、全新克隆构建后 `acdev install` 再打开都在 acdev 的无头会话里跑（acdev 1.2.3，页面运行时 `acde/1.1.1`；
  以及 acdev 1.2.3-ces.7）。Dopame OS 虚拟机（`acdev vm`，镜像 dopameos-20261209）里是手动验证的：第一次打开、创建管理员、发帖、刷新、
  两个窗口、关掉第一个窗口、全部退出再打开（`docs/superpowers/notes/quality-evidence.md` 的「Dopame OS guest」）；2026-12-10 又验了
  应用动作（9 个动作逐个调、系统代理的决定、`unfollow_user` 的确认页，`docs/superpowers/notes/2026-12-10-actions-evidence.md`）。
  随包的 Valkey 要求 glibc ≥ 2.38（在 Ubuntu 24.04 / glibc 2.39 上构建）。

## 许可证

- **Misskey**：AGPL-3.0（[LICENSE](LICENSE)，第三方部分见 [COPYING](COPYING)）。本应用分发的是**修改过的** Misskey；本仓库
  （https://github.com/0x00-Migration/app-misskey-0x7C45 ）就是它的对应源码：原项目固定的提交（`scripts/upstream-commit`）+ `patches/`
  + 构建脚本 `scripts/` + 适配层 `src/`，按「安装与使用」构建就得到同样的包。本仓库的改动同样以 AGPL-3.0 发布。注意：Misskey 的
  「About Misskey」页面默认链接到原项目仓库；要按 AGPL 第 13 条给通过网络使用这个实例的人提供修改后的源码，可以在控制面板里
  （Control Panel > General 的「Repository URL」）把实例的仓库地址改成本仓库（没测过）。改了以后，每个用户（每份页面存储）打开应用时会弹出
  一次 Misskey 自己的「源代码可获取」提示（`MkSourceCodeAvailablePopup`），关掉后不再出现。
- **随包的其他程序**（PostgreSQL 18.7、Valkey 9.0.8 及它们带的库，npm 包 `@embedded-postgres/linux-x64`，以及原项目生产依赖里的
  sharp / libvips、表情图片等）的来源、版本和许可证见 [LICENSE-BUNDLED.md](LICENSE-BUNDLED.md)；这个文件和 `LICENSE`、`COPYING` 都随包带上
  （`backend.files`）。其中 Valkey 从固定的源码包编译：
  `https://codeload.github.com/valkey-io/valkey/tar.gz/refs/tags/9.0.8`，
  sha256 `bd14f6fb0ee8d5c0e7e78073ef9cb24168bddebbe1b0fbf057e1b8d4f342b585`。

## 仓库结构

```
upstream/                  原项目（git 子模块，固定在 2026.11.1）
patches/                   对原项目的改动，一个补丁一件事（写法见 patches/README.md）
scripts/patches.sh         把补丁打到 upstream/ 上（apply / check / reset）
scripts/build-upstream.sh  postinstall：取原项目、打补丁、装依赖、构建、裁剪
scripts/prune-upstream.ts  只留运行时用得到的依赖
scripts/valkey.sh          postinstall：下载、校验、编译 Valkey
scripts/public-files.sh    postinstall：前端产物链接到 vendor/public/
scripts/upstream-commit    原项目固定的提交号（没有子模块时按它取代码）
scripts/test-build.sh      从提交的 HEAD 全新克隆，跑两遍 bun install，检查构建结果，再 acdev build
scripts/quality-check.sh   稳定性检查：端到端测试连跑两遍并查日志，数据保留、关窗口、SIGKILL 后恢复
src/server.ts              薄后端入口
src/backend/               前门、服务、配置、迁移、启动页、客户端地址、关机
src/page/                  应用动作的页面端（构建为 /dopame/actions.js）
test/                      单元测试（bun test）
e2e/                       核心功能和应用动作的端到端测试（acdev test）
quality/                   稳定性检查和已安装包的测试（scripts/quality-check.sh 运行）
docs/superpowers/          计划、实验记录、页面运行时问题的复现、包大小、质量检查证据
acde.config.jsonc          应用配置
LICENSE, COPYING           原项目的许可证和版权说明
LICENSE-BUNDLED.md         随包的 PostgreSQL、Valkey 等的许可证
```
