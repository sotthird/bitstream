# Bitstream

Send a file from a computer screen to a phone through the camera, as a moving stream of QR
codes. Any file type works. The transfer itself uses no network: the file is never uploaded
anywhere, it goes from the screen to the camera.

On one iPhone (Safari) it reached about 80 KB/s: 1 MB in roughly 13 seconds, 5 MB in just
over a minute. Your speed depends on the screen, the camera, the light and how steady you
hold the phone.

## Requirements

- A computer with Node.js 22 and a modern browser
- An iPhone with Safari (the phone it was built for)

## Run it

    npm install
    npm run phone

This builds the site and serves it over HTTPS, which iOS requires for camera access.

1. On the computer, open the `Local:` address it prints and choose **Send**.
2. Scan the QR code on that page with the iPhone's Camera app (same Wi-Fi). It opens the
   Receive page.
3. On the phone, tap **Start camera** and hold it sideways.
4. On the computer, choose a file and press **Start sending**.
5. When it finishes, tap **Save file** on the phone.

The certificate is self-signed, so both browsers warn once. In Safari: **Show Details**, then
**visit this website**. If the phone cannot connect, check the computer's firewall. Restart
`npm run phone` after changing networks, since the address in the link code is fixed when the
site is built.

## Without Wi-Fi

Wi-Fi is only needed to load the Receive page. To use it with no network at all:

1. Run `npm run build` and put the contents of `dist/` on any static HTTPS host. The host
   gets the app, never your files.
2. With internet on, open the Receive page on the iPhone and choose **Share → Add to Home
   Screen**.
3. Open it once from the new icon while still online, so it can save itself.

The self-signed certificate from `npm run phone` cannot be used for this. Offline reloading
has been tested in Chromium, not yet on an iPhone.

## Tuning

| Setting | Where | Default |
|---|---|---|
| Codes per frame | Send | 2 |
| Data per code | Send | 2900 bytes |
| Frames per second (per code) | Send | 17 |
| Camera | Receive | 720p, 60 fps |

The defaults are the fastest measured so far, not the most forgiving. If the phone reads
little or nothing, use 2000 bytes, then fewer bytes, then 1 code. Change one setting at a
time and compare the KB/s on the phone.

The line under the status on the phone shows where codes are being lost:

| Figure | Meaning |
|---|---|
| Camera fps | What the camera really delivers, which may be less than asked |
| Frames skipped | High: the phone cannot scan fast enough |
| Codes caught | Low: the camera cannot read them cleanly. Try less data or a lower frame rate |
| Left / right | A large difference points to glare, angle or focus |
| Reads per code | Well above 1: there is room for a higher frame rate |

A full-screen code, high screen brightness and no reflections all help.

## How it works

1. **Package.** The file is compressed with Brotli if that makes it smaller, and tagged with
   its name, type and SHA-256 fingerprint. Photos, video and archives are usually compressed
   already, so they travel as they are.
2. **Fountain code.** The package is cut into blocks, in groups of up to 256. Each group first
   sends its blocks unchanged, then random XOR mixes of them. The receiver needs only slightly
   more packets than there are blocks, whichever ones it happens to catch, so a missed code
   does not mean waiting for it to come round again.
3. **Display.** Two QR codes are shown side by side and change in turn, so a camera frame
   caught mid-change still holds one clean code.
4. **Receive.** Several background workers scan camera frames in parallel. Once the file is
   rebuilt, its fingerprint is checked before you can save it.

## Limits

- 50 MB per file; designed for about 5 MB.
- No encryption: anyone who films the screen can read the file.
- No resume: closing the Receive page starts the transfer over.

## Develop

    npm run dev        # development server (plain HTTP, so no phone camera)
    npm test           # core logic, including real QR encode and decode
    npm run typecheck
    npm run build      # static site in dist/

| Path | Contents |
|---|---|
| `src/core/` | File package, fountain code, packet format, statistics |
| `src/ui/` | Send and Receive pages and their background workers |
| `test/` | Tests for `src/core/` |
| `index.html`, `send.html`, `receive.html` | The three pages |
| `vite.config.ts` | Build, offline support, phone mode |
