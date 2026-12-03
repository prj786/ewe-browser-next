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

fn safe_ok(v: &Value) -> bool {
    v.get("ok") == Some(&json!(true))
}

/// Safe's state for the inline list: not set up, locked, unreachable, or the
/// logins that fit this origin (summaries only).
fn safe_menu(origin: &str) -> Value {
    let status = safe_client::call("status", json!({}), safe_client::FAST);
    if !safe_ok(&status) {
        let state = if status.get("error") == Some(&json!("not-set-up")) { "not-set-up" } else { "unavailable" };
        return json!({ "state": state, "logins": [] });
    }
    if status.get("set_up") == Some(&json!(false)) {
        return json!({ "state": "not-set-up", "logins": [] });
    }
    if status.get("locked") == Some(&json!(true)) {
        return json!({ "state": "locked", "logins": [] });
    }
    let list = safe_client::call("list", json!({ "kind": "login" }), safe_client::FAST);
    if !safe_ok(&list) {
        let state = if list.get("error") == Some(&json!("locked")) { "locked" } else { "unavailable" };
        return json!({ "state": state, "logins": [] });
    }
    let logins = safe::logins_for(origin, &list);
    let state = if logins.as_array().is_some_and(|a| a.is_empty()) { "empty" } else { "ready" };
    json!({ "state": state, "logins": logins })
}

/// A login's secret for a fill. Refused unless the login fits `origin` (the
/// frame's own origin, from the parent process): the chrome checked it when
/// it drew the list; this checks again, in Rust, right before Safe reveals.
fn safe_reveal(origin: &str, id: &str, field: &str) -> Result<Value, String> {
    if field != "password" && field != "otp" {
        return Err("bad field".into());
    }
    let list = safe_client::call("list", json!({ "kind": "login" }), safe_client::FAST);
    if !safe_ok(&list) {
        return Ok(json!({ "ok": false, "error": list.get("error"), "message": list.get("message") }));
    }
    let fits = safe::logins_for(origin, &list);
    let Some(login) = fits.as_array().and_then(|a| a.iter().find(|l| l["id"] == json!(id))) else {
        return Ok(json!({ "ok": false, "error": "not-for-this-site", "message": "That login is not for this site." }));
    };
    let reply = safe_client::call("reveal", json!({ "id": id, "field": field }), safe_client::FAST);
    if !safe_ok(&reply) {
        return Ok(json!({ "ok": false, "error": reply.get("error"), "message": reply.get("message") }));
    }
    Ok(json!({ "ok": true, "username": login["username"], "value": reply.get("value") }))
}

fn tool(env: &str, name: &str) -> String {
    std::env::var(env).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| name.to_string())
}

fn handle(op: &str, args: &Value, theme_now: &Mutex<Option<Value>>) -> Result<Value, String> {
    let s = |k: &str| args.get(k).and_then(Value::as_str);
    match op {
        "hello" => Ok(json!({ "protocol": PROTOCOL, "version": env!("CARGO_PKG_VERSION") })),
        "theme.get" => Ok(theme_now.lock().unwrap().clone().unwrap_or(Value::Null)),
        // Safe protocol v1 through ewe-safe's own client.
        "safe.status" | "safe.summary" => {
            let verb = &op["safe.".len()..];
            Ok(safe_client::call(verb, json!({}), safe_client::FAST))
        }
        // The logins that fit a page. `origin` comes from the browser's
        // parent process (the actor's window global), never from the page.
        "safe.logins" => {
            let origin = s("origin").ok_or("origin missing")?;
            let list = safe_client::call("list", json!({ "kind": "login" }), safe_client::FAST);
            if !safe_ok(&list) {
                return Ok(json!({ "ok": false, "error": list.get("error"), "logins": [] }));
            }
            Ok(json!({ "ok": true, "logins": safe::logins_for(origin, &list) }))
        }
        "safe.menu" => Ok(safe_menu(s("origin").ok_or("origin missing")?)),
        "safe.reveal" => safe_reveal(
            s("origin").ok_or("origin missing")?,
            s("id").ok_or("id missing")?,
            s("field").unwrap_or("password"),
        ),
        // The origins of every Safe login, for Firefox's high-value isolation.
        "safe.sites" => {
            let list = safe_client::call("list", json!({ "kind": "login" }), safe_client::FAST);
            if !safe_ok(&list) {
                return Ok(json!({ "ok": false, "error": list.get("error"), "origins": [] }));
            }
            Ok(json!({ "ok": true, "origins": safe::origins(&list) }))
        }
        // `ewe-safe unlock --ask` opens Safe's own prompt and waits for it.
        "safe.unlock" => {
            let out = std::process::Command::new(tool("EWE_SAFE_BIN", "ewe-safe"))
                .args(["unlock", "--ask"])
                .output()
                .map_err(|e| format!("ewe-safe: {e}"))?;
            Ok(serde_json::from_slice(&out.stdout).unwrap_or_else(|_| json!({ "ok": false, "error": "internal" })))
        }
        "safe.open_app" => {
            std::process::Command::new(tool("EWE_SAFE_APP", "ewe-safe-app"))
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| format!("ewe-safe-app: {e}"))?;
            Ok(json!({ "ok": true }))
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

    let mut running: Vec<std::thread::JoinHandle<()>> = Vec::new();
    for line in std::io::stdin().lock().lines() {
        running.retain(|h| !h.is_finished());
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
        // each request on its own thread: `safe.unlock` waits for the user
        let (out, theme_now) = (out.clone(), theme_now.clone());
        running.push(std::thread::spawn(move || {
            let id = req.get("id").cloned().unwrap_or(Value::Null);
            let op = req.get("op").and_then(Value::as_str).unwrap_or("");
            let args = req.get("args").cloned().unwrap_or_else(|| json!({}));
            let reply = match handle(op, &args, &theme_now) {
                Ok(result) => json!({ "id": id, "ok": true, "result": result }),
                Err(error) => json!({ "id": id, "ok": false, "error": error }),
            };
            emit(&out, &reply);
        }));
    }
    // stdin closed (the browser is gone): answer what is in flight, then exit
    for h in running {
        let _ = h.join();
    }
}
