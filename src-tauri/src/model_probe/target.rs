//! Pure helpers for `probe_models`: where to send the request, which key to
//! use, and which redirects are safe to follow. No I/O besides an injectable
//! environment lookup, so everything here is unit-tested.

use std::net::IpAddr;

use reqwest::Url;

/// `api` value of Anthropic-style providers (their model list lives at `/v1/models`).
pub const API_ANTHROPIC: &str = "anthropic-messages";

/// Anthropic returns 20 models per page by default; 1000 is its documented maximum.
const ANTHROPIC_PAGE_LIMIT: &str = "1000";

/// Redirects followed before giving up.
const MAX_REDIRECTS: usize = 3;

/// Build the `GET .../models` URL for a provider `baseUrl`.
///
/// Only `http(s)` is accepted; userinfo and fragment are dropped, an existing
/// query is kept. A path already ending in `/models` is used as is; an
/// Anthropic provider without a path gets `/v1/models` and `?limit=1000`.
pub fn models_url(base_url: &str, api: &str) -> Result<Url, String> {
    let mut url =
        Url::parse(base_url.trim()).map_err(|_| "Base URL is not a valid URL".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("Base URL must be an http(s) URL".to_string());
    }
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.set_fragment(None);

    let anthropic = api == API_ANTHROPIC;
    let (has_path, ends_with_models) = {
        let mut segments = url
            .path_segments()
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty());
        let last = segments.next_back();
        (last.is_some(), last == Some("models"))
    };
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|()| "Base URL cannot be used as a base".to_string())?;
        // Drops a trailing `/` so `/v1/models/` does not become `/v1/models/?…`.
        segments.pop_if_empty();
        if !ends_with_models {
            if anthropic && !has_path {
                segments.push("v1");
            }
            segments.push("models");
        }
    }
    if anthropic && !url.query_pairs().any(|(k, _)| k == "limit") {
        url.query_pairs_mut()
            .append_pair("limit", ANTHROPIC_PAGE_LIMIT);
    }
    Ok(url)
}

/// `FOO_BAR`-style names omp resolves from the environment.
fn is_env_var_name(s: &str) -> bool {
    let mut chars = s.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_uppercase() || c == '_')
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

/// Resolve the `apiKey` the way omp reads it: an env-var name is looked up
/// (falling back to the literal text), anything else is the key itself.
/// `Ok(None)` means "send no credentials". Command keys (`!cmd`) are refused:
/// the probe never executes anything. Errors never contain the key.
pub fn resolve_api_key(
    raw: &str,
    lookup: impl Fn(&str) -> Option<String>,
) -> Result<Option<String>, String> {
    let key = raw.trim();
    if key.is_empty() {
        return Ok(None);
    }
    if key.starts_with('!') {
        return Err("Command-based API keys cannot be used to probe models".to_string());
    }
    if is_env_var_name(key) {
        if let Some(value) = lookup(key) {
            let value = value.trim();
            if !value.is_empty() {
                return Ok(Some(value.to_owned()));
            }
        }
    }
    Ok(Some(key.to_owned()))
}

/// `localhost` and loopback IPs: these bypass the system proxy.
pub fn is_loopback_host(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        let host = host.trim_start_matches('[').trim_end_matches(']');
        host.eq_ignore_ascii_case("localhost")
            || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
    })
}

/// Follow a redirect only within the original host and at most
/// [`MAX_REDIRECTS`] times, so credentials (`x-api-key` is not stripped by
/// reqwest across hosts) never reach a third party. Each hop must also keep
/// the port and never downgrade `https` to `http`; the one scheme change
/// allowed is the plain `http://:80` → `https://:443` upgrade.
pub fn redirect_allowed(next: &Url, previous: &[Url]) -> bool {
    let (Some(first), Some(last)) = (previous.first(), previous.last()) else {
        return false;
    };
    if previous.len() >= MAX_REDIRECTS || first.host_str() != next.host_str() {
        return false;
    }
    match (last.scheme(), next.scheme()) {
        ("https", "http") => false,
        ("http", "https") => {
            last.port_or_known_default() == Some(80) && next.port_or_known_default() == Some(443)
        }
        _ => last.port_or_known_default() == next.port_or_known_default(),
    }
}

/// First `max` characters of a response body (char-safe: never splits UTF-8).
pub fn snippet(bytes: &[u8], max: usize) -> String {
    String::from_utf8_lossy(bytes)
        .trim()
        .chars()
        .take(max)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(base: &str, api: &str) -> String {
        models_url(base, api).map(String::from).unwrap_or_default()
    }

    #[test]
    fn appends_models_to_openai_base() {
        assert_eq!(
            url("http://localhost:20128/v1", "openai-completions"),
            "http://localhost:20128/v1/models"
        );
        assert_eq!(
            url("https://x.dev/v1/", "openai-completions"),
            "https://x.dev/v1/models"
        );
        assert_eq!(
            url("https://x.dev", "openai-completions"),
            "https://x.dev/models"
        );
    }

    #[test]
    fn keeps_query_and_drops_fragment_and_userinfo() {
        assert_eq!(
            url("https://u:p@x.dev/v1?x=1#frag", "openai-completions"),
            "https://x.dev/v1/models?x=1"
        );
    }

    #[test]
    fn does_not_double_models() {
        assert_eq!(
            url("https://x.dev/v1/models", "openai-completions"),
            "https://x.dev/v1/models"
        );
    }

    #[test]
    fn trailing_slash_after_models_is_normalised() {
        assert_eq!(
            url("https://x.dev/v1/models/", "openai-completions"),
            "https://x.dev/v1/models"
        );
        assert_eq!(
            url("https://x.dev/v1/models/", API_ANTHROPIC),
            "https://x.dev/v1/models?limit=1000"
        );
    }

    #[test]
    fn anthropic_without_path_gets_v1_and_limit() {
        assert_eq!(
            url("https://api.anthropic.com", API_ANTHROPIC),
            "https://api.anthropic.com/v1/models?limit=1000"
        );
        assert_eq!(
            url("https://api.anthropic.com/", API_ANTHROPIC),
            "https://api.anthropic.com/v1/models?limit=1000"
        );
    }

    #[test]
    fn anthropic_with_path_keeps_it_and_respects_limit() {
        assert_eq!(
            url("https://gw.dev/anthropic/v1", API_ANTHROPIC),
            "https://gw.dev/anthropic/v1/models?limit=1000"
        );
        assert_eq!(
            url("https://gw.dev/v1?limit=5", API_ANTHROPIC),
            "https://gw.dev/v1/models?limit=5"
        );
    }

    #[test]
    fn rejects_bad_urls() {
        assert!(models_url("", "x").is_err());
        assert!(models_url("not a url", "x").is_err());
        assert!(models_url("file:///etc/passwd", "x").is_err());
        assert!(models_url("ftp://x.dev", "x").is_err());
    }

    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn empty_key_means_no_credentials() {
        assert_eq!(resolve_api_key("  ", no_env), Ok(None));
    }

    #[test]
    fn command_keys_are_refused_without_echoing_them() {
        let err = resolve_api_key("!pass show secret", no_env).unwrap_err();
        assert!(!err.contains("secret"));
    }

    #[test]
    fn env_var_name_is_resolved_else_literal() {
        let env = |k: &str| (k == "MY_KEY").then(|| " from-env ".to_string());
        assert_eq!(
            resolve_api_key("MY_KEY", env),
            Ok(Some("from-env".to_string()))
        );
        assert_eq!(
            resolve_api_key("OTHER_KEY", env),
            Ok(Some("OTHER_KEY".to_string()))
        );
        assert_eq!(
            resolve_api_key(" sk-abc ", env),
            Ok(Some("sk-abc".to_string()))
        );
    }

    #[test]
    fn detects_loopback_hosts() {
        for u in [
            "http://localhost:1/v1",
            "http://LOCALHOST/v1",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
        ] {
            assert!(is_loopback_host(&Url::parse(u).unwrap()), "{u}");
        }
        for u in ["https://api.openai.com/v1", "http://192.168.1.2:8080"] {
            assert!(!is_loopback_host(&Url::parse(u).unwrap()), "{u}");
        }
    }

    #[test]
    fn redirects_stay_on_the_same_host_and_are_bounded() {
        let a = Url::parse("https://a.dev/v1/models").unwrap();
        let a2 = Url::parse("https://a.dev/other").unwrap();
        let b = Url::parse("https://b.dev/x").unwrap();
        assert!(redirect_allowed(&a2, std::slice::from_ref(&a)));
        assert!(!redirect_allowed(&b, std::slice::from_ref(&a)));
        assert!(!redirect_allowed(&a2, &[a.clone(), a.clone(), a]));
    }

    #[test]
    fn redirects_never_downgrade_or_change_port() {
        let u = |s: &str| Url::parse(s).unwrap();
        let https = [u("https://a.dev/v1/models")];
        // https -> http (even on the same host) leaks the key in clear text
        assert!(!redirect_allowed(&u("http://a.dev/v1/models"), &https));
        assert!(!redirect_allowed(&u("http://a.dev:443/x"), &https));
        // same host, other port
        assert!(!redirect_allowed(&u("https://a.dev:8443/x"), &https));
        assert!(redirect_allowed(&u("https://a.dev:443/x"), &https));
        // plain loopback servers keep working on their own port
        let local = [u("http://127.0.0.1:8080/v1/models")];
        assert!(redirect_allowed(&u("http://127.0.0.1:8080/other"), &local));
        assert!(!redirect_allowed(&u("http://127.0.0.1:9999/other"), &local));
        // default-port http -> https upgrade is fine, a custom port is not
        let plain = [u("http://a.dev/v1/models")];
        assert!(redirect_allowed(&u("https://a.dev/v1/models"), &plain));
        assert!(!redirect_allowed(
            &u("https://a.dev:8443/v1/models"),
            &plain
        ));
        let plain_alt = [u("http://a.dev:8080/v1/models")];
        assert!(!redirect_allowed(&u("https://a.dev/v1/models"), &plain_alt));
        // a downgrade later in the chain is judged against the hop before it
        let chain = [u("http://a.dev/m"), u("https://a.dev/m")];
        assert!(!redirect_allowed(&u("http://a.dev/m"), &chain));
        assert!(redirect_allowed(&u("https://a.dev/n"), &chain));
        // no history: nothing to compare against
        assert!(!redirect_allowed(&u("https://a.dev/n"), &[]));
    }

    #[test]
    fn snippet_is_char_safe() {
        let body = "错误😀".repeat(200);
        let s = snippet(body.as_bytes(), 7);
        assert_eq!(s.chars().count(), 7);
        assert_eq!(snippet(b"  hi \n", 300), "hi");
        // invalid UTF-8 does not panic
        assert_ne!(snippet(&[0xff, 0xfe, b'a'], 10), "");
    }
}
