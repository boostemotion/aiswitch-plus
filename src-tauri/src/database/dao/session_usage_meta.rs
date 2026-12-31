//! 会话 → 项目/标题元数据映射 DAO。
//!
//! 用量明细只带 `app_type + session_id`，项目路径与显示标题来自会话扫描结果。
//! 映射持久化在 `session_usage_meta`，供 30 天汇总剪枝后的历史查询与标题展示使用。

use std::collections::HashMap;

use rusqlite::params;

use crate::database::{lock_conn, Database};
use crate::error::AppError;

/// 待写入的一行会话元数据映射（`app_type` 已按展示口径折叠）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionUsageMetaUpsert {
    pub app_type: String,
    pub session_id: String,
    pub project_dir: Option<String>,
    pub title: Option<String>,
}

/// 查询侧使用的会话元数据快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionUsageMetaEntry {
    pub project_dir: Option<String>,
    pub title: Option<String>,
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

impl Database {
    /// 批量 upsert 会话元数据。已有非空项目/标题在本次扫描为空时保留，
    /// 避免会话文件暂时不可读时把已知映射擦掉。返回写入的行数。
    pub(crate) fn upsert_session_usage_meta(
        &self,
        rows: &[SessionUsageMetaUpsert],
    ) -> Result<usize, AppError> {
        if rows.is_empty() {
            return Ok(0);
        }
        let conn = lock_conn!(self.conn);
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| AppError::Database(format!("开启会话元数据写入事务失败: {e}")))?;
        let now = now_millis();
        {
            let mut stmt = tx
                .prepare_cached(
                    "INSERT INTO session_usage_meta
                        (app_type, session_id, project_dir, title, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(app_type, session_id) DO UPDATE SET
                        project_dir = COALESCE(excluded.project_dir, session_usage_meta.project_dir),
                        title = COALESCE(excluded.title, session_usage_meta.title),
                        updated_at = excluded.updated_at
                     WHERE COALESCE(excluded.project_dir, session_usage_meta.project_dir)
                               IS NOT session_usage_meta.project_dir
                        OR COALESCE(excluded.title, session_usage_meta.title)
                               IS NOT session_usage_meta.title",
                )
                .map_err(|e| AppError::Database(format!("准备会话元数据写入失败: {e}")))?;
            for row in rows {
                stmt.execute(params![
                    row.app_type,
                    row.session_id,
                    row.project_dir,
                    row.title,
                    now
                ])
                .map_err(|e| AppError::Database(format!("写入会话元数据失败: {e}")))?;
            }
        }
        tx.commit()
            .map_err(|e| AppError::Database(format!("提交会话元数据写入事务失败: {e}")))?;
        Ok(rows.len())
    }

    /// 更新单个会话的显示标题（自定义标题设置/清除时即时生效）。
    /// `title` 为 `None` 时清空标题，让查询回落到 session_id / 下次扫描标题。
    pub(crate) fn update_session_usage_meta_title(
        &self,
        app_type: &str,
        session_id: &str,
        title: Option<&str>,
    ) -> Result<(), AppError> {
        let conn = lock_conn!(self.conn);
        let now = now_millis();
        match title {
            Some(title) => {
                conn.execute(
                    "INSERT INTO session_usage_meta
                        (app_type, session_id, project_dir, title, updated_at)
                     VALUES (?1, ?2, NULL, ?3, ?4)
                     ON CONFLICT(app_type, session_id) DO UPDATE SET
                        title = excluded.title,
                        updated_at = excluded.updated_at",
                    params![app_type, session_id, title, now],
                )
                .map_err(|e| AppError::Database(format!("更新会话元数据标题失败: {e}")))?;
            }
            None => {
                conn.execute(
                    "UPDATE session_usage_meta
                     SET title = NULL, updated_at = ?3
                     WHERE app_type = ?1 AND session_id = ?2",
                    params![app_type, session_id, now],
                )
                .map_err(|e| AppError::Database(format!("清除会话元数据标题失败: {e}")))?;
            }
        }
        Ok(())
    }

    /// 读取全部会话元数据映射：`(app_type, session_id) -> {project_dir, title}`。
    ///
    /// 映射表随会话数量增长而很克制（每会话一行），用量查询一次读入内存再聚合，
    /// 避免每个分组行都联查/回表。
    pub(crate) fn list_session_usage_meta(
        &self,
    ) -> Result<HashMap<(String, String), SessionUsageMetaEntry>, AppError> {
        let conn = lock_conn!(self.conn);
        let mut stmt = conn
            .prepare("SELECT app_type, session_id, project_dir, title FROM session_usage_meta")
            .map_err(|e| AppError::Database(format!("读取会话元数据失败: {e}")))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    (row.get::<_, String>(0)?, row.get::<_, String>(1)?),
                    SessionUsageMetaEntry {
                        project_dir: row.get(2)?,
                        title: row.get(3)?,
                    },
                ))
            })
            .map_err(|e| AppError::Database(format!("查询会话元数据失败: {e}")))?;
        let mut map = HashMap::new();
        for row in rows {
            let (key, entry) =
                row.map_err(|e| AppError::Database(format!("解析会话元数据失败: {e}")))?;
            map.insert(key, entry);
        }
        Ok(map)
    }
}
