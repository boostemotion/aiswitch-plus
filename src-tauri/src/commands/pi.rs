use super::run_db_task;
use crate::app_config::AppType;
use crate::provider::UsageScript;
use crate::services::pi_state::{PiCurrentState, PiStateService};
use crate::services::ProviderService;
use crate::session_manager::providers::pi::PiSessionDiscovery;
use crate::store::AppState;
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::str::FromStr;
use tauri::State;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PiModelMetadata {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_efforts: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_modalities: Option<Vec<String>>,
}

#[tauri::command]
pub(crate) async fn get_pi_current_state(
    state: State<'_, AppState>,
) -> Result<PiCurrentState, String> {
    run_db_task(&state, |state| {
        PiStateService::current(state).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_pi_provider_usage_script(
    state: State<'_, AppState>,
    app: String,
    id: String,
    #[allow(non_snake_case)] usageScript: UsageScript,
) -> Result<bool, String> {
    let app_type = AppType::from_str(&app)?;
    run_db_task(&state, move |state| {
        ProviderService::update_pi_usage_script(state, app_type, &id, usageScript)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) fn get_pi_session_discovery() -> PiSessionDiscovery {
    crate::session_manager::providers::pi::session_discovery()
}

/// Parameters already verified in Pi's live `models.json` for the same endpoint.
///
/// OpenCode's provider `/models` endpoint often reports only an ID. Matching the
/// live Pi model lets AIswitch+ reuse its `thinkingLevelMap` without asking the
/// user to edit OpenCode JSON or guessing which effort values the relay accepts.
#[tauri::command]
pub(crate) fn get_pi_model_metadata(base_url: String) -> Result<Vec<PiModelMetadata>, String> {
    let Some(target) = normalized_endpoint(&base_url) else {
        return Ok(Vec::new());
    };
    let providers =
        crate::pi_config::read_pi_native_providers().map_err(|error| error.to_string())?;
    let mut found = BTreeMap::<String, PiModelMetadata>::new();
    for provider in providers.values() {
        collect_pi_model_metadata(provider, &target, &mut found);
    }
    Ok(found.into_values().collect())
}

fn normalized_endpoint(value: &str) -> Option<String> {
    let mut url = url::Url::parse(value.trim()).ok()?;
    url.set_fragment(None);
    Some(url.to_string().trim_end_matches('/').to_string())
}

fn endpoint_for_model<'a>(provider: &'a Map<String, Value>, model: &'a Value) -> Option<&'a str> {
    model
        .get("baseUrl")
        .and_then(Value::as_str)
        .or_else(|| provider.get("baseUrl").and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn collect_pi_model_metadata(
    provider: &Value,
    target: &str,
    found: &mut BTreeMap<String, PiModelMetadata>,
) {
    let Some(provider) = provider.as_object() else {
        return;
    };
    let Some(models) = provider.get("models").and_then(Value::as_array) else {
        return;
    };
    for model in models {
        let Some(id) = model
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let Some(endpoint) = endpoint_for_model(provider, model).and_then(normalized_endpoint)
        else {
            continue;
        };
        if endpoint != target {
            continue;
        }
        found.entry(id.to_string()).or_insert_with(|| {
            let efforts = pi_reasoning_efforts(model);
            PiModelMetadata {
                id: id.to_string(),
                context_window: model.get("contextWindow").and_then(Value::as_u64),
                max_output_tokens: model.get("maxTokens").and_then(Value::as_u64),
                reasoning: model
                    .get("reasoning")
                    .and_then(Value::as_bool)
                    .or_else(|| (!efforts.is_empty()).then_some(true)),
                reasoning_efforts: (!efforts.is_empty()).then_some(efforts),
                input_modalities: string_list(model.get("input")),
            }
        });
    }
}

fn string_list(value: Option<&Value>) -> Option<Vec<String>> {
    let values = value?.as_array()?;
    let list = values
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_ascii_lowercase)
        .collect::<Vec<_>>();
    (!list.is_empty()).then_some(list)
}

fn pi_reasoning_efforts(model: &Value) -> Vec<String> {
    const ORDER: &[&str] = &["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    let mut levels = Vec::new();
    if let Some(map) = model.get("thinkingLevelMap").and_then(Value::as_object) {
        for level in ORDER {
            let Some(mapped) = map.get(*level).and_then(Value::as_str) else {
                continue;
            };
            if mapped.trim().is_empty() {
                continue;
            }
            levels.push(if *level == "off" {
                "none".to_string()
            } else {
                (*level).to_string()
            });
        }
    }
    if levels.is_empty() {
        if let Some(efforts) = string_list(model.get("reasoningEfforts")) {
            levels.extend(efforts);
        }
    }
    levels.sort_by_key(|level| {
        if level == "none" {
            0
        } else {
            ORDER
                .iter()
                .position(|candidate| *candidate == level)
                .unwrap_or(usize::MAX)
        }
    });
    levels.dedup();
    levels
}

#[cfg(test)]
mod metadata_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_matching_pi_models_and_maps_thinking_levels() {
        let provider = json!({
            "baseUrl": "https://api.commandcode.ai/provider/v1/",
            "models": [{
                "id": "deepseek/deepseek-v4.1-flash",
                "reasoning": true,
                "input": ["text", "image"],
                "contextWindow": 1000000,
                "maxTokens": 384000,
                "thinkingLevelMap": {
                    "off": null,
                    "minimal": null,
                    "low": "low",
                    "medium": null,
                    "high": "high",
                    "xhigh": "xhigh",
                    "max": "max"
                }
            }]
        });
        let target = normalized_endpoint("https://api.commandcode.ai/provider/v1").unwrap();
        let mut found = BTreeMap::new();
        collect_pi_model_metadata(&provider, &target, &mut found);
        assert_eq!(
            found.get("deepseek/deepseek-v4.1-flash"),
            Some(&PiModelMetadata {
                id: "deepseek/deepseek-v4.1-flash".into(),
                context_window: Some(1_000_000),
                max_output_tokens: Some(384_000),
                reasoning: Some(true),
                reasoning_efforts: Some(vec![
                    "low".into(),
                    "high".into(),
                    "xhigh".into(),
                    "max".into(),
                ]),
                input_modalities: Some(vec!["text".into(), "image".into()]),
            })
        );
    }

    #[test]
    fn ignores_models_from_other_endpoints() {
        let provider = json!({
            "baseUrl": "https://other.example/v1",
            "models": [{"id": "not-mine", "reasoning": true}]
        });
        let target = normalized_endpoint("https://api.commandcode.ai/provider/v1").unwrap();
        let mut found = BTreeMap::new();
        collect_pi_model_metadata(&provider, &target, &mut found);
        assert!(found.is_empty());
    }
}
