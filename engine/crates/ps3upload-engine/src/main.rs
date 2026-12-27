//! `ps3upload-engine`: the engine and the app's page. Settings: `access.rs`, and `PS3UPLOAD_PORT`.
//! `ps3upload-engine --healthcheck`: whether it runs (the Docker image asks).
//! `ps3upload-engine mcp [--url http://127.0.0.1:19510]`: for assistants that can only start a program (`bridge.rs`).
//! `ps3upload-engine send <PS3's address[:port]> <file.sprx>`: runs a plugin through PS3Upload's loader.

use ps3upload_core::loader;
use ps3upload_engine::access::Access;

async fn send(to: &str, file: &str) -> Result<String, String> {
    let (host, port) = match to.rsplit_once(':') {
        Some((host, port)) => (host, port.parse().map_err(|_| format!("No such port: {port}"))?),
        None => (to, loader::PORT),
    };
    let bytes = std::fs::read(file).map_err(|e| format!("{file}: {e}"))?;
    let at = ps3upload_engine::transfer::address(host, port).await?;
    loader::send(at, &bytes).await.map_err(|e| e.to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "mcp") {
        std::process::exit(ps3upload_engine::bridge::run(&args[1..]));
    }
    engine(args)
}

#[tokio::main]
async fn engine(args: Vec<String>) {
    let port = std::env::var("PS3UPLOAD_PORT").ok().and_then(|p| p.parse().ok());
    let port = port.unwrap_or(ps3upload_engine::PORT);
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => {}
        ["--healthcheck"] => {
            std::process::exit(if ps3upload_engine::is_ours(port).await { 0 } else { 1 });
        }
        ["send", to, file] => match send(to, file).await {
            Ok(answer) => return println!("It runs on the PS3 ({answer})"),
            Err(why) => {
                eprintln!("{why}");
                std::process::exit(1);
            }
        },
        _ => {
            eprintln!(
                "ps3upload-engine [mcp [--url <address>] | send <PS3's address> <file.sprx>]"
            );
            std::process::exit(2);
        }
    }
    let (bind, access) = match Access::from_env() {
        Ok(set) => set,
        Err(why) => {
            eprintln!("{why}");
            std::process::exit(2);
        }
    };
    let listener = match tokio::net::TcpListener::bind((bind, port)).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("Port {port} cannot be used ({e}). Is PS3Upload running already?");
            std::process::exit(1);
        }
    };
    println!("PS3Upload is at http://{}", std::net::SocketAddr::new(bind, port));
    let state = ps3upload_engine::store::default_dir();
    if let Err(e) = ps3upload_engine::serve(listener, &state, access).await {
        eprintln!("The engine stopped: {e}");
        std::process::exit(1);
    }
}
