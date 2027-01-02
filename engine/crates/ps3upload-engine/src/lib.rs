//! PS3Upload's engine. It listens on this computer only, unless told otherwise (`access.rs`): its
//! API can read and write files here and on the PS3.

pub mod access;
pub mod agents;
pub mod alerts;
pub mod api;
pub mod autosave;
pub mod bridge;
pub mod builds;
pub mod care;
pub mod clocked;
pub mod copy;
pub mod discs;
pub mod doctor;
pub mod games;
pub mod helper;
pub mod http;
pub mod inbox;
pub mod install;
pub mod jobs;
pub mod library;
pub mod log;
pub mod mcp;
pub mod newest;
pub mod off;
pub mod pace;
pub mod phone;
pub mod play;
pub mod played;
pub mod plugins;
pub mod report;
pub mod source;
pub mod store;
pub mod survey;
pub mod transfer;
pub mod trophies;
pub mod unpack;
pub mod update;
pub mod updates;
pub mod walk;
pub mod window;

/// Taken by siblings: 19113-19114 PS5Upload, 19310-19319 PS4Upload, 19410 NS2Upload.
pub const PORT: u16 = 19510;

/// Opens the saved state, starts the transfer queue and serves the API until the process ends.
pub async fn serve(
    listener: tokio::net::TcpListener,
    state: &std::path::Path,
    access: access::Access,
) -> std::io::Result<()> {
    let _lock = store::lock(state)?;
    log::open(state);
    let consoles = std::sync::Arc::new(store::Consoles::open(state));
    let queue = jobs::Queue::open(state, consoles.clone());
    tokio::spawn(queue.clone().run());
    window::watch(queue.clone());
    let autosave = autosave::AutoSave::open(state);
    tokio::spawn(autosave.clone().run(consoles.clone(), queue.clone()));
    let care = care::Care::open(state);
    let pace = pace::Pace::open(state);
    tokio::spawn(pace.clone().run(queue.clone()));
    let off = std::sync::Arc::new(off::Off::default());
    tokio::spawn(off.clone().run(consoles.clone(), queue.clone()));
    let clocked = clocked::Clocked::open(state);
    tokio::spawn(clocked.clone().run(
        consoles.clone(),
        queue.clone(),
        autosave.clone(),
        off.clone(),
    ));
    let alerts = alerts::Alerts::open(state);
    tokio::spawn(alerts.clone().run(queue.clone(), consoles.clone()));
    let played = played::Book::open(state);
    tokio::spawn(played.clone().run(consoles.clone(), alerts.clone()));
    let router = api::router(
        consoles,
        queue,
        autosave,
        care,
        api::More {
            plugins: plugins::Plugins::open(state),
            pace,
            off,
            played,
            alerts,
            phones: Default::default(),
            clocked,
        },
        access,
        mcp::Mcp::open(state),
    );
    axum::serve(listener, router.into_make_service_with_connect_info::<std::net::SocketAddr>())
        .await
}

/// For the desktop app: starts the engine in the background and tells its port. When PS3Upload is
/// running already, that one is used: two engines must not work on the same transfers.
pub async fn start_or_join() -> std::io::Result<u16> {
    let local = std::net::Ipv4Addr::LOCALHOST;
    let listener = match tokio::net::TcpListener::bind((local, PORT)).await {
        Ok(listener) => listener,
        Err(_) if is_ours(PORT).await => return Ok(PORT),
        // Some other program has the port.
        Err(_) => tokio::net::TcpListener::bind((local, 0)).await?,
    };
    let port = listener.local_addr()?.port();
    tokio::spawn(async move {
        if let Err(e) = serve(listener, &store::default_dir(), access::Access::default()).await {
            eprintln!("The engine stopped: {e}");
        }
    });
    Ok(port)
}

/// For a desktop app that was started a second time: whether the first one, which may be hidden in the menu bar or the system
/// tray, came to the front for it.
pub async fn show_the_other() -> bool {
    says_at(PORT, "POST /api/window/show", "\"shown\":true").await
}

/// For the phone app: an engine of its own, which only answers to the page opened at this address. One that
/// is there already is never used: any app could have put it there.
pub async fn start_private() -> std::io::Result<String> {
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|e| std::io::Error::other(e.to_string()))?;
    let key: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let local = std::net::Ipv4Addr::LOCALHOST;
    // The same port when it is free: the page's settings belong to its address.
    let listener = match tokio::net::TcpListener::bind((local, PORT)).await {
        Ok(listener) => listener,
        Err(_) => tokio::net::TcpListener::bind((local, 0)).await?,
    };
    let url = format!("http://127.0.0.1:{}/?key={key}", listener.local_addr()?.port());
    tokio::spawn(async move {
        if let Err(e) = serve(listener, &store::default_dir(), access::Access::with_key(key)).await
        {
            eprintln!("The engine stopped: {e}");
        }
    });
    Ok(url)
}

/// Whether PS3Upload answers there.
pub async fn is_ours(port: u16) -> bool {
    says_at(port, "GET /api/version", "\"app\":\"PS3Upload\"").await
}

async fn says_at(port: u16, line: &str, what: &str) -> bool {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let ask = async {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
        let request = format!(
            "{line} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).await?;
        let mut answer = String::new();
        stream.take(4096).read_to_string(&mut answer).await?;
        std::io::Result::Ok(answer.contains(what))
    };
    matches!(tokio::time::timeout(std::time::Duration::from_secs(3), ask).await, Ok(Ok(true)))
}
