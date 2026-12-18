//! The routes under /api/wifi/. For this computer (with the key): GET key, GET requests, POST
//! answer, GET trusted, POST revoke?id=, POST delete?name=, POST open. For any device: GET nodes, POST and GET connect. For a connected device (with its
//! token): POST and GET offers. The shelf itself, GET files, POST files?name=&size=, GET
//! file?name=, takes the key, or a token (and, to send, an accepted offer).
//!
//! Requests come from the server that serves the pages, which says who really asked in
//! headers that only it can set, because only it knows the secret.

use crate::devices::{clean_name, same, valid_id, OfferFile};
use crate::files;
use crate::names::{decode_component, safe_name};
use crate::App;
use serde_json::{json, Value};
use std::io::Read;
use tiny_http::{Header, Request, Response, StatusCode};

/// What is known about whoever asked.
pub struct Ctx {
    /// True for this computer, asking by its own name.
    pub local: bool,
    pub device: String,
    pub address: String,
}

fn query_of(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            (decode_component(name), decode_component(value))
        })
        .collect()
}

fn header_of(request: &Request, name: &str) -> String {
    request.headers().iter().find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|h| h.value.as_str().to_string()).unwrap_or_default()
}

/// Asked from this computer by a local name, so a web site cannot pose as one (DNS rebinding).
fn is_local(remote: &str, host: &str) -> bool {
    if !["127.0.0.1", "::1", "::ffff:127.0.0.1"].contains(&remote) {
        return false;
    }
    let name = match host.strip_prefix('[') {
        Some(rest) => rest.split_once(']').map(|(inside, after)| (format!("[{inside}]"), after)),
        None => Some(match host.split_once(':') {
            Some((name, port)) => (name.to_string(), if port.is_empty() { "x" } else { &host[name.len()..] }),
            None => (host.to_string(), ""),
        }),
    };
    let Some((name, after)) = name else { return false };
    let port_ok = after.is_empty() || (after.starts_with(':') && after.len() > 1 && after[1..].bytes().all(|b| b.is_ascii_digit()));
    port_ok && ["localhost", "127.0.0.1", "[::1]"].contains(&name.as_str())
}

enum Reply {
    Json(u16, Value),
    Empty(u16),
}

fn send(request: Request, reply: Reply) {
    let response = match reply {
        Reply::Json(status, body) => Response::from_string(body.to_string()).with_status_code(StatusCode(status)).with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
        Reply::Empty(status) => Response::from_string("").with_status_code(StatusCode(status)),
    };
    let _ = request.respond(response.with_header(Header::from_bytes("Cache-Control", "no-store").unwrap()));
}

/// The JSON a page sent, or None if it is too big or is not JSON.
fn read_json(request: &mut Request) -> Option<Value> {
    let mut body = Vec::new();
    request.as_reader().take(8193).read_to_end(&mut body).ok()?;
    if body.len() > 8192 {
        return None;
    }
    serde_json::from_slice(&body).ok()
}

pub fn handle(app: &App, mut request: Request) {
    if !same(&header_of(&request, "x-bitstream-secret"), &app.secret) {
        return send(request, Reply::Empty(403));
    }
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let query = query_of(query);
    let param = |name: &str| query.iter().find(|(n, _)| n == name).map_or("", |(_, v)| v.as_str()).to_string();
    let remote = header_of(&request, "x-bitstream-remote");
    let ctx = Ctx {
        local: is_local(&remote, &header_of(&request, "x-bitstream-host")),
        device: header_of(&request, "user-agent").chars().take(200).collect(),
        address: remote.trim_start_matches("::ffff:").to_string(),
    };
    let route = format!("{} {}", request.method().as_str(), path);

    match route.as_str() {
        "GET /key" => return send(request, if ctx.local { Reply::Json(200, json!({ "key": app.key })) } else { Reply::Empty(403) }),
        // Open to every device on the network: finding computers, and asking to be let in.
        "GET /nodes" => {
            let body = json!({ "self": { "id": app.nodes.id, "name": app.nodes.name }, "others": app.nodes.others() });
            return send(request, Reply::Json(200, body));
        }
        "POST /connect" => {
            let body = read_json(&mut request).unwrap_or(Value::Null);
            let id = body.get("id").and_then(Value::as_str).unwrap_or("");
            if !valid_id(id) {
                return send(request, Reply::Empty(400));
            }
            let name = clean_name(body.get("name").and_then(Value::as_str).unwrap_or(""));
            let mut devices = app.devices.lock().unwrap();
            let reply = match devices.connect(id, &name, &ctx.address) {
                Some(_) => status_reply(devices.status(id)),
                None => Reply::Empty(429),
            };
            drop(devices);
            return send(request, reply);
        }
        "GET /connect" => {
            let reply = status_reply(app.devices.lock().unwrap().status(&param("id")));
            return send(request, reply);
        }
        _ => {}
    }

    let computer = same(&param("key"), &app.key);
    let token = param("token");
    let device = app.devices.lock().unwrap().by_token(&token).is_some();
    match route.as_str() {
        // A connected device offers what it wants to send, and waits to hear.
        "POST /offers" => {
            if !device {
                return send(request, Reply::Empty(403));
            }
            let body = read_json(&mut request).unwrap_or(Value::Null);
            let files: Option<Vec<OfferFile>> = body.get("files").and_then(Value::as_array).map(|list| {
                list.iter().map(|f| OfferFile { name: safe_name(f.get("name").and_then(Value::as_str).unwrap_or("")), size: f.get("size").and_then(Value::as_u64).unwrap_or(0) }).collect()
            });
            let id = files.and_then(|files| app.devices.lock().unwrap().offer(&token, files));
            return send(request, id.map_or(Reply::Empty(400), |id| Reply::Json(200, json!({ "id": id }))));
        }
        "GET /offers" => {
            let state = app.devices.lock().unwrap().offer_state(&param("id"), &token);
            return send(request, state.map_or(Reply::Empty(404), |state| Reply::Json(200, json!({ "state": state }))));
        }
        // What this computer's person is asked about, and their answers.
        "GET /requests" => {
            if !computer {
                return send(request, Reply::Empty(403));
            }
            let asks = app.devices.lock().unwrap().asks();
            return send(request, Reply::Json(200, serde_json::to_value(asks).unwrap()));
        }
        "POST /answer" => {
            if !computer {
                return send(request, Reply::Empty(403));
            }
            let kind = param("kind");
            if kind != "connect" && kind != "offer" {
                return send(request, Reply::Empty(400));
            }
            let id = param("id");
            let accept = param("accept") == "1";
            let mut devices = app.devices.lock().unwrap();
            let answered = devices.answer(&kind, &id, accept);
            if answered && accept && kind == "connect" && param("trust") == "1" {
                devices.trust(&id, param("always") == "1");
            }
            drop(devices);
            return send(request, Reply::Empty(if answered { 204 } else { 404 }));
        }
        "GET /trusted" => {
            if !computer {
                return send(request, Reply::Empty(403));
            }
            let trusted = app.devices.lock().unwrap().trusted();
            return send(request, Reply::Json(200, serde_json::to_value(trusted).unwrap()));
        }
        "POST /revoke" => {
            if !computer {
                return send(request, Reply::Empty(403));
            }
            let revoked = app.devices.lock().unwrap().revoke(&param("id"));
            return send(request, Reply::Empty(if revoked { 204 } else { 404 }));
        }
        // These change what is on this computer, so the key alone is not enough.
        "POST /delete" | "POST /open" => {
            if !computer || !ctx.local {
                return send(request, Reply::Empty(403));
            }
            let done = if route == "POST /delete" { files::delete(&app.shared, &param("name")) } else { files::open(&app.shared) };
            return send(request, Reply::Empty(if done { 204 } else { 404 }));
        }
        _ => {}
    }

    if !computer && !device {
        return send(request, Reply::Empty(403));
    }
    let name = param("name");
    match route.as_str() {
        "GET /files" => send(request, Reply::Json(200, serde_json::to_value(files::list(&app.shared)).unwrap())),
        "POST /files" => {
            let size = param("size").parse::<u64>().unwrap_or(0);
            let safe = safe_name(&name);
            if computer {
                files::upload(&app.shared, &app.stats, &safe, size, app.limit, &ctx, request);
                return;
            }
            // Another device may only add what the person here has accepted.
            let claim = app.devices.lock().unwrap().claim(&param("offer"), &token, &safe, size, safe_name);
            let Some(claim) = claim else { return send(request, Reply::Empty(403)) };
            let kept = files::upload(&app.shared, &app.stats, &safe, size, app.limit, &ctx, request);
            app.devices.lock().unwrap().finish(&claim, kept);
        }
        "GET /file" => files::download(&app.shared, &app.stats, &name, &ctx, request),
        _ => send(request, Reply::Empty(404)),
    }
}

fn status_reply(status: Option<(crate::devices::State, Option<String>)>) -> Reply {
    match status {
        Some((state, Some(token))) => Reply::Json(200, json!({ "state": state, "token": token })),
        Some((state, None)) => Reply::Json(200, json!({ "state": state })),
        None => Reply::Empty(404),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_this_computer_by_a_local_name_and_nobody_else() {
        assert!(is_local("127.0.0.1", "localhost:4173"));
        assert!(is_local("::1", "[::1]:4173"));
        assert!(is_local("::ffff:127.0.0.1", "127.0.0.1"));
        assert!(!is_local("127.0.0.1", "attacker.example"));
        assert!(!is_local("127.0.0.1", "localhost.attacker.example"));
        assert!(!is_local("127.0.0.1", "localhost:"));
        assert!(!is_local("127.0.0.1", "localhost:80x"));
        assert!(!is_local("192.168.1.5", "localhost:4173"));
    }

    #[test]
    fn reads_the_address_like_the_browser_wrote_it() {
        assert_eq!(query_of("name=a%20b.txt&size=5&x"), vec![("name".into(), "a b.txt".into()), ("size".into(), "5".into()), ("x".into(), "".into())]);
    }
}
