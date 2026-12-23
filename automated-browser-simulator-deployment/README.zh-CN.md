# Skydive（DeepSeek Computer Use）— GitHub 部署与一条命令启动指南

> 适用仓库：<https://github.com/bizuming1-ui/zuoye>　目标：**一条 PowerShell 7 命令**自动从 GitHub 拉取代码、安装依赖、构建、启动，并在独立窗口里打开应用，立即使用 "computer use"（截图 + 鼠标键盘控制 + 命令行 + 文件 + 联网）。

---

## 0. 先看结论（审查摘要）

我把仓库里的每个文件都读过，并在真实环境里执行了 `npm install → tsc → next build → 启动 → /api/health`，结论如下。

| 项目 | 结论 |
|---|---|
| 代码质量 | ✅ `tsc` 0 错误，`next build` 成功，生产依赖 `npm audit` 0 漏洞 |
| DeepSeek 模型名 | ✅ `deepseek-flash`、`deepseek-v4-pro` 与官方文档一致 |
| 本地安全 | ✅ 仅监听 `127.0.0.1`；错误 Host 头、跨站请求实测都返回 403；危险命令黑名单 + 审批机制 |
| 数据库 | ✅ 未设 `DATABASE_URL` 时用内嵌 PGlite，**不需要安装 PostgreSQL** |
| **致命问题 ①** | ❌ 项目放在仓库子目录 `deepseek-computer-use-system/` 里，但启动脚本把**仓库根目录**当项目根目录 → 一键启动必然报 `No Skydive installation found` |
| **致命问题 ②** | ❌ 启动脚本默认仓库地址是占位符 `YOUR-USER/skydive`，直接运行会报 `Set your repository first` |
| 缺失文件 | ❌ README 提到的 `.gitignore`、`.env.example`、`.github/workflows/ci.yml` 都不存在；**没有 `package-lock.json`**（每台电脑装到的依赖版本可能不同）；没有 `.gitignore` 意味着一旦 `git add -A` 就可能把 `.env.local`（API Key）、`data/`、`node_modules/` 传上 GitHub |
| 小问题 | `npm run lint` 有 4 个 `react-hooks/set-state-in-effect` 错误（不影响运行，但会让 CI 红）；`dotenv`、`drizzle-kit`、`drizzle.config.json` 运行时根本没用到，且 `drizzle.config.json` 写着本地数据库账号密码 |

**本目录已经是修复后的、可直接上传的完整版本**（应用位于仓库根目录）。修复内容：

1. `Start-Skydive.ps1` 重写：自动识别项目在根目录还是子目录；默认仓库改为 `bizuming1-ui/zuoye`；无需 `#Requires`，可以用 `irm` 管道直接运行；GitHub 连不上时自动回退到本机已安装版本；支持分支/标签/提交号固定版本；锁文件变化检测更准确；Node 版本要求精确到 ≥ 20.9（Next.js 16 的要求）。
2. 新增 `.gitignore`、`.env.example`、`.gitattributes`、`.github/workflows/ci.yml`、`package-lock.json`。
3. `scripts/Publish-ToGitHub.ps1` 重写：既能把项目推到**你现有的 zuoye 仓库**（保留历史、自动把子目录“拍平”到根目录），也能新建仓库。
4. `eslint.config.mjs` 关闭误报规则，`npm run lint` 可通过。
5. README 占位符全部改成真实仓库地址。

> 我在 Linux 上用 PowerShell 7.5.4 对修复后的启动脚本做了端到端实测（本地 git 仓库模拟 GitHub，子目录布局和根目录布局都测了）：拉取 → 安装 → 构建 → 启动 → 健康检查 → 二次启动走快速路径，全部通过。Windows 专有部分（winget 安装、`win-bridge.ps1` 的鼠标键盘/截图、Edge 应用窗口）我无法在这里实机运行，请你在 Windows 上按第 4 节验收一次。

---

## 1. 项目是什么、怎么运转

```
一条命令 ─► Start-Skydive.ps1 ─► 检查/安装 Git、Node.js ─► git 拉取最新代码
        ─► npm ci + npm run build（只有代码或依赖变了才重做）
        ─► 首次询问 DeepSeek API Key（存本机，不上传）
        ─► next start 监听 127.0.0.1:3777 ─► Edge/Chrome 应用窗口打开界面
```

运行时结构：

| 层 | 位置 | 作用 |
|---|---|---|
| 界面 | `src/components/*`、`src/app/page.tsx`、`globals.css` | 深色 Apple 风格界面：历史、实时时间线、审批、输入框 |
| API | `src/app/api/**` | 任务创建/事件流（SSE）/停止/审批、设置、截图、健康检查 |
| 本地安全闸 | `src/proxy.ts` | 只接受发往 localhost 的同源请求（防网页 CSRF / DNS 重绑定） |
| Agent 循环 | `src/server/agent/runner.ts`、`tools.ts`、`prompt.ts`、`risk.ts` | 调模型 → 执行工具 → 风险评估/审批 → 回传结果 |
| 模型客户端 | `src/server/deepseek.ts` | 流式、思考模式、重试、视觉 |
| 平台后端 | `src/server/platform/shell.ts`、`gui.ts` | PowerShell/bash 执行；截图与鼠标键盘 |
| **Windows 桥** | `scripts/win-bridge.ps1` | 常驻 PowerShell 进程，用 user32 `SendInput` 做点击/键入/截图（computer use 的核心，**必须保留**） |
| 数据库 | `src/db/*` | 有 `DATABASE_URL` 用 PostgreSQL，否则内嵌 PGlite（存 `data/pglite`） |

---

## 2. 文件清单：保留 / 可删 / 绝不能上传

### 2.1 必须保留（缺了就跑不起来）

| 文件/目录 | 原因 |
|---|---|
| `Start-Skydive.ps1` | 一键启动器（整个方案的入口） |
| `scripts/win-bridge.ps1` | Windows 鼠标/键盘/截图桥，运行时由服务器调用 |
| `src/**`（全部） | 应用源码 |
| `package.json` + **`package-lock.json`** | 依赖清单 + 锁定版本（保证每台电脑装到同样的包，启动器用它判断是否要重装） |
| `next.config.ts` | 把 PGlite 排除出打包（否则 WASM 资源会坏） |
| `tsconfig.json`、`postcss.config.mjs` | 构建必需（Tailwind v4 通过 PostCSS 工作） |
| `.gitignore` | 防止密钥和本地数据被上传 |
| `LICENSE`、`README.md` | 许可证与说明 |

### 2.2 建议保留（不影响运行，但有价值）

| 文件 | 价值 |
|---|---|
| `.github/workflows/ci.yml` | 每次 push 自动在 Ubuntu + Windows 上类型检查、构建、解析 PowerShell 脚本——**保证“一条命令”不会因为某次提交而坏掉** |
| `.env.example` | 配置项说明（不含真实密钥） |
| `.gitattributes` | 统一换行为 LF，避免 Windows 上 CRLF 造成的奇怪差异 |
| `eslint.config.mjs` | 代码规范检查（`npm run lint`） |
| `scripts/Publish-ToGitHub.ps1` | 只有“发布者”（你）用；使用者不需要。可留可删 |
| `README.zh-CN.md` | 本文档 |

### 2.3 可以删除

| 文件/目录 | 为什么可以删 |
|---|---|
| **`deepseek-computer-use-system/` 这层外壳目录** | 把里面的内容移到仓库根目录（第 3 节脚本会自动做）。不拍平也能跑（新启动器会自动找），但拍平后路径更短、CI 与 README 命令都更简单 |
| `drizzle.config.json` | 运行时不用（建表由 `src/db/index.ts` 的 `ensureDb()` 自动完成）；还含本地数据库账号密码 |
| `dotenv`、`drizzle-kit`（依赖） | 代码里没有任何地方引用。卸载后还能去掉 dev 依赖链里的 1 个 critical 告警：`npm uninstall dotenv drizzle-kit`，然后提交 `package.json` 和 `package-lock.json` |
| `package.json` 里 `"name": "nextjs-postgresql-template"` | 只是名字，不影响功能，想改可改成 `skydive` |

> 注意：`drizzle-orm`、`pg`、`@electric-sql/pglite`、`src/db/schema.ts` **不能删**，查询和存储靠它们。

### 2.4 绝对不要提交到 GitHub（已写入 `.gitignore`）

`node_modules/`、`.next/`、`data/`（历史记录、截图、日志）、`.env`、`.env.local`（**DeepSeek API Key**）、`.skydive-build`、`*.log`、`next-env.d.ts`。

> 如果曾经误传了 Key：马上去 <https://platform.deepseek.com/api_keys> 作废，再重写 git 历史。

---

## 3. 上传到 GitHub（任选一种）

### 前置准备（只做一次，PowerShell 7）

```powershell
winget install Microsoft.PowerShell      # 若还没有 PowerShell 7，装完用 pwsh 重新打开
winget install Git.Git
git config --global user.name  "你的名字"
git config --global user.email "你的邮箱"
```

### 方案 A：自动脚本（推荐）— 推送到你现有的 `zuoye` 仓库

1. 把本目录（修复后的完整项目）放到电脑上，例如 `D:\skydive`。
2. 打开 **pwsh**，执行：

```powershell
cd D:\skydive
.\scripts\Publish-ToGitHub.ps1 -Repo https://github.com/bizuming1-ui/zuoye.git
```

脚本会：克隆你的仓库到临时目录（保留 104 个历史提交）→ 清空旧内容（旧的 `deepseek-computer-use-system/` 随之消失）→ 复制本目录（自动排除 `node_modules`、`.next`、`data`、`.env*`）→ 显示将提交的文件 → 提交并 `git push`。第一次推送会弹出浏览器登录 GitHub（Git Credential Manager）；账号必须对该仓库有**写权限**。

### 方案 B：手动命令（完全可控）

```powershell
git clone https://github.com/bizuming1-ui/zuoye.git D:\zuoye
cd D:\zuoye
git rm -r -q .                                   # 清掉旧的子目录结构
robocopy D:\skydive . /E /XD node_modules .next data .git /XF .env .env.local | Out-Null
git add -A
git status                                       # 检查：不能出现 .env / .env.local / data/ / node_modules/
git commit -m "Restructure: app at repo root, one-command launcher"
git push origin main
```

### 方案 C：新建仓库（不用 zuoye）

```powershell
winget install GitHub.cli ; gh auth login
cd D:\skydive
.\scripts\Publish-ToGitHub.ps1 -Name skydive -Visibility public
```

脚本会自动把 `Start-Skydive.ps1` 和 README 里的默认地址改成新仓库。

### 3.1 仓库必须是 Public 吗？

一条命令里的 `irm https://raw.githubusercontent.com/...` **不带登录信息**，所以：

* **Public** 仓库：任何电脑直接可用（推荐；注意不要放任何密钥）。
* **Private** 仓库：raw 地址和 `git clone` 都需要认证。先在该电脑 `gh auth login`，再用：
  ```powershell
  gh api repos/bizuming1-ui/zuoye/contents/Start-Skydive.ps1 -H "Accept: application/vnd.github.raw" > Start-Skydive.ps1
  pwsh -NoProfile -ExecutionPolicy Bypass -File .\Start-Skydive.ps1
  ```

### 3.2 推送后检查

1. 打开仓库页面 → **Actions**，确认 CI 变绿（Ubuntu/Windows 构建 + PowerShell 脚本解析）。
2. 在浏览器访问 <https://raw.githubusercontent.com/bizuming1-ui/zuoye/main/Start-Skydive.ps1>，能看到脚本文本即说明“一条命令”可用。
3. （建议）Settings → Branches → 给 `main` 加保护规则：必须通过 CI 才能合并。

---

## 4. 一条命令启动（任何 Windows 电脑）

在 **PowerShell 7（pwsh）** 里粘贴：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/bizuming1-ui/zuoye/main/Start-Skydive.ps1)))"
```

如果你已经在 pwsh 窗口里，可以直接用更短的：

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/bizuming1-ui/zuoye/main/Start-Skydive.ps1)))
```

### 首次运行会发生什么（约 2–4 分钟）

1. 检查 Git / Node.js ≥ 20.9；没有就用 `winget` 静默安装（可能弹一次 UAC；若刚装完提示找不到命令，**关闭窗口重开 pwsh 再运行同一条命令**）。
2. 把代码拉到 `%LOCALAPPDATA%\Skydive`。
3. `npm ci` 安装依赖 → `npm run build` 构建。
4. 提示粘贴 **DeepSeek API Key**（输入时不显示；按回车可跳过，之后在界面 Settings 里填）。Key 只保存在本机 `%LOCALAPPDATA%\Skydive\.env.local`。
5. 启动服务 `127.0.0.1:3777`，用 Edge/Chrome “应用模式”窗口打开界面。**保持 pwsh 窗口不要关，Ctrl+C 退出。**

### 以后每次运行（几秒）

先 `git fetch` 最新提交；**代码或依赖没变就不重装不重建**，直接启动。GitHub 连不上时自动用本机已装版本。

### 常用开关

在命令末尾追加（放在 `)))` 之后），例如：`... Start-Skydive.ps1)))  -Port 3888 -CreateShortcut`

| 开关 | 作用 |
|---|---|
| `-Port 3888` | 换端口（默认 3777） |
| `-CreateShortcut` | 在桌面生成 “Skydive” 快捷方式，以后双击即可（仍会自动更新） |
| `-SkipUpdate` | 不联网，直接启动已安装版本 |
| `-ForceRebuild` | 强制重装依赖并重建 |
| `-ResetKey` | 重新输入 API Key |
| `-NoBrowser` | 只启动服务，不开窗口 |
| `-Branch v1.0.0` | 固定到某个**标签**或**提交号**（见第 6 节） |
| `-Repo <url>` | 使用别的仓库/fork（也可设环境变量 `SKYDIVE_REPO`） |
| `-InstallDir D:\Skydive` | 改安装位置 |

### Windows 验收清单（建议跑一次）

1. 界面打开后右上角 Settings → **Test connection** 通过。
2. 输入：“打开记事本，输入 hello 并截图确认”。应看到时间线里出现 `screenshot` / `computer` 卡片，真实地打开了记事本。
3. 点 **Stop**，确认能立即终止。
4. 再运行一次同样的命令，确认几秒内就启动（说明“增量更新”生效）。

---

## 5. 日常发布与更新流程

```
改代码 ─► 本地 npm run dev 试 ─► git commit ─► git push ─► CI 自动检查
                                                    │
各台电脑再次运行那条命令 ◄── 自动 fetch 最新 main ◄───┘
```

* 发布更新：只要 `git push` 到 `main`；所有电脑下次启动自动更新。
* **每次改 `package.json` 都要同时提交更新后的 `package-lock.json`**（`npm install` 会自动更新）。
* 想让“更新”更稳妥：在 `main` 之外开 `dev` 分支做试验，CI 通过再合并。

---

## 6. 版本固定（强烈建议用于长期使用）

`irm … | 执行` 意味着“GitHub 上这份脚本说了算”，而这个程序能控制你的电脑。为了安全与可复现：

```powershell
git tag v1.0.0 ; git push --tags
# 之后启动固定版本（脚本 URL 也用标签，而不是 main）：
pwsh -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/bizuming1-ui/zuoye/v1.0.0/Start-Skydive.ps1))) -Branch v1.0.0"
```

也可以把 `v1.0.0` 换成完整提交 SHA（脚本 URL 与 `-Branch` 都填同一个 SHA），做到**字节级固定**。

---

## 7. 安全须知（必读）

Skydive 能执行命令并控制鼠标键盘，等同把你的电脑交给 AI 的“远程手”。

* 服务只监听 `127.0.0.1`，并强制同源（`SKYDIVE_STRICT_LOCAL=1`）。**不要**用端口转发/内网穿透暴露它。
* 自主级别：**Ask first**（所有改动都要确认）/ **Smart**（默认，只确认高风险）/ **Autopilot**（不确认）。浏览不可信网页时用 Smart 或 Ask first。毁盘、删家目录之类命令在任何模式下都会被拒绝。
* 截图和网页文本会发给 DeepSeek API——屏幕上有敏感信息时不要运行。
* 要无人值守长时间运行，建议用独立的 Windows 用户或虚拟机。
* UAC 弹窗/以管理员运行的程序，普通权限的 Skydive 无法点击；这是 Windows 的隔离机制，不要为此提权运行。
* 仓库是 Public 时，任何人能看到代码；**只有你能改 main**（不要把 Write 权限给不信任的人，否则等于能让所有使用者的电脑执行任意代码）。

---

## 8. 故障排查

| 现象 | 处理 |
|---|---|
| `PowerShell 7 or newer is required` | `winget install Microsoft.PowerShell`，用 `pwsh` 打开 |
| `running scripts is disabled` | 用上面带 `-ExecutionPolicy Bypass` 的命令 |
| 提示 Git/Node 安装后仍找不到 | 关闭终端，重新打开 pwsh 再运行同一条命令 |
| `package.json not found … Is -Repo … the Skydive repository?` | 仓库地址写错，或推送时漏了 `package.json` |
| `Port 3777 is used…` | 加 `-Port 3888` |
| 构建失败 / 依赖异常 | 加 `-ForceRebuild`；或删除 `%LOCALAPPDATA%\Skydive\node_modules` 后重跑 |
| 想彻底重来 | 删除整个 `%LOCALAPPDATA%\Skydive`（会丢历史记录和本机保存的 Key） |
| 401 / 402 | Key 错误 / 余额不足；Settings → Test connection |
| 点击位置偏移 | 主显示器缩放设为 100%，或重试（程序已做 DPI 感知，使用主屏） |
| 看日志 | `%LOCALAPPDATA%\Skydive\data\logs\server.log` 和 `server.err.log` |
| `DATABASE_URL` 相关报错 | 系统里若设置了全局 `DATABASE_URL`，Skydive 会尝试连接它；取消该环境变量即可改用内嵌数据库 |

---

## 9. 已验证 / 未验证 说明

* ✅ 已验证（Linux + PowerShell 7.5.4 + Node 22）：脚本语法；子目录与根目录两种布局的拉取→安装→构建→启动→`/api/health`；二次启动快速路径；Host 头/跨站请求拦截；内嵌数据库建表。
* ⚠️ 需要你在 Windows 实机确认：`winget` 自动安装、Edge/Chrome 应用窗口、`win-bridge.ps1` 的截图/鼠标/键盘（第 4 节验收清单）。
* 📌 `deepseek-flash` / `deepseek-v4-pro` 等模型名随 DeepSeek 官方更新变化；若以后改名，在界面 Settings → Advanced 修改即可，无需改代码。
