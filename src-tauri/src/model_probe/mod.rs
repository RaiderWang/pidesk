//! Probe a provider's model list (`GET {baseUrl}/models`).
//!
//! The `WebView` cannot do this itself: the CSP only allows `connect-src 'self'`
//! and most gateways send no CORS headers. The command returns the raw body
//! and the frontend (`app/model-probe.js`) interprets it.

mod target;

use std::error::Error as _;
use std::sync::Once;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, AUTHORIZATION};
use reqwest::redirect::Policy;
use reqwest::{Client, Response, Url};

use target::{
    is_loopback_host, models_url, redirect_allowed, resolve_api_key, snippet, API_ANTHROPIC,
};

const TIMEOUT: Duration = Duration::from_secs(15);
/// A model list beyond this is not a model list; fail instead of truncating.
const MAX_BODY: usize = 8 * 1024 * 1024;
/// How much of an error response is read and quoted back.
const ERROR_BODY: usize = 4096;
const ERROR_SNIPPET_CHARS: usize = 300;

/// reqwest (`rustls-no-provider`) panics when it builds a client with no
/// process-wide `CryptoProvider`. Install `ring` once; an `Err` only means
/// another component already installed one, which is just as good.
fn ensure_crypto_provider() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn build_client(no_proxy: bool) -> Result<Client, String> {
    ensure_crypto_provider();
    let mut builder = Client::builder()
        .timeout(TIMEOUT)
        .user_agent("PiDesk")
        .redirect(Policy::custom(|attempt| {
            if redirect_allowed(attempt.url(), attempt.previous()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }));
    if no_proxy {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))
}

fn secret_header(value: &str) -> Result<HeaderValue, String> {
    let mut v = HeaderValue::from_str(value)
        .map_err(|_| "API key contains characters not allowed in an HTTP header".to_string())?;
    v.set_sensitive(true);
    Ok(v)
}

fn request_headers(key: Option<&str>, api: &str) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    // Sent even without a key: keyless Anthropic-compatible proxies may still
    // insist on the version header.
    if api == API_ANTHROPIC {
        headers.insert(
            HeaderName::from_static("anthropic-version"),
            HeaderValue::from_static("2023-06-01"),
        );
    }
    if let Some(key) = key {
        // Bearer for gateways, `x-api-key` for Anthropic itself (api.anthropic.com
        // answers `invalid x-api-key` whether or not a Bearer header is also sent).
        headers.insert(AUTHORIZATION, secret_header(&format!("Bearer {key}"))?);
        if api == API_ANTHROPIC {
            headers.insert(HeaderName::from_static("x-api-key"), secret_header(key)?);
        }
    }
    Ok(headers)
}

/// Human-readable transport failure; walks the source chain because the top
/// level message ("error sending request") hides the useful part. Never
/// includes the URL or any header.
fn describe_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        return format!("Request timed out after {}s", TIMEOUT.as_secs());
    }
    let err = err.without_url();
    let mut message = err.to_string();
    let mut source = err.source();
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    message
}

/// Read at most `cap` bytes; the flag says whether the body was longer.
async fn read_capped(resp: &mut Response, cap: usize) -> Result<(Vec<u8>, bool), String> {
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(describe_error)? {
        if body.len() + chunk.len() > cap {
            let room = cap - body.len();
            body.extend_from_slice(&chunk[..room]);
            return Ok((body, true));
        }
        body.extend_from_slice(&chunk);
    }
    Ok((body, false))
}

async fn fetch(url: Url, headers: HeaderMap) -> Result<String, String> {
    let client = build_client(is_loopback_host(&url))?;
    let mut resp = client
        .get(url)
        .headers(headers)
        .send()
        .await
        .map_err(describe_error)?;
    let status = resp.status();
    if !status.is_success() {
        let (body, _) = read_capped(&mut resp, ERROR_BODY).await?;
        let detail = snippet(&body, ERROR_SNIPPET_CHARS);
        return Err(if detail.is_empty() {
            format!("HTTP {status}")
        } else {
            format!("HTTP {status}: {detail}")
        });
    }
    let (body, truncated) = read_capped(&mut resp, MAX_BODY).await?;
    if truncated {
        return Err("Response is larger than 8 MiB; not a model list".to_string());
    }
    Ok(String::from_utf8_lossy(&body).into_owned())
}

/// Fetch the raw `/models` response of a provider. `api_key` is the provider's
/// `apiKey` field as written (literal or env-var name); pass an empty string
/// when the provider does not use one.
#[tauri::command]
pub async fn probe_models(
    base_url: String,
    api_key: String,
    api: String,
) -> Result<String, String> {
    let url = models_url(&base_url, &api)?;
    let key = resolve_api_key(&api_key, |name| std::env::var(name).ok())?;
    let headers = request_headers(key.as_deref(), &api)?;
    fetch(url, headers).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    /// One-shot HTTP server; returns its base URL and the raw request it saw.
    fn serve(status: &str, body: &'static str) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let status = status.to_owned();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap();
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (base, handle)
    }

    fn probe(base: &str, key: &str, api: &str) -> Result<String, String> {
        tauri::async_runtime::block_on(probe_models(
            base.to_owned(),
            key.to_owned(),
            api.to_owned(),
        ))
    }

    #[test]
    fn clients_build_with_and_without_proxy() {
        assert!(build_client(false).is_ok());
        assert!(build_client(true).is_ok());
    }

    #[test]
    fn happy_path_returns_body_and_sends_bearer() {
        let (base, request) = serve("200 OK", r#"{"data":[{"id":"m1"}]}"#);
        let body = probe(&base, "sk-test", "openai-completions").unwrap();
        assert_eq!(body, r#"{"data":[{"id":"m1"}]}"#);
        let request = request.join().unwrap().to_lowercase();
        assert!(request.starts_with("get /v1/models "));
        assert!(request.contains("authorization: bearer sk-test"));
        assert!(!request.contains("x-api-key"));
    }

    #[test]
    fn anthropic_sends_x_api_key_and_version() {
        let (base, request) = serve("200 OK", "{}");
        probe(&base, "sk-ant", API_ANTHROPIC).unwrap();
        let request = request.join().unwrap().to_lowercase();
        assert!(request.contains("x-api-key: sk-ant"));
        assert!(request.contains("anthropic-version: 2023-06-01"));
    }

    #[test]
    fn anthropic_without_key_still_sends_version_only() {
        let (base, request) = serve("200 OK", "{}");
        probe(&base, "", API_ANTHROPIC).unwrap();
        let request = request.join().unwrap().to_lowercase();
        assert!(request.contains("anthropic-version: 2023-06-01"));
        assert!(!request.contains("x-api-key"));
        assert!(!request.contains("authorization"));
    }

    #[test]
    fn empty_key_sends_no_credentials() {
        let (base, request) = serve("200 OK", "{}");
        probe(&base, "", "openai-completions").unwrap();
        let request = request.join().unwrap().to_lowercase();
        assert!(!request.contains("authorization"));
    }

    #[test]
    fn http_error_reports_status_and_char_safe_snippet() {
        let (base, request) = serve("401 Unauthorized", "无效的密钥");
        let err = probe(&base, "bad", "openai-completions").unwrap_err();
        let _ = request.join();
        assert!(err.starts_with("HTTP 401"), "{err}");
        assert!(err.contains("无效的密钥"));
        assert!(!err.contains("bad"));
    }

    #[test]
    fn connection_refused_is_an_error_without_secrets() {
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let err = probe(&format!("http://127.0.0.1:{port}/v1"), "sk-secret", "x").unwrap_err();
        assert!(!err.contains("sk-secret"));
        assert!(!err.contains("127.0.0.1"));
    }

    /// Needs internet: a real TLS handshake in a cold process. An unauthenticated
    /// request must come back as an HTTP-level answer (401), not a TLS failure.
    /// Run with `cargo test -- --ignored https_handshake`.
    #[test]
    #[ignore = "needs network access"]
    fn https_handshake_works_cold() {
        let err = probe("https://api.openai.com/v1", "", "openai-completions").unwrap_err();
        assert!(err.starts_with("HTTP 401"), "{err}");
    }

    #[test]
    fn command_keys_and_bad_urls_never_hit_the_network() {
        assert!(probe("http://127.0.0.1:1/v1", "!echo hi", "x").is_err());
        assert!(probe("ftp://x", "", "x").is_err());
        assert!(probe("http://127.0.0.1:1/v1", "bad\nkey", "x").is_err());
    }
}
