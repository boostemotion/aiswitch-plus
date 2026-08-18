//! Google Antigravity OAuth 账号的订阅额度查询。
//!
//! 该服务使用 AIswitch+ 自己管理的 OAuth token，按账号查询 Antigravity
//! Cloud Code 的模型额度和周期额度，不读取或修改 Gemini CLI 的凭据文件。

use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};

use super::subscription::{CredentialStatus, QuotaTier, SubscriptionQuota};

const TOOL: &str = "antigravity_oauth";
const CLOUD_CODE_BASE_URL: &str = "https://cloudcode-pa.googleapis.com/v1internal";
const LOAD_CODE_ASSIST_PATH: &str = "loadCodeAssist";
const FETCH_AVAILABLE_MODELS_PATH: &str = "fetchAvailableModels";
const RETRIEVE_QUOTA_SUMMARY_PATH: &str = "retrieveUserQuotaSummary";
const USER_AGENT: &str = "antigravity/1.23.2 windows/amd64";
const MAX_RESPONSE_BYTES: usize = 512 * 1024;

#[derive(Debug, Deserialize)]
struct LoadCodeAssistResponse {
    #[serde(rename = "cloudaicompanionProject")]
    project: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct AvailableModelsResponse {
    #[serde(default)]
    models: HashMap<String, AvailableModel>,
}

#[derive(Debug, Deserialize)]
struct AvailableModel {
    #[serde(rename = "displayName")]
    display_name: Option<String>,
    #[serde(rename = "quotaInfo")]
    quota_info: Option<QuotaInfo>,
}

#[derive(Debug, Deserialize)]
struct QuotaInfo {
    #[serde(rename = "remainingFraction")]
    remaining_fraction: Option<f64>,
    #[serde(rename = "resetTime")]
    reset_time: Option<String>,
}

fn extract_project_id(value: &serde_json::Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            value.as_object().and_then(|object| {
                object
                    .get("id")
                    .or_else(|| object.get("projectId"))
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
            })
        })
}

fn model_tier_name(model_id: &str, display_name: Option<&str>) -> Option<&'static str> {
    let model_id = model_id.to_ascii_lowercase();
    let display_name = display_name.unwrap_or_default().to_ascii_lowercase();
    let haystack = format!("{model_id} {display_name}");

    if haystack.contains("claude") {
        Some("antigravity_claude")
    } else if haystack.contains("flash-lite") || haystack.contains("flash lite") {
        Some("gemini_flash_lite")
    } else if haystack.contains("flash") {
        Some("gemini_flash")
    } else if haystack.contains("pro") || haystack.contains("gemini") {
        Some("gemini_pro")
    } else {
        None
    }
}

fn summary_tier_name(bucket_id: &str, display_name: Option<&str>) -> Option<&'static str> {
    let bucket_id = bucket_id.to_ascii_lowercase();
    let display_name = display_name.unwrap_or_default().to_ascii_lowercase();
    let haystack = format!("{bucket_id} {display_name}");

    if haystack.contains("5h")
        || haystack.contains("5_hour")
        || haystack.contains("five_hour")
        || haystack.contains("session")
    {
        Some("five_hour")
    } else if haystack.contains("week") || haystack.contains("7d") || haystack.contains("seven_day")
    {
        Some("weekly_limit")
    } else {
        model_tier_name(bucket_id.as_str(), Some(display_name.as_str()))
    }
}

fn add_remaining(
    tiers: &mut BTreeMap<String, (f64, Option<String>)>,
    name: &str,
    remaining_fraction: f64,
    reset_time: Option<String>,
) {
    let remaining_fraction = remaining_fraction.clamp(0.0, 1.0);
    let entry = tiers
        .entry(name.to_string())
        .or_insert((remaining_fraction, reset_time.clone()));
    if remaining_fraction < entry.0 {
        entry.0 = remaining_fraction;
        if reset_time.is_some() {
            entry.1 = reset_time;
        }
    } else if entry.1.is_none() && reset_time.is_some() {
        entry.1 = reset_time;
    }
}

fn build_tiers(
    models: AvailableModelsResponse,
    summary: Option<&serde_json::Value>,
) -> Vec<QuotaTier> {
    let mut remaining_by_tier = BTreeMap::new();
    for (model_id, model) in models.models {
        let Some(quota_info) = model.quota_info else {
            continue;
        };
        let Some(remaining_fraction) = quota_info.remaining_fraction else {
            continue;
        };
        let Some(tier_name) = model_tier_name(&model_id, model.display_name.as_deref()) else {
            continue;
        };
        add_remaining(
            &mut remaining_by_tier,
            tier_name,
            remaining_fraction,
            quota_info.reset_time,
        );
    }

    if let Some(groups) = summary
        .and_then(|value| value.get("groups"))
        .and_then(serde_json::Value::as_array)
    {
        for group in groups {
            let Some(buckets) = group.get("buckets").and_then(serde_json::Value::as_array) else {
                continue;
            };
            for bucket in buckets {
                let Some(bucket_id) = bucket.get("bucketId").and_then(serde_json::Value::as_str)
                else {
                    continue;
                };
                let Some(remaining_fraction) = bucket
                    .get("remainingFraction")
                    .and_then(serde_json::Value::as_f64)
                else {
                    continue;
                };
                let display_name = bucket
                    .get("displayName")
                    .and_then(serde_json::Value::as_str);
                let Some(tier_name) = summary_tier_name(bucket_id, display_name) else {
                    continue;
                };
                add_remaining(
                    &mut remaining_by_tier,
                    tier_name,
                    remaining_fraction,
                    bucket
                        .get("resetTime")
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_string),
                );
            }
        }
    }

    let sort_order = |name: &str| match name {
        "five_hour" => 0,
        "weekly_limit" => 1,
        "gemini_pro" => 2,
        "gemini_flash" => 3,
        "gemini_flash_lite" => 4,
        "antigravity_claude" => 5,
        _ => 6,
    };
    let mut tiers: Vec<_> = remaining_by_tier
        .into_iter()
        .map(|(name, (remaining, resets_at))| QuotaTier {
            name,
            utilization: (1.0 - remaining) * 100.0,
            resets_at,
            used_value_usd: None,
            max_value_usd: None,
        })
        .collect();
    tiers.sort_by_key(|tier| sort_order(&tier.name));
    tiers
}

async fn read_bounded_response(response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
    {
        return Err("Antigravity 额度响应超过大小限制".to_string());
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| format!("读取 Antigravity 额度响应失败: {error}"))?;
    if body.len() > MAX_RESPONSE_BYTES {
        return Err("Antigravity 额度响应超过大小限制".to_string());
    }
    Ok(body.to_vec())
}

fn http_status_quota(status: reqwest::StatusCode, action: &str) -> SubscriptionQuota {
    let credential_status = if status == reqwest::StatusCode::UNAUTHORIZED
        || status == reqwest::StatusCode::FORBIDDEN
    {
        CredentialStatus::Expired
    } else {
        CredentialStatus::Valid
    };
    SubscriptionQuota::error(
        TOOL,
        credential_status,
        format!("Antigravity {action} failed (HTTP {status})"),
    )
}

pub async fn query_antigravity_quota(
    access_token: &str,
    project_id: Option<&str>,
) -> Result<SubscriptionQuota, String> {
    let client = crate::proxy::http_client::get();
    let mut load_payload = serde_json::json!({
        "metadata": {
            "ideType": "ANTIGRAVITY",
            "ideVersion": "1.23.2",
            "ideName": "antigravity"
        }
    });
    if let Some(project_id) = project_id.filter(|value| !value.trim().is_empty()) {
        load_payload["cloudaicompanionProject"] = serde_json::Value::String(project_id.to_string());
    }

    let load_response = client
        .post(format!("{CLOUD_CODE_BASE_URL}:{LOAD_CODE_ASSIST_PATH}"))
        .bearer_auth(access_token)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&load_payload)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|error| format!("Antigravity loadCodeAssist network error: {error}"))?;
    let load_status = load_response.status();
    let load_body = read_bounded_response(load_response).await?;
    if !load_status.is_success() {
        return Ok(http_status_quota(load_status, "loadCodeAssist"));
    }
    let load_data: LoadCodeAssistResponse = serde_json::from_slice(&load_body)
        .map_err(|error| format!("解析 Antigravity loadCodeAssist 响应失败: {error}"))?;
    let effective_project_id = load_data
        .project
        .as_ref()
        .and_then(extract_project_id)
        .or_else(|| project_id.map(str::to_string));
    let quota_payload = effective_project_id
        .as_deref()
        .map(|project| serde_json::json!({ "project": project }))
        .unwrap_or_else(|| serde_json::json!({}));

    let models_response = client
        .post(format!(
            "{CLOUD_CODE_BASE_URL}:{FETCH_AVAILABLE_MODELS_PATH}"
        ))
        .bearer_auth(access_token)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&quota_payload)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|error| format!("Antigravity fetchAvailableModels network error: {error}"))?;
    let models_status = models_response.status();
    let models_body = read_bounded_response(models_response).await?;
    if !models_status.is_success() {
        return Ok(http_status_quota(models_status, "fetchAvailableModels"));
    }
    let models: AvailableModelsResponse = serde_json::from_slice(&models_body)
        .map_err(|error| format!("解析 Antigravity 模型额度响应失败: {error}"))?;

    let summary_response = client
        .post(format!(
            "{CLOUD_CODE_BASE_URL}:{RETRIEVE_QUOTA_SUMMARY_PATH}"
        ))
        .bearer_auth(access_token)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&quota_payload)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await;
    let summary = match summary_response {
        Ok(response) if response.status().is_success() => {
            let body = read_bounded_response(response).await?;
            serde_json::from_slice::<serde_json::Value>(&body).ok()
        }
        _ => None,
    };

    Ok(SubscriptionQuota {
        tool: TOOL.to_string(),
        credential_status: CredentialStatus::Valid,
        credential_message: None,
        success: true,
        tiers: build_tiers(models, summary.as_ref()),
        extra_usage: None,
        error: None,
        queried_at: Some(super::subscription::now_millis_for_tests_and_services()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_categories_are_stable() {
        assert_eq!(model_tier_name("gemini-2.5-pro", None), Some("gemini_pro"));
        assert_eq!(
            model_tier_name("gemini-2.5-flash-lite", None),
            Some("gemini_flash_lite")
        );
        assert_eq!(
            model_tier_name("claude-sonnet-4", None),
            Some("antigravity_claude")
        );
    }

    #[test]
    fn remaining_fraction_becomes_used_percentage() {
        let models = AvailableModelsResponse {
            models: HashMap::new(),
        };
        let result = build_tiers(
            models,
            Some(&serde_json::json!({
                "groups": [{"buckets": [{"bucketId": "gemini_pro", "remainingFraction": 0.25}]}]
            })),
        );
        assert_eq!(result[0].utilization, 75.0);
    }
}
