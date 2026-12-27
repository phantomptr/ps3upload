//! Installs a package without another program on the PS3.
//!
//! Games and apps are unpacked while they are sent: no room for the package itself is needed, and a
//! break goes on inside the file it happened in. A new game is collected in a folder of its own and
//! moved into place at once, so a half one never looks installed. The PS3 lists only what its own
//! installer has seen, so it gets a tiny package with the game's description to install.
//!
//! Everything else (themes and such) goes over whole, into the PS3's own list of waiting packages.

use std::io;
use std::path::Path;

use ps3upload_core::disc;
use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::paths;
use ps3upload_core::pkg::{self, Package};
use serde::{Deserialize, Serialize};

use crate::jobs::{Existing, Handle, Options};
use crate::library;
use crate::log;
use crate::transfer::{failed, send_tree, Step};
use crate::walk::{modified_ms, Plan, PlanFile};

const STAGING: &str = "/dev_hdd0/tmp/ps3upload/install";
const GAMES: &str = "/dev_hdd0/game";

/// What the rest of the transfer needs to know of the package.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackagePlan {
    pub cipher: pkg::Cipher,
    pub data_at: u64,
    pub content_id: String,
    pub content_type: u32,
    pub title: String,
    pub sfo: Option<Vec<u8>>,
    pub icon: Option<Vec<u8>>,
    pub route: Route,
    /// The source was a disc-layout folder, so the copied PARAM.SFO has to replace its original.
    #[serde(default)]
    pub folder: bool,
    /// An update or add-on for a game of the Game menu: its own PARAM.SFO would hide the game.
    #[serde(default)]
    pub keeps_game: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Route {
    /// A new game: collected in the first folder, then moved to the second.
    New { from: String, to: String },
    /// An update or add-on: file by file into the game that is there.
    Into { to: String },
    /// Whole, into the install task in this folder.
    Task { folder: String },
}

impl Route {
    /// The folder that is only there for this install.
    pub fn own_folder(&self) -> Option<String> {
        match self {
            Route::New { from, .. } => Some(from.clone()),
            Route::Task { folder } => Some(folder.clone()),
            Route::Into { .. } => None,
        }
    }
}

fn plan(source: &Path, package: Package, there: bool, task: String) -> io::Result<Plan> {
    let meta = std::fs::metadata(source)?;
    let modified = modified_ms(&meta);
    let to = paths::join(GAMES, &package.folder);
    let route = if package.only_by_ps3.is_some() {
        Route::Task { folder: task }
    } else if there {
        Route::Into { to }
    } else {
        Route::New { from: paths::join(STAGING, &package.content_id), to }
    };
    let mut plan = Plan::default();
    if let Route::Task { .. } = route {
        plan.files.push(PlanFile { size: meta.len(), modified, ..PlanFile::default() });
    } else {
        for item in package.items {
            if item.folder {
                plan.dirs.push(item.name);
                continue;
            }
            // Not every package lists its folders.
            let mut folder = paths::parent(&item.name);
            while folder != "/" && !folder.is_empty() && folder != item.name {
                plan.dirs.push(folder.to_string());
                folder = match folder.rfind('/') {
                    Some(at) => &folder[..at],
                    None => "",
                };
            }
            plan.files.push(PlanFile {
                rel: item.name,
                size: item.size,
                modified,
                inside: Some(item.at),
                keep: !item.overwrite,
            });
        }
        // In the order they lie in the package.
        plan.files.sort_by_key(|f| f.inside);
        plan.dirs.sort();
        plan.dirs.dedup();
    }
    plan.package = Some(PackagePlan {
        cipher: package.cipher,
        data_at: package.data_at,
        content_id: package.content_id,
        content_type: package.content_type,
        title: package.title,
        sfo: package.sfo,
        icon: package.icon,
        route,
        folder: false,
        keeps_game: false,
    });
    Ok(plan)
}

fn plan_folder(game: disc::GameFolder, there: bool) -> Result<Plan, String> {
    let mut plan = crate::walk::local(&game.game_dir).map_err(|e| e.to_string())?;
    let sfo = std::fs::read(game.game_dir.join("PARAM.SFO")).map_err(|e| e.to_string())?;
    let sfo = disc::home_ready_sfo(&sfo).map_err(|e| e.to_string())?;
    let icon = std::fs::read(game.game_dir.join("ICON0.PNG"))
        .ok()
        .filter(|p| p.len() <= 4 << 20 && p.starts_with(b"\x89PNG\r\n\x1a\n"));
    let to = paths::join(GAMES, &game.title_id);
    let route = if there {
        Route::Into { to }
    } else {
        Route::New { from: paths::join(STAGING, &game.content_id), to }
    };
    plan.package = Some(PackagePlan {
        cipher: pkg::Cipher { debug: true, seed: [0; 16] },
        data_at: 0,
        content_id: game.content_id,
        content_type: 5,
        title: game.title,
        sfo: Some(sfo),
        icon,
        route,
        folder: true,
        keeps_game: false,
    });
    Ok(plan)
}

/// A folder for a new install task: numbers that are taken belong to packages that still wait.
async fn new_task(ftp: &mut Ftp) -> Step<String> {
    let taken = ftp.list(pkg::TASKS).await?.map(|l| l.entries).unwrap_or_default();
    let free = (pkg::FIRST_TASK..).find(|n| !taken.iter().any(|e| e.name == n.to_string()));
    let folder = paths::join(pkg::TASKS, &free.unwrap_or(pkg::FIRST_TASK).to_string());
    ftp.make_dir(pkg::TASKS).await?;
    ftp.make_dir(&folder).await?;
    Ok(folder)
}

/// What is installed into a game of the Game menu must leave it there.
async fn keep_the_game(ftp: &mut Ftp, package: &mut PackagePlan) -> Step<()> {
    let Route::Into { to } = &package.route else { return Ok(()) };
    let Some(sfo) = package.sfo.as_deref().and_then(|s| disc::home_addon_sfo(s).ok()) else {
        return Ok(());
    };
    let there = library::small(ftp, &paths::join(to, "PARAM.SFO"), library::SFO).await?;
    if there.and_then(|s| pkg::sfo_text(&s, "CATEGORY")).as_deref() == Some("HG") {
        (package.sfo, package.content_type, package.keeps_game) = (Some(sfo), 5, true);
    }
    Ok(())
}

/// Sends and installs; answers what the person still has to do on the PS3.
pub async fn run(
    handle: &Handle,
    ftp: &mut Ftp,
    source: &Path,
    mut options: Options,
) -> Step<String> {
    // What is there is of another version, also where the size is the same.
    options.existing = Existing::Replace;
    handle.edit(|j| j.options = options);
    if handle.edit(|j| j.plan.is_none()) {
        let plan = if source.is_dir() {
            let path = source.to_path_buf();
            let game = tokio::task::spawn_blocking(move || disc::inspect(&path))
                .await
                .map_err(|e| failed(e.to_string()))?
                .map_err(|e| failed(e.to_string()))?;
            let there = ftp.is_dir(&paths::join(GAMES, &game.title_id)).await?;
            plan_folder(game, there).map_err(failed)?
        } else {
            let path = source.to_path_buf();
            let read =
                move || Package::read(&mut std::fs::File::open(path).map_err(pkg::PkgError::Io)?);
            let package = tokio::task::spawn_blocking(read)
                .await
                .map_err(|e| failed(e.to_string()))?
                .map_err(|e| failed(e.to_string()))?;
            let there = ftp.is_dir(&paths::join(GAMES, &package.folder)).await?;
            // Made at once: the number is this one's from now on.
            let task = match package.only_by_ps3 {
                Some(_) => new_task(ftp).await?,
                None => String::new(),
            };
            let mut plan = plan(source, package, there, task).map_err(|e| failed(e.to_string()))?;
            if let Some(package) = &mut plan.package {
                keep_the_game(ftp, package).await?;
            }
            plan
        };
        handle.set_plan(plan);
    }
    let plan = handle.edit(|j| j.plan.clone()).unwrap_or_default();
    let Some(package) = plan.package.clone() else { return Err(failed("Not a package")) };
    let all_sent = handle.edit(|j| j.next >= plan.files.len());

    let dest = match &package.route {
        Route::New { from, to } => {
            // The move may have been the last thing before a break.
            let moved = all_sent && !ftp.is_dir(from).await? && ftp.is_dir(to).await?;
            if !moved {
                send_tree(handle, ftp, source, from, options).await?;
                if ftp.is_dir(to).await? {
                    return Err(failed(format!(
                        "{to} was made by something else in the meantime. Start this install again"
                    )));
                }
                ftp.rename(from, to).await?;
            }
            to.clone()
        }
        Route::Into { to } => {
            crate::games::check_idle(ftp, to).await.map_err(failed)?;
            send_tree(handle, ftp, source, to, options).await?;
            to.clone()
        }
        Route::Task { folder } => paths::join(folder, &format!("{}.pkg", package.content_id)),
    };
    handle.edit(|j| j.dest = dest.clone());
    handle.save();

    let place = "Game > Package Manager > PlayStation Network Content";
    if let Route::Task { folder } = &package.route {
        send_tree(handle, ftp, source, &dest, options).await?;
        describe_task(ftp, folder, &package, plan.files[0].size).await?;
        return Ok(format!("It is on the PS3. Install it there: {place}"));
    }
    if package.folder || package.keeps_game {
        let sfo = package.sfo.as_deref().ok_or_else(|| failed("The game has no PARAM.SFO"))?;
        put(ftp, &paths::join(&dest, "PARAM.SFO"), sfo).await?;
    }
    let Some(sfo) = &package.sfo else {
        return Ok("Its files are in place".into()); // an add-on: nothing to list
    };
    let mut files: Vec<(&str, &[u8])> = vec![("PARAM.SFO", sfo)];
    if let Some(icon) = &package.icon {
        files.insert(0, ("ICON0.PNG", icon));
    }
    let small = pkg::write(&package.content_id, package.content_type, &files);
    if std::env::var_os(BY_ITSELF).is_none_or(|v| v != "0")
        && by_itself(ftp, &package.content_id, &small).await?
    {
        return Ok("Its files are in place, and the PS3 adds it to its menu now".into());
    }
    let folder = new_task(ftp).await?;
    put(ftp, &paths::join(&folder, &format!("{}.pkg", package.content_id)), &small).await?;
    describe_task(ftp, &folder, &package, small.len() as u64).await?;
    let in_place = if package.folder {
        "The game folder is in the PS3's game library."
    } else {
        "Its files are in place."
    };
    Ok(format!(
        "{in_place} To see it on the PS3, choose \u{201c}Install {}\u{201d} there once: {place}. It takes a second",
        package.title
    ))
}

/// The PS3's menu installs the small package at once, with nothing left to do there: seen on a PS3 with Evilnat 4.93
/// (2026-12-27). Set it to 0 to leave that to Package Manager. While something is installed, or its last screen is
/// still open, the PS3 refuses, and the package waits there.
const BY_ITSELF: &str = "PS3UPLOAD_INSTALL_BY_ITSELF";

/// False: the PS3 does not do it, so it needs the task.
async fn by_itself(ftp: &mut Ftp, content_id: &str, small: &[u8]) -> Step<bool> {
    if ftp.helper().is_none() {
        return Ok(false);
    }
    ftp.make_dir(paths::parent(STAGING)).await?;
    let path = format!("{}/{content_id}.pkg", paths::parent(STAGING));
    put(ftp, &path, small).await?;
    match ftp.ask(&format!("XINSTALL {path}")).await {
        Ok(_) => Ok(true),
        Err(e @ FtpError::Reply { .. }) => {
            log::note(&format!("The PS3 did not install it by itself: {e}"));
            Ok(false)
        }
        Err(e) => Err(e.into()),
    }
}

async fn describe_task(ftp: &mut Ftp, folder: &str, package: &PackagePlan, size: u64) -> Step<()> {
    let name = format!("{}.pkg", package.content_id);
    put(ftp, &paths::join(folder, "ICON_FILE"), package.icon.as_deref().unwrap_or_default())
        .await?;
    for (file, content) in pkg::task_files(folder, &package.title, &name, size) {
        put(ftp, &paths::join(folder, file), &content).await?;
    }
    Ok(())
}

/// Writes a small file and checks its size.
async fn put(ftp: &mut Ftp, path: &str, content: &[u8]) -> Step<()> {
    let mut up = ftp.store(path, 0).await?;
    up.write(content).await?;
    up.finish().await?;
    if ftp.size(path).await? != Some(content.len() as u64) {
        return Err(failed(format!("{path} did not arrive correctly")));
    }
    Ok(())
}
