//! The Wi-Fi shelf of Bitstream. The server that serves the pages starts this and passes the
//! requests under /api/wifi/ on to it, so that the files move through here: streamed to and from
//! disk by a thread to each request, so that several can go at the same time.

mod devices;
mod files;
mod names;
mod nodes;
mod stats;
mod web;

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub struct App {
    pub key: String,
    pub secret: String,
    pub shared: PathBuf,
    pub stats: PathBuf,
    pub limit: u64,
    pub devices: Mutex<devices::Devices>,
    pub nodes: nodes::Nodes,
}

/// More requests than this at once are turned away, not queued.
const MAX_AT_ONCE: usize = 64;

fn main() {
    let (mut shared, mut stats, mut name, mut public_port, mut limit) = (PathBuf::from("shared"), PathBuf::new(), String::from("This computer"), 0u16, 2u64 * 1024 * 1024 * 1024);
    let mut trust: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        let value = args.next().unwrap_or_default();
        match flag.as_str() {
            "--shared" => shared = value.into(),
            "--stats" => stats = value.into(),
            "--trust" => trust = Some(value.into()),
            "--name" => name = value.chars().take(40).collect(),
            "--public-port" => public_port = value.parse().unwrap_or(0),
            "--limit" => limit = value.parse().unwrap_or(limit),
            _ => {}
        }
    }
    // The secrets come in the environment, where other programs cannot list them.
    let secret = std::env::var("BITSTREAM_SECRET").unwrap_or_default();
    let key = std::env::var("BITSTREAM_KEY").unwrap_or_default();
    if secret.len() < 16 || key.len() < 16 {
        eprintln!("BITSTREAM_SECRET and BITSTREAM_KEY must be set, to at least 16 characters each");
        std::process::exit(2);
    }

    // What arrives, and the figures, are for the person who runs this alone.
    for folder in [&shared, &stats].into_iter().filter(|f| !f.as_os_str().is_empty()) {
        let _ = std::fs::create_dir_all(folder);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700));
        }
    }

    let started = Instant::now();
    let clock: Arc<dyn Fn() -> u64 + Send + Sync> = Arc::new(move || started.elapsed().as_millis() as u64);
    let app = Arc::new(App {
        key,
        secret,
        shared,
        stats,
        limit,
        devices: Mutex::new(match trust {
            Some(file) => devices::Devices::new(clock).with_trust(file),
            None => devices::Devices::new(clock),
        }),
        nodes: nodes::Nodes::start(devices::random_hex(8), name, public_port),
    });

    // When the server in front stops, so does this: its end of this pipe closes.
    std::thread::spawn(|| {
        let mut sink = [0u8; 64];
        while std::io::stdin().read(&mut sink).map_or(false, |n| n > 0) {}
        std::process::exit(0);
    });

    // Only this computer may reach it: the server in front is what other devices talk to.
    let server = tiny_http::Server::http("127.0.0.1:0").expect("could not listen");
    let port = server.server_addr().to_ip().map_or(0, |a| a.port());
    println!("LISTENING {port}");
    let _ = std::io::stdout().flush();

    let busy = Arc::new(AtomicUsize::new(0));
    for request in server.incoming_requests() {
        if busy.load(Ordering::SeqCst) >= MAX_AT_ONCE {
            let _ = request.respond(tiny_http::Response::empty(503));
            continue;
        }
        busy.fetch_add(1, Ordering::SeqCst);
        let (app, busy) = (app.clone(), busy.clone());
        std::thread::spawn(move || {
            web::handle(&app, request);
            busy.fetch_sub(1, Ordering::SeqCst);
        });
    }
}
