<div align="center">

# Claude Desk

**在手机上查看每个 Claude Code 窗口正在做什么；它停下来提问时，直接在手机上回答。**

自托管，开源。会话始终留在你自己的电脑上。

[English](README.md) · 简体中文

[![CI](https://github.com/Shild-0040/claude-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/Shild-0040/claude-desk/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Shild-0040/claude-desk)](https://github.com/Shild-0040/claude-desk/releases)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

![Claude Desk 在笔记本电脑和两台手机上的界面：会话列表，以及一个正在运行的任务和它的工具调用](docs/images/hero.png)

## 这是什么

Claude Code 跑在你电脑上的一个终端窗口里。人一离开桌子，你就看不到它了：不知道任务做到哪一步；它停下来问你问题时，问题也一直等到你回来。

Claude Desk 是一个很小的网页应用，运行在同一台电脑上，把这些终端窗口显示到手机的浏览器里。

- **看。** 所有会话——正在运行的和已经结束的——都在一张列表里，工具调用、执行结果和 Markdown 随着任务推进实时出现。
- **答。** Claude Code 让你做选择时，选项会变成按钮。点一下，答案就替你输入到窗口里。
- **发。** 发出下一条指令，或者在桌面上新开一个窗口开始新任务，都不用回到电脑前。

它不会给你的工作另做一份副本。Claude Desk 读取的是 Claude Code 本来就会写下的会话记录，输入的也是你坐在桌前时用的那些窗口。

<table>
  <tr>
    <th width="33%"><img src="docs/images/phone-list.png" alt="手机上的会话列表，需要你处理的窗口排在最上面" ></th>
    <th width="33%"><img src="docs/images/phone-progress.png" alt="手机上正在运行的任务：你的要求、Claude Code 读取和修改的文件，以及它当前正在执行的命令" ></th>
    <th width="33%"><img src="docs/images/phone-answer.png" alt="手机上 Claude Code 提出的问题，带两个可点的选项" ></th>
  </tr>
  <tr>
    <th align="center">所有窗口一目了然</th>
    <th align="center">看着任务一步步推进</th>
    <th align="center">在它停下的地方作答</th>
  </tr>
</table>

以上截图使用的是示例数据。网页界面目前只有简体中文。

## 工作原理

![示意图：手机连接到 Cloudflare Worker 中继，中继把每个请求转发给电脑上的 Claude Desk 服务](docs/images/architecture.zh-CN.svg)

- **在你的电脑上**，一个很小的 Node.js 服务读取 Claude Code 的本地会话记录（只读），并通过 `tmux` 和 Terminal.app 向终端窗口输入内容。
- **在其他任何地方**，由你部署到自己 Cloudflare 账号里的一个 Worker 给控制台提供一个固定的 HTTPS 地址，并把每个请求转发到你的电脑。电脑只主动连出一条连接，不开放任何入站端口。
- **就在这台电脑上用时**，直接打开 <http://127.0.0.1:8787>，不需要中继。

登录、Cookie 和全部功能都在本机服务里。中继只搬运数据，不保存任何对话。协议和运维说明见 [relay/README.md](relay/README.md)。

> [!WARNING]
> Claude Desk 会向一个能执行命令、修改文件的智能体输入内容。从手机新开的窗口会刻意使用智能体的免逐项审批模式
> （Claude Code 为 `--dangerously-skip-permissions`；DeepSeek 适配器为 `danger-full-access` 且审批策略 `never`）。
> **拿到口令的人就拥有这份能力。** 对外开放之前请先读 [SECURITY.md](SECURITY.md)。

## 快速开始

需要 macOS、Node.js 22 或更新版本，以及已安装的 Claude Code。只是先看看的话 `tmux` 可以不装；要发送消息或新开窗口就必须有它（`brew install tmux`）。

```bash
git clone https://github.com/Shild-0040/claude-desk.git
cd claude-desk
npm ci
npm run setup      # 生成 config/secrets.json，并显示一次你的口令
npm start
```

打开 <http://127.0.0.1:8787>，用刚才的口令登录。电脑上已有的会话会出现在列表里。

`npm run setup` 会让你输入一个口令，或者替你生成一个；它只保存口令的 scrypt 哈希和一个随机的会话密钥，并把 `config/secrets.json` 写成只有你本人可读的权限。需要脚本化，或者以后要替换这个文件时：

```bash
npm run setup -- --passcode "换成一个足够长且唯一的口令"
npm run setup -- --force          # 换新的口令和会话密钥；所有设备都会退出登录
```

保持终端开着。想让它常驻，可以用你习惯的方式托管（`launchd`、`tmux` 等）。如果启动服务时 `config/secrets.json` 不存在或已损坏，它会说明原因并提示运行 `npm run setup`。

## 在手机上使用

服务只监听 `127.0.0.1`，也应该保持这样。要在手机上访问，把中继放在它前面：

```bash
# 1. 把 Worker 部署到你自己的 Cloudflare 账号。
cd relay/worker
npm ci --include=dev
npx wrangler login                            # 打开浏览器授权
npx wrangler secret put RELAY_TOKEN           # 粘贴新生成的密钥，例如 openssl rand -hex 32
npx wrangler secret put WIN_RELAY_TOKEN       # 可选，仅 Windows 连接器需要
npx wrangler deploy                           # 输出 https://claude-desk-relay.<你的子域>.workers.dev

# 2. 在电脑上配置并启动连接器。
cd ../..
cp config/relay.example.json config/relay.json
# 编辑 "url" 和 "token"（与上面存入的 RELAY_TOKEN 相同），然后：
chmod 600 config/relay.json
npm run relay
```

在手机上打开这个 `workers.dev` 地址，用同一个口令登录。这个地址重启后也不会变，所以可以把页面添加到主屏幕，像应用一样使用。

完整步骤、可选的连接器 `launchd` 模板和排障方法都在 [relay/README.md](relay/README.md)。`scripts/tunnel.mjs` 是基于 Cloudflare Quick Tunnel 的旧方案：不需要账号，但地址每次重启都会变，免费隧道还会限制浏览器访问，只适合当作备用。

## 功能

- **所有会话在一张列表里。** 这台 Mac 上的 Claude Code 会话和已结束的历史会话，还可以加上可选的 DeepSeek Harness 会话，以及通过 Windows 桥接入的窗口。每个窗口都标着正在执行、等你选择、空闲还是已关闭。
- **消息发进真实的窗口。** 已经开着的 Terminal 窗口在条件允许时原地输入。从手机新开的窗口运行在一个私有的 `tmux` 服务器里，你回到电脑前也能直接接着输入。
- **从手机新开窗口。** 选择 Claude Code 或 DeepSeek，再从允许的工作目录里挑一个，桌面上就会出现一个普通的终端窗口。
- **不会丢消息的发件箱。** 任务还在运行时发来的消息会先在电脑上排队，等窗口空闲再发出。排队中的消息可以撤回；进行中的任务可以暂停，稍后再继续。已经在处理中的消息，在崩溃或重启后不会被重复发送。
- **看得懂的名字。** 自动生成的 CLI 代号会变成「目录 + 时间」或者第一条提问。每个窗口都可以改名；名字保存在私有的覆盖层里，不会改动 Claude Code 的文件。关闭窗口需要确认，有任务在跑时默认不会打断，除非你明确选择中断。
- **需要你时会提醒。** 页面在标签页里开着时，窗口完成任务或等你回答，浏览器都可以发出通知。在「需要你选择」标记上允许通知即可。
- **本地渲染。** Markdown、代码高亮和经过消毒的 HTML 都在浏览器里渲染。图片和大型工具结果由本地缓存提供。没有遥测，也没有统计脚本。
- **零构建步骤。** 原生 JS 和 CSS 前端，配一个 Node.js 后端；唯一的运行时依赖只给可选的旧版隧道使用。
- **默认就有的防护。** scrypt 口令哈希、HMAC 签名的 `HttpOnly` 会话 Cookie、严格的内容安全策略、按 IP 的登录限速，以及恒定时间的令牌比较。

<details>
<summary>更多界面</summary>

桌面浏览器里的同一个控制台：

![桌面浏览器中的 Claude Desk：左侧是会话列表，右侧是选中的对话](docs/images/desktop.png)

从手机新开窗口。关于免审批模式的提示就是这个对话框的一部分：

![手机上的新开窗口对话框，带有一条警告：新窗口运行时不会逐项审批](docs/images/phone-new-window.png)

</details>

## Claude Code 自己就有 Remote Control

是的。[Remote Control](https://code.claude.com/docs/en/remote-control) 可以把电脑上运行的会话镜像到 claude.ai 和 Claude 手机应用。如果它符合你的工作方式，它的配置比这个项目更省事。

Claude Desk 是为用不上它、或者不想用它的情形写的。按照 Claude Code 文档在撰写时的说法，Remote Control 需要登录 Claude 订阅账号，并且对话会经过 Anthropic 的服务器。Claude Desk 走的是另一条路：

- **它不调用 Claude。** 它读取 Claude Code 本来就会写下的会话记录，并向终端输入内容。所以无论 Claude Code 是怎么登录的——订阅、API 密钥、云厂商或者自定义网关——都可以使用。
- **它运行在你自己的设备上。** 服务在你的电脑上，中继部署在你自己的 Cloudflare 账号里。对话记录只保存在你的电脑上。
- **它也列出其他终端智能体。** 通过一个实验性的适配器，DeepSeek Harness 会话会和 Claude Code 并排出现。
- **它是为手机打字设计的。** 任务运行时发出去的文字会先排队，并且可以撤回。问题会变成按钮。

代价也是实实在在的。服务和中继要由你自己运行和保护。界面目前只有简体中文。另外，Claude Desk 依赖的是 Claude Code 的终端界面和本地文件布局，Claude Code 更新后可能需要等它适配。

## 安全与隐私

- **单用户工具。** 没有账号和角色。一个口令管着所有东西，每台已登录的设备都拥有完整控制权。
- **数据留在你的电脑上。** 会话记录、缓存、提取出的图片、窗口名字和排队中的消息都保存在你电脑上的 `data/` 目录里。Claude Desk 没有自己的云端后端，只会把这些内容发给已经登录的浏览器。
- **中继只是一根管道。** 它在内存中转发流量，不保存提示词或回复。和任何反向代理一样，数据仍然会经过 Cloudflare，TLS 也在这里终结。如果不能接受某些工作内容经过它，就不要用这条路处理那些内容。
- **两个公开的端点。** 中继上的 `/__desk_relay/status` 和 `/health` 不需要登录就能访问，会显示每台电脑是否在线。不要在连接器的 `label` 里写个人信息。
- **没有经过独立审计。** 这是一个个人项目，分享出来是希望它对别人有用。完整的威胁模型、加固清单和私下报告问题的方法见 [SECURITY.md](SECURITY.md)。

## 已知限制

- **只支持 macOS。** 后端依赖 Terminal.app、`tmux`，以及 Claude Code 在 Mac 上存放会话的方式。Windows 上的窗口可以通过一个单独的桥接程序并入，但那个程序不在本仓库里。没有它时，Windows 只会显示为离线，其余功能照常可用。
- **界面只有简体中文。** 代码、注释和这些文档是英文的。欢迎帮忙翻译。
- **依赖的不是受支持的接口。** Claude Code 的终端界面和本地文件对其他工具来说并不是稳定的接口，所以 Claude Code 更新后这里可能需要跟着修。
- **大内容会慢一些。** 较长的会话记录和图片经过中继可能需要几秒钟。超过 48 MiB 的响应和超过 512 KiB 的请求会被拒绝，这是有意为之。
- **没有服务保证。** 中继是按一个人使用来设计的。Cloudflare 的套餐额度和条款可能变化，依赖它之前请自己读一读。

## 常见问题

**我的会话需要迁移或者重启吗？**
不需要。Claude Desk 读取的是 Claude Code 已经写下的内容，输入的是已经开着的窗口。不复制会话，不迁移数据，也不把工作搬到别处运行。

**我能用 API 密钥或者自定义网关吗？**
可以。Claude Desk 完全不和 Claude 通信。Claude Code 在这台电脑上原来是怎么登录的，就继续怎么用。

**任务还在运行时我发了消息，会怎样？**
消息会先在电脑上排队，等窗口空闲时再发出。在那之前你可以把它撤回。

**几个人可以共用一个控制台吗？**
不建议，也不安全。口令意味着对所有已连接窗口的完整控制，没有办法给别人只读权限。

**有英文界面吗？**
暂时没有。界面是简体中文的。英文文档是完整的，也欢迎帮忙翻译。

<details>
<summary>配置参考</summary>

`config/secrets.json` 由 `npm run setup` 生成，包含以下字段：

| 字段 | 必填 | 含义 |
| --- | --- | --- |
| `passHash` | 是 | `hashPasscode` 的输出（`scrypt$N$r$p$salt$hash`）。不要保存明文口令。 |
| `sessionSecret` | 是 | 签名会话 Cookie 的密钥，至少 32 个字符。更换后所有人都要重新登录。 |
| `port` | 否 | 本机端口，默认 `8787`。`PORT` 会覆盖它。 |
| `remoteBaseUrl` | 否 | 可选的 Windows 桥地址或它的中继路径（`…/__win`）。`CW_BASE_URL` 会覆盖它。 |
| `remoteCookie` | 否 | 访问该桥所用的会话 Cookie，只保存在服务端，永远不会发给浏览器。 |

环境变量：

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

仓库里**没有**任何凭据、口令或模型网关地址。缺少网关变量时只有可选的 DeepSeek
路径报告不可用，不影响 Claude Code 会话。

可选扩展：

- **DeepSeek Harness（macOS，实验性）。** `src/dsh.mjs` 为另行安装的 DeepSeek Harness 运行时补上交互终端前端，并把它的会话并入统一列表。它不在主链路上：没有该运行时或网关配置时，其余功能照常工作。想试用请设置 `DSH_GATEWAY_URL`、提供凭据文件（或放到上面的默认路径）、保证外部 `dsh` CLI 可用，并通过 `bin/deepseek1214.mjs` 启动。该适配器以全权限、不逐项审批方式运行。第三方运行时的接口可能变化，请把它当作参考集成。
- **Windows 桥。** Mac 服务可以并入来自一个单独 Windows 桥的窗口；该桥实现 `/api/…` 下的 JSON 接口，并把会话保存在 `remoteCookie` 中。中继的 `win` 角色把 `/__win/*` 转发到那台电脑上的连接器。作者自己的 Windows 桥实现**没有**包含在本仓库里；这里提供的是客户端代码、角色路由和配置模板，以便接入一个兼容的桥。
- **DeskLink 原生桥。** 设置 `DESKLINK_NATIVE_SOCKET` 后，会启用一个进程内的 Unix Socket JSON RPC 服务，供 DeskLink 这类原生宿主使用。令牌校验可以使用 `DESKLINK_NATIVE_TOKEN_FILE` 或 `DESKLINK_NATIVE_TOKEN_SHA256`。没有设置这个 Socket 变量时，它保持休眠。

</details>

## 开发

```bash
npm test                                         # 使用 Node 内置的测试运行器
cd relay/worker && npm ci --include=dev
npx wrangler deploy --dry-run --outdir dist      # 在本地打包 Worker，不会部署
```

测试使用隔离的临时目录和模拟的桥接程序，不会读取你真实的 `~/.claude`，不需要 Cloudflare 凭据，也不会影响正在运行的实例。CI 在 macOS 上用 Node 24 运行测试，并在 Linux 上验证 Worker 的打包结果。项目结构、代码风格和测试约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 参与贡献

欢迎提交 Issue 和 Pull Request。请从 [CONTRIBUTING.md](CONTRIBUTING.md) 开始，遵守
[行为准则](CODE_OF_CONDUCT.md)，并且不要把真实的密钥或会话记录贴到公开讨论里。第三方组件清单见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，版本更新记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE) © 2026 Shild-0040 与 Claude Desk 贡献者。

Claude、Claude Code 和 Anthropic 是 Anthropic 的商标或产品。DeepSeek 是其各自所有者的产品。
Cloudflare、Workers 和 Durable Objects 是 Cloudflare, Inc. 的商标或产品。本项目是独立项目，
与上述各方没有隶属关系，也未获得其认可或赞助。
