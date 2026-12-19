//! CommandCode Provider API session-ID compatibility.
//!
//! Starting 2026-12-23 00:00 UTC, GOAT/Pro/Max Provider API requests need a
//! stable per-conversation session ID on `/v1/chat/completions`,
//! `/v1/responses`, and `/v1/messages`. Codex, Claude Code, OpenCode,
//! oh-my-pi, and Pi on `/v1/responses` already send an accepted header. The
//! remaining supported clients need an explicit compatibility switch in their
//! provider configuration:
//!
//! - Pi (Chat Completions / Anthropic Messages): `compat.sendSessionAffinityHeaders`
//! - Hermes: `session_affinity_header: CommandCode-Session-Id`
//! - OpenClaw: `compat.sendSessionAffinityHeaders` on each model
//! - DeepSeek Harness pi-ai: `compat.promptCacheKeyMode: enabled`
//!
//! Apply these switches only at the live-config write boundary so explicit
//! user values win and unrelated configurations stay untouched.

use crate::app_config::AppType;
use serde_json::{Map, Value};
use url::Url;

const COMMANDCODE_HOST: &str = "api.commandcode.ai";
const SESSION_HEADER: &str = "CommandCode-Session-Id";

/// Whether an authority (host or host:port) points at CommandCode's API host.
pub(crate) fn is_commandcode_host(host: &str) -> bool {
    let host = host.trim();
    if host.is_empty() {
        return false;
    }
    let host = match host.rsplit_once(':') {
        Some((head, port))
            if !head.is_empty()
                && !port.is_empty()
                && port.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            head
        }
        _ => host,
    };
    host.trim_matches(['[', ']'])
        .eq_ignore_ascii_case(COMMANDCODE_HOST)
}

/// Whether a configured provider endpoint belongs to CommandCode's `/provider`
/// API rather than a relay or another `commandcode.ai` path.
pub(crate) fn is_commandcode_endpoint(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.host_str().is_some_and(|host| is_commandcode_host(host))
    {
        return false;
    }
    let path = url.path().trim_end_matches('/');
    path == "/provider" || path.starts_with("/provider/")
}

/// Add only the CommandCode session-ID switch a client requires, preserving
/// everything already present in the configuration.
pub(crate) fn apply(app_type: &AppType, config: &mut Value) {
    match app_type {
        AppType::Pi => apply_pi(config),
        AppType::Hermes => apply_hermes(config),
        AppType::OpenClaw => apply_openclaw(config),
        AppType::Dsh => apply_dsh(config),
        _ => {}
    }
}

fn apply_pi(config: &mut Value) {
    let Some(obj) = config.as_object_mut() else {
        return;
    };
    let provider_base = obj
        .get("baseUrl")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let provider_api = obj.get("api").and_then(Value::as_str).map(str::to_owned);

    // Pi already sends `session-id` for the Responses API. Chat Completions
    // and Anthropic Messages only send affinity headers when opted in.
    let provider_needs_affinity = provider_base
        .as_deref()
        .is_some_and(is_commandcode_endpoint)
        && matches!(
            provider_api.as_deref(),
            Some("openai-completions" | "anthropic-messages")
        );
    if provider_needs_affinity {
        ensure_compat_value(obj, "sendSessionAffinityHeaders", Value::Bool(true));
        return;
    }

    let Some(models) = obj.get_mut("models").and_then(Value::as_array_mut) else {
        return;
    };
    for model in models {
        let Some(model_obj) = model.as_object_mut() else {
            continue;
        };
        let base = model_obj
            .get("baseUrl")
            .and_then(Value::as_str)
            .or(provider_base.as_deref());
        let api = model_obj
            .get("api")
            .and_then(Value::as_str)
            .or(provider_api.as_deref());
        if base.is_some_and(is_commandcode_endpoint)
            && matches!(api, Some("openai-completions" | "anthropic-messages"))
        {
            ensure_compat_value(model_obj, "sendSessionAffinityHeaders", Value::Bool(true));
        }
    }
}

fn apply_hermes(config: &mut Value) {
    let Some(obj) = config.as_object_mut() else {
        return;
    };
    let base = obj
        .get("base_url")
        .and_then(Value::as_str)
        .or_else(|| obj.get("api").and_then(Value::as_str))
        .map(str::to_owned);
    if !base.as_deref().is_some_and(is_commandcode_endpoint) {
        return;
    }
    let already_set = obj
        .get("session_affinity_header")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.trim().is_empty());
    if !already_set {
        obj.insert(
            "session_affinity_header".to_string(),
            Value::String(SESSION_HEADER.to_string()),
        );
    }
}

fn apply_openclaw(config: &mut Value) {
    let Some(obj) = config.as_object_mut() else {
        return;
    };
    if !obj
        .get("baseUrl")
        .and_then(Value::as_str)
        .is_some_and(is_commandcode_endpoint)
    {
        return;
    }
    let Some(models) = obj.get_mut("models").and_then(Value::as_array_mut) else {
        return;
    };
    for model in models {
        if let Some(model_obj) = model.as_object_mut() {
            ensure_compat_value(model_obj, "sendSessionAffinityHeaders", Value::Bool(true));
        }
    }
}

fn apply_dsh(config: &mut Value) {
    let Some(obj) = config.as_object_mut() else {
        return;
    };
    let base = obj
        .get("options")
        .and_then(|options| options.get("baseURL"))
        .and_then(Value::as_str)
        .or_else(|| obj.get("baseURL").and_then(Value::as_str))
        .map(str::to_owned);
    if !base.as_deref().is_some_and(is_commandcode_endpoint) {
        return;
    }
    // DSH's pi-ai adapter offers promptCacheKeyMode on its OpenAI wire
    // protocols (0.3.0+); Anthropic Messages does not expose that switch.
    if !matches!(
        obj.get("api").and_then(Value::as_str),
        Some("openai-completions" | "openai-responses")
    ) {
        return;
    }
    ensure_compat_value(
        obj,
        "promptCacheKeyMode",
        Value::String("enabled".to_string()),
    );
}

fn ensure_compat_value(obj: &mut Map<String, Value>, key: &str, value: Value) {
    match obj.get_mut("compat") {
        Some(Value::Object(compat)) => {
            if !compat.contains_key(key) {
                compat.insert(key.to_string(), value);
            }
        }
        None => {
            let mut compat = Map::new();
            compat.insert(key.to_string(), value);
            obj.insert("compat".to_string(), Value::Object(compat));
        }
        Some(_) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn recognises_commandcode_provider_endpoints_only() {
        for endpoint in [
            "https://api.commandcode.ai/provider",
            "https://api.commandcode.ai/provider/",
            "https://api.commandcode.ai/provider/v1",
            "https://api.commandcode.ai/provider/v1/chat/completions",
            "http://API.COMMANDCODE.AI:443/provider/v1",
        ] {
            assert!(is_commandcode_endpoint(endpoint), "{endpoint}");
        }
        for endpoint in [
            "https://commandcode.ai/provider/v1",
            "https://api.commandcode.ai/providers",
            "https://api.commandcode.ai/provider-v2",
            "https://relay.example.com/api.commandcode.ai/provider/v1",
            "not a url",
        ] {
            assert!(!is_commandcode_endpoint(endpoint), "{endpoint}");
        }
        assert!(is_commandcode_host("API.CommandCode.ai"));
        assert!(is_commandcode_host("api.commandcode.ai:443"));
        assert!(!is_commandcode_host("commandcode.ai"));
    }

    #[test]
    fn pi_chat_and_messages_opt_in_without_overwriting_existing_compat() {
        let mut chat = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1",
            "api": "openai-completions",
            "compat": {"supportsStore": false}
        });
        apply(&AppType::Pi, &mut chat);
        assert_eq!(chat["compat"]["sendSessionAffinityHeaders"], json!(true));
        assert_eq!(chat["compat"]["supportsStore"], json!(false));

        let mut messages = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1",
            "api": "anthropic-messages"
        });
        apply(&AppType::Pi, &mut messages);
        assert_eq!(
            messages["compat"]["sendSessionAffinityHeaders"],
            json!(true)
        );

        let mut opted_out = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1",
            "api": "openai-completions",
            "compat": {"sendSessionAffinityHeaders": false}
        });
        apply(&AppType::Pi, &mut opted_out);
        assert_eq!(
            opted_out["compat"]["sendSessionAffinityHeaders"],
            json!(false)
        );
    }

    #[test]
    fn pi_responses_and_non_commandcode_providers_remain_untouched() {
        let mut responses = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1",
            "api": "openai-responses"
        });
        apply(&AppType::Pi, &mut responses);
        assert!(responses.get("compat").is_none());

        let mut other = json!({
            "baseUrl": "https://api.example.com/v1",
            "api": "openai-completions"
        });
        apply(&AppType::Pi, &mut other);
        assert!(other.get("compat").is_none());
    }

    #[test]
    fn pi_model_override_gets_its_own_compat() {
        let mut config = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1",
            "api": "openai-responses",
            "models": [{
                "id": "chat-model",
                "api": "openai-completions"
            }]
        });
        apply(&AppType::Pi, &mut config);
        assert!(config.get("compat").is_none());
        assert_eq!(
            config["models"][0]["compat"]["sendSessionAffinityHeaders"],
            json!(true)
        );
    }

    #[test]
    fn hermes_gets_session_affinity_header_unless_already_configured() {
        let mut config = json!({
            "name": "com",
            "base_url": "https://api.commandcode.ai/provider/v1",
            "api_mode": "chat_completions"
        });
        apply(&AppType::Hermes, &mut config);
        assert_eq!(config["session_affinity_header"], json!(SESSION_HEADER));

        let mut custom = json!({
            "base_url": "https://api.commandcode.ai/provider/v1",
            "session_affinity_header": "X-Custom-Session"
        });
        apply(&AppType::Hermes, &mut custom);
        assert_eq!(custom["session_affinity_header"], json!("X-Custom-Session"));
    }

    #[test]
    fn openclaw_gets_model_compat_and_preserves_existing_values() {
        let mut config = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1",
            "api": "openai-completions",
            "models": [
                {"id": "m1", "name": "M1", "compat": {"supportsStore": false}},
                {"id": "m2", "name": "M2", "compat": {"sendSessionAffinityHeaders": false}}
            ]
        });
        apply(&AppType::OpenClaw, &mut config);
        assert_eq!(
            config["models"][0]["compat"]["sendSessionAffinityHeaders"],
            json!(true)
        );
        assert_eq!(config["models"][0]["compat"]["supportsStore"], json!(false));
        assert_eq!(
            config["models"][1]["compat"]["sendSessionAffinityHeaders"],
            json!(false)
        );
    }

    #[test]
    fn dsh_enables_prompt_cache_key_only_on_supported_openai_protocols() {
        for api in ["openai-completions", "openai-responses"] {
            let mut config = json!({
                "api": api,
                "options": {"baseURL": "https://api.commandcode.ai/provider/v1"},
                "compat": {"supportsStore": false}
            });
            apply(&AppType::Dsh, &mut config);
            assert_eq!(
                config["compat"]["promptCacheKeyMode"],
                json!("enabled"),
                "{api}"
            );
            assert_eq!(config["compat"]["supportsStore"], json!(false), "{api}");
        }

        let mut anthropic = json!({
            "api": "anthropic-messages",
            "options": {"baseURL": "https://api.commandcode.ai/provider/v1"}
        });
        apply(&AppType::Dsh, &mut anthropic);
        assert!(anthropic.get("compat").is_none());

        let mut explicit = json!({
            "api": "openai-completions",
            "options": {"baseURL": "https://api.commandcode.ai/provider/v1"},
            "compat": {"promptCacheKeyMode": "auto"}
        });
        apply(&AppType::Dsh, &mut explicit);
        assert_eq!(explicit["compat"]["promptCacheKeyMode"], json!("auto"));
    }

    #[test]
    fn unrelated_apps_are_not_modified() {
        let mut config = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1",
            "api": "openai-completions"
        });
        apply(&AppType::OpenCode, &mut config);
        assert_eq!(
            config,
            json!({
                "baseUrl": "https://api.commandcode.ai/provider/v1",
                "api": "openai-completions"
            })
        );
    }
}
