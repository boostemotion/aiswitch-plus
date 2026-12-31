//! 会话元数据映射同步：把会话扫描结果（项目路径、标题）持久化到
//! `session_usage_meta`，供用量统计按项目/会话聚合与历史查询使用。
//!
//! 同步时机（不做查询期全盘扫描）：
//! - 会话用量同步完成时（`sync_all_unlocked`）
//! - 会话列表 / 单会话查找时（复用已经扫描出的 `SessionMeta`）
//! - 自定义标题设置/清除时（即时更新该行标题）
//!
//! 无映射的会话保持 `project_dir = None`，标题回落到 `session_id`；不猜测路径。
//! 同一 `session_id` 在不同应用下分别存储，跨应用不串。

use std::collections::HashMap;

use crate::database::Database;
use crate::database::SessionUsageMetaUpsert;
use crate::error::AppError;
use crate::session_manager::{self, SessionMeta};

/// 会话来源 ID / 用量 `app_type` 的展示口径折叠：Desktop 网关流量并入 `claude`。
pub(crate) fn fold_session_app_type(provider_id: &str) -> String {
    let trimmed = provider_id.trim();
    if matches!(
        trimmed.to_ascii_lowercase().as_str(),
        "claude-desktop" | "claude_desktop" | "claudedesktop"
    ) {
        "claude".to_string()
    } else {
        trimmed.to_string()
    }
}

fn non_empty_trimmed(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// 把扫描到的会话与自定义标题覆盖转换为待 upsert 的元数据行。
/// 自定义标题（DB overrides 或已挂到 `SessionMeta.custom_title`）优先于扫描标题。
fn build_session_usage_meta_rows(
    sessions: &[SessionMeta],
    overrides: &HashMap<(String, String), String>,
) -> Vec<SessionUsageMetaUpsert> {
    let mut merged: HashMap<(String, String), SessionUsageMetaUpsert> = HashMap::new();
    for session in sessions {
        let session_id = session.session_id.trim();
        if session_id.is_empty() {
            continue;
        }
        let app_type = fold_session_app_type(&session.provider_id);
        if app_type.is_empty() {
            continue;
        }
        let custom_title = overrides
            .get(&(session.provider_id.clone(), session.session_id.clone()))
            .map(String::as_str)
            .and_then(|title| non_empty_trimmed(Some(title)))
            .or_else(|| non_empty_trimmed(session.custom_title.as_deref()));
        let title = custom_title.or_else(|| non_empty_trimmed(session.title.as_deref()));
        let project_dir = non_empty_trimmed(session.project_dir.as_deref());
        let key = (app_type.clone(), session_id.to_string());
        let entry = merged.entry(key).or_insert_with(|| SessionUsageMetaUpsert {
            app_type,
            session_id: session_id.to_string(),
            project_dir: None,
            title: None,
        });
        if entry.project_dir.is_none() {
            entry.project_dir = project_dir;
        }
        if entry.title.is_none() {
            entry.title = title;
        }
    }
    let mut rows: Vec<_> = merged.into_values().collect();
    rows.sort_by(|a, b| {
        a.app_type
            .cmp(&b.app_type)
            .then_with(|| a.session_id.cmp(&b.session_id))
    });
    rows
}

/// 用给定的扫描结果同步会话元数据（会读取 DB 中的自定义标题覆盖）。
pub(crate) fn sync_session_usage_meta_from_sessions(
    db: &Database,
    sessions: &[SessionMeta],
) -> Result<usize, AppError> {
    if sessions.is_empty() {
        return Ok(0);
    }
    let overrides = db.list_session_title_overrides()?;
    let rows = build_session_usage_meta_rows(sessions, &overrides);
    db.upsert_session_usage_meta(&rows)
}

/// 执行一次全量会话扫描并同步元数据映射。调用方应位于阻塞线程/后台任务。
pub(crate) fn sync_session_usage_meta(db: &Database) -> Result<usize, AppError> {
    let sessions = session_manager::scan_sessions();
    sync_session_usage_meta_from_sessions(db, &sessions)
}

/// 单个会话（如隐藏协作 worker 的直接查找）的元数据同步。
pub(crate) fn sync_session_usage_meta_for_session(
    db: &Database,
    session: &SessionMeta,
) -> Result<usize, AppError> {
    sync_session_usage_meta_from_sessions(db, std::slice::from_ref(session))
}

/// 自定义标题变化时即时更新 `session_usage_meta.title`。
pub(crate) fn update_session_usage_meta_title(
    db: &Database,
    provider_id: &str,
    session_id: &str,
    title: Option<&str>,
) -> Result<(), AppError> {
    let app_type = fold_session_app_type(provider_id);
    if app_type.is_empty() || session_id.trim().is_empty() {
        return Ok(());
    }
    db.update_session_usage_meta_title(&app_type, session_id.trim(), title)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(
        provider_id: &str,
        session_id: &str,
        title: Option<&str>,
        project_dir: Option<&str>,
    ) -> SessionMeta {
        SessionMeta {
            provider_id: provider_id.to_string(),
            session_id: session_id.to_string(),
            title: title.map(str::to_string),
            custom_title: None,
            summary: None,
            project_dir: project_dir.map(str::to_string),
            created_at: None,
            last_active_at: None,
            source_path: None,
            resume_command: None,
        }
    }

    #[test]
    fn meta_sync_maps_project_title_and_folds_claude_desktop() -> Result<(), AppError> {
        let db = Database::memory()?;
        db.set_session_title_override("codex", "s1", "自定义标题")?;
        let sessions = vec![
            session("codex", "s1", Some("自动标题"), Some(" /work/codex ")),
            session(
                "claude",
                "shared",
                Some("Claude 会话"),
                Some("/work/shared"),
            ),
            session(
                "claude-desktop",
                "shared",
                Some("Desktop 会话"),
                Some("/work/desktop"),
            ),
            session("opencode", "shared", None, None),
            session("pi", "", Some("空 ID"), Some("/should/skip")),
        ];
        let written = sync_session_usage_meta_from_sessions(&db, &sessions)?;
        // claude 与 claude-desktop 折叠后同一 (app_type, session_id) 合并为一行
        assert_eq!(written, 3);

        let meta = db.list_session_usage_meta()?;
        let codex = meta
            .get(&("codex".to_string(), "s1".to_string()))
            .expect("codex meta");
        assert_eq!(codex.title.as_deref(), Some("自定义标题"));
        assert_eq!(codex.project_dir.as_deref(), Some("/work/codex"));

        let claude = meta
            .get(&("claude".to_string(), "shared".to_string()))
            .expect("folded claude meta");
        assert_eq!(claude.title.as_deref(), Some("Claude 会话"));
        assert_eq!(claude.project_dir.as_deref(), Some("/work/shared"));
        assert!(!meta.contains_key(&("claude-desktop".to_string(), "shared".to_string())));

        let opencode = meta
            .get(&("opencode".to_string(), "shared".to_string()))
            .expect("opencode shares id but stays separate");
        assert_eq!(opencode.project_dir, None);
        assert_eq!(opencode.title, None);
        assert!(!meta.contains_key(&("pi".to_string(), String::new())));
        Ok(())
    }

    #[test]
    fn updating_title_keeps_project_and_clear_removes_override() -> Result<(), AppError> {
        let db = Database::memory()?;
        let sessions = vec![session("pi", "p1", Some("原题"), Some("/work/pi"))];
        sync_session_usage_meta_from_sessions(&db, &sessions)?;

        update_session_usage_meta_title(&db, "pi", "p1", Some("新题"))?;
        let meta = db.list_session_usage_meta()?;
        let entry = meta.get(&("pi".to_string(), "p1".to_string())).unwrap();
        assert_eq!(entry.title.as_deref(), Some("新题"));
        assert_eq!(entry.project_dir.as_deref(), Some("/work/pi"));

        update_session_usage_meta_title(&db, "pi", "p1", None)?;
        let meta = db.list_session_usage_meta()?;
        let entry = meta.get(&("pi".to_string(), "p1".to_string())).unwrap();
        assert_eq!(entry.title, None);
        assert_eq!(entry.project_dir.as_deref(), Some("/work/pi"));
        Ok(())
    }
}
