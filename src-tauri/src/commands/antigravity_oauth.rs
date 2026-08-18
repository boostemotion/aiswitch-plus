//! Tauri commands for Google Antigravity OAuth.

use crate::proxy::providers::antigravity_oauth_auth::{
    AntigravityOAuthAccount, AntigravityOAuthManager, AntigravityOAuthStartResponse,
    AntigravityOAuthStatus,
};
use crate::services::subscription::{CredentialStatus, SubscriptionQuota};
use crate::services::subscription_antigravity::query_antigravity_quota;
use std::sync::Arc;
use tauri::State;
use tokio::sync::RwLock;

pub struct AntigravityOAuthState(pub Arc<RwLock<AntigravityOAuthManager>>);

#[tauri::command(rename_all = "camelCase")]
pub async fn antigravity_oauth_start_login(
    state: State<'_, AntigravityOAuthState>,
) -> Result<AntigravityOAuthStartResponse, String> {
    state.0.read().await.start_login().await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn antigravity_oauth_wait_for_login(
    state: State<'_, AntigravityOAuthState>,
) -> Result<AntigravityOAuthAccount, String> {
    state.0.read().await.wait_for_login().await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn antigravity_oauth_cancel_login(
    state: State<'_, AntigravityOAuthState>,
) -> Result<(), String> {
    state.0.read().await.cancel_login().await;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn antigravity_oauth_get_status(
    state: State<'_, AntigravityOAuthState>,
) -> Result<AntigravityOAuthStatus, String> {
    Ok(state.0.read().await.get_status().await)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn antigravity_oauth_remove_account(
    account_id: String,
    state: State<'_, AntigravityOAuthState>,
) -> Result<(), String> {
    state.0.read().await.remove_account(&account_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn antigravity_oauth_set_default_account(
    account_id: String,
    state: State<'_, AntigravityOAuthState>,
) -> Result<(), String> {
    state.0.read().await.set_default_account(&account_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn antigravity_oauth_logout(
    state: State<'_, AntigravityOAuthState>,
) -> Result<(), String> {
    state.0.read().await.clear_auth().await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn get_antigravity_oauth_quota(
    account_id: Option<String>,
    state: State<'_, AntigravityOAuthState>,
) -> Result<SubscriptionQuota, String> {
    let manager = state.0.read().await;
    let resolved_id = account_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .or(manager.default_account_id().await);
    let Some(account_id) = resolved_id else {
        return Ok(SubscriptionQuota::not_found("antigravity_oauth"));
    };
    let token = match manager.get_valid_token_for_account(&account_id).await {
        Ok(token) => token,
        Err(error) => {
            return Ok(SubscriptionQuota::error(
                "antigravity_oauth",
                CredentialStatus::Expired,
                format!("Antigravity OAuth token unavailable: {error}"),
            ));
        }
    };
    let project_id = manager.project_id_for_account(&account_id).await?;
    query_antigravity_quota(&token, project_id.as_deref()).await
}
