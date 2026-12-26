//! What an upload reads: a file, or one file inside a package, decrypted on the way.

use std::io;
use std::path::Path;

use ps3upload_core::pkg::Cipher;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};

use crate::walk::modified_ms;

pub struct Source {
    file: File,
    inside: Option<Inside>,
    at: u64,
}

struct Inside {
    /// Where the package's data starts in the file, and this file in the data.
    data_at: u64,
    start: u64,
    size: u64,
    /// `None`: a piece of a plain file.
    cipher: Option<Cipher>,
}

impl Source {
    pub async fn open(path: &Path) -> io::Result<Self> {
        Ok(Self { file: File::open(path).await?, inside: None, at: 0 })
    }

    pub async fn inside(
        path: &Path,
        cipher: Option<Cipher>,
        data_at: u64,
        start: u64,
        size: u64,
    ) -> io::Result<Self> {
        let mut source = Self::open(path).await?;
        source.inside = Some(Inside { data_at, start, size, cipher });
        source.seek(0).await?;
        Ok(source)
    }

    /// Its size, and when the file on this computer was changed last.
    pub async fn state(&self) -> io::Result<(u64, u64)> {
        let meta = self.file.metadata().await?;
        let size = self.inside.as_ref().map_or(meta.len(), |i| i.size);
        Ok((size, modified_ms(&meta)))
    }

    pub async fn seek(&mut self, to: u64) -> io::Result<()> {
        let base = self.inside.as_ref().map_or(0, |i| i.data_at + i.start);
        self.file.seek(SeekFrom::Start(base + to)).await?;
        self.at = to;
        Ok(())
    }

    /// The next bytes; 0 at the end.
    pub async fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let most = match &self.inside {
            Some(i) => buf.len().min(usize::try_from(i.size - self.at).unwrap_or(usize::MAX)),
            None => buf.len(),
        };
        let n = self.file.read(&mut buf[..most]).await?;
        if let Some(i) = &self.inside {
            if let Some(cipher) = &i.cipher {
                cipher.apply(i.start + self.at, &mut buf[..n]);
            }
        }
        self.at += n as u64;
        Ok(n)
    }

    pub async fn read_exact(&mut self, buf: &mut [u8]) -> io::Result<()> {
        let mut got = 0;
        while got < buf.len() {
            match self.read(&mut buf[got..]).await? {
                0 => return Err(io::ErrorKind::UnexpectedEof.into()),
                n => got += n,
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ps3upload_core::pkg::{self, Package};

    #[tokio::test]
    async fn reads_a_file_in_a_package() {
        let body: Vec<u8> = (0..70_001u32).map(|i| (i * 7) as u8).collect();
        let raw =
            pkg::write("UP0001-TEST00001_00-0000000000000000", 5, &[("A", b"first"), ("B", &body)]);
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), raw).unwrap();
        let p = Package::read(&mut std::fs::File::open(file.path()).unwrap()).unwrap();
        let b = &p.items[1];
        let mut s =
            Source::inside(file.path(), Some(p.cipher), p.data_at, b.at, b.size).await.unwrap();
        assert_eq!(s.state().await.unwrap().0, 70_001);
        for from in [0, 1, 33_333, 70_000, 70_001] {
            s.seek(from as u64).await.unwrap();
            let mut got = vec![0; body.len() - from];
            s.read_exact(&mut got).await.unwrap();
            assert!(got == body[from..]);
            assert_eq!(s.read(&mut [0; 9]).await.unwrap(), 0); // not into what follows it
        }
    }

    #[tokio::test]
    async fn reads_a_piece_of_a_plain_file() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), b"0123456789").unwrap();
        let mut s = Source::inside(file.path(), None, 0, 4, 4).await.unwrap();
        let mut got = [0; 4];
        s.read_exact(&mut got).await.unwrap();
        assert_eq!((&got, s.read(&mut [0; 9]).await.unwrap()), (b"4567", 0));
    }
}
