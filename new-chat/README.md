# iMirror Studio — iPhone 镜像 · 鼠标操控 · 扫码连接真机

在电脑浏览器里显示你 iPhone 的实时屏幕，**用鼠标直接当手指用**；并且可以用手机扫二维码，安全地把真机“认领”到控制台。

## 先说清楚：iOS 的硬性边界

| 想做的事 | 能不能做 | 怎么做 |
| --- | --- | --- |
| 网页/App 直接镜像整个 iPhone 屏幕 | ❌ iOS 不提供（Safari 没有 `getDisplayMedia`） | — |
| 电脑显示 iPhone 屏幕并用鼠标操控 | ✅ 唯一合规方案：**USB + WebDriverAgent (WDA)** | 本项目的 Agent |
| 手机扫码连接 | ✅ 配对 / 身份核验 / 在线状态 / 摄像头实时画面 | `/m/[id]` 手机页 |
| 扫码后直接操控手机屏幕（无需 USB） | ❌ iOS 沙盒不允许 | — |

> **关于“确保没有任何风险”**：没有任何软件能承诺“零风险”。本项目的做法是把风险面压到最小并让每一步都可验证——见下方「安全设计」与「剩余风险」。

## 架构（多语言协同）

```
iPhone ──USB──► usbmuxd/iproxy(C) ──► WebDriverAgent ──► agent/ios_mirror_agent.py (Python)
                                                              │  ├─ native/mjpeg_scan.c (C: 切帧/去重/读尺寸，ctypes 调用)
                                                              │  └─ 127.0.0.1:8765  (仅本机)
                                                              ▼
                              浏览器控制台 (Next.js + TypeScript)  ◄── 手机扫码 /m/[id] (WebRTC 摄像头/遥测)
                                                              ▲
                                   tools/ios-doctor (Rust: 一键环境预检)
```

| 语言 | 位置 | 职责 |
| --- | --- | --- |
| TypeScript / React | `src/` | 控制台、手机外框、鼠标→触摸手势映射、扫码配对、WebRTC、Next.js API |
| Python | `agent/ios_mirror_agent.py` | 本地桥接：取 WDA 画面、转发点按/滑动/长按/按键/输入；鉴权与限流 |
| C | `agent/native/mjpeg_scan.c` | 按 JPEG 段结构精确切帧（不被 EXIF 缩略图误截断）、FNV-1a 去重、读宽高；无堆分配、全程边界检查 |
| Rust | `tools/ios-doctor` | 零依赖预检：USB/usbmuxd/iproxy/WDA/MJPEG/端口，并给出修复建议；`--json` 可脚本化 |
| SQL (Drizzle/PostgreSQL) | `src/db` | 配对会话、信令队列（只存哈希） |

## 使用步骤

### 第 0 步：直接体验（无需手机）
打开首页，中间就是**演示手机**，操作方式和真机完全一致：点击、拖拽翻页、滚轮、打开「设置」点开关、「备忘录」里用键盘打字。

### 第 1 步：准备真机（一次性，需要一台 Mac + Xcode）
1. iPhone：设置 → 隐私与安全性 → **开发者模式** 打开，USB 连接电脑并点“信任”。
2. 获取 WebDriverAgent：`git clone https://github.com/appium/WebDriverAgent`，用 Xcode 打开 `WebDriverAgent.xcodeproj`，给 `WebDriverAgentRunner` 选择你的开发者账号签名（免费 Apple ID 即可，证书 7 天有效）。
3. 选中你的 iPhone，执行 **Product → Test**（⌘U）。手机上 WDA 启动后保持运行。
4. 安装依赖：`brew install libimobiledevice libusbmuxd`

### 第 2 步：预检环境（可选但推荐）
```bash
cd tools/ios-doctor && cargo build --release
./target/release/ios-doctor            # 彩色报告
./target/release/ios-doctor --json     # 机器可读
```

### 第 3 步：启动本地 Agent
```bash
make -C agent/native                    # 可选：编译 C 加速库（没有编译器会自动回退到纯 Python）
python3 agent/ios_mirror_agent.py --iproxy --allow-origin https://你的控制台地址
# 只想看不想控制：加 --view-only
# 多台设备：加 --udid <UDID>
```
终端会打印一次性的 **访问令牌**。打开控制台 →「USB 真机镜像」→ 粘贴令牌 → 连接。

> 控制台用 `npm run dev` 在本机打开（`http://localhost:3000`）时，`--allow-origin http://localhost:3000`。
> 请使用 Chrome / Edge / Firefox（Safari 会拦截 https 页面访问本地 http 服务）。

### 第 4 步：扫码连接真机
1. 控制台 →「扫码配对」→ 把“手机能访问到的本站地址”改成手机可访问的地址（局域网 IP 或 https 域名，**不能是 localhost**）。
2. 点“生成配对二维码”，用 iPhone 相机扫码 → 手机上点“确认连接” → 手机显示 6 位校验码。
3. 在电脑上输入该校验码 → 配对成功。可以：查看设备信息/在线状态、“让手机提醒我”（震动+提示，用来确认是哪台手机）、“请求摄像头”（手机上点允许后实时观看）。
4. 若 USB 真机与扫码手机的 iOS 主版本号不一致，控制台会红色告警，防止误控别的设备。

## 鼠标 → 触摸映射

| 鼠标 | 手机 |
| --- | --- |
| 单击 | 点按 |
| 按住 ≥ 0.5 秒 | 长按 |
| 拖拽 | 滑动（带真实时长，惯性滚动可用） |
| 滚轮 | 上下 / 左右滚动 |
| 点一下屏幕后敲键盘 | 输入文字（支持退格/回车） |
| 外框音量键/电源键/底部横条 | 音量±、锁屏、Home |

坐标全部是 0~1 的归一化值，Agent 再乘以 WDA 报告的屏幕点数，所以横竖屏、任何机型都对得上。

## 安全设计

- **数据不上云**：画面与触控只走「手机 → 本机 Agent → 浏览器」，Agent 只监听 `127.0.0.1`。
- **Agent 鉴权**：每次启动 256 位随机令牌（`Authorization: Bearer`，不进 URL）；恒定时间比较；认证失败 10 次/分钟 → 锁定 60 秒。
- **防恶意网页**：Origin 白名单（拒绝通配符）+ Host 白名单（防 DNS rebinding）+ Chrome Private Network Access 头。
- **防 SSRF**：Agent 只接受回环地址的 WDA；浏览器端也只接受 `127.0.0.1/localhost` 的 Agent 地址，令牌不会被发往他处。
- **最小权限**：只开放 tap/swipe/hold/按键白名单/keys/screenshot/quality；`--view-only` 只读；请求体 ≤ 4KB、操作 ≤ 60 次/秒。
- **配对安全**：数据库只存令牌 SHA-256；令牌在 URL 的 `#` 片段中（不进服务器日志/Referer）；一次性、5 分钟过期；条件更新防并发抢扫；
  手机显示 6 位校验码，电脑端输入核对（输错 5 次整个会话作废）；任一方可随时撤销；摄像头必须由手机用户亲手点“允许”。
- **C 库安全**：无 malloc、全部读取有边界检查、`-fstack-protector-strong -D_FORTIFY_SOURCE=2`，并经过 3000 次随机破坏输入的 fuzz，与 Python 实现逐结果比对。

### 剩余风险（如实告知）
- WDA 本身拥有控制手机的完整权限：只在你信任的电脑上运行，不用时关闭；Agent 令牌别分享。
- WebRTC 使用公共 STUN；跨网络（非同一 Wi-Fi）可能连不通，需自行加 TURN。
- 配对信令存放在你自己的 PostgreSQL；如部署到公网，请务必使用 HTTPS 并在前面加访问控制。
- 免费开发者证书的 WDA 每 7 天需重新签名。

## 测试

```bash
python3 agent/test_mjpeg_scan.py   # C 库 vs Python 回退一致性 + fuzz
python3 agent/test_agent.py        # 模拟 WDA 的端到端：鉴权/CORS/Host/切帧去重/坐标映射/只读/锁定
cd tools/ios-doctor && cargo build --release
```

## 目录

```
src/app/            页面与 API（/api/pair/**, /m/[id], /api/health）
src/components/     Console, PhoneFrame, GestureLayer, MirrorView, DemoScreen, AgentPanel, PairPanel, PhoneClient
src/lib/            agentClient(帧流解析), signal(信令), security(密钥/限流), pairing(鉴权)
agent/              Python Agent + C 原生库 + 测试
tools/ios-doctor/   Rust 预检工具
```
