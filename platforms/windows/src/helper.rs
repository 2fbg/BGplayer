//! The local helper on 127.0.0.1: serves the shared app's files, and plays streams through FFmpeg.
//!
//! /play  — runs FFmpeg on a stream (from a position, with one audio track) and sends it to the window as fragmented
//!          MP4: video copied when the PC can show it (H.264; HEVC/AV1 when the page says it can), otherwise
//!          converted to H.264; any sound converted to stereo AAC. One FFmpeg = one connection to the provider.
//! /info  — what FFmpeg found in the stream: length, video, audio and subtitle tracks with their languages and names.
//! /cues  — subtitle lines of the chosen track, written by the same FFmpeg as WebVTT while it plays.
//! /fetch — a request the page itself may not make (a Stalker portal's MAC cookie).
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use rust_embed::RustEmbed;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc},
    thread,
    time::Duration,
};
use tiny_http::{Header, Request, Response, Server};

#[derive(RustEmbed)]
#[folder = "../../app/"]
#[exclude = ".buildResult/*"]
#[exclude = ".sign/*"]
#[exclude = ".settings/*"]
#[exclude = "*.wgt"]
#[exclude = "config.xml"]
#[exclude = ".project"]
#[exclude = ".tproject"]
#[exclude = "author-signature.xml"]
#[exclude = "signature*.xml"]
struct AppFiles;

const NO_WINDOW: u32 = 0x0800_0000;
/// IPTV panels accept the common players; a plain "Lavf" may be refused
const UA: &str = "VLC/3.0.20 LibVLC/3.0.20";

#[derive(Default, Clone)]
struct Track {
    lang: String,
    title: String,
    codec: String,
    layout: String,
}
impl Track {
    fn json(&self, i: usize, text_ok: bool) -> Value {
        json!({ "index": i, "lang": self.lang, "title": self.title, "codec": self.codec, "layout": self.layout, "text": text_ok })
    }
}

#[derive(Default)]
struct Info {
    probed: bool,
    duration: f64,
    video: String,
    width: u32,
    height: u32,
    audio: Vec<Track>,
    subs: Vec<Track>,
    converting: bool,
    exited: bool,
    error: String,
}

struct Session {
    id: String,
    info: Arc<Mutex<Info>>,
    child: Arc<Mutex<Option<Child>>>,
    vtt: PathBuf,
}

static CURRENT: Lazy<Mutex<Option<Session>>> = Lazy::new(|| Mutex::new(None));

fn ffmpeg() -> PathBuf {
    let here = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("ffmpeg.exe")));
    match here {
        Some(p) if p.exists() => p,
        _ => PathBuf::from("ffmpeg"),
    }
}

/// Starts the helper; returns its port (fixed when possible: the app's saved data belongs to that address).
pub fn start() -> Option<u16> {
    for port in 47823u16..47833 {
        if let Ok(server) = Server::http(("127.0.0.1", port)) {
            let server = Arc::new(server);
            for _ in 0..8 {
                let s = server.clone();
                thread::spawn(move || {
                    for req in s.incoming_requests() {
                        handle(req);
                    }
                });
            }
            return Some(port);
        }
    }
    None
}

pub fn stop_all() {
    if let Some(s) = CURRENT.lock().take() {
        if let Some(mut c) = s.child.lock().take() {
            let _ = c.kill();
        }
    }
}

pub fn message_box(text: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(h: *mut core::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    let w: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    let c: Vec<u16> = "Mdluex IPTV".encode_utf16().chain(Some(0)).collect();
    unsafe {
        MessageBoxW(core::ptr::null_mut(), w.as_ptr(), c.as_ptr(), 0x10);
    }
}

fn query(url: &str) -> std::collections::HashMap<String, String> {
    let q = url.split_once('?').map(|x| x.1).unwrap_or("");
    q.split('&')
        .filter_map(|kv| {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            let dec = |s: &str| percent_encoding::percent_decode_str(&s.replace('+', " ")).decode_utf8_lossy().to_string();
            if k.is_empty() { None } else { Some((dec(k), dec(v))) }
        })
        .collect()
}

fn header(k: &str, v: &str) -> Header {
    Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap()
}

fn send_json(req: Request, v: Value) {
    let r = Response::from_string(v.to_string())
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
        .with_header(header("Cache-Control", "no-store"))
        .with_header(header("Access-Control-Allow-Origin", "*"));
    let _ = req.respond(r);
}

fn handle(mut req: Request) {
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("/").to_string();
    match path.as_str() {
        "/play" => play(req, query(&url)),
        "/info" => {
            let q = query(&url);
            let v = info_json(q.get("id").map(String::as_str).unwrap_or(""));
            send_json(req, v)
        }
        "/cues" => {
            let q = query(&url);
            let v = cues(q.get("id").map(String::as_str).unwrap_or(""), q.get("from").and_then(|x| x.parse().ok()).unwrap_or(0));
            send_json(req, v)
        }
        "/stop" => {
            stop_all();
            send_json(req, json!({ "ok": true }))
        }
        "/fetch" => {
            let mut body = String::new();
            let _ = req.as_reader().read_to_string(&mut body);
            let v = fetch(&body);
            send_json(req, v)
        }
        _ => serve_file(req, &path),
    }
}

fn serve_file(req: Request, path: &str) {
    let p = path.trim_start_matches('/');
    let p = if p.is_empty() { "index.html" } else { p };
    match AppFiles::get(p) {
        Some(f) => {
            let mime = mime_guess::from_path(p).first_or_octet_stream().to_string();
            let r = Response::from_data(f.data.into_owned())
                .with_header(header("Content-Type", &mime))
                // local and instant: always the copy inside this .exe (a cached one could be from an older version)
                .with_header(header("Cache-Control", "no-cache"));
            let _ = req.respond(r);
        }
        None => {
            let _ = req.respond(Response::from_string("not found").with_status_code(404));
        }
    }
}

/* ------------------------------------------------------------------ playing */

static STREAM: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"Stream #0:(\d+)(?:\[0x[0-9a-fA-F]+\])?(?:\(([A-Za-z]{2,3})\))?: (Video|Audio|Subtitle): ([A-Za-z0-9_]+)(.*)").unwrap()
});
static DURATION: Lazy<Regex> = Lazy::new(|| Regex::new(r"Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)").unwrap());
static TITLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s+title\s*:\s*(.+)$").unwrap());
static SIZE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(\d{3,5})x(\d{3,5})\b").unwrap());
static LAYOUT: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(mono|stereo|2\.1|4\.0|5\.0|5\.1|6\.1|7\.1|\d+ channels)").unwrap());

/// subtitle formats FFmpeg can turn into text lines (pictures — PGS, DVD — can't)
fn text_sub(codec: &str) -> bool {
    matches!(codec, "subrip" | "srt" | "ass" | "ssa" | "mov_text" | "webvtt" | "text" | "microdvd" | "subviewer" | "jacosub" | "sami" | "realtext" | "stl")
}

fn info_json(id: &str) -> Value {
    let cur = CURRENT.lock();
    let Some(s) = cur.as_ref().filter(|s| s.id == id) else { return json!({ "missing": true }) };
    let i = s.info.lock();
    json!({
        "probed": i.probed, "duration": i.duration, "video": i.video, "width": i.width, "height": i.height,
        "audio": i.audio.iter().enumerate().map(|(n, t)| t.json(n, false)).collect::<Vec<_>>(),
        "subs": i.subs.iter().enumerate().map(|(n, t)| t.json(n, text_sub(&t.codec))).collect::<Vec<_>>(),
        "converting": i.converting, "exited": i.exited, "error": i.error,
    })
}

fn cues(id: &str, from: usize) -> Value {
    let vtt = {
        let cur = CURRENT.lock();
        match cur.as_ref().filter(|s| s.id == id) {
            Some(s) => s.vtt.clone(),
            None => return json!({ "cues": [], "next": from }),
        }
    };
    let text = std::fs::read_to_string(&vtt).unwrap_or_default();
    let mut out = vec![];
    // complete blocks only (the last one may still be being written)
    let blocks: Vec<&str> = text.split("\n\n").collect();
    let done = if text.ends_with("\n\n") { blocks.len() } else { blocks.len().saturating_sub(1) };
    let mut n = 0;
    for b in blocks.iter().take(done) {
        let b = b.replace('\r', "");
        let mut lines = b.lines().skip_while(|l| !l.contains("-->"));
        let Some(timing) = lines.next() else { continue };
        let (a, z) = match timing.split_once("-->") { Some(x) => x, None => continue };
        let (s, e) = (vtt_time(a.trim()), vtt_time(z.trim().split_whitespace().next().unwrap_or("")));
        let t: Vec<&str> = lines.collect();
        if n >= from {
            out.push(json!({ "s": s, "e": e, "t": t.join("\n") }));
        }
        n += 1;
    }
    json!({ "cues": out, "next": n })
}

fn vtt_time(s: &str) -> f64 {
    let parts: Vec<f64> = s.split(':').map(|x| x.parse().unwrap_or(0.0)).collect();
    match parts.len() {
        3 => parts[0] * 3600.0 + parts[1] * 60.0 + parts[2],
        2 => parts[0] * 60.0 + parts[1],
        _ => 0.0,
    }
}

struct Opts {
    url: String,
    ss: f64,
    audio: usize,
    sub: Option<usize>,
    live: bool,
    hevc_ok: bool,
}

fn ffmpeg_args(o: &Opts, convert_video: bool, vtt: &PathBuf) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-nostdin", "-loglevel", "info"].map(String::from).to_vec();
    if o.url.starts_with("http") {
        a.extend(["-user_agent", UA, "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "10"].map(String::from));
    }
    // some providers hide HLS pieces behind other file endings (.js, .png…); FFmpeg refuses those unless told not to.
    // Only for HLS addresses: other inputs reject the option.
    if o.url.split('?').next().unwrap_or("").to_ascii_lowercase().ends_with(".m3u8") {
        a.extend(["-extension_picky", "0"].map(String::from));
    }
    if o.ss > 0.5 && !o.live {
        a.extend(["-ss".into(), format!("{:.3}", o.ss)]);
    }
    a.extend(["-i".into(), o.url.clone()]);
    a.extend(["-map".into(), "0:v:0?".into(), "-map".into(), format!("0:a:{}?", o.audio)]);
    if convert_video {
        a.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-vf", "scale='min(1920,iw)':-2"].map(String::from));
    } else {
        a.extend(["-c:v", "copy"].map(String::from));
    }
    a.extend(["-c:a", "aac", "-b:a", "192k", "-ac", "2", "-sn", "-dn"].map(String::from));
    a.extend(["-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "1000000", "pipe:1"].map(String::from));
    if let Some(s) = o.sub {
        a.extend(["-map".into(), format!("0:s:{s}"), "-c:s".into(), "webvtt".into(), "-f".into(), "webvtt".into(), "-flush_packets".into(), "1".into(), "-y".into(), vtt.display().to_string()]);
    }
    a
}

fn spawn(args: &[String]) -> Option<Child> {
    Command::new(ffmpeg())
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(NO_WINDOW)
        .spawn()
        .ok()
}

/// Reads FFmpeg's report: the input's length and tracks, then sends the video codec once it knows it.
fn watch_stderr(child: &mut Child, info: Arc<Mutex<Info>>, first: bool, decided: Option<mpsc::Sender<String>>) {
    let Some(err) = child.stderr.take() else { return };
    thread::spawn(move || {
        let mut in_input = false;
        let mut last_kind = String::new();
        let mut decided = decided;
        for line in BufReader::new(err).lines().map_while(Result::ok) {
            if line.starts_with("Input #0") {
                in_input = true;
                continue;
            }
            if line.starts_with("Output #0") || line.starts_with("Stream mapping:") {
                if in_input {
                    in_input = false;
                    let video = {
                        let mut i = info.lock();
                        i.probed = true;
                        i.video.clone()
                    };
                    if let Some(tx) = decided.take() {
                        let _ = tx.send(video);
                    }
                }
                continue;
            }
            if in_input && first {
                if let Some(m) = DURATION.captures(&line) {
                    let d = m[1].parse::<f64>().unwrap_or(0.0) * 3600.0 + m[2].parse::<f64>().unwrap_or(0.0) * 60.0 + m[3].parse::<f64>().unwrap_or(0.0);
                    info.lock().duration = d;
                } else if let Some(m) = STREAM.captures(&line) {
                    let lang = m.get(2).map(|x| x.as_str().to_string()).unwrap_or_default();
                    let codec = m[4].to_string();
                    let rest = m[5].to_string();
                    let mut i = info.lock();
                    match &m[3] {
                        "Video" if i.video.is_empty() && !rest.contains("attached pic") => {
                            i.video = codec;
                            if let Some(s) = SIZE.captures(&rest) {
                                i.width = s[1].parse().unwrap_or(0);
                                i.height = s[2].parse().unwrap_or(0);
                            }
                            last_kind = "v".into();
                        }
                        "Audio" => {
                            let layout = LAYOUT.captures(&rest).map(|x| x[1].to_string()).unwrap_or_default();
                            i.audio.push(Track { lang, title: String::new(), codec, layout });
                            last_kind = "a".into();
                        }
                        "Subtitle" => {
                            i.subs.push(Track { lang, title: String::new(), codec, layout: String::new() });
                            last_kind = "s".into();
                        }
                        _ => last_kind.clear(),
                    }
                } else if let Some(m) = TITLE.captures(&line) {
                    let mut i = info.lock();
                    let t = m[1].trim().to_string();
                    match last_kind.as_str() {
                        "a" => { if let Some(x) = i.audio.last_mut() { if x.title.is_empty() { x.title = t; } } }
                        "s" => { if let Some(x) = i.subs.last_mut() { if x.title.is_empty() { x.title = t; } } }
                        _ => {}
                    }
                }
            }
            let low = line.to_lowercase();
            if low.contains("server returned") || low.contains("connection refused") || low.contains("invalid data found")
                || low.contains("error opening input") || low.contains("connection timed out") || low.contains("no such file")
            {
                info.lock().error = line.trim().to_string();
            }
        }
        // the report ends when FFmpeg ends; tell a waiting /play that nothing more is coming
        if let Some(tx) = decided.take() {
            let _ = tx.send(String::new());
        }
        info.lock().exited = true;
    });
}

/// The response body: whatever FFmpeg writes, passed on as it comes.
struct Pipe {
    rx: mpsc::Receiver<Vec<u8>>,
    buf: Vec<u8>,
    pos: usize,
}
impl Read for Pipe {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.pos >= self.buf.len() {
            match self.rx.recv() {
                Ok(b) => { self.buf = b; self.pos = 0; }
                Err(_) => return Ok(0),
            }
        }
        let n = (self.buf.len() - self.pos).min(out.len());
        out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

fn play(req: Request, q: std::collections::HashMap<String, String>) {
    let id = q.get("id").cloned().unwrap_or_default();
    let o = Opts {
        url: q.get("u").cloned().unwrap_or_default(),
        ss: q.get("ss").and_then(|x| x.parse().ok()).unwrap_or(0.0),
        audio: q.get("a").and_then(|x| x.parse().ok()).unwrap_or(0),
        sub: q.get("s").and_then(|x| x.parse::<i64>().ok()).filter(|x| *x >= 0).map(|x| x as usize),
        live: q.get("live").map(|x| x == "1").unwrap_or(false),
        hevc_ok: q.get("hevc").map(|x| x == "1").unwrap_or(false),
    };
    if !(o.url.starts_with("http://") || o.url.starts_with("https://") || o.url.starts_with("rtmp") || o.url.starts_with("rtsp")) {
        let _ = req.respond(Response::from_string("bad address").with_status_code(400));
        return;
    }
    // one stream at a time: the previous one (and its connection to the provider) ends first
    stop_all();
    let vtt = std::env::temp_dir().join(format!("mdluex-subs-{}.vtt", std::process::id()));
    let _ = std::fs::remove_file(&vtt);
    let info = Arc::new(Mutex::new(Info::default()));
    let child_slot: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(None));
    let (dtx, drx) = mpsc::channel::<String>();
    let Some(mut child) = spawn(&ffmpeg_args(&o, false, &vtt)) else {
        let _ = req.respond(Response::from_string("FFmpeg is missing").with_status_code(500));
        return;
    };
    watch_stderr(&mut child, info.clone(), true, Some(dtx));
    let mut out1 = child.stdout.take();
    *child_slot.lock() = Some(child);
    *CURRENT.lock() = Some(Session { id: id.clone(), info: info.clone(), child: child_slot.clone(), vtt: vtt.clone() });

    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(48);
    let slot = child_slot.clone();
    thread::spawn(move || {
        // wait until FFmpeg knows the video format: copy it, or convert it if the PC can't show it
        let video = drx.recv_timeout(Duration::from_secs(45)).unwrap_or_default();
        let showable = matches!(video.as_str(), "h264" | "" | "av1" | "vp9") || (video == "hevc" && o.hevc_ok);
        let mut out = if showable {
            out1.take()
        } else {
            if let Some(mut c) = slot.lock().take() { let _ = c.kill(); let _ = c.wait(); }
            drop(out1.take());
            info.lock().converting = true;
            info.lock().exited = false;
            match spawn(&ffmpeg_args(&o, true, &vtt)) {
                Some(mut c2) => {
                    watch_stderr(&mut c2, info.clone(), false, None);
                    let so = c2.stdout.take();
                    *slot.lock() = Some(c2);
                    so
                }
                None => None,
            }
        };
        let Some(mut out) = out.take() else { return };
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match out.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        // the window stopped reading (seek, another video, closed): end this FFmpeg
                        if let Some(mut c) = slot.lock().take() { let _ = c.kill(); }
                        break;
                    }
                }
            }
        }
    });
    let r = Response::new(
        200.into(),
        vec![header("Content-Type", "video/mp4"), header("Cache-Control", "no-store"), header("Access-Control-Allow-Origin", "*")],
        Pipe { rx, buf: vec![], pos: 0 },
        None,
        None,
    );
    let _ = req.respond(r);
}

/* ------------------------------------------------------------------ requests for the page */

fn fetch(body: &str) -> Value {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let url = v["url"].as_str().unwrap_or("");
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return json!({ "status": 0, "body": "" });
    }
    let timeout = v["timeout"].as_u64().unwrap_or(20000);
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_millis(timeout)))
        .build()
        .into();
    let mut rq = agent.get(url);
    if let Some(h) = v["headers"].as_object() {
        for (k, val) in h {
            if let Some(s) = val.as_str() {
                rq = rq.header(k.as_str(), s);
            }
        }
    }
    match rq.call() {
        Ok(mut r) => {
            let status = r.status().as_u16();
            let text = r.body_mut().with_config().limit(40 * 1024 * 1024).read_to_string().unwrap_or_default();
            json!({ "status": status, "body": text })
        }
        Err(_) => json!({ "status": 0, "body": "" }),
    }
}
