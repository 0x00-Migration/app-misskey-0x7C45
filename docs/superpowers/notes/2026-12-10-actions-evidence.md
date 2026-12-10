# 「总管能操作」：应用动作（`acde.config.jsonc` `actions`）的证据

2026-12-10。acdev 1.2.3-ces.7。三处验证：

| 验证 | 怎么做的 | 结果 |
|---|---|---|
| 单元测试 | `bun test`（`test/actions.test.ts`）：参数校验、每个动作调用的 Misskey API 与答案、错误码映射、`react_to_note` 不让 Misskey 插重复的回应、`acde.config.jsonc` 的声明与页面实现一致（名字、schema、注记） | 见 README「总管」 |
| 端到端 | `e2e/actions.e2e.ts`，随 `scripts/quality-check.sh` 在同一份数据上连跑两遍，每遍后扫后端日志（含 PostgreSQL `ERROR:`）和页面错误 | 见文末「质量检查」 |
| Dopame OS 虚拟机 | 下面这一节 | 下面这一节 |

## Dopame OS 虚拟机（`acdev vm`，镜像 dopameos-20261209，`--session vm`）

`acdev build` → `acdev push --session vm` → 关掉 Misskey 窗口再 `acdev open misskey`。窗口里登录的是 `@agent`（普通账号，不是管理员）；
`@agent`、`@helper` 两个账号是前一轮在这台虚拟机里建的，这一轮沿用（前一轮的记录说，管理员密码没有留下，邀请码是直接写进虚拟机里的
数据库的；journal 里 17:14 那三条 PostgreSQL `ERROR:`（`column "key" does not exist` 等）就是那时手工查库留下的，不是应用发出的）。

每个动作都用 `acdev action misskey <动作> '<json>' --session vm` 调（经会话管理器、由系统代理批，和别的代理一样）。每次调用的答案、
审计号、系统代理的决定都在 `actions-evidence/guest-actions.json`（32 次调用；`no_action` 那次在系统代理之前就被拒，没有审计记录）。

| 动作 | 结果（虚拟机里） | 系统代理 |
|---|---|---|
| `get_me` | `@agent`、`isAdmin: false`、各计数 | 规则 33，自动放行 |
| `post_note` | 公开帖、带 CW 的仅关注者帖都发出；窗口**没刷新**（`performance.timeOrigin` 不变）就出现在首页时间线（`shot-1-posted.png`，CW 帖显示 CW 和「查看更多」、锁形图标） | 规则 33 |
| `get_timeline` | home 由新到旧列出刚发的两帖；local 也有 | 规则 33 |
| `search_notes` | 这台实例「Can search notes」没开 → `unavailable`（附 Misskey 原话 `UNAVAILABLE`） | 规则 33 |
| `get_notifications` | 列出 `follow`、`reaction`（是谁：`@helper`）等 | 规则 33 |
| `search_users` | `help` → `@helper` | 规则 33 |
| `follow_user` | 关注 `@helper` → `changed: true`；对已关注的 `admin` → `changed: false` | 规则 33 |
| `unfollow_user` | **要人确认**：系统确认页盖满屏幕（`shot-2-confirm.png`：app misskey、action unfollow_user、risk_kind destructive）。点「拒绝」→ 答案 `denied`（"the person said no"），`get_me` 的 `followingCount` 仍是 2；再调一次点「允许」→ 取关完成，`followingCount` 变 1；没关注时再取关 → `changed: false`。之后用 `follow_user` 关注回去 | 规则 34，`click`（`waiting_human`，人答了才执行）；journal：`unfollow-journal.txt` |
| `react_to_note` | 👍 加上、`🎉` 换掉 👍、再 `🎉` → `already_reacted`、`❤️` 换掉、再 `❤`（同一个，去掉变体选择符）→ `already_reacted`、不存在的帖 → `not_found`。窗口里那条帖最后只挂着一个 ❤ 1（`shot-3-reaction.png`），没刷新 | 规则 33 |
| 参数错 | `post_note {"text":"   "}`、`get_timeline {"limit":500}` → `bad_request`（运行时不按 schema 拦，页面自己校验） | 规则 33 |
| 未知动作 | `no_action`，没到页面 | — |
| 没人登录 | 页面本地存储里的 `account` 暂时拿掉 → `get_me` 答 `not_signed_in`；放回去后照常 | 规则 33 |
| 没有窗口时 | 关掉 Misskey 窗口后调 `get_me`：应用被拉起（开了一个窗口），13.3 秒后答出 `@agent`（大部分时间是后端冷启动，这次 Misskey 启动 8 秒，虚拟机里还有别的应用在跑） | 规则 33 |

**系统代理怎么批**（`acdev explain`，`explain-get_me.txt`、`explain-unfollow-denied.txt`、`explain-unfollow-allowed.txt`）：

- 不是 `destructive` 的动作：`risk_kind: risky` → 规则 33 `{"op":"app.operate","when":{"risk_kind":"risky"},"decide":"auto","reason":"an operation the app declares, kept in the audit without asking"}`，留档、不问人，答案带 `untrusted: true`。
- 标了 `readOnly: true` 的读取类动作也是 `risky`，不是 `read_only`（规则 32 没命中）：acdev 的配置 schema 写明 `readOnly` 只对系统包里的应用算数（"counts only for apps in the system package"）。注记照实写着，但不降低第三方包的审批等级。
- `unfollow_user`（`destructive: true`）：`risk_kind: destructive` → 规则 34 `decide: click`，人在系统确认页上点了才执行。

**这一轮改的问题：** 第一次在虚拟机里调 `react_to_note` 同一个回应两次时，journal 里出现一条 PostgreSQL
`ERROR: duplicate key value violates unique constraint "IDX_ad0c221b25672daf2df320a817"`：原来的实现直接调 `notes/reactions/create`，
Misskey 先插入、撞唯一键后才报 `ALREADY_REACTED`（换一个回应时也一样先撞一次）。Misskey 自己的客户端不这么做。现在
`react_to_note` 先用 `notes/show` 看本账号的 `myReaction`：相同（按 Misskey 存的形式比：`❤️` = `❤`，`:name:` = `:name@.:`）就直接答
`already_reacted`，不同就先 `notes/reactions/delete` 再加。推到虚拟机后把上表 `react_to_note` 的六种情况再调一遍，journal 里 misskey 的行
（18:03 之后）没有 `unhandled` / `uncaught` / `Error:` / PostgreSQL `ERROR:`，页面也没有错误（`acdev console --level errors`）。

**界面（按角色和名字）：** 补丁 `0019` 在虚拟机里看过：网盘 → 菜单「新建文件夹」打开的对话框，输入框是 `textbox "新建文件夹"`
（对话框的标题），之前没有名字。

## 质量检查

见 README「核心功能怎么验」和 `quality-evidence.md`；这一轮的结果补在下面。
