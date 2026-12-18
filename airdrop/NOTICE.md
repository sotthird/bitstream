# Where this code comes from

The code in this folder comes from [airdropd](https://github.com/alexfrih/airdropd), commit
`4b908ba`, licensed GPL-3.0-only. airdropd builds on
[opendrop-rs](https://github.com/ayourtch-llm/opendrop-rs), a Rust port of
[OWL](https://github.com/seemoo-lab/owl) and [OpenDrop](https://github.com/seemoo-lab/opendrop)
by SEEMOO Lab. The licence text is in [../LICENSE](../LICENSE).

## Changes made for Bitstream, 2026-12-17

- `crates/luftlift-rs/src/server.rs`: an incoming transfer can be accepted through files that
  Bitstream's AirDrop page reads and answers, instead of a desktop notification.
- `crates/filin-rs` was unchanged at first (see the security changes below). The tray application is left out, so `Cargo.toml` and
  `Cargo.lock` no longer list it.
- `airdropd.sh`: join errors are logged, joining the network is given longer, a failure prints
  diagnostics, a failed hand-back of the Wi-Fi card is no longer hidden, and per-user override
  files are no longer read.
- `giveback.sh`, `install.sh` and `uninstall.sh` are new.

## Security changes, 2026-12-18

- `crates/luftlift-rs/src/server.rs`: an `/Upload` is refused before its body is read unless the
  same sender's `/Ask` was accepted in the last five minutes; each answer allows one upload.
  `/Discover` and `/Ask` bodies are limited to 16 MiB, at most 32 connections are served at once,
  and a connection idle for two minutes is closed.
- `crates/luftlift-rs/src/dvzip.rs`: an upload may inflate to at most 1 GiB, so a small
  compressed body cannot take all memory.
- `crates/luftlift-rs/src/introspect.rs`: the loopback status API no longer allows any web page
  to read it (`Access-Control-Allow-Origin: *` is gone), refuses requests from browsers and
  non-local host names, and limits request size and wait.
- `crates/luftlift-rs/src/http.rs`: a 403 is sent with its reason.
- `crates/filin-rs/src/lib.rs`: the loopback status API refuses requests from browsers and
  non-local host names (DNS rebinding) and limits request size and wait; the peer table keeps at
  most 256 peers; a sync frame claiming more than a whole period no longer wraps the clock.
