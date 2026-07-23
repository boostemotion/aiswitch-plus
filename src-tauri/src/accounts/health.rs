use std::{net::IpAddr, time::Instant};

use chrono::Utc;
use reqwest::{redirect::Policy, Client, RequestBuilder};
use serde::Serialize;
use url::Url;
use zeroize::Zeroizing;

use crate::{
    accounts::{
        decrypt_secret, load_or_create_account_key, AccountHealthCheck, StoredAccountSecret,
    },
    database::Database,
    error::AppError,
};

const HEALTH_TIMEOUT_SECONDS: u64 = 8;
const ANTHROPIC_VERSION: &str = "2023-06-01";

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HealthCheckCategory {
    Authenticated,
    AuthenticationRejected,
    TransportFailure,
    PolicyBlocked,
    EndpointUnsupported,
    UnexpectedResponse,
}

impl HealthCheckCategory {
    fn as_str(self) -> &'static str {
        match self {
            Self::Authenticated => "authenticated",
            Self::AuthenticationRejected => "authentication_rejected",
            Self::TransportFailure => "transport_failure",
            Self::PolicyBlocked => "policy_blocked",
            Self::EndpointUnsupported => "endpoint_unsupported",
            Self::UnexpectedResponse => "unexpected_response",
        }
    }
}

/// Executes exactly one user-initiated account check. It never reads response
/// bodies, follows redirects, retries, uses a proxy, or labels an account as alive/dead.
pub async fn check_account_health(
    db: &Database,
    account_id: &str,
) -> Result<AccountHealthCheck, AppError> {
    let stored = db
        .get_account_secret(account_id)?
        .ok_or_else(|| AppError::InvalidInput("账号不存在或没有可用的加密凭据".to_string()))?;
    if !stored.ownership_attested {
        return Err(AppError::InvalidInput(
            "必须确认账号归属或授权后才能执行手动检测".to_string(),
        ));
    }

    let endpoint = match resolve_endpoint(&stored.app_type, stored.endpoint_url.as_deref()) {
        Ok(endpoint) => endpoint,
        Err(category) => return save_result(db, account_id, category, None, None),
    };
    if !endpoint_is_safe(&endpoint).await {
        return save_result(
            db,
            account_id,
            HealthCheckCategory::PolicyBlocked,
            None,
            None,
        );
    }

    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(std::time::Duration::from_secs(HEALTH_TIMEOUT_SECONDS))
        .build()
        .map_err(|_| AppError::Config("无法建立账号检测客户端".to_string()))?;
    let key = load_or_create_account_key()?;
    let secret = Zeroizing::new(decrypt_secret(
        &key,
        &stored.account_id,
        &stored.credential_kind,
        &stored.encrypted,
    )?);
    let request = match authenticated_request(&client, &stored, endpoint, secret.as_str()) {
        Ok(request) => request,
        Err(category) => return save_result(db, account_id, category, None, None),
    };

    let start = Instant::now();
    let outcome = request.send().await;
    let duration_ms = Some(start.elapsed().as_millis().min(u64::MAX as u128) as u64);
    match outcome {
        Ok(response) => {
            let http_status = Some(response.status().as_u16());
            let category = match response.status().as_u16() {
                200..=299 => HealthCheckCategory::Authenticated,
                401 | 403 => HealthCheckCategory::AuthenticationRejected,
                _ => HealthCheckCategory::UnexpectedResponse,
            };
            save_result(db, account_id, category, http_status, duration_ms)
        }
        Err(_) => save_result(
            db,
            account_id,
            HealthCheckCategory::TransportFailure,
            None,
            duration_ms,
        ),
    }
}

fn authenticated_request(
    client: &Client,
    stored: &StoredAccountSecret,
    endpoint: Url,
    secret: &str,
) -> Result<RequestBuilder, HealthCheckCategory> {
    match (stored.app_type.as_str(), stored.credential_kind.as_str()) {
        ("claude" | "claude-desktop", "api_key") => Ok(client
            .get(endpoint)
            .header("x-api-key", secret)
            .header("anthropic-version", ANTHROPIC_VERSION)),
        ("claude" | "claude-desktop", "access_token" | "id_token") => {
            Ok(client.get(endpoint).bearer_auth(secret))
        }
        ("codex", "api_key" | "access_token" | "id_token") => {
            Ok(client.get(endpoint).bearer_auth(secret))
        }
        ("gemini" | "antigravity", "api_key") => {
            Ok(client.get(endpoint).header("x-goog-api-key", secret))
        }
        ("gemini" | "antigravity", "access_token" | "id_token") => {
            Ok(client.get(endpoint).bearer_auth(secret))
        }
        _ => Err(HealthCheckCategory::EndpointUnsupported),
    }
}

fn resolve_endpoint(app_type: &str, configured: Option<&str>) -> Result<Url, HealthCheckCategory> {
    let target = match configured {
        Some(value) => value,
        None => match app_type {
            "claude" | "claude-desktop" => "https://api.anthropic.com/v1/models",
            "codex" => "https://api.openai.com/v1/models",
            "gemini" | "antigravity" => "https://generativelanguage.googleapis.com/v1beta/models",
            _ => return Err(HealthCheckCategory::EndpointUnsupported),
        },
    };
    let endpoint = Url::parse(target).map_err(|_| HealthCheckCategory::PolicyBlocked)?;
    if endpoint_matches_account_type(&endpoint, app_type) {
        Ok(endpoint)
    } else {
        Err(HealthCheckCategory::EndpointUnsupported)
    }
}

fn endpoint_matches_account_type(endpoint: &Url, app_type: &str) -> bool {
    let Some(host) = endpoint.host_str() else {
        return false;
    };
    if endpoint.port().is_some() || endpoint.query().is_some() || endpoint.fragment().is_some() {
        return false;
    }
    match app_type {
        "claude" | "claude-desktop" => {
            host.eq_ignore_ascii_case("api.anthropic.com") && endpoint.path() == "/v1/models"
        }
        "codex" => host.eq_ignore_ascii_case("api.openai.com") && endpoint.path() == "/v1/models",
        "gemini" | "antigravity" => {
            host.eq_ignore_ascii_case("generativelanguage.googleapis.com")
                && matches!(endpoint.path(), "/v1/models" | "/v1beta/models")
        }
        _ => false,
    }
}

async fn endpoint_is_safe(url: &Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost")
        || host.ends_with(".localhost")
        || host.ends_with(".local")
    {
        return false;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return is_public_ip(ip);
    }
    let port = url.port_or_known_default().unwrap_or(443);
    match tokio::net::lookup_host((host, port)).await {
        Ok(addresses) => {
            let mut found = false;
            for address in addresses {
                found = true;
                if !is_public_ip(address.ip()) {
                    return false;
                }
            }
            found
        }
        Err(_) => false,
    }
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [first, second, third, _] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_unspecified()
                || ip.is_multicast()
                || first == 0
                || (first == 100 && (64..=127).contains(&second))
                || (first == 192 && (second == 0 || second == 2))
                || (first == 198 && (second == 18 || second == 19 || second == 51))
                || (first == 203 && second == 0 && third == 113)
                || first >= 240)
        }
        IpAddr::V6(ip) => {
            !(ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.is_unicast_link_local()
                || ((ip.segments()[0] & 0xfe00) == 0xfc00))
        }
    }
}

fn save_result(
    db: &Database,
    account_id: &str,
    category: HealthCheckCategory,
    http_status: Option<u16>,
    duration_ms: Option<u64>,
) -> Result<AccountHealthCheck, AppError> {
    let result = AccountHealthCheck {
        category: category.as_str().to_string(),
        http_status,
        duration_ms,
        checked_at: Utc::now().timestamp(),
    };
    db.save_account_health_check(account_id, &result)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::{endpoint_matches_account_type, is_public_ip};
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use url::Url;

    #[test]
    fn rejects_local_and_reserved_addresses() {
        assert!(!is_public_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(!is_public_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1))));
        assert!(!is_public_ip(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))));
        assert!(!is_public_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert!(!is_public_ip("fc00::1".parse().expect("valid ULA")));
        assert!(is_public_ip("1.1.1.1".parse().expect("public IP")));
    }

    #[test]
    fn only_accepts_recognized_official_endpoint_shapes() {
        assert!(endpoint_matches_account_type(
            &Url::parse("https://api.openai.com/v1/models").expect("valid URL"),
            "codex"
        ));
        assert!(!endpoint_matches_account_type(
            &Url::parse("https://example.test/v1/models").expect("valid URL"),
            "codex"
        ));
        assert!(!endpoint_matches_account_type(
            &Url::parse("https://api.openai.com/v1/models?key=secret").expect("valid URL"),
            "codex"
        ));
        assert!(!endpoint_matches_account_type(
            &Url::parse("https://api.openai.com/v1/arbitrary").expect("valid URL"),
            "codex"
        ));
    }
}
