# Misskey for Dopame OS

> **当前状态：搭框架。** 原项目已作为子模块固定在 2026.11.1，迁移工作还没开始，现在打出来的包只是一个占位页面。
> 下面「改了什么」「服务」各节写的是计划，标着「计划」的条目还没做；做完一条改一条，并对应到 `patches/` 里的补丁。

把去中心化社交平台 [Misskey](https://github.com/misskey-dev/misskey) 迁移成 Dopame OS 应用：发帖、时间线、关注、通知、
表情回应、文件和流式推送都在本机运行，PostgreSQL 和 Redis 随应用一起带上，不用另外安装。联邦（和其他实例互通）不在本次范围内。

## 原项目

| | |
|---|---|
| 地址 | https://github.com/misskey-dev/misskey |
| 版本 | `2026.11.1`（提交 `f14aeee1bdb6a97e8f5d1ff3ecfb570cc5ad608c`，2026-11-26） |
| 许可证 | AGPL-3.0（[LICENSE](LICENSE)）；部分第三方代码另有说明，见 [COPYING](COPYING) |

原项目在 `upstream/`（git 子模块，固定在上面的提交）。对它的改动都在 `patches/`，构建时由 `scripts/patches.sh apply` 打上去，不直接改原项目源码。
按 AGPL-3.0，本仓库的全部改动以同一许可证公开。

## 改了什么

| 补丁 | 改了什么 | 为什么 | 状态 |
|---|---|---|---|
| — | `re2` 换成纯 JS 正则或 WASM 版 | `re2` 是 V8 接口扩展，Bun 加载不了 | 计划 |
| — | 工作进程不再由 `cluster` 拉起，改成同一个打包文件换模式启动（`spawn(process.execPath, [process.argv[1], '<模式>'])`） | 后端打成一个 JS 文件，`cluster` 的工作进程入口找不到 | 计划 |
| — | 后端启动时初始化并拉起随包的 PostgreSQL、Redis，数据库连接改走 AF_UNIX 套接字 | 应用里自带数据库和缓存，不对外开端口 | 计划 |
| — | 站点地址按页面来源 `http://acde.local` 配置 | Dopame OS 应用页面的来源固定是它 | 计划 |
| — | 关掉 Service Worker（`packages/sw`）相关的注册和推送通知 | Dopame OS 页面里没有 Service Worker | 计划 |
| — | 前端产物、迁移脚本、语言包用 `backend.files` 随应用带上；数据和上传文件写应用数据目录 | 后端打成单文件后按目录读的文件要单独列出；安装目录只读 | 计划 |
| — | 外部链接交给系统浏览器打开 | 应用窗口没有地址栏 | 计划 |

## 服务

**随包带的：**

| 服务 | 版本 | 通信方式 |
|---|---|---|
| PostgreSQL | 计划 18（与原项目 `compose_example.yml` 一致） | AF_UNIX 套接字：`unix_socket_directories` 设为 `$ACDE_APP_SOCKETS`，套接字文件 `.s.PGSQL.5432` |
| Redis | 计划 7（与原项目 `compose_example.yml` 一致） | AF_UNIX 套接字：`unixsocket` 设为 `$ACDE_APP_SOCKETS/redis.sock` |

两者都由后端作为子进程启动；首次启动时在应用数据目录里初始化（PostgreSQL `initdb`）。关闭应用时随后端一起退出。

**现场安装的：** 无。

## 核心功能怎么验

编号对应推荐清单里 Misskey 的核心功能。

1. **第一个账号成为管理员**
   全新安装后打开应用 → 按提示创建第一个账号。
   应看到：登录后能进入「控制面板」，账号显示为管理员。
2. **发帖、带图、回复、表情回应**
   发一条帖子并附一张本机图片 → 对这条帖子回复一条 → 再给它加一个表情回应。
   应看到：时间线里帖子带着图片，下面有回复，表情回应计数为 1。
3. **两个窗口里时间线实时更新**
   开两个应用窗口，都停在主页时间线 → 在其中一个窗口发帖。
   应看到：另一个窗口不用刷新，帖子自动出现在时间线顶部。
4. **关注后对方收到通知**
   管理员在控制面板里新建第二个账号（或退出后注册第二个账号）→ 用账号 A 关注账号 B → 换成账号 B 打开通知。
   应看到：B 的通知里有「A 关注了你」。

## 新功能

暂无。

## 总管

**总管能操作：** 计划。按钮、输入框、帖子列表、对话框都给出可读的名字和角色，图标按钮补 `aria-label`。

**总管能调用：** 计划（接口随 acdev 下一个发布版提供）。打算声明的功能：发帖、回复、关注用户。

## AI 工具

- Claude Code（模型 Claude Opus 5.5）：阅读原项目代码、搭仓库框架、写补丁和 README。

## 安装与使用

迁移完成后补全。

## 已知问题

- 联邦（ActivityPub 与其他实例互通）不做。

## 仓库结构

```
upstream/            原项目（git 子模块，固定在 2026.11.1）
patches/             对原项目的改动，一个补丁一件事（写法见 patches/README.md）
scripts/patches.sh   把补丁打到 upstream/ 上（apply / check / reset）
src/                 适配层
acde.config.jsonc    应用配置
LICENSE, COPYING     原项目的许可证和版权说明
```

取代码时带上子模块：

```sh
git clone https://github.com/0x00-Migration/app-misskey-0x7C45.git
cd app-misskey-0x7C45
git submodule update --init
```
