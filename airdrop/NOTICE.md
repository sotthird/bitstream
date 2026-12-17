# Where this code comes from

The code in this folder comes from [airdropd](https://github.com/alexfrih/airdropd), commit
`4b908ba`, licensed GPL-3.0-only. airdropd builds on
[opendrop-rs](https://github.com/ayourtch-llm/opendrop-rs), a Rust port of
[OWL](https://github.com/seemoo-lab/owl) and [OpenDrop](https://github.com/seemoo-lab/opendrop)
by SEEMOO Lab. The licence text is in [../LICENSE](../LICENSE).

## Changes made for Bitstream, 2026-12-17

- `crates/luftlift-rs/src/server.rs`: an incoming transfer can be accepted through files that
  Bitstream's AirDrop page reads and answers, instead of a desktop notification.
- `crates/filin-rs` is unchanged. The tray application is left out, so `Cargo.toml` and
  `Cargo.lock` no longer list it.
- `airdropd.sh`: join errors are logged, joining the network is given longer, a failure prints
  diagnostics, a failed hand-back of the Wi-Fi card is no longer hidden, and per-user override
  files are no longer read.
- `giveback.sh`, `install.sh` and `uninstall.sh` are new.
