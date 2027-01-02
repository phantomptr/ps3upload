//! The HTTP API the app uses, on this computer only.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{ConnectInfo, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use ps3upload_core::ftp::{Entry, FtpError};
use ps3upload_core::paths::{self, PathError};
use ps3upload_core::webman::{parse_helper_info, parse_sensors, Power, Sensors, WebError, WebMan};
use ps3upload_core::{disc, discover, ftp::Ftp};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;

use crate::access::Access;
use crate::alerts::{self, Alerts};
use crate::autosave::AutoSave;
use crate::builds::{self, Builds};
use crate::care::{self, Care};
use crate::clocked::{Clocked, Task};
use crate::helper;
use crate::jobs::{
    now_ms, Existing, Kind, Options, Queue, Refused, Restore, Status as JobStatus, View,
};
use crate::off::Off;
use crate::pace::{self, Pace};
use crate::phone::{Invitation, Phones};
use crate::play;
use crate::played::{Book, Played};
use crate::plugins::Plugins;
use crate::store::{ftp_port, helper_port, http_port, loader_port, Console, Consoles};
use crate::survey;
use crate::transfer::{address, connect};
use crate::trophies;
use crate::updates::{self, Updates};
use crate::walk;
use crate::{
    discs, doctor, games, inbox, library, log, mcp, newest, report, unpack, update, window,
};

#[derive(Clone)]
struct App {
    consoles: Arc<Consoles>,
    queue: Arc<Queue>,
    /// One picture at a time: a PS3 has few connections to give.
    pictures: Arc<tokio::sync::Semaphore>,
    builds: Arc<Builds>,
    autosave: Arc<AutoSave>,
    care: Arc<Care>,
    updates: Arc<Updates>,
    more: More,
}

/// The smaller things, each with a file of its own.
#[derive(Clone)]
pub struct More {
    pub plugins: Arc<Plugins>,
    pub pace: Arc<Pace>,
    pub off: Arc<Off>,
    pub played: Arc<Book>,
    pub alerts: Arc<Alerts>,
    pub phones: Arc<Phones>,
    pub clocked: Arc<Clocked>,
}

pub struct ApiError(StatusCode, String);
type Api<T> = Result<Json<T>, ApiError>;

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        log::note(&format!("Answered {}: {}", self.0.as_u16(), self.1));
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

fn bad(why: impl ToString) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, why.to_string())
}

impl From<PathError> for ApiError {
    fn from(e: PathError) -> Self {
        bad(e)
    }
}

impl From<FtpError> for ApiError {
    fn from(e: FtpError) -> Self {
        match &e {
            // A sentence of our own, which the page has in every language.
            FtpError::Reply { text, .. } if care::SAID.contains(&text.as_str()) => {
                return bad(text)
            }
            _ => {}
        }
        ApiError(StatusCode::BAD_GATEWAY, e.to_string())
    }
}

impl From<WebError> for ApiError {
    fn from(e: WebError) -> Self {
        ApiError(StatusCode::BAD_GATEWAY, e.to_string())
    }
}

impl From<std::io::Error> for ApiError {
    fn from(e: std::io::Error) -> Self {
        bad(e)
    }
}

impl From<Refused> for ApiError {
    fn from(e: Refused) -> Self {
        match e {
            Refused::NoSuchJob => {
                ApiError(StatusCode::NOT_FOUND, "This transfer is not in the list".into())
            }
            Refused::NotNow => {
                ApiError(StatusCode::CONFLICT, "This is not possible for this transfer now".into())
            }
        }
    }
}

pub fn router(
    consoles: Arc<Consoles>,
    queue: Arc<Queue>,
    autosave: Arc<AutoSave>,
    care: Arc<Care>,
    more: More,
    access: Access,
    assistants: Arc<mcp::Mcp>,
) -> Router {
    let app = App {
        consoles,
        queue,
        pictures: Arc::new(tokio::sync::Semaphore::new(1)),
        builds: Default::default(),
        autosave,
        care,
        updates: Default::default(),
        more,
    };
    let private = access.is_private();
    let api = Router::new()
        .route("/version", get(move || version(private)))
        .route("/openapi.json", get(|| async { Json(mcp::routes::openapi()) }))
        .route("/log", get(log_lines))
        .route("/discover", post(find))
        .route("/consoles", get(consoles_list).post(console_add))
        .route("/consoles/{id}", patch(console_edit).delete(console_remove))
        .route("/consoles/{id}/status", get(status))
        .route("/consoles/{id}/files", get(files))
        .route("/consoles/{id}/size", get(measure))
        .route("/consoles/{id}/speed", get(speed).post(speed_test))
        .route("/consoles/{id}/find", get(find_files))
        .route("/consoles/{id}/mkdir", post(make_dir))
        .route("/consoles/{id}/rename", post(rename))
        .route("/consoles/{id}/delete", post(delete))
        .route("/consoles/{id}/install", post(install))
        .route("/consoles/{id}/notify", post(notify))
        .route("/consoles/{id}/power", post(power))
        .route("/consoles/{id}/boot", post(boot))
        .route("/consoles/{id}/run", get(plugins_known).post(run_plugin))
        .route("/consoles/{id}/fan", post(fan))
        .route("/consoles/{id}/clock", get(clock_look).post(clock_set))
        .route("/consoles/{id}/games", get(games))
        .route("/consoles/{id}/game", get(game_details))
        .route("/consoles/{id}/game/check", get(game_check))
        .route("/consoles/{id}/discs", get(discs_list))
        .route("/consoles/{id}/media", get(media_list))
        .route("/consoles/{id}/disc", get(disc_look).post(disc_load))
        .route("/consoles/{id}/start", post(game_start))
        .route("/consoles/{id}/close", post(game_close))
        .route("/consoles/{id}/updates", get(updates_look).post(updates_start))
        .route("/consoles/{id}/leftovers", get(leftovers).post(leftovers_remove))
        .route("/consoles/{id}/saves", get(saves))
        .route("/consoles/{id}/saves/restore", post(save_restore))
        .route("/consoles/{id}/saves/kept", get(saves_kept))
        .route("/consoles/{id}/saves/auto", get(autosave_get).post(autosave_set))
        .route("/consoles/{id}/picture", get(picture))
        .route("/consoles/{id}/play", get(play_here))
        .route("/consoles/{id}/remote-play/pairing", get(remote_pairing))
        .route("/consoles/{id}/remote-play/pair", post(remote_pair))
        .route("/local", get(local))
        .route("/local/size", post(local_size))
        .route("/local/mkdir", post(local_mkdir))
        .route("/places", get(places))
        .route("/game-folders/inspect", post(game_folder_inspect))
        .route("/updates", get(updates_view).delete(updates_end))
        .route("/unpack", get(unpack_view).post(unpack_start).delete(unpack_end))
        .route("/disc-images/inspect", post(disc_inspect))
        .route(
            "/game-folders/package",
            get(game_package).post(game_package_start).delete(game_package_stop),
        )
        .route("/game-folders/import", post(game_folder_import))
        .route("/inbox", post(inbox_add))
        .route("/report", post(bug_report))
        .route("/window", get(|| async { Json(window::view()) }).post(window_choose))
        .route("/window/show", post(|| async { Json(json!({ "shown": window::bring() })) }))
        .route("/update", get(|| async { Json(update::view()) }).post(update_start))
        .route("/update/newest", get(update_newest))
        .route("/captures", post(capture))
        .route("/transfers", get(transfers).post(transfer_add))
        .route("/consoles/{id}/phone", post(phone_invite).delete(phone_close))
        .route("/phones", get(phone_host))
        .route("/consoles/{id}/trophies", get(trophies_of))
        .route("/consoles/{id}/tasks", get(tasks_list).post(tasks_add))
        .route("/consoles/{id}/tasks/{task}", axum::routing::delete(tasks_remove))
        .route("/alerts", get(alerts_get).post(alerts_choose))
        .route("/alerts/channels", post(alerts_add))
        .route("/alerts/channels/{id}", post(alerts_test).delete(alerts_remove))
        .route("/consoles/{id}/text", get(text_file))
        .route("/pace", get(pace_get).post(pace_set))
        .route("/consoles/{id}/off-when-done", get(off_get).post(off_set))
        .route("/consoles/{id}/played", get(played_list).delete(played_forget))
        .route("/transfers/{id}", axum::routing::delete(transfer_remove))
        .route("/transfers/{id}/{action}", post(transfer_action))
        .fallback(|| async { ApiError(StatusCode::NOT_FOUND, "No such address".into()) });
    Router::new()
        .route(
            "/mcp",
            post(for_assistants).delete(|| async { StatusCode::NO_CONTENT }).fallback(only_post),
        )
        .nest("/api", api.clone().merge(mcp::owner(assistants.clone(), private)))
        .fallback(page)
        .layer(middleware::from_fn_with_state(Arc::new(access), guard))
        .layer(axum::Extension(Tools(api.with_state(app.clone()), assistants)))
        .with_state(app)
}

/// The API as the assistants' tools reach it, behind the same guard as `/mcp` itself.
#[derive(Clone)]
struct Tools(Router, Arc<mcp::Mcp>);

async fn for_assistants(
    axum::Extension(Tools(api, assistants)): axum::Extension<Tools>,
    ConnectInfo(from): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    mcp::serve(&assistants, &api, &from.ip().to_string(), &headers, body).await
}

/// Nothing is sent without being asked, so there is no stream to open.
async fn only_post() -> StatusCode {
    StatusCode::METHOD_NOT_ALLOWED
}

// ---- who may ask -------------------------------------------------------------------------------

/// Any web page open in a browser here can send requests to 127.0.0.1. So `Host` and `Origin` must
/// be this page's own (`access.rs`), and `Sec-Fetch-Site` stops other sites' plain GETs, such as an
/// `<img>` pointing here.
async fn guard(State(access): State<Arc<Access>>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let cross = headers.get("sec-fetch-site").is_some_and(|s| s == "cross-site");
    let path = request.uri().path();
    let api = path.starts_with("/api/") || path == "/mcp";
    let from = request.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    if let Some(ip) = from.filter(|ip| !access.lets_in(*ip)) {
        let why = format!(
            "{} may not use this PS3Upload. Whoever runs it can add the address to PS3UPLOAD_ALLOW_IP",
            ip.to_canonical()
        );
        return ApiError(StatusCode::FORBIDDEN, why).into_response();
    }
    if from.is_none() || !access.is_own_page(headers) || (api && cross) {
        return ApiError(StatusCode::FORBIDDEN, "Only the app's own page may do this".into())
            .into_response();
    }
    if let Some(cookie) = access.cookie_for(path, request.uri().query()) {
        // The key does not stay in the address.
        let to = [(header::SET_COOKIE, cookie), (header::LOCATION, "/".into())];
        return (StatusCode::SEE_OTHER, to).into_response();
    }
    if !access.knows_key(headers) {
        let why = "Only the PS3Upload app on this phone may do this";
        return ApiError(StatusCode::FORBIDDEN, why.into()).into_response();
    }
    let mut response = next.run(request).await;
    let out = response.headers_mut();
    out.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    out.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    response
}

// ---- the page ----------------------------------------------------------------------------------

#[derive(rust_embed::RustEmbed)]
#[folder = "../../../client/dist"]
#[allow_missing = true]
struct Page;

pub async fn page(uri: Uri) -> Response {
    let name = uri.path().trim_start_matches('/');
    let name = if Page::get(name).is_some() { name } else { "index.html" };
    let Some(file) = Page::get(name) else {
        return (StatusCode::NOT_FOUND, "The app's page is not built: npm run build in client/")
            .into_response();
    };
    let kind = match name.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript",
        Some("css") => "text/css",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        _ => "application/octet-stream",
    };
    let policy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.github.com";
    (
        [(header::CONTENT_TYPE, kind), (header::CONTENT_SECURITY_POLICY, policy)],
        Body::from(file.data),
    )
        .into_response()
}

// ---- consoles ----------------------------------------------------------------------------------

async fn version(private: bool) -> Json<Value> {
    let ps3 = ["loader", "helper", "play"].map(|of| (of, helper::version(of).into()));
    let ps3 = Value::Object(ps3.into_iter().map(|(of, v)| (of.to_string(), v)).collect());
    Json(
        json!({ "app": "PS3Upload", "version": env!("CARGO_PKG_VERSION"), "ps3": ps3, "private": private }),
    )
}

async fn find() -> Json<Vec<discover::Found>> {
    Json(discover::scan().await)
}

/// A console without its password.
#[derive(Serialize)]
struct ConsoleView {
    id: String,
    name: String,
    host: String,
    ftp_port: u16,
    http_port: u16,
    has_password: bool,
}

impl From<Console> for ConsoleView {
    fn from(c: Console) -> Self {
        Self {
            has_password: c.password.is_some(),
            id: c.id,
            name: c.name,
            host: c.host,
            ftp_port: c.ftp_port,
            http_port: c.http_port,
        }
    }
}

#[derive(Deserialize)]
struct ConsoleInput {
    name: Option<String>,
    host: Option<String>,
    ftp_port: Option<u16>,
    http_port: Option<u16>,
    helper_port: Option<u16>,
    loader_port: Option<u16>,
    /// Empty: no password. Missing: as it was.
    password: Option<String>,
}

impl ConsoleInput {
    fn apply(self, c: &mut Console) -> Result<(), ApiError> {
        if let Some(host) = self.host {
            let host = host.trim().to_string();
            let fits = |ch: char| ch.is_ascii_alphanumeric() || ".-:".contains(ch);
            if host.is_empty() || host.len() > 253 || !host.chars().all(fits) {
                return Err(bad("Enter the PS3's address, like 192.168.1.50"));
            }
            c.host = host;
        }
        if let Some(name) = self.name {
            c.name = name.trim().chars().take(60).collect();
        }
        if c.name.is_empty() {
            c.name = "PS3".into();
        }
        if let Some(password) = self.password {
            if password.chars().any(char::is_control) || password.len() > 20 {
                return Err(bad("webMAN's FTP password has at most 20 plain characters"));
            }
            c.password = Some(password).filter(|p| !p.is_empty());
        }
        c.ftp_port = self.ftp_port.unwrap_or(c.ftp_port);
        c.http_port = self.http_port.unwrap_or(c.http_port);
        c.helper_port = self.helper_port.unwrap_or(c.helper_port);
        c.loader_port = self.loader_port.unwrap_or(c.loader_port);
        Ok(())
    }
}

async fn consoles_list(State(app): State<App>) -> Json<Vec<ConsoleView>> {
    Json(app.consoles.all().into_iter().map(Into::into).collect())
}

async fn console_add(State(app): State<App>, Json(input): Json<ConsoleInput>) -> Api<ConsoleView> {
    let mut console = Console {
        id: format!("{:x}", now_ms()),
        name: String::new(),
        host: String::new(),
        ftp_port: ftp_port(),
        http_port: http_port(),
        password: None,
        // A server on a port of its own is something else, such as a pretend PS3.
        helper_port: if input.ftp_port.is_none() { helper_port() } else { 0 },
        loader_port: if input.ftp_port.or(input.helper_port).is_none() { loader_port() } else { 0 },
    };
    if input.host.is_none() {
        return Err(bad("Enter the PS3's address, like 192.168.1.50"));
    }
    input.apply(&mut console)?;
    let taken = |c: &Console| {
        c.host == console.host
            && c.ftp_port == console.ftp_port
            && c.helper_port == console.helper_port
    };
    if app.consoles.all().iter().any(taken) {
        return Err(bad("This PS3 is in the list already"));
    }
    app.consoles.change(|list| {
        while list.iter().any(|c| c.id == console.id) {
            console.id.push('0');
        }
        list.push(console.clone());
    })?;
    Ok(Json(console.into()))
}

async fn console_edit(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<ConsoleInput>,
) -> Api<ConsoleView> {
    let mut console = console(&app, &id)?;
    input.apply(&mut console)?;
    app.consoles.change(|list| {
        if let Some(c) = list.iter_mut().find(|c| c.id == id) {
            *c = console.clone();
        }
    })?;
    Ok(Json(console.into()))
}

async fn console_remove(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    if app.queue.views().iter().any(|j| j.console == id && !j.status.is_over()) {
        let why = "This PS3 has transfers that are not finished. Cancel them first";
        return Err(ApiError(StatusCode::CONFLICT, why.into()));
    }
    app.consoles.change(|list| list.retain(|c| c.id != id))?;
    Ok(Json(json!({})))
}

fn console(app: &App, id: &str) -> Result<Console, ApiError> {
    let why = || ApiError(StatusCode::NOT_FOUND, "This PS3 is not in the list".into());
    app.consoles.get(id).ok_or_else(why)
}

/// For everything that talks to the PS3.
fn reach(app: &App, id: &str) -> Result<Console, ApiError> {
    if app.consoles.is_left_alone(id) {
        let why = "The PS3 is restarting or turning off. Wait a minute";
        return Err(ApiError(StatusCode::SERVICE_UNAVAILABLE, why.into()));
    }
    console(app, id)
}

async fn webman(c: &Console) -> Result<WebMan, ApiError> {
    let addr = address(&c.host, c.http_port);
    Ok(WebMan::new(addr.await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e))?))
}

#[derive(Serialize)]
struct Volume {
    path: String,
    free: u64,
}

#[derive(Serialize)]
struct StatusView {
    /// Our own helper's version, when it is what answers.
    helper: Option<String>,
    webman: Option<String>,
    firmware: Option<String>,
    game: Option<String>,
    uptime: Option<String>,
    runtime: Option<String>,
    sensors: Sensors,
    volumes: Vec<Volume>,
    /// Messages and power.
    web_commands: bool,
    can_install: bool,
    /// Whether PS3Upload starts with the PS3; `None` when that cannot be told or changed.
    starts_with_ps3: Option<bool>,
    /// `None`: the helper is too old to say, or it is not there.
    running: Option<games::Running>,
    disc: Option<games::InDrive>,
    /// What was chosen for the fan and who has it. `None`: this PS3 does not let anybody but itself have it.
    fan: Option<care::Fan>,
    clock: Option<care::Clock>,
}

#[derive(Deserialize)]
struct StatusQuery {
    /// How many minutes the time where the person is, is ahead of UTC.
    zone: Option<i32>,
}

async fn status(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<StatusQuery>,
) -> Api<Value> {
    let c = reach(&app, &id)?;
    // While something starts or ends the PS3 is left alone: what it said last, but for what runs.
    if games::Busy::is(&id) {
        let last = LAST_STATUS.lock().unwrap().get(&c.host).cloned();
        if let Some(mut last) = last {
            last["running"] = json!(games::Running { state: "busy", ..Default::default() });
            last["disc"] = Value::Null;
            return Ok(Json(last));
        }
    }
    let now = json!(ask_status(&app, &id, c.clone(), &q).await?);
    if now["helper"].is_string() {
        LAST_STATUS.lock().unwrap().insert(c.host, now.clone());
    }
    Ok(Json(now))
}

/// By address, for the moments in which a PS3 is not asked.
static LAST_STATUS: std::sync::Mutex<std::collections::BTreeMap<String, Value>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

async fn ask_status(
    app: &App,
    id: &str,
    c: Console,
    q: &StatusQuery,
) -> Result<StatusView, ApiError> {
    let mut ftp = connect(&c).await?;
    // A paused one does not use the helper: it goes on with the new one.
    let uses = |s| matches!(s, JobStatus::Running | JobStatus::Queued);
    let busy = || app.queue.views().iter().any(|j| j.console == id && uses(j.status));
    if ftp.helper().is_some_and(helper::has_newer) && !busy() {
        // The loader stops the old one and starts ours. Should that fail, the old one may still run.
        ftp.quit().await;
        helper::start(&c).await;
        ftp = connect(&c).await?;
    }
    let version = discover::webman_version(&ftp.banner);
    let root = ftp.list("/").await?;
    if let Some(helper) = ftp.helper().map(str::to_string) {
        let _ = helper::renew_loader(&c, &mut ftp).await;
        let info = ftp.ask("XINFO").await?;
        let sensors = parse_helper_info(&info);
        app.more.alerts.heat(id, &c.name, sensors.warmest());
        let known = care::Info::read(&info);
        let boot = ftp.ask("XBOOT ask").await;
        let (mut running, mut disc) = (None, None);
        if games::Busy::is(id) {
            running = Some(games::Running { state: "busy", ..Default::default() });
        } else if ftp.can_play() {
            running = games::running(&mut ftp).await.ok();
            if let Some(running) = &running {
                app.more.played.seen(id, running, now_ms());
            }
            disc = games::in_drive(&mut ftp).await.ok();
        }
        let quiet = running.as_ref().is_some_and(|r| r.state == "menu");
        let clock = app.care.look(&c, &mut ftp, &known, q.zone, quiet).await;
        let _ = care::keep_helper(&c, &mut ftp, known.works_alone()).await;
        ftp.quit().await;
        return Ok(StatusView {
            helper: Some(helper),
            webman: None,
            firmware: None,
            game: None,
            uptime: None,
            runtime: None,
            sensors,
            volumes: volumes(root.map(|l| l.entries).unwrap_or_default()),
            web_commands: true,
            can_install: true,
            starts_with_ps3: boot.ok().map(|answer| answer == "on"),
            running,
            disc,
            fan: care::fan(&known),
            clock,
        });
    }
    ftp.quit().await;
    let web = webman(&c).await?;
    // One after the other: webMAN has few connections to give.
    let mut sensors = web.sensors().await;
    let mut info = [None, None, None, None];
    if sensors.is_ok() {
        for (slot, number) in info.iter_mut().zip([20, 15, 11, 13]) {
            let text = web.info(number).await.unwrap_or_default();
            let text = text.split_once(": ").map_or(text.as_str(), |(_, t)| t).trim();
            *slot = Some(text.to_string()).filter(|t| !t.is_empty());
        }
    }
    let web_commands = sensors.is_ok();
    let (footer, drives) = root.map(|l| (l.footer, l.entries)).unwrap_or_default();
    if !web_commands {
        sensors = Ok(parse_sensors(&footer));
    }
    let [firmware, game, uptime, runtime] = info;
    Ok(StatusView {
        helper: None,
        webman: version,
        firmware,
        game,
        uptime,
        runtime,
        sensors: sensors.unwrap_or_default(),
        volumes: volumes(drives),
        web_commands,
        can_install: web_commands,
        starts_with_ps3: None,
        running: None,
        disc: None,
        fan: None,
        clock: None,
    })
}

/// The drives a person stores things on, from the list of the root folder.
fn volumes(root: Vec<Entry>) -> Vec<Volume> {
    let stores = |e: &Entry| e.dir && paths::check_change(&format!("/{}/x", e.name)).is_ok();
    let drives = root.into_iter().filter(stores);
    drives.map(|e| Volume { path: format!("/{}", e.name), free: e.size }).collect()
}

/// Our helper, when it runs (or could be started); `None` when only webMAN is there.
async fn our_helper(c: &Console) -> Result<Option<Ftp>, ApiError> {
    if c.helper_port == 0 {
        return Ok(None);
    }
    let ftp = connect(c).await?;
    Ok(ftp.helper().is_some().then_some(ftp))
}

// ---- files on the PS3 --------------------------------------------------------------------------

#[derive(Deserialize)]
struct PathQuery {
    path: Option<String>,
}

#[derive(Serialize)]
struct FileView {
    #[serde(flatten)]
    entry: Entry,
    /// May be removed or renamed.
    can_change: bool,
}

#[derive(Serialize)]
struct Folder {
    path: String,
    entries: Vec<FileView>,
    /// Files may be sent here.
    can_add: bool,
}

async fn files(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PathQuery>,
) -> Api<Folder> {
    let path = paths::clean(q.path.as_deref().unwrap_or("/"))?;
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let list = ftp.list(&path).await?;
    ftp.quit().await;
    let missing = || ApiError(StatusCode::NOT_FOUND, format!("This folder is not there: {path}"));
    let mut entries: Vec<_> = list.ok_or_else(missing)?.entries;
    entries.sort_by_cached_key(|e| (!e.dir, e.name.to_lowercase()));
    let entries = entries.into_iter().map(|entry| {
        let can_change = paths::check_remove(&paths::join(&path, &entry.name)).is_ok();
        FileView { entry, can_change }
    });
    let can_add = path != "/" && paths::check_change(&path).is_ok();
    Ok(Json(Folder { entries: entries.collect(), can_add, path }))
}

#[derive(Deserialize)]
struct OnePath {
    path: String,
}

async fn make_dir(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<OnePath>,
) -> Api<Value> {
    let path = paths::check_change(&input.path)?;
    let mut ftp = connect(&reach(&app, &id)?).await?;
    ftp.make_dir(&path).await?;
    ftp.quit().await;
    Ok(Json(json!({ "path": path })))
}

#[derive(Deserialize)]
struct FromTo {
    from: String,
    to: String,
}

async fn exists(ftp: &mut Ftp, path: &str) -> Result<bool, FtpError> {
    Ok(ftp.is_dir(path).await? || ftp.size(path).await?.is_some())
}

/// How much is in a folder. A large game takes the PS3 some seconds.
/// How fast that PS3 took large files so far; `null` before the first one.
async fn speed(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    let c = console(&app, &id)?;
    Ok(Json(json!({ "bytes_per_second": app.queue.speed(&c.id) })))
}

#[derive(Deserialize)]
struct FindQuery {
    words: String,
    path: Option<String>,
}

/// Files and folders by their name, on one drive or in one folder.
async fn find_files(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<FindQuery>,
) -> Api<survey::Hits> {
    let path = paths::clean(q.path.as_deref().unwrap_or("/dev_hdd0"))?;
    if q.words.trim().is_empty() {
        return Err(bad("Say what to look for"));
    }
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let hits = survey::find(&mut ftp, &path, &q.words).await?;
    ftp.quit().await;
    Ok(Json(hits))
}

/// Sends 24 MB to the PS3 and gets them back. Not while something else uses the way, or a game runs.
async fn speed_test(State(app): State<App>, Path(id): Path<String>) -> Api<survey::Speed> {
    let running = |j: &View| j.console == id && j.status == JobStatus::Running;
    if app.queue.views().iter().any(running) {
        return Err(ApiError(StatusCode::CONFLICT, "A transfer is running. Pause it first".into()));
    }
    let mut ftp = player(&app, &id).await?;
    if games::running(&mut ftp).await?.state != "menu" {
        ftp.quit().await;
        return Err(bad("Something runs on the PS3 now. Close it first"));
    }
    if let Ok(speed) = survey::speed(&mut ftp).await {
        ftp.quit().await;
        return Ok(Json(speed));
    }
    // A Wi-Fi loses a connection now and then (seen on a real PS3): once more, on a new one.
    drop(ftp);
    let mut ftp = player(&app, &id).await?;
    let speed = survey::speed(&mut ftp).await;
    if speed.is_err() {
        // The file may still be there, and this connection is of no more use.
        if let Ok(mut last) = player(&app, &id).await {
            let _ = last.delete_file(survey::FILE).await;
            last.quit().await;
        }
    } else {
        ftp.quit().await;
    }
    Ok(Json(speed?))
}

async fn measure(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PathQuery>,
) -> Api<Value> {
    let path = paths::clean(&q.path.unwrap_or_default())?;
    let mut ftp = connect(&reach(&app, &id)?).await?;
    if !ftp.can_sum() {
        return Err(bad(crate::copy::NEEDS_HELPER));
    }
    let (bytes, files, folders, whole) = match ftp.measure(&path).await {
        Err(FtpError::Reply { code: 550, .. }) => {
            let why = format!("This folder is not there: {path}");
            return Err(ApiError(StatusCode::NOT_FOUND, why));
        }
        other => other?,
    };
    ftp.quit().await;
    Ok(Json(json!({ "bytes": bytes, "files": files, "folders": folders, "whole": whole })))
}

async fn rename(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<FromTo>,
) -> Api<Value> {
    let (from, to) = (paths::check_remove(&input.from)?, paths::check_change(&input.to)?);
    if paths::volume(&from) != paths::volume(&to) {
        return Err(bad("The PS3 can only move things within one drive"));
    }
    let mut ftp = connect(&reach(&app, &id)?).await?;
    games::check_idle(&mut ftp, &from).await.map_err(bad)?;
    // A FAT32 drive does not tell "a" from "A", so changing only that would look taken.
    if !from.eq_ignore_ascii_case(&to) && exists(&mut ftp, &to).await? {
        return Err(bad("There is something with this name already"));
    }
    ftp.rename(&from, &to).await?;
    ftp.quit().await;
    Ok(Json(json!({ "path": to })))
}

async fn delete(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<OnePath>,
) -> Api<Value> {
    let path = paths::check_remove(&input.path)?;
    let mut ftp = connect(&reach(&app, &id)?).await?;
    games::check_idle(&mut ftp, &path).await.map_err(bad)?;
    if ftp.is_dir(&path).await? {
        ftp.delete_dir(&path).await?;
    } else {
        ftp.delete_file(&path).await?;
    }
    ftp.quit().await;
    Ok(Json(json!({})))
}

async fn install(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<OnePath>,
) -> Api<Value> {
    let path = paths::clean(&input.path)?;
    if !path.to_ascii_lowercase().ends_with(".pkg") {
        return Err(bad("This is not a package (.pkg)"));
    }
    let c = reach(&app, &id)?;
    if our_helper(&c).await?.is_some() {
        let why = "Install it on the PS3, from Package Manager. PS3Upload installs packages that are on this computer";
        return Err(bad(why));
    }
    webman(&c).await?.install(&path).await?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct Message {
    message: String,
}

async fn notify(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<Message>,
) -> Api<Value> {
    let c = reach(&app, &id)?;
    if let Some(mut ftp) = our_helper(&c).await? {
        let plain: String = input.message.chars().filter(|c| !c.is_control()).take(150).collect();
        ftp.ask(&format!("XNOTE {plain}")).await?;
        ftp.quit().await;
        return Ok(Json(json!({})));
    }
    webman(&c).await?.notify(&input.message).await?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct BootInput {
    on: bool,
}

const NEEDS_HELPER: &str = "This needs PS3Upload on the PS3. Open it there, in the Game column";

async fn boot(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<BootInput>,
) -> Api<Value> {
    let c = reach(&app, &id)?;
    let mut ftp = our_helper(&c).await?.ok_or_else(|| bad(NEEDS_HELPER))?;
    if input.on {
        // Only the newest loader takes itself out again when a start goes wrong.
        helper::renew_loader(&c, &mut ftp).await?;
    }
    ftp.ask(if input.on { "XBOOT on" } else { "XBOOT off" }).await?;
    ftp.quit().await;
    Ok(Json(json!({ "on": input.on })))
}

#[derive(Deserialize)]
struct FanInput {
    /// `auto` (the PS3 decides), `quiet`, `balanced` or `cool` (the smart ones), or `60`, `65`, `70`, `75` degrees.
    choice: Option<String>,
    /// The same as a number of degrees; nothing at all: `auto`.
    target: Option<u8>,
}

async fn fan(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<FanInput>,
) -> Api<Value> {
    let choice = input.choice.or(input.target.map(|t| t.to_string())).unwrap_or("auto".into());
    if !care::FAN_CHOICES.contains(&choice.as_str()) {
        return Err(bad("The fan can be auto, quiet, balanced, cool, 60, 65, 70 or 75"));
    }
    let c = reach(&app, &id)?;
    let mut ftp = our_helper(&c).await?.ok_or_else(|| bad(NEEDS_HELPER))?;
    if choice != "auto" {
        // It then starts with the PS3, and only the newest loader gives a fan back that a restart left behind.
        helper::renew_loader(&c, &mut ftp).await?;
    }
    let answer = ftp.ask(&format!("XFAN {choice}")).await?;
    let info = ftp.ask("XINFO").await?;
    let known = care::Info::read(&info);
    let _ = care::keep_helper(&c, &mut ftp, known.works_alone()).await;
    ftp.quit().await;
    let saved = !answer.ends_with("unsaved");
    Ok(Json(json!({ "fan": care::fan(&known), "saved": saved })))
}

#[derive(Deserialize)]
struct ClockQuery {
    /// Also ask the time servers, through the PS3. Changes nothing.
    #[serde(default)]
    network: bool,
}

/// What the PS3's clock, its clock chip and its time zone say, as the helper says it.
async fn clock_look(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<ClockQuery>,
) -> Api<Value> {
    let mut ftp = our_helper(&reach(&app, &id)?).await?.ok_or_else(|| bad(NEEDS_HELPER))?;
    let clock = ftp.ask("XCLOCK ask").await?;
    let network = if q.network { Some(ftp.ask("XCLOCK net").await?) } else { None };
    ftp.quit().await;
    Ok(Json(json!({ "clock": clock, "network": network, "now": now_ms() / 1000 })))
}

#[derive(Deserialize)]
struct ClockInput {
    /// Set it now, so that the PS3 shows the time of this zone.
    #[serde(default)]
    set: bool,
    /// Set it whenever PS3Upload finds it more than a minute off.
    keep: Option<bool>,
    /// The PS3 asks the network when it lost the time, also without a computer.
    itself: Option<bool>,
    /// How many minutes the time where the person is, is ahead of UTC. Without it: as told before.
    zone: Option<i32>,
}

async fn clock_set(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<ClockInput>,
) -> Api<Value> {
    if input.zone.is_some_and(|z| !(-840..=840).contains(&z)) {
        return Err(bad("A time zone is at most 14 hours from UTC"));
    }
    let why = "Say how many minutes the time where you are is ahead of UTC (zone)";
    let c = console(&app, &id)?;
    let zone = app.care.zone(input.zone).ok_or_else(|| bad(why))?;
    if input.set || input.itself.is_some() {
        let mut ftp = our_helper(&reach(&app, &id)?).await?.ok_or_else(|| bad(NEEDS_HELPER))?;
        care::clock_now(&mut ftp, zone, input.set, input.itself).await?;
        let info = ftp.ask("XINFO").await?;
        let _ = care::keep_helper(&c, &mut ftp, care::Info::read(&info).works_alone()).await;
        ftp.quit().await;
        if input.set {
            log::note("The PS3's clock was set");
        }
    }
    if let Some(keep) = input.keep {
        app.care.set_keep(&id, keep, zone)?;
    }
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct RunInput {
    /// A `.sprx` on this computer; nothing: stop the one that runs.
    path: Option<String>,
}

const RUN_ON_PS3: &str = "/dev_hdd0/tmp/ps3upload/run.sprx";
const LARGEST_PLUGIN: u64 = 16 << 20;

/// What was started last on this PS3, and what was used before. Asks the PS3 nothing.
async fn plugins_known(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    console(&app, &id)?;
    Ok(Json(json!({ "last": app.more.plugins.last(&id), "used": app.more.plugins.used() })))
}

/// Runs somebody's plugin, through our helper and not the loader: that would stop the helper for it.
async fn run_plugin(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<RunInput>,
) -> Api<Value> {
    let c = reach(&app, &id)?;
    let file = match &input.path {
        Some(path) => {
            let meta = std::fs::metadata(path).map_err(|e| bad(format!("{path}: {e}")))?;
            if !meta.is_file() || meta.len() > LARGEST_PLUGIN {
                return Err(bad("This is not a plugin for the PS3 (.sprx)"));
            }
            let file = std::fs::read(path)?;
            ps3upload_core::loader::check(&file).map_err(bad)?;
            Some(file)
        }
        None => None,
    };
    let mut ftp = our_helper(&c).await?.ok_or_else(|| bad(NEEDS_HELPER))?;
    // The old one first: its file must not change under it.
    ftp.ask("XRUN stop").await?;
    app.more.plugins.stopped(&id);
    let Some(file) = file else { return Ok(Json(json!({ "answer": "stopped" }))) };
    ftp.make_dir("/dev_hdd0/tmp").await?;
    ftp.make_dir(paths::parent(RUN_ON_PS3)).await?;
    let mut up = ftp.store(RUN_ON_PS3, 0).await?;
    up.write(&file).await?;
    up.finish().await?;
    log::note("Running a plugin on the PS3");
    let answer = ftp.ask("XRUN start").await?;
    ftp.quit().await;
    if let Some(path) = &input.path {
        app.more.plugins.started(&id, std::path::Path::new(path));
    }
    Ok(Json(json!({ "answer": answer })))
}

#[derive(Deserialize)]
struct LogQuery {
    lines: Option<usize>,
}

/// What happened last, with the same things taken out as in the bug report.
async fn log_lines(State(app): State<App>, Query(q): Query<LogQuery>) -> Json<Value> {
    let text = log::mask(&log::tail(256 * 1024), &report::private_words(&app.consoles));
    let all: Vec<_> = text.lines().collect();
    let most = q.lines.unwrap_or(200).clamp(1, 1000);
    Json(json!({ "lines": all[all.len().saturating_sub(most)..] }))
}

async fn bug_report(State(app): State<App>) -> Api<Value> {
    let text = report::text(&app.consoles, &app.queue).await;
    let path = tokio::task::spawn_blocking(move || report::save(&text)).await.map_err(bad)??;
    Ok(Json(json!({ "path": path })))
}

#[derive(Deserialize)]
struct PlayQuery {
    #[serde(default)]
    picture: bool,
    /// The menu's picture, read by our plugin: needs no paired device.
    #[serde(default)]
    menu: bool,
}

async fn play_here(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PlayQuery>,
    socket: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let c = reach(&app, &id)?;
    if c.helper_port == 0 {
        return Err(bad(NEEDS_HELPER));
    }
    Ok(socket.max_message_size(1024).on_upgrade(move |page| play::run(page, c, q.picture, q.menu)))
}

async fn remote_pairing(State(app): State<App>, Path(id): Path<String>) -> Api<play::PairingView> {
    let c = reach(&app, &id)?;
    if c.helper_port == 0 {
        return Err(bad(NEEDS_HELPER));
    }
    if !games::Busy::over(&id).await {
        return Err(bad("The PS3 is starting or closing something. Wait a moment"));
    }
    let pairing =
        play::pairing_status(&c).await.map_err(|why| ApiError(StatusCode::BAD_GATEWAY, why))?;
    Ok(Json(pairing))
}

#[derive(Deserialize)]
struct PairInput {
    confirm: bool,
}

async fn remote_pair(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<PairInput>,
) -> Api<play::PairResult> {
    if !input.confirm {
        return Err(bad("Confirm that you are at the PS3 and that it may restart"));
    }
    let c = reach(&app, &id)?;
    if c.helper_port == 0 {
        return Err(bad(NEEDS_HELPER));
    }
    let result =
        // To its end, also when the page goes away: without the restart the PS3 writes its old settings back.
        tokio::spawn(async move {
            let busy = games::Busy::enter(&id).await?;
            play::end_for_a_close(&id).await;
            let done = play::pair_remote(&c).await;
            busy.keep(Duration::from_secs(10));
            done
        })
            .await
            .map_err(bad)?
            .map_err(|why| ApiError(StatusCode::BAD_GATEWAY, why))?;
    Ok(Json(result))
}

#[derive(Deserialize)]
struct PowerInput {
    action: PowerAction,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum PowerAction {
    Shutdown,
    Restart,
}

async fn power(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<PowerInput>,
) -> Api<Value> {
    use crate::jobs::Status::Running;
    let c = reach(&app, &id)?;
    if app.queue.views().iter().any(|j| j.console == id && j.status == Running) {
        let why = "A transfer is running. Pause it first";
        return Err(ApiError(StatusCode::CONFLICT, why.into()));
    }
    let what = match input.action {
        PowerAction::Shutdown => Power::Shutdown,
        PowerAction::Restart => Power::Restart,
    };
    // Somebody is there: what was wanted for later does not count any more.
    app.more.off.forget(&id);
    let busy = games::Busy::enter(&id).await.map_err(bad)?;
    play::end_for_a_close(&id).await;
    if let Some(mut ftp) = our_helper(&c).await? {
        let word = if what == Power::Restart { "restart" } else { "off" };
        ftp.ask(&format!("XPOWER {word}")).await?;
        busy.keep(Duration::from_secs(10));
        app.consoles.leave_alone(&id, Duration::from_secs(45));
        app.more.plugins.stopped(&id);
        return Ok(Json(json!({})));
    }
    // Also when the answer does not come: it may be on its way down already.
    let result = webman(&c).await?.power(what).await;
    if !matches!(result, Err(WebError::Refused(_))) {
        app.consoles.leave_alone(&id, Duration::from_secs(45));
        app.more.plugins.stopped(&id);
    }
    result?;
    Ok(Json(json!({})))
}

// ---- games and saves ---------------------------------------------------------------------------

async fn games(State(app): State<App>, Path(id): Path<String>) -> Api<Vec<library::Game>> {
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let games = library::games(&mut ftp).await?;
    ftp.quit().await;
    Ok(Json(games))
}

async fn saves(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let (users, saves) = library::saves(&mut ftp).await?;
    ftp.quit().await;
    Ok(Json(json!({ "users": users, "saves": saves })))
}

#[derive(Deserialize)]
struct PictureQuery {
    path: Option<String>,
    /// The one behind the menu, PIC1.PNG, in place of the small one.
    #[serde(default)]
    large: bool,
    /// Of a disc image: what the list said about it.
    size: Option<u64>,
    at: Option<String>,
}

async fn picture(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PictureQuery>,
) -> Result<Response, ApiError> {
    let folder = paths::clean(q.path.as_deref().unwrap_or_default())?;
    let headers =
        [(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "private, max-age=86400")];
    if discs::system_of(&folder).is_some() {
        // It was taken out of the image when that was looked at.
        let picture = discs::picture(&folder, q.size.unwrap_or(0), q.at.as_deref().unwrap_or(""));
        return Ok(match picture {
            Some(picture) => (headers, picture).into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        });
    }
    let elsewhere = || library::image_kind(&folder).filter(|_| !mcp::holds_keys(&folder));
    let photo = library::photo_kind(&folder).or_else(elsewhere);
    if photo.is_none() && !library::has_picture(&folder) {
        return Err(bad("This is not a game or a save"));
    }
    let c = reach(&app, &id)?;
    let _turn = app.pictures.acquire().await.map_err(bad)?;
    let mut ftp = connect(&c).await?;
    if let Some(kind) = photo {
        let photo = library::small(&mut ftp, &folder, library::PHOTO).await?;
        ftp.quit().await;
        let Some(photo) = photo else { return Ok(StatusCode::NOT_FOUND.into_response()) };
        return Ok(([(header::CONTENT_TYPE, kind), headers[1].clone()], photo).into_response());
    }
    let picture = library::picture(&mut ftp, &folder, q.large).await?;
    ftp.quit().await;
    let Some(picture) = picture else { return Ok(StatusCode::NOT_FOUND.into_response()) };
    Ok((headers, picture).into_response())
}

// ---- games: starting, closing, discs, tidying up -----------------------------------------------

const NEEDS_NEWER: &str = "This needs a newer PS3Upload on the PS3. Open it there, in the Game column, or restart the PS3 and open it again";

/// Our helper, new enough to start games.
async fn player(app: &App, id: &str) -> Result<Ftp, ApiError> {
    let ftp = our_helper(&reach(app, id)?).await?.ok_or_else(|| bad(NEEDS_HELPER))?;
    if !ftp.can_play() {
        return Err(bad(NEEDS_NEWER));
    }
    Ok(ftp)
}

async fn game_details(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PathQuery>,
) -> Api<games::Details> {
    let path = paths::clean(&q.path.unwrap_or_default())?;
    if paths::parent(&path) != library::GAMES {
        return Err(bad("This is not a game"));
    }
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let details = games::details(&mut ftp, &path).await?;
    ftp.quit().await;
    details.map(Json).ok_or_else(|| {
        ApiError(StatusCode::NOT_FOUND, "The PS3 has no information about this game".into())
    })
}

/// Why a game does not start, as far as that can be seen from outside.
async fn game_check(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PathQuery>,
) -> Api<Vec<doctor::Finding>> {
    let path = paths::clean(&q.path.unwrap_or_default())?;
    if paths::parent(&path) != library::GAMES && discs::system_of(&path).is_none() {
        return Err(bad("This is not a game"));
    }
    let mut ftp = player(&app, &id).await?;
    let running = games::running(&mut ftp).await?;
    let warmest = parse_helper_info(&ftp.ask("XINFO").await?).warmest();
    let drives = volumes(ftp.list("/").await?.map(|l| l.entries).unwrap_or_default());
    let free = drives.iter().find(|v| v.path == "/dev_hdd0").map(|v| v.free);
    let mut all = doctor::look(&mut ftp, &path).await?;
    ftp.quit().await;
    all.extend(doctor::around(free, warmest, Some(running.state)));
    Ok(Json(all))
}

async fn discs_list(State(app): State<App>, Path(id): Path<String>) -> Api<Vec<discs::Disc>> {
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let list = discs::list(&mut ftp).await?;
    ftp.quit().await;
    Ok(Json(list))
}

async fn media_list(State(app): State<App>, Path(id): Path<String>) -> Api<Vec<library::Media>> {
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let list = library::media(&mut ftp).await?;
    ftp.quit().await;
    Ok(Json(list))
}

/// What a disc image on the PS3 is. Read once, a few sectors of it, then kept.
async fn disc_look(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PictureQuery>,
) -> Api<ps3upload_core::iso::Info> {
    let path = paths::clean(&q.path.unwrap_or_default())?;
    if discs::system_of(&path).is_none() {
        return Err(bad("This is not a disc image"));
    }
    let _turn = app.pictures.acquire().await.map_err(bad)?;
    let mut ftp = player(&app, &id).await?;
    let (size, at) = (q.size.unwrap_or(0), q.at.unwrap_or_default());
    let info = discs::look_there(&mut ftp, &path, size, &at).await?;
    ftp.quit().await;
    Ok(Json(info))
}

#[derive(Deserialize)]
struct MaybePath {
    path: Option<String>,
}

/// Also when whoever asked goes away: the PS3 goes on with it, and nobody may come in between.
async fn to_its_end<T: Send + 'static>(
    work: impl std::future::Future<Output = Result<T, ApiError>> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::spawn(work).await.map_err(bad)?
}

/// Loads a disc image, or takes out the one that is loaded.
async fn disc_load(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<MaybePath>,
) -> Api<Value> {
    let path = input.path.map(|p| paths::clean(&p)).transpose()?;
    to_its_end(async move {
        let _busy = games::Busy::enter(&id).await.map_err(bad)?;
        play::is_open(&id).await.map_err(bad)?;
        let mut ftp = player(&app, &id).await?;
        match path {
            Some(path) => games::load_disc(&mut ftp, &path).await.map_err(bad)?,
            None => drop(ftp.ask_slowly("XDISC out").await?),
        }
        ftp.quit().await;
        Ok(Json(json!({})))
    })
    .await
}

const SENDING: &str =
    "PS3Upload is still sending or installing on this PS3. Wait until that is done";

/// Starts a game or a disc image; without a path the disc that is in the drive.
async fn game_start(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<MaybePath>,
) -> Api<Value> {
    let path = input.path.map(|p| paths::clean(&p)).transpose()?;
    let on = path.clone().unwrap_or_else(|| "/dev_bdvd".into());
    if app.queue.works_on(&id, &on) {
        return Err(bad(SENDING));
    }
    to_its_end(async move {
        let _busy = games::Busy::enter(&id).await.map_err(bad)?;
        play::is_open(&id).await.map_err(bad)?;
        // Both may have waited a while, and a transfer may have begun meanwhile.
        if app.queue.works_on(&id, &on) {
            return Err(bad(SENDING));
        }
        let mut ftp = player(&app, &id).await?;
        log::note("Starting a game");
        games::start(&mut ftp, path.as_deref()).await.map_err(bad)?;
        ftp.quit().await;
        Ok(Json(json!({})))
    })
    .await
}

#[derive(Deserialize)]
struct CloseInput {
    /// The game that somebody agreed to close: another one stays open.
    id: Option<String>,
}

/// Closes what runs, without saving.
async fn game_close(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<CloseInput>,
) -> Api<Value> {
    let c = reach(&app, &id)?;
    let which =
        input.id.filter(|id| id.len() <= 9 && id.bytes().all(|b| b.is_ascii_alphanumeric()));
    let line = which.map_or("XGAME close".into(), |id| format!("XGAME close {id}"));
    to_its_end(async move {
        let busy = games::Busy::enter(&id).await.map_err(bad)?;
        if !play::end_for_a_close(&id).await {
            return Err(bad("Remote Play has not ended yet. Try again in a moment"));
        }
        let mut ftp = player(&app, &id).await?;
        log::note("Closing a game");
        let closed = ftp.ask_slowly(&line).await;
        busy.until_it_is_back(c);
        closed?;
        ftp.quit().await;
        Ok(Json(json!({})))
    })
    .await
}

#[derive(Deserialize)]
struct UpdatesQuery {
    /// BLES01234.
    title: String,
}

/// The version of a game that the PS3 has, and the updates that are newer. Asks the server the PS3 asks.
async fn newer(
    app: &App,
    id: &str,
    title: &str,
) -> Result<(Option<String>, Vec<updates::Update>), ApiError> {
    if !updates::is_title_id(title) {
        return Err(bad("Only games with an ID like BLES01234 have updates"));
    }
    let mut ftp = connect(&reach(app, id)?).await?;
    let has = games::details(&mut ftp, &paths::join(library::GAMES, title)).await?;
    ftp.quit().await;
    let has = has.and_then(|d| d.version);
    let list = updates::look(title, has.as_deref()).await;
    Ok((has, list.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e))?))
}

async fn updates_look(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<UpdatesQuery>,
) -> Api<Value> {
    let (has, list) = newer(&app, &id, &q.title).await?;
    Ok(Json(json!({ "has": has, "updates": list })))
}

#[derive(Deserialize)]
struct UpdatesInput {
    title: String,
    /// The game's name, for messages.
    name: String,
}

/// Gets the newer updates into the Downloads folder and installs them, oldest first.
async fn updates_start(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<UpdatesInput>,
) -> Api<Option<updates::View>> {
    let (_, list) = newer(&app, &id, &input.title).await?;
    if list.is_empty() {
        return Err(bad("There are no newer updates"));
    }
    let folder = report::downloads()?.join("PS3 updates");
    let on = id.clone();
    let (queue, last) = (app.queue.clone(), std::sync::Mutex::new(None::<String>));
    let ready = move |file: &FsPath| {
        let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let source = file.to_string_lossy().into_owned();
        let dest = paths::join("/dev_hdd0/packages", &name);
        let options = Options { install: true, ..Options::default() };
        let mut last = last.lock().unwrap();
        // Each builds on the one before: when that was cancelled, the rest is of no use.
        let cancelled = |id: &String| {
            queue.get(id).is_some_and(|h| h.edit(|j| j.status == JobStatus::Cancelled))
        };
        if last.as_ref().is_some_and(cancelled) {
            return false;
        }
        let view = match &*last {
            Some(before) => queue.add_after(before, id.clone(), source, dest, options),
            None => queue.add(Kind::Upload, id.clone(), source, dest, options),
        };
        *last = Some(view.id);
        true
    };
    app.updates.start(&on, &input.title, &input.name, list, folder, ready).map_err(bad)?;
    Ok(Json(app.updates.view()))
}

async fn updates_view(State(app): State<App>) -> Api<Option<updates::View>> {
    Ok(Json(app.updates.view()))
}

async fn updates_end(State(app): State<App>) -> Api<Value> {
    app.updates.end();
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct UnpackInput {
    /// A .zip or .7z of this computer.
    path: Option<String>,
    /// Or a file at an address, which is fetched first.
    link: Option<String>,
}

async fn unpack_start(State(app): State<App>, Json(input): Json<UnpackInput>) -> Api<unpack::View> {
    let all = &app.queue.unpacked;
    let view = match (input.path, input.link) {
        (Some(path), None) => all.start(FsPath::new(&path)),
        (None, Some(link)) => all.fetch(&link),
        _ => Err("Choose a file, or give a link".into()),
    };
    view.map(Json).map_err(bad)
}

async fn unpack_view(State(app): State<App>) -> Api<Option<unpack::View>> {
    Ok(Json(app.queue.unpacked.view()))
}

/// Stops it, or forgets what came out; the files stay while a transfer needs them.
async fn unpack_end(State(app): State<App>) -> Api<Value> {
    let sources = app.queue.sources();
    app.queue.unpacked.end(|folder| sources.iter().any(|s| FsPath::new(s).starts_with(folder)));
    Ok(Json(json!({})))
}

/// What a disc image on this computer is.
async fn disc_inspect(Json(input): Json<OnePath>) -> Api<Value> {
    let path = PathBuf::from(&input.path);
    if !path.is_absolute() {
        return Err(bad("This is not a full path"));
    }
    let info = discs::look_here(&path).await?.unwrap_or_default();
    let size = std::fs::metadata(&path)?.len();
    Ok(Json(json!({ "info": info, "size": size, "folder": info.system.folder() })))
}

async fn leftovers(State(app): State<App>, Path(id): Path<String>) -> Api<Vec<games::Leftover>> {
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let mut found = games::leftovers(&mut ftp, &app.queue.needs(&id)).await?;
    if ftp.can_sum() {
        for item in found.iter_mut().filter(|i| i.size.is_none()) {
            item.size = ftp.measure(&item.path).await.ok().map(|(bytes, ..)| bytes);
        }
    }
    ftp.quit().await;
    Ok(Json(found))
}

#[derive(Deserialize)]
struct Paths {
    paths: Vec<String>,
}

/// Deletes some of them. Looks again first: a transfer may need one by now.
async fn leftovers_remove(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<Paths>,
) -> Api<Value> {
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let there = games::leftovers(&mut ftp, &app.queue.needs(&id)).await?;
    let mut removed = 0;
    for path in &input.paths {
        let path = paths::clean(path)?;
        if !games::is_leftover(&path) || !there.iter().any(|l| l.path == path) {
            return Err(bad(format!("This cannot be tidied up: {path}")));
        }
        if ftp.is_dir(&path).await? {
            ftp.delete_dir(&path).await?;
        } else {
            ftp.delete_file(&path).await?;
        }
        removed += 1;
    }
    ftp.quit().await;
    Ok(Json(json!({ "removed": removed })))
}

async fn autosave_get(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    console(&app, &id)?;
    Ok(Json(auto_view(&app, &id)))
}

fn auto_view(app: &App, id: &str) -> Value {
    let view = |p: crate::autosave::Plan| json!({ "folder": p.folder, "looked": p.looked, "problem": p.problem });
    json!(app.autosave.get(id).map(view))
}

#[derive(Deserialize)]
struct AutoInput {
    /// Where the backups go, on this computer; nothing: off.
    folder: Option<PathBuf>,
}

/// Turns the backups on, and makes the first one at once.
async fn autosave_set(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<AutoInput>,
) -> Api<Value> {
    let c = console(&app, &id)?;
    if input.folder.as_ref().is_some_and(|f| !f.is_absolute() || !f.is_dir()) {
        return Err(bad("Choose a folder on this computer"));
    }
    app.autosave.set(&id, input.folder.clone())?;
    let count = match input.folder {
        Some(_) if !app.consoles.is_left_alone(&id) => {
            app.autosave.look(&c, &app.queue).await.unwrap_or(0)
        }
        _ => 0,
    };
    Ok(Json(json!({ "plan": auto_view(&app, &id), "started": count })))
}

#[derive(Deserialize)]
struct RestoreInput {
    /// A backup's folder on this computer.
    source: String,
    user: String,
}

/// The backups that were made by themselves, also of saves that are no longer on the PS3. Asks the PS3 nothing.
async fn saves_kept(
    State(app): State<App>,
    Path(id): Path<String>,
) -> Api<Vec<crate::autosave::Kept>> {
    let c = console(&app, &id)?;
    let Some(plan) = app.autosave.get(&id) else { return Ok(Json(Vec::new())) };
    let all = tokio::task::spawn_blocking(move || crate::autosave::kept(&plan.folder, &c)).await;
    Ok(Json(all.map_err(bad)?))
}

/// Puts a backup back. When all of it is on the PS3, the save that is there then is moved aside.
async fn save_restore(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<RestoreInput>,
) -> Api<Value> {
    let c = reach(&app, &id)?;
    let source = PathBuf::from(&input.source);
    if !source.is_absolute() {
        return Err(bad("This is not a full path"));
    }
    let name = library::backup_name(&source).map_err(bad)?;
    let mut ftp = connect(&c).await?;
    let dest = library::place(&mut ftp, &input.user, &name).await?;
    let dest = dest.ok_or_else(|| {
        ApiError(StatusCode::BAD_GATEWAY, "There is no such user on the PS3".into())
    })?;
    ftp.quit().await;
    let restore = Some(Restore { user: input.user, name, aside: None });
    let options = Options::default();
    let job = app.queue.add_as(Kind::Upload, id, input.source, options, restore, |_| dest);
    Ok(Json(json!({ "transfer": job })))
}

// ---- files here --------------------------------------------------------------------------------

#[derive(Serialize)]
struct LocalEntry {
    name: String,
    path: String,
    dir: bool,
    size: u64,
    /// Changed last, in milliseconds since 1970.
    changed: Option<u64>,
}

fn changed(meta: &std::fs::Metadata) -> Option<u64> {
    let since = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(since.as_millis() as u64)
}

#[derive(Serialize)]
struct LocalFolder {
    path: String,
    parent: Option<String>,
    entries: Vec<LocalEntry>,
}

#[derive(Serialize)]
struct Place {
    /// `home`, `documents`, `desktop`, `downloads`, or `drive`: a drive or a shared folder of the network.
    kind: &'static str,
    name: String,
    path: String,
}

/// Where a person has files on this computer. A NAS is there like a drive once the computer is connected to it.
async fn places() -> Json<Vec<Place>> {
    Json(tokio::task::spawn_blocking(find_places).await.unwrap_or_default())
}

fn find_places() -> Vec<Place> {
    let mut found = Vec::new();
    let mut add = |kind, path: PathBuf| {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
        let path = path.to_string_lossy().into_owned();
        if !found.iter().any(|p: &Place| p.path == path) {
            found.push(Place { kind, name: name.unwrap_or_else(|| path.clone()), path });
        }
    };
    let home = std::env::var_os("PS3UPLOAD_HOME").map(PathBuf::from).or_else(dirs::home_dir);
    let own = [
        ("home", home),
        ("documents", dirs::document_dir()),
        ("desktop", dirs::desktop_dir()),
        ("downloads", dirs::download_dir()),
    ];
    for (kind, path) in own {
        path.filter(|p| p.is_dir()).into_iter().for_each(|p| add(kind, p));
    }
    #[cfg(windows)]
    for letter in b'A'..=b'Z' {
        let drive = PathBuf::from(format!("{}:\\", letter as char));
        if drive.is_dir() {
            add("drive", drive);
        }
    }
    #[cfg(not(windows))]
    {
        let user = dirs::home_dir().and_then(|h| h.file_name().map(PathBuf::from));
        let user = user.unwrap_or_default();
        let runtime = dirs::runtime_dir().unwrap_or_default().join("gvfs");
        let roots = [
            PathBuf::from("/Volumes"),
            PathBuf::from("/media").join(&user),
            PathBuf::from("/run/media").join(&user),
            PathBuf::from("/mnt"),
            runtime,
        ];
        for root in roots.iter().filter(|r| r.is_absolute()) {
            let inside = std::fs::read_dir(root).into_iter().flatten().flatten();
            let mut inside: Vec<PathBuf> = inside.map(|e| e.path()).collect();
            inside.sort();
            for path in inside {
                let hidden = path.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'));
                // On a Mac the start volume is a link to "/".
                if !hidden && path.is_dir() && !path.is_symlink() && !is_the_macs(&path) {
                    add("drive", path);
                }
            }
        }
    }
    found
}

/// Drives that macOS uses itself: nobody keeps files there, and most of them cannot be written.
#[cfg(not(windows))]
fn is_the_macs(path: &FsPath) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    path.starts_with("/Volumes")
        && (["Data", "Preboot", "Recovery", "Update", "VM"].contains(&&*name)
            || name.starts_with("Backups of ")
            || name.starts_with("com.apple."))
}

#[derive(Deserialize)]
struct NewFolder {
    /// The folder it goes into.
    path: PathBuf,
    name: String,
}

/// A new folder on this computer. One that is there already is fine.
async fn local_mkdir(Json(input): Json<NewFolder>) -> Api<LocalEntry> {
    let name = input.name.trim().to_string();
    if !input.path.is_absolute() {
        return Err(bad("This is not a full path"));
    }
    if !inbox::usable(&name) || name.starts_with('.') {
        return Err(bad("This name cannot be used"));
    }
    let new = input.path.join(&name);
    let made = tokio::task::spawn_blocking(move || {
        if !new.is_dir() {
            std::fs::create_dir(&new)?;
        }
        let meta = std::fs::metadata(&new)?;
        std::io::Result::Ok(LocalEntry {
            name,
            path: new.to_string_lossy().into_owned(),
            dir: true,
            size: 0,
            changed: changed(&meta),
        })
    });
    Ok(Json(made.await.map_err(bad)??))
}

async fn local(Query(q): Query<PathQuery>) -> Api<LocalFolder> {
    let path = q.path.filter(|p| !p.is_empty()).map(PathBuf::from);
    let home = || std::env::var_os("PS3UPLOAD_HOME").map(PathBuf::from).or_else(dirs::home_dir);
    let path = path.or_else(home).unwrap_or_else(|| PathBuf::from("/"));
    if !path.is_absolute() {
        return Err(bad("This is not a full path"));
    }
    let read = tokio::task::spawn_blocking(move || read_local(&path)).await;
    Ok(Json(read.map_err(bad)??))
}

#[derive(Deserialize)]
struct SizeInput {
    paths: Vec<PathBuf>,
}

/// What these files and folders come to; `bytes` is `null` when it takes too long to add up.
async fn local_size(Json(input): Json<SizeInput>) -> Api<Value> {
    if input.paths.iter().any(|p| !p.is_absolute()) {
        return Err(bad("This is not a full path"));
    }
    let until = std::time::Instant::now() + Duration::from_secs(20);
    let sum = tokio::task::spawn_blocking(move || walk::weigh(&input.paths, until)).await;
    let sum = sum.map_err(bad)??;
    Ok(Json(json!({ "bytes": sum.map(|s| s.0), "files": sum.map(|s| s.1) })))
}

fn read_local(path: &FsPath) -> std::io::Result<LocalFolder> {
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(path)?.flatten() {
        // Names that are not text cannot be sent back here either.
        let (Ok(name), Ok(meta)) =
            (entry.file_name().into_string(), std::fs::metadata(entry.path()))
        else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path().to_string_lossy().into_owned();
        entries.push(LocalEntry {
            name,
            path,
            dir: meta.is_dir(),
            size: meta.len(),
            changed: changed(&meta),
        });
    }
    entries.sort_by_cached_key(|e| (!e.dir, e.name.to_lowercase()));
    let text = |p: &FsPath| p.to_string_lossy().into_owned();
    Ok(LocalFolder { path: text(path), parent: path.parent().map(text), entries })
}

#[derive(Deserialize)]
struct InboxQuery {
    name: String,
}

/// A file the browser or phone hands over: its page cannot say where the file is, so the file
/// itself comes. The transfer that sends it removes it.
async fn inbox_add(
    State(app): State<App>,
    Query(q): Query<InboxQuery>,
    body: Body,
) -> Api<LocalEntry> {
    let (path, size) = inbox::take(app.queue.inbox(), &q.name, body).await.map_err(bad)?;
    let path = path.to_string_lossy().into_owned();
    Ok(Json(LocalEntry { name: q.name, path, dir: false, size, changed: None }))
}

/// The longest clip: ten minutes at twice the rate the page asks for.
const LARGEST_CAPTURE: usize = 1200 << 20;

/// What it is, from its first bytes: only pictures and films, as the page makes them.
fn capture_kind(start: &[u8]) -> Option<(&'static str, &'static str)> {
    match start {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1A, b'\n', ..] => Some(("picture", "png")),
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => Some(("clip", "mp4")),
        [0x1A, 0x45, 0xDF, 0xA3, _, _, _, _, ..] => Some(("clip", "webm")),
        _ => None,
    }
}

/// A picture or a clip of the Play screen, which the page made. A clip is large: it goes to the drive as it comes.
async fn capture(mut body: Body) -> Api<Value> {
    let mut start = Vec::new();
    let mut to: Option<(PathBuf, tokio::fs::File)> = None;
    let mut size = 0;
    let taken = async {
        while let Some(part) = inbox::next_part(&mut body).await {
            let part = part.map_err(bad)?;
            size += part.len();
            if size > LARGEST_CAPTURE {
                return Err(bad("This clip is too long"));
            }
            if let Some((_, file)) = &mut to {
                file.write_all(&part).await.map_err(bad)?;
                continue;
            }
            // Something else is read to its end, and thrown away.
            if start.len() < 12 {
                start.extend_from_slice(&part);
            }
            if let Some((what, ending)) = capture_kind(&start) {
                let path = report::place(what, ending)?;
                let mut file = tokio::fs::File::create_new(&path).await.map_err(bad)?;
                let first = file.write_all(&start).await;
                to = Some((path, file));
                first.map_err(bad)?;
            }
        }
        let (_, file) = to.as_mut().ok_or_else(|| bad("This is not a PNG picture or a clip"))?;
        file.flush().await.map_err(bad)
    }
    .await;
    match (taken, to) {
        (Ok(()), Some((path, _))) => Ok(Json(json!({ "path": path }))),
        (taken, to) => {
            if let Some((path, _)) = to {
                let _ = tokio::fs::remove_file(path).await;
            }
            Err(taken.err().unwrap_or_else(|| bad("This is not a PNG picture or a clip")))
        }
    }
}

// ---- transfers ---------------------------------------------------------------------------------

#[derive(Deserialize)]
struct GameFolderInput {
    path: String,
}

async fn game_folder_inspect(Json(input): Json<GameFolderInput>) -> Api<disc::GameFolder> {
    let path = PathBuf::from(input.path);
    if !path.is_absolute() {
        return Err(bad("This is not a full path"));
    }
    let found = tokio::task::spawn_blocking(move || disc::inspect(&path))
        .await
        .map_err(bad)?
        .map_err(bad)?;
    Ok(Json(found))
}

#[derive(Deserialize)]
struct GamePackageInput {
    path: String,
    /// A disc image, not a package.
    #[serde(default)]
    image: bool,
    #[serde(default)]
    out_dir: Option<String>,
}

/// Starts it; `game_package` tells how it goes.
async fn game_package_start(
    State(app): State<App>,
    Json(input): Json<GamePackageInput>,
) -> Api<builds::View> {
    let path = PathBuf::from(input.path);
    let out_dir = input.out_dir.map(PathBuf::from);
    if !path.is_absolute() || out_dir.as_ref().is_some_and(|p| !p.is_absolute()) {
        return Err(bad("This is not a full path"));
    }
    let builds = app.builds.clone();
    // Out of an archive: what is unpacked goes away later, so the package must not lie beside it.
    let held = app.queue.unpacked.hold(&path);
    let out_dir = match &held {
        Some(_) if out_dir.is_none() => Some(report::downloads()?),
        _ => out_dir,
    };
    let view = tokio::task::spawn_blocking(move || builds.start(&path, input.image, out_dir, held))
        .await
        .map_err(bad)?
        .map_err(bad)?;
    Ok(Json(view))
}

async fn game_package(State(app): State<App>) -> Json<Option<builds::View>> {
    Json(app.builds.view())
}

/// For a page that cannot reach GitHub.
async fn update_newest() -> Api<Value> {
    let list = newest::list().await.map_err(|why| ApiError(StatusCode::BAD_GATEWAY, why))?;
    Ok(Json(json!({ "version": list["version"] })))
}

/// The app starts again after it, which would break off whatever goes on.
async fn window_choose(Json(choice): Json<window::Choice>) -> Api<window::View> {
    // It waits for the app's main thread.
    let done = tokio::task::spawn_blocking(move || window::choose(choice)).await;
    done.map_err(bad)?.map(Json).map_err(bad)
}

async fn update_start(State(app): State<App>) -> Api<update::View> {
    let busy = app
        .queue
        .views()
        .iter()
        .any(|j| matches!(j.status, JobStatus::Queued | JobStatus::Running));
    if busy || app.builds.view().is_some_and(|b| b.state == builds::State::Running) {
        let why =
            "Something is still being sent or packed. Wait for it or pause it, then try again.";
        return Err(ApiError(StatusCode::CONFLICT, why.into()));
    }
    update::start().map(Json).map_err(bad)
}

/// Stops the one that runs, or forgets the one that ended.
async fn game_package_stop(State(app): State<App>) -> Json<Value> {
    app.builds.stop();
    Json(json!({}))
}

#[derive(Deserialize)]
struct GameImportInput {
    console: String,
    path: String,
    #[serde(default)]
    extras: Vec<String>,
    /// Also when the PS3 has a game with this ID already.
    #[serde(default)]
    replace: bool,
    #[serde(default)]
    options: Options,
}

/// Queue a playable game copy as one validated operation: base game first, then its selected
/// companion packages. A disc-only executable cannot be queued without an executable replacement.
async fn game_folder_import(
    State(app): State<App>,
    Json(input): Json<GameImportInput>,
) -> Api<Vec<View>> {
    let c = console(&app, &input.console)?;
    if c.helper_port == 0 {
        return Err(bad(NEEDS_HELPER));
    }
    let path = PathBuf::from(&input.path);
    if !path.is_absolute() {
        return Err(bad("This is not a full path"));
    }
    let game = tokio::task::spawn_blocking(move || disc::inspect(&path))
        .await
        .map_err(bad)?
        .map_err(bad)?;
    let mut wanted = HashSet::new();
    for rel in &input.extras {
        let extra = game
            .extras
            .iter()
            .find(|extra| &extra.rel == rel)
            .ok_or_else(|| bad("This optional package is not from this game folder"))?;
        if !extra.readable {
            return Err(bad("One of the selected packages cannot be read"));
        }
        wanted.insert(rel.clone());
    }
    let selected: Vec<_> = game.extras.iter().filter(|extra| wanted.contains(&extra.rel)).collect();
    if !game.eboot_home_ready && !selected.iter().any(|extra| extra.has_eboot) {
        return Err(bad(
            "This game's executable is disc-formatted and needs a package that replaces it before it can start",
        ));
    }
    let mut options = input.options;
    options.install = true;
    let dest = paths::check_change(&paths::join("/dev_hdd0/game", &game.title_id))?;
    if !input.replace && connect(&c).await?.is_dir(&dest).await? {
        return Err(ApiError(
            StatusCode::CONFLICT,
            format!("{} ({}) is on this PS3 already", game.title, game.title_id),
        ));
    }
    let source = game.game_dir.to_string_lossy().into_owned();
    let mut views = vec![app.queue.add(Kind::Upload, c.id.clone(), source, dest, options)];
    for extra in selected {
        let name = extra
            .path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| bad("This optional package has no usable file name"))?;
        let dest = paths::check_change(&paths::join("/dev_hdd0/packages", name))?;
        let source = extra.path.to_string_lossy().into_owned();
        let game = views[0].id.clone();
        views.push(app.queue.add_after(&game, c.id.clone(), source, dest, options));
    }
    Ok(Json(views))
}

async fn transfers(State(app): State<App>) -> Json<Vec<View>> {
    Json(app.queue.views())
}

#[derive(Deserialize)]
struct TransferInput {
    kind: Kind,
    console: String,
    source: String,
    /// The folder it goes into; it keeps its name.
    into: String,
    #[serde(default)]
    options: Options,
}

async fn transfer_add(State(app): State<App>, Json(input): Json<TransferInput>) -> Api<View> {
    console(&app, &input.console)?;
    let TransferInput { kind, console, source, into, mut options } = input;
    let (source, dest) = match kind {
        Kind::Upload => {
            let from = PathBuf::from(&source);
            if !from.is_absolute() {
                return Err(bad("This is not a full path"));
            }
            let meta = std::fs::metadata(&from).map_err(|e| bad(format!("{source}: {e}")))?;
            let name = from.file_name().and_then(|n| n.to_str());
            let name = name.ok_or_else(|| bad("Choose a file or folder"))?;
            options.install &= meta.is_file() && name.to_ascii_lowercase().ends_with(".pkg");
            let image = meta.is_file() && name.to_ascii_lowercase().ends_with(".iso");
            // Cobra takes a PS2 disc only from one file.
            let one = discs::system_of(&format!("{}/x", into.trim_end_matches('/')))
                == Some(ps3upload_core::iso::System::Ps2);
            let large = meta.len() > paths::FAT32_MAX_FILE && paths::is_fat(&into) && !one;
            options.split = image && (large || options.split);
            let into = paths::clean(&into)?;
            // In parts it is several files in that folder.
            let dest = if options.split { into } else { paths::join(&into, name) };
            (source, paths::check_change(&dest)?)
        }
        Kind::Download => {
            let from = paths::clean(&source)?;
            let into = PathBuf::from(&into);
            if paths::parent(&from) == "/" {
                return Err(bad("Choose a file or folder on a drive"));
            }
            if !into.is_absolute() || !into.is_dir() {
                return Err(bad("Choose a folder on this computer"));
            }
            options = Options::default();
            let name: String = paths::name(&from)
                .chars()
                .map(|c| if "<>:\"|?*".contains(c) { '_' } else { c })
                .collect();
            let dest = |promised: &[String]| {
                walk::free_name(&into, &name, promised).to_string_lossy().into_owned()
            };
            return Ok(Json(app.queue.add_as(kind, console, from, options, None, dest)));
        }
        Kind::Copy => {
            let from = paths::clean(&source)?;
            if paths::parent(&from) == "/" {
                return Err(bad("Choose a file or folder on a drive"));
            }
            let dest =
                paths::check_change(&paths::join(&paths::clean(&into)?, paths::name(&from)))?;
            // A USB drive does not tell "a" from "A".
            let (a, b) = (from.to_lowercase(), dest.to_lowercase());
            if a == b || b.starts_with(&format!("{a}/")) {
                return Err(bad("It is there already. Choose another folder"));
            }
            if a.starts_with(&format!("{b}/")) {
                // It would be written over what holds it.
                return Err(bad(
                    "It is inside a folder of the same name there. Choose another folder",
                ));
            }
            options.install = false;
            if options.moves {
                paths::check_remove(&from)?;
                // What is deleted afterwards must be there, and the same.
                options.verify = true;
                options.existing = Existing::Replace;
            }
            (from, dest)
        }
    };
    Ok(Json(app.queue.add(kind, console, source, dest, options)))
}

/// Opens the door for phones as controllers.
async fn phone_invite(State(app): State<App>, Path(id): Path<String>) -> Api<Invitation> {
    let c = console(&app, &id)?;
    app.more.phones.invite(&c.host).await.map(Json).map_err(bad)
}

async fn phone_close(State(app): State<App>) -> Json<Value> {
    app.more.phones.close().await;
    Json(json!({}))
}

async fn phone_host(State(app): State<App>, socket: WebSocketUpgrade) -> Response {
    let phones = app.more.phones.clone();
    socket.max_message_size(512).on_upgrade(move |page| async move { phones.host(page).await })
}

#[derive(Deserialize)]
struct TitleQuery {
    title: String,
}

/// A game's trophies, for each user who played it. Only read.
async fn trophies_of(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<TitleQuery>,
) -> Api<Vec<trophies::Set>> {
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let sets = trophies::of(&mut ftp, &q.title).await?;
    ftp.quit().await;
    Ok(Json(sets))
}

#[derive(Deserialize)]
struct ZoneQuery {
    /// Minutes that the person's time is ahead of UTC.
    zone: Option<i64>,
}

async fn tasks_list(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<ZoneQuery>,
) -> Api<Vec<Task>> {
    console(&app, &id)?;
    if let Some(zone) = q.zone {
        app.more.clocked.set_zone(zone);
    }
    Ok(Json(app.more.clocked.of(&id)))
}

#[derive(Deserialize)]
struct TaskInput {
    what: crate::clocked::What,
    at: u16,
    #[serde(default)]
    days: Vec<u8>,
    zone: i64,
}

async fn tasks_add(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(i): Json<TaskInput>,
) -> Api<Vec<Task>> {
    console(&app, &id)?;
    let (what, at, days) = (i.what, i.at, i.days);
    let task = Task { id: String::new(), console: id.clone(), what, at, days, done: 0 };
    app.more.clocked.add(task, i.zone).map_err(bad)?;
    Ok(Json(app.more.clocked.of(&id)))
}

async fn tasks_remove(
    State(app): State<App>,
    Path((id, task)): Path<(String, String)>,
) -> Api<Vec<Task>> {
    app.more.clocked.remove(&task).map_err(bad)?;
    Ok(Json(app.more.clocked.of(&id)))
}

async fn alerts_get(State(app): State<App>) -> Json<alerts::View> {
    Json(app.more.alerts.view())
}

async fn alerts_choose(
    State(app): State<App>,
    Json(input): Json<alerts::Events>,
) -> Api<alerts::View> {
    app.more.alerts.choose(input).map(Json).map_err(bad)
}

async fn alerts_add(
    State(app): State<App>,
    Json(input): Json<alerts::NewChannel>,
) -> Api<alerts::View> {
    app.more.alerts.add(input).map(Json).map_err(bad)
}

async fn alerts_remove(State(app): State<App>, Path(id): Path<String>) -> Api<alerts::View> {
    app.more.alerts.remove(&id).map(Json).map_err(bad)
}

async fn alerts_test(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    app.more.alerts.test(&id).await.map_err(bad)?;
    Ok(Json(json!({})))
}

/// So much of a text is shown.
const TEXT: u64 = 256 * 1024;

/// The beginning of a file on the PS3, when it is a text.
async fn text_file(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<PathQuery>,
) -> Api<Value> {
    let path = paths::clean(&q.path.unwrap_or_default())?;
    if mcp::holds_keys(&path) {
        return Err(bad("PS3Upload does not show this file: it has what makes your PS3 yours"));
    }
    let mut ftp = connect(&reach(&app, &id)?).await?;
    let size = ftp.size(&path).await?.ok_or_else(|| bad("This is not a file"))?;
    let mut all = Vec::new();
    if ftp.helper().is_some() {
        all = ftp.part(&path, 0, TEXT.min(size) as usize).await?;
        ftp.quit().await;
    } else {
        // webMAN sends all of it; the connection ends when that is enough.
        let mut down = ftp.retrieve(&path, 0).await?;
        let mut part = [0; 8192];
        while (all.len() as u64) < TEXT.min(size) {
            match down.read(&mut part).await? {
                0 => break,
                n => all.extend_from_slice(&part[..n]),
            }
        }
        all.truncate(TEXT as usize);
    }
    if all.iter().take(4096).any(|b| *b == 0) {
        return Err(bad("This is not a text"));
    }
    let whole = all.len() as u64 >= size;
    Ok(Json(json!({ "text": String::from_utf8_lossy(&all), "whole": whole })))
}

async fn pace_get(State(app): State<App>) -> Json<pace::Choice> {
    Json(app.more.pace.get())
}

#[derive(Deserialize)]
struct PaceInput {
    /// Bytes per second; 0 or nothing: as fast as it goes.
    limit: Option<u64>,
    /// Left out: as it was.
    awake: Option<bool>,
}

async fn pace_set(State(app): State<App>, Json(input): Json<PaceInput>) -> Api<pace::Choice> {
    let awake = input.awake.unwrap_or_else(|| app.more.pace.get().awake);
    Ok(Json(app.more.pace.set(pace::Choice { limit: input.limit, awake })?))
}

async fn off_get(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    console(&app, &id)?;
    Ok(Json(json!({ "on": app.more.off.is_wanted(&id) })))
}

/// Turns the PS3 off when everything that waits now was sent. This one time.
async fn off_set(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<BootInput>,
) -> Api<Value> {
    console(&app, &id)?;
    app.more.off.want(&id, input.on, &app.queue).map_err(bad)?;
    Ok(Json(json!({ "on": input.on })))
}

async fn played_list(State(app): State<App>, Path(id): Path<String>) -> Api<Vec<Played>> {
    console(&app, &id)?;
    Ok(Json(app.more.played.of(&id)))
}

async fn played_forget(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    console(&app, &id)?;
    app.more.played.forget(&id)?;
    Ok(Json(json!({})))
}

async fn transfer_action(
    State(app): State<App>,
    Path((id, action)): Path<(String, String)>,
) -> Api<View> {
    let view = match action.as_str() {
        "pause" => app.queue.pause(&id),
        "resume" => app.queue.resume(&id),
        "cancel" => app.queue.cancel(&id),
        "first" => app.queue.first(&id),
        _ => return Err(ApiError(StatusCode::NOT_FOUND, "No such action".into())),
    };
    Ok(Json(view?))
}

async fn transfer_remove(State(app): State<App>, Path(id): Path<String>) -> Api<Value> {
    app.queue.remove(&id)?;
    Ok(Json(json!({})))
}
