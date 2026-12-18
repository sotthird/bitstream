# Security

Report a problem privately through GitHub: **Security → Report a vulnerability** on the
repository, not as a public issue.

## What a release does

It serves web pages and a file shelf to your local network over HTTPS, as your user. Another
device can read or add files only after you accept it. It does not contact the internet.

## AirDrop

The AirDrop receiver (`airdrop/`) is **not in the releases**. It runs as root, takes over the
Wi-Fi card, accepts connections from anyone nearby and has not had an independent security
review. Install it from source only on a computer of your own, and only if you accept that.
