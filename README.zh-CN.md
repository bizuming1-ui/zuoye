# Skydive（DeepSeek Computer Use）部署与一键启动

仓库：<https://github.com/bizuming1-ui/zuoye>

## 1. 一条命令启动（部署完成后，Windows + PowerShell 7）

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/bizuming1-ui/zuoye/main/Start-Skydive.ps1)))"
```

它会：检查/安装 Git 与 Node.js → 从 GitHub 拉取最新代码 → 安装依赖并构建（仅在代码变化时）→ 首次询问 DeepSeek API Key → 启动 `127.0.0.1:3777` → 弹出 Edge/Chrome 应用窗口。

常用参数（写在最后一个 `)))` 之后、引号之内）：`-CreateShortcut` `-Port 3888` `-ResetKey` `-ForceRebuild` `-SkipUpdate`

## 2. 部署到 GitHub

运行部署脚本 `Deploy-Skydive.ps1`（从部署模拟器页面复制或下载）：

```powershell
pwsh -ExecutionPolicy Bypass -File .\Deploy-Skydive.ps1 -DryRun   # 只演练，不推送
pwsh -ExecutionPolicy Bypass -File .\Deploy-Skydive.ps1           # 确认后推送
```

需要对仓库有写权限（首次推送时浏览器会弹出 GitHub 登录）。

## 3. 保留 / 可删 / 绝不上传

* 必须保留：`Start-Skydive.ps1`、`scripts/win-bridge.ps1`、`src/**`、`package.json`、`package-lock.json`、`next.config.ts`、`tsconfig.json`、`postcss.config.mjs`、`.gitignore`
* 建议保留：`.github/workflows/ci.yml`、`.env.example`、`.gitattributes`、`eslint.config.mjs`、`README*.md`、`LICENSE`
* 可以删除：`automated-browser-simulator-deployment/` 外壳目录（部署脚本自动拍平）、`drizzle.config.json`、`scripts/Publish-ToGitHub.ps1`（已被部署脚本替代）
* 绝不上传：`node_modules/`、`.next/`、`data/`、`.env`、`.env.local`

## 4. 本次修复

1. 仓库根目录没有启动脚本，一键命令返回 404 → 项目拍平到根目录。
2. Windows 上 `git`/`npm` 等命令失败时仍返回退出码 0 → 如实返回最后一条命令的状态。
3. `edit_file` 无法对 CRLF 文件做多行替换 → 兼容并保留原换行风格。
4. 同一窗口第二次运行时 `NODE_ENV=production` 导致构建依赖缺失 → 已修复。
5. 旧服务还在运行时就重建 → 先停止旧服务；关闭窗口现在会真正停止服务。
6. Windows 桥启动超时后一直不可用 → 超时即重置。
7. `Remove-Item C:\ -Recurse` 这类写法原先只需审批、Autopilot 下会直接执行 → 现在直接拒绝。

## 5. 安全须知

Skydive 能执行命令并控制鼠标键盘。不要用端口转发暴露它；浏览不可信网页时不要用 Autopilot；截图会发送给 DeepSeek。只给信任的人仓库写权限。

## 6. 排错

| 现象 | 处理 |
|---|---|
| 安装 Git/Node 后仍提示找不到 | 关闭窗口，重开 pwsh 再运行 |
| 端口被占用 | 加 `-Port 3888` |
| 构建失败 | 加 `-ForceRebuild` |
| 401 / 402 | Key 错误 / 余额不足 |
| 点击偏移 | 主显示器缩放设为 100% 后重试 |
| 日志 | `%LOCALAPPDATA%\Skydive\data\logs\` |
