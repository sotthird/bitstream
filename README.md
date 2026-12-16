# Bitstream

**Optical file transfer from a computer screen to a smartphone camera.**

Bitstream encodes a file as a continuous sequence of QR codes. A phone pointed at the screen
reconstructs the file and verifies its integrity. The transfer requires no cable, pairing or
network connection, and the file is never uploaded to a server.

<p align="center">
  <img src="docs/demo.gif" alt="Two QR codes side by side, changing in turn" width="552">
</p>

<p align="center"><em>
Demonstration, slowed to a few changes per second. The codes carry a real text file: open the
Receive page on a phone and point it at the animation to receive it.
</em></p>

## Contents

- [Features](#features)
- [Performance](#performance)
- [Getting started](#getting-started)
- [Offline use](#offline-use)
- [Configuration](#configuration)
- [Architecture](#architecture)
- [Limitations](#limitations)
- [Development](#development)

## Features

- **Any file type**, transferred byte for byte, except where a smaller image copy is sent.
- **Smaller PNGs.** A PNG is repacked with [oxipng](https://github.com/shssoichiro/oxipng),
  keeping its pixels and metadata, and the copy is sent if it is at least 5% smaller. A file that
  takes more than 20 seconds is sent as it is.
- **Smaller photos.** A JPEG is re-saved at quality 85 and full resolution, and the copy is sent
  if it is at least 30% smaller. Date, camera and location are kept. Extras stored inside the
  file, such as HDR brightness data or a motion photo's video, are not, and wide-gamut colours
  may shift. To keep files exactly, turn on **Send the original image** under **Settings**.
- **Text and links.** Paste into the Send page; the phone shows the text, with buttons to copy
  it or open the link.
- **Tolerant of missed frames.** A fountain code allows codes to be received in any order.
- **Integrity checked.** Each file is verified against its SHA-256 fingerprint before it can
  be saved.
- **Compression** with Brotli, applied only when it reduces the size.
- **Runs in the browser.** No installation is required on the phone.

## Performance

Measured on an iPhone using Safari, with two codes of 2900 bytes and the camera set to 720p (the default is now 1080p, which is
easier to aim; its speed has not been measured):

| File size | Approximate transfer time |
|---|---|
| 1 MB | 13 seconds |
| 5 MB | Just over 1 minute |

This corresponds to a throughput of about 80 KB/s. Results vary with the screen, camera,
lighting and stability of the phone. Compressible files transfer faster.

## Getting started

### Requirements

- A computer with Node.js 22 and a current web browser
- An iPhone with Safari

### Installation

    npm install
    npm run phone

The second command builds the site and serves it over HTTPS, which iOS requires for camera
access.

### Transferring a file

1. On the computer, open the `Local:` address shown in the terminal and select **Send**.
2. Scan the displayed QR code with the iPhone's Camera app to open the Receive page. Both
   devices must be on the same Wi-Fi network for this step.
3. On the phone, tap **Start camera** and hold the device in landscape orientation.
4. On the computer, choose a file, or paste text and select **Send text**. Then select
   **Start sending**.
5. When the transfer completes, tap **Save file** on the phone. For text, the
   phone shows it and offers **Copy to clipboard**.

### Troubleshooting

| Symptom | Resolution |
|---|---|
| Certificate warning | Expected, as the certificate is self-signed. In Safari, select **Show Details**, then **visit this website**. |
| The phone cannot connect | Check the computer's firewall and that both devices share a network. |
| The link code points to an old address | Restart `npm run phone`. The address is set when the site is built. |
| Codes are not being read | Reduce the data per code, or switch to one code per frame. |

## Transfer statistics

When your computer serves the site, every transfer adds a line to `stats/transfers.jsonl`:

- **QR codes** (`npm run phone` or `npm run dev`): the phone reports each file it finishes, with
  camera and reading measurements. A transfer that is abandoned part way is not recorded.
- **Wi-Fi** (`npm run phone`): the server records each upload and download, including failed
  ones, with size, duration, speed and device.

File names and contents are not recorded, only the type of file and its size. A hosted build
records nothing.

## Offline use

A network is needed only to load the Receive page. To remove that requirement:

1. Run `npm run build` and deploy the contents of `dist/` to a static HTTPS host. The host
   serves the application only and never receives your files.
2. While online, open the Receive page on the iPhone and choose **Share → Add to Home
   Screen**.
3. Open the application once from its new icon, still online, so that it can cache itself.

The self-signed certificate used by `npm run phone` is not sufficient for this. Offline
operation has been verified in Chromium but not yet on iOS.

## Configuration

By default the Send page chooses its settings from the size of the file after compression:

| Size to send | Codes | Data per code | Frames per second |
|---|---|---|---|
| Up to 900 B | 1, not changing | The whole file | None |
| Up to 20 KB | 1 | Up to 600 bytes | 6 |
| Up to 150 KB | 1 | Up to 1500 bytes | 10 |
| Larger | 2 | Up to 2900 bytes | 17 |

To set them by hand, open **Settings** and turn off **Choose from the file size**. Both pages
remember their settings in the browser.

| Setting | Page | Default when set by hand |
|---|---|---|
| Codes per frame | Send | 2 |
| Data per code | Send | 2900 bytes |
| Frames per second, per code | Send | 17 |
| Camera | Receive | 1080p |

The defaults favour speed. In poor conditions, 2000 bytes per code or fewer is more reliable.
Adjust one setting at a time and compare the throughput reported on the phone.

The Receive page also reports diagnostic figures under **Technical details**:

| Figure | Interpretation |
|---|---|
| Camera fps | The frame rate actually delivered, which may be lower than requested |
| Frames skipped | A high value indicates that scanning cannot keep up |
| Codes caught | A low value indicates unclear images: reduce the data per code or frame rate |
| Left and right | A large difference suggests glare, an angle or a focus problem |
| Reads per code | A value well above 1 indicates room for a higher frame rate |

## AirDrop (Linux, experimental)

The computer can receive from an iPhone by AirDrop. Files go to `shared/`, so they appear on
the AirDrop and Wi-Fi pages.

```bash
npm run build:airdrop      # needs Rust
sudo airdrop/install.sh    # once, and again after a rebuild or moving the folder
npm run phone
```

On the computer, open the AirDrop page at its localhost address (`/airdrop.html`) and press and hold **Hold to start receiving**. On the iPhone, set AirDrop to **Everyone**, share, and pick **Bitstream**. Then press
**Accept** on that page within 35 seconds.

- The computer **leaves Wi-Fi** for up to three minutes, then reconnects. If it does not:
  `sudo bash airdrop/giveback.sh`.
- Receiving only. It needs NetworkManager, systemd and a Wi-Fi card that can inject frames;
  tried on an Intel AX201.
- The service runs as root, and its code has not been security reviewed.
- Remove it with `sudo airdrop/uninstall.sh`.

## Architecture

1. **Packaging.** The file is compressed if beneficial and labelled with its name, type and
   SHA-256 fingerprint.
2. **Fountain coding.** The package is divided into blocks, in groups of up to 256. Each group
   first sends its blocks unchanged, then random XOR combinations of them. The receiver needs
   only slightly more packets than there are blocks, in any combination.
3. **Display.** Two QR codes are shown side by side and updated alternately, so that a frame
   captured during a change still contains one intact code.
4. **Reception.** Background workers scan camera frames in parallel, and take a second,
   slower look at frames where nothing was read. The rebuilt file is verified before it is
   offered for saving.
5. **Error correction.** Codes carrying up to 1500 bytes use stronger QR error correction,
   which repairs glare and small covered patches. A code cut off at the edge of the picture
   cannot be repaired; a later code replaces it.

## Limitations

- Maximum file size is 50 MB. The application is designed for files of about 5 MB.
- Transfers are not encrypted. Anyone able to record the screen can recover the file.
- If the camera stops, progress is kept until the Receive page is closed or reloaded.

## Development

| Command | Purpose |
|---|---|
| `npm run dev` | Development server over HTTP, without phone camera access |
| `npm test` | Core logic tests, including QR encoding and decoding |
| `npm run typecheck` | Static type checking |
| `npm run build` | Production build in `dist/` |
| `npm run build:wasm` | Rebuilds the Rust code; needs Rust with the `wasm32-unknown-unknown` target, and `clang` and `llvm` |

| Path | Contents |
|---|---|
| `src/core/` | Wrappers around the Rust core, settings and statistics |
| `rust/` | The core: packaging, compression, integrity check, packets, fountain code and QR encoding, compiled to `src/core/bitstream_core.wasm`; PNG optimisation is in `rust/png/`. Both `.wasm` files are checked in |
| `server/` | The Wi-Fi shelf and the AirDrop controls, run by the local server |
| `airdrop/` | The AirDrop receiver and its service; see [its notice](airdrop/NOTICE.md) |
| `src/ui/` | Send and Receive pages and their background workers |
| `test/` | Tests for `src/core/` |
| `index.html`, `send.html`, `receive.html`, `wifi.html`, `airdrop.html` | Application pages |
| `vite.config.ts` | Build, offline support and phone mode |

## License

Bitstream is licensed under [GPL-3.0-only](LICENSE). The AirDrop receiver comes from
[airdropd](https://github.com/alexfrih/airdropd) and the projects it builds on; see
[airdrop/NOTICE.md](airdrop/NOTICE.md).
