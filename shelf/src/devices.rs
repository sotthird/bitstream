//! Who may use the shelf from another device, and what they have been allowed.
//!
//! A device asks to connect and the person at this computer says yes or no. A yes gives it a
//! token that it keeps (so a refresh does not lose it) until the program stops. Sending is
//! asked about each time: a device offers its files, and each is accepted or declined here.
//! Everything is held in memory, except the devices the person chose to trust: for those a
//! hash of the token is written to a file, so they stay connected after a restart.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// An unanswered request is dropped after this long, in milliseconds.
const WAIT: u64 = 2 * 60_000;
/// A device that was turned down must wait this long before asking again.
const COOLING: u64 = 30_000;
const MAX_WAITING: usize = 8;
const MAX_FILES: usize = 100;
/// Requests waiting from one address: one device on the network must not
/// take every place and keep the others out.
const MAX_WAITING_PER_ADDRESS: usize = 2;
const MAX_TRUSTED: usize = 32;

/// A device that stays connected across restarts. Only a hash of its token is kept.
#[derive(Clone, Serialize, Deserialize)]
struct Trusted {
    id: String,
    name: String,
    address: String,
    hash: String,
    /// Its files are taken without asking.
    always: bool,
}

/// What the person at this computer is shown about a trusted device.
#[derive(Serialize, Debug, PartialEq)]
pub struct TrustedDevice {
    pub id: String,
    pub name: String,
    pub always: bool,
}

fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn load(path: &Path) -> Vec<Trusted> {
    std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Pending,
    Approved,
    Declined,
}

struct Device {
    id: String,
    name: String,
    address: String,
    state: State,
    token: String,
    since: u64,
}

#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct OfferFile {
    pub name: String,
    pub size: u64,
}

#[derive(Clone, Copy, PartialEq)]
enum Taken {
    Free,
    Busy,
    Done,
}

struct Offer {
    id: String,
    device: String,
    files: Vec<OfferFile>,
    state: State,
    since: u64,
    taken: Vec<Taken>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct AskedConnect {
    pub id: String,
    pub name: String,
    pub address: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct AskedOffer {
    pub id: String,
    pub name: String,
    pub address: String,
    pub files: Vec<OfferFile>,
}

/// What the person at this computer is asked about.
#[derive(Serialize, Debug, PartialEq)]
pub struct Waiting {
    pub connects: Vec<AskedConnect>,
    pub offers: Vec<AskedOffer>,
}

/// One file of an accepted offer, taken for an upload.
pub struct Claim {
    offer: String,
    index: usize,
}

pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Names come from the other device: keep them short and free of control characters.
pub fn clean_name(name: &str) -> String {
    let kept: String = name.chars().filter(|c| !c.is_control()).collect();
    let name: String = kept.trim().chars().take(40).collect();
    if name.is_empty() { "Device".into() } else { name }
}

/// Compared in the same time whatever the contents, so that the time gives nothing away.
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

pub fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    getrandom::getrandom(&mut buffer).expect("the system has no random numbers");
    buffer.iter().map(|b| format!("{b:02x}")).collect()
}

pub struct Devices {
    devices: Vec<Device>,
    offers: Vec<Offer>,
    trusted: Vec<Trusted>,
    /// Where the trusted devices are written; None keeps them in memory.
    file: Option<PathBuf>,
    clock: Arc<dyn Fn() -> u64 + Send + Sync>,
}

pub struct Known {
    pub id: String,
    pub name: String,
    pub address: String,
}

impl Devices {
    pub fn new(clock: Arc<dyn Fn() -> u64 + Send + Sync>) -> Self {
        Devices { devices: Vec::new(), offers: Vec::new(), trusted: Vec::new(), file: None, clock }
    }

    /// Reads the trusted devices from this file, and writes changes to them there.
    pub fn with_trust(mut self, file: PathBuf) -> Self {
        self.trusted = load(&file);
        self.file = Some(file);
        self
    }

    fn save(&self) {
        let Some(path) = &self.file else { return };
        let write = || -> std::io::Result<()> {
            use std::io::Write;
            if let Some(folder) = path.parent() {
                std::fs::create_dir_all(folder)?;
            }
            let partial = path.with_extension("part");
            let _ = std::fs::remove_file(&partial);
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            options.open(&partial)?.write_all(&serde_json::to_vec(&self.trusted)?)?;
            std::fs::rename(&partial, path)
        };
        if let Err(error) = write() {
            eprintln!("Could not save the trusted devices: {error}");
        }
    }

    /// Keeps a device that has just been accepted. False if it is not one.
    pub fn trust(&mut self, id: &str, always: bool) -> bool {
        let Some(device) = self.devices.iter().find(|d| d.id == id && d.state == State::Approved) else { return false };
        let kept = Trusted { id: device.id.clone(), name: device.name.clone(), address: device.address.clone(), hash: hash(&device.token), always };
        self.trusted.retain(|t| t.id != id);
        if self.trusted.len() >= MAX_TRUSTED {
            self.trusted.remove(0);
        }
        self.trusted.push(kept);
        self.save();
        true
    }

    pub fn trusted(&self) -> Vec<TrustedDevice> {
        self.trusted.iter().map(|t| TrustedDevice { id: t.id.clone(), name: t.name.clone(), always: t.always }).collect()
    }

    /// Forgets a device altogether: it has to ask to connect again.
    pub fn revoke(&mut self, id: &str) -> bool {
        let before = self.trusted.len();
        self.trusted.retain(|t| t.id != id);
        if self.trusted.len() == before {
            return false;
        }
        self.devices.retain(|d| d.id != id);
        self.offers.retain(|o| o.device != id);
        self.save();
        true
    }

    fn now(&self) -> u64 {
        (self.clock)()
    }

    fn tidy(&mut self) {
        let old = self.now().saturating_sub(WAIT);
        self.devices.retain(|d| d.state != State::Pending || d.since >= old);
        self.offers.retain(|o| o.state != State::Pending || o.since >= old);
    }

    /// A device asks to connect. None when too many are already waiting.
    pub fn connect(&mut self, id: &str, name: &str, address: &str) -> Option<State> {
        self.tidy();
        let now = self.now();
        if let Some(known) = self.devices.iter_mut().find(|d| d.id == id) {
            match known.state {
                // An accepted device that asks again, after a refresh, is simply let back in.
                State::Approved => return Some(State::Approved),
                State::Declined if now - known.since < COOLING => return Some(State::Declined),
                State::Pending => {
                    known.name = clean_name(name);
                    return Some(State::Pending);
                }
                State::Declined => {
                    known.state = State::Pending;
                    known.name = clean_name(name);
                    known.address = address.to_string();
                    known.since = now;
                    return Some(State::Pending);
                }
            }
        }
        if self.devices.iter().filter(|d| d.state == State::Pending).count() >= MAX_WAITING
            || self.devices.iter().filter(|d| d.state == State::Pending && d.address == address).count() >= MAX_WAITING_PER_ADDRESS
        {
            return None;
        }
        self.devices.push(Device { id: id.into(), name: clean_name(name), address: address.into(), state: State::Pending, token: random_hex(24), since: now });
        Some(State::Pending)
    }

    /// Where a device's request stands, with its token once it has been accepted.
    pub fn status(&mut self, id: &str) -> Option<(State, Option<String>)> {
        self.tidy();
        let device = self.devices.iter().find(|d| d.id == id)?;
        Some((device.state, (device.state == State::Approved).then(|| device.token.clone())))
    }

    /// The device that holds this token, if it is still accepted.
    pub fn by_token(&self, token: &str) -> Option<Known> {
        if token.is_empty() {
            return None;
        }
        self.devices
            .iter()
            .find(|d| d.state == State::Approved && same(token, &d.token))
            .map(|d| Known { id: d.id.clone(), name: d.name.clone(), address: d.address.clone() })
            .or_else(|| {
                let given = hash(token);
                self.trusted.iter().find(|t| same(&given, &t.hash)).map(|t| Known { id: t.id.clone(), name: t.name.clone(), address: t.address.clone() })
            })
    }

    /// A connected device offers files. Returns the offer's number, or None when not allowed.
    pub fn offer(&mut self, token: &str, files: Vec<OfferFile>) -> Option<String> {
        self.tidy();
        let device = self.by_token(token)?;
        if files.is_empty() || files.len() > MAX_FILES || files.iter().any(|f| f.name.is_empty() || f.name.encode_utf16().count() > 255 || f.size == 0) {
            return None;
        }
        let state = if self.trusted.iter().any(|t| t.id == device.id && t.always) { State::Approved } else { State::Pending };
        if state == State::Pending && self.offers.iter().filter(|o| o.state == State::Pending).count() >= MAX_WAITING {
            return None;
        }
        let id = random_hex(12);
        let taken = vec![Taken::Free; files.len()];
        self.offers.push(Offer { id: id.clone(), device: device.id, files, state, since: self.now(), taken });
        Some(id)
    }

    pub fn offer_state(&mut self, id: &str, token: &str) -> Option<State> {
        self.tidy();
        let device = self.by_token(token)?;
        self.offers.iter().find(|o| o.id == id && o.device == device.id).map(|o| o.state)
    }

    /// Everything the person at this computer has yet to answer.
    pub fn asks(&mut self) -> Waiting {
        self.tidy();
        let connects = self.devices.iter().filter(|d| d.state == State::Pending).map(|d| AskedConnect { id: d.id.clone(), name: d.name.clone(), address: d.address.clone() }).collect();
        let offers = self
            .offers
            .iter()
            .filter(|o| o.state == State::Pending)
            .map(|o| {
                let live = self.devices.iter().find(|d| d.id == o.device).map(|d| (d.name.clone(), d.address.clone()));
                let kept = || self.trusted.iter().find(|t| t.id == o.device).map(|t| (t.name.clone(), t.address.clone()));
                let (name, address) = live.or_else(kept).unwrap_or_else(|| ("Device".into(), String::new()));
                AskedOffer {
                    id: o.id.clone(),
                    name,
                    address,
                    files: o.files.clone(),
                }
            })
            .collect();
        Waiting { connects, offers }
    }

    pub fn answer(&mut self, kind: &str, id: &str, accept: bool) -> bool {
        let now = self.now();
        let state = if accept { State::Approved } else { State::Declined };
        match kind {
            "connect" => match self.devices.iter_mut().find(|d| d.id == id && d.state == State::Pending) {
                Some(d) => (d.state, d.since) = (state, now),
                None => return false,
            },
            "offer" => match self.offers.iter_mut().find(|o| o.id == id && o.state == State::Pending) {
                Some(o) => (o.state, o.since) = (state, now),
                None => return false,
            },
            _ => return false,
        }
        true
    }

    /// Takes one file of an accepted offer for an upload. `safe` gives a name its safe form.
    pub fn claim(&mut self, offer: &str, token: &str, name: &str, size: u64, safe: fn(&str) -> String) -> Option<Claim> {
        let device = self.by_token(token)?;
        let offer = self.offers.iter_mut().find(|o| o.id == offer && o.device == device.id && o.state == State::Approved)?;
        let index = offer.files.iter().enumerate().position(|(n, f)| offer.taken[n] == Taken::Free && f.size == size && safe(&f.name) == name)?;
        offer.taken[index] = Taken::Busy;
        Some(Claim { offer: offer.id.clone(), index })
    }

    /// Says how an upload that took a file went: a file that failed can be sent again.
    pub fn finish(&mut self, claim: &Claim, ok: bool) {
        if let Some(offer) = self.offers.iter_mut().find(|o| o.id == claim.offer) {
            offer.taken[claim.index] = if ok { Taken::Done } else { Taken::Free };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    fn safe(name: &str) -> String {
        name.to_string()
    }
    fn at(time: &Arc<AtomicU64>) -> Devices {
        let time = time.clone();
        Devices::new(Arc::new(move || time.load(Ordering::SeqCst)))
    }
    fn plain() -> Devices {
        at(&Arc::new(AtomicU64::new(0)))
    }
    fn file(name: &str, size: u64) -> OfferFile {
        OfferFile { name: name.into(), size }
    }
    fn let_in(devices: &mut Devices, id: &str) -> String {
        devices.connect(id, "iPhone", "192.168.1.5");
        devices.answer("connect", id, true);
        devices.status(id).unwrap().1.unwrap()
    }

    #[test]
    fn lets_a_device_in_only_once_it_is_accepted_and_keeps_it_in() {
        let mut devices = plain();
        assert_eq!(devices.connect(ID, "iPhone", "192.168.1.5"), Some(State::Pending));
        assert_eq!(devices.status(ID), Some((State::Pending, None)));
        assert_eq!(devices.asks().connects, vec![AskedConnect { id: ID.into(), name: "iPhone".into(), address: "192.168.1.5".into() }]);
        assert!(devices.answer("connect", ID, true));
        let token = devices.status(ID).unwrap().1.unwrap();
        assert_eq!(token.len(), 48);
        assert_eq!(devices.by_token(&token).unwrap().name, "iPhone");
        // After a refresh it asks again and is still in.
        assert_eq!(devices.connect(ID, "iPhone", "x"), Some(State::Approved));
        assert!(devices.asks().connects.is_empty());
        assert!(devices.by_token("nope").is_none());
        assert!(devices.by_token("").is_none());
    }

    #[test]
    fn keeps_a_declined_device_out_for_a_while() {
        let time = Arc::new(AtomicU64::new(0));
        let mut devices = at(&time);
        devices.connect(ID, "iPhone", "x");
        devices.answer("connect", ID, false);
        assert_eq!(devices.status(ID), Some((State::Declined, None)));
        assert_eq!(devices.connect(ID, "iPhone", "x"), Some(State::Declined));
        time.store(31_000, Ordering::SeqCst);
        assert_eq!(devices.connect(ID, "iPhone", "x"), Some(State::Pending));
    }

    #[test]
    fn forgets_requests_nobody_answered_and_limits_how_many_wait() {
        let time = Arc::new(AtomicU64::new(0));
        let mut devices = at(&time);
        for n in 0..8 {
            assert_eq!(devices.connect(&format!("{n:032x}"), "d", &format!("10.0.0.{n}")), Some(State::Pending));
        }
        assert_eq!(devices.connect(&"f".repeat(32), "d", "x"), None);
        time.store(121_000, Ordering::SeqCst);
        assert!(devices.asks().connects.is_empty());
        assert_eq!(devices.connect(&"f".repeat(32), "d", "x"), Some(State::Pending));
    }

    #[test]
    fn keeps_one_address_from_taking_every_place() {
        let mut devices = plain();
        assert_eq!(devices.connect(&"1".repeat(32), "d", "10.0.0.9"), Some(State::Pending));
        assert_eq!(devices.connect(&"2".repeat(32), "d", "10.0.0.9"), Some(State::Pending));
        assert_eq!(devices.connect(&"3".repeat(32), "d", "10.0.0.9"), None);
        // Asking again is not a new place, and another device still gets one.
        assert_eq!(devices.connect(&"1".repeat(32), "d", "10.0.0.9"), Some(State::Pending));
        assert_eq!(devices.connect(&"4".repeat(32), "d", "10.0.0.10"), Some(State::Pending));
    }

    #[test]
    fn takes_offers_only_from_accepted_devices_and_each_file_only_once_once_accepted() {
        let mut devices = plain();
        devices.connect(ID, "iPhone", "x");
        assert!(devices.offer("nope", vec![file("a.jpg", 3)]).is_none());
        let token = let_in(&mut devices, ID);
        assert!(devices.offer(&token, vec![]).is_none());
        assert!(devices.offer(&token, vec![file("a.jpg", 0)]).is_none());
        let offer = devices.offer(&token, vec![file("a.jpg", 3), file("b.jpg", 4)]).unwrap();
        let asks = devices.asks();
        assert_eq!(asks.offers[0].name, "iPhone");
        assert_eq!(asks.offers[0].files, vec![file("a.jpg", 3), file("b.jpg", 4)]);
        // Not yet answered: nothing may be sent.
        assert_eq!(devices.offer_state(&offer, &token), Some(State::Pending));
        assert!(devices.claim(&offer, &token, "a.jpg", 3, safe).is_none());
        devices.answer("offer", &offer, true);
        assert!(devices.claim(&offer, &token, "c.jpg", 3, safe).is_none());
        assert!(devices.claim(&offer, &token, "a.jpg", 99, safe).is_none());
        let first = devices.claim(&offer, &token, "a.jpg", 3, safe).unwrap();
        // Busy: the same file cannot go twice at once, but can again if it failed.
        assert!(devices.claim(&offer, &token, "a.jpg", 3, safe).is_none());
        devices.finish(&first, false);
        let again = devices.claim(&offer, &token, "a.jpg", 3, safe).unwrap();
        devices.finish(&again, true);
        assert!(devices.claim(&offer, &token, "a.jpg", 3, safe).is_none());
        assert!(devices.claim(&offer, &token, "b.jpg", 4, safe).is_some());
    }

    #[test]
    fn does_not_let_one_device_use_anothers_offer() {
        let mut devices = plain();
        let other = "b".repeat(32);
        let one = let_in(&mut devices, ID);
        let two = let_in(&mut devices, &other);
        let offer = devices.offer(&one, vec![file("a", 1)]).unwrap();
        devices.answer("offer", &offer, true);
        assert!(devices.claim(&offer, &two, "a", 1, safe).is_none());
        assert_eq!(devices.offer_state(&offer, &two), None);
    }

    #[test]
    fn cleans_names_and_checks_ids() {
        assert_eq!(clean_name("  Phone\u{0} ABC  "), "Phone ABC");
        assert_eq!(clean_name(""), "Device");
        assert_eq!(clean_name(&"x".repeat(100)).len(), 40);
        assert!(valid_id(ID));
        assert!(!valid_id("short"));
        assert!(!valid_id(&"G".repeat(32)));
        assert!(same("abc", "abc") && !same("abc", "abd") && !same("abc", "ab"));
    }

    #[test]
    fn keeps_a_trusted_device_across_restarts_until_it_is_revoked() {
        let file = std::env::temp_dir().join(format!("bitstream-trust-{}.json", random_hex(8)));
        let mut devices = plain().with_trust(file.clone());
        let token = let_in(&mut devices, ID);
        assert!(!devices.trust(&"b".repeat(32), false));
        assert!(devices.trust(ID, false));
        assert!(!std::fs::read_to_string(&file).unwrap().contains(&token));

        let mut after = plain().with_trust(file.clone());
        assert_eq!(after.by_token(&token).unwrap().name, "iPhone");
        // Trusted to connect only: its files are still asked about.
        let offer = after.offer(&token, vec![OfferFile { name: "a".into(), size: 1 }]).unwrap();
        assert_eq!(after.offer_state(&offer, &token), Some(State::Pending));
        assert_eq!(after.asks().offers[0].name, "iPhone");
        // Knowing its number is not enough to get in.
        assert_eq!(after.connect(ID, "iPhone", "x"), Some(State::Pending));
        assert_eq!(after.status(ID), Some((State::Pending, None)));

        assert!(after.revoke(ID));
        assert!(after.by_token(&token).is_none());
        assert!(plain().with_trust(file.clone()).by_token(&token).is_none());
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn takes_files_without_asking_only_when_told_to() {
        let mut devices = plain();
        let token = let_in(&mut devices, ID);
        devices.trust(ID, true);
        let offer = devices.offer(&token, vec![file("a", 1)]).unwrap();
        assert_eq!(devices.offer_state(&offer, &token), Some(State::Approved));
        assert!(devices.asks().offers.is_empty());
    }
}
