//! 会话自定义标题覆盖。
//!
//! 只保存在 AIswitch+ 数据库里，按 `(provider_id, session_id)` 唯一；
//! 不修改 OpenCode/Codex/Claude/Pi 等应用的原始会话文件或原始标题字段。

use std::collections::HashMap;

use rusqlite::params;

use crate::database::{lock_conn, Database};
use crate::error::AppError;

impl Database {
    /// 全部自定义标题覆盖：`(provider_id, session_id) -> custom_title`。
    pub fn list_session_title_overrides(
        &self,
    ) -> Result<HashMap<(String, String), String>, AppError> {
        let conn = lock_conn!(self.conn);
        let mut stmt = conn
            .prepare("SELECT provider_id, session_id, custom_title FROM session_title_overrides")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut overrides = HashMap::new();
        for row in rows {
            let (provider_id, session_id, custom_title) = row?;
            overrides.insert((provider_id, session_id), custom_title);
        }
        Ok(overrides)
    }

    /// 新增或更新某个会话的自定义标题。
    pub fn set_session_title_override(
        &self,
        provider_id: &str,
        session_id: &str,
        custom_title: &str,
    ) -> Result<(), AppError> {
        let conn = lock_conn!(self.conn);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT INTO session_title_overrides
                (provider_id, session_id, custom_title, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(provider_id, session_id) DO UPDATE SET
                custom_title = excluded.custom_title,
                updated_at = excluded.updated_at",
            params![provider_id, session_id, custom_title, now],
        )?;
        Ok(())
    }

    /// 清除某个会话的自定义标题（不存在也视为成功）。返回是否有删除一行。
    pub fn clear_session_title_override(
        &self,
        provider_id: &str,
        session_id: &str,
    ) -> Result<bool, AppError> {
        let conn = lock_conn!(self.conn);
        let affected = conn.execute(
            "DELETE FROM session_title_overrides
             WHERE provider_id = ?1 AND session_id = ?2",
            params![provider_id, session_id],
        )?;
        Ok(affected > 0)
    }
}
