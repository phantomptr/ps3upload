//! PS3Upload's own loader on the PS3 (ps3/loader): send it a plugin (`.sprx`) and it runs, in the
//! background. The file goes over as it is; one line comes back.

use std::io;
use std::net::SocketAddr;
use std::time::Duration;

use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

pub const PORT: u16 = 9021;
const CONNECT: Duration = Duration::from_secs(5);
/// The PS3 stops the old plugin, writes the file and starts it before it answers.
const ANSWER: Duration = Duration::from_secs(60);
const SCE_MAGIC: &[u8] = b"SCE\0";
const ELF_MAGIC: &[u8] = b"\x7fELF";
const PRX: u16 = 0xFFA4;

#[derive(Debug, Error)]
pub enum LoadError {
    #[error("PS3Upload's loader does not answer on the PS3. Open PS3Upload there, in the Game column ({0})")]
    NotRunning(io::Error),
    #[error("The connection to the PS3 broke: {0}")]
    Io(#[from] io::Error),
    #[error("The PS3 did not answer in time. If its screen is frozen, restart it")]
    Timeout,
    #[error("{0}")]
    File(&'static str),
    #[error("The PS3 says: {0}")]
    Refused(String),
}

/// Whether the loader would take this file. It checks too; this says it before anything is sent.
pub fn check(file: &[u8]) -> Result<(), LoadError> {
    let be = |at: usize| file.get(at..at + 8).map(|b| u64::from_be_bytes(b.try_into().unwrap()));
    if file.starts_with(ELF_MAGIC) {
        return Err(LoadError::File(
            "This file is not signed. Send the .sprx that make_sprx makes",
        ));
    }
    let (Some(header), Some(elf), Some(at)) = (be(0x10), be(0x18), be(0x30)) else {
        return Err(LoadError::File("This is not a plugin for the PS3 (.sprx)"));
    };
    let elf_header = usize::try_from(at).ok().and_then(|at| file.get(at..at.checked_add(18)?));
    let Some(elf_header) =
        elf_header.filter(|e| file.starts_with(SCE_MAGIC) && e.starts_with(ELF_MAGIC))
    else {
        return Err(LoadError::File("This is not a plugin for the PS3 (.sprx)"));
    };
    if u16::from_be_bytes([elf_header[16], elf_header[17]]) != PRX {
        return Err(LoadError::File(
            "This is a program (SELF). Only plugins (.sprx) can run in the background",
        ));
    }
    if header.checked_add(elf).is_none_or(|need| need > file.len() as u64) {
        return Err(LoadError::File("This file is cut off, or was signed without --pad"));
    }
    Ok(())
}

/// Sends a plugin and waits until it runs. Answers the PS3's line, such as `slot 6`.
pub async fn send(to: SocketAddr, file: &[u8]) -> Result<String, LoadError> {
    check(file)?;
    let gone = |e: io::Error| LoadError::NotRunning(e);
    let mut stream = timeout(CONNECT, TcpStream::connect(to))
        .await
        .map_err(|_| gone(io::ErrorKind::TimedOut.into()))?
        .map_err(gone)?;
    timeout(ANSWER, async {
        // The PS3 may refuse before it has everything: then its answer matters, not the write's error.
        let sent = stream.write_all(file).await;
        let mut answer = Vec::new();
        let read = (&mut stream).take(1024).read_to_end(&mut answer).await;
        let line = String::from_utf8_lossy(&answer).trim().to_string();
        if let Some(ok) = line.strip_prefix("OK") {
            return Ok(ok.trim().to_string());
        }
        if let Some(why) = line.strip_prefix("ERROR") {
            return Err(LoadError::Refused(why.trim().to_string()));
        }
        sent?;
        read?;
        Err(LoadError::Io(io::ErrorKind::UnexpectedEof.into()))
    })
    .await
    .map_err(|_| LoadError::Timeout)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn sprx(elf_type: u16) -> Vec<u8> {
        let mut b = vec![0u8; 4096];
        b[..4].copy_from_slice(SCE_MAGIC);
        b[0x10..0x18].copy_from_slice(&0x580u64.to_be_bytes());
        b[0x18..0x20].copy_from_slice(&(4096u64 - 0x580).to_be_bytes());
        b[0x30..0x38].copy_from_slice(&0x90u64.to_be_bytes());
        b[0x90..0x94].copy_from_slice(ELF_MAGIC);
        b[0xA0..0xA2].copy_from_slice(&elf_type.to_be_bytes());
        b
    }

    #[test]
    fn knows_a_plugin() {
        check(&sprx(PRX)).unwrap();
        let mut wild = sprx(PRX);
        wild[0x30..0x38].fill(0xFF);
        let mut endless = sprx(PRX);
        endless[0x10..0x20].fill(0xFF);
        for bad in [&b""[..], b"SCE\0", b"\x7fELF", &sprx(2), &sprx(PRX)[..4000], &wild, &endless] {
            assert!(check(bad).is_err());
        }
    }

    #[tokio::test]
    async fn tells_the_answer() {
        for (line, good) in [("OK slot 6\n", true), ("ERROR all six\n", false), ("", false)] {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let at = l.local_addr().unwrap();
            let ps3 = tokio::spawn(async move {
                let (mut s, _) = l.accept().await.unwrap();
                let mut b = vec![0; 4096];
                s.read_exact(&mut b).await.unwrap();
                s.write_all(line.as_bytes()).await.unwrap();
            });
            let got = send(at, &sprx(PRX)).await;
            assert_eq!(got.is_ok(), good, "{got:?}");
            ps3.await.unwrap();
        }
    }
}
