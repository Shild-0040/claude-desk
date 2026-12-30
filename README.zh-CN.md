<div align="center">

# Claude Desk

**把终端里正在干活的编程智能体装进口袋——而它仍然跑在你自己的电脑上。**

一个自托管、手机优先的 Web 控制台：它读取并驱动你终端里真实运行的 Claude Code
窗口，历史记录只留在本地，并通过一个地址固定的 Cloudflare Worker 中继随时访问。

[English](README.md) · 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

## 它解决什么问题

很多「远程 Claude Code」工具会另起一套会话管理器，结果你在终端里真正用的那个
智能体和手机上操控的不是同一个。Claude Desk 反过来做：它观察 Claude Code
已经写在本机上的会话记录和实时进程，把你从手机发来的消息之一对一地送进**同一批真实终端窗口**，
不复制会话、不迁移数据、也不把代码搬到云端执行。

过去从外网访问依赖匿名的 Cloudflare Quick Tunnel，主机名会轮换、连接会掉。
现在项目自带一个很小的中继：

- **Cloudflare Worker + 单个 SQLite 存储的 Durable Object**（`relay/worker`），
  给你一个稳定的 `https://<worker>.<subdomain>.workers.dev` 地址。
- 每台电脑只保持**一条主动向外连的 WebSocket**（`scripts/relay-connector.mjs`），
  不需要开放入站端口、不需要端口映射、不需要第三方隧道守护进程。
- **中继只负责转发字节。** 登录、Cookie、CSP、权限判断以及所有功能都留在本机服务里，
  令牌永远不出现在 URL 中。

## 功能

- **一个入口看所有在跑的智能体** —— 本机 Mac 上的 Claude Code 会话、可选的
  DeepSeek Harness 会话、可选 Windows 桥接过来的窗口，以及历史会话，统一成一张
  带在线／忙碌状态的列表。
- **和原来的窗口对话** —— 消息按窗口一对一送达真实交互进程。已有的 macOS
  Terminal 窗口在条件允许时原地写入；从手机新开的窗口运行在 Claude Desk
  自己管理的私有 `tmux` 服务器中，你回到电脑前也能直接接管继续输入。
- **从手机新开原生窗口** —— 选择 Claude Code 或 DeepSeek、再从受信任的工作目录里
  挑一个，桌面上就会出现一个普通终端窗口。
- **不会丢消息的手机发件箱** —— 智能体还在跑上一轮时可以先排队；排队中的消息可撤回，
  正在进行的轮次可暂停暂存、稍后继续。进程崩溃或重启后，正在进行中的轮次**不会**被悄悄重放。
- **能看懂的名字，明确的关闭确认** —— 自动生成的 CLI 代号会变成「目录 + 时间」或首条提问；
  也可自己改名。自定义名字保存在私有覆盖层里，绝不改动 Claude Code 的原始文件。
  关闭窗口要二次确认；有任务在跑时默认拒绝，除非你明确选择中断。
- **离线渲染的富文本记录** —— Markdown、代码高亮、经消毒的 HTML 全部在浏览器本地渲染；
  图片和大型工具结果由自己的缓存提供。没有遥测，没有统计脚本。
- **可直接安装的 PWA，零构建步骤** —— 原生 JS/CSS 前端，配一个零框架的 Node.js 后端。
- **默认重视安全** —— scrypt 口令哈希、HMAC 签名的 `HttpOnly` 会话 Cookie
  （`SameSite=Strict`，TLS 后加 `Secure`）、严格 CSP 与安全响应头、按 IP 的登录限速、
  恒定时间的令牌比较、Windows 角色独立令牌，以及只保存在服务端的桥接 Cookie。
- **可选扩展** —— 默认休眠的 DeskLink 原生 Unix Socket 桥，以及给特殊网络留作退路的
  旧版 Quick Tunnel 监督脚本。

> [!WARNING]
> Claude Desk 能向拥有命令执行和文件修改能力的智能体输入内容。从手机新开的窗口会刻意使用
> 免逐项审批预设（Claude Code 为 `--dangerously-skip-permissions`，DeepSeek 适配器为
> `danger-full-access` 且审批策略 `never`）。拿到口令的人实际上就拥有这份能力。
> 对公网开放前请先读 [SECURITY.md](SECURITY.md)。

## 架构

```text
  手机 / 平板 / 电脑浏览器
        │  HTTPS（口令登录 → HttpOnly 会话 Cookie）
        ▼
  ┌──────────────────────────────────────────────────────────┐
  │ Cloudflare Worker  "claude-desk-relay"      (relay/worker) │
  │   Durable Object "gateway" —— 单个 SQLite 存储实例        │
  │   /__desk_relay/tunnel   需要认证的连接器 WebSocket       │
  │   /__desk_relay/status   公开的存活元数据                 │
  │   /__win/*  转发给 win 角色的连接器                       │
  └──────────────────────────▲───────────────────────────────┘
                             │  向外发起的 WSS；首帧 = AUTH(token, role)
             ┌───────────────┴────────────────┐
             │                                │
   scripts/relay-connector.mjs        scripts/relay-connector.mjs
   role = "mac"                       role = "win"   （可选）
             │ HTTP → 127.0.0.1:8787            │ HTTP → 你的 Windows 桥
             ▼                                ▼
  ┌─────────────────────────┐      ┌──────────────────────────────┐
  │ Claude Desk 本机服务     │      │ Windows 桥（外部组件，       │
  │  认证 · API · PWA 静态资源│      │ 不在本仓库内）               │
  └───────────┬─────────────┘      └──────────────────────────────┘
              │
     tmux + Terminal.app 窗口 · 只读观察 ~/.claude 记录
     可选 DeepSeek Harness 适配器 · 私有 data/ 目录
```

连接器协议在一条 WebSocket 上复用多个 HTTP 请求，使用紧凑的二进制帧
（`relay/shared/protocol.mjs`）：小响应一帧装下，大响应分片传输，上限 48 MiB。
心跳就是纯文本 `ping`/`pong`，Durable Object 休眠时也会自动应答。
协议细节与运维说明见 [relay/README.md](relay/README.md)。

## 目录结构

```text
server.mjs                    可执行入口（设置私有 umask）
src/
  server.mjs                  HTTP 服务、路由、静态文件、认证装配
  auth.mjs                    scrypt 口令哈希、HMAC 会话、登录限速
  local-store.mjs, local.mjs  只读地整理本机 Claude Code 会话
  dsh.mjs                     可选的 DeepSeek Harness 适配器（macOS）
  window-host.mjs             tmux 托管窗口与 Terminal.app 定向输入
  runner.mjs                  MacOutbox：持久队列、撤回、暂停、继续
  remote.mjs, present.mjs     可选的 Windows 桥客户端与统一视图
  titles.mjs                  可读默认标题与私有改名覆盖层
  native-bridge.mjs           可选的 DeskLink Unix Socket 适配器
  env.mjs                     为子终端清理环境变量
public/                       PWA：HTML/CSS/JS、Service Worker、内置渲染库
scripts/
  relay-connector.mjs         Worker 中继连接器（Node ≥ 22）
  tunnel*.mjs                 可选的旧版 Quick Tunnel 监督脚本
relay/
  shared/protocol.mjs         Worker 与连接器共用的帧格式
  worker/src/index.js         Worker 与 Relay Durable Object
  worker/wrangler.jsonc       部署定义
  claude-desk-relay.plist.example   macOS 连接器 launchd 模板
bin/deepseek1214.mjs          可选的 DeepSeek Harness 交互启动器
config/*.example.json         配置模板（复制后填写，真实配置绝不提交）
test/                         基于 node:test 的 148 项测试
```

## 环境要求

- **Node.js 22 或更新版本**（`.nvmrc` 固定为 22），不依赖任何重型框架。
- **macOS** 运行本机后端：需要 `~/.claude/projects` 与 `~/.claude/sessions` 下的
  Claude Code 数据；向已有窗口发送消息、新开受管窗口需要 `tmux`；对已有终端窗口
  原地输入依赖 Terminal.app。只浏览历史不需要 `tmux`，发送与新开窗口需要。
- 只有需要固定公网入口时才要 **Cloudflare 账号**（个人轻量使用免费套餐即可，
  具体以 Cloudflare 当前限额为准）。纯本机使用无需任何账号。
- 可选：一台运行兼容桥接程序的 Windows 电脑、DeepSeek Harness CLI，或用于旧版
  Quick Tunnel 脚本的 `cloudflared`。

## 快速开始（只在本机运行，macOS）

```bash
git clone https://github.com/Shild-0040/claude-desk.git
cd claude-desk
npm ci

# 1. 创建私有配置目录
mkdir -p config && chmod 700 config
cp config/secrets.example.json config/secrets.json

# 2. 生成口令哈希，填入 passHash
node -e "import('./src/auth.mjs').then(m => console.log(m.hashPasscode(process.argv[1])))" '换成一个足够长且唯一的口令'

# 3. 生成会话签名密钥，填入 sessionSecret（64 位十六进制）
openssl rand -hex 32

# 4. 把上面两个值写进 config/secrets.json，然后收紧权限
chmod 600 config/secrets.json

# 5. 启动
npm start
```

打开 <http://127.0.0.1:8787>，用你刚才哈希的那个口令登录。运行状态会写入 `data/`，
默认只有当前账号可读。保持这个终端进程运行；需要常驻可用 `launchd`、`tmux`、`systemd`
或你习惯的进程管理器。

`config/secrets.json` 字段说明：

| 字段 | 必填 | 含义 |
| --- | --- | --- |
| `passHash` | 是 | `hashPasscode` 的输出（`scrypt$N$r$p$salt$hash`）。不要保存明文口令。 |
| `sessionSecret` | 是 | 会话 Cookie 的签名密钥，至少 32 个字符。轮换它即可让所有设备下线。 |
| `port` | 否 | 本机端口，默认 `8787`；环境变量 `PORT` 优先。 |
| `remoteBaseUrl` | 否 | 可选 Windows 桥或其经中继的地址（`…/__win`）；`CW_BASE_URL` 优先。 |
| `remoteCookie` | 否 | 访问该桥所用的会话 Cookie，只保存在服务端，不会下发给浏览器。 |

常用环境变量：

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 本机监听地址，建议始终保持在回环地址上。 |
| `CW_BASE_URL` | — | 覆盖 secrets 里的 Windows 桥地址。 |
| `CLAUDE_DESK_DSH_DIR` | `data/ds` | 规范化后的 DeepSeek 会话投影目录。 |
| `CLAUDE_DESK_DSH_BIN` | 交互终端 `~/.local/bin/deepseek1214`；无头运行 `~/.local/bin/dsh` | 覆盖 DeepSeek 启动器或运行时路径。 |
| `DSH_GATEWAY_URL` | —（执行轮次时必填） | DeepSeek 适配器使用的 OpenAI 兼容模型网关基址。 |
| `DSH_CREDENTIALS_FILE` | `~/.config/deepseek-harness/profiles/<DSH_PROFILE>/credentials.json` | 形如 `{ "manual_key": { "key": "…" } }` 的凭据文件。 |
| `DSH_PROFILE` | `prod` | 网关配置档名称。 |
| `DESKLINK_NATIVE_SOCKET` | 未设置（关闭） | 启用可选的 DeskLink Unix Socket 原生桥。 |

> 仓库里**没有**任何凭据、口令或模型网关地址。缺少网关变量时只有可选的 DeepSeek
> 路径报告不可用，不影响 Claude Code 会话。

## 通过固定中继从公网访问（推荐）

完整步骤、模板与排障见 [relay/README.md](relay/README.md)。简要流程：

```bash
# 1. 把 Worker 部署到你自己的 Cloudflare 账号
cd relay/worker
npm ci --include=dev
npx wrangler login                 # 浏览器 OAuth 授权
npx wrangler secret put RELAY_TOKEN       # 粘贴新生成的密钥，例如 openssl rand -hex 32
npx wrangler secret put WIN_RELAY_TOKEN   # 可选，仅 Windows 连接器需要
npx wrangler deploy                # 输出 https://claude-desk-relay.<你的子域>.workers.dev

# 2. 配置并启动 Mac 连接器
cd ../..
cp config/relay.example.json config/relay.json
# 编辑 url 与 token（与 Worker 上的 RELAY_TOKEN 相同），然后：
chmod 600 config/relay.json
npm run relay
```

在手机上打开你的 `https://…workers.dev` 地址：它经由中继访问同一个本机服务，
用同一个口令登录即可。访问 `https://…/__desk_relay/status` 应能看到
`connectors.mac.online: true`。

macOS 常驻可复制 [`relay/claude-desk-relay.plist.example`](relay/claude-desk-relay.plist.example)，
替换其中的 `__PLACEHOLDERS__`，安装到 `~/Library/LaunchAgents/` 后用 `launchctl` 加载。
连接器持续更新 `data/relay-state.json`；`"publish": true` 时还会写
`data/public_url.txt` 与 `data/tunnel-state.json`，方便依赖这两个文件的脚本读取当前地址。

旧版 `scripts/tunnel.mjs`（Quick Tunnel／需显式启用的 localtunnel）只作为参考和备用保留：
地址每次重启都会变，免费隧道还可能给浏览器弹确认页，稳定访问请用中继。

## 可选扩展

### DeepSeek Harness（macOS，实验性）

`src/dsh.mjs` 为另行安装的 DeepSeek Harness 运行时补上交互终端前端，并把它的会话并入统一
列表。它不在主链路上：没有该运行时或网关配置时，其余功能照常工作。想试用请设置
`DSH_GATEWAY_URL`、提供凭据文件（或放到上面的默认路径）、保证外部 `dsh` CLI 可用，
并通过 `bin/deepseek1214.mjs` 启动（软链接为 `~/.local/bin/deepseek1214`，或把
`CLAUDE_DESK_DSH_BIN` 指向它）。该适配器以全权限、不逐项审批方式运行。第三方运行时的接口
可能变化，请把它当作参考集成。

### Windows 桥

本机服务可以合并来自独立 Windows 桥的窗口：该桥需提供 `/api/…` 下的 JSON 接口，其会话
Cookie 保存在 `remoteCookie`。中继的 `win` 角色把 `/__win/*` 转发给运行在 Windows 上的连接器。
作者的 Windows 桥实现**不包含**在本仓库内；仓库提供客户端代码、角色路由和配置模板，
供兼容的桥接程序接入。没有配置桥时 Windows 显示离线，本机功能不受影响。

### DeskLink 原生桥

设置 `DESKLINK_NATIVE_SOCKET` 后会启用一个进程内的 Unix Socket JSON RPC 服务，供
DeskLink 之类的原生宿主使用；凭据校验可用 `DESKLINK_NATIVE_TOKEN_FILE` 或
`DESKLINK_NATIVE_TOKEN_SHA256`。不设置套接字变量时它完全休眠。

## 测试

```bash
npm test                                  # 148 项测试，Node 内置测试运行器
cd relay/worker && npm ci --include=dev
npx wrangler deploy --dry-run --outdir dist   # 在本地打包校验 Worker
```

测试使用隔离的临时目录和假桥接服务，不会读取你真实的 `~/.claude`、不需要 Cloudflare
凭据，也不会改动正在运行的实例。仓库附带一份 GitHub Actions 工作流模板
[`.github/ci.yml.template`](.github/ci.yml.template)：在 macOS 上用 Node 22 与 24 跑完整套件，
并在 Linux 上校验 Worker 打包。GitHub 只接受带有 `workflow` 权限的凭据推送工作流文件，
所以要在你的 fork 中启用它，请把模板复制为 `.github/workflows/ci.yml` 后用具备该权限的凭据推送
——使用 `gh` CLI 时运行 `gh auth refresh -h github.com -s workflow` 即可授予。

## 安全、隐私与限制

- **单人工具。** 没有多用户或角色体系：一个口令守护全部能力，任何已登录设备都拥有完全控制权。
- **数据在哪。** 会话、缓存、抽出的图片、标题和发件箱状态都留在这台机器的 `data/`。中继只在
  内存中转发，不存储提示词或响应；但和任何反向代理一样，Cloudflare 仍然终止 TLS 并承载字节流。
- **公开的状态元数据。** 中继上的 `/__desk_relay/status` 与 `/health` 是不需要登录的存活探测，
  不要在连接器 `label` 里写个人身份信息。
- **免费套餐的现实。** 中继只用一个 Durable Object、尽量单帧回复并支持可休眠 WebSocket，
  但仍受 Cloudflare 免费套餐限额与政策约束，且没有 SLA。需要可用性承诺请自行升级或自托管。
- **大载荷会慢一些。** 大段记录或图片经中继可能要数秒；单响应超过 48 MiB、单请求超过
  512 KiB 会被有意拒绝。
- **界面语言。** 网页目前是简体中文；代码、注释与英文文档为英文。
- **不提供担保。** 这是个人项目，出于有用而分享；未经独立安全审计。威胁模型与私下报告方式见
  [SECURITY.md](SECURITY.md)。

## 参与贡献

欢迎提 Issue 和 Pull Request。请先读 [CONTRIBUTING.md](CONTRIBUTING.md)，遵守
[行为准则](CODE_OF_CONDUCT.md)，并且永远不要把真实密钥、口令或对话记录贴到公开讨论里。
第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，版本记录见
[CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE) © 2026 Shild-0040 与 Claude Desk 贡献者。

Claude、Claude Code 与 Anthropic 是 Anthropic 的商标或产品；DeepSeek 是其各自所有者的产品；
Cloudflare、Workers、Durable Objects 是 Cloudflare, Inc. 的商标或产品。本项目独立开发，
与上述公司无关联，也未获其背书或赞助。
