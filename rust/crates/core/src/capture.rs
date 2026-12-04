// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//! Safe slice 2: "Save this login to Safe?". A port of ewe-browser's
//! main/safe/decide.ts and the capture half of service.ts.
//!
//! The submitted password goes from the page straight here and stays here:
//! the window only ever sees a prompt id, the host and the username. A
//! capture lives until it is settled (save, update, never, dismiss) or for
//! `TTL`, and its password is wiped either way.

use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use zeroize::Zeroize;

const TTL: Duration = Duration::from_secs(120);
const CANDIDATES: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Login,
    Signup,
    Change,
}

impl Kind {
    pub fn parse(s: &str) -> Kind {
        match s {
            "signup" => Kind::Signup,
            "change" => Kind::Change,
            _ => Kind::Login,
        }
    }
}

#[derive(Debug, PartialEq, Clone)]
pub enum Decision {
    None,
    Save,
    Update { id: String, title: String },
}

/// A saved login that might be the one being submitted.
pub struct Candidate {
    pub id: String,
    pub title: String,
    pub username: String,
    pub same_password: bool,
    pub exact: bool,
}

pub fn same_user(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// decide.ts `decideSave`, unchanged.
pub fn decide(username: &str, candidates: &[Candidate], kind: Kind) -> Decision {
    let update = |c: &Candidate| Decision::Update { id: c.id.clone(), title: c.title.clone() };
    if kind == Kind::Signup {
        if username.trim().is_empty() {
            return Decision::Save;
        }
        let same: Vec<&Candidate> = candidates.iter().filter(|c| c.exact && same_user(&c.username, username)).collect();
        if same.iter().any(|c| c.same_password) {
            return Decision::None;
        }
        return same.first().map_or(Decision::Save, |c| update(c));
    }
    if username.trim().is_empty() {
        if candidates.iter().any(|c| c.same_password) {
            return Decision::None;
        }
        return if candidates.len() == 1 { update(&candidates[0]) } else { Decision::Save };
    }
    let same: Vec<&Candidate> = candidates.iter().filter(|c| same_user(&c.username, username)).collect();
    if same.iter().any(|c| c.same_password) {
        return Decision::None;
    }
    same.first().map_or(Decision::Save, |c| update(c))
}

/// decide.ts `candidatesToCheck`: which saved logins to compare against.
/// `logins` are (summary, exact host) pairs, best first.
pub fn to_check<'a>(username: &str, logins: &'a [(Value, bool)], kind: Kind) -> Vec<&'a (Value, bool)> {
    let user = |l: &(Value, bool)| l.0["username"].as_str().unwrap_or("").to_string();
    let it = logins.iter();
    let picked: Vec<&(Value, bool)> = if kind == Kind::Signup {
        if username.trim().is_empty() {
            return vec![];
        }
        it.filter(|l| l.1 && same_user(&user(l), username)).collect()
    } else if username.trim().is_empty() {
        it.collect()
    } else {
        it.filter(|l| same_user(&user(l), username)).collect()
    };
    picked.into_iter().take(CANDIDATES).collect()
}

pub struct Capture {
    pub origin: String,
    pub kind: Kind,
    pub username: String,
    pub password: String,
    pub decision: Option<Decision>,
    pub at: Instant,
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

/// A sign-up's generated password, kept here (not in the window) from the
/// moment Safe makes it until the form is sent, the page is left, or this
/// long has passed: then it becomes a capture, or is wiped.
pub const DRAFT_TTL: Duration = Duration::from_secs(15 * 60);

pub struct Captures {
    map: Mutex<HashMap<String, Capture>>,
    next: Mutex<u64>,
    ttl: Duration,
    prefix: &'static str,
}

impl Default for Captures {
    fn default() -> Self {
        Captures::with_ttl(TTL, "p")
    }
}

impl Captures {
    pub fn with_ttl(ttl: Duration, prefix: &'static str) -> Self {
        Captures { map: Mutex::default(), next: Mutex::default(), ttl, prefix }
    }

    pub fn put(&self, c: Capture) -> String {
        let mut n = self.next.lock().unwrap();
        *n += 1;
        let id = format!("{}{}-{}", self.prefix, *n, std::process::id());
        let mut map = self.map.lock().unwrap();
        map.retain(|_, c| c.at.elapsed() < self.ttl);
        map.insert(id.clone(), c);
        id
    }

    pub fn take(&self, id: &str) -> Option<Capture> {
        let mut map = self.map.lock().unwrap();
        map.retain(|_, c| c.at.elapsed() < self.ttl);
        map.remove(id)
    }

    /// Change a kept one in place (a draft's username as it is typed).
    pub fn update(&self, id: &str, f: impl FnOnce(&mut Capture)) -> bool {
        let mut map = self.map.lock().unwrap();
        map.retain(|_, c| c.at.elapsed() < self.ttl);
        map.get_mut(id).map(f).is_some()
    }

    pub fn put_back(&self, id: &str, c: Capture) {
        self.map.lock().unwrap().insert(id.to_string(), c);
    }
}

/// The window's view of a capture: never the password.
pub fn prompt_json(id: &str, c: &Capture, host: &str, locked: bool) -> Value {
    let (mode, title) = match &c.decision {
        Some(Decision::Update { title, .. }) => ("update", title.clone()),
        _ => ("save", host.to_string()),
    };
    json!({ "promptId": id, "mode": mode, "host": host, "username": c.username, "title": title, "locked": locked })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(id: &str, user: &str, same: bool, exact: bool) -> Candidate {
        Candidate { id: id.into(), title: id.into(), username: user.into(), same_password: same, exact }
    }

    #[test]
    fn login_decisions() {
        assert_eq!(decide("sam", &[], Kind::Login), Decision::Save);
        assert_eq!(decide("sam", &[cand("a", "Sam", true, true)], Kind::Login), Decision::None);
        assert_eq!(
            decide("sam", &[cand("a", "sam", false, true)], Kind::Login),
            Decision::Update { id: "a".into(), title: "a".into() }
        );
        assert_eq!(decide("kim", &[cand("a", "sam", false, true)], Kind::Login), Decision::Save);
        // no username seen: the only login of the site is updated
        assert_eq!(
            decide("", &[cand("a", "sam", false, true)], Kind::Login),
            Decision::Update { id: "a".into(), title: "a".into() }
        );
        assert_eq!(decide("", &[cand("a", "sam", false, true), cand("b", "kim", false, true)], Kind::Login), Decision::Save);
    }

    #[test]
    fn signup_decisions() {
        // an unknown username on a sign-up always saves new
        assert_eq!(decide("", &[cand("a", "sam", false, true)], Kind::Signup), Decision::Save);
        // a login of another host of the same site does not count
        assert_eq!(decide("sam", &[cand("a", "sam", false, false)], Kind::Signup), Decision::Save);
        assert_eq!(
            decide("sam", &[cand("a", "sam", false, true)], Kind::Signup),
            Decision::Update { id: "a".into(), title: "a".into() }
        );
    }

    #[test]
    fn captures_expire_and_wipe() {
        let caps = Captures::default();
        let id = caps.put(Capture {
            origin: "https://a.example".into(),
            kind: Kind::Login,
            username: "sam".into(),
            password: "secret".into(),
            decision: Some(Decision::Save),
            at: Instant::now(),
        });
        let c = caps.take(&id).expect("there");
        assert!(prompt_json(&id, &c, "a.example", false).to_string().find("secret").is_none());
        assert!(caps.take(&id).is_none(), "taken once");
    }

    #[test]
    fn drafts_take_a_username_and_expire() {
        let drafts = Captures::with_ttl(Duration::from_millis(50), "d");
        let id = drafts.put(Capture {
            origin: "https://a.example".into(),
            kind: Kind::Signup,
            username: String::new(),
            password: "made-by-safe".into(),
            decision: None,
            at: Instant::now(),
        });
        assert!(id.starts_with('d'));
        assert!(drafts.update(&id, |c| c.username = "sam".into()));
        std::thread::sleep(Duration::from_millis(80));
        assert!(!drafts.update(&id, |c| c.username = "kim".into()), "expired");
        assert!(drafts.take(&id).is_none());
    }
}
