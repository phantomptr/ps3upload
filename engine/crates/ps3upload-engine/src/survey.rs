//! Looking around on a PS3: finding files by name, and how fast the way there is.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::paths;
use serde::Serialize;

/// A full drive has hundreds of thousands of files; somebody waits for this.
const LONGEST: Duration = Duration::from_secs(45);
const MOST: usize = 300;

#[derive(Debug, PartialEq, Serialize)]
pub struct Hit {
    pub path: String,
    pub dir: bool,
    pub size: u64,
}

#[derive(Debug, Serialize)]
pub struct Hits {
    pub found: Vec<Hit>,
    /// Everything was looked at.
    pub whole: bool,
}

/// Files and folders whose name has all the words. What is near the top comes first.
pub async fn find(ftp: &mut Ftp, start: &str, words: &str) -> Result<Hits, FtpError> {
    let words: Vec<String> = words.to_lowercase().split_whitespace().map(String::from).collect();
    let until = Instant::now() + LONGEST;
    let mut found = Vec::new();
    let mut open = VecDeque::from([start.to_string()]);
    while let Some(folder) = open.pop_front() {
        if Instant::now() > until || found.len() >= MOST {
            return Ok(Hits { found, whole: false });
        }
        // One that cannot be read, or went away meanwhile, is passed over.
        let list = match ftp.list(&folder).await {
            Ok(list) => list.map(|l| l.entries).unwrap_or_default(),
            Err(FtpError::Reply { .. }) => continue,
            Err(e) => return Err(e),
        };
        for e in list {
            let path = paths::join(&folder, &e.name);
            let low = e.name.to_lowercase();
            if words.iter().all(|w| low.contains(w.as_str())) && found.len() < MOST {
                found.push(Hit { path: path.clone(), dir: e.dir, size: e.size });
            }
            if e.dir {
                open.push_back(path);
            }
        }
    }
    Ok(Hits { found, whole: true })
}

const TRY: usize = 24 << 20;
pub const FILE: &str = "/dev_hdd0/tmp/ps3upload/speed.bin";
const BLOCK: usize = 256 * 1024;

#[derive(Debug, Serialize)]
pub struct Speed {
    /// There and back, the middle one of several.
    pub answer_ms: f64,
    /// Bytes per second.
    pub up: u64,
    pub down: u64,
}

/// Sends a file and gets it back. It is deleted again, whatever happens.
pub async fn speed(ftp: &mut Ftp) -> Result<Speed, FtpError> {
    let mut answers = Vec::new();
    for _ in 0..15 {
        let begin = Instant::now();
        ftp.ask("NOOP").await?;
        answers.push(begin.elapsed().as_secs_f64() * 1000.0);
    }
    answers.sort_by(f64::total_cmp);
    ftp.make_dir("/dev_hdd0/tmp").await?;
    ftp.make_dir(paths::parent(FILE)).await?;
    let result = both_ways(ftp).await;
    let gone = ftp.delete_file(FILE).await;
    let (up, down) = result?;
    gone?;
    Ok(Speed { answer_ms: answers[answers.len() / 2], up, down })
}

async fn both_ways(ftp: &mut Ftp) -> Result<(u64, u64), FtpError> {
    let per_second =
        |begin: Instant| (TRY as f64 / begin.elapsed().as_secs_f64().max(0.001)) as u64;
    let block: Vec<u8> = (0..BLOCK).map(|i| (i * 7 + i / 251) as u8).collect();
    let begin = Instant::now();
    let mut up = ftp.store(FILE, 0).await?;
    for _ in 0..TRY / BLOCK {
        if let Err(e) = up.write(&block).await {
            return Err(up.failure(e).await);
        }
    }
    up.finish().await?;
    let sent = per_second(begin);
    let begin = Instant::now();
    let mut down = ftp.retrieve(FILE, 0).await?;
    let mut part = vec![0; BLOCK];
    while down.read(&mut part).await? > 0 {}
    down.finish().await?;
    Ok((sent, per_second(begin)))
}
