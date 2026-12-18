<p align="center">
  <img src="docs/orb.svg" alt="The Bitstream orb, a ball of ASCII characters" width="160">
</p>

<h1 align="center">Bitstream</h1>

<p align="center">
  <b>Move files between your computer and your phone, with no cloud.</b><br>
  Over QR codes, Wi-Fi or AirDrop.
</p>

<p align="center">
  <img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-2430d9?style=flat-square">
  <img alt="Core: Rust and wasm" src="https://img.shields.io/badge/core-Rust%20%2B%20wasm-ffd60a?style=flat-square&labelColor=0a0d4a">
  <img alt="TypeScript" src="https://img.shields.io/badge/ui-TypeScript-2430d9?style=flat-square">
  <img alt="Node 22" src="https://img.shields.io/badge/node-22-0a0d4a?style=flat-square">
</p>

<p align="center">
  <img src="docs/demo.gif" alt="Two QR codes side by side, changing in turn" width="552">
</p>

<p align="center">
  <sub>The QR route, slowed down. The codes carry a real text file: open the Receive page on a phone and point it at this.</sub>
</p>

## Highlights

| | |
|---|---|
| **Three ways to send** | QR codes by camera, Wi-Fi both ways, or AirDrop to a Linux computer |
| **No cloud** | Files go straight between your devices, never through a server or the internet |
| **Works offline** | QR transfer needs no network once the phone has loaded the page |
| **Nothing to install on the phone** | It runs in Safari |
| **Asks first** | On Wi-Fi, the computer approves each device and each file |
| **Finds other computers** | Bitstreams on your network are listed, no addresses to type |
| **Fast with many files** | The phone sends three at once, written straight to disk by a Rust server |
| **Verified** | Every file is checked against its SHA-256 fingerprint before it can be saved |
| **Smaller images** | PNGs and photos are shrunk when it helps; keep originals with one setting |
| **Text and links too** | Paste text, and the phone gets copy and open buttons |

|  | **QR codes** | **Wi-Fi** | **AirDrop** |
|---|---|---|---|
| Direction | Computer → phone | Both ways | Phone → computer |
| Network | Not needed | Same network | Not needed |
| Speed | About 80 KB/s | Network speed | AirDrop speed |
| Platform | iOS Safari | iPhone | Linux, experimental |

## Install

For Linux (x86_64) and an iPhone. Nothing is installed on the phone.

```bash
curl -fsSL https://github.com/sotthird/bitstream/releases/latest/download/install.sh | sh
```

Then start **Bitstream** from your applications, or run `bitstream`. Your browser opens, and the
terminal shows a code: scan it with the iPhone's camera. Both need to be on the same Wi-Fi.

- The first time, Safari and your browser warn about the certificate, because your computer made
  it itself. Choose **Show Details**, then **visit this website** (to stop this, see below).
- Files arrive in `~/Downloads/Bitstream`.
- `bitstream update` installs a newer release. `bitstream uninstall` removes it and keeps your files.
- You need `openssl` and `curl`, which almost every Linux already has.

**If the phone cannot open the page**, your firewall is probably blocking it. With `ufw`:

```bash
sudo ufw allow 4173/tcp    # the pages
sudo ufw allow 47777/udp   # optional: finding other computers running Bitstream
```

Some guest and office networks stop devices from reaching each other; try another network.

While the repository is private, the command above does not work. Download with the GitHub CLI:

```bash
gh release download --repo sotthird/bitstream
BITSTREAM_ARCHIVE="$PWD/bitstream-linux-x64.tar.gz" sh install.sh
```

**Supported:** Linux x86_64 with an iPhone (Safari). Android, Windows and macOS are not supported.

## Run from source

You need Node.js 22, Rust (`cargo`) and an iPhone with Safari.

```bash
npm install
npm run phone
```

This builds the Wi-Fi shelf and the site, then serves it over HTTPS, which iOS requires for the
camera. The first run takes a minute to fetch crates.

**By QR code**

1. On the computer, open the `Local:` address from the terminal and select **Send**.
2. Scan the code with the iPhone's Camera app. Both devices need the same Wi-Fi for this. The
   terminal also shows a code that opens Bitstream on the phone.
3. On the phone, tap **Start camera** and hold it in landscape.
4. On the computer, choose a file, or paste text and select **Send text**, then **Start sending**.
5. When it finishes, tap **Save file** on the phone. Text shows with **Copy to clipboard**.

> [!NOTE]
> The certificate is self-signed, so Safari warns once. Select **Show Details**, then
> **visit this website**.

**By Wi-Fi**

1. On the computer, open the Wi-Fi page. Scan its code, or open the page on the iPhone and pick
   the computer from the list of Bitstreams on the network.
2. Select **Connect**. The computer asks you to accept. The phone stays connected through
   refreshes until `npm run phone` restarts.
3. When the phone sends files, the computer names the device and files and waits for **Accept**.

When accepting a device, you can **trust** it, so that it stays connected after a restart, and
separately let it **send files without asking**. Leave that off unless the phone is only yours:
whoever holds it can then put files on your computer. **Trusted devices** lists them, each with
**Remove**. Only a hash of each token is stored, in `~/.config/bitstream/trusted.json`.

On the computer you can also delete shared files and open their folder. To keep them elsewhere,
start with `BITSTREAM_SHARED=~/Downloads/Bitstream npm run phone`, and give AirDrop the same
folder with `sudo BITSTREAM_SHARED=/full/path airdrop/install.sh`.

The phone sends up to three files at once. Computers find each other by multicast on UDP port
47777; if your network blocks it, only the computer you opened is listed.

## Ending the certificate warning (optional)

```bash
bitstream cert      # from a source checkout: npm run cert
```

This makes a certificate authority on your computer and prints how to trust it on the iPhone.
It can only vouch for `localhost`, `.local` names and private network addresses, so its key
cannot be used to impersonate a web site. Still keep `~/.config/bitstream/ca/ca.key` private:
whoever has it could pose as a device on your network to that phone. Undo with
`npm run cert -- remove`, and remove the profile from the iPhone.

## Privacy

Bitstream does not contact the internet or collect anything. Recording how long transfers take,
in a file on your own computer, is off unless you start with `BITSTREAM_STATS=1`.

## Image and file handling

- **Any file type**, byte for byte, unless a smaller image copy is sent.
- **Smaller PNGs** through [oxipng](https://github.com/shssoichiro/oxipng), sent if at least 5%
  smaller.
- **Smaller photos.** A JPEG is re-saved at quality 85 and sent if at least 30% smaller. Date,
  camera and location are kept; HDR data and a motion photo's video are not. To keep files
  exactly, turn on **Send the original image** in **Settings**.
- **Tolerant of missed frames.** A fountain code lets codes arrive in any order.
- **Brotli** compression, used only when it makes the file smaller.

## Performance

Measured on an iPhone in Safari, two codes of 2900 bytes, camera at 720p (the default is 1080p,
not yet measured):

| File size | Time |
|---|---|
| 1 MB | 13 seconds |
| 5 MB | Just over 1 minute |

That is about 80 KB/s. Screen, camera, lighting and a steady hand change the result.

## AirDrop (Linux, experimental)

Not part of the releases: it is built from source, and runs as root without an independent
security review (see [SECURITY.md](SECURITY.md)). AirDrop is a trademark of Apple Inc.
Bitstream is not affiliated with or endorsed by Apple, and uses a reverse-engineered protocol
that any iOS update may break.

The computer receives from an iPhone by AirDrop. Files go to `shared/` and appear on the Wi-Fi
page.

```bash
npm run build:airdrop      # needs Rust
sudo airdrop/install.sh    # once, and again after a rebuild or move
npm run phone
```

Open `/airdrop.html` on the computer and press and hold **Hold to start receiving**. On the
iPhone, set AirDrop to **Everyone**, share, and pick **Bitstream**. Press **Accept** within
35 seconds.

> [!WARNING]
> The computer **leaves Wi-Fi** for up to three minutes. If it does not come back, run
> `sudo bash airdrop/giveback.sh`. The service runs as root and has not been security reviewed.

Receiving only. Needs NetworkManager, systemd and a Wi-Fi card that can inject frames (tried on
an Intel AX201). Remove with `sudo airdrop/uninstall.sh`.

### From GNOME's top bar

On GNOME 50 you can also receive from the menu with Wi-Fi, sound and battery, without
`npm run phone` or a browser. After the install above:

```bash
gnome/install.sh   # without sudo, then log out and back in
```

Select **AirDrop** in the menu to start or stop. The computer leaves Wi-Fi for up to 3 minutes,
the time left shows in the top bar, and a notification asks you to **Accept** or **Decline**.
What you accept from that notification is moved to your Downloads folder. After an update, run
`gnome/install.sh` again and log out and back in. Remove it with `gnome/uninstall.sh`.


## Offline use

A network is needed only to load the Receive page. To drop that need:

1. Run `npm run build` and deploy `dist/` to a static HTTPS host.
2. Online, open the Receive page on the iPhone and choose **Share → Add to Home Screen**.
3. Open it once from the new icon, still online, so it caches itself.

The self-signed certificate from `npm run phone` does not work for this. Verified in Chromium,
not yet on iOS.

## Development

```bash
npm run dev                # dev server over HTTP, no phone camera
npm test                   # core tests, plus the Wi-Fi shelf if built
npm run test:shelf         # the shelf's own tests (cargo test)
npm run typecheck
npm run build              # site into dist/
npm run build:shelf        # Wi-Fi shelf (npm run phone does this)
npm run build:wasm         # Rust core; needs the wasm32-unknown-unknown target, clang and llvm
npm run package            # the release download, into build/
```

## License

[GPL-3.0-only](LICENSE). The AirDrop receiver comes from
[airdropd](https://github.com/alexfrih/airdropd) and the projects it builds on; see
[airdrop/NOTICE.md](airdrop/NOTICE.md).
