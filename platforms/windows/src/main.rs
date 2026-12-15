//! Mdluex IPTV for Windows PCs.
//! The shared TV app (app/) runs in a WebView2 window, served by a small helper on 127.0.0.1 (helper.rs). The PC's web
//! engine can't play most IPTV formats (TS, MKV, AC3 sound…), so streams go through a bundled FFmpeg that repackages
//! them on the fly into MP4 the window can play (helper.rs, /play).
#![windows_subsystem = "windows"]

mod helper;

use std::path::PathBuf;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Fullscreen, Icon, WindowBuilder},
};
use wry::{WebContext, WebViewBuilder, WebViewBuilderExtWindows};

enum Ui {
    Fullscreen(Option<bool>),
    Exit,
}

fn data_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let d = base.join("MdluexIPTV");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// The window and taskbar icon, from the .exe's own resource (build.rs)
fn icon() -> Option<Icon> {
    use tao::platform::windows::IconExtWindows;
    Icon::from_resource(1, None).ok()
}

fn browser_args() -> String {
    let mut a = "--disable-web-security --autoplay-policy=no-user-gesture-required --disable-features=msWebOOUI,msPdfOOUI".to_string();
    // for development: MDLUEX_DEBUG_PORT=9223 lets DevTools / scripts connect to the page
    if let Ok(p) = std::env::var("MDLUEX_DEBUG_PORT") {
        if p.chars().all(|c| c.is_ascii_digit()) {
            a.push_str(&format!(" --remote-debugging-port={p}"));
        }
    }
    a
}

/* ---------------------------------------------------------------- "Mdluex Quran" shortcuts
   A shortcut on the desktop and in the Start menu that starts this .exe with --quran (straight into the Quran;
   Back from it closes the app). Made the first time the app runs; the Settings switch removes or remakes them. */
const QURAN_LNK: &str = "Mdluex Quran.lnk";

fn known_folder(name: &str) -> Option<PathBuf> {
    // Desktop / Programs (Start menu) of this user, as Windows reports them (they can be moved, e.g. to OneDrive)
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &format!("[Environment]::GetFolderPath('{name}')")])
        .creation_flags_hidden()
        .output()
        .ok()?;
    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if p.is_empty() { None } else { Some(PathBuf::from(p)) }
}

fn quran_links() -> Vec<PathBuf> {
    ["Desktop", "Programs"].iter().filter_map(|f| known_folder(f)).map(|d| d.join(QURAN_LNK)).collect()
}

fn quran_shortcut_exists() -> bool { quran_links().iter().any(|p| p.exists()) }

fn set_quran_shortcut(on: bool) {
    let links = quran_links();
    if !on {
        for p in links { let _ = std::fs::remove_file(p); }
        return;
    }
    let exe = match std::env::current_exe() { Ok(p) => p, Err(_) => return };
    // the icon: written next to the app's data (the .exe holds it), so the shortcut always finds it
    let ico = data_dir().join("quran.ico");
    let _ = std::fs::write(&ico, include_bytes!("../assets/quran.ico"));
    let q = |p: &std::path::Path| p.display().to_string().replace('\'', "''");
    let mut script = String::from("$s = New-Object -ComObject WScript.Shell;");
    for l in links {
        script.push_str(&format!(
            "$k = $s.CreateShortcut('{}'); $k.TargetPath = '{}'; $k.Arguments = '--quran'; $k.WorkingDirectory = '{}'; $k.IconLocation = '{},0'; $k.Description = 'Mdluex Quran'; $k.Save();",
            q(&l), q(&exe), q(exe.parent().unwrap_or(std::path::Path::new("."))), q(&ico)
        ));
    }
    let _ = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags_hidden()
        .status();
}

/// no console window flashes up when PowerShell runs
trait Hidden { fn creation_flags_hidden(&mut self) -> &mut Self; }
impl Hidden for std::process::Command {
    fn creation_flags_hidden(&mut self) -> &mut Self {
        use std::os::windows::process::CommandExt;
        self.creation_flags(0x0800_0000)   // CREATE_NO_WINDOW
    }
}

fn open_in_browser(url: &str) {
    if url.starts_with("http://") || url.starts_with("https://") {
        let _ = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    }
}

fn main() {
    let port = match helper::start() {
        Some(p) => p,
        None => {
            helper::message_box("Mdluex IPTV could not start its helper (no free local port).");
            return;
        }
    };
    let data = data_dir();
    let quran_start = std::env::args().any(|a| a == "--quran");
    // the first run makes the "Mdluex Quran" shortcuts (later only the Settings switch changes them)
    let made = data.join("quran-shortcut-made");
    if !made.exists() {
        set_quran_shortcut(true);
        let _ = std::fs::write(&made, b"1");
    }
    let quran_on = quran_shortcut_exists();
    // the app's folder may have moved (a new version unzipped elsewhere): point the shortcuts at this copy
    if quran_on { std::thread::spawn(|| set_quran_shortcut(true)); }
    let event_loop = EventLoopBuilder::<Ui>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let window = WindowBuilder::new()
        .with_title("Mdluex IPTV")
        .with_maximized(true)
        // starts in full screen; Esc leaves it (the page asks for that, see platform.js)
        .with_fullscreen(Some(Fullscreen::Borderless(None)))
        .with_inner_size(LogicalSize::new(1280.0, 720.0))
        .with_min_inner_size(LogicalSize::new(800.0, 450.0))
        .with_window_icon(icon())
        .build(&event_loop)
        .expect("window");

    let mut ctx = WebContext::new(Some(data.join("webview")));
    // what the shared app needs to know: it runs on a PC, and where the helper is
    let init = format!(
        "window.MdxPC = {{ port: {port}, version: '{}', startPage: '{}', quranShortcut: {}, send: function (m) {{ try {{ window.ipc.postMessage(String(m)); }} catch (e) {{}} }} }};",
        env!("CARGO_PKG_VERSION"),
        if quran_start { "quran" } else { "" },
        quran_on
    );
    let webview = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_url(format!("http://127.0.0.1:{port}/index.html"))
        .with_initialization_script(&init)
        // every frame: inside YouTube's player it removes the ads from the video's data (see app/js/ytclean.js)
        .with_initialization_script_for_main_only(include_str!("../../../app/js/ytclean.js"), false)
        // the provider's lists are on other sites (a TV app may read them; a web page normally may not)
        .with_additional_browser_args(&browser_args())
        .with_devtools(std::env::var_os("MDLUEX_DEVTOOLS").is_some())
        .with_ipc_handler(move |req| {
            let m = req.body().as_str();
            if m == "exit" {
                let _ = proxy.send_event(Ui::Exit);
            } else if m == "fullscreen" {
                let _ = proxy.send_event(Ui::Fullscreen(None));
            } else if m == "fullscreen:on" {
                let _ = proxy.send_event(Ui::Fullscreen(Some(true)));
            } else if m == "fullscreen:off" {
                let _ = proxy.send_event(Ui::Fullscreen(Some(false)));
            } else if m == "quran-shortcut:on" || m == "quran-shortcut:off" {
                let on = m.ends_with(":on");
                std::thread::spawn(move || set_quran_shortcut(on));
            } else if let Some(u) = m.strip_prefix("open:") {
                open_in_browser(u);
            }
        })
        .build(&window)
        .expect("WebView2 (Microsoft Edge WebView2 Runtime is needed)");

    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        let _keep = &webview;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } | Event::UserEvent(Ui::Exit) => {
                helper::stop_all();
                *flow = ControlFlow::Exit;
            }
            Event::UserEvent(Ui::Fullscreen(want)) => {
                let now = window.fullscreen().is_some();
                let on = want.unwrap_or(!now);
                window.set_fullscreen(if on { Some(Fullscreen::Borderless(None)) } else { None });
                if !on {
                    window.set_maximized(true);   // back to a full-size window, not a small one
                }
            }
            _ => {}
        }
    });
}
