//! PS3Upload's engine. It listens on this computer only: its API can read and write files here
//! and on the PS3 (see `api::guard`).

pub mod api;
pub mod jobs;
pub mod store;
pub mod transfer;
pub mod walk;

/// PS5Upload uses 19113 and PS4Upload 19310, so all three can run on one computer.
pub const PORT: u16 = 19410;

/// Opens the saved state, starts the transfer queue and serves the API until the process ends.
pub async fn serve(
    listener: tokio::net::TcpListener,
    state: &std::path::Path,
) -> std::io::Result<()> {
    let consoles = std::sync::Arc::new(store::Consoles::open(state));
    let queue = jobs::Queue::open(state, consoles.clone());
    tokio::spawn(queue.clone().run());
    axum::serve(listener, api::router(consoles, queue)).await
}
