# SplitGate 开发规格：按域名 / 程序分流的 VPN 客户端

Oct 26, 2026 · @ChongZhiJie · 第 0 阶段实测后修订（维护者同意全部 20 条修改，2026-10-26；依据见 `docs/phase0-findings.md`）

## 概述

SplitGate（暂定名）是一个 Windows 桌面客户端：连接一个 VPN 出口（Cisco AnyConnect / AnyLink、Pangolin 或 WireGuard），但只让命中规则的域名或程序走这个出口，其他流量照常走本地网络。第一个使用场景是让 Xbox、Minecraft、Steam 的流量经 VPN 出去，其他流量留在学校网络。

**目标**

- 一键连接或断开，不需要 Docker、命令行或手动改路由；支持 Cisco、Pangolin、WireGuard 三种出口，同一时间启用一个。
- 按域名和程序路径分流，规则集由用户自己建（v0.26 以前内置 Xbox、Minecraft、Steam 预设，v0.27.0 拿掉，维护者 2026-10-30 定）。
- **拦截检测**：发现某个网址被当前网络拦截（证书被换成 Fortinet 等），提示用户一键加进规则。
- 实时显示哪些连接走了 VPN，方便补规则。
- Cisco 密码、WireGuard 私钥、Pangolin 出口的家里代理密码存在 Windows 凭据管理器，不写进明文配置；Pangolin 本身的登录凭据由官方客户端保管，SplitGate 不接触。

**非目标（MVP 不做）**

- macOS、Linux、移动端。
- 可视化节点画布（类似 React Flow 的拖拽路由编辑），留到后续版本。
- 订阅、同时连接多个出口、代理协议（Shadowsocks、VLESS 等）。
- 全隧道模式，以及与官方 Cisco Secure Client 共存。
- 分流期间的 IPv6（见“网络策略”）。

本文档用于交给 Claude Code 实现。遇到与本文不符的事实，以实测为准，并回写本文。

## 架构总览

系统流量只由 sing-box 的 TUN 接管，SplitGate 只有 **sing-box 一个 sidecar**：

- **Cisco 出口**：sing-box 自带的 OpenConnect endpoint（`endpoints: [{type: "openconnect"}]`），不打包 openconnect.exe，不另建 VPN 网卡，不改系统路由。
- **WireGuard 出口**：sing-box 自带的 WireGuard endpoint。
- **Pangolin 出口**：~~“外部客户端”类型。官方 Pangolin 客户端负责登录、凭据和隧道；SplitGate 删掉它的全隧道路由、加一条最低优先级默认路由，再让 sing-box 的 `direct` 出口用 `bind_interface` 绑定它的网卡。~~
  **改法（维护者 2026-10-26 同意；第 0 阶段 V8 2026-10-27 实测通过，v0.21.0 实现）**：不用 Exit Node。官方 Pangolin 客户端照常只连 site（负责登录和凭据）；家里 VPN-Server 虚拟机（newt 所在的那台，PVE 上）跑一个 SOCKS5 代理（sing-box 1.14.4，用户名 + 密码）；SplitGate 的 `vpn` 出口 = sing-box `socks` 出口，用 `bind_interface: Pangolin` 经 Pangolin 网卡连到这个代理。不删、不加任何路由，组件 2 的 route_guard 不再需要。代理密码存凭据管理器。限制：经 SOCKS5 + Pangolin 的 UDP 不一定通（Xbox 联机 / 语音），登录、商店、Steam、Minecraft 登录都是 TCP。
- **所有出口都要能访问家里内网的设备**（维护者 2026-10-26 补充；例如 PVE 管理网页）：Cisco、WireGuard 用一个含家里网段的规则集（`ip_cidr`）送进 `vpn`，要服务器那一端允许访问内网；Pangolin 不开 Exit Node 时，官方客户端本来就有到 site 资源的路由。连接时要检查家里网段和本地网络有没有撞号（例如学校也用同一个 192.168.x.0/24）。v0.10.0–v0.26 用 Profile 的 `home_cidrs` 栏位，v0.27.0 起拿掉栏位，改用规则集（维护者 2026-10-30 定）。

&#91;embedded content: 架构总览 · 主程序、sing-box sidecar、三种出口\]

主程序本身不处理任何数据包，只负责生成配置、启停 sing-box、监视外部客户端的路由和显示状态。

## 技术栈与版本锁定

所有外部二进制都锁定到具体版本并记录校验和（`third_party/VERSIONS.md`）；sing-box 的配置格式在小版本之间也会变，不能用 latest。

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 应用外壳 | Tauri 2（Rust） | 进程管理、配置读写、凭据存取、路由监视、IPC |
| 前端 | React 18 + TypeScript + Vite | 状态管理用 zustand，UI 组件库自选（建议 shadcn/ui） |
| 分流核心 | sing-box 1.14.11（Tauri sidecar；2026-12-28 从 1.14.4 升级） | TUN 入站、按域名 / 程序分流、DNS 分流、Clash API、API 服务；同时提供 OpenConnect 和 WireGuard 出口 |
| Cisco 出口 | sing-box OpenConnect endpoint | 第 0 阶段 V3a 实测可用（AnyLink 服务器，账号密码 + 组别） |
| Pangolin 出口 | 官方 Pangolin 客户端（用户自己安装） | 需 Pangolin 服务器 1.24 及以上（Exit Node）；SplitGate 不打包它 |
| WireGuard 出口 | sing-box WireGuard endpoint | 不需要额外 sidecar |
| 虚拟网卡驱动 | sing-box TUN | 已核实（第 1 阶段实测）：便携版只附 `sing-box.exe` 就能建立 TUN，**不用另附 wintun.dll** |
| 凭据存储 | `keyring` crate | 对应 Windows 凭据管理器 |
| 安装包 | Tauri bundler，NSIS | 安装时以管理员身份写入程序目录 |

**备用做法**：sing-box 的 OpenConnect endpoint 遇到不支持的服务器时，退回打包 openconnect.exe + 自定义连接脚本（原规格做法 A，第 0 阶段跳过 V3b，**未实测**）。第 3 阶段评估结论（2026-10-26）：**现在不需要，不打包**，只在下面“第 3 阶段”列出的情况再考虑。

## 目录结构

```
splitgate/
├─ src/                      # 前端（React + TS）
│  ├─ pages/                 # 连接、规则、连接列表、日志、Profile、设置、关于
│  ├─ components/
│  ├─ store/                 # zustand：配置、连接状态、日志缓冲
│  └─ lib/ipc.ts             # 所有 Tauri invoke / listen 的类型封装
├─ src-tauri/
│  ├─ src/
│  │  ├─ main.rs
│  │  ├─ commands.rs         # 暴露给前端的 command
│  │  ├─ supervisor.rs       # 连接状态机
│  │  ├─ exits/              # ExitAdapter trait 与三种出口：cisco.rs、pangolin.rs、wireguard.rs
│  │  ├─ singbox.rs          # 配置生成（经 stdin 传入）、启动、Clash API / API 服务客户端
│  │  ├─ route_guard.rs      # 外部客户端网卡的路由处理与持续监视
│  │  ├─ block_detect.rs     # 拦截检测（证书签发者 / 证书链检查）
│  │  ├─ credentials.rs      # keyring 封装
│  │  ├─ config.rs           # profiles.json / rules.json 读写与校验
│  │  └─ cleanup.rs          # 启动时和断开后清理残留网卡、路由、进程
│  ├─ binaries/              # sidecar：sing-box
│  └─ tauri.conf.json
├─ third_party/              # 各组件版本、SHA256、许可证文本与来源说明
├─ docs/SPEC.md              # 本文档
└─ README.md
```

## 连接状态机

supervisor.rs 统一管理状态，前端只显示状态，不自行推断。同一时间只允许一次连接或断开操作，重复点击一律忽略。

&#91;embedded content: 连接状态机 · 7 个状态\]

- **“已连接”只在出口真正可用后才显示**：Cisco 要等 sing-box 报告隧道已建立（OpenConnect `tunnel established` / API 状态），WireGuard 要等第一次握手成功，Pangolin 要等官方客户端从 sing-box 启动造成的断线中恢复（见组件 6）。
- 连接中命中规则的流量要**快速失败**（直接拒绝），不能让程序卡在超时上。
- WireGuard 握手或 Cisco 连接在超时内没有成功时，提示“可能被当前网络阻挡（学校网络挡 WireGuard UDP 和 DTLS）”。
- 已连接时 sing-box 意外退出、或出口隧道断开，进入“错误”并先清理；开启自动重连时，清理完成后按指数退避重新进入“认证中”，最多 5 次。
  - v0.8.0 实现：等待重连时状态是“错误”加 `retrying: true`（界面显示黄色“等待重新连接”）；间隔 2、4、8、16、32 秒；期间按“连接”立即重连、按“断开”停止。设置 `auto_reconnect`（默认开）。
  - “出口隧道断开”的判断：连接期间每 60 秒经 `vpn` 出口测一次（和连接时同一个测试网址），连续 20 秒都不通就算断开。
  - 睡眠唤醒的判断：每 5 秒看一次时钟，一次跳过 25 秒以上就是刚睡醒（不用 Windows 电源通知）；之后马上测出口，60 秒内不通就算断开。2026-10-26 实测通过。
  - 网络变化（v0.11.1）：sing-box 的日志出现 “default interface”（它跟着物理网络换出口网卡）时马上测出口，30 秒内不通就算断开。维护者实测：v0.11.0 关掉 Wi-Fi 后最长约 80 秒仍显示“已连接”。v0.11.1 实测通过：关掉 Wi-Fi 后 30 秒内变成“等待重新连接”，“default interface” 日志字样确认有效。

## 组件规格

### 0. 出口适配器（exits/）

三种出口实现同一个 Rust trait，supervisor 和状态机只依赖这个 trait：

```rust
#[async_trait]
pub trait ExitAdapter {
    async fn start(&mut self, profile: &Profile, prompts: PromptChannel) -> Result<ExitReady>;
    async fn stop(&mut self) -> Result<()>;
    fn is_alive(&self) -> bool;
}

pub enum ExitReady {
    // Cisco、WireGuard：直接写进 sing-box endpoints
    SingboxEndpoint { config: serde_json::Value, vpn_dns: Vec<IpAddr> },
    // Pangolin：外部客户端的网卡，sing-box 用 direct + bind_interface；
    // bypass = 外部客户端自己的例外地址，必须排除在 TUN 之外，vpn-dns 也要避开
    ExternalInterface { ifname: String, vpn_dns: Vec<IpAddr>, bypass: Vec<IpAddr> },
}
```

singbox.rs 按 `ExitReady` 的种类生成 `vpn` 出口；状态机中的“等待网卡”只对外部客户端有效。

### 1. Cisco 出口（exits/cisco.rs，sing-box OpenConnect endpoint）

生成的 endpoint（字段名以 sing-box 1.14.4 为准）：

```json
{ "type": "openconnect", "tag": "vpn", "server": "<server>", "username": "<user>", "password": "<从 keyring 读出>",
  "auth_group": "<组别>", "no_udp": true, "bind_interface": "<出口网卡，可省略>" }
```

- **组别**（`auth_group`）：AnyLink 等服务器的登录表单有组别下拉框（例：Master Network）；不填时登录会卡在“等待认证”。
- **只用 TCP**（`no_udp`）：学校网络挡 DTLS，DTLS 超时会让连接慢 16–50 秒；学校默认开。家里路由器转发 UDP 8443 后可以在其他网络关掉。
- **出口网卡**（`bind_interface`）：VPN 外层连接固定走某张网卡（例：学校有线不通时走手机热点）；留空 = 系统自动。
- **登录表单**：服务器额外要求的输入（组别、MFA）通过 sing-box 的 **API 服务**（`services: [{type: "api"}]`，gRPC）读取和回答，对应 IPC 的 `prompt` / `answer_prompt`。API 只听 127.0.0.1，端口和 secret 每次随机生成，不写进文件。
- 密码只存在 keyring，只经 stdin 传给 sing-box（见组件 3）。
- 首次连接遇到未知服务器证书时的处理方式（指纹确认、固定证书）**待核实**：第 0 阶段的服务器证书受信任，没有测到。
- MVP 不做 MFA（当前服务器只要账号密码 + 组别）；Duo / SAML 留到第 3 阶段。
- **组别下拉选择、保存前测试登录（v0.16.0，维护者 2026-10-26 要求，`exits/cisco.rs`）**：用 AnyConnect 的 XML 登录本身——POST `type="init"` 拿到登录表单，`<select name="group_list">` 的选项就是组别；POST `type="auth-reply"`（账号、密码、`<group-select>`）回 `type="complete"` / `<session-token>` 就是登录成功，回带 `<error>` 的表单是被拒绝，回别的表单是还要额外验证（MFA）。不建立隧道、不改网络。经 PowerShell `Invoke-WebRequest`（证书由 Windows 判断），密码只经 stdin 交给它。测试登录会在服务器上留下一个没用到的会话，等服务器自己过期。**待核实**：实际 AnyLink 服务器的回应格式（照 AnyLink 的模板和 openconnect 的做法写的）。

### 2. 外部客户端出口的接法（route_guard.rs）

> 改用 SOCKS5 代理（见架构总览“Pangolin 出口”）后不再需要；V8 通过后删掉本节。保留作为第 0 阶段 V7 的记录。

适用于 Pangolin（以及以后任何“自己建网卡的 VPN 客户端”）。Windows 实测规则：

1. **删除全隧道路由**：Pangolin 开 Exit Node 时会在它的网卡上加 `0.0.0.0/1` 和 `128.0.0.0/1`，要删掉。
2. **加一条最低优先级的默认路由**：`0.0.0.0/0`，接口跃点 9999，只放 ActiveStore（重启即失效）。原因：Windows 上 `bind_interface`（IP_UNICAST_IF）**要求该网卡上有覆盖目标的路由**，否则直接报“网络不可达”；跃点最低，一般程序不会选它。
3. **持续监视**（每 5 秒）：外部客户端重连、换 Exit Node 会把全隧道路由加回来，发现就再删；网卡消失就进入“错误”。
4. **例外地址**：读取外部客户端加在物理网卡上的 /32 例外路由（Pangolin 实测：它的服务器、site 端点、家里 IP、物理网卡的 DNS 1.1.1.1），全部加进 TUN 的 `route_exclude_address`，避免外部客户端自己的封包被 sing-box 吸进去形成回环。
5. **断开时**：只撤销 SplitGate 自己加的低优先级路由；全隧道路由不补回，由用户在官方客户端里断开 / 重连恢复。cleanup.rs 只处理自己加的路由，**不碰外部客户端的网卡和 DNS**。

### 3. sing-box 配置生成（singbox.rs）

每次连接都由 profile、规则和出口信息在内存中生成配置，**经 stdin 传给 sing-box**（`sing-box check -c stdin`、`sing-box run -c stdin`），含密码的配置不落盘。Windows 写 stdin 时会在前面加 UTF-8 BOM，要去掉。sing-box 的 stderr 逐行读出当日志（密码、secret 脱敏）。

- `inbounds`：一个 `tun`，网卡名 `SplitGate-TUN`，`auto_route`、`strict_route`，地址 `172.19.0.1/30` + `fdfe:dcba:9876::1/126`（保留 IPv6 地址，防止 IPv6 流量绕过 TUN）；外部客户端出口时加 `route_exclude_address`。
- `outbounds`：`direct` 走本地；Pangolin 时另有 `vpn` = `direct` + `bind_interface: <外部网卡>`。Cisco、WireGuard 的 `vpn` 是 endpoint。
- `route.rules`：依次 `sniff` → `hijack-dns` → `ip_version: 6` 拒绝 → rules.json 生成的规则指向 `vpn`：`process_path` 一条、`process_name` 一条（**分开写**：sing-box 对同一条规则里的这两项是“且”，v0.24.1 修正），`domain_suffix` / `domain_keyword` / `ip_cidr` 合成一条（这三项在同一条里是“或”）；`final` 是 `direct`；开启 `auto_detect_interface`，有程序规则时开启 `find_process`。
- `dns`：`strategy: ipv4_only`。
  - `local`：**不用 sing-box 的 `local` 类型**（它读系统 DNS 列表，外部客户端的 DNS 会排在最前面而导致超时），改用物理网卡自己的 DNS 服务器（`udp`，连接时从默认网卡读取）。
  - `vpn-dns`：Cisco 用服务器下发的 DNS（sing-box `openconnect` DNS 类型 + `accept_default_resolvers`）；WireGuard 用 `.conf` 的 `DNS`；Pangolin 用设置的公共 DNS（默认 9.9.9.9），并**避开外部客户端的例外地址**。detour 到 `vpn`。
  - 命中规则的域名用 `vpn-dns`，其余用 `local`。Pangolin 资源别名的域名后缀交给 Pangolin 自己的 DNS（100.96.128.1，经 `vpn`）解析，否则 `hijack-dns` 会让这些别名解析不到。
- `experimental.clash_api`：只听 127.0.0.1 的随机端口，随机 secret，供连接列表页使用。
- `services`：Cisco 出口时加 `api` 服务（见组件 1）。
- 防回环：VPN 服务器地址固定走 `direct`。
- **两个出口**（v0.28.0，第 0 阶段 V9 实测 Cisco + WireGuard 通过）：第一个出口照旧是 `vpn` / `vpn-dns`，第二个是 `vpn-2` / `vpn-dns-2`（`singbox::build_config_multi`）。所有出口的服务器地址先固定走 `direct`，再依次放第一个、第二个出口的规则，同一个域名或网段两边都有时第一个优先。`local` DNS：哪个出口要求（Pangolin）就用它的。
- 先 `check` 通过才 `run`。

### 4. 凭据（credentials.rs）

- 服务名 `SplitGate`，账户键为 `<profile_id>:<user>`。存 Cisco 密码、WireGuard 私钥。
- 删除 profile 时同步删除凭据。
- 日志、错误信息、诊断包中一律不输出密码、cookie、secret、私钥。
- 诊断包（v0.9.0，`diagnostics.rs`）：设置文件夹 `diagnostics\SplitGate-diagnostics-<时间>.zip`，用 PowerShell `Compress-Archive` 打包。内含最近 7 天日志、三个设置文件、使用中 Profile 的 sing-box 配置（凭据换成 `***`）、网络状态、摘要。写入前：JSON 里 `password` / `private_key` / `pre_shared_key` / `secret` / `token` 一律换成 `***`；凭据管理器里存的每个密码 / 私钥在所有文件里搜一遍换成 `***`；服务器、账号、WireGuard 对端主机名、`%USERPROFILE%`、Windows 用户名换成代号（仓库是公开的，诊断包可能贴出去）。

### 5. 权限

- TUN 和改路由都需要管理员权限。MVP（到 v0.17.x）在应用清单里要求 `requireAdministrator`，启动时弹一次 UAC；v0.18.0 起清单是 `asInvoker`（见下面第 5 点）。
- 后续版本改为安装一个 Windows 服务负责启停核心，界面以普通权限运行，两者通过命名管道通信。
- **Windows 服务的做法（维护者 2026-10-26 同意，第 3 阶段）**：
  1. 还是一个 exe：`SplitGate.exe --service` 是服务模式，不另做程序（版本号、打包都只有一份）。
  2. 设置页“安装后台服务 / 移除后台服务”：安装时弹一次 UAC，之后打开 SplitGate 不再要求管理员。便携版搬了位置时，像开机自启一样提示“改成这一个”。
  3. 服务以 LocalSystem 运行，读不到使用者的凭据管理器：每次连接由界面读出密码 / 私钥，经命名管道交给服务，服务只放在内存里。
  4. 命名管道的权限只给“安装服务的那个 Windows 用户”和 Administrators。
  5. 没装服务时照旧：以管理员身份运行也能用。正式版清单改成 `asInvoker`；没装服务又不是管理员时，连接按钮旁提示“安装后台服务”或“以管理员身份重新打开”。
  6. 分三个版本：服务骨架 + 命名管道 + 安装 / 移除（v0.15.0）→ 连接状态机搬进服务（v0.17.0）→ 开机自启改成普通权限启动（v0.18.0，不再用最高权限的任务计划）。（v0.16.0 插进了 Cisco 组别下拉与测试登录，维护者 2026-10-26 要求。）
  - v0.15.0 做法（`service.rs`）：服务名 `SplitGateService`（和开机自启的任务计划 `SplitGate` 分开），命令行 `"<exe>" --service --allow-sid <安装者 SID>`，自动启动。管道 `\\.\pipe\SplitGate`，SDDL `D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;<安装者 SID>)`，拒绝远程连接；协议是一行一个 JSON（现在只有 `ping`）。用 `windows-sys` 的 Services / Pipes / Authorization 功能，不加依赖。服务日志 `data\logs\service-*.log`。
  - v0.17.0 做法（`service.rs` 服务端、`remote.rs` 界面端、`backend.rs` 选择由谁连接）：
    - 服务里跑整个状态机（`supervisor.rs` 不改流程，只把“推给界面”改成推给管道）：建配置、sing-box、等隧道、健康检查、自动重连。配置由服务自己从 `data\` 生成，界面不能塞配置给服务（否则可以借 sing-box 以 SYSTEM 写任意文件）。
    - 管道协议加 `hello`（订阅状态 / 日志事件）、`connect`（profile_id + 密码 / 私钥）、`disconnect`；事件行带 `event`，回复行带 `ok`。
    - **每条管道连接只由一个线程使用**（v0.17.1 修正）：管道句柄是同步的，Windows 会把同一个句柄上的读写排队，写要等正在进行的读结束；v0.17.0 一个连接上同时有读线程和写线程，回复永远写不出去（“后台服务没有回应”）。现在界面开两条连接：命令连接（写请求、读回复，同一线程）和事件连接（发 `hello` 后只读）；服务端每条连接一个线程，事件连接从 `hello` 起只写（状态机只把事件放进通道，慢的界面不会卡住它），每 30 秒写一行 `{}` 心跳，好发现已经关掉的界面。
    - 防冒充：界面打开管道后用 `GetNamedPipeServerProcessId` 取对方进程编号，和服务管理器 `QueryServiceStatusEx` 给的 `SplitGateService` 进程编号比较，不一样就不用、不交密码。
    - 密码：界面从凭据管理器读出、经管道交给服务；服务只放在内存（自动重连要用），断开、放弃重连、等待重连时按断开都会清掉。服务里照样做日志脱敏。
    - 发起连接的那个界面断开管道（关掉或被结束）→ 服务断开并清理（取代原来的 Job Object 行为）；服务停止时 `supervisor::shutdown()`。
  - v0.18.0 做法（`elevate.rs`）：清单改 `asInvoker`。不是管理员时，要管理员的那一步（安装 / 移除服务、建或删以最高权限启动的开机自启任务）由同一个 exe 以 `runas` 重新启动来做：`SplitGate.exe --admin-task <步骤> … --result <临时文件>`，只做这一步、把结果写进临时文件、退出，不启动界面也不做单实例检查；界面等它结束（最多 10 分钟，等使用者回答 UAC），读结果。安装服务时把**界面这个用户**的 SID 当参数传过去（回答 UAC 的可能是另一个管理员帐号）。“以管理员身份重新启动”：`runas` 启动 `SplitGate.exe --wait-pid <旧进程>`，旧的马上退出，新的等旧的消失再做单实例检查。开机自启：有可用的服务时任务用 `LeastPrivilege`（普通权限），没有时用 `HighestAvailable`；两者和现状不符时设置页提示“按现在的情况重新设置”。不是管理员又没有可用的服务时，顶部提示两条路（去设置页安装服务 / 以管理员身份重新启动）；托盘“连接”照样能按，失败时打开窗口显示原因。
  - v0.20.0 做法（服务更安全）：服务以 SYSTEM 运行，不能执行普通权限就能换掉的文件。安装时把 `SplitGate.exe`、`sing-box.exe` 复制到 `%ProgramFiles%\SplitGate\`（`paths::service_dir()`，只有管理员能改；被占用的旧文件先改名，同 `updater::replace_files`），服务命令行 `"<ProgramFiles>\SplitGate\SplitGate.exe" --service --allow-sid <SID> --app "<那一份 SplitGate.exe>"`；服务按 `--app` 找设置和日志（`paths::app_dir()`）。设置页：`--app` 和这一份不同 →“改成这一个”；服务回报的版本和界面不同（`outdated`）→ 不用它连接，提示“更新后台服务”；没有 `--app`（v0.15–v0.19 装的）→ 提示“重新安装”。在线更新时（服务是新装法）连同服务那一份一起换。移除时只删它放进去的两个文件，文件夹空了才删。服务设了失败恢复：被结束或当掉 5 秒后由 Windows 重新启动（第三次起 60 秒），启动时的清理让网络恢复，界面不是管理员也一样。清理脚本认得这两个位置的 sing-box。
    - 连接列表、流量、拦截检测仍在界面：服务在“已连接”事件里附上 Clash API 的端口和 secret（只听 127.0.0.1），界面直接读。
    - 日志：服务写进同一个 `data\logs\splitgate-*.log`，同时推给界面显示；界面不重复写。
    - 服务不能用（没装、没运行、指向别的位置）时，界面自己连接，和以前一样要管理员；界面自己连接期间不会叫服务再连一次。

### 6. Pangolin 出口（exits/pangolin.rs，v0.21.0，第 0 阶段 V8）

不用 Exit Node，经 Pangolin 连到家里的 SOCKS5 代理（V7 的 Exit Node 做法和它的路由处理不再使用，记录在 `docs/phase0-findings.md`）。**不运行 Olm 或 Pangolin CLI**：实测都必须装成 Windows 服务，会把 Secret 写进文件、事件日志或注册表。

前提（维护者做一次）：
- 官方 Pangolin 客户端已安装、登录；SplitGate 不读、不存它的 Secret。Pangolin 后台**关掉 Exit Node**。
- 家里 VPN-Server 虚拟机跑代理：`phase0/v8-pangolin-socks/server/install-socks.sh <虚拟机内网 IP> -y`（sing-box 1.14.4，systemd 服务 `splitgate-socks`，用户名 + 随机密码，只开一个端口）。虚拟机的 IP（或网段）是 Pangolin site 的资源，Windows 才会经 Pangolin 网卡去它那里。

Profile（`pangolin` 子对象）：`interface`（默认 `Pangolin`）、`proxy_host`（IPv4）、`proxy_port`（默认 1080）、`proxy_user`（默认 `splitgate`）、`vpn_dns`（默认 `9.9.9.9`）；代理密码在凭据管理器 `<profile_id>:pangolin-proxy`。

连接时：
1. “检查”一步（只读 PowerShell）：网卡存在且已连接，否则停下并提示先在官方客户端连接；去 `proxy_host` 的路由要经过这张网卡，否则提示把它加进 site 资源；网卡上有全隧道路由（Exit Node 还开着）→ 连接页黄色提示。
2. sing-box 配置：`vpn` = `socks` 出口（不是 endpoint）+ `bind_interface: <网卡>`；`vpn-dns` = TCP `vpn_dns[0]` 经 `vpn`；`local` DNS 用物理网卡（有默认路由、不是 Pangolin / SplitGate 的网卡）的第一个 IPv4 DNS，读不到用 1.1.1.1（Windows 把 Pangolin 的 DNS 排在前面，不能用系统解析）。不加、不删任何路由。
3. 照常经 `vpn` 做测试，成功才“已连接”；失败时说明可能的原因（客户端没连、代理没跑、密码错）。V8 时没有看到官方客户端因 sing-box 启动而断线（维护者 2026-10-27 定暂时以没有影响为准）。

家里内网：site 资源的网段由官方客户端自己的路由送进 Pangolin，不经 SplitGate 也能到。限制：经 SOCKS5 + Pangolin 的 UDP 不一定通（Xbox 联机 / 语音）。

### 7. WireGuard 出口（exits/wireguard.rs）

- 用户导入标准的 `.conf` 文件（或粘贴内容），程序解析成 sing-box 的 `wireguard` endpoint；私钥存进 keyring，不留在 profiles.json。
- `allowed_ips` 固定写 `0.0.0.0/0`、`::/0`，忽略 `.conf` 里的 `AllowedIPs`，分流完全由规则决定。
- 以 `.conf` 里的 `DNS` 作为 `vpn-dns`。
- 学校有线网络挡 WireGuard UDP（实测只有手机热点能通）；握手超时要按状态机的提示处理。

### 8. 拦截检测（block_detect.rs）

学校的 Fortinet 是 **SSL 深度检测 + 按网址（SNI）拦截**：被拦截的网站拿到 Fortinet 自签、不受信任的证书；DNS 不拦截（DHCP 给 1.1.1.1 / 8.8.8.8，被拦截的域名都能正常解析）。拦截名单会变，固定清单不够。

- 对“直连”流量中 TLS 握手失败、或证书签发者是 Fortinet / 证书链不受信任的域名，记成“疑似被拦截”。
- 界面提示：“这个网址被当前网络拦截，要不要加进规则？”，一键加进某个规则集。
- 检测只读，不改任何连接。
- **检测方式（v0.7.0 定）：主动做一次 TLS 握手。** sing-box 的 info 日志只有 IP，没有域名，被动看日志判断不了。做法：连接列表每秒读一次 Clash API，挑出“直连 + TCP 443 + 有域名”的新连接，由 SplitGate 用 Windows PowerShell 的 `SslStream` 对这个域名握手一次（和 `phase0\v5-block-probe\probe.ps1` 一样，只用 IPv4），证书由 Windows 自己的信任列表判断。不加第三方依赖。
  - 签发者或根证书含 Fortinet → “证书被 Fortinet 换掉”；证书链不受信任 → “证书不受信任”；TCP 通但握手失败 → “握手失败（不一定是拦截）”；只有名称不符或 TCP 不通 → 不下结论。之后检查正常的会从列表拿掉。
  - 每次连接每个域名只查一次，最多 300 个；每批 6 个，每个最多 3 秒连接 + 4 秒握手。结果只放在内存，关掉 SplitGate 就清掉。
  - 很短的连接（被拦截的程序拿到坏证书马上断开）可能在两次读取之间就结束了，但程序通常会重试，一般还是能抓到。**待核实**：在学校网络下实测。

## 网络策略

- **分流期间只用 IPv4**：DNS `ipv4_only` + 拒绝 IPv6 流量。本机只有手机热点有 IPv6，选有线当出口时 IPv6 本来就不通；Pangolin Exit Node 也不接管 IPv6。
- 学校网络：挡 WireGuard UDP、挡 Cisco DTLS；Cisco 的 DTLS 在手机热点上也失败（多半是服务器那边没转发 UDP 8443）。
- 结束后恢复上网的时间实测 0.7–12.3 秒，不稳定：断开和崩溃后都要**主动清理并检查**（cleanup.rs），不能只靠进程退出。

## 数据模型

配置存放在 `SplitGate.exe` 旁边的 `data\` 文件夹（维护者 2026-10-26 定，v0.12.0 起；之前是 `%APPDATA%\SplitGate\`），均为 JSON，并带 `version` 字段，方便以后迁移。日志（`data\logs\`）、诊断包（`data\diagnostics\`）也在这里；`SPLITGATE_HOME` 环境变量可以改到别处（开发和测试用）。

- 搬家：v0.12 启动时，`data\` 里还没有的 `profiles.json` / `rules.json` / `settings.json` 从 `%APPDATA%\SplitGate\` 复制过来；旧文件夹不动、不删，日志会记下复制了哪些。
- 不在 `data\` 的：密码 / 私钥（Windows 凭据管理器）；WebView2 的缓存和界面主题（`%LOCALAPPDATA%\SplitGate\`，由 Tauri 管）；开机自启（任务计划程序）。
- 每一份 SplitGate.exe 各有自己的 `data\`（例如仓库根目录那份和 `portable\SplitGate\` 那份是两套设置）。打包脚本重建便携版时保留 `data\`，zip 不包含它。
- 以后改成 Windows 服务 + 安装到 Program Files 时，普通权限写不进程序文件夹，到时要重新决定位置（见组件 5）。

**profiles.json**：VPN 连接配置（不含密码）

```json
{
  "version": 1,
  "active": "school-vpn",
  "second": "home-wg",
  "profiles": [
    {
      "id": "school-vpn",
      "type": "cisco",
      "name": "Cisco 出口",
      "ruleset_ids": ["xbox", "home-lan"],
      "cisco": { "server": "vpn.example.com", "user": "user01", "auth_group": "Master Network", "no_udp": true, "bind_interface": null, "mfa": "none" }
    },
    {
      "id": "home-pangolin",
      "type": "pangolin",
      "name": "Pangolin 家里出口",
      "ruleset_ids": ["xbox", "minecraft", "steam"],
      "pangolin": { "interface": "Pangolin", "proxy_host": "192.168.1.20", "proxy_port": 1080, "proxy_user": "splitgate", "vpn_dns": ["9.9.9.9"] }
    },
    {
      "id": "home-wg",
      "type": "wireguard",
      "name": "WireGuard 家里出口",
      "ruleset_ids": ["xbox"],
      "wireguard": { "address": ["10.8.0.2/32"], "peer": { "endpoint": "home.example.com:51820", "public_key": "..." }, "dns": ["10.8.0.1"], "mtu": 1420 }
    }
  ]
}
```

`type` 决定使用哪个 ExitAdapter，并只读取同名的子对象。`second`（v0.28.0，可省略）：和 `active` 同时连的第二个出口，不能等于 `active`；把它设为 `active` 时清掉，删掉 `active` 时它顶上。WireGuard 的 `bind_interface`（v0.28.0，可省略）：WireGuard 封包走的网卡（例如手机热点；学校网络挡 WireGuard UDP，见第 0 阶段 V2、V9）。`home_cidrs`（v0.10.0–v0.26，家里内网网段）已拿掉：v0.27.0 起读到它时，每一组不同的网段变成一个规则集（`id` 为 `home-lan`、`home-lan-2`……，名称“家里内网”，只有 `ip_cidr`），在原来的 Profile 里勾选，再清掉这个栏位（`rules::migrate_home_cidrs`；界面启动时和每次连接前各跑一次，后台服务先连接也不会漏）。连接时把勾选的规则集里所有 `ip_cidr` 和本机各网卡的 IPv4 网段比较，重叠就在“已连接”状态里带 `warnings` 提示（那时流量会留在本地网络）。Cisco 的 `mfa` 取值为 `none` / `duo-push` / `saml`（MVP 只有 `none`）；`bind_interface` 为 `null` 表示系统自动。Cisco 密码、WireGuard 私钥、Pangolin 的家里代理密码存在 keyring。同一时间只有 `active` 指向的出口生效。

**rules.json**：规则集（v0.27.0 起没有内置预设，新的 rules.json 是空的；旧版本复制进来的 Xbox / Minecraft / Steam 留着，当普通规则集，可以删）

```json
{
  "version": 1,
  "rulesets": [
    {
      "id": "xbox",
      "name": "Xbox",
      "enabled": true,
      "domain_suffix": ["xboxlive.com", "xbox.com", "xboxservices.com", "gamepass.com", "xboxab.com", "playfabapi.com"],
      "domain_keyword": [],
      "process_path": [],
      "process_name": [],
      "ip_cidr": []
    },
    {
      "id": "minecraft",
      "name": "Minecraft",
      "enabled": true,
      "domain_suffix": ["minecraft.net", "xboxlive.com"],
      "domain_keyword": [],
      "process_path": [],
      "process_name": [],
      "ip_cidr": []
    },
    {
      "id": "steam",
      "name": "Steam",
      "enabled": true,
      "domain_suffix": ["steampowered.com", "steamcommunity.com", "steamserver.net", "steamstatic.com", "steamcdn-a.akamaihd.net"],
      "domain_keyword": [],
      "process_path": [],
      "process_name": [],
      "ip_cidr": []
    }
  ]
}
```

- 第 0 阶段 V5 实测：`xboxlive.com`、`xbox.com`、`minecraft.net`、Steam 这几项都被学校拦截，加进规则后 PrismLauncher 和 Steam 都能登录。`steamcdn-a.akamaihd.net` 只放这一个主机名，**不要放整个 `akamaihd.net`**。
- 程序规则优先用 **`process_path`（完整路径）**：`javaw.exe` 这类名字很多程序共用，按名字会误伤（V6 实测只用路径就能让 PrismLauncher 登录）。预设里不放路径（每台电脑不同），由用户在界面上从正在运行的程序里挑。（以下三条是 v0.26 以前内置预设的依据，留作参考。）
- Xbox App 的进程名（2026-10-26 实测）：`XboxPcApp.exe`（主程序）、`XboxPcAppFT.exe`，已补进预设。都在 `C:\Program Files\WindowsApps\Microsoft.GamingApp_<版本>\` 下，路径带版本号，所以用程序名不用路径。`gamingservices.exe`（下载和安装游戏）、`GameBar.exe` 没有放进预设。

- **订阅**（v0.26.0，`subscription.rs`，维护者 2026-10-28 定）：规则集可以带 `"subscription": { "url", "skip_ads", "interval_hours", "updated_ms", "count", "skipped", "error" }`。`interval_hours`：自动更新间隔，界面可选 1 / 6 / 12 / 24 / 72 / 168（默认）/ 720 小时，0 = 只手动（维护者 2026-10-28 要求可自行设定）。`url` 是 https 网址，或 v2fly domain-list-community 的列表名（展开成 `raw.githubusercontent.com/v2fly/domain-list-community/master/data/<名字>`）。下载的域名存在 `sub_domain_suffix` / `sub_domain_keyword`，和手填的分开；改了地址或广告开关就清空、重新下载。经 PowerShell 下载（每个文件 ≤5 MB），逐行认 v2fly（`full:`、`domain:`、`keyword:`、`include:`，`regexp:` 跳过，`@ads` 可跳过）、一行一个域名（`*.`、`.`、`+.` 前缀）、Clash（`DOMAIN-SUFFIX` / `DOMAIN` / `DOMAIN-KEYWORD`，其他类型跳过），`full:` / `DOMAIN` 当后缀用。`include:` 从同一个文件夹读，最多 30 个文件；合计最多 2 万条，超过就不用。只加域名规则。下载失败保留旧列表、记下原因。界面开着时启动 1 分钟后检查一次，之后每 10 分钟，超过各自间隔的就更新；更新后发 `rules_updated` 事件，窗口重新读规则，改到使用中的规则集时提示重新连接。

**settings.json**：设置页（v0.5.0 起）

```json
{ "version": 1, "auto_connect": false, "auto_reconnect": true, "singbox_log_level": "info", "tun_ipv4": "172.19.0.1/30" }
```

- `singbox_log_level` 只能是 `info` / `debug` / `trace`：状态机靠 info 级的 “tunnel established” 判断隧道建立，不能更安静。
- `tun_ipv4` 是私有 IPv4 主机地址 + /8–/30 前缀。文件坏了或值不对时，连接照用默认值，不阻止连接。
- 开机自启不存在这里：以任务计划程序里名为 `SplitGate` 的任务（登录时、参数 `--autostart`；有后台服务时普通权限，没有时最高权限，v0.18.0 起）为准。
- 主题是界面偏好，存在 WebView 的 localStorage，避免启动时闪一下。

## Tauri IPC 接口

前端只通过 `src/lib/ipc.ts` 调用后端，类型和 Rust 端保持一致（建议用 `specta` 或 `ts-rs` 自动生成）。

**Commands（前端调用）**

| Command | 参数 | 返回 |
| --- | --- | --- |
| `list_profiles` | 无 | Profile\[\] |
| `save_profile` | Profile, secret? | 无（secret = Cisco 密码或 WireGuard 私钥） |
| `delete_profile` | id | 无 |
| `set_second_profile` | id 或 null | ProfilesView（v0.28.0：同时连的第二个出口） |
| `list_rulesets` | 无 | RuleSet\[\] |
| `save_ruleset` | RuleSet | 无 |
| `list_running_processes` | 无 | {name, path}\[\]（给“加程序”用） |
| `list_interfaces` | 无 | 网卡列表（给“出口网卡”“外部客户端网卡”用） |
| `connect` | profile\_id | 无（进度通过事件推送） |
| `disconnect` | 无 | 无 |
| `get_status` | 无 | Status |
| `answer_prompt` | prompt\_id, value | 无（登录表单、证书确认） |
| `get_connections` | 无 | Connection\[\]（经 Clash API） |
| `close_connection` | conn\_id | 无 |
| `list_blocked` | 无 | 疑似被拦截的域名列表 |
| `dismiss_blocked` | host | 列表（这次运行期间不再提示这个域名） |
| `clear_blocked` | 无 | 列表（清空） |
| `export_diagnostics` | 无 | 文件路径（日志打包，已脱敏） |
| `show_diagnostics` | path | 无（在资源管理器里选中这个诊断包） |

**Events（后端推送）**

| Event | 内容 |
| --- | --- |
| `status_changed` | 新状态、原因、时间戳 |
| `prompt` | 需要用户输入的内容：登录表单字段、证书确认 |
| `log` | 来源（sing-box / route-guard / app）、级别、文本 |
| `traffic` | 每秒上下行速率，分 vpn 和 direct |
| `blocked_detected` | 新发现的疑似被拦截域名 |

## UI 页面

布局沿用 Bluewhale 的思路：左侧导航，顶部固定一个连接按钮和当前 profile 选择器；默认深色主题，支持跟随系统。界面文字使用简体中文，文案集中放在一个文件里，方便以后加英文。

| 页面 | 内容 | 阶段 |
| --- | --- | --- |
| 连接 | 大号连接按钮、状态、当前出口 IP（定时刷新）、VPN 内网 IP、上下行速率、已连接时长 | MVP |
| 规则 | 规则集列表与开关；编辑域名后缀、关键字、程序路径（从运行中的程序里挑）、程序名、IP 段；订阅 | MVP |
| 连接列表 | 实时连接：程序、域名、出口（vpn / direct）、流量；可筛选、可关闭单条连接、一键加规则 | 第 2 阶段 |
| 拦截提示 | 疑似被拦截的域名，一键加进规则 | 第 2 阶段 |
| 日志 | 按来源和级别筛选，支持暂停滚动、复制、导出诊断包 | MVP |
| Profile | 先选出口类型，再显示对应表单。Cisco：服务器、账号、密码、组别、只用 TCP、出口网卡；Pangolin：家里代理的 IP、端口、用户名、密码、官方客户端网卡名、vpn-dns（附“先在官方客户端连接，不用开 Exit Node”的说明）；WireGuard：导入 .conf | MVP（Pangolin v0.21.0） |
| 设置 | 开机自启、启动后自动连接、主题、sing-box 日志级别、TUN 网段 | MVP |
| 关于 | 版本、组件版本、许可证与第三方声明 | MVP |
| 流量画布 | 用 React Flow 显示“应用 → 规则 → 出口”的可视化图：中间一列是规则集名（前端按规则集内容再比一次；家里内网单独一个），每 2 秒刷新，只画流量最大的 15 个程序 | 第 3 阶段（v0.11.0） |

**交互要点**

- 连接过程中，按钮显示当前步骤（认证中、等待隧道、启动分流、等待外部客户端恢复），失败时显示原因和“查看日志”入口。
- 需要回答登录表单或确认证书时，弹出模态框，用户回答后调用 `answer_prompt`。
- 系统托盘：图标颜色表示状态；右键菜单提供连接、断开、打开主窗口、退出。关闭窗口时缩到托盘，不断开连接。

## 错误处理与清理

最重要的一条：任何情况下都不能让用户的电脑断网。sing-box 的 TUN 接管了系统路由，如果它残留而出口已断，流量会被导进一个不存在的出口。

| 情况 | 处理 |
| --- | --- |
| Cisco 认证失败 | 停 sing-box，停在“已断开”，显示服务器返回的原始错误，不重试 |
| Cisco 隧道断开（sing-box 仍在跑） | 规则流量快速失败；按设置决定是否重连（指数退避，最多 5 次） |
| WireGuard 握手超时 | 提示“可能被当前网络阻挡”，停 sing-box |
| sing-box `check` 不通过或启动失败 | 显示错误；配置不落盘，诊断包里附脱敏后的配置 |
| sing-box 运行中退出 | 状态改为“错误”，执行清理 |
| 外部客户端网卡消失 / 全隧道路由被加回 | 网卡消失 → “错误”并停 sing-box；路由被加回 → 自动再删并记日志 |
| 外部客户端 60 秒内没从断线中恢复 | 视为失败，停 sing-box，撤销自己加的路由 |
| 应用被强制结束或崩溃 | 下次启动时 cleanup.rs 结束残留的 sing-box，移除 `SplitGate*` 网卡和对应路由，撤销自己加在外部网卡上的低优先级路由 |
| 系统睡眠后唤醒 | 检测出口是否仍然可用，不可用则走重连流程 |

- sing-box 放进 Windows Job Object，并设置 `KILL_ON_JOB_CLOSE`，主进程一退出它就结束。
- 断开顺序固定为：先停 sing-box（恢复系统路由），再撤销外部网卡上的路由，最后跑一次清理检查。
- 所有用户可见的错误都附带“复制详情”按钮。

## 授权合规

Bluewhale 只用来参考产品形态，不复制它的代码、图标、名称或文案。许可证已于 2026-10-26 到各项目核实，详见 `third_party/VERSIONS.md`。

| 组件 | 许可证 | 要求 |
| --- | --- | --- |
| SplitGate 自身 | MIT（维护者 2026-10-26 定，仓库根目录 `LICENSE`） | 便携版 zip 附在 `licenses\SplitGate-LICENSE.txt` |
| sing-box | GPL-3.0-or-later，**附加条款：不得使用 sing-box 的名称或暗示与它有关联** | 作为独立进程分发；附带许可证文本，注明来源和版本，提供源码链接；产品名、安装包、界面文字不用 sing-box 的名字 |
| Wintun | WireGuard LLC 的预编译二进制许可 | 只有在需要另附 wintun.dll 时适用：不修改 DLL，随使用它的软件一起分发 |
| openconnect | LGPL-2.1 | 只在启用备用做法时适用 |
| 官方 Pangolin 客户端 | — | 不打包，由用户自己安装 |
| 前端依赖 | 多为 MIT | 构建时生成第三方许可证清单 |

不再打包 Olm（AGPL-3.0），许可证负担变小。

（v0.22.0 起关于页不再显示使用提醒，维护者 2026-10-27 定：这是维护者自己的 VPN，自己用。许可证全文编进程序，关于页“许可证”弹窗显示，`licenses\` 文件夹照旧随附。）

## 开发阶段与验收标准

共分四个阶段，每个阶段结束都要能实际使用，并通过列出的验收项。

### 第 0 阶段：技术验证（已完成，2026-10-26；详见 `docs/phase0-findings.md`）

- [x] V0 环境与版本锁定（sing-box 1.14.4 等，SHA256 记在 `third_party/VERSIONS.md`）
- [x] V1 sing-box TUN 全直连，结束后网络恢复
- [x] V2 sing-box WireGuard endpoint（只在手机热点上通；学校有线挡 WireGuard UDP）
- [x] V3a sing-box OpenConnect endpoint 连上 AnyLink 服务器（`auth_group` + `no_udp` 全自动）
- [ ] ~~V3b openconnect.exe + 自定义连接脚本~~（维护者定跳过，2026-10-26）
- [x] V4 VPN 外层连接固定走指定网卡（`bind_interface`）
- [x] V5 按域名分流绕过学校 Fortinet 拦截；PrismLauncher、Steam 登录成功
- [x] V6 按程序路径分流；PrismLauncher 登录成功
- [x] V7 Pangolin：官方客户端 + 删全隧道路由 + 低优先级默认路由 + `bind_interface`，规则流量从 Exit Node 出去
- [x] 核实各组件许可证
- 原规格“`bind_interface` 在没有该网卡路由时仍能送进隧道”：**实测不成立**（见组件 2）。

### 第 1 阶段：MVP

- [x] Tauri 项目骨架、sing-box sidecar 打包、管理员权限清单（v0.1.0）
- [x] profile 与凭据管理、规则集管理、内置 Xbox / Minecraft / Steam 预设；实现 Cisco 和 WireGuard 两种出口（v0.2.0–v0.4.0；ExitAdapter trait 还没抽出，见 `docs/progress.md`）
- [x] 配置经 stdin 传入、连接状态机（含“出口真正可用才显示已连接”）、错误处理与清理（v0.4.0；2026-10-26 Cisco / WireGuard 真正连接、重连 20 次、强制结束、自动重连都实测通过）
- [x] 连接页、规则页（含从运行中的程序挑选）、日志页、Profile 页、设置页、关于页、系统托盘（v0.5.0；托盘右键菜单、开机自启 2026-10-26 实测通过）

进度记录：`docs/progress.md`。

**验收**

- [x] 点一次按钮完成连接，Xbox App 能登录、浏览商店、打开 Game Pass；PrismLauncher、Steam 能登录（学校网络，维护者 2026-10-27 实测通过）
- [x] 连接期间，非规则流量的出口 IP 仍是学校网络（维护者 2026-10-27 实测通过）
- [x] 在任务管理器中结束 SplitGate 进程后，网络能在 5 秒内恢复正常（v0.6.0，手机热点 + WireGuard，1.6 秒，2026-10-26）
- [x] 断开再连接 20 次，没有残留进程、网卡或路由（v0.6.0，手机热点 + WireGuard，每次断开后 0.7–1.1 秒清干净，2026-10-26）
- [x] 日志、诊断包和设置文件夹（v0.11 以前 `%APPDATA%\SplitGate\`，v0.12 起 `data\`）中搜索不到密码（v0.6.0 日志、设置、WebView2 数据、便携版文件夹、命令行、任务计划都搜不到 Cisco 密码和 WireGuard 私钥；v0.11.1 诊断包解开后也搜不到，2026-10-26，`phase1\secret-scan.ps1`）
- [x] 用任务管理器核实 Xbox App 的进程，补进预设（`XboxPcApp.exe`、`XboxPcAppFT.exe`，v0.6.1）

### 第 2 阶段：可观测性与家里内网

（维护者 2026-10-26 定：AnyLink 和 WireGuard 都能通，Pangolin 只是备用，移到整个项目的最后。）

- [x] 连接列表页（Clash API）、流量统计、从连接列表一键加规则（v0.6.0；维护者 2026-10-26 同意在第 1 阶段验收前先做；`find_process` 改成一直开，才能显示每条连接的程序）
- [x] 拦截检测与拦截提示页（v0.7.0；主动 TLS 握手，见组件 8；热点下没有误报 2026-10-26 实测；**学校网络下还没实测**）
- [x] 睡眠唤醒检测与自动重连（v0.8.0 + v0.11.1 断网检测；2026-10-26 实测通过，含睡眠唤醒）
- [x] 所有出口都能访问家里内网设备（v0.10.0：Profile 的 `home_cidrs` + 连接时撞号检查，v0.27.0 改成规则集；维护者 2026-10-26 实测手动 IP 段规则可以访问）

### 第 3 阶段：增强

维护者 2026-10-26 定：进入第 3 阶段（第 2 阶段 v0.7.0–v0.10.0 的 Windows 实测和 PR 合并同时进行）。顺序：openconnect 评估 → React Flow 流量画布（v0.11）→ Windows 服务（改动大，维护者定放后面）。

- [ ] ~~Duo push 和 SAML 登录~~（维护者 2026-10-26 定跳过：现在的 AnyLink 只要账号密码 + 组别；服务器以后改用 MFA 再做）
- [ ] 用 Windows 服务取代整个应用以管理员身份运行（做法见组件 5，维护者 2026-10-26 同意）：第 1 步 v0.15.0 ✅ 服务骨架 + 命名管道 + 安装 / 移除（维护者 2026-10-26 实测通过）；第 2 步 v0.17.0 ✅ 连接状态机搬进服务（维护者 2026-10-27 实测通过，v0.17.2）；第 3 步 v0.18.0 清单改 `asInvoker`、要管理员的步骤临时提权、开机自启改普通权限（维护者 2026-10-27 实测通过）
- [x] 检查更新（v0.13.0，维护者 2026-10-26 定：会在别的电脑上用；先做“只提示、不安装”）：关于页“检查更新”和启动时自动检查（设置可关），来源是本仓库最新的 GitHub Release，更新内容取那个 tag 的 `CHANGELOG.md` 里比现在新的段落；有新版时导航“关于”旁亮一个点，“打开下载页”只接受本仓库 Release 的网址。经 PowerShell 读取，不加依赖。发布：维护者在 `main` 上执行 `scripts\publish-release.ps1 -Yes`（gh CLI，上传便携版 zip，说明取 CHANGELOG 那一段）。
- [x] 在线升级（v0.19.0，维护者 2026-10-27 定：**继续用便携版**，不做 NSIS 安装包；正在连接时先问再断开）。`updater.rs`：关于页“下载并更新”→ 经 PowerShell 下载 Release 的便携版 zip 到 `data\update\`，用同一个 Release 的 `SplitGate-<版本>-portable.zip.sha256` 核对（只防下载损坏，不是签名）→ 解开 →“安装并重新启动”：先断开，把 `SplitGate.exe`、`sing-box.exe`（程序文件夹有 `licenses\` 时连同它）改名成 `*.old` 再复制新的，任何一步失败就换回原来的；装了服务（指向这一份）时先停服务、换完再启动，不是管理员就经 `elevate.rs` 的 `apply-update` 步骤；然后以 `--wait-pid` 启动新版本、旧的退出，新版本启动时删掉 `*.old` 和 `data\update\`。下载地址只接受本仓库 `releases/download/`。`build.bat` 生成 `.sha256`，`publish-release.ps1` 一起上传。测试用 `SPLITGATE_PRETEND_VERSION`。（维护者 2026-10-27 实测通过）
- [x] React Flow 流量画布（v0.11.0；`@xyflow/react` 12.12.0，MIT，维护者 2026-10-26 同意新增；画布页按需加载，约 185 KB / gzip 61 KB）
- [x] 评估备用做法（openconnect.exe）是否还需要 —— **不需要**（2026-10-26）：
  - sing-box 1.14.4 的 OpenConnect endpoint 已经实测可用：第 0 阶段 V3a 全自动连上 AnyLink（`auth_group` + `no_udp`），v0.4.0 起 SplitGate 用它连接，6 秒连上，断开 2.7 秒恢复。
  - openconnect.exe 的代价：官方没有发布 Windows 版（只有 GitLab CI 产物，没有签名，CI 产物还会过期）；要另附 wintun.dll、GnuTLS 等 DLL 和它们的许可证（LGPL）；要写 JScript 连接脚本；它会自己建网卡、改路由，和 sing-box 的 TUN 抢流量（Pangolin Exit Node 那一类麻烦，见组件 2）。
  - 什么时候再考虑：sing-box 升级后 OpenConnect endpoint 被移除或不能用；服务器换成 sing-box 不支持的类型或登录方式；需要 sing-box 不支持的 MFA。
  - 连带的改变：`third_party/fetch.ps1` 默认只下载 sing-box（不再需要 7-Zip）；openconnect、Wintun、Olm 只给第 0 阶段脚本用，`fetch.ps1 -All` 才下载。

### 之后的新要求

- [x] 同时连两个出口（维护者 2026-11-01 要求；第 0 阶段 V9 实测 Cisco + WireGuard 通过；v0.28.0）：顶部“同时连”选第二个 Profile，各自用自己的规则集；连接状态带 `exits`；后台服务的 `connect` 请求带 `extra`（第二个出口的凭据）；任何一个出口的健康检查失败就整个重新连接。WireGuard 加“出口网卡”。
- [x] 在流量画布上编辑路由（维护者 2026-12-30 要求，选“在流量画布加编辑开关，先不做阻止”；v0.29.0）：“编辑路由”开关把画布换成“规则集 → Profile”，拉线 / 断开 = 改那个 Profile 的 `ruleset_ids`（`save_profile`，不带凭据），后端和配置文件格式不变；没连接时也能用。“阻止”出口以后再说。

### 最后：Pangolin（备用出口）

维护者 2026-10-26 定：放到整个项目最后做；在那之前 Profile 页的 Pangolin 类型维持“还不能连接”。

- [x] 第 0 阶段 V8：经 Pangolin 连到家里 SOCKS5 代理，不用 Exit Node（`phase0/v8-pangolin-socks/`，维护者 2026-10-27 实测通过）
- [x] Pangolin 出口（`socks` 出口 + `bind_interface: Pangolin`，代理密码存凭据管理器）；Pangolin 下也能访问家里内网（v0.21.0，维护者 2026-10-27 实测通过）

## 待确认事项

- [ ] 项目正式名称（SplitGate 只是暂定；不能含 sing-box 的名字）
- [x] Cisco 服务器的认证方式：账号密码 + 组别，不需要 MFA（第 0 阶段实测，2026-10-26）
- [x] 这个 Cisco VPN 是你自己管理的，还是别人的？**自己管理的**（AnyLink，维护者 2026-10-27）：服务器端的 dynamic split tunneling 可以作为备用方案，目前不需要
- [x] 家里路由器有没有转发 UDP 8443（决定 Cisco 能不能用 DTLS）：**有，转发给 AnyLink**（维护者 2026-10-27）。学校网络照样挡 DTLS，所以“只用 TCP”在学校仍要勾；第 0 阶段在手机热点上 DTLS 也失败过（第 246 行），热点 / 家外其他网络能不能用 DTLS 以实测为准
- [x] 是否需要支持多台电脑或便携版（免安装）：**需要**，会在别的电脑上用（维护者 2026-10-26）；便携版 + 检查更新；v0.19.0 起便携版也能在线升级（维护者 2026-10-27 定不做安装包）
- [x] 代码仓库：GitHub `ChongZhiJie0216/SplitGate`，由维护者自己推送（维护者定，2026-10-26）
- [x] Pangolin 是自建，版本 1.24 以上，Exit Node 已在后台开启（维护者确认，2026-10-26）
- [x] 同时有 Pangolin 和 WireGuard 时，家里出口优先用哪一个：**两个都留，在 Profile 页自己选**，不做自动切换（维护者 2026-10-27）
