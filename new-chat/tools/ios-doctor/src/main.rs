//! ios-doctor —— iMirror 环境预检工具（Rust，仅标准库，零依赖）
//!
//! 在启动 Agent 之前一键检查真机镜像链路的每一环，并给出可执行的修复建议：
//!   USB 设备 → usbmuxd → iproxy → WebDriverAgent(8100) → MJPEG(9100) → Agent 端口(8765)
//!
//! 用法:  ios-doctor [--json] [--agent-port 8765] [--wda-port 8100] [--mjpeg-port 9100]
//! 退出码: 0 = 全部通过, 1 = 有失败项, 2 = 参数错误

use std::env;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Level {
    Ok,
    Warn,
    Fail,
}

struct Check {
    name: &'static str,
    level: Level,
    detail: String,
    fix: Option<String>,
}

struct Opts {
    json: bool,
    agent_port: u16,
    wda_port: u16,
    mjpeg_port: u16,
}

fn parse_args() -> Result<Opts, String> {
    let mut o = Opts { json: false, agent_port: 8765, wda_port: 8100, mjpeg_port: 9100 };
    let mut args = env::args().skip(1);
    while let Some(a) = args.next() {
        let mut port = |name: &str| -> Result<u16, String> {
            args.next()
                .ok_or_else(|| format!("{name} 需要一个端口号"))?
                .parse::<u16>()
                .ok()
                .filter(|p| *p >= 1)
                .ok_or_else(|| format!("{name} 的端口无效(1-65535)"))
        };
        match a.as_str() {
            "--json" => o.json = true,
            "--agent-port" => o.agent_port = port("--agent-port")?,
            "--wda-port" => o.wda_port = port("--wda-port")?,
            "--mjpeg-port" => o.mjpeg_port = port("--mjpeg-port")?,
            "-h" | "--help" => {
                println!("ios-doctor [--json] [--agent-port N] [--wda-port N] [--mjpeg-port N]");
                std::process::exit(0);
            }
            other => return Err(format!("未知参数: {other}")),
        }
    }
    Ok(o)
}

/// 在 PATH 中查找可执行文件(不执行它)
fn which(bin: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    let exts: Vec<&str> = if cfg!(windows) { vec![".exe", ".cmd", ".bat", ""] } else { vec![""] };
    for dir in env::split_paths(&paths) {
        for ext in &exts {
            let p = dir.join(format!("{bin}{ext}"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn run_capture(bin: &Path, args: &[&str]) -> Option<String> {
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // 带超时，避免工具卡死
    let start = std::time::Instant::now();
    loop {
        match child.try_wait().ok()? {
            Some(_) => break,
            None if start.elapsed() > Duration::from_secs(5) => {
                let _ = child.kill();
                return None;
            }
            None => std::thread::sleep(Duration::from_millis(30)),
        }
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    Some(out)
}

fn loopback(port: u16) -> SocketAddr {
    ("127.0.0.1", port).to_socket_addrs().ok().and_then(|mut a| a.next()).expect("loopback")
}

/// 极简 HTTP GET（只读前 8KB），返回 (状态码, 响应头+体)
fn http_get(port: u16, path: &str) -> Result<(u16, String), String> {
    let mut s = TcpStream::connect_timeout(&loopback(port), Duration::from_millis(800))
        .map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_millis(1500))).ok();
    s.set_write_timeout(Some(Duration::from_millis(800))).ok();
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n")
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 8192];
    let mut total = 0;
    while total < buf.len() {
        match s.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => {
                total += n;
                // MJPEG 是无限流：拿到响应头即可
                if buf[..total].windows(4).any(|w| w == b"\r\n\r\n") && path == "/" {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&buf[..total]).to_string();
    let code = text
        .split_whitespace()
        .nth(1)
        .and_then(|c| c.parse::<u16>().ok())
        .ok_or_else(|| "响应不是有效的 HTTP".to_string())?;
    Ok((code, text))
}

fn json_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o
}

fn check_platform() -> Check {
    let os = env::consts::OS;
    let (level, detail, fix) = match os {
        "macos" => (Level::Ok, "macOS：可以运行 Xcode 并部署 WebDriverAgent".to_string(), None),
        "linux" | "windows" => (
            Level::Warn,
            format!("{os}：无法在本机编译部署 WDA（需要 Xcode）。若 WDA 已在别处部署并通过 USB 暴露，可继续。"),
            Some("首次部署 WDA 需要一台装有 Xcode 的 Mac，见 README「第 1 步」".to_string()),
        ),
        _ => (Level::Warn, format!("未经测试的系统: {os}"), None),
    };
    Check { name: "操作系统", level, detail, fix }
}

fn check_usbmuxd() -> Check {
    if cfg!(windows) {
        let ok = TcpStream::connect_timeout(&loopback(27015), Duration::from_millis(500)).is_ok();
        return Check {
            name: "usbmuxd (Apple Mobile Device Service)",
            level: if ok { Level::Ok } else { Level::Fail },
            detail: if ok { "127.0.0.1:27015 可达".into() } else { "127.0.0.1:27015 无响应".into() },
            fix: if ok { None } else { Some("安装 iTunes / Apple 设备 应用并启动 Apple Mobile Device Service".into()) },
        };
    }
    let sock = Path::new("/var/run/usbmuxd");
    let ok = sock.exists();
    Check {
        name: "usbmuxd",
        level: if ok { Level::Ok } else { Level::Fail },
        detail: if ok { format!("{} 存在", sock.display()) } else { format!("{} 不存在", sock.display()) },
        fix: if ok {
            None
        } else if cfg!(target_os = "linux") {
            Some("sudo apt install usbmuxd libimobiledevice-utils，并重新插拔 USB".into())
        } else {
            Some("macOS 自带 usbmuxd；请换一根数据线/接口后重试".into())
        },
    }
}

fn check_tool(bin: &'static str, hint: &str) -> (Check, Option<PathBuf>) {
    match which(bin) {
        Some(p) => (
            Check { name: bin_name(bin), level: Level::Ok, detail: p.display().to_string(), fix: None },
            Some(p),
        ),
        None => (
            Check { name: bin_name(bin), level: Level::Fail, detail: "未在 PATH 中找到".into(), fix: Some(hint.into()) },
            None,
        ),
    }
}

fn bin_name(b: &'static str) -> &'static str {
    match b {
        "iproxy" => "iproxy (libusbmuxd)",
        "idevice_id" => "idevice_id (libimobiledevice)",
        "python3" => "python3",
        _ => b,
    }
}

fn check_devices(idevice_id: Option<&Path>) -> Check {
    let Some(bin) = idevice_id else {
        return Check { name: "USB 设备", level: Level::Warn, detail: "跳过：缺少 idevice_id".into(), fix: None };
    };
    match run_capture(bin, &["-l"]) {
        Some(out) => {
            let udids: Vec<&str> = out.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
            match udids.len() {
                0 => Check {
                    name: "USB 设备",
                    level: Level::Fail,
                    detail: "没有检测到 iPhone".into(),
                    fix: Some("解锁 iPhone → 连接 USB → 点击“信任此电脑”→ 重新运行".into()),
                },
                1 => Check { name: "USB 设备", level: Level::Ok, detail: format!("1 台设备, UDID {}", udids[0]), fix: None },
                n => Check {
                    name: "USB 设备",
                    level: Level::Warn,
                    detail: format!("检测到 {n} 台设备: {}", udids.join(", ")),
                    fix: Some("多台设备时请给 Agent 加 --udid <UDID>，避免误控制到别的手机".into()),
                },
            }
        }
        None => Check { name: "USB 设备", level: Level::Fail, detail: "idevice_id 执行失败/超时".into(), fix: Some("检查 usbmuxd 是否运行".into()) },
    }
}

fn check_wda(port: u16) -> Check {
    match http_get(port, "/status") {
        Ok((200, text)) => {
            let ready = text.contains("\"ready\":true") || text.contains("\"ready\": true");
            let ver = text
                .split("\"version\":\"")
                .nth(1)
                .and_then(|s| s.split('"').next())
                .unwrap_or("?");
            Check {
                name: "WebDriverAgent",
                level: if ready { Level::Ok } else { Level::Warn },
                detail: format!("127.0.0.1:{port}/status 响应正常, iOS {ver}{}", if ready { "" } else { " (ready=false)" }),
                fix: if ready { None } else { Some("在 Xcode 中重新运行 WebDriverAgentRunner 测试".into()) },
            }
        }
        Ok((code, _)) => Check { name: "WebDriverAgent", level: Level::Fail, detail: format!("HTTP {code}"), fix: Some("端口被其他程序占用？换端口或结束占用进程".into()) },
        Err(e) => Check {
            name: "WebDriverAgent",
            level: Level::Fail,
            detail: format!("127.0.0.1:{port} 不可达 ({e})"),
            fix: Some(format!("1) Xcode 里运行 WebDriverAgentRunner  2) 运行 iproxy {port}:{port}（或给 Agent 加 --iproxy）")),
        },
    }
}

fn check_mjpeg(port: u16) -> Check {
    match http_get(port, "/") {
        Ok((200, text)) => {
            let multipart = text.to_ascii_lowercase().contains("multipart/x-mixed-replace");
            Check {
                name: "MJPEG 画面流",
                level: if multipart { Level::Ok } else { Level::Warn },
                detail: format!("127.0.0.1:{port} {}", if multipart { "返回 multipart 视频流" } else { "返回 200 但不是 MJPEG" }),
                fix: if multipart { None } else { Some("确认该端口是 WDA 的 mjpegServerPort(默认 9100)".into()) },
            }
        }
        Ok((code, _)) => Check { name: "MJPEG 画面流", level: Level::Fail, detail: format!("HTTP {code}"), fix: None },
        Err(e) => Check {
            name: "MJPEG 画面流",
            level: Level::Fail,
            detail: format!("127.0.0.1:{port} 不可达 ({e})"),
            fix: Some(format!("运行 iproxy {port}:{port}；WDA 启动后才会开放该端口")),
        },
    }
}

fn check_agent_port(port: u16) -> Check {
    // 先看是否已有 Agent 在跑
    if let Ok((200, text)) = http_get(port, "/health") {
        if text.contains("imirror-agent") {
            return Check { name: "Agent 端口", level: Level::Ok, detail: format!("Agent 已在 127.0.0.1:{port} 运行"), fix: None };
        }
        return Check {
            name: "Agent 端口",
            level: Level::Fail,
            detail: format!("端口 {port} 被其他 HTTP 服务占用"),
            fix: Some("使用 --port 换一个端口".into()),
        };
    }
    match TcpListener::bind(("127.0.0.1", port)) {
        Ok(_) => Check { name: "Agent 端口", level: Level::Ok, detail: format!("127.0.0.1:{port} 空闲，可启动 Agent"), fix: None },
        Err(e) => Check { name: "Agent 端口", level: Level::Fail, detail: format!("无法绑定 127.0.0.1:{port}: {e}"), fix: Some("使用 --port 换一个端口".into()) },
    }
}

fn check_python() -> (Check, Option<PathBuf>) {
    let bin = which("python3").or_else(|| which("python"));
    let Some(p) = bin else {
        return (Check { name: "python3", level: Level::Fail, detail: "未找到".into(), fix: Some("安装 Python 3.9+".into()) }, None);
    };
    let ver = run_capture(&p, &["--version"]).unwrap_or_default();
    let ver = ver.trim().to_string();
    let ok = ver
        .split_whitespace()
        .nth(1)
        .map(|v| {
            let mut it = v.split('.').filter_map(|x| x.parse::<u32>().ok());
            matches!((it.next(), it.next()), (Some(3), Some(m)) if m >= 9)
        })
        .unwrap_or(false);
    (
        Check {
            name: "python3",
            level: if ok { Level::Ok } else { Level::Fail },
            detail: format!("{} ({})", p.display(), if ver.is_empty() { "版本未知" } else { &ver }),
            fix: if ok { None } else { Some("需要 Python 3.9 或更新版本".into()) },
        },
        Some(p),
    )
}

fn check_native_lib() -> Check {
    let names = ["libmjpeg_scan.so", "libmjpeg_scan.dylib", "mjpeg_scan.dll"];
    let mut dirs = vec![PathBuf::from("agent/native"), PathBuf::from("../agent/native"), PathBuf::from("../../agent/native")];
    if let Ok(exe) = env::current_exe() {
        if let Some(d) = exe.parent() {
            dirs.push(d.join("../../../../agent/native"));
        }
    }
    for d in &dirs {
        for n in names {
            if d.join(n).is_file() {
                return Check { name: "C 加速库", level: Level::Ok, detail: format!("{}", d.join(n).display()), fix: None };
            }
        }
    }
    Check {
        name: "C 加速库",
        level: Level::Warn,
        detail: "未编译；Agent 会使用纯 Python 回退（功能一致，CPU 占用略高）".into(),
        fix: Some("make -C agent/native".into()),
    }
}

fn print_human(checks: &[Check]) {
    let color = env::var_os("NO_COLOR").is_none();
    let paint = |l: Level, s: &str| -> String {
        if !color {
            return s.to_string();
        }
        let c = match l {
            Level::Ok => "32",
            Level::Warn => "33",
            Level::Fail => "31",
        };
        format!("\x1b[{c}m{s}\x1b[0m")
    };
    println!("\n iMirror · ios-doctor v{}\n", env!("CARGO_PKG_VERSION"));
    for c in checks {
        let tag = match c.level {
            Level::Ok => " OK ",
            Level::Warn => "WARN",
            Level::Fail => "FAIL",
        };
        println!(" [{}] {:<34} {}", paint(c.level, tag), c.name, c.detail);
        if let Some(f) = &c.fix {
            if c.level != Level::Ok {
                println!("        ↳ 建议: {f}");
            }
        }
    }
    let fails = checks.iter().filter(|c| c.level == Level::Fail).count();
    let warns = checks.iter().filter(|c| c.level == Level::Warn).count();
    println!();
    if fails == 0 {
        println!(" {} (警告 {warns} 项)\n", paint(Level::Ok, "✔ 环境就绪，可以启动 Agent"));
    } else {
        println!(" {} 请按建议修复后重试\n", paint(Level::Fail, &format!("✘ {fails} 项失败")));
    }
}

fn print_json(checks: &[Check]) {
    let items: Vec<String> = checks
        .iter()
        .map(|c| {
            format!(
                "{{\"name\":\"{}\",\"level\":\"{}\",\"detail\":\"{}\",\"fix\":{}}}",
                json_escape(c.name),
                match c.level {
                    Level::Ok => "ok",
                    Level::Warn => "warn",
                    Level::Fail => "fail",
                },
                json_escape(&c.detail),
                c.fix.as_ref().map_or("null".to_string(), |f| format!("\"{}\"", json_escape(f)))
            )
        })
        .collect();
    let ok = !checks.iter().any(|c| c.level == Level::Fail);
    println!("{{\"ok\":{ok},\"checks\":[{}]}}", items.join(","));
}

fn main() {
    let opts = match parse_args() {
        Ok(o) => o,
        Err(e) => {
            eprintln!("参数错误: {e}");
            std::process::exit(2);
        }
    };

    let mut checks = vec![check_platform()];
    let (py, _) = check_python();
    checks.push(py);
    checks.push(check_native_lib());
    checks.push(check_usbmuxd());
    let (c_id, idevice_id) = check_tool("idevice_id", "brew install libimobiledevice  (Linux: apt install libimobiledevice-utils)");
    checks.push(c_id);
    let (c_ip, _) = check_tool("iproxy", "brew install libusbmuxd  (Linux: apt install libusbmuxd-tools)");
    checks.push(c_ip);
    checks.push(check_devices(idevice_id.as_deref()));
    checks.push(check_wda(opts.wda_port));
    checks.push(check_mjpeg(opts.mjpeg_port));
    checks.push(check_agent_port(opts.agent_port));

    if opts.json {
        print_json(&checks);
    } else {
        print_human(&checks);
    }
    let failed = checks.iter().any(|c| c.level == Level::Fail);
    std::process::exit(if failed { 1 } else { 0 });
}
