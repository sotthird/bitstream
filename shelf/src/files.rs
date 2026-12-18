//! The shared folder: listing it, and streaming files in and out of it.

use crate::names::{encode_component, file_kind, safe_name};
use crate::stats::{self, Transfer};
use crate::web::Ctx;
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Instant, UNIX_EPOCH};
use tiny_http::{Header, Request, Response, StatusCode};

/// Names of uploads still arriving start with this, and are never listed.
const PARTIAL: &str = ".part-";
const CHUNK: usize = 256 * 1024;

#[derive(Serialize)]
pub struct SharedFile {
    pub name: String,
    pub size: u64,
    pub modified: f64,
}

/// What is in the folder, newest first. Links are left out: they could point anywhere.
pub fn list(folder: &Path) -> Vec<SharedFile> {
    let mut files: Vec<SharedFile> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if name.starts_with('.') {
                return None;
            }
            let found = fs::symlink_metadata(entry.path()).ok().filter(|m| m.is_file())?;
            let modified = found.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs_f64() * 1000.0;
            Some(SharedFile { name, size: found.len(), modified })
        })
        .collect();
    files.sort_by(|a, b| b.modified.total_cmp(&a.modified));
    files
}

/// Removes one listed file. Nothing outside the folder, hidden in it, or that is not a plain file.
pub fn delete(folder: &Path, name: &str) -> bool {
    let path = folder.join(name);
    !name.starts_with('.') && name == safe_name(name) && fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) && fs::remove_file(path).is_ok()
}

/// Shows the folder in the desktop's file manager.
pub fn open(folder: &Path) -> bool {
    let program = if cfg!(target_os = "macos") { "open" } else if cfg!(windows) { "explorer" } else { "xdg-open" };
    // Waited for on a thread of its own, so that no finished process is left behind.
    std::process::Command::new(program).arg(folder).spawn().map(|mut child| std::thread::spawn(move || child.wait())).is_ok()
}

/// Gives the upload its name, or the next free one: nothing is ever written over.
fn keep(folder: &Path, partial: &Path, name: &str) -> std::io::Result<String> {
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 => (&name[..dot], &name[dot..]),
        _ => (name, ""),
    };
    for n in 1.. {
        let candidate = if n == 1 { name.to_string() } else { format!("{stem} ({n}){extension}") };
        match fs::hard_link(partial, folder.join(&candidate)) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("a valid header")
}

/// An answer to an upload that stops reading the body: the connection is closed after it.
fn refuse(request: Request, status: u16) {
    let _ = request.respond(Response::empty(StatusCode(status)).with_header(header("Cache-Control", "no-store")).with_header(header("Connection", "close")));
}

/// Writes the body to a file of its own, and only when all of it has arrived gives it its name.
/// Answers 201 with the name it was given, or the reason it was refused. True if it was kept.
pub fn upload(folder: &Path, stats_folder: &Path, name: &str, size: u64, limit: u64, ctx: &Ctx, request: Request) -> bool {
    let Some(length) = request.body_length() else {
        refuse(request, 411);
        return false;
    };
    let length = length as u64;
    let started = Instant::now();
    let note = |ok: bool, moved: u64| {
        stats::record(
            stats_folder,
            &Transfer { direction: "upload", ok, file_kind: file_kind(name), file_bytes: length, moved_bytes: moved, seconds: started.elapsed().as_secs_f64(), local: ctx.local, device: ctx.device.clone() },
        )
    };
    if length > limit {
        note(false, 0);
        refuse(request, 413);
        return false;
    }
    // The page says how big the file is; a browser that drops the contents is caught here.
    if length == 0 || length != size {
        note(false, 0);
        refuse(request, 400);
        return false;
    }
    if fs::create_dir_all(folder).is_err() {
        note(false, 0);
        refuse(request, 500);
        return false;
    }
    let partial = folder.join(format!("{PARTIAL}{}", crate::devices::random_hex(8)));
    let mut request = request;
    let mut arrived = 0u64;
    let copied = (|| -> std::io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        // Only the person who runs this may read what arrives, like what AirDrop saves.
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&partial)?;
        let body = request.as_reader();
        let mut buffer = vec![0u8; CHUNK];
        loop {
            let read = body.read(&mut buffer)?;
            if read == 0 {
                return Ok(());
            }
            file.write_all(&buffer[..read])?;
            arrived += read as u64;
        }
    })();
    // A broken-off upload can look finished, so the length decides.
    let kept = if copied.is_ok() && arrived == length { keep(folder, &partial, name).ok() } else { None };
    let _ = fs::remove_file(&partial);
    note(kept.is_some(), arrived);
    match kept {
        Some(name) => {
            let body = serde_json::json!({ "name": name }).to_string();
            let _ = request.respond(
                Response::from_string(body).with_status_code(StatusCode(201)).with_header(header("Content-Type", "application/json")).with_header(header("Cache-Control", "no-store")),
            );
            true
        }
        None => {
            let status = if copied.is_ok() { 400 } else { 500 };
            let _ = request.respond(Response::empty(StatusCode(status)).with_header(header("Cache-Control", "no-store")));
            false
        }
    }
}

#[cfg(unix)]
fn same_file(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
fn same_file(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    b.is_file() && a.len() == b.len() && a.modified().ok() == b.modified().ok()
}

/// A reader that counts what has been read through it.
struct Counting<R> {
    inner: R,
    count: Arc<AtomicU64>,
}

impl<R: Read> Read for Counting<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let read = self.inner.read(buffer)?;
        self.count.fetch_add(read as u64, Ordering::Relaxed);
        Ok(read)
    }
}

/// Sends a file to be saved, never shown: an uploaded web page must not run as part of this site.
pub fn download(folder: &Path, stats_folder: &Path, name: &str, ctx: &Ctx, request: Request) {
    let path = folder.join(name);
    let found = if name == safe_name(name) { fs::symlink_metadata(&path).ok().filter(|m| m.is_file()) } else { None };
    // The very file that was checked: not a link put in its place in between.
    let opened = found.as_ref().and_then(|found| File::open(&path).ok().filter(|file| file.metadata().is_ok_and(|now| same_file(found, &now))));
    let (Some(found), Some(file)) = (found, opened) else {
        let _ = request.respond(Response::empty(StatusCode(404)).with_header(header("Cache-Control", "no-store")));
        return;
    };
    let started = Instant::now();
    let sent = Arc::new(AtomicU64::new(0));
    let response = Response::new(
        StatusCode(200),
        vec![
            header("Content-Type", "application/octet-stream"),
            header("Content-Disposition", &format!("attachment; filename*=UTF-8''{}", encode_component(name))),
            header("X-Content-Type-Options", "nosniff"),
            header("Cache-Control", "no-store"),
        ],
        Counting { inner: file, count: sent.clone() },
        Some(found.len() as usize),
        None,
    );
    let finished = request.respond(response).is_ok();
    let moved = sent.load(Ordering::Relaxed);
    stats::record(
        stats_folder,
        &Transfer { direction: "download", ok: finished && moved == found.len(), file_kind: file_kind(name), file_bytes: found.len(), moved_bytes: moved, seconds: started.elapsed().as_secs_f64(), local: ctx.local, device: ctx.device.clone() },
    );
}

