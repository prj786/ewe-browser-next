// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//! ewe's theme tokens (`~/.config/quickshell/theme-tokens.json`, version 3)
//! as CSS custom properties. A port of ewe-browser's `main/ewe-theme.ts`:
//! the same names and values, so the chrome CSS can be shared.
//!
//! `vars` are the colours and shadows (applied only while the browser follows
//! ewe), `base` the rest of the look (shape, size, fonts, motion; applied
//! whenever ewe tokens exist).

use serde_json::{Map, Value, json};
use std::path::PathBuf;

pub fn tokens_path() -> PathBuf {
    // tests and screenshots point the sidecar at their own token file
    if let Some(p) = std::env::var_os("EWE_THEME_TOKENS").filter(|v| !v.is_empty()) {
        return PathBuf::from(p);
    }
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".config"));
    config.join("quickshell").join("theme-tokens.json")
}

/// `#AARRGGBB` → `rgba(r, g, b, a)`; anything else unchanged.
pub fn css_color(value: &str) -> String {
    let hex = value.trim();
    let b = hex.as_bytes();
    if b.len() == 9 && b[0] == b'#' && hex[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        let byte = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0);
        let a = f64::from(byte(1)) / 255.0;
        return format!("rgba({}, {}, {}, {:.3})", byte(3), byte(5), byte(7), a);
    }
    hex.to_string()
}

fn token_key(key: &str) -> bool {
    !key.is_empty() && key.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn font_css(value: &str) -> bool {
    !value.is_empty()
        && value.chars().all(|c| c.is_alphanumeric() || c == '_' || c.is_whitespace() || "\"',.-".contains(c))
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn px(n: f64) -> String {
    let r = (n * 100.0).round() / 100.0;
    if r.fract() == 0.0 { format!("{}px", r as i64) } else { format!("{r}px") }
}

fn easing(name: &str) -> Option<&'static str> {
    Some(match name {
        "Linear" => "linear",
        "OutCubic" => "cubic-bezier(0.33, 1, 0.68, 1)",
        "InOutCubic" => "cubic-bezier(0.65, 0, 0.35, 1)",
        "OutQuad" => "cubic-bezier(0.5, 1, 0.89, 1)",
        "InOutQuad" => "cubic-bezier(0.45, 0, 0.55, 1)",
        "OutQuart" => "cubic-bezier(0.25, 1, 0.5, 1)",
        "OutQuint" => "cubic-bezier(0.22, 1, 0.36, 1)",
        "OutExpo" => "cubic-bezier(0.16, 1, 0.3, 1)",
        "OutBack" => "cubic-bezier(0.34, 1.56, 0.64, 1)",
        _ => return None,
    })
}

fn base_vars(p: &Map<String, Value>) -> Map<String, Value> {
    let mut base = Map::new();
    let empty = Map::new();
    let access = p.get("accessibility").and_then(Value::as_object).unwrap_or(&empty);
    let scale = num(access.get("text_scale")).unwrap_or(100.0) / 100.0;
    let text_scale = if (0.5..=3.0).contains(&scale) { scale } else { 1.0 };
    if let Some(shape) = p.get("shape").and_then(Value::as_object) {
        for (k, v) in shape {
            if let Some(n) = num(Some(v)).filter(|n| *n >= 0.0) {
                if token_key(k) {
                    base.insert(format!("--{k}"), json!(px(n)));
                }
            }
        }
    }
    if let Some(size) = p.get("size").and_then(Value::as_object) {
        for (k, v) in size {
            let Some(n) = num(Some(v)).filter(|n| *n >= 0.0) else { continue };
            if !token_key(k) {
                continue;
            }
            let text = k.starts_with("font-size-") || k.starts_with("line-height-");
            base.insert(format!("--{k}"), json!(px(if text { n * text_scale } else { n })));
        }
    }
    if let Some(ty) = p.get("type").and_then(Value::as_object) {
        if let Some(css) = ty.get("css").and_then(Value::as_object) {
            for (key, var) in [("sans", "--font-sans"), ("mono", "--font-mono")] {
                if let Some(s) = css.get(key).and_then(Value::as_str).filter(|s| font_css(s)) {
                    base.insert(var.into(), json!(s));
                }
            }
        }
        if let Some(w) = ty.get("weight").and_then(Value::as_object) {
            for (k, v) in w {
                if let Some(n) = num(Some(v)).filter(|_| token_key(k)) {
                    base.insert(format!("--{k}"), json!(format!("{n}")));
                }
            }
        }
    }
    if let Some(m) = p.get("motion").and_then(Value::as_object) {
        let speed = num(m.get("speed")).unwrap_or(1.0);
        let reduce = m.get("reduceMotion") == Some(&json!(true)) || access.get("reduce_motion") == Some(&json!(true));
        let dur = |v: Option<&Value>| {
            num(v).filter(|n| *n >= 0.0).map(|n| {
                if reduce { "1ms".to_string() } else { format!("{}ms", (n / if speed > 0.0 { speed } else { 1.0 }).round() as i64) }
            })
        };
        for (key, var) in [("durFast", "--dur-fast"), ("durBase", "--dur-base"), ("durSlow", "--dur-slow")] {
            if let Some(d) = dur(m.get(key)) {
                base.insert(var.into(), json!(d));
            }
        }
        if let Some(e) = m.get("easing").and_then(Value::as_object) {
            if let Some(v) = e.get("base").and_then(Value::as_str).and_then(easing) {
                base.insert("--ease-out".into(), json!(v));
            }
            if let Some(v) = e.get("slow").and_then(Value::as_str).and_then(easing) {
                base.insert("--ease-in-out".into(), json!(v));
            }
        }
    }
    base
}

/// The token file as `{source, variant, name, vars, base}`, or None when it
/// is not a version-3 token file.
pub fn parse(text: &str) -> Option<Value> {
    let parsed: Value = serde_json::from_str(text).ok()?;
    let p = parsed.as_object()?;
    if p.get("version") != Some(&json!(3)) {
        return None;
    }
    let color = p.get("color")?.as_object()?;
    let mut vars = Map::new();
    for (k, v) in color {
        if let Some(s) = v.as_str().filter(|_| token_key(k)) {
            vars.insert(format!("--{k}"), json!(css_color(s)));
        }
    }
    if let Some(shadow) = p.get("shadow").and_then(Value::as_object) {
        for (k, v) in shadow {
            let o = v.as_object();
            let f = |key: &str| o.and_then(|o| num(o.get(key)));
            if let (Some(x), Some(y), Some(blur), Some(c)) =
                (f("x"), f("y"), f("blur"), o.and_then(|o| o.get("color")).and_then(Value::as_str))
            {
                if token_key(k) {
                    vars.insert(format!("--{k}"), json!(format!("{}px {}px {}px {}", x, y, blur, css_color(c))));
                }
            }
        }
    }
    let empty = Map::new();
    let scheme = p.get("scheme").and_then(Value::as_object).unwrap_or(&empty);
    let input = p.get("input").and_then(Value::as_object).unwrap_or(&empty);
    let variant = match scheme.get("variant").or_else(|| input.get("variant")).and_then(Value::as_str) {
        Some("light") => "light",
        _ => "dark",
    };
    let name = scheme.get("name").and_then(Value::as_str).unwrap_or("Ewe");
    Some(json!({ "source": "ewe", "variant": variant, "name": name, "vars": vars, "base": base_vars(p) }))
}

pub fn read() -> Option<Value> {
    std::fs::read_to_string(tokens_path()).ok().as_deref().and_then(parse)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../tests/fixtures/theme-tokens.json");

    #[test]
    fn colours_become_rgba() {
        assert_eq!(css_color("#ff0b0a08"), "rgba(11, 10, 8, 1.000)");
        assert_eq!(css_color("#800b0a08"), "rgba(11, 10, 8, 0.502)");
        assert_eq!(css_color("#0b0a08"), "#0b0a08");
    }

    #[test]
    fn rejects_other_versions() {
        assert!(parse(r#"{"version": 2, "color": {}}"#).is_none());
        assert!(parse("not json").is_none());
    }

    #[test]
    fn fixture_gives_vars_and_base() {
        let t = parse(FIXTURE).expect("fixture parses");
        assert_eq!(t["variant"], "light");
        assert_eq!(t["vars"]["--surface-base"], "rgba(244, 242, 238, 1.000)");
        assert_eq!(t["vars"]["--shadow-sm"], "0px 1px 2px rgba(0, 0, 0, 0.200)");
        assert_eq!(t["base"]["--rounded"], "10px");
        // text scale 125 %: font sizes grow, spacing does not
        assert_eq!(t["base"]["--font-size-s"], "15px");
        assert_eq!(t["base"]["--space-s"], "8px");
        assert_eq!(t["base"]["--font-sans"], "\"Geist\", sans-serif");
        assert_eq!(t["base"]["--dur-fast"], "75ms");
        assert_eq!(t["base"]["--ease-out"], "cubic-bezier(0.33, 1, 0.68, 1)");
    }

    #[test]
    fn reduce_motion_is_one_millisecond() {
        let t = parse(&FIXTURE.replace("\"reduce_motion\": false", "\"reduce_motion\": true")).unwrap();
        assert_eq!(t["base"]["--dur-fast"], "1ms");
    }

    #[test]
    fn unsafe_keys_and_fonts_are_dropped() {
        let t = parse(r##"{"version":3,"color":{"Bad Key":"#ff000000","ok":"#ff000000"},"type":{"css":{"sans":"x;}body{color:red"}}}"##).unwrap();
        assert!(t["vars"].get("--Bad Key").is_none());
        assert!(t["vars"].get("--ok").is_some());
        assert!(t["base"].get("--font-sans").is_none());
    }
}
