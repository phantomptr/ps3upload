use std::net::Ipv4Addr;

#[tokio::main]
async fn main() {
    let port = std::env::var("PS3UPLOAD_PORT").ok().and_then(|p| p.parse().ok());
    let port = port.unwrap_or(ps3upload_engine::PORT);
    let listener = match tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("Port {port} cannot be used ({e}). Is PS3Upload running already?");
            std::process::exit(1);
        }
    };
    println!("PS3Upload is at http://127.0.0.1:{port}");
    let state = ps3upload_engine::store::default_dir();
    if let Err(e) = ps3upload_engine::serve(listener, &state).await {
        eprintln!("The engine stopped: {e}");
        std::process::exit(1);
    }
}
