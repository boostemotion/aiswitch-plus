//! Google Antigravity OAuth authentication.
//!
//! Antigravity uses a browser-based Google authorization-code flow.  Its
//! active credential is also consumed by the native CLI from the Windows
//! Credential Manager entry `gemini:antigravity`, so the selected account is
//! synchronized there after login, refresh, and account switching.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch, Mutex, RwLock};
use tokio::time::{timeout, Duration};
use url::Url;

const AUTHORIZE_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const CLOUD_CODE_URL: &str = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const CLIENT_ID: &str = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const CLIENT_SECRET: &str = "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";
const OAUTH_SCOPES: &str = "openid https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/cclog https://www.googleapis.com/auth/experimentsandconfigs";
const ANTIGRAVITY_USER_AGENT: &str = "antigravity/1.23.2 windows/amd64";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_HTTP_REQUEST_BYTES: usize = 32 * 1024;
const MAX_OAUTH_RESPONSE_BYTES: usize = 64 * 1024;
const TOKEN_REFRESH_BUFFER_MS: i64 = 60_000;
const TOKEN_SERVICE: &str = "io.github.aiswitch.antigravity.oauth";

#[derive(Debug, Clone, Serialize)]
pub struct AntigravityOAuthAccount {
    pub id: String,
    pub login: String,
    pub avatar_url: Option<String>,
    pub authenticated_at: i64,
    pub requires_reauth: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AntigravityOAuthStatus {
    pub accounts: Vec<AntigravityOAuthAccount>,
    pub default_account_id: Option<String>,
    pub authenticated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AntigravityOAuthStartResponse {
    pub authorization_url: String,
    pub expires_in: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAccount {
    account_id: String,
    login: String,
    avatar_url: Option<String>,
    authenticated_at: i64,
    project_id: Option<String>,
    #[serde(default)]
    requires_reauth: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StoredAccounts {
    #[serde(default)]
    accounts: HashMap<String, StoredAccount>,
    #[serde(default)]
    default_account_id: Option<String>,
}

#[derive(Debug, Clone)]
struct AccountData {
    account_id: String,
    login: String,
    avatar_url: Option<String>,
    authenticated_at: i64,
    project_id: Option<String>,
    refresh_token: String,
    requires_reauth: bool,
}

#[derive(Debug, Clone)]
struct CachedAccessToken {
    token: String,
    expires_at_ms: i64,
}

#[derive(Debug)]
struct PendingLogin {
    cancel_tx: watch::Sender<bool>,
    result_rx: Option<oneshot::Receiver<Result<AntigravityOAuthAccount, String>>>,
}

#[derive(Debug, Deserialize)]
struct OAuthTokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct GoogleUserInfo {
    #[serde(default)]
    id: Option<String>,
    email: String,
    #[serde(default)]
    picture: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LoadCodeAssistResponse {
    #[serde(rename = "cloudaicompanionProject")]
    cloud_ai_companion_project: Option<serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct AntigravityOAuthManager {
    accounts: Arc<RwLock<HashMap<String, AccountData>>>,
    default_account_id: Arc<RwLock<Option<String>>>,
    access_tokens: Arc<RwLock<HashMap<String, CachedAccessToken>>>,
    pending_login: Arc<Mutex<Option<PendingLogin>>>,
    mutation_lock: Arc<Mutex<()>>,
    storage_path: PathBuf,
}

impl AntigravityOAuthManager {
    pub fn new(data_dir: PathBuf) -> Self {
        let manager = Self {
            accounts: Arc::new(RwLock::new(HashMap::new())),
            default_account_id: Arc::new(RwLock::new(None)),
            access_tokens: Arc::new(RwLock::new(HashMap::new())),
            pending_login: Arc::new(Mutex::new(None)),
            mutation_lock: Arc::new(Mutex::new(())),
            storage_path: data_dir.join("antigravity_oauth_auth.json"),
        };

        if let Err(error) = manager.load_from_disk_sync() {
            log::warn!("[AntigravityOAuth] 加载账号存储失败: {error}");
        }
        manager
    }

    pub async fn start_login(&self) -> Result<AntigravityOAuthStartResponse, String> {
        let mut pending_guard = self.pending_login.lock().await;
        if pending_guard.is_some() {
            return Err("已有 Antigravity 登录正在进行，请先取消当前登录".to_string());
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|error| format!("无法启动 Antigravity OAuth 回调: {error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("无法获取 OAuth 回调端口: {error}"))?
            .port();
        let redirect_uri = format!("http://localhost:{port}/oauth-callback");
        let state = uuid::Uuid::new_v4().to_string();
        let code_verifier = format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
        let challenge = code_challenge(&code_verifier);
        let authorization_url = build_authorization_url(&redirect_uri, &state, &challenge)?;

        let (cancel_tx, cancel_rx) = watch::channel(false);
        let (result_tx, result_rx) = oneshot::channel();
        let manager = self.clone();
        tokio::spawn(async move {
            run_callback_listener(
                listener,
                redirect_uri,
                state,
                code_verifier,
                manager,
                result_tx,
                cancel_rx,
            )
            .await;
        });

        *pending_guard = Some(PendingLogin {
            cancel_tx,
            result_rx: Some(result_rx),
        });

        Ok(AntigravityOAuthStartResponse {
            authorization_url,
            expires_in: LOGIN_TIMEOUT.as_secs(),
        })
    }

    pub async fn wait_for_login(&self) -> Result<AntigravityOAuthAccount, String> {
        let receiver = {
            let mut pending = self.pending_login.lock().await;
            pending
                .as_mut()
                .and_then(|entry| entry.result_rx.take())
                .ok_or_else(|| "没有正在等待的 Antigravity 登录".to_string())?
        };

        let result = receiver
            .await
            .map_err(|_| "Antigravity 登录流程已意外结束".to_string())?;
        self.pending_login.lock().await.take();
        result
    }

    pub async fn cancel_login(&self) {
        if let Some(pending) = self.pending_login.lock().await.take() {
            let _ = pending.cancel_tx.send(true);
        }
    }

    pub async fn get_status(&self) -> AntigravityOAuthStatus {
        let accounts = self.accounts.read().await.clone();
        let default_account_id = self.resolve_default_account_id(&accounts).await;
        let account_list = sorted_accounts(&accounts, default_account_id.as_deref());
        AntigravityOAuthStatus {
            authenticated: default_account_id.is_some(),
            default_account_id,
            accounts: account_list,
        }
    }

    pub async fn default_account_id(&self) -> Option<String> {
        let accounts = self.accounts.read().await;
        self.resolve_default_account_id(&accounts).await
    }

    pub async fn project_id_for_account(&self, account_id: &str) -> Result<Option<String>, String> {
        self.accounts
            .read()
            .await
            .get(account_id)
            .map(|account| account.project_id.clone())
            .ok_or_else(|| format!("Antigravity 账号不存在: {account_id}"))
    }

    pub async fn remove_account(&self, account_id: &str) -> Result<(), String> {
        let _guard = self.mutation_lock.lock().await;
        let mut accounts = self.accounts.read().await.clone();
        if accounts.remove(account_id).is_none() {
            return Err(format!("Antigravity 账号不存在: {account_id}"));
        }
        delete_refresh_token(account_id);
        let current_default = self.default_account_id.read().await.clone();
        let next_default = if current_default.as_deref() == Some(account_id) {
            fallback_default(&accounts)
        } else {
            current_default.filter(|id| accounts.contains_key(id))
        };
        self.persist_and_commit(accounts, next_default.clone())
            .await?;
        drop(_guard);
        self.sync_system_credential(next_default.as_deref()).await
    }

    pub async fn set_default_account(&self, account_id: &str) -> Result<(), String> {
        {
            let _guard = self.mutation_lock.lock().await;
            let accounts = self.accounts.read().await.clone();
            let account = accounts
                .get(account_id)
                .ok_or_else(|| format!("Antigravity 账号不存在: {account_id}"))?;
            if account.requires_reauth {
                return Err("该 Antigravity 账号需要重新登录".to_string());
            }
            self.persist_and_commit(accounts, Some(account_id.to_string()))
                .await?;
        }
        self.sync_system_credential(Some(account_id)).await
    }

    pub async fn clear_auth(&self) -> Result<(), String> {
        let _guard = self.mutation_lock.lock().await;
        let ids: Vec<String> = self.accounts.read().await.keys().cloned().collect();
        for id in ids {
            delete_refresh_token(&id);
        }
        if self.storage_path.exists() {
            fs::remove_file(&self.storage_path)
                .map_err(|error| format!("删除 Antigravity 账号存储失败: {error}"))?;
        }
        *self.accounts.write().await = HashMap::new();
        *self.default_account_id.write().await = None;
        self.access_tokens.write().await.clear();
        drop(_guard);
        clear_system_credential()
    }

    async fn complete_login(
        &self,
        token: OAuthTokenResponse,
    ) -> Result<AntigravityOAuthAccount, String> {
        let access_token = non_empty(&token.access_token)
            .ok_or_else(|| "Google OAuth 响应缺少 access_token".to_string())?;
        let refresh_token = token
            .refresh_token
            .as_deref()
            .and_then(non_empty)
            .ok_or_else(|| "Google OAuth 响应缺少 refresh_token，请撤销旧授权后重试".to_string())?;
        let user_info = fetch_user_info(&access_token).await?;
        let account_id = user_info
            .id
            .as_deref()
            .and_then(non_empty)
            .unwrap_or_else(|| user_info.email.clone());
        let project_id = fetch_project_id(&access_token).await.ok().flatten();
        let account_data = AccountData {
            account_id: account_id.clone(),
            login: user_info.email,
            avatar_url: user_info.picture,
            authenticated_at: chrono::Utc::now().timestamp(),
            project_id,
            refresh_token: refresh_token.clone(),
            requires_reauth: false,
        };
        save_refresh_token(&account_id, &refresh_token)?;

        let account = account_to_public(&account_data);
        {
            let _guard = self.mutation_lock.lock().await;
            let mut accounts = self.accounts.read().await.clone();
            accounts.insert(account_id.clone(), account_data);
            let current_default = self.default_account_id.read().await.clone();
            let default_account_id = current_default
                .filter(|id| accounts.get(id).is_some_and(|item| !item.requires_reauth))
                .or_else(|| Some(account_id.clone()));
            self.persist_and_commit(accounts, default_account_id.clone())
                .await?;
            self.access_tokens.write().await.insert(
                account_id.clone(),
                CachedAccessToken {
                    token: access_token.clone(),
                    expires_at_ms: now_ms() + token.expires_in.unwrap_or(3600).max(1) * 1000,
                },
            );
            if default_account_id.as_deref() == Some(account_id.as_str()) {
                write_system_credential(&access_token, &refresh_token, token.expires_in)?;
            }
        }
        Ok(account)
    }

    async fn sync_system_credential(&self, account_id: Option<&str>) -> Result<(), String> {
        let Some(account_id) = account_id else {
            return clear_system_credential();
        };
        let token = self.get_valid_token_for_account(account_id).await?;
        let account = self
            .accounts
            .read()
            .await
            .get(account_id)
            .cloned()
            .ok_or_else(|| format!("Antigravity 账号不存在: {account_id}"))?;
        write_system_credential(&token, &account.refresh_token, Some(3600))
    }

    pub async fn get_valid_token_for_account(&self, account_id: &str) -> Result<String, String> {
        if let Some(cached) = self.access_tokens.read().await.get(account_id).cloned() {
            if cached.expires_at_ms - now_ms() > TOKEN_REFRESH_BUFFER_MS {
                return Ok(cached.token);
            }
        }

        let account = self
            .accounts
            .read()
            .await
            .get(account_id)
            .cloned()
            .ok_or_else(|| format!("Antigravity 账号不存在: {account_id}"))?;
        if account.requires_reauth {
            return Err("Antigravity refresh token 已失效，请重新登录".to_string());
        }

        let response = crate::proxy::http_client::get()
            .post(TOKEN_URL)
            .form(&[
                ("client_id", CLIENT_ID),
                ("client_secret", CLIENT_SECRET),
                ("refresh_token", account.refresh_token.as_str()),
                ("grant_type", "refresh_token"),
            ])
            .send()
            .await
            .map_err(|error| format!("刷新 Antigravity token 失败: {error}"))?;
        let status = response.status();
        let body = bounded_response_bytes(response).await?;
        if !status.is_success() {
            if status == reqwest::StatusCode::BAD_REQUEST
                || status == reqwest::StatusCode::UNAUTHORIZED
            {
                self.mark_reauth_required(account_id).await?;
            }
            return Err(format!("刷新 Antigravity token 失败: HTTP {status}"));
        }
        let token: OAuthTokenResponse = serde_json::from_slice(&body)
            .map_err(|_| "Antigravity token 刷新响应格式无效".to_string())?;
        let access_token = non_empty(&token.access_token)
            .ok_or_else(|| "Antigravity token 刷新响应缺少 access_token".to_string())?;
        let rotated_refresh = token
            .refresh_token
            .as_deref()
            .and_then(non_empty)
            .unwrap_or_else(|| account.refresh_token.clone());

        {
            let _guard = self.mutation_lock.lock().await;
            let mut accounts = self.accounts.read().await.clone();
            let current = accounts
                .get_mut(account_id)
                .ok_or_else(|| format!("Antigravity 账号不存在: {account_id}"))?;
            current.refresh_token = rotated_refresh.clone();
            current.requires_reauth = false;
            self.persist_and_commit(accounts, self.default_account_id.read().await.clone())
                .await?;
            self.access_tokens.write().await.insert(
                account_id.to_string(),
                CachedAccessToken {
                    token: access_token.clone(),
                    expires_at_ms: now_ms() + token.expires_in.unwrap_or(3600).max(1) * 1000,
                },
            );
        }
        Ok(access_token)
    }

    async fn mark_reauth_required(&self, account_id: &str) -> Result<(), String> {
        let _guard = self.mutation_lock.lock().await;
        let mut accounts = self.accounts.read().await.clone();
        let account = accounts
            .get_mut(account_id)
            .ok_or_else(|| format!("Antigravity 账号不存在: {account_id}"))?;
        account.requires_reauth = true;
        let current_default = self.default_account_id.read().await.clone();
        let next_default = if current_default.as_deref() == Some(account_id) {
            fallback_default(&accounts)
        } else {
            current_default
        };
        self.persist_and_commit(accounts, next_default).await
    }

    async fn resolve_default_account_id(
        &self,
        accounts: &HashMap<String, AccountData>,
    ) -> Option<String> {
        self.default_account_id
            .read()
            .await
            .clone()
            .filter(|id| {
                accounts
                    .get(id)
                    .is_some_and(|account| !account.requires_reauth)
            })
            .or_else(|| fallback_default(accounts))
    }

    async fn persist_and_commit(
        &self,
        accounts: HashMap<String, AccountData>,
        default_account_id: Option<String>,
    ) -> Result<(), String> {
        let stored = StoredAccounts {
            accounts: accounts
                .iter()
                .map(|(id, account)| {
                    (
                        id.clone(),
                        StoredAccount {
                            account_id: account.account_id.clone(),
                            login: account.login.clone(),
                            avatar_url: account.avatar_url.clone(),
                            authenticated_at: account.authenticated_at,
                            project_id: account.project_id.clone(),
                            requires_reauth: account.requires_reauth,
                        },
                    )
                })
                .collect(),
            default_account_id: default_account_id.clone(),
        };
        let content = serde_json::to_vec_pretty(&stored)
            .map_err(|error| format!("序列化 Antigravity 账号失败: {error}"))?;
        let parent = self
            .storage_path
            .parent()
            .ok_or_else(|| "Antigravity 账号存储路径无效".to_string())?;
        fs::create_dir_all(parent)
            .map_err(|error| format!("创建 Antigravity 账号目录失败: {error}"))?;
        let temp_path = parent.join(format!(".antigravity-oauth-{}.tmp", uuid::Uuid::new_v4()));
        let write_result = (|| -> Result<(), std::io::Error> {
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&temp_path)?;
            file.write_all(&content)?;
            file.flush()?;
            if self.storage_path.exists() {
                fs::remove_file(&self.storage_path)?;
            }
            fs::rename(&temp_path, &self.storage_path)
        })();
        if write_result.is_err() {
            let _ = fs::remove_file(&temp_path);
        }
        write_result.map_err(|error| format!("保存 Antigravity 账号失败: {error}"))?;
        *self.accounts.write().await = accounts;
        *self.default_account_id.write().await = default_account_id;
        Ok(())
    }

    fn load_from_disk_sync(&self) -> Result<(), String> {
        if !self.storage_path.is_file() {
            return Ok(());
        }
        let content = fs::read_to_string(&self.storage_path)
            .map_err(|error| format!("读取 Antigravity 账号失败: {error}"))?;
        let stored: StoredAccounts = serde_json::from_str(&content)
            .map_err(|error| format!("解析 Antigravity 账号失败: {error}"))?;
        let accounts = stored
            .accounts
            .into_iter()
            .filter_map(|(id, account)| {
                let refresh_token = read_refresh_token(&id).ok()?;
                Some((
                    id,
                    AccountData {
                        account_id: account.account_id,
                        login: account.login,
                        avatar_url: account.avatar_url,
                        authenticated_at: account.authenticated_at,
                        project_id: account.project_id,
                        refresh_token,
                        requires_reauth: account.requires_reauth,
                    },
                ))
            })
            .collect::<HashMap<_, _>>();
        let default = stored
            .default_account_id
            .filter(|id| accounts.contains_key(id));
        if let Ok(mut current) = self.accounts.try_write() {
            *current = accounts;
        }
        if let Ok(mut current) = self.default_account_id.try_write() {
            *current = default;
        }
        Ok(())
    }
}

async fn run_callback_listener(
    listener: TcpListener,
    redirect_uri: String,
    expected_state: String,
    code_verifier: String,
    manager: AntigravityOAuthManager,
    result_tx: oneshot::Sender<Result<AntigravityOAuthAccount, String>>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let result = timeout(LOGIN_TIMEOUT, async {
        loop {
            tokio::select! {
                _ = cancel_rx.changed() => {
                    return Err("Antigravity 登录已取消".to_string());
                }
                accepted = listener.accept() => {
                    let (mut stream, _) = accepted.map_err(|error| format!("OAuth 回调连接失败: {error}"))?;
                    match read_callback(&mut stream, &redirect_uri, &expected_state).await {
                        Ok(Some(code)) => {
                            let token = exchange_code(&code, &redirect_uri, &code_verifier).await?;
                            return manager.complete_login(token).await;
                        }
                        Ok(None) => continue,
                        Err(error) => {
                            let _ = write_callback_response(&mut stream, false).await;
                            return Err(error);
                        }
                    }
                }
            }
        }
    }).await;

    let result = match result {
        Ok(value) => value,
        Err(_) => Err("Antigravity 登录超时，请重新发起登录".to_string()),
    };
    let _ = result_tx.send(result);
}

async fn read_callback(
    stream: &mut TcpStream,
    redirect_uri: &str,
    expected_state: &str,
) -> Result<Option<String>, String> {
    let mut buffer = Vec::with_capacity(2048);
    let mut chunk = [0_u8; 2048];
    loop {
        let read = timeout(HTTP_READ_TIMEOUT, stream.read(&mut chunk))
            .await
            .map_err(|_| "读取 Antigravity OAuth 回调超时".to_string())?
            .map_err(|error| format!("读取 OAuth 回调失败: {error}"))?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.windows(4).any(|window| window == b"\r\n\r\n")
            || buffer.len() >= MAX_HTTP_REQUEST_BYTES
        {
            break;
        }
    }
    let request = String::from_utf8_lossy(&buffer);
    let target = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .ok_or_else(|| "OAuth 回调请求格式无效".to_string())?;
    let redirect =
        Url::parse(redirect_uri).map_err(|error| format!("OAuth 回调地址无效: {error}"))?;
    let callback = Url::parse(&format!(
        "{}{}",
        redirect.origin().ascii_serialization(),
        target
    ))
    .map_err(|error| format!("OAuth 回调 URL 无效: {error}"))?;
    if callback.path() != "/oauth-callback" {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
            .await;
        return Ok(None);
    }

    let query: HashMap<String, String> = callback.query_pairs().into_owned().collect();
    if query.get("state").map(String::as_str) != Some(expected_state) {
        return Err("OAuth state 校验失败".to_string());
    }
    if let Some(error) = query.get("error") {
        return Err(format!("Google OAuth 授权失败: {error}"));
    }
    let code = query
        .get("code")
        .filter(|value| !value.trim().is_empty())
        .cloned()
        .ok_or_else(|| "OAuth 回调缺少 authorization code".to_string())?;
    write_callback_response(stream, true).await?;
    Ok(Some(code))
}

async fn write_callback_response(stream: &mut TcpStream, success: bool) -> Result<(), String> {
    let body = if success {
        "<html><body><h1>登录成功</h1><p>可以关闭此窗口并返回 AIswitch+。</p></body></html>"
    } else {
        "<html><body><h1>登录失败</h1><p>请返回 AIswitch+ 重试。</p></body></html>"
    };
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(), body
    );
    stream
        .write_all(response.as_bytes())
        .await
        .map_err(|error| format!("写入 OAuth 回调响应失败: {error}"))
}

fn build_authorization_url(
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, String> {
    let mut url = Url::parse_with_params(
        AUTHORIZE_URL,
        [
            ("client_id", CLIENT_ID),
            ("redirect_uri", redirect_uri),
            ("response_type", "code"),
            ("scope", OAUTH_SCOPES),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("include_granted_scopes", "true"),
        ],
    )
    .map_err(|error| format!("生成 Google OAuth URL 失败: {error}"))?;
    url.set_fragment(None);
    Ok(url.to_string())
}

fn code_challenge(verifier: &str) -> String {
    use sha2::{Digest, Sha256};
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

async fn exchange_code(
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<OAuthTokenResponse, String> {
    let response = crate::proxy::http_client::get()
        .post(TOKEN_URL)
        .form(&[
            ("client_id", CLIENT_ID),
            ("client_secret", CLIENT_SECRET),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code"),
            ("code_verifier", code_verifier),
        ])
        .send()
        .await
        .map_err(|error| format!("Google OAuth token 交换失败: {error}"))?;
    let status = response.status();
    let body = bounded_response_bytes(response).await?;
    if !status.is_success() {
        return Err(format!("Google OAuth token 交换失败: HTTP {status}"));
    }
    serde_json::from_slice(&body).map_err(|_| "Google OAuth token 响应格式无效".to_string())
}

async fn fetch_user_info(access_token: &str) -> Result<GoogleUserInfo, String> {
    let response = crate::proxy::http_client::get()
        .get(USERINFO_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|error| format!("获取 Google 账号信息失败: {error}"))?;
    let status = response.status();
    let body = bounded_response_bytes(response).await?;
    if !status.is_success() {
        return Err(format!("获取 Google 账号信息失败: HTTP {status}"));
    }
    serde_json::from_slice(&body).map_err(|_| "Google 账号信息响应格式无效".to_string())
}

async fn fetch_project_id(access_token: &str) -> Result<Option<String>, String> {
    let response = crate::proxy::http_client::get()
        .post(CLOUD_CODE_URL)
        .bearer_auth(access_token)
        .header("User-Agent", ANTIGRAVITY_USER_AGENT)
        .json(&serde_json::json!({
            "metadata": {
                "ideType": "ANTIGRAVITY",
                "ideVersion": "1.23.2",
                "ideName": "antigravity"
            }
        }))
        .send()
        .await
        .map_err(|error| format!("获取 Antigravity project_id 失败: {error}"))?;
    let status = response.status();
    let body = bounded_response_bytes(response).await?;
    if !status.is_success() {
        return Err(format!("获取 Antigravity project_id 失败: HTTP {status}"));
    }
    let response: LoadCodeAssistResponse =
        serde_json::from_slice(&body).map_err(|_| "loadCodeAssist 响应格式无效".to_string())?;
    Ok(response
        .cloud_ai_companion_project
        .and_then(|value| match value {
            serde_json::Value::String(value) => non_empty(&value),
            serde_json::Value::Object(map) => map
                .get("id")
                .and_then(serde_json::Value::as_str)
                .and_then(non_empty),
            _ => None,
        }))
}

async fn bounded_response_bytes(response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_OAUTH_RESPONSE_BYTES as u64)
    {
        return Err("OAuth 响应超过大小限制".to_string());
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| format!("读取 OAuth 响应失败: {error}"))?;
    if body.len() > MAX_OAUTH_RESPONSE_BYTES {
        return Err("OAuth 响应超过大小限制".to_string());
    }
    Ok(body.to_vec())
}

fn account_to_public(account: &AccountData) -> AntigravityOAuthAccount {
    AntigravityOAuthAccount {
        id: account.account_id.clone(),
        login: account.login.clone(),
        avatar_url: account.avatar_url.clone(),
        authenticated_at: account.authenticated_at,
        requires_reauth: account.requires_reauth,
    }
}

fn sorted_accounts(
    accounts: &HashMap<String, AccountData>,
    default_account_id: Option<&str>,
) -> Vec<AntigravityOAuthAccount> {
    let mut values: Vec<_> = accounts.values().map(account_to_public).collect();
    values.sort_by(|left, right| {
        let left_default = default_account_id == Some(left.id.as_str());
        let right_default = default_account_id == Some(right.id.as_str());
        right_default
            .cmp(&left_default)
            .then_with(|| left.login.to_lowercase().cmp(&right.login.to_lowercase()))
    });
    values
}

fn fallback_default(accounts: &HashMap<String, AccountData>) -> Option<String> {
    accounts
        .values()
        .filter(|account| !account.requires_reauth)
        .min_by_key(|account| account.authenticated_at)
        .map(|account| account.account_id.clone())
}

fn non_empty(value: &str) -> Option<String> {
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_string())
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn token_entry(account_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(TOKEN_SERVICE, account_id)
        .map_err(|error| format!("访问 Antigravity 系统凭据失败: {error}"))
}

fn save_refresh_token(account_id: &str, token: &str) -> Result<(), String> {
    token_entry(account_id)?
        .set_password(token)
        .map_err(|error| format!("保存 Antigravity refresh token 失败: {error}"))
}

fn read_refresh_token(account_id: &str) -> Result<String, String> {
    token_entry(account_id)?
        .get_password()
        .map_err(|error| format!("读取 Antigravity refresh token 失败: {error}"))
}

fn delete_refresh_token(account_id: &str) {
    if let Ok(entry) = token_entry(account_id) {
        let _ = entry.delete_credential();
    }
}

fn write_system_credential(
    access_token: &str,
    refresh_token: &str,
    expires_in: Option<i64>,
) -> Result<(), String> {
    let expires_at =
        chrono::Utc::now() + chrono::Duration::seconds(expires_in.unwrap_or(3600).max(1));
    let payload = serde_json::json!({
        "token": {
            "access_token": access_token,
            "token_type": "Bearer",
            "refresh_token": refresh_token,
            "expiry": expires_at.to_rfc3339_opts(chrono::SecondsFormat::Micros, true)
        },
        "auth_method": "consumer"
    })
    .to_string();

    #[cfg(windows)]
    {
        write_windows_system_credential(&payload)
    }
    #[cfg(not(windows))]
    {
        keyring::Entry::new("gemini", "antigravity")
            .map_err(|error| format!("访问 Antigravity 系统凭据失败: {error}"))?
            .set_password(&payload)
            .map_err(|error| format!("写入 Antigravity 系统凭据失败: {error}"))
    }
}

fn clear_system_credential() -> Result<(), String> {
    #[cfg(windows)]
    {
        clear_windows_system_credential()
    }
    #[cfg(not(windows))]
    {
        if let Ok(entry) = keyring::Entry::new("gemini", "antigravity") {
            let _ = entry.delete_credential();
        }
        Ok(())
    }
}

#[cfg(windows)]
fn write_windows_system_credential(payload: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    #[repr(C)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }
    #[repr(C)]
    struct CredentialW {
        flags: u32,
        cred_type: u32,
        target_name: *const u16,
        comment: *const u16,
        last_written: FileTime,
        credential_blob_size: u32,
        credential_blob: *const u8,
        persist: u32,
        attribute_count: u32,
        attributes: *const std::ffi::c_void,
        target_alias: *const u16,
        user_name: *const u16,
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn CredDeleteW(target_name: *const u16, type_: u32, flags: u32) -> i32;
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
    }

    let target: Vec<u16> = OsStr::new("gemini:antigravity")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let user: Vec<u16> = OsStr::new("antigravity")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let bytes = payload.as_bytes();
    let credential = CredentialW {
        flags: 0,
        cred_type: 1,
        target_name: target.as_ptr(),
        comment: ptr::null(),
        last_written: FileTime {
            dw_low_date_time: 0,
            dw_high_date_time: 0,
        },
        credential_blob_size: bytes.len() as u32,
        credential_blob: bytes.as_ptr(),
        persist: 2,
        attribute_count: 0,
        attributes: ptr::null(),
        target_alias: ptr::null(),
        user_name: user.as_ptr(),
    };
    unsafe {
        let _ = CredDeleteW(target.as_ptr(), 1, 0);
        if CredWriteW(&credential, 0) == 0 {
            return Err(format!(
                "写入 Windows Credential Manager 失败: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

#[cfg(windows)]
fn clear_windows_system_credential() -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    let target: Vec<u16> = OsStr::new("gemini:antigravity")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    #[link(name = "advapi32")]
    extern "system" {
        fn CredDeleteW(target_name: *const u16, type_: u32, flags: u32) -> i32;
    }
    unsafe {
        let _ = CredDeleteW(target.as_ptr(), 1, 0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{build_authorization_url, code_challenge, fallback_default, AccountData};
    use std::collections::HashMap;

    #[test]
    fn authorization_url_contains_state_and_pkce() {
        let url = build_authorization_url(
            "http://localhost:1234/oauth-callback",
            "state-1",
            &code_challenge("verifier-1"),
        )
        .unwrap();
        assert!(url.contains("accounts.google.com"));
        assert!(url.contains("state=state-1"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(!url.contains("refresh_token"));
    }

    #[test]
    fn fallback_skips_accounts_requiring_reauth() {
        let mut accounts = HashMap::new();
        accounts.insert(
            "expired".to_string(),
            AccountData {
                account_id: "expired".to_string(),
                login: "expired@example.com".to_string(),
                avatar_url: None,
                authenticated_at: 1,
                project_id: None,
                refresh_token: "secret".to_string(),
                requires_reauth: true,
            },
        );
        accounts.insert(
            "valid".to_string(),
            AccountData {
                account_id: "valid".to_string(),
                login: "valid@example.com".to_string(),
                avatar_url: None,
                authenticated_at: 2,
                project_id: None,
                refresh_token: "secret".to_string(),
                requires_reauth: false,
            },
        );
        assert_eq!(fallback_default(&accounts).as_deref(), Some("valid"));
    }
}
