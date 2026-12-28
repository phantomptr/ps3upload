//! Talking to a PS3 that runs webMAN MOD: its FTP server (files) and its web commands (status,
//! package installs, power). Nothing here keeps state; the engine crate owns queues and settings.
//! What webMAN does in each case is written down in docs/WEBMAN.md.

pub mod disc;
pub mod discover;
pub mod ftp;
pub mod image;
pub mod iso;
pub mod loader;
pub mod paths;
pub mod pkg;
pub mod premo;
pub mod webman;
