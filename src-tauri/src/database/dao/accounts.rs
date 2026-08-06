use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use uuid::Uuid;

use crate::{
    accounts::{
        AccountHealthCheck, AccountImportResult, AccountSummary, EncryptedSecret, NewAccountRecord,
        StoredAccountSecret,
    },
    database::{lock_conn, Database},
    error::AppError,
};

impl Database {
    pub fn account_duplicate_exists(&self, duplicate_key: &str) -> Result<bool, AppError> {
        let conn = lock_conn!(self.conn);
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM accounts WHERE duplicate_key = ?1)",
            [duplicate_key],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))
    }

    pub(crate) fn import_accounts(
        &self,
        source_label: &str,
        source_format: &str,
        records: &[NewAccountRecord],
    ) -> Result<AccountImportResult, AppError> {
        let mut conn = lock_conn!(self.conn);
        let transaction = conn
            .transaction()
            .map_err(|error| AppError::Database(error.to_string()))?;
        let source_id = Uuid::new_v4().to_string();
        transaction
            .execute(
                "INSERT INTO account_import_sources (id, source_label, source_format, imported_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    source_id,
                    source_label,
                    source_format,
                    Utc::now().timestamp()
                ],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;

        let mut imported_count = 0;
        let mut skipped_duplicate_count = 0;
        for record in records {
            let inserted = transaction
                .execute(
                    "INSERT OR IGNORE INTO accounts
                     (id, app_type, credential_kind, display_name, identifier_hint, endpoint_url,
                      duplicate_key, ownership_attested, source_id, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?9, ?9)",
                    params![
                        record.id,
                        record.app_type,
                        record.credential_kind,
                        record.display_name,
                        record.identifier_hint,
                        record.endpoint_url,
                        record.duplicate_key,
                        source_id,
                        Utc::now().timestamp(),
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            if inserted == 0 {
                skipped_duplicate_count += 1;
                continue;
            }
            transaction
                .execute(
                    "INSERT INTO account_secrets
                     (account_id, cipher_version, key_version, nonce, ciphertext, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        record.id,
                        record.encrypted.cipher_version,
                        record.encrypted.key_version,
                        record.encrypted.nonce,
                        record.encrypted.ciphertext,
                        Utc::now().timestamp(),
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            imported_count += 1;
        }
        if imported_count == 0 {
            transaction
                .execute(
                    "DELETE FROM account_import_sources WHERE id = ?1",
                    [&source_id],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
        }
        transaction
            .commit()
            .map_err(|error| AppError::Database(error.to_string()))?;
        Ok(AccountImportResult {
            imported_count,
            skipped_duplicate_count,
        })
    }

    pub fn list_accounts(&self) -> Result<Vec<AccountSummary>, AppError> {
        let conn = lock_conn!(self.conn);
        let mut statement = conn
            .prepare(
                "SELECT a.id, a.app_type, a.credential_kind, a.display_name, a.identifier_hint,
                        a.endpoint_url IS NOT NULL, a.ownership_attested, a.created_at,
                        h.category, h.http_status, h.duration_ms, h.checked_at
                 FROM accounts a
                 LEFT JOIN account_health_checks h ON h.id = (
                    SELECT id FROM account_health_checks
                    WHERE account_id = a.id ORDER BY checked_at DESC, id DESC LIMIT 1
                 )
                 ORDER BY a.created_at DESC, a.id DESC",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let rows = statement
            .query_map([], |row| {
                let checked_at: Option<i64> = row.get(11)?;
                let http_status: Option<i64> = row.get(9)?;
                let duration_ms: Option<i64> = row.get(10)?;
                Ok(AccountSummary {
                    id: row.get(0)?,
                    app_type: row.get(1)?,
                    credential_kind: row.get(2)?,
                    display_name: row.get(3)?,
                    identifier_hint: row.get(4)?,
                    endpoint_configured: row.get::<_, i64>(5)? != 0,
                    ownership_attested: row.get::<_, i64>(6)? != 0,
                    created_at: row.get(7)?,
                    last_health_check: checked_at.map(|checked_at| AccountHealthCheck {
                        category: row.get(8).unwrap_or_else(|_| "unknown".to_string()),
                        http_status: http_status.and_then(|value| u16::try_from(value).ok()),
                        duration_ms: duration_ms.and_then(|value| u64::try_from(value).ok()),
                        checked_at,
                    }),
                })
            })
            .map_err(|error| AppError::Database(error.to_string()))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| AppError::Database(error.to_string()))
    }

    pub(crate) fn get_account_secret(
        &self,
        account_id: &str,
    ) -> Result<Option<StoredAccountSecret>, AppError> {
        let conn = lock_conn!(self.conn);
        conn.query_row(
            "SELECT a.id, a.app_type, a.credential_kind, a.endpoint_url, a.ownership_attested,
                    s.cipher_version, s.key_version, s.nonce, s.ciphertext
             FROM accounts a INNER JOIN account_secrets s ON s.account_id = a.id
             WHERE a.id = ?1",
            [account_id],
            |row| {
                Ok(StoredAccountSecret {
                    account_id: row.get(0)?,
                    app_type: row.get(1)?,
                    credential_kind: row.get(2)?,
                    endpoint_url: row.get(3)?,
                    ownership_attested: row.get::<_, i64>(4)? != 0,
                    encrypted: EncryptedSecret {
                        cipher_version: row.get(5)?,
                        key_version: row.get(6)?,
                        nonce: row.get(7)?,
                        ciphertext: row.get(8)?,
                    },
                })
            },
        )
        .optional()
        .map_err(|error| AppError::Database(error.to_string()))
    }

    pub fn save_account_health_check(
        &self,
        account_id: &str,
        result: &AccountHealthCheck,
    ) -> Result<(), AppError> {
        let conn = lock_conn!(self.conn);
        conn.execute(
            "INSERT INTO account_health_checks
             (id, account_id, category, http_status, duration_ms, checked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                Uuid::new_v4().to_string(),
                account_id,
                result.category,
                result.http_status.map(i64::from),
                result
                    .duration_ms
                    .and_then(|value| i64::try_from(value).ok()),
                result.checked_at,
            ],
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
        Ok(())
    }

    pub fn delete_account(&self, account_id: &str) -> Result<bool, AppError> {
        let mut conn = lock_conn!(self.conn);
        let transaction = conn
            .transaction()
            .map_err(|error| AppError::Database(error.to_string()))?;
        let source_id: Option<String> = transaction
            .query_row(
                "SELECT source_id FROM accounts WHERE id = ?1",
                [account_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| AppError::Database(error.to_string()))?;
        let deleted = transaction
            .execute("DELETE FROM accounts WHERE id = ?1", [account_id])
            .map_err(|error| AppError::Database(error.to_string()))?;
        if let Some(source_id) = source_id {
            transaction
                .execute(
                    "DELETE FROM account_import_sources
                     WHERE id = ?1
                       AND NOT EXISTS (SELECT 1 FROM accounts WHERE source_id = ?1)",
                    [source_id],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
        }
        transaction
            .commit()
            .map_err(|error| AppError::Database(error.to_string()))?;
        Ok(deleted > 0)
    }
}
