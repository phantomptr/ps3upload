//! Files a browser on another computer or a phone handed over, until they are on the PS3.

use std::path::{Path, PathBuf};

use axum::body::{Body, HttpBody};
use tokio::io::AsyncWriteExt;

/// A name for a file or folder that every system takes.
pub fn usable(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name != "."
        && name != ".."
        && !name.contains(|c: char| c.is_control() || "/\\<>:\"|?*".contains(c))
}

/// The next piece of what a page sends; `None`: that was all.
pub async fn next_part(body: &mut Body) -> Option<std::io::Result<axum::body::Bytes>> {
    loop {
        let frame =
            std::future::poll_fn(|cx| std::pin::Pin::new(&mut *body).poll_frame(cx)).await?;
        match frame.map(|f| f.into_data()) {
            Ok(Ok(bytes)) => return Some(Ok(bytes)),
            Ok(Err(_)) => {}
            Err(_) => return Some(Err(std::io::Error::other("The file did not arrive complete"))),
        }
    }
}

/// Writes it into a folder of its own, so that it keeps its name.
pub async fn take(inbox: PathBuf, name: &str, mut body: Body) -> std::io::Result<(PathBuf, u64)> {
    if !usable(name) {
        return Err(std::io::Error::other("This file's name cannot be used. Rename it first"));
    }
    std::fs::create_dir_all(&inbox)?;
    let dir = tempfile::Builder::new().prefix("in-").tempdir_in(&inbox)?;
    let path = dir.path().join(name);
    let mut file = tokio::fs::File::create_new(&path).await?;
    let mut size = 0;
    while let Some(bytes) = next_part(&mut body).await {
        let bytes = bytes?;
        file.write_all(&bytes).await?;
        size += bytes.len() as u64;
    }
    file.flush().await?;
    // From here on it stays until `forget`.
    let _ = dir.keep();
    Ok((path, size))
}

/// Removes a file that came this way; any other path is left alone.
pub fn forget(inbox: &Path, source: &str) {
    let source = Path::new(source);
    if let Some(dir) = source.parent().filter(|dir| dir.parent() == Some(inbox)) {
        let _ = std::fs::remove_file(source);
        let _ = std::fs::remove_dir(dir);
    }
}

/// What no transfer needs: handed over, and then not sent.
pub fn tidy(inbox: &Path, needed: &[String]) {
    for dir in std::fs::read_dir(inbox).into_iter().flatten().flatten() {
        for file in std::fs::read_dir(dir.path()).into_iter().flatten().flatten() {
            let path = file.path().to_string_lossy().into_owned();
            if !needed.contains(&path) {
                forget(inbox, &path);
            }
        }
        let _ = std::fs::remove_dir(dir.path()); // only an empty one goes
    }
}
