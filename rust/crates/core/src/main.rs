// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//! ewe-web-core — ewe Web's sidecar (RFC-013 §6.2).
//!
//! The browser starts it as a child and talks to it in JSON lines:
//! requests `{"id": n, "op": "...", "args": {...}}` on stdin, replies
//! `{"id": n, "ok": true, "result": ...}` or `{"id": n, "ok": false, "error": "..."}`
//! on stdout, and events `{"event": "...", ...}` whenever something changes.
//! It exits when stdin closes (the browser is gone). Nothing else listens:
//! the pipe is private to the two processes.

mod account;
mod capture;
mod remote;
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

static CAPTURES: std::sync::OnceLock<capture::Captures> = std::sync::OnceLock::new();

fn captures() -> &'static capture::Captures {
    CAPTURES.get_or_init(capture::Captures::default)
}

static DRAFTS: std::sync::OnceLock<capture::Captures> = std::sync::OnceLock::new();

/// Sign-ups' generated passwords, until the form is sent or the page left.
fn drafts() -> &'static capture::Captures {
    DRAFTS.get_or_init(|| capture::Captures::with_ttl(capture::DRAFT_TTL, "d"))
}

/// The length of a password Safe suggests (ewe-browser's GENERATE_LENGTH).
const GENERATE_LENGTH: u64 = 20;

/// "Use a strong password": Safe makes one, it is kept here as the page's
/// draft, and it goes back once, for the fill. Safe need not be unlocked to
/// make one; it must be set up.
fn safe_generate(origin: &str) -> Value {
    if safe::origin_parts(origin).is_none() {
        return json!({ "ok": false, "message": "Not a web page." });
    }
    let reply = safe_client::call("generate", json!({ "length": GENERATE_LENGTH }), safe_client::FAST);
    let Some(password) = reply.get("value").and_then(Value::as_str).filter(|_| safe_ok(&reply)) else {
        return json!({ "ok": false, "message": reply.get("message").cloned().unwrap_or(json!("Safe could not make a password.")) });
    };
    let id = drafts().put(capture::Capture {
        origin: origin.to_string(),
        kind: capture::Kind::Signup,
        username: String::new(),
        password: password.to_string(),
        decision: None,
        at: std::time::Instant::now(),
    });
    json!({ "ok": true, "draftId": id, "password": password })
}

/// A draft becomes a capture (the page was left, or its tab closed, with the
/// generated password in a form nobody sent): the save prompt, or nothing.
fn safe_draft_capture(id: &str, origin: &str) -> Value {
    match drafts().take(id) {
        Some(mut d) if d.origin == origin => {
            d.at = std::time::Instant::now();
            safe_decide(d)
        }
        _ => json!({ "mode": "none", "why": "no-draft" }),
    }
}

/// Equal without leaking where they differ through timing.
fn same_secret(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Decide what to offer for a captured login (decide.ts), comparing the
/// candidates' passwords here, in Rust. Returns the window's prompt (no
/// password) or {mode: "none"}; the capture stays here until settled.
fn safe_decide(mut c: capture::Capture) -> Value {
    let host = safe::display_host(&c.origin);
    let status = safe_client::call("status", json!({}), safe_client::FAST);
    let locked = status.get("locked") == Some(&json!(true));
    if !safe_ok(&status) || status.get("set_up") == Some(&json!(false)) {
        return json!({ "mode": "none", "why": "safe-unavailable" });
    }
    if locked {
        c.decision = None;
        let id = captures().put(c);
        let c = captures().take(&id).expect("just put");
        let prompt = capture::prompt_json(&id, &c, &host, true);
        captures().put_back(&id, c);
        return prompt;
    }
    let list = safe_client::call("list", json!({ "kind": "login" }), safe_client::FAST);
    if !safe_ok(&list) {
        return json!({ "mode": "none", "why": "list-failed" });
    }
    let ranked = safe::logins_ranked(&c.origin, &list);
    let mut candidates = Vec::new();
    for (login, exact) in capture::to_check(&c.username, &ranked, c.kind) {
        let id = login["id"].as_str().unwrap_or("").to_string();
        let mut reply = safe_client::call("reveal", json!({ "id": id, "field": "password" }), safe_client::FAST);
        let same = reply.get("value").and_then(Value::as_str).is_some_and(|v| same_secret(v, &c.password));
        if let Some(Value::String(v)) = reply.get_mut("value") {
            zeroize::Zeroize::zeroize(v);
        }
        candidates.push(capture::Candidate {
            id,
            title: login["title"].as_str().unwrap_or("").to_string(),
            username: login["username"].as_str().unwrap_or("").to_string(),
            same_password: same,
            exact: *exact,
        });
    }
    let decision = capture::decide(&c.username, &candidates, c.kind);
    if decision == capture::Decision::None {
        return json!({ "mode": "none", "why": "already-saved" });
    }
    c.decision = Some(decision);
    let id = captures().put(c);
    let c = captures().take(&id).expect("just put");
    let prompt = capture::prompt_json(&id, &c, &host, false);
    captures().put_back(&id, c);
    prompt
}

fn safe_settle(prompt_id: &str, action: &str) -> Value {
    let Some(mut c) = captures().take(prompt_id) else {
        return json!({ "ok": false, "error": "gone", "message": "That prompt has expired." });
    };
    let host = safe::display_host(&c.origin);
    match (action, c.decision.clone()) {
        ("dismiss" | "never", _) => json!({ "ok": true }),
        ("unlock", _) => {
            let out = std::process::Command::new(tool("EWE_SAFE_BIN", "ewe-safe")).args(["unlock", "--ask"]).output();
            let ok = out.as_ref().is_ok_and(|o| serde_json::from_slice::<Value>(&o.stdout).is_ok_and(|v| safe_ok(&v)));
            if !ok {
                return json!({ "ok": false, "error": "cancelled" });
            }
            c.at = std::time::Instant::now();
            json!({ "ok": true, "next": safe_decide(c) })
        }
        ("save", Some(capture::Decision::Save)) => {
            let mut args = json!({ "kind": "login", "title": host, "url": [c.origin], "password_value": c.password });
            if !c.username.is_empty() {
                args["username"] = json!(c.username);
            }
            let reply = safe_client::call("add", args, safe_client::SLOW);
            if safe_ok(&reply) {
                json!({ "ok": true, "message": "Saved to Safe" })
            } else {
                json!({ "ok": false, "message": reply.get("message").cloned().unwrap_or(json!("Safe could not save the login.")) })
            }
        }
        ("update", Some(capture::Decision::Update { id, .. })) => {
            let reply = safe_client::call("edit", json!({ "id": id, "password_value": c.password }), safe_client::SLOW);
            if safe_ok(&reply) {
                json!({ "ok": true, "message": "Password updated in Safe" })
            } else {
                json!({ "ok": false, "message": reply.get("message").cloned().unwrap_or(json!("Safe could not update the login.")) })
            }
        }
        _ => json!({ "ok": false, "error": "bad-request" }),
    }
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
        // Slice 2: a submitted login, decided here; the password never goes back.
        "safe.capture" => {
            let origin = s("origin").ok_or("origin missing")?;
            let password = s("password").unwrap_or("");
            if password.is_empty() {
                return Ok(json!({ "mode": "none", "why": "no-password" }));
            }
            Ok(safe_decide(capture::Capture {
                origin: origin.to_string(),
                kind: capture::Kind::parse(s("kind").unwrap_or("login")),
                username: s("username").unwrap_or("").to_string(),
                password: password.to_string(),
                decision: None,
                at: std::time::Instant::now(),
            }))
        }
        // Sign-ups: a password made by Safe, and what becomes of it.
        "safe.generate" => Ok(safe_generate(s("origin").ok_or("origin missing")?)),
        "safe.draft" => {
            let (id, origin) = (s("draftId").ok_or("draftId missing")?, s("origin").ok_or("origin missing")?);
            let username = s("username").unwrap_or("").trim().chars().take(1024).collect::<String>();
            let kept = drafts().update(id, |d| {
                if d.origin == origin {
                    d.username = username;
                }
            });
            Ok(json!({ "ok": kept }))
        }
        "safe.draft_capture" => Ok(safe_draft_capture(s("draftId").ok_or("draftId missing")?, s("origin").ok_or("origin missing")?)),
        "safe.draft_drop" => {
            drafts().take(s("draftId").ok_or("draftId missing")?);
            Ok(json!({ "ok": true }))
        }
        "safe.settle" => Ok(safe_settle(s("promptId").ok_or("promptId missing")?, s("action").unwrap_or("dismiss"))),
        // `ewe-safe unlock --ask` opens Safe's own prompt and waits for it.
        "safe.unlock" => {
            let out = std::process::Command::new(tool("EWE_SAFE_BIN", "ewe-safe"))
                .args(["unlock", "--ask"])
                .output()
                .map_err(|e| format!("ewe-safe: {e}"))?;
            Ok(serde_json::from_slice(&out.stdout).unwrap_or_else(|_| json!({ "ok": false, "error": "internal" })))
        }
        // The ewe account: who is signed in (ewe Sync's own file), and ewe
        // Sync itself to manage it. The browser has no account of its own.
        "account.get" => Ok(account::read().unwrap_or(Value::Null)),
        "account.manage" => {
            std::process::Command::new(tool("EWE_SYNC_APP", "ewe-sync"))
                .args(["--pane", "overview"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| format!("ewe-sync: {e}"))?;
            Ok(json!({ "ok": true }))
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
        // Remote workspaces: the computers this one may browse from, and the
        // SOCKS tunnel to one (ewe-remote's own CLI; nothing here talks SSH).
        "remote.status" => Ok(remote::status()),
        "remote.tunnel" => Ok(remote::tunnel(s("id").ok_or("id missing")?)),
        _ => Err(format!("unknown op: {op}")),
    }
}

/// Watch one file through its folder (ewe's writers replace a file by
/// rename) and call `on_change` once a burst of events has settled.
fn watch_file(path: std::path::PathBuf, what: &'static str, on_change: impl Fn() + Send + 'static) {
    use notify::{RecursiveMode, Watcher};
    let (Some(dir), Some(name)) = (path.parent().map(|p| p.to_path_buf()), path.file_name().map(|n| n.to_os_string())) else {
        return;
    };
    std::thread::spawn(move || {
        let (tx, rx) = mpsc::channel();
        let mut watcher = match notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
            if let Ok(ev) = ev
                && ev.paths.iter().any(|p| p.file_name() == Some(name.as_os_str())) {
                    let _ = tx.send(());
                }
        }) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("ewe-web-core: no {what} watcher: {e}");
                return;
            }
        };
        if let Err(e) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
            eprintln!("ewe-web-core: cannot watch {}: {e}", dir.display());
            return;
        }
        while rx.recv().is_ok() {
            // one rewrite is several events: settle for 200 ms, as the TS did
            while rx.recv_timeout(Duration::from_millis(200)).is_ok() {}
            on_change();
        }
    });
}

/// Send a `theme` event when the parsed theme changes.
fn watch_theme(out: Out, theme_now: Arc<Mutex<Option<Value>>>) {
    watch_file(theme::tokens_path(), "theme", move || {
        let next = theme::read();
        let mut now = theme_now.lock().unwrap();
        if *now != next {
            *now = next.clone();
            drop(now);
            emit(&out, &json!({ "event": "theme", "theme": next }));
        }
    });
}

/// Send an `account` event when someone signs in or out in ewe Sync.
fn watch_account(out: Out, first: Option<Value>) {
    let last = Mutex::new(first);
    watch_file(account::path(), "account", move || {
        let next = account::read();
        let mut now = last.lock().unwrap();
        if *now != next {
            *now = next.clone();
            drop(now);
            emit(&out, &json!({ "event": "account", "account": next }));
        }
    });
}

fn main() {
    let out: Out = Arc::new(Mutex::new(std::io::stdout()));
    let theme_now = Arc::new(Mutex::new(theme::read()));
    emit(&out, &json!({ "event": "theme", "theme": *theme_now.lock().unwrap() }));
    watch_theme(out.clone(), theme_now.clone());
    let who = account::read();
    emit(&out, &json!({ "event": "account", "account": who }));
    watch_account(out.clone(), who);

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
