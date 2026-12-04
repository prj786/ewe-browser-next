// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//! Remote workspaces (RFC-009, RFC-013 §6.6): which of the owner's other
//! computers this one can browse from, and the SOCKS tunnel to one of them.
//! Both come from `ewe-remote` (ewe's own CLI: JSON on stdout, always exit 0),
//! as in the Electron ewe Browser (`apps/browser/src/main/remote/cli.ts`).
//! The browser never talks SSH itself.

use serde_json::{Value, json};
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const STATUS_TIMEOUT: Duration = Duration::from_secs(5);
pub const TUNNEL_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_COMPUTERS: usize = 64;
const NAME_MAX: usize = 64;
const MESSAGE_MAX: usize = 300;

/// A computer id as ewe-remote makes them (16 hex digits today).
pub fn is_id(v: &str) -> bool {
    let b = v.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// A name fit to show: no control or format characters, trimmed, 64 at most.
pub fn clean_name(v: &str) -> Option<String> {
    let s: String = v
        .chars()
        .filter(|c| !c.is_control() && !matches!(*c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2028}' | '\u{2029}' | '\u{2060}'..='\u{2064}' | '\u{feff}'))
        .collect();
    let s: String = s.trim().chars().take(NAME_MAX).collect();
    (!s.is_empty()).then_some(s)
}

fn clean_message(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?;
    let s: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    (!s.is_empty()).then(|| s.chars().take(MESSAGE_MAX).collect())
}

/// `ewe-remote status` → this computer's id and the others, as the browser
/// needs them. A paired computer whose sharing is unknown (the account
/// listing could not be read) counts as sharing: worth trying, and
/// `ewe-remote tunnel` says not-sharing if it is off.
pub fn parse_status(raw: &Value) -> Option<Value> {
    if raw.get("ok") != Some(&json!(true)) {
        return None;
    }
    let this_id = raw.pointer("/this/id").and_then(Value::as_str).filter(|v| is_id(v));
    let mut seen = Vec::new();
    let mut computers = Vec::new();
    for c in raw.get("computers").and_then(Value::as_array).into_iter().flatten() {
        let Some(id) = c.get("id").and_then(Value::as_str).filter(|v| is_id(v)) else { continue };
        if seen.contains(&id) {
            continue;
        }
        seen.push(id);
        let paired = c.get("paired") == Some(&json!(true));
        let sharing = match c.get("sharing") {
            Some(Value::Bool(b)) => *b,
            None | Some(Value::Null) => paired,
            _ => false,
        };
        let name = c.get("name").and_then(Value::as_str).and_then(clean_name).unwrap_or_else(|| id.to_string());
        computers.push(json!({
            "id": id,
            "name": name,
            "online": c.get("online") == Some(&json!(true)),
            "sharing": sharing,
            "paired": paired,
        }));
        if computers.len() >= MAX_COMPUTERS {
            break;
        }
    }
    Some(json!({ "available": true, "thisId": this_id, "computers": computers }))
}

fn failure(error: &str, message: Option<String>) -> Value {
    let text = message.unwrap_or_else(|| {
        match error {
            "unreachable" => "it is not answering",
            "not-paired" => "this computer is not paired with it",
            "not-sharing" => "it is not sharing",
            "this-computer" => "it is this computer",
            "no-remote" => "ewe Remote is not installed",
            "no-answer" => "ewe-remote did not answer",
            "bad-answer" => "ewe-remote gave no local SOCKS address",
            _ => "it can’t be reached",
        }
        .to_string()
    });
    json!({ "ok": false, "error": error, "message": text })
}

/// `ewe-remote tunnel <id>` → the local SOCKS port, on loopback only.
pub fn parse_tunnel(raw: Option<&Value>) -> Value {
    let Some(raw) = raw.filter(|v| v.is_object()) else {
        return failure("no-answer", None);
    };
    if raw.get("ok") != Some(&json!(true)) {
        let error = raw
            .get("error")
            .and_then(Value::as_str)
            .filter(|e| !e.is_empty() && e.len() <= 64 && e.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-'))
            .unwrap_or("failed");
        return failure(error, clean_message(raw.get("message")));
    }
    let socks = raw.get("socks").and_then(Value::as_str).unwrap_or("");
    // the filter in the browser always dials 127.0.0.1
    match socks.strip_prefix("127.0.0.1:").and_then(|p| p.parse::<u16>().ok()).filter(|p| *p > 0) {
        Some(port) => json!({ "ok": true, "port": port }),
        None => failure("bad-answer", None),
    }
}

/// Where ewe-remote is: `EWE_REMOTE_BIN`, else on PATH, else where ewe's
/// payload and package put it.
pub fn bin() -> Option<PathBuf> {
    if let Some(v) = std::env::var_os("EWE_REMOTE_BIN").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(v);
        return p.is_file().then_some(p);
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = std::env::var_os("HOME") {
        dirs.push(PathBuf::from(&home).join(".local/bin"));
        dirs.push(PathBuf::from(&home).join(".local/share/ewe/bin"));
    }
    dirs.push(PathBuf::from("/usr/bin"));
    dirs.into_iter().map(|d| d.join("ewe-remote")).find(|p| p.is_file())
}

/// Run ewe-remote and read its JSON; None when it is missing, too slow or
/// says nothing readable. A slow one is killed.
fn run(args: &[&str], timeout: Duration) -> Option<Value> {
    let mut child = Command::new(bin()?)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.by_ref().take(1 << 20).read_to_end(&mut buf);
        buf
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = reader.join().ok()?;
    serde_json::from_slice(&out).ok()
}

pub fn status() -> Value {
    if bin().is_none() {
        return json!({ "available": false, "thisId": null, "computers": [] });
    }
    run(&["status"], STATUS_TIMEOUT)
        .as_ref()
        .and_then(parse_status)
        .unwrap_or_else(|| json!({ "available": true, "thisId": null, "computers": [] }))
}

pub fn tunnel(id: &str) -> Value {
    if !is_id(id) {
        return failure("bad-request", Some("not a computer id".into()));
    }
    if bin().is_none() {
        return failure("no-remote", None);
    }
    parse_tunnel(run(&["tunnel", id], TUNNEL_TIMEOUT).as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids() {
        assert!(is_id("b4d28dc705bf01fe"));
        assert!(is_id("work-pc"));
        assert!(!is_id(""));
        assert!(!is_id("-x"));
        assert!(!is_id("Work"));
        assert!(!is_id("a/b"));
        assert!(!is_id(&"a".repeat(65)));
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("  emoh\u{202e} "), Some("emoh".into()));
        assert_eq!(clean_name("a\nb"), Some("ab".into()));
        assert_eq!(clean_name(" \u{200b} "), None);
        assert_eq!(clean_name(&"x".repeat(80)).map(|s| s.len()), Some(64));
    }

    #[test]
    fn status_from_ewe_remote() {
        let raw = json!({
            "ok": true,
            "this": { "id": "e33b23ac59acb608", "name": "emoh" },
            "computers": [
                { "id": "b4d28dc705bf01fe", "name": "emoh", "sharing": true, "online": true, "paired": true },
                { "id": "b4d28dc705bf01fe", "name": "dup" },
                { "id": "c0ffee00c0ffee00", "name": "nas", "sharing": null, "online": false, "paired": true },
                { "id": "d00d", "name": "theirs", "sharing": null, "paired": false },
                { "id": "Bad Id", "name": "x" }
            ]
        });
        let s = parse_status(&raw).unwrap();
        assert_eq!(s["thisId"], "e33b23ac59acb608");
        let c = s["computers"].as_array().unwrap();
        assert_eq!(c.len(), 3);
        assert_eq!(c[0], json!({ "id": "b4d28dc705bf01fe", "name": "emoh", "online": true, "sharing": true, "paired": true }));
        assert_eq!(c[1]["sharing"], true, "paired + unknown = worth trying");
        assert_eq!(c[2]["sharing"], false, "unpaired + unknown = no");
        assert!(parse_status(&json!({ "ok": false })).is_none());
    }

    #[test]
    fn tunnel_answers() {
        assert_eq!(parse_tunnel(Some(&json!({ "ok": true, "socks": "127.0.0.1:33667" }))), json!({ "ok": true, "port": 33667 }));
        assert_eq!(parse_tunnel(Some(&json!({ "ok": true, "socks": "10.0.0.1:1080" })))["error"], "bad-answer");
        assert_eq!(parse_tunnel(Some(&json!({ "ok": true, "socks": "127.0.0.1:0" })))["error"], "bad-answer");
        assert_eq!(parse_tunnel(None)["error"], "no-answer");
        let f = parse_tunnel(Some(&json!({ "ok": false, "error": "not-allowed", "message": "emoh no longer\naccepts this computer" })));
        assert_eq!(f, json!({ "ok": false, "error": "not-allowed", "message": "emoh no longer accepts this computer" }));
        assert_eq!(parse_tunnel(Some(&json!({ "ok": false, "error": "<script>" })))["error"], "failed");
    }
}
