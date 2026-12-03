// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//! Safe for the browser: which logins belong to a page. Summaries only
//! (id, title, username): never a secret. The origin comes from the browser's
//! parent process, never from the page.
//!
//! Phase 0 matching is host-based (same host, or one a subdomain of the
//! other, https never offered to http). Phase 2 ports ewe-browser's
//! `site.ts` (registrable domains from the public suffix list, ports).

use serde_json::{Value, json};

/// (scheme, host, port) of an http(s) origin or URL; None for anything else.
pub fn origin_parts(url: &str) -> Option<(String, String, Option<u16>)> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    let hostport = authority.rsplit('@').next()?;
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(']') || hostport.starts_with('[') => match p.parse::<u16>() {
            Ok(n) => (h, Some(n)),
            Err(_) => (hostport, None),
        },
        _ => (hostport, None),
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    Some((scheme, host, port))
}

fn related(a: &str, b: &str) -> bool {
    let a = a.strip_prefix("www.").unwrap_or(a);
    let b = b.strip_prefix("www.").unwrap_or(b);
    a == b || a.ends_with(&format!(".{b}")) || b.ends_with(&format!(".{a}"))
}

/// Does a saved login URL fit this page origin?
pub fn fits(page: &str, saved: &str) -> bool {
    let (Some((ps, ph, pp)), Some((ss, sh, sp))) = (origin_parts(page), origin_parts(saved)) else {
        return false;
    };
    if ss == "https" && ps == "http" {
        return false; // never offer an https login to an http page
    }
    let port_ok = sp.is_none() || pp == sp;
    port_ok && related(&ph, &sh)
}

/// The logins for `origin`, best first (exact host before related).
pub fn logins_for(origin: &str, list: &Value) -> Value {
    Value::Array(logins_ranked(origin, list).into_iter().map(|(v, _)| v).collect())
}

/// Like `logins_for`, with whether each login is for the exact host (the
/// save decision of a sign-up counts only those).
pub fn logins_ranked(origin: &str, list: &Value) -> Vec<(Value, bool)> {
    let Some((_, page_host, _)) = origin_parts(origin) else {
        return vec![];
    };
    let mut out: Vec<(u8, Value)> = Vec::new();
    for item in list.get("items").and_then(Value::as_array).into_iter().flatten() {
        if item.get("kind").and_then(Value::as_str) != Some("login") {
            continue;
        }
        let urls = item.get("urls").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut best: Option<u8> = None;
        for u in urls.iter().filter_map(Value::as_str) {
            if fits(origin, u) {
                let exact = origin_parts(u).is_some_and(|(_, h, _)| h == page_host);
                let rank = if exact { 0 } else { 1 };
                best = Some(best.map_or(rank, |b| b.min(rank)));
            }
        }
        if let Some(rank) = best {
            out.push((rank, json!({
                "id": item.get("id"), "title": item.get("title"), "username": item.get("username"),
            })));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| {
        a.1["username"].as_str().unwrap_or("").cmp(b.1["username"].as_str().unwrap_or(""))
    }));
    out.into_iter().map(|(rank, v)| (v, rank == 0)).collect()
}

/// The host as people say it (no `www.`).
pub fn display_host(origin: &str) -> String {
    origin_parts(origin).map(|(_, h, _)| h.strip_prefix("www.").unwrap_or(&h).to_string()).unwrap_or_default()
}

/// Every http(s) origin that has a Safe login, once each. Firefox isolates
/// these sites in their own processes (they replace what Firefox's own
/// password manager would have reported); nothing else about the login.
pub fn origins(list: &Value) -> Value {
    let mut out: Vec<String> = Vec::new();
    for item in list.get("items").and_then(Value::as_array).into_iter().flatten() {
        if item.get("kind").and_then(Value::as_str) != Some("login") {
            continue;
        }
        for u in item.get("urls").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            if let Some((scheme, host, port)) = origin_parts(u) {
                let o = match port {
                    Some(p) => format!("{scheme}://{host}:{p}"),
                    None => format!("{scheme}://{host}"),
                };
                if !out.contains(&o) {
                    out.push(o);
                }
            }
        }
    }
    out.sort();
    json!(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts() {
        assert_eq!(origin_parts("https://Discord.com:8443/login?x"), Some(("https".into(), "discord.com".into(), Some(8443))));
        assert_eq!(origin_parts("http://localhost:3000"), Some(("http".into(), "localhost".into(), Some(3000))));
        assert_eq!(origin_parts("file:///etc/passwd"), None);
        assert_eq!(origin_parts("javascript:alert(1)"), None);
    }

    #[test]
    fn fitting() {
        assert!(fits("https://discord.com", "https://discord.com/login"));
        assert!(fits("https://www.discord.com", "https://discord.com/login"));
        assert!(fits("https://accounts.example.com", "https://example.com"));
        assert!(!fits("http://discord.com", "https://discord.com/login"), "https never to http");
        assert!(fits("https://discord.com", "http://discord.com"));
        assert!(!fits("https://evildiscord.com", "https://discord.com"));
        assert!(!fits("https://discord.com.evil.net", "https://discord.com"));
        assert!(!fits("http://localhost:3001", "http://localhost:3000"));
    }

    #[test]
    fn origins_are_unique_and_http_only() {
        let list = json!({"items": [
            {"kind": "login", "urls": ["https://a.example/login", "https://a.example/other", "ftp://x"]},
            {"kind": "login", "urls": ["http://localhost:3000/"]},
            {"kind": "note", "urls": ["https://notes.example"]}
        ]});
        assert_eq!(origins(&list), json!(["http://localhost:3000", "https://a.example"]));
    }

    #[test]
    fn listing_has_no_secrets_and_ranks_exact_first() {
        let list = json!({"items": [
            {"id": "a", "kind": "login", "title": "Sub", "username": "z", "urls": ["https://login.example.com"], "has_password": true},
            {"id": "b", "kind": "login", "title": "Main", "username": "y", "urls": ["https://example.com"], "has_password": true},
            {"id": "c", "kind": "note", "title": "Note", "username": "", "urls": ["https://example.com"]},
            {"id": "d", "kind": "login", "title": "Other", "username": "x", "urls": ["https://other.org"]}
        ]});
        let got = logins_for("https://example.com", &list);
        assert_eq!(got, json!([
            {"id": "b", "title": "Main", "username": "y"},
            {"id": "a", "title": "Sub", "username": "z"}
        ]));
    }
}
