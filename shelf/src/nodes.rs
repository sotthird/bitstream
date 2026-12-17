//! Computers running Bitstream tell each other that they are there, so that a page can list
//! them. Each announces itself to the local network a few seconds apart; a web page cannot do
//! this itself, so the program on each computer does, and answers the page's question.

use serde::Serialize;
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 77, 77);
const PORT: u16 = 47777;
const EVERY: Duration = Duration::from_secs(2);
/// A computer that has not been heard from for this long is no longer listed.
const GONE: Duration = Duration::from_secs(7);
const MAX_NODES: usize = 32;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Node {
    pub id: String,
    pub name: String,
    pub address: String,
    pub port: u16,
}

/// The announcement, or None when the message is not from Bitstream or is not well formed.
pub fn parse_announcement(message: &[u8], address: &str) -> Option<Node> {
    if message.len() > 300 {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(message).ok()?;
    if value.get("app")?.as_str()? != "bitstream" {
        return None;
    }
    let id = value.get("id")?.as_str()?;
    if id.len() != 16 || !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let port = u16::try_from(value.get("port")?.as_u64()?).ok().filter(|p| *p > 0)?;
    let name: String = value.get("name")?.as_str()?.chars().filter(|c| !c.is_control()).take(40).collect();
    Some(Node { id: id.into(), name: if name.is_empty() { "Computer".into() } else { name }, address: address.into(), port })
}

#[derive(Clone)]
pub struct Nodes {
    seen: Arc<Mutex<HashMap<String, (Node, Instant)>>>,
    pub id: String,
    pub name: String,
}

impl Nodes {
    /// Starts announcing and listening. `port` is the one the pages are served on.
    pub fn start(id: String, name: String, port: u16) -> Nodes {
        let nodes = Nodes { seen: Arc::default(), id, name };
        let started = nodes.clone();
        // Without a network that allows it, there is simply nobody else to list.
        std::thread::spawn(move || {
            let _ = started.run(port);
        });
        nodes
    }

    fn run(&self, port: u16) -> std::io::Result<()> {
        let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
        socket.set_reuse_address(true)?;
        #[cfg(unix)]
        socket.set_reuse_port(true)?;
        socket.bind(&SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, PORT)).into())?;
        socket.join_multicast_v4(&GROUP, &Ipv4Addr::UNSPECIFIED)?;
        socket.set_multicast_ttl_v4(1)?;
        socket.set_multicast_loop_v4(true)?;
        let socket: UdpSocket = socket.into();
        socket.set_read_timeout(Some(Duration::from_millis(500)))?;
        let message = serde_json::json!({ "app": "bitstream", "id": self.id, "name": self.name, "port": port }).to_string();
        let mut announced = Instant::now() - EVERY;
        let mut buffer = [0u8; 512];
        loop {
            if announced.elapsed() >= EVERY {
                let _ = socket.send_to(message.as_bytes(), (GROUP, PORT));
                announced = Instant::now();
            }
            if let Ok((length, from)) = socket.recv_from(&mut buffer) {
                if let Some(node) = parse_announcement(&buffer[..length], &from.ip().to_string()) {
                    let mut seen = self.seen.lock().unwrap();
                    if node.id != self.id && (seen.len() < MAX_NODES || seen.contains_key(&node.id)) {
                        seen.insert(node.id.clone(), (node, Instant::now()));
                    }
                }
            }
        }
    }

    /// The other computers heard from lately.
    pub fn others(&self) -> Vec<Node> {
        let mut nodes: Vec<Node> = self.seen.lock().unwrap().values().filter(|(_, at)| at.elapsed() < GONE).map(|(node, _)| node.clone()).collect();
        nodes.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
        nodes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_announcement_from_bitstream_and_nothing_else() {
        let good = |extra: &str| format!(r#"{{"app":"bitstream","id":"ab12cd34ef56ab12","name":"Studio Mac","port":4173{extra}}}"#);
        assert_eq!(
            parse_announcement(good("").as_bytes(), "192.168.1.9"),
            Some(Node { id: "ab12cd34ef56ab12".into(), name: "Studio Mac".into(), address: "192.168.1.9".into(), port: 4173 })
        );
        assert_eq!(parse_announcement(good("").replace("bitstream", "other").as_bytes(), "x"), None);
        assert_eq!(parse_announcement(good("").replace("4173", "70000").as_bytes(), "x"), None);
        assert_eq!(parse_announcement(good("").replace("ab12cd34ef56ab12", "short").as_bytes(), "x"), None);
        assert_eq!(parse_announcement(b"not json", "x"), None);
        assert_eq!(parse_announcement(&[b'a'; 400], "x"), None);
    }
}
