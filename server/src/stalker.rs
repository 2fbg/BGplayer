//! Stalker (MAG) portal bridge. TV apps cannot talk to these portals themselves (browsers may not send the
//! Cookie header that carries the MAC address), so the server signs in as a MAG box, imports the portal's
//! channels, movies and series into its own tables and serves them over the usual Xtream API.
//! Play links expire, so every play asks the portal for a fresh one (create_link) and the server relays it.
//! Series episodes are fetched when an app first opens the series (one request per series would make a
//! full sync take hours on big portals), then refreshed at most every 6 hours.
use crate::{db, State};
use axum::{
    extract::{Path, State as S},
    http::StatusCode,
    Json,
};
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Duration,
};

/// What a MAG box says it is; portals refuse other clients, also when the stream itself is fetched.
pub const MAG_UA: &str = "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3";
const X_UA: &str = "Model: MAG250; Link: WiFi";
/// Pages fetched at the same time (portals block boxes that hammer them).
const PAGE_JOBS: usize = 4;
const SYNC_EVERY: i64 = 12 * 3600;
const EPISODES_FRESH: i64 = 6 * 3600;

/* ------------------------------------------------------------------ small helpers (unit tested) */

/// "00-1a-79-12-34-56" / "001A79123456" -> "00:1A:79:12:34:56"; None when it is not a MAC address.
pub fn normalize_mac(s: &str) -> Option<String> {
    let s = s.trim();
    if s.chars().any(|c| !(c.is_ascii_hexdigit() || matches!(c, ':' | '-' | '.' | ' '))) {
        return None;
    }
    let hex: String = s.chars().filter(|c| c.is_ascii_hexdigit()).collect::<String>().to_uppercase();
    if hex.len() != 12 {
        return None;
    }
    Some((0..6).map(|i| &hex[i * 2..i * 2 + 2]).collect::<Vec<_>>().join(":"))
}

/// For messages: keep the maker part only ("00:1A:79:**:**:**").
pub fn mask_mac(mac: &str) -> String {
    format!("{}:**:**:**", mac.get(..8).unwrap_or("**:**:**"))
}

/// The address as typed, made absolute and without a query.
fn clean_url(url: &str) -> String {
    let mut u = url.trim().to_string();
    if !u.contains("://") {
        u = format!("http://{u}");
    }
    if let Some(i) = u.find(['?', '#']) {
        u.truncate(i);
    }
    u
}

/// Portal folder without the box page: "http://p.tv:8080/stalker_portal/c/" -> "http://p.tv:8080/stalker_portal".
pub fn portal_root(url: &str) -> String {
    let mut u = clean_url(url).trim_end_matches('/').to_string();
    loop {
        let before = u.len();
        for tail in ["/portal.php", "/server/load.php", "/index.html", "/c"] {
            if u.to_lowercase().ends_with(tail) {
                u.truncate(u.len() - tail.len());
                u = u.trim_end_matches('/').to_string();
            }
        }
        if u.len() == before {
            return u;
        }
    }
}

/// "http://p.tv:8080/a/b" -> "http://p.tv:8080"
pub fn origin(url: &str) -> String {
    let start = url.find("://").map(|i| i + 3).unwrap_or(0);
    match url[start..].find('/') {
        Some(i) => url[..start + i].to_string(),
        None => url.to_string(),
    }
}

/// Where the portal's API may live, most likely first.
pub fn api_candidates(url: &str) -> Vec<String> {
    let typed = clean_url(url);
    let root = portal_root(url);
    let org = origin(&root);
    let mut v = vec![];
    if typed.to_lowercase().ends_with(".php") {
        v.push(typed);
    }
    if root.to_lowercase().ends_with("/stalker_portal") {
        v.push(format!("{root}/server/load.php"));
        v.push(format!("{org}/portal.php"));
    } else {
        v.push(format!("{root}/portal.php"));
        v.push(format!("{root}/stalker_portal/server/load.php"));
        v.push(format!("{root}/server/load.php"));
        v.push(format!("{org}/portal.php"));
        v.push(format!("{org}/stalker_portal/server/load.php"));
    }
    let mut seen = HashSet::new();
    v.retain(|x| seen.insert(x.clone()));
    v
}

/// Folder of the API endpoint, used for relative picture paths.
fn api_base(api: &str) -> String {
    let l = api.to_lowercase();
    for tail in ["/server/load.php", "/portal.php"] {
        if l.ends_with(tail) {
            return api[..api.len() - tail.len()].to_string();
        }
    }
    api.rsplit_once('/').map(|x| x.0.to_string()).unwrap_or_else(|| api.to_string())
}

/// create_link answers "ffmpeg http://…" or "auto http://…": the real address is what follows.
pub fn clean_cmd(cmd: &str) -> String {
    let mut s = cmd.trim();
    loop {
        let l = s.to_lowercase();
        match ["ffmpeg ", "auto "].iter().find(|p| l.starts_with(*p)) {
            Some(p) => s = s[p.len()..].trim_start(),
            None => return s.trim().to_string(),
        }
    }
}

/// A link the server can actually open (portals answer "…&stream=&…" when the channel is not available).
pub fn is_playable(u: &str) -> bool {
    let l = u.to_lowercase();
    ["http://", "https://", "rtmp://", "rtsp://", "udp://"].iter().any(|p| l.starts_with(p)) && !l.contains("stream=&") && !l.ends_with("stream=")
}

/// Absolute picture address: logos are often bare file names under misc/logos/320.
pub fn art_url(api: &str, path: &str, logo: bool) -> String {
    let p = path.trim();
    if p.is_empty() || p.starts_with("http://") || p.starts_with("https://") {
        return p.to_string();
    }
    if p.starts_with('/') {
        return format!("{}{p}", origin(api));
    }
    if logo {
        format!("{}/misc/logos/320/{p}", api_base(api))
    } else {
        format!("{}/{p}", api_base(api))
    }
}

static EXT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\.(mkv|avi|mp4|m4v|mov|ts|webm|flv|mpg|mpeg|wmv)(?:$|[?&\s/])").unwrap());
/// Container shown to apps (some pick their player by it); portals rarely say, mp4 is the safe guess.
pub fn guess_ext(cmd: &str) -> String {
    EXT.captures(cmd).map(|m| m[1].to_lowercase()).unwrap_or_else(|| "mp4".into())
}

pub fn first_number(s: &str) -> Option<i64> {
    let d: String = s.chars().skip_while(|c| !c.is_ascii_digit()).take_while(|c| c.is_ascii_digit()).collect();
    d.parse().ok()
}

/// Portals mix strings and numbers for the same field.
fn txt(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => (if *b { "1" } else { "0" }).to_string(),
        _ => String::new(),
    }
}
fn num(v: &Value) -> Option<i64> {
    txt(v).parse::<f64>().ok().map(|f| f as i64)
}
fn truthy(v: &Value) -> bool {
    matches!(txt(v).as_str(), "1" | "true")
}
/// Lists come as `js: [...]` or `js: {data: [...]}`.
fn items(js: &Value) -> Vec<Value> {
    js.as_array().or_else(|| js["data"].as_array()).cloned().unwrap_or_default()
}
fn first_text(v: &Value, keys: &[&str]) -> String {
    keys.iter().map(|k| txt(&v[*k])).find(|s| !s.is_empty()).unwrap_or_default()
}
type Query = Vec<(&'static str, String)>;
fn q(pairs: &[(&'static str, &str)]) -> Query {
    pairs.iter().map(|(k, v)| (*k, v.to_string())).collect()
}
/// Stable made-up box identity (serial number, device id) from the MAC, like a real box always sends the same.
fn derived(mac: &str, salt: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(format!("{salt}{mac}").as_bytes()).iter().map(|b| format!("{b:02X}")).collect()
}

/* ------------------------------------------------------------------ portal session */

enum Fail {
    Auth(String), // sign in again and retry
    Other(String),
}
impl Fail {
    fn text(self) -> String {
        match self {
            Fail::Auth(e) | Fail::Other(e) => e,
        }
    }
}

pub struct Session {
    key: String, // url + mac this session was made for (an edited portal gets a new one)
    url: String,
    root: String,
    mac: String,
    http: reqwest::Client,
    api: Mutex<String>,   // endpoint that answered the handshake
    token: Mutex<String>, // never logged
    hs: tokio::sync::Mutex<()>,
}

impl Session {
    fn request(&self, api: &str, query: &[(&'static str, String)], auth: bool) -> reqwest::RequestBuilder {
        use reqwest::header;
        let mut r = self
            .http
            .get(api)
            .query(query)
            .query(&[("JsHttpRequest", "1-xml")])
            .header(header::USER_AGENT, MAG_UA)
            .header("X-User-Agent", X_UA)
            .header(header::COOKIE, format!("mac={}; stb_lang=en; timezone=UTC", urlencoding::encode(&self.mac)))
            .header(header::REFERER, format!("{}/c/", self.root))
            .timeout(Duration::from_secs(30));
        if auth {
            let t = self.token.lock().clone();
            if !t.is_empty() {
                r = r.bearer_auth(t);
            }
        }
        r
    }

    async fn raw(&self, api: &str, query: &[(&'static str, String)], auth: bool) -> Result<Value, Fail> {
        // errors without the URL: keep messages short and free of portal details
        let resp = self.request(api, query, auth).send().await.map_err(|e| Fail::Other(format!("Portal unreachable: {}", e.without_url())))?;
        let status = resp.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(Fail::Auth(format!("Portal refused access ({status})")));
        }
        if !status.is_success() {
            return Err(Fail::Other(format!("Portal answered {status}")));
        }
        let text = resp.text().await.map_err(|e| Fail::Other(format!("Portal reply broken: {}", e.without_url())))?;
        let text = text.trim();
        if text.is_empty() {
            return Err(Fail::Auth("Portal sent an empty reply".into()));
        }
        let v: Value = serde_json::from_str(text).map_err(|_| {
            if text.to_lowercase().contains("authoriz") {
                Fail::Auth("Portal refused access".into())
            } else {
                Fail::Other("This address is not a Stalker portal (no JSON reply)".into())
            }
        })?;
        match v.get("js") {
            None | Some(Value::Null) => Err(Fail::Auth("Portal sent an empty reply".into())),
            Some(js) => Ok(js.clone()),
        }
    }

    async fn handshake_on(&self, api: &str) -> Result<String, Fail> {
        let hs = |t: &str| q(&[("type", "stb"), ("action", "handshake"), ("token", t)]);
        let js = self.raw(api, &hs(""), false).await?;
        let t = txt(&js["token"]);
        if !t.is_empty() {
            return Ok(t);
        }
        // some portals expect the box to make up its own token
        let mine = derived(&self.mac, &format!("token{}", db::now()))[..32].to_string();
        let js = self.raw(api, &hs(&mine), false).await?;
        let t = txt(&js["token"]);
        Ok(if t.is_empty() { mine } else { t })
    }

    fn profile_query(&self) -> Query {
        let sn = derived(&self.mac, "sn")[..13].to_string();
        let dev = derived(&self.mac, "device");
        let now = db::now().to_string();
        q(&[
            ("type", "stb"), ("action", "get_profile"), ("hd", "1"),
            ("ver", "ImageDescription: 0.2.18-r23-250; ImageDate: Thu Sep 13 11:31:16 EEST 2018; PORTAL version: 5.6.2; API Version: JS API version: 343; STB API version: 146; Player Engine version: 0x58c"),
            ("num_banks", "2"), ("sn", &sn), ("stb_type", "MAG250"), ("client_type", "STB"), ("image_version", "218"),
            ("video_out", "hdmi"), ("device_id", &dev), ("device_id2", &dev), ("signature", ""), ("auth_second_step", "1"),
            ("hw_version", "1.7-BD-00"), ("not_valid_token", "0"), ("timestamp", &now), ("api_signature", "262"), ("prehash", ""),
        ])
    }

    /// Handshake (finding the endpoint the first time) and get_profile. `stale` is the token that failed:
    /// when another request already replaced it, nothing more is needed.
    async fn login(&self, stale: &str) -> Result<(), String> {
        let _one_at_a_time = self.hs.lock().await;
        let current = self.token.lock().clone();
        if !current.is_empty() && current != stale {
            return Ok(());
        }
        let known = self.api.lock().clone();
        let mut cands = api_candidates(&self.url);
        if !known.is_empty() {
            cands.retain(|c| *c != known);
            cands.insert(0, known);
        }
        let mut last = "No Stalker portal found at this address".to_string();
        // a portal that answered "not allowed" says more than a 404 from the other address tried after it
        let mut refused: Option<String> = None;
        for api in cands {
            match self.handshake_on(&api).await {
                Ok(tok) => {
                    *self.api.lock() = api.clone();
                    *self.token.lock() = tok;
                    // some portals only serve lists after it, others fail it: either way carry on
                    let _ = self.raw(&api, &self.profile_query(), true).await;
                    return Ok(());
                }
                Err(Fail::Auth(_)) => {
                    refused.get_or_insert_with(|| "The portal did not accept this MAC address (check it with your provider)".to_string());
                }
                Err(e) => last = e.text(),
            }
        }
        Err(refused.unwrap_or(last))
    }

    /// One API call; signs in again once when the portal says the token is no longer good.
    pub async fn get(&self, query: &[(&'static str, String)]) -> Result<Value, String> {
        let signed_in = !self.token.lock().is_empty();
        if !signed_in {
            self.login("").await?;
        }
        let api = self.api.lock().clone();
        match self.raw(&api, query, true).await {
            Ok(v) => Ok(v),
            Err(Fail::Other(e)) => Err(e),
            Err(Fail::Auth(_)) => {
                let stale = self.token.lock().clone();
                self.login(&stale).await?;
                let api = self.api.lock().clone();
                self.raw(&api, query, true).await.map_err(Fail::text)
            }
        }
    }

    async fn get_retry(&self, query: &[(&'static str, String)]) -> Result<Value, String> {
        match self.get(query).await {
            Ok(v) => Ok(v),
            Err(_) => {
                tokio::time::sleep(Duration::from_secs(1)).await;
                self.get(query).await
            }
        }
    }

    fn api(&self) -> String {
        self.api.lock().clone()
    }
}

/// Portal sessions and running syncs, kept in the app state.
#[derive(Default)]
pub struct Hub {
    sessions: Mutex<HashMap<i64, Arc<Session>>>,
    progress: Mutex<HashMap<i64, String>>, // portal id -> what its running sync is doing
}

fn session(st: &State, id: i64) -> Result<Arc<Session>, String> {
    let row: Option<(String, String)> = st
        .db
        .lock()
        .query_row("SELECT url, mac FROM stalker_portals WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .ok()
        .flatten();
    let (url, mac) = row.ok_or("This portal was removed")?;
    let key = format!("{url}\n{mac}");
    let mut m = st.stalker.sessions.lock();
    if let Some(s) = m.get(&id).filter(|s| s.key == key) {
        return Ok(s.clone());
    }
    let s = Arc::new(Session {
        key,
        root: portal_root(&url),
        url,
        mac,
        http: st.http.clone(),
        api: Mutex::new(String::new()),
        token: Mutex::new(String::new()),
        hs: tokio::sync::Mutex::new(()),
    });
    m.insert(id, s.clone());
    Ok(s)
}

fn set_progress(st: &State, id: i64, msg: impl Into<String>) {
    if let Some(p) = st.stalker.progress.lock().get_mut(&id) {
        *p = msg.into();
    }
}

/// Every item of a paged get_ordered_list; pages after the first are fetched a few at a time.
/// Fails when any page failed, so a sync never deletes what it simply could not see.
async fn fetch_paged(s: &Arc<Session>, base: Query, on_page: impl Fn(usize, usize)) -> Result<Vec<Value>, String> {
    let page = |p: usize| {
        let mut qq = base.clone();
        qq.push(("p", p.to_string()));
        qq
    };
    let first = s.get_retry(&page(1)).await?;
    let mut out = items(&first);
    if out.is_empty() {
        return Ok(out);
    }
    match num(&first["total_items"]) {
        Some(total) => {
            let per = num(&first["max_page_items"]).filter(|n| *n > 0).unwrap_or(out.len() as i64) as usize;
            let total = total.max(0) as usize;
            if total <= out.len() {
                return Ok(out);
            }
            let pages = total.div_ceil(per.max(1)).min(5000);
            let mut stream = futures_util::stream::iter(2..=pages)
                .map(|p| {
                    let s = s.clone();
                    let qq = page(p);
                    async move { s.get_retry(&qq).await.map(|js| items(&js)) }
                })
                .buffered(PAGE_JOBS);
            let mut done = 1;
            while let Some(r) = stream.next().await {
                out.extend(r?);
                done += 1;
                on_page(done, pages);
            }
        }
        None => {
            // no total given: read on until an empty page (or one that repeats, when "p" is ignored)
            let mut prev = txt(&out[0]["id"]);
            for p in 2..=500 {
                let got = items(&s.get_retry(&page(p)).await?);
                if got.is_empty() || txt(&got[0]["id"]) == prev {
                    break;
                }
                prev = txt(&got[0]["id"]);
                out.extend(got);
                on_page(p, 0);
            }
        }
    }
    Ok(out)
}

/* ------------------------------------------------------------------ sync */

fn portal_exists(tx: &Transaction, pid: i64) -> bool {
    tx.query_row("SELECT COUNT(*) FROM stalker_portals WHERE id=?1", [pid], |r| r.get::<_, i64>(0)).unwrap_or(0) > 0
}

/// Category of a portal, found by the portal's own id; the admin may rename or reorder it.
fn portal_cat(tx: &Transaction, pid: i64, kind: &str, pref: &str, name: &str, sort: usize) -> rusqlite::Result<i64> {
    if let Some(id) = tx
        .query_row("SELECT id FROM categories WHERE portal_id=?1 AND kind=?2 AND portal_ref=?3", params![pid, kind, pref], |r| r.get(0))
        .optional()?
    {
        return Ok(id);
    }
    tx.execute("INSERT INTO categories(kind,name,sort,portal_id,portal_ref) VALUES(?1,?2,?3,?4,?5)", params![kind, name, sort as i64, pid, pref])?;
    Ok(tx.last_insert_rowid())
}

/// Delete this portal's rows of `table` (narrowed by `extra`) that the sync did not see.
fn prune(tx: &Transaction, table: &str, pid: i64, extra: &str, seen: &HashSet<i64>) -> rusqlite::Result<usize> {
    let ids: Vec<i64> = tx
        .prepare(&format!("SELECT id FROM {table} WHERE portal_id=?1 {extra}"))?
        .query_map([pid], |r| r.get(0))?
        .flatten()
        .filter(|id| !seen.contains(id))
        .collect();
    for id in &ids {
        if table == "categories" {
            for t in ["live_streams", "movies", "series"] {
                tx.execute(&format!("UPDATE {t} SET category_id=NULL WHERE category_id=?1"), [id])?;
            }
        }
        if table == "series" {
            tx.execute("DELETE FROM episodes WHERE series_id=?1", [id])?;
        }
        tx.execute(&format!("DELETE FROM {table} WHERE id=?1"), [id])?;
    }
    Ok(ids.len())
}

async fn sync_live(st: &State, pid: i64, s: &Arc<Session>) -> Result<usize, String> {
    set_progress(st, pid, "Live TV: categories…");
    let genres = s.get_retry(&q(&[("type", "itv"), ("action", "get_genres")])).await.map(|js| items(&js)).unwrap_or_default();
    set_progress(st, pid, "Live TV: channels…");
    let mut chans = s.get_retry(&q(&[("type", "itv"), ("action", "get_all_channels")])).await.map(|js| items(&js)).unwrap_or_default();
    if chans.is_empty() {
        let base = q(&[("type", "itv"), ("action", "get_ordered_list"), ("genre", "*"), ("fav", "0"), ("sortby", "number")]);
        chans = fetch_paged(s, base, |d, n| set_progress(st, pid, format!("Live TV: page {d} of {n}"))).await?;
    }
    if chans.is_empty() {
        return Err("the portal listed no channels".into());
    }
    let (st2, api) = (st.clone(), s.api());
    tokio::task::spawn_blocking(move || save_live(&st2, pid, &api, &genres, &chans).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

fn save_live(st: &State, pid: i64, api: &str, genres: &[Value], chans: &[Value]) -> rusqlite::Result<usize> {
    let mut c = st.db.lock();
    let tx = c.transaction()?;
    if !portal_exists(&tx, pid) {
        return Ok(0);
    }
    let mut cats = HashMap::new();
    let mut seen_cats = HashSet::new();
    for (i, g) in genres.iter().enumerate() {
        let gid = txt(&g["id"]);
        if gid.is_empty() || gid == "*" {
            continue;
        }
        let name = first_text(g, &["title", "name"]);
        let id = portal_cat(&tx, pid, "live", &gid, if name.is_empty() { "Live TV" } else { &name }, i)?;
        cats.insert(gid, id);
        seen_cats.insert(id);
    }
    let mut seen = HashSet::new();
    let now = db::now();
    for ch in chans {
        let cid = txt(&ch["id"]);
        let mut cmd = txt(&ch["cmd"]);
        if cmd.is_empty() {
            cmd = txt(&ch["cmds"][0]["url"]);
        }
        if cid.is_empty() || cmd.is_empty() {
            continue;
        }
        let name = first_text(ch, &["name"]);
        let name = if name.is_empty() { format!("Channel {cid}") } else { name };
        let cat = cats.get(&txt(&ch["tv_genre_id"])).copied();
        let sort = num(&ch["number"]).unwrap_or(0);
        let logo = art_url(api, &txt(&ch["logo"]), true);
        let id: Option<i64> =
            tx.query_row("SELECT id FROM live_streams WHERE portal_id=?1 AND portal_ref=?2", params![pid, cid], |r| r.get(0)).optional()?;
        let id = match id {
            // enabled and the guide id stay as the admin set them
            Some(id) => {
                tx.execute(
                    "UPDATE live_streams SET name=?2, category_id=?3, logo=?4, sort=?5, portal_cmd=?6 WHERE id=?1",
                    params![id, name, cat, logo, sort, cmd],
                )?;
                id
            }
            None => {
                tx.execute(
                    "INSERT INTO live_streams(name,category_id,source_url,logo,sort,added,portal_id,portal_ref,portal_cmd) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![name, cat, format!("stalker:{pid}/{cid}"), logo, sort, now, pid, cid, cmd],
                )?;
                tx.last_insert_rowid()
            }
        };
        seen.insert(id);
    }
    prune(&tx, "live_streams", pid, "", &seen)?;
    prune(&tx, "categories", pid, "AND kind='live'", &seen_cats)?;
    tx.commit()?;
    Ok(seen.len())
}

/// Movies and series of the "vod" section, or the separate "series" section some portals have.
/// Returns (movies, series, problems).
async fn sync_vod(st: &State, pid: i64, s: &Arc<Session>, ptype: &'static str) -> Result<(usize, usize, Vec<String>), String> {
    let label = if ptype == "vod" { "Movies" } else { "Series" };
    set_progress(st, pid, format!("{label}: categories…"));
    let cats = items(&s.get_retry(&q(&[("type", ptype), ("action", "get_categories")])).await?);
    let mut wanted: Vec<(String, String)> = cats
        .iter()
        .map(|c| (txt(&c["id"]), first_text(c, &["title", "name"])))
        .filter(|(id, _)| !id.is_empty() && id != "*")
        .collect();
    if wanted.is_empty() {
        if ptype == "series" && cats.is_empty() {
            return Ok((0, 0, vec![])); // this portal has no separate series section
        }
        wanted.push(("*".into(), label.into()));
    }
    let mut found: Vec<(usize, Value)> = vec![];
    let mut problems = vec![];
    let n = wanted.len();
    for (i, (cid, name)) in wanted.iter().enumerate() {
        set_progress(st, pid, format!("{label}: {name} ({} of {n})", i + 1));
        let base = q(&[("type", ptype), ("action", "get_ordered_list"), ("category", cid), ("genre", "*"), ("sortby", "added"), ("fav", "0")]);
        let msg = |d: usize, p: usize| {
            set_progress(st, pid, if p > 0 { format!("{label}: {name} ({} of {n}) - page {d} of {p}", i + 1) } else { format!("{label}: {name} ({} of {n}) - page {d}", i + 1) })
        };
        match fetch_paged(s, base, msg).await {
            Ok(list) => found.extend(list.into_iter().map(|v| (i, v))),
            Err(e) => problems.push(format!("{label} \"{name}\": {e}")),
        }
    }
    set_progress(st, pid, format!("{label}: saving…"));
    let (st2, api, complete) = (st.clone(), s.api(), problems.is_empty());
    let (m, se) = tokio::task::spawn_blocking(move || save_vod(&st2, pid, &api, ptype, &wanted, &found, complete).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())??;
    Ok((m, se, problems))
}

fn save_vod(st: &State, pid: i64, api: &str, ptype: &str, cats: &[(String, String)], found: &[(usize, Value)], complete: bool) -> rusqlite::Result<(usize, usize)> {
    let mut c = st.db.lock();
    let tx = c.transaction()?;
    if !portal_exists(&tx, pid) {
        return Ok((0, 0));
    }
    let now = db::now();
    let mut cat_ids: HashMap<(bool, usize), i64> = HashMap::new();
    let (mut seen_movies, mut seen_series, mut seen_cats) = (HashSet::new(), HashSet::new(), HashSet::new());
    for (ci, it) in found {
        let id = txt(&it["id"]);
        if id.is_empty() {
            continue;
        }
        let is_series = ptype == "series" || truthy(&it["is_series"]);
        // series categories get the section in their ref: the vod and series sections number theirs separately
        let cat = match cat_ids.get(&(is_series, *ci)) {
            Some(x) => *x,
            None => {
                let (cref, cname) = &cats[*ci];
                let x = if is_series {
                    portal_cat(&tx, pid, "series", &format!("{ptype}:{cref}"), cname, *ci)?
                } else {
                    portal_cat(&tx, pid, "movie", cref, cname, *ci)?
                };
                cat_ids.insert((is_series, *ci), x);
                x
            }
        };
        seen_cats.insert(cat);
        let title = first_text(it, &["name", "o_name"]);
        let title = if title.is_empty() { format!("Title {id}") } else { title };
        let year = first_number(&txt(&it["year"])).filter(|y| (1900..2100).contains(y));
        let plot = first_text(it, &["description"]);
        let poster = art_url(api, &first_text(it, &["screenshot_uri", "cover_big", "cover", "pic"]), false);
        let rating = first_text(it, &["rating_imdb", "rating_kinopoisk"]).parse::<f64>().unwrap_or(0.0);
        let genre = first_text(it, &["genres_str"]);
        let cast = first_text(it, &["actors"]);
        let director = first_text(it, &["director"]);
        if is_series {
            let sid: i64 = tx.query_row(
                "INSERT INTO series(title,category_id,folder,year,plot,poster,rating,genre,cast_list,tmdb_id,added,updated,portal_id,portal_ref)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,0,?10,?10,?11,?12)
                 ON CONFLICT(folder) DO UPDATE SET title=excluded.title, category_id=excluded.category_id, portal_id=excluded.portal_id,
                   portal_ref=excluded.portal_ref,
                   year=CASE WHEN series.tmdb_id>0 THEN series.year ELSE excluded.year END,
                   plot=CASE WHEN series.tmdb_id>0 THEN series.plot ELSE excluded.plot END,
                   poster=CASE WHEN series.tmdb_id>0 AND series.poster<>'' THEN series.poster ELSE excluded.poster END,
                   rating=CASE WHEN series.tmdb_id>0 THEN series.rating ELSE excluded.rating END,
                   genre=CASE WHEN series.tmdb_id>0 THEN series.genre ELSE excluded.genre END,
                   cast_list=CASE WHEN series.tmdb_id>0 THEN series.cast_list ELSE excluded.cast_list END
                 RETURNING id",
                params![title, cat, format!("stalker:{pid}:{ptype}:{id}"), year, plot, poster, rating, genre, cast, now, pid, format!("{ptype}:{id}")],
                |r| r.get(0),
            )?;
            seen_series.insert(sid);
        } else {
            let cmd = txt(&it["cmd"]);
            let t = txt(&it["time"]);
            let dur = if t.contains(':') { 0 } else { num(&it["time"]).unwrap_or(0) * 60 }; // minutes
            let mid: i64 = tx.query_row(
                "INSERT INTO movies(title,category_id,path,ext,year,plot,poster,rating,genre,cast_list,director,duration_secs,tmdb_id,added,portal_id,portal_cmd)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,0,?13,?14,?15)
                 ON CONFLICT(path) DO UPDATE SET title=excluded.title, category_id=excluded.category_id, ext=excluded.ext,
                   portal_id=excluded.portal_id, portal_cmd=excluded.portal_cmd,
                   year=CASE WHEN movies.tmdb_id>0 THEN movies.year ELSE excluded.year END,
                   plot=CASE WHEN movies.tmdb_id>0 THEN movies.plot ELSE excluded.plot END,
                   poster=CASE WHEN movies.tmdb_id>0 AND movies.poster<>'' THEN movies.poster ELSE excluded.poster END,
                   rating=CASE WHEN movies.tmdb_id>0 THEN movies.rating ELSE excluded.rating END,
                   genre=CASE WHEN movies.tmdb_id>0 THEN movies.genre ELSE excluded.genre END,
                   cast_list=CASE WHEN movies.tmdb_id>0 THEN movies.cast_list ELSE excluded.cast_list END,
                   director=CASE WHEN movies.tmdb_id>0 THEN movies.director ELSE excluded.director END,
                   duration_secs=CASE WHEN excluded.duration_secs>0 THEN excluded.duration_secs ELSE movies.duration_secs END
                 RETURNING id",
                params![title, cat, format!("stalker:{pid}:vod:{id}"), guess_ext(&cmd), year, plot, poster, rating, genre, cast, director, dur, now, pid, cmd],
                |r| r.get(0),
            )?;
            seen_movies.insert(mid);
        }
    }
    if complete {
        if ptype == "vod" {
            prune(&tx, "movies", pid, "", &seen_movies)?;
            prune(&tx, "categories", pid, "AND kind='movie'", &seen_cats)?;
        }
        prune(&tx, "series", pid, &format!("AND portal_ref LIKE '{ptype}:%'"), &seen_series)?;
        prune(&tx, "categories", pid, &format!("AND kind='series' AND portal_ref LIKE '{ptype}:%'"), &seen_cats)?;
    }
    tx.commit()?;
    Ok((seen_movies.len(), seen_series.len()))
}

/// Full import of one portal; returns (summary, problems).
async fn sync(st: &State, pid: i64) -> (String, String) {
    let s = match session(st, pid) {
        Ok(s) => s,
        Err(e) => return (String::new(), e),
    };
    set_progress(st, pid, "Signing in…");
    *s.token.lock() = String::new(); // a fresh sign-in each sync
    if let Err(e) = s.login("").await {
        return (String::new(), format!("Could not sign in: {e}"));
    }
    let mut problems = vec![];
    let live = match sync_live(st, pid, &s).await {
        Ok(n) => n,
        Err(e) => {
            problems.push(format!("Live TV: {e}"));
            0
        }
    };
    let (mut movies, mut series) = (0, 0);
    for ptype in ["vod", "series"] {
        match sync_vod(st, pid, &s, ptype).await {
            Ok((m, se, p)) => {
                movies += m;
                series += se;
                problems.extend(p);
            }
            // the separate series section is optional
            Err(e) if ptype == "vod" => problems.push(format!("Movies: {e}")),
            Err(_) => {}
        }
    }
    // a disabled portal's content stays hidden
    let on: i64 = st.db.lock().query_row("SELECT enabled FROM stalker_portals WHERE id=?1", [pid], |r| r.get(0)).unwrap_or(1);
    if on == 0 {
        set_visible(st, pid, false);
    }
    (format!("{live} channels, {movies} movies, {series} series"), problems.join("; "))
}

fn claim(st: &State, id: i64) -> bool {
    let mut p = st.stalker.progress.lock();
    if p.contains_key(&id) {
        return false;
    }
    p.insert(id, "Starting…".into());
    true
}
async fn run(st: &State, id: i64) {
    let (status, error) = sync(st, id).await;
    let _ = st.db.lock().execute(
        "UPDATE stalker_portals SET last_sync=?2, status=CASE WHEN ?3<>'' THEN ?3 ELSE status END, error=?4 WHERE id=?1",
        params![id, db::now(), status, error],
    );
    println!("Stalker portal #{id}: {}", if error.is_empty() { status } else if status.is_empty() { error } else { format!("{status} ({error})") });
    st.stalker.progress.lock().remove(&id);
}
/// Sync in the background; false when this portal is already syncing.
pub fn start_sync(st: &State, id: i64) -> bool {
    if !claim(st, id) {
        return false;
    }
    let st = st.clone();
    tokio::spawn(async move { run(&st, id).await });
    true
}

/// Sync every enabled portal every 12 hours.
pub fn spawn_auto(st: State) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            let due: Vec<i64> = {
                let c = st.db.lock();
                let mut qq = c.prepare("SELECT id FROM stalker_portals WHERE enabled=1 AND (last_sync IS NULL OR last_sync<?1)").unwrap();
                qq.query_map([db::now() - SYNC_EVERY], |r| r.get(0)).unwrap().flatten().collect()
            };
            for id in due {
                if claim(&st, id) {
                    run(&st, id).await;
                }
            }
            tokio::time::sleep(Duration::from_secs(1800)).await;
        }
    });
}

fn set_visible(st: &State, pid: i64, on: bool) {
    let c = st.db.lock();
    for t in ["live_streams", "movies", "series"] {
        let _ = c.execute(&format!("UPDATE {t} SET enabled=?2 WHERE portal_id=?1"), params![pid, on as i64]);
    }
}

/* ------------------------------------------------------------------ episodes (on demand) */

struct Ep {
    season: i64,
    episode: i64,
    title: String,
    cmd: String,
    part: String, // the "series" value create_link wants (episode number)
}

async fn fetch_episodes(s: &Arc<Session>, ptype: &'static str, mid: &str) -> Result<Vec<Ep>, String> {
    let seasons = fetch_paged(s, q(&[("type", ptype), ("action", "get_ordered_list"), ("movie_id", mid), ("season_id", "0"), ("episode_id", "0")]), |_, _| {}).await?;
    if seasons.is_empty() {
        return Err("the portal listed no seasons".into());
    }
    let mut out = vec![];
    for (i, se) in seasons.iter().enumerate() {
        let name = first_text(se, &["name", "title"]);
        let snum = num(&se["season_number"]).filter(|n| *n > 0).or_else(|| first_number(&name)).unwrap_or(i as i64 + 1);
        let scmd = txt(&se["cmd"]);
        let listed: Vec<i64> = se["series"].as_array().map(|a| a.iter().filter_map(num).collect()).unwrap_or_default();
        if !listed.is_empty() && !scmd.is_empty() {
            // classic layout: the season has one cmd and a list of episode numbers
            for n in listed {
                out.push(Ep { season: snum, episode: n, title: String::new(), cmd: scmd.clone(), part: n.to_string() });
            }
            continue;
        }
        // newer layout: episodes are their own items with their own cmd
        let sid = txt(&se["id"]);
        let eps = fetch_paged(s, q(&[("type", ptype), ("action", "get_ordered_list"), ("movie_id", mid), ("season_id", &sid), ("episode_id", "0")]), |_, _| {}).await?;
        for (j, e) in eps.iter().enumerate() {
            let cmd = txt(&e["cmd"]);
            if cmd.is_empty() {
                continue;
            }
            let title = first_text(e, &["name", "title"]);
            let n = num(&e["series_number"]).or_else(|| num(&e["episode_number"])).filter(|n| *n > 0).or_else(|| first_number(&title)).unwrap_or(j as i64 + 1);
            out.push(Ep { season: snum, episode: n, title, cmd, part: n.to_string() });
        }
    }
    Ok(out)
}

fn save_episodes(st: &State, pid: i64, series_id: i64, eps: &[Ep]) -> rusqlite::Result<()> {
    let mut c = st.db.lock();
    let tx = c.transaction()?;
    let before: i64 = tx.query_row("SELECT COUNT(*) FROM episodes WHERE series_id=?1", [series_id], |r| r.get(0))?;
    let now = db::now();
    let mut seen = HashSet::new();
    for e in eps {
        let id: i64 = tx.query_row(
            "INSERT INTO episodes(series_id,season,episode,title,path,ext,added,portal_cmd,portal_part) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(path) DO UPDATE SET title=CASE WHEN excluded.title<>'' THEN excluded.title ELSE episodes.title END,
               ext=excluded.ext, portal_cmd=excluded.portal_cmd, portal_part=excluded.portal_part
             RETURNING id",
            params![series_id, e.season, e.episode, e.title, format!("stalker:{pid}:ep:{series_id}:{}:{}", e.season, e.episode), guess_ext(&e.cmd), now, e.cmd, e.part],
            |r| r.get(0),
        )?;
        seen.insert(id);
    }
    let old: Vec<i64> = tx.prepare("SELECT id FROM episodes WHERE series_id=?1")?.query_map([series_id], |r| r.get(0))?.flatten().collect();
    for id in old.into_iter().filter(|id| !seen.contains(id)) {
        tx.execute("DELETE FROM episodes WHERE id=?1", [id])?;
    }
    let grew = seen.len() as i64 > before;
    tx.execute(
        "UPDATE series SET portal_loaded=?2, updated=CASE WHEN ?3 THEN ?2 ELSE updated END WHERE id=?1",
        params![series_id, now, grew],
    )?;
    tx.commit()
}

/// Before an app sees a portal series' episodes: load them when never loaded or older than 6 hours.
/// On failure the stored episodes (if any) are served.
pub async fn ensure_episodes(st: &State, series_id: i64) {
    let row: Option<(Option<i64>, String, i64)> = st
        .db
        .lock()
        .query_row("SELECT portal_id, portal_ref, portal_loaded FROM series WHERE id=?1", [series_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()
        .ok()
        .flatten();
    let Some((Some(pid), pref, loaded)) = row else { return };
    if db::now() - loaded < EPISODES_FRESH {
        return;
    }
    let Some((ptype, mid)) = pref.split_once(':') else { return };
    let ptype: &'static str = if ptype == "series" { "series" } else { "vod" };
    let Ok(s) = session(st, pid) else { return };
    match fetch_episodes(&s, ptype, mid).await {
        Ok(eps) => {
            if let Err(e) = save_episodes(st, pid, series_id, &eps) {
                eprintln!("Stalker portal #{pid}: could not save episodes of series #{series_id}: {e}");
            }
        }
        Err(e) => eprintln!("Stalker portal #{pid}: episodes of series #{series_id} not loaded: {e}"),
    }
}

/* ------------------------------------------------------------------ play */

/// A fresh stream address for a portal item. `kind` is "itv" (live) or "vod" (movies and episodes;
/// `part` is the episode number). Never stored: these links expire.
pub async fn resolve(st: &State, pid: i64, kind: &str, cmd: &str, part: &str) -> Result<String, String> {
    let s = session(st, pid)?;
    let link = |t: &'static str, series: &str| q(&[("type", t), ("action", "create_link"), ("cmd", cmd), ("series", series), ("forced_storage", "undefined"), ("disable_ad", "0"), ("download", "0")]);
    let tries = if kind == "itv" {
        vec![link("itv", "")]
    } else if part.is_empty() {
        vec![link("vod", ""), link("series", "")]
    } else {
        vec![link("vod", part), link("series", part), link("vod", "")]
    };
    let mut last = "The portal gave no play link".to_string();
    for t in tries {
        match s.get(&t).await {
            Ok(js) => {
                let u = clean_cmd(&txt(&js["cmd"]));
                if is_playable(&u) {
                    return Ok(u);
                }
            }
            Err(e) => last = e,
        }
    }
    // some portals already list a working address as the cmd
    let direct = clean_cmd(cmd);
    if is_playable(&direct) && !direct.contains("://localhost") {
        return Ok(direct);
    }
    Err(last)
}

/* ------------------------------------------------------------------ admin API */

type ApiResult = Result<Json<Value>, (StatusCode, String)>;
fn bad(msg: impl ToString) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, msg.to_string())
}

/// GET /api/stalker
pub async fn list(S(st): S<State>, _a: crate::admin::Admin) -> Json<Value> {
    let running = st.stalker.progress.lock().clone();
    let c = st.db.lock();
    let mut qq = c
        .prepare(
            "SELECT p.id,p.name,p.url,p.mac,p.enabled,p.last_sync,p.status,p.error,
               (SELECT COUNT(*) FROM live_streams WHERE portal_id=p.id),
               (SELECT COUNT(*) FROM movies WHERE portal_id=p.id),
               (SELECT COUNT(*) FROM series WHERE portal_id=p.id)
             FROM stalker_portals p ORDER BY p.id",
        )
        .unwrap();
    let rows: Vec<Value> = qq
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            Ok(json!({
                "id": id, "name": r.get::<_, String>(1)?, "url": r.get::<_, String>(2)?, "mac": r.get::<_, String>(3)?,
                "enabled": r.get::<_, i64>(4)?, "last_sync": r.get::<_, Option<i64>>(5)?, "status": r.get::<_, String>(6)?,
                "error": r.get::<_, String>(7)?, "live": r.get::<_, i64>(8)?, "movies": r.get::<_, i64>(9)?, "series": r.get::<_, i64>(10)?,
                "syncing": running.get(&id)
            }))
        })
        .unwrap()
        .flatten()
        .collect();
    Json(Value::Array(rows))
}

fn check_url(v: &Value) -> Result<String, (StatusCode, String)> {
    let u = v.as_str().unwrap_or("").trim();
    if u.is_empty() || u.contains(char::is_whitespace) {
        return Err(bad("Enter the portal address, e.g. http://portal.example.com:8080/c/"));
    }
    Ok(clean_url(u))
}
fn check_mac(v: &Value) -> Result<String, (StatusCode, String)> {
    normalize_mac(v.as_str().unwrap_or("")).ok_or_else(|| bad("Enter the MAC address like 00:1A:79:12:34:56"))
}

/// POST /api/stalker {name, url, mac} - adds the portal and starts its first sync.
pub async fn add(S(st): S<State>, _a: crate::admin::Admin, Json(b): Json<Value>) -> ApiResult {
    let url = check_url(&b["url"])?;
    let mac = check_mac(&b["mac"])?;
    let name = b["name"].as_str().map(str::trim).filter(|n| !n.is_empty()).map(String::from).unwrap_or_else(|| {
        let o = origin(&url);
        o.split("://").nth(1).unwrap_or(&o).to_string()
    });
    let id = {
        let c = st.db.lock();
        c.execute("INSERT INTO stalker_portals(name,url,mac) VALUES(?1,?2,?3)", params![name, url, mac]).map_err(bad)?;
        c.last_insert_rowid()
    };
    println!("Stalker portal #{id} added (MAC {})", mask_mac(&mac));
    start_sync(&st, id);
    Ok(Json(json!({"id": id})))
}

/// PUT /api/stalker/:id {name?, url?, mac?, enabled?}
pub async fn edit(S(st): S<State>, _a: crate::admin::Admin, Path(id): Path<i64>, Json(b): Json<Value>) -> ApiResult {
    let url = if b.get("url").is_some() { Some(check_url(&b["url"])?) } else { None };
    let mac = if b.get("mac").is_some() { Some(check_mac(&b["mac"])?) } else { None };
    {
        let c = st.db.lock();
        if let Some(n) = b["name"].as_str().map(str::trim).filter(|n| !n.is_empty()) {
            c.execute("UPDATE stalker_portals SET name=?2 WHERE id=?1", params![id, n]).map_err(bad)?;
        }
        if let Some(u) = url {
            c.execute("UPDATE stalker_portals SET url=?2 WHERE id=?1", params![id, u]).map_err(bad)?;
        }
        if let Some(m) = mac {
            c.execute("UPDATE stalker_portals SET mac=?2 WHERE id=?1", params![id, m]).map_err(bad)?;
        }
        if let Some(e) = b["enabled"].as_i64() {
            c.execute("UPDATE stalker_portals SET enabled=?2 WHERE id=?1", params![id, (e != 0) as i64]).map_err(bad)?;
        }
    }
    if let Some(e) = b["enabled"].as_i64() {
        set_visible(&st, id, e != 0);
    }
    st.stalker.sessions.lock().remove(&id); // sign in again with the new details
    Ok(Json(json!({"ok": true})))
}

/// DELETE /api/stalker/:id - removes the portal and everything imported from it.
pub async fn remove(S(st): S<State>, _a: crate::admin::Admin, Path(id): Path<i64>) -> ApiResult {
    {
        let mut c = st.db.lock();
        let tx = c.transaction().map_err(bad)?;
        tx.execute("DELETE FROM episodes WHERE series_id IN (SELECT id FROM series WHERE portal_id=?1)", [id]).map_err(bad)?;
        for t in ["live_streams", "movies", "series", "categories"] {
            tx.execute(&format!("DELETE FROM {t} WHERE portal_id=?1"), [id]).map_err(bad)?;
        }
        tx.execute("DELETE FROM stalker_portals WHERE id=?1", [id]).map_err(bad)?;
        tx.commit().map_err(bad)?;
    }
    st.stalker.sessions.lock().remove(&id);
    Ok(Json(json!({"ok": true})))
}

/// POST /api/stalker/:id/sync
pub async fn sync_now(S(st): S<State>, _a: crate::admin::Admin, Path(id): Path<i64>) -> ApiResult {
    Ok(Json(json!({"started": start_sync(&st, id)})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac() {
        assert_eq!(normalize_mac("00-1a-79-12-34-56").as_deref(), Some("00:1A:79:12:34:56"));
        assert_eq!(normalize_mac(" 001A79123456 ").as_deref(), Some("00:1A:79:12:34:56"));
        assert_eq!(normalize_mac("00:1A:79:12:34"), None);
        assert_eq!(normalize_mac("00:1A:79:12:34:5G"), None);
        assert_eq!(mask_mac("00:1A:79:12:34:56"), "00:1A:79:**:**:**");
    }

    #[test]
    fn roots_and_endpoints() {
        assert_eq!(portal_root("http://p.tv:8080/c/"), "http://p.tv:8080");
        assert_eq!(portal_root("p.tv/stalker_portal/c/index.html"), "http://p.tv/stalker_portal");
        assert_eq!(portal_root("http://p.tv/stalker_portal/server/load.php?x=1"), "http://p.tv/stalker_portal");
        assert_eq!(origin("http://p.tv:8080/a/b"), "http://p.tv:8080");
        assert_eq!(api_candidates("http://p.tv:8080/c/")[..2], ["http://p.tv:8080/portal.php".to_string(), "http://p.tv:8080/stalker_portal/server/load.php".to_string()]);
        assert_eq!(api_candidates("http://p.tv/stalker_portal/c/")[0], "http://p.tv/stalker_portal/server/load.php");
        assert_eq!(api_candidates("http://p.tv/portal.php")[0], "http://p.tv/portal.php");
        let c = api_candidates("http://p.tv/c/");
        assert_eq!(c.len(), c.iter().collect::<HashSet<_>>().len());
    }

    #[test]
    fn cmds() {
        assert_eq!(clean_cmd("ffmpeg http://s.tv/play/live.php?stream=1"), "http://s.tv/play/live.php?stream=1");
        assert_eq!(clean_cmd("  auto  http://s.tv/a.ts "), "http://s.tv/a.ts");
        assert_eq!(clean_cmd("http://s.tv/a.ts"), "http://s.tv/a.ts");
        assert!(is_playable("http://s.tv/play/live.php?mac=x&stream=12&extension=ts"));
        assert!(!is_playable("http://s.tv/play/live.php?mac=x&stream=&extension=ts"));
        assert!(!is_playable("/media/123.mpg"));
        assert_eq!(guess_ext("/media/file_1.mkv"), "mkv");
        assert_eq!(guess_ext("eyJ0eXBlIjoibW92aWUifQ=="), "mp4");
        assert_eq!(first_number("Season 12"), Some(12));
        assert_eq!(first_number("none"), None);
    }

    #[test]
    fn pictures() {
        let api = "http://p.tv/stalker_portal/server/load.php";
        assert_eq!(art_url(api, "12.png", true), "http://p.tv/stalker_portal/misc/logos/320/12.png");
        assert_eq!(art_url(api, "/stalker_portal/screenshots/1.jpg", false), "http://p.tv/stalker_portal/screenshots/1.jpg");
        assert_eq!(art_url(api, "https://cdn/x.jpg", false), "https://cdn/x.jpg");
        assert_eq!(art_url(api, "", true), "");
    }

    #[test]
    fn values() {
        assert_eq!(txt(&json!(5)), "5");
        assert_eq!(num(&json!("14")), Some(14));
        assert!(truthy(&json!(1)) && truthy(&json!("1")) && !truthy(&json!("0")));
        assert_eq!(items(&json!({"data": [1, 2]})).len(), 2);
        assert_eq!(items(&json!([1])).len(), 1);
    }
}
