//! `fake-ps3 <folder> [ftp port] [web port]`: a pretend PS3 to work on the app with.

use std::path::PathBuf;

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let mut args = std::env::args().skip(1);
    let root = PathBuf::from(args.next().unwrap_or_else(|| "fake-ps3".into()));
    let mut port = |or: u16| args.next().and_then(|p| p.parse().ok()).unwrap_or(or);
    let ps3 = ps3upload_fake::FakePs3::start_on(&root, port(2121), port(8093), None).await?;
    if let Some(ms) = std::env::var("FAKE_PS3_DELAY_MS").ok().and_then(|v| v.parse().ok()) {
        ps3.state.faults.upload_delay_ms.store(ms, std::sync::atomic::Ordering::SeqCst);
    }
    println!("Pretend PS3: FTP {}, web {}, files in {}", ps3.ftp, ps3.http, root.display());
    tokio::signal::ctrl_c().await
}
