// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//! ewe-browser-core — ewe Browser's sidecar (RFC-013 §6.2).
//!
//! The browser starts it as a child and talks to it in JSON lines:
//! requests `{"id": n, "op": "...", "args": {...}}` on stdin, replies
//! `{"id": n, "ok": true, "result": ...}` or `{"id": n, "ok": false, "error": "..."}`
//! on stdout, and events `{"event": "...", ...}` whenever something changes.
//! It exits when stdin closes (the browser is gone). Nothing else listens:
//! the pipe is private to the two processes.

mod safe;
mod theme;

use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

const PROTOCOL: u64 = 1;

type Out = Arc<Mutex<std::io::Stdout>>;

fn emit(out: &Out, v: &Value) {
    let mut o = out.lock().unwrap_or_else(|e| e.into_inner());
    let _ = writeln!(o, "{v}");
    let _ = o.flush();
}

fn handle(op: &str, args: &Value, theme_now: &Mutex<Option<Value>>) -> Result<Value, String> {
    match op {
        "hello" => Ok(json!({ "protocol": PROTOCOL, "version": env!("CARGO_PKG_VERSION") })),
        "theme.get" => Ok(theme_now.lock().unwrap().clone().unwrap_or(Value::Null)),
        // Safe protocol v1 through ewe-safe's own client. Only read-only
        // verbs are let through in Phase 0.
        "safe.status" | "safe.summary" => {
            let verb = &op["safe.".len()..];
            Ok(safe_client::call(verb, json!({}), safe_client::FAST))
        }
        // The logins that fit a page. `origin` comes from the browser's
        // parent process (the actor's window global), never from the page.
        "safe.logins" => {
            let origin = args.get("origin").and_then(Value::as_str).ok_or("origin missing")?;
            let list = safe_client::call("list", json!({ "kind": "login" }), safe_client::FAST);
            if list.get("ok") != Some(&json!(true)) {
                return Ok(json!({ "ok": false, "error": list.get("error"), "logins": [] }));
            }
            Ok(json!({ "ok": true, "logins": safe::logins_for(origin, &list) }))
        }
        // The origins of every Safe login, for Firefox's high-value isolation.
        "safe.sites" => {
            let list = safe_client::call("list", json!({ "kind": "login" }), safe_client::FAST);
            if list.get("ok") != Some(&json!(true)) {
                return Ok(json!({ "ok": false, "error": list.get("error"), "origins": [] }));
            }
            Ok(json!({ "ok": true, "origins": safe::origins(&list) }))
        }
        _ => Err(format!("unknown op: {op}")),
    }
}

/// Watch the token file's folder (ewe-conf replaces the file by rename) and
/// send a `theme` event when the parsed theme changes.
fn watch_theme(out: Out, theme_now: Arc<Mutex<Option<Value>>>) {
    use notify::{RecursiveMode, Watcher};
    let path = theme::tokens_path();
    let Some(dir) = path.parent().map(|p| p.to_path_buf()) else { return };
    std::thread::spawn(move || {
        let (tx, rx) = mpsc::channel();
        let mut watcher = match notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
            if let Ok(ev) = ev {
                if ev.paths.iter().any(|p| p.file_name() == Some(std::ffi::OsStr::new("theme-tokens.json"))) {
                    let _ = tx.send(());
                }
            }
        }) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("ewe-browser-core: no theme watcher: {e}");
                return;
            }
        };
        if let Err(e) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
            eprintln!("ewe-browser-core: cannot watch {}: {e}", dir.display());
            return;
        }
        while rx.recv().is_ok() {
            // one rewrite is several events: settle for 200 ms, as the TS did
            while rx.recv_timeout(Duration::from_millis(200)).is_ok() {}
            let next = theme::read();
            let mut now = theme_now.lock().unwrap();
            if *now != next {
                *now = next.clone();
                drop(now);
                emit(&out, &json!({ "event": "theme", "theme": next }));
            }
        }
    });
}

fn main() {
    let out: Out = Arc::new(Mutex::new(std::io::stdout()));
    let theme_now = Arc::new(Mutex::new(theme::read()));
    emit(&out, &json!({ "event": "theme", "theme": *theme_now.lock().unwrap() }));
    watch_theme(out.clone(), theme_now.clone());

    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => {
                emit(&out, &json!({ "id": null, "ok": false, "error": "bad-request" }));
                continue;
            }
        };
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let op = req.get("op").and_then(Value::as_str).unwrap_or("");
        let args = req.get("args").cloned().unwrap_or_else(|| json!({}));
        let reply = match handle(op, &args, &theme_now) {
            Ok(result) => json!({ "id": id, "ok": true, "result": result }),
            Err(error) => json!({ "id": id, "ok": false, "error": error }),
        };
        emit(&out, &reply);
    }
}
