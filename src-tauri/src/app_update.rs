//! AIswitch+ 自有更新：读取公开仓库的滚动更新清单，下载并校验 Windows 安装包。
use crate::sync_utils::MutexExt;
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use url::Url;

pub const UPDATE_READY_EVENT: &str = "app-update-ready";
const UPDATE_DOWNLOAD_PROGRESS_EVENT: &str = "update-download-progress";
const REPOSITORY_URL: &str = "https://github.com/boostemotion/aiswitch-plus";
const MANIFEST_URL: &str =
    "https://github.com/boostemotion/aiswitch-plus/releases/latest/download/latest.json";
const ASSET_PATH_PREFIX: &str = "/boostemotion/aiswitch-plus/releases/download/";
const USER_AGENT: &str = "AIswitch+ desktop updater";
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(60);
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    assets: Vec<ReleaseAsset>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseAsset {
    platform: String,
    kind: String,
    name: String,
    url: String,
    sha256: String,
}

#[derive(Debug, Clone)]
struct AvailableUpdate {
    version: String,
    notes: Option<String>,
    asset: ReleaseAsset,
}

struct PendingUpdate {
    update: AvailableUpdate,
    bytes: Vec<u8>,
}

static PENDING: Mutex<Option<PendingUpdate>> = Mutex::new(None);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);
static INSTALLING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadyUpdate {
    pub version: String,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoUpdateStatus {
    pub supported: bool,
    pub enabled: bool,
    pub downloading: bool,
    pub ready: Option<ReadyUpdate>,
    pub routing_in_use: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub available_version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateDownloadProgress {
    downloaded: u64,
    total: Option<u64>,
}

pub fn is_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("portable.ini").is_file()))
        .unwrap_or(false)
}

pub fn auto_install_supported() -> bool {
    !cfg!(debug_assertions) && cfg!(target_os = "windows") && !is_portable()
}

fn enabled() -> bool {
    crate::settings::get_settings().auto_update_enabled
}

fn pending_guard() -> std::sync::MutexGuard<'static, Option<PendingUpdate>> {
    PENDING.lock_recover()
}

pub fn display_app_version(version: &str) -> String {
    let raw = version.trim().trim_start_matches('v');
    if let Some((base, revision)) = raw.split_once('+') {
        let base_parts = base.split('.').collect::<Vec<_>>();
        if base_parts.len() == 3
            && !revision.is_empty()
            && revision.chars().all(|ch| ch.is_ascii_digit())
        {
            return format!("{base}.{revision}");
        }
    }
    raw.to_string()
}

fn release_tag(version: &str) -> Result<String, String> {
    let display = display_app_version(version);
    if display.is_empty()
        || !display
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
    {
        return Err("版本号无法作为 GitHub Release 标签".to_string());
    }
    Ok(format!("v{display}"))
}

pub fn release_page_url(version: &str) -> Result<String, String> {
    let tag = release_tag(version)?;
    Ok(format!("{REPOSITORY_URL}/releases/tag/{tag}"))
}

fn version_key(version: &str) -> Option<[u64; 4]> {
    let display = display_app_version(version);
    let cleaned = display.split('-').next()?.trim();
    let parts = cleaned.split('.').collect::<Vec<_>>();
    if parts.len() != 3 && parts.len() != 4 {
        return None;
    }
    let mut key = [0u64; 4];
    for (index, part) in parts.iter().enumerate() {
        key[index] = part.parse::<u64>().ok()?;
    }
    Some(key)
}

fn compare_app_versions(left: &str, right: &str) -> Option<Ordering> {
    Some(version_key(left)?.cmp(&version_key(right)?))
}

pub fn current_version_display() -> String {
    display_app_version(env!("CARGO_PKG_VERSION"))
}

fn pending_ready() -> Option<ReadyUpdate> {
    pending_guard().as_ref().map(|pending| ReadyUpdate {
        version: pending.update.version.clone(),
        notes: pending.update.notes.clone(),
    })
}

pub fn ready() -> Option<ReadyUpdate> {
    if enabled() {
        pending_ready()
    } else {
        None
    }
}

pub fn status(routing_in_use: bool) -> AutoUpdateStatus {
    AutoUpdateStatus {
        supported: auto_install_supported(),
        enabled: enabled(),
        downloading: DOWNLOADING.load(AtomicOrdering::SeqCst),
        ready: ready(),
        routing_in_use,
    }
}

pub(crate) fn pending_for_install() -> Option<(String, Vec<u8>)> {
    pending_guard()
        .as_ref()
        .map(|pending| (pending.update.version.clone(), pending.bytes.clone()))
}

pub fn discard_pending(app: &AppHandle) {
    if pending_guard().take().is_some() {
        log::info!("已下载的应用更新不再可用，已丢弃");
        let _ = app.emit(UPDATE_READY_EVENT, None::<ReadyUpdate>);
        crate::tray::refresh_tray_menu(app);
    }
}

pub struct InstallGuard;

impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, AtomicOrdering::SeqCst);
    }
}

pub fn is_installing() -> bool {
    INSTALLING.load(AtomicOrdering::SeqCst)
}

pub fn begin_install() -> Option<InstallGuard> {
    if INSTALLING.swap(true, AtomicOrdering::SeqCst) {
        None
    } else {
        Some(InstallGuard)
    }
}

fn http_client() -> reqwest::Client {
    crate::proxy::http_client::get()
}

async fn fetch_manifest(client: &reqwest::Client) -> Result<ReleaseManifest, String> {
    let response = client
        .get(MANIFEST_URL)
        .timeout(HTTP_TIMEOUT)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .send()
        .await
        .map_err(|error| format!("检查 AIswitch+ 更新失败: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "检查 AIswitch+ 更新失败: 更新清单返回 HTTP {}",
            response.status()
        ));
    }
    response
        .json::<ReleaseManifest>()
        .await
        .map_err(|error| format!("解析 AIswitch+ 更新清单失败: {error}"))
}

fn platform_key() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows-x64"
    } else if cfg!(target_os = "macos") {
        "macos-universal"
    } else {
        "linux-x64"
    }
}

fn select_installer_asset(manifest: &ReleaseManifest) -> Option<ReleaseAsset> {
    manifest
        .assets
        .iter()
        .find(|asset| asset.platform == platform_key() && asset.kind == "nsis")
        .cloned()
}

async fn latest_update(client: &reqwest::Client) -> Result<Option<AvailableUpdate>, String> {
    let manifest = fetch_manifest(client).await?;
    if compare_app_versions(&manifest.version, &current_version_display())
        != Some(Ordering::Greater)
    {
        return Ok(None);
    }
    let Some(asset) = select_installer_asset(&manifest) else {
        return Err(format!(
            "AIswitch+ {} 已发布，但更新清单没有当前平台的安装包",
            manifest.version
        ));
    };
    Ok(Some(AvailableUpdate {
        version: manifest.version,
        notes: manifest.notes,
        asset,
    }))
}

fn validate_asset_url(raw: &str, version: &str) -> Result<(), String> {
    let url = Url::parse(raw).map_err(|error| format!("更新包地址无效: {error}"))?;
    let tag = release_tag(version)?;
    let expected_prefix = format!("{ASSET_PATH_PREFIX}{tag}/");
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url.path().starts_with(&expected_prefix)
    {
        return Err("更新包地址不属于更新清单对应的 AIswitch+ GitHub Release".to_string());
    }
    Ok(())
}

async fn download_asset(
    app: &AppHandle,
    client: &reqwest::Client,
    update: &AvailableUpdate,
) -> Result<Vec<u8>, String> {
    let asset = &update.asset;
    validate_asset_url(&asset.url, &update.version)?;
    let response = client
        .get(&asset.url)
        .timeout(HTTP_TIMEOUT)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("下载 AIswitch+ 安装包失败: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "下载 AIswitch+ 安装包失败: HTTP {}",
            response.status()
        ));
    }
    let total = response.content_length();
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    let mut downloaded = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| format!("下载 AIswitch+ 安装包中断: {error}"))?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        bytes.extend_from_slice(&chunk);
        let _ = app.emit(
            UPDATE_DOWNLOAD_PROGRESS_EVENT,
            UpdateDownloadProgress { downloaded, total },
        );
    }
    let actual = format!("{:x}", Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(asset.sha256.trim()) {
        return Err(format!(
            "更新包校验失败：期望 {}，实际 {}",
            asset.sha256, actual
        ));
    }
    Ok(bytes)
}

/// 安装已经下载并通过 minisign 校验的更新包。
///
/// Linux RPM 版本需要绕开 `tauri-plugin-updater` 的签名校验回退链：rpm 6 会拒绝
/// 没有 OpenPGP 签名的官方 RPM，而插件会把 rpm 自身的失败当成提权失败继续重试。
#[cfg(not(target_os = "windows"))]
pub fn install_update(update: &Update, bytes: &[u8]) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if crate::linux_rpm_update::is_rpm_bundle() {
        return crate::linux_rpm_update::install_rpm_update(bytes);
    }

    update.install(bytes).map_err(|e| e.to_string())
}

struct DownloadingFlag;

impl Drop for DownloadingFlag {
    fn drop(&mut self) {
        DOWNLOADING.store(false, AtomicOrdering::SeqCst);
    }
}

pub async fn download_latest(app: &AppHandle) -> Result<Option<ReadyUpdate>, String> {
    if DOWNLOADING.swap(true, AtomicOrdering::SeqCst) {
        return Ok(pending_ready());
    }
    let _flag = DownloadingFlag;
    let client = http_client();

    let Some(update) = latest_update(&client).await? else {
        discard_pending(app);
        return Ok(None);
    };

    if pending_guard()
        .as_ref()
        .is_some_and(|pending| pending.update.version == update.version)
    {
        return Ok(pending_ready());
    }

    log::info!(
        "后台下载 AIswitch+ {} 安装包: {}",
        update.version,
        update.asset.name
    );
    let bytes = download_asset(app, &client, &update).await?;
    let ready_update = ReadyUpdate {
        version: update.version.clone(),
        notes: update.notes.clone(),
    };
    *pending_guard() = Some(PendingUpdate { update, bytes });
    let _ = app.emit(UPDATE_READY_EVENT, Some(&ready_update));
    crate::tray::refresh_tray_menu(app);
    Ok(Some(ready_update))
}

pub async fn check_for_app_update() -> Result<Option<AppUpdateInfo>, String> {
    let client = http_client();
    let manifest = fetch_manifest(&client).await?;
    if compare_app_versions(&manifest.version, &current_version_display())
        != Some(Ordering::Greater)
    {
        return Ok(None);
    }
    let release_url = release_page_url(&manifest.version)?;
    Ok(Some(AppUpdateInfo {
        current_version: current_version_display(),
        available_version: manifest.version,
        notes: manifest.notes,
        pub_date: manifest.published_at,
        release_url,
    }))
}

/// 更新器留在临时目录里的安装包目录名：`{应用名}-{x.y.z}-updater-{6 位随机字母数字}`，
/// 对得上就返回里面的版本号。
#[cfg(any(target_os = "windows", test))]
fn leftover_installer_version<'a>(dir_name: &'a str, app_name: &str) -> Option<&'a str> {
    let (version, random) = dir_name
        .strip_prefix(app_name)?
        .strip_prefix('-')?
        .rsplit_once("-updater-")?;
    (random.len() == 6 && random.bytes().all(|b| b.is_ascii_alphanumeric())).then_some(version)
}

/// 只认 `x.y.z`：正式版的版本号都是这个格式。
#[cfg(any(target_os = "windows", test))]
fn parse_release_version(version: &str) -> Option<[u64; 3]> {
    let parts = version
        .split('.')
        .map(|part| {
            part.bytes()
                .all(|b| b.is_ascii_digit())
                .then(|| part.parse().ok())?
        })
        .collect::<Option<Vec<u64>>>()?;
    parts.try_into().ok()
}

/// 删掉更新器留在临时目录里的旧安装包，返回清理掉的目录数。
///
/// Windows 上 `tauri-plugin-updater` 把 MSI 写进一个不会自动删除的临时目录，启动 msiexec 后
/// 立刻退出进程，所以每次更新都留下一份。只处理名字完全对得上的目录，里面只删那一个 MSI，
/// 目录空了才删；比当前版本新的可能正要安装，不碰。安装程序还占用着的，下次启动再删。
#[cfg(any(target_os = "windows", test))]
fn remove_leftover_installers(
    temp_dir: &std::path::Path,
    app_name: &str,
    current: [u64; 3],
) -> usize {
    let Ok(entries) = std::fs::read_dir(temp_dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(version) = name
            .to_str()
            .and_then(|name| leftover_installer_version(name, app_name))
        else {
            continue;
        };
        if parse_release_version(version).is_none_or(|version| version > current)
            || !entry.file_type().is_ok_and(|kind| kind.is_dir())
        {
            continue;
        }

        let dir = entry.path();
        let installer = dir.join(format!("{app_name}-{version}-installer.msi"));
        let result = match std::fs::remove_file(&installer) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => std::fs::remove_dir(&dir),
        };
        match result {
            Ok(()) => removed += 1,
            Err(e) => log::warn!("清理旧安装包失败 ({}): {e}", dir.display()),
        }
    }
    removed
}

#[cfg(target_os = "windows")]
fn clean_up_leftover_installers(app: &AppHandle) {
    let package = app.package_info();
    let version = &package.version;
    let removed = remove_leftover_installers(
        &std::env::temp_dir(),
        &package.name,
        [version.major, version.minor, version.patch],
    );
    if removed > 0 {
        log::info!("已清理 {removed} 个旧的更新安装包");
    }
}

/// 开关打开时，启动一分钟后检查一次，之后每 6 小时一次。Windows 上第一次检查前先清掉以往更新
/// 留下的安装包（不看开关；等这一分钟也是让刚装完的安装程序先退出）。
///
/// 开发构建不跑：dev 和正式版共用 `~/.cc-switch/settings.json`，开着开关的话每次 `pnpm dev`
/// 都会下一遍正式安装包，而 dev 二进制根本装不了。需要时在关于页手动触发。
pub fn spawn_background_loop(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        #[cfg(target_os = "windows")]
        {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || clean_up_leftover_installers(&app));
        }
        loop {
            if enabled() && auto_install_supported() {
                if let Err(error) = download_latest(&app).await {
                    log::warn!("自动更新下载失败: {error}");
                }
            }
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(version: &str) -> ReleaseManifest {
        ReleaseManifest {
            version: version.to_string(),
            notes: Some("notes".to_string()),
            published_at: None,
            assets: vec![ReleaseAsset {
                platform: "windows-x64".to_string(),
                kind: "nsis".to_string(),
                name: "AIswitch+_4.0.53.1_x64-setup.exe".to_string(),
                url: "https://github.com/boostemotion/aiswitch-plus/releases/download/v4.0.53.1/AIswitch%2B_4.0.53.1_x64-setup.exe".to_string(),
                sha256: "00".repeat(32),
            }],
        }
    }

    #[test]
    fn display_version_appends_plus_revision() {
        assert_eq!(display_app_version("4.0.53+1"), "4.0.53.1");
        assert_eq!(display_app_version("4.0.53.1"), "4.0.53.1");
        assert_eq!(display_app_version("4.0.54"), "4.0.54");
        assert_eq!(display_app_version("4.0.59"), "4.0.59");
        assert_eq!(display_app_version("4.0.65+1"), "4.0.65.1");
        assert_eq!(display_app_version("4.0.65"), "4.0.65");
        assert_eq!(display_app_version("4.0.65+2"), "4.0.65.2");
        assert_eq!(display_app_version("4.0.65+3"), "4.0.65.3");
        assert_eq!(display_app_version("4.0.65+4"), "4.0.65.4");
    }

    #[test]
    fn compares_upstream_core_and_plus_revision() {
        assert_eq!(
            compare_app_versions("4.0.53.2", "4.0.53.1"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_app_versions("4.0.54", "4.0.53.9"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_app_versions("4.0.53.1", "4.0.53+1"),
            Some(Ordering::Equal)
        );
        // 三段 SemVer 新版本必须大于旧 +N / 四段显示版本，旧客户端才能升级。
        assert_eq!(
            compare_app_versions("4.0.59", "4.0.58.10"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_app_versions("4.0.59", "4.0.58+10"),
            Some(Ordering::Greater)
        );
        // fork 修复版 4.0.65+1 显示为 4.0.65.1，且必须能从已发布 4.0.65 单调升级。
        assert_eq!(
            compare_app_versions("4.0.65+1", "4.0.65"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_app_versions("4.0.65+1", "4.0.64"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            release_page_url("4.0.65+1").expect("release url"),
            "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.65.1"
        );
        assert_eq!(
            compare_app_versions("4.0.65+2", "4.0.65+1"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_app_versions("4.0.65+2", "4.0.65"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            release_page_url("4.0.65+2").expect("release url"),
            "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.65.2"
        );
        assert_eq!(
            compare_app_versions("4.0.65+3", "4.0.65+2"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_app_versions("4.0.65+3", "4.0.65"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            release_page_url("4.0.65+3").expect("release url"),
            "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.65.3"
        );
        assert_eq!(
            compare_app_versions("4.0.65+4", "4.0.65+3"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            release_page_url("4.0.65+4").expect("release url"),
            "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.65.4"
        );
    }

    #[test]
    fn chooses_the_windows_nsis_asset() {
        let selected = select_installer_asset(&manifest("4.0.53.1"));
        if cfg!(target_os = "windows") {
            assert_eq!(selected.expect("asset").kind, "nsis");
        }
    }

    #[test]
    fn builds_the_versioned_release_page_url() {
        assert_eq!(
            release_page_url("4.0.53+4").expect("release url"),
            "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.53.4"
        );
        assert!(release_page_url("../bad").is_err());
    }

    #[test]
    fn accepts_assets_only_from_the_matching_version_release() {
        assert!(validate_asset_url(
            "https://github.com/boostemotion/aiswitch-plus/releases/download/v4.0.53.1/installer.exe",
            "4.0.53.1"
        )
        .is_ok());
        assert!(validate_asset_url(
            "https://github.com/boostemotion/aiswitch-plus/releases/download/builds-latest/installer.exe",
            "4.0.53.1"
        )
        .is_err());
        assert!(validate_asset_url(
            "https://github.com/boostemotion/aiswitch-plus/releases/download/v4.0.53.0/installer.exe",
            "4.0.53.1"
        )
        .is_err());
        assert!(validate_asset_url("https://example.com/installer.exe", "4.0.53.1").is_err());
        assert!(validate_asset_url(
            "https://github.com/other/repo/releases/download/v4.0.53.1/installer.exe",
            "4.0.53.1"
        )
        .is_err());
    }

    #[test]
    fn parses_the_generated_release_manifest_shape() {
        let raw = r#"{"version":"4.0.53.1","packageVersion":"4.0.53+1","notes":"build","publishedAt":"2026-12-15T11:44:17Z","assets":[{"platform":"windows-x64","kind":"nsis","name":"AIswitch+_4.0.53.1_x64-setup.exe","url":"https://github.com/boostemotion/aiswitch-plus/releases/download/v4.0.53.1/AIswitch%2B_4.0.53.1_x64-setup.exe","sha256":"00"}]}"#;
        let parsed: ReleaseManifest = serde_json::from_str(raw).expect("manifest json");
        assert_eq!(parsed.version, "4.0.53.1");
        assert_eq!(parsed.published_at.as_deref(), Some("2026-12-15T11:44:17Z"));
        assert_eq!(parsed.assets[0].kind, "nsis");
        assert_eq!(parsed.assets[0].sha256, "00");
    }

    #[test]
    fn only_one_install_runs_at_a_time_and_failure_releases_it() {
        let first = begin_install().expect("first install gets the slot");
        assert!(is_installing());
        assert!(begin_install().is_none());
        drop(first);
        assert!(!is_installing());
        assert!(begin_install().is_some());
    }

    const APP: &str = "CC Switch";

    fn installer_dir(temp: &std::path::Path, version: &str, random: &str) -> std::path::PathBuf {
        let dir = temp.join(format!("{APP}-{version}-updater-{random}"));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join(format!("{APP}-{version}-installer.msi")), b"msi").unwrap();
        dir
    }

    #[test]
    fn leftover_installers_up_to_the_running_version_are_removed() {
        let temp = tempfile::tempdir().unwrap();
        let old = installer_dir(temp.path(), "4.0.9", "VJUvlP");
        let same_version_again = installer_dir(temp.path(), "4.0.9", "a1B2c3");
        let current = installer_dir(temp.path(), "4.0.63", "D3iWSF");
        let newer = installer_dir(temp.path(), "4.0.64", "qXobOZ");
        // 上次只删掉了 MSI、目录没删成
        let empty = temp.path().join("CC Switch-4.0.8-updater-qXobOZ");
        std::fs::create_dir(&empty).unwrap();

        assert_eq!(remove_leftover_installers(temp.path(), APP, [4, 0, 63]), 4);

        for dir in [old, same_version_again, current, empty] {
            assert!(!dir.exists(), "{} should be gone", dir.display());
        }
        assert!(newer.join("CC Switch-4.0.64-installer.msi").is_file());
    }

    #[test]
    fn leftover_cleanup_leaves_everything_else_in_temp_alone() {
        let temp = tempfile::tempdir().unwrap();
        let lookalikes = [
            "CC Switch-4.0.61-updater-VJUvlPx",
            "CC Switch-4.0.61-updater-VJU_lP",
            "CC Switch-4.0.61-updater-",
            "CC Switch-4.0-updater-VJUvlP",
            "CC Switch-4.0.61-beta-updater-VJUvlP",
            "CC Switch-+4.0.61-updater-VJUvlP",
            "CC Switch-backup-updater-VJUvlP",
            "CC Switch Dev-4.0.61-updater-VJUvlP",
            "Other-4.0.61-updater-VJUvlP",
            "claude-lsremote-1gRfnh",
        ];
        for name in lookalikes {
            std::fs::create_dir(temp.path().join(name)).unwrap();
        }
        let same_name_file = temp.path().join("CC Switch-4.0.60-updater-VJUvlP");
        std::fs::write(&same_name_file, b"file").unwrap();
        // 名字对得上、但里面还有别的东西：只删安装包，其余保留
        let shared = installer_dir(temp.path(), "4.0.61", "VJUvlP");
        std::fs::write(shared.join("notes.txt"), b"mine").unwrap();

        assert_eq!(remove_leftover_installers(temp.path(), APP, [4, 0, 63]), 0);

        for name in lookalikes {
            assert!(temp.path().join(name).is_dir(), "{name} should stay");
        }
        assert!(same_name_file.is_file());
        assert!(shared.join("notes.txt").is_file());
        assert!(!shared.join("CC Switch-4.0.61-installer.msi").exists());
    }
}
