// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//! The ewe account, as ewe Sync keeps it (`~/.config/ewe/cloud.json`). The
//! browser only shows who is signed in and opens ewe Sync to manage it: the
//! account and sync are ewe Sync's (rule 6). A port of ewe-browser's
//! `main/ewe-account.ts`: the same file, the same three fields.

use serde_json::{Value, json};
use std::path::PathBuf;

pub fn path() -> PathBuf {
    // tests point the sidecar at their own file
    if let Some(p) = std::env::var_os("EWE_ACCOUNT_FILE").filter(|v| !v.is_empty()) {
        return PathBuf::from(p);
    }
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".config"));
    config.join("ewe").join("cloud.json")
}

/// `{ name, email, server }`, or None when nobody is signed in (no file, not
/// JSON, or no name in it).
pub fn parse(text: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(text).ok()?;
    let field = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let name = ["display_name", "login_name", "user"].iter().find_map(|k| field(k))?;
    Some(json!({ "name": name, "email": field("email"), "server": field("server") }))
}

pub fn read() -> Option<Value> {
    parse(&std::fs::read_to_string(path()).ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_display_name_first_then_the_login() {
        let a = parse(r#"{"server":"https://cloud.example.org","user":"ana","login_name":"ana","display_name":"Ana Example","email":"ana@example.org"}"#).unwrap();
        assert_eq!(a["name"], "Ana Example");
        assert_eq!(a["email"], "ana@example.org");
        assert_eq!(a["server"], "https://cloud.example.org");
        let b = parse(r#"{"user":"ana","display_name":"  "}"#).unwrap();
        assert_eq!(b["name"], "ana");
        assert!(b["email"].is_null() && b["server"].is_null());
    }

    #[test]
    fn nobody_signed_in() {
        assert!(parse("").is_none());
        assert!(parse("[]").is_none());
        assert!(parse(r#"{"server":"https://cloud.example.org"}"#).is_none());
    }
}
