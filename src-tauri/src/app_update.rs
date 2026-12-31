//! AIswitch+ 自有更新：读取公开仓库的滚动更新清单，下载并校验 Windows 安装包。
use crate::sync_utils::MutexExt;
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::utils::config::BundleType;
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
const WINDOWS_PLATFORM: &str = "windows-x64";
const MACOS_PLATFORM: &str = "macos-universal";
const LINUX_PLATFORM: &str = "linux-x64";
const WINDOWS_ASSET_KIND: &str = "nsis";
const LINUX_ASSET_KINDS: [&str; 3] = ["appimage", "deb", "rpm"];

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
    /// 当前平台标识：windows-x64 / linux-x64 / macos-universal
    pub platform: String,
    /// 运行时安装包形态：appimage / deb / rpm / nsis / msi 等；未知为 null
    pub package_kind: Option<String>,
    /// auto = 支持应用内自动安装；manual = 仅提示下载/系统包管理器
    pub install_mode: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub available_version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub release_url: String,
    /// 当前平台标识：windows-x64 / linux-x64 / macos-universal
    pub platform: String,
    /// 运行时安装包形态：appimage / deb / rpm / nsis / msi 等；未知为 null
    pub package_kind: Option<String>,
    /// 更新清单为当前平台选中的资产 kind；当前平台无匹配资产时为 null
    pub asset_kind: Option<String>,
    /// auto = 支持应用内自动安装；manual = 仅提示下载/系统包管理器
    pub install_mode: String,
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

fn auto_install_supported_for(is_windows: bool, is_debug: bool, is_portable: bool) -> bool {
    !is_debug && is_windows && !is_portable
}

pub fn auto_install_supported() -> bool {
    auto_install_supported_for(
        cfg!(target_os = "windows"),
        cfg!(debug_assertions),
        is_portable(),
    )
}

fn platform_key_for(os: &str) -> &'static str {
    match os {
        "windows" => WINDOWS_PLATFORM,
        "macos" => MACOS_PLATFORM,
        _ => LINUX_PLATFORM,
    }
}

fn package_kind_from_bundle(bundle: Option<BundleType>) -> Option<&'static str> {
    match bundle {
        Some(BundleType::AppImage) => Some("appimage"),
        Some(BundleType::Deb) => Some("deb"),
        Some(BundleType::Rpm) => Some("rpm"),
        Some(BundleType::Nsis) => Some("nsis"),
        Some(BundleType::Msi) => Some("msi"),
        Some(BundleType::App) => Some("app"),
        Some(BundleType::Dmg) => Some("dmg"),
        None => None,
    }
}

/// 当前进程打包形态（由 Tauri bundle type 标记决定）；开发/未打包运行为 None。
pub(crate) fn runtime_package_kind() -> Option<&'static str> {
    package_kind_from_bundle(tauri::utils::platform::bundle_type())
}

/// 非 Windows / 不支持应用内安装时的后端提示（按平台与安装包形态区分）。
fn manual_install_hint_for(platform: &str, package_kind: Option<&str>) -> String {
    let kind = package_kind.unwrap_or_default().trim().to_ascii_lowercase();
    match kind.as_str() {
        "appimage" => {
            "当前为 AppImage 版本，暂不支持应用内自动安装，请从 GitHub Release 下载新版 AppImage 后运行"
                .to_string()
        }
        "deb" => {
            "当前为 deb 安装版本，请使用系统包管理器（如 apt/dpkg）更新，或从 GitHub Release 下载安装包"
                .to_string()
        }
        "rpm" => {
            "当前为 rpm 安装版本，请使用系统包管理器（如 dnf/rpm）更新，或从 GitHub Release 下载安装包"
                .to_string()
        }
        _ if platform == LINUX_PLATFORM => {
            "当前 Linux 版本暂不支持应用内自动安装，请从 GitHub Release 下载 AppImage/deb/rpm，或使用系统包管理器更新"
                .to_string()
        }
        _ => "当前平台暂不支持应用内自动安装，请从 GitHub Release 下载安装包".to_string(),
    }
}

pub(crate) fn manual_install_hint_for_current_platform() -> String {
    manual_install_hint_for(platform_key(), runtime_package_kind())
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
    let platform = platform_key();
    let supported = auto_install_supported();
    AutoUpdateStatus {
        supported,
        enabled: enabled(),
        downloading: DOWNLOADING.load(AtomicOrdering::SeqCst),
        ready: ready(),
        routing_in_use,
        platform: platform.to_string(),
        package_kind: runtime_package_kind().map(str::to_string),
        install_mode: if platform == WINDOWS_PLATFORM && supported {
            "auto".to_string()
        } else {
            "manual".to_string()
        },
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
    platform_key_for(std::env::consts::OS)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UpdateAssetPolicy {
    WindowsAutoInstall,
    LinuxAppImage,
    LinuxSystemPackage,
    ManualRelease,
}

impl UpdateAssetPolicy {
    fn install_mode(self, auto_install_supported: bool) -> &'static str {
        match self {
            Self::WindowsAutoInstall if auto_install_supported => "auto",
            _ => "manual",
        }
    }
}

fn asset_policy_for(platform: &str, asset_kind: Option<&str>) -> UpdateAssetPolicy {
    let kind = asset_kind.unwrap_or_default().trim().to_ascii_lowercase();
    if platform == WINDOWS_PLATFORM && kind == WINDOWS_ASSET_KIND {
        return UpdateAssetPolicy::WindowsAutoInstall;
    }
    if platform == LINUX_PLATFORM {
        return match kind.as_str() {
            "appimage" => UpdateAssetPolicy::LinuxAppImage,
            "deb" | "rpm" => UpdateAssetPolicy::LinuxSystemPackage,
            _ => UpdateAssetPolicy::ManualRelease,
        };
    }
    UpdateAssetPolicy::ManualRelease
}

fn linux_asset_kinds(preferred_kind: Option<&str>) -> Vec<&'static str> {
    let mut kinds = LINUX_ASSET_KINDS.to_vec();
    if let Some(preferred) = preferred_kind {
        let preferred = preferred.trim().to_ascii_lowercase();
        if let Some(index) = kinds.iter().position(|kind| *kind == preferred) {
            let chosen = kinds.remove(index);
            kinds.insert(0, chosen);
        }
    }
    kinds
}

/// 按目标平台和首选安装包形态选择更新清单资产（纯函数，便于测试各平台策略）。
///
/// - Windows 保持原有行为：只选 `windows-x64` 的 `nsis`；
/// - Linux 只在 `linux-x64` 的 appimage/deb/rpm 中选择，绝不选中 nsis，
///   优先匹配当前运行形态，否则按 appimage > deb > rpm 回退；
/// - 其它平台不选自动安装资产。
fn select_asset_for_platform(
    manifest: &ReleaseManifest,
    platform: &str,
    preferred_kind: Option<&str>,
) -> Option<ReleaseAsset> {
    if platform == WINDOWS_PLATFORM {
        return manifest
            .assets
            .iter()
            .find(|asset| asset.platform == platform && asset.kind == WINDOWS_ASSET_KIND)
            .cloned();
    }
    if platform == LINUX_PLATFORM {
        for kind in linux_asset_kinds(preferred_kind) {
            if let Some(asset) = manifest
                .assets
                .iter()
                .find(|asset| asset.platform == platform && asset.kind.eq_ignore_ascii_case(kind))
            {
                return Some(asset.clone());
            }
        }
    }
    None
}

fn missing_asset_message(version: &str, platform: &str) -> String {
    if platform == LINUX_PLATFORM {
        "AIswitch+ {version} 已发布，但更新清单没有 Linux 安装包（AppImage/deb/rpm），请前往 GitHub Release 下载"
            .replace("{version}", version)
    } else {
        format!("AIswitch+ {version} 已发布，但更新清单没有当前平台的安装包")
    }
}

fn select_update_for_platform(
    manifest: &ReleaseManifest,
    current_version: &str,
    platform: &str,
    preferred_kind: Option<&str>,
) -> Result<Option<AvailableUpdate>, String> {
    if compare_app_versions(&manifest.version, current_version) != Some(Ordering::Greater) {
        return Ok(None);
    }
    let Some(asset) = select_asset_for_platform(manifest, platform, preferred_kind) else {
        return Err(missing_asset_message(&manifest.version, platform));
    };
    Ok(Some(AvailableUpdate {
        version: manifest.version.clone(),
        notes: manifest.notes.clone(),
        asset,
    }))
}

async fn latest_update(client: &reqwest::Client) -> Result<Option<AvailableUpdate>, String> {
    let manifest = fetch_manifest(client).await?;
    select_update_for_platform(
        &manifest,
        &current_version_display(),
        platform_key(),
        runtime_package_kind(),
    )
}

fn update_info_for_platform(
    manifest: &ReleaseManifest,
    current_version: &str,
    platform: &str,
    preferred_kind: Option<&str>,
    package_kind: Option<&str>,
    auto_install_supported: bool,
) -> Result<Option<AppUpdateInfo>, String> {
    if compare_app_versions(&manifest.version, current_version) != Some(Ordering::Greater) {
        return Ok(None);
    }
    let release_url = release_page_url(&manifest.version)?;
    let asset_kind = select_asset_for_platform(manifest, platform, preferred_kind)
        .map(|asset| asset.kind.trim().to_ascii_lowercase());
    let policy = asset_policy_for(platform, asset_kind.as_deref());
    Ok(Some(AppUpdateInfo {
        current_version: current_version.to_string(),
        available_version: manifest.version.clone(),
        notes: manifest.notes.clone(),
        pub_date: manifest.published_at.clone(),
        release_url,
        platform: platform.to_string(),
        package_kind: package_kind.map(str::to_string),
        asset_kind,
        install_mode: policy.install_mode(auto_install_supported).to_string(),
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

struct DownloadingFlag;

impl Drop for DownloadingFlag {
    fn drop(&mut self) {
        DOWNLOADING.store(false, AtomicOrdering::SeqCst);
    }
}

pub async fn download_latest(app: &AppHandle) -> Result<Option<ReadyUpdate>, String> {
    if !cfg!(target_os = "windows") {
        let client = http_client();
        let Some(update) = latest_update(&client).await? else {
            return Ok(None);
        };
        return Err(manual_install_hint_for(
            platform_key(),
            runtime_package_kind().or(Some(update.asset.kind.as_str())),
        ));
    }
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
    update_info_for_platform(
        &manifest,
        &current_version_display(),
        platform_key(),
        runtime_package_kind(),
        runtime_package_kind(),
        auto_install_supported(),
    )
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
        let selected = select_asset_for_platform(
            &manifest("4.0.53.1"),
            WINDOWS_PLATFORM,
            runtime_package_kind(),
        );
        assert_eq!(selected.expect("asset").kind, "nsis");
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

    fn asset(platform: &str, kind: &str) -> ReleaseAsset {
        ReleaseAsset {
            platform: platform.to_string(),
            kind: kind.to_string(),
            name: format!("AIswitch+_{kind}_{platform}"),
            url: format!(
                "https://github.com/boostemotion/aiswitch-plus/releases/download/v4.0.66/{kind}-{platform}"
            ),
            sha256: "00".repeat(32),
        }
    }

    fn manifest_with_assets(version: &str, assets: Vec<ReleaseAsset>) -> ReleaseManifest {
        ReleaseManifest {
            version: version.to_string(),
            notes: Some("notes".to_string()),
            published_at: Some("2026-12-20T00:00:00Z".to_string()),
            assets,
        }
    }

    #[test]
    fn platform_keys_auto_install_and_bundle_kind_are_pure() {
        assert_eq!(platform_key_for("windows"), "windows-x64");
        assert_eq!(platform_key_for("macos"), "macos-universal");
        assert_eq!(platform_key_for("linux"), "linux-x64");
        assert_eq!(platform_key_for("freebsd"), "linux-x64");

        assert!(auto_install_supported_for(true, false, false));
        assert!(!auto_install_supported_for(true, true, false));
        assert!(!auto_install_supported_for(true, false, true));
        assert!(!auto_install_supported_for(false, false, false));

        assert_eq!(
            package_kind_from_bundle(Some(BundleType::AppImage)),
            Some("appimage")
        );
        assert_eq!(package_kind_from_bundle(Some(BundleType::Deb)), Some("deb"));
        assert_eq!(package_kind_from_bundle(Some(BundleType::Rpm)), Some("rpm"));
        assert_eq!(
            package_kind_from_bundle(Some(BundleType::Nsis)),
            Some("nsis")
        );
        assert_eq!(package_kind_from_bundle(None), None);
    }

    #[test]
    fn windows_still_selects_only_nsis_asset() {
        let manifest = manifest_with_assets(
            "4.0.66",
            vec![
                asset("linux-x64", "appimage"),
                asset("windows-x64", "msi"),
                asset("windows-x64", "nsis"),
            ],
        );
        let selected = select_asset_for_platform(&manifest, WINDOWS_PLATFORM, Some("appimage"))
            .expect("windows nsis asset");
        assert_eq!(selected.kind, "nsis");
        assert_eq!(selected.platform, "windows-x64");

        let no_nsis = manifest_with_assets(
            "4.0.66",
            vec![asset("linux-x64", "appimage"), asset("windows-x64", "msi")],
        );
        assert!(select_asset_for_platform(&no_nsis, WINDOWS_PLATFORM, None).is_none());

        let policy = asset_policy_for(WINDOWS_PLATFORM, Some("nsis"));
        assert_eq!(policy, UpdateAssetPolicy::WindowsAutoInstall);
        assert_eq!(policy.install_mode(true), "auto");
        assert_eq!(policy.install_mode(false), "manual");
    }

    #[test]
    fn linux_never_selects_nsis_and_respects_kind_priority() {
        let manifest = manifest_with_assets(
            "4.0.66",
            vec![
                asset("windows-x64", "nsis"),
                asset("linux-x64", "nsis"),
                asset("linux-x64", "rpm"),
                asset("linux-x64", "deb"),
                asset("linux-x64", "appimage"),
            ],
        );
        let kind = |preferred: Option<&str>| {
            select_asset_for_platform(&manifest, LINUX_PLATFORM, preferred)
                .expect("linux asset")
                .kind
        };
        assert_eq!(kind(None), "appimage");
        assert_eq!(kind(Some("deb")), "deb");
        assert_eq!(kind(Some("rpm")), "rpm");
        assert_eq!(kind(Some("appimage")), "appimage");
        // 运行形态是 nsis/未知时也不能选中 nsis
        assert_eq!(kind(Some("nsis")), "appimage");
        assert_eq!(kind(Some("unknown")), "appimage");

        let fallback = manifest_with_assets(
            "4.0.66",
            vec![
                asset("windows-x64", "nsis"),
                asset("linux-x64", "nsis"),
                asset("linux-x64", "rpm"),
                asset("linux-x64", "deb"),
            ],
        );
        assert_eq!(
            select_asset_for_platform(&fallback, LINUX_PLATFORM, Some("rpm"))
                .expect("rpm")
                .kind,
            "rpm"
        );
        assert_eq!(
            select_asset_for_platform(&fallback, LINUX_PLATFORM, None)
                .expect("deb fallback")
                .kind,
            "deb"
        );

        let nsis_only = manifest_with_assets(
            "4.0.66",
            vec![asset("windows-x64", "nsis"), asset("linux-x64", "nsis")],
        );
        assert!(select_asset_for_platform(&nsis_only, LINUX_PLATFORM, Some("nsis")).is_none());
    }

    #[test]
    fn linux_asset_policy_and_manual_hints_match_kind() {
        assert_eq!(
            asset_policy_for(LINUX_PLATFORM, Some("appimage")),
            UpdateAssetPolicy::LinuxAppImage
        );
        assert_eq!(
            asset_policy_for(LINUX_PLATFORM, Some("deb")),
            UpdateAssetPolicy::LinuxSystemPackage
        );
        assert_eq!(
            asset_policy_for(LINUX_PLATFORM, Some("rpm")),
            UpdateAssetPolicy::LinuxSystemPackage
        );
        assert_eq!(
            asset_policy_for(LINUX_PLATFORM, Some("nsis")),
            UpdateAssetPolicy::ManualRelease
        );
        // Linux 即便后续开启支持标记，当前策略仍只能是 manual
        assert_eq!(
            asset_policy_for(LINUX_PLATFORM, Some("appimage")).install_mode(true),
            "manual"
        );

        let appimage = manual_install_hint_for(LINUX_PLATFORM, Some("appimage"));
        assert!(appimage.contains("AppImage"), "{appimage}");
        assert!(appimage.contains("GitHub Release"), "{appimage}");
        let deb = manual_install_hint_for(LINUX_PLATFORM, Some("deb"));
        assert!(deb.contains("deb"), "{deb}");
        assert!(deb.contains("apt/dpkg"), "{deb}");
        let rpm = manual_install_hint_for(LINUX_PLATFORM, Some("rpm"));
        assert!(rpm.contains("rpm"), "{rpm}");
        assert!(rpm.contains("dnf/rpm"), "{rpm}");
        let unknown_linux = manual_install_hint_for(LINUX_PLATFORM, None);
        assert!(unknown_linux.contains("Linux"), "{unknown_linux}");
        assert!(unknown_linux.contains("系统包管理器"), "{unknown_linux}");
        let generic = manual_install_hint_for(MACOS_PLATFORM, None);
        assert!(generic.contains("暂不支持应用内自动安装"), "{generic}");
    }

    #[test]
    fn linux_update_info_does_not_block_on_missing_windows_nsis() {
        let linux_manifest = manifest_with_assets(
            "4.0.66",
            vec![asset("windows-x64", "nsis"), asset("linux-x64", "deb")],
        );
        let selected =
            select_update_for_platform(&linux_manifest, "4.0.65", LINUX_PLATFORM, Some("deb"))
                .expect("linux update selection should not error")
                .expect("newer version available");
        assert_eq!(selected.asset.kind, "deb");
        assert_eq!(selected.version, "4.0.66");

        let info = update_info_for_platform(
            &linux_manifest,
            "4.0.65",
            LINUX_PLATFORM,
            Some("deb"),
            Some("deb"),
            false,
        )
        .expect("info should succeed")
        .expect("update info");
        assert_eq!(info.platform, "linux-x64");
        assert_eq!(info.package_kind.as_deref(), Some("deb"));
        assert_eq!(info.asset_kind.as_deref(), Some("deb"));
        assert_eq!(info.install_mode, "manual");
        assert_eq!(info.available_version, "4.0.66");
        assert!(info.release_url.ends_with("/releases/tag/v4.0.66"));

        // 只有 Windows NSIS 时：Linux 版本提示仍返回，只是没有匹配资产
        let windows_only = manifest_with_assets("4.0.66", vec![asset("windows-x64", "nsis")]);
        let missing_asset =
            select_update_for_platform(&windows_only, "4.0.65", LINUX_PLATFORM, None)
                .expect_err("no Linux asset should produce a clear message");
        assert!(missing_asset.contains("Linux"), "{missing_asset}");
        assert!(
            missing_asset.contains("AppImage/deb/rpm"),
            "{missing_asset}"
        );

        let info_without_asset = update_info_for_platform(
            &windows_only,
            "4.0.65",
            LINUX_PLATFORM,
            None,
            Some("appimage"),
            false,
        )
        .expect("version prompt should not be blocked by missing asset")
        .expect("update info");
        assert_eq!(info_without_asset.asset_kind, None);
        assert_eq!(info_without_asset.install_mode, "manual");
        assert_eq!(info_without_asset.package_kind.as_deref(), Some("appimage"));

        // 已是最新版本返回 None
        assert!(update_info_for_platform(
            &linux_manifest,
            "4.0.66",
            LINUX_PLATFORM,
            Some("deb"),
            Some("deb"),
            false,
        )
        .expect("up-to-date info")
        .is_none());
        assert!(
            select_update_for_platform(&linux_manifest, "4.0.66", LINUX_PLATFORM, Some("deb"),)
                .expect("up-to-date selection")
                .is_none()
        );
    }
}
