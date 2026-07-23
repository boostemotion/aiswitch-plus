use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine as _};
use chacha20poly1305::{
    aead::{Aead, AeadCore, KeyInit, OsRng, Payload},
    XChaCha20Poly1305, XNonce,
};

use crate::error::AppError;

pub const ACCOUNT_KEY_VERSION: i32 = 1;
pub const ACCOUNT_CIPHER_VERSION: i32 = 1;
const ACCOUNT_KEYRING_SERVICE: &str = "io.github.aiswitch.account-secrets";
const ACCOUNT_KEYRING_USER: &str = "database-key-v1";

#[derive(Debug, Clone)]
pub struct EncryptedSecret {
    pub cipher_version: i32,
    pub key_version: i32,
    pub nonce: Vec<u8>,
    pub ciphertext: Vec<u8>,
}

/// Loads the dedicated account-secret key from the operating system credential
/// vault. The database never contains this key, and an unavailable vault fails
/// the account feature closed instead of falling back to plaintext storage.
pub fn load_or_create_account_key() -> Result<[u8; 32], AppError> {
    let entry = keyring::Entry::new(ACCOUNT_KEYRING_SERVICE, ACCOUNT_KEYRING_USER)
        .map_err(|_| AppError::Config("无法访问系统凭据存储，账号安全功能不可用".to_string()))?;

    match entry.get_password() {
        Ok(encoded) => decode_key(&encoded),
        Err(keyring::Error::NoEntry) => {
            let cipher = XChaCha20Poly1305::generate_key(&mut OsRng);
            let key: [u8; 32] = cipher.into();
            entry
                .set_password(&STANDARD_NO_PAD.encode(key))
                .map_err(|_| {
                    AppError::Config("无法将账号加密密钥保存到系统凭据存储".to_string())
                })?;
            Ok(key)
        }
        Err(_) => Err(AppError::Config(
            "无法读取系统凭据存储中的账号加密密钥".to_string(),
        )),
    }
}

fn decode_key(encoded: &str) -> Result<[u8; 32], AppError> {
    let bytes = STANDARD_NO_PAD.decode(encoded).map_err(|_| {
        AppError::Config("系统凭据存储中的账号加密密钥无效，拒绝读取账号密钥".to_string())
    })?;
    bytes.try_into().map_err(|_| {
        AppError::Config("系统凭据存储中的账号加密密钥长度无效，拒绝读取账号密钥".to_string())
    })
}

pub fn encrypt_secret(
    key: &[u8; 32],
    account_id: &str,
    credential_kind: &str,
    secret: &str,
) -> Result<EncryptedSecret, AppError> {
    let cipher = XChaCha20Poly1305::new_from_slice(key)
        .map_err(|_| AppError::Config("无法初始化账号加密器".to_string()))?;
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: secret.as_bytes(),
                aad: aad(account_id, credential_kind).as_bytes(),
            },
        )
        .map_err(|_| AppError::Config("无法加密账号凭据".to_string()))?;

    Ok(EncryptedSecret {
        cipher_version: ACCOUNT_CIPHER_VERSION,
        key_version: ACCOUNT_KEY_VERSION,
        nonce: nonce.to_vec(),
        ciphertext,
    })
}

pub fn decrypt_secret(
    key: &[u8; 32],
    account_id: &str,
    credential_kind: &str,
    encrypted: &EncryptedSecret,
) -> Result<String, AppError> {
    if encrypted.cipher_version != ACCOUNT_CIPHER_VERSION
        || encrypted.key_version != ACCOUNT_KEY_VERSION
        || encrypted.nonce.len() != XNonce::default().len()
    {
        return Err(AppError::Config(
            "账号凭据加密格式不受支持或已损坏".to_string(),
        ));
    }

    let cipher = XChaCha20Poly1305::new_from_slice(key)
        .map_err(|_| AppError::Config("无法初始化账号解密器".to_string()))?;
    let plaintext = cipher
        .decrypt(
            XNonce::from_slice(&encrypted.nonce),
            Payload {
                msg: encrypted.ciphertext.as_ref(),
                aad: aad(account_id, credential_kind).as_bytes(),
            },
        )
        .map_err(|_| AppError::Config("账号凭据无法解密或已损坏".to_string()))?;

    String::from_utf8(plaintext)
        .map_err(|_| AppError::Config("账号凭据不是有效的文本格式".to_string()))
}

fn aad(account_id: &str, credential_kind: &str) -> String {
    format!("aiswitch-account-secret:v{ACCOUNT_KEY_VERSION}:{account_id}:{credential_kind}")
}

#[cfg(test)]
mod tests {
    use super::{decrypt_secret, encrypt_secret};

    #[test]
    fn encryption_binds_secret_to_account_and_credential_kind() {
        let key = [7_u8; 32];
        let encrypted = encrypt_secret(&key, "account-a", "access_token", "synthetic-secret")
            .expect("encrypt synthetic credential");

        assert_eq!(
            decrypt_secret(&key, "account-a", "access_token", &encrypted)
                .expect("decrypt with matching AAD"),
            "synthetic-secret"
        );
        assert!(decrypt_secret(&key, "account-b", "access_token", &encrypted).is_err());
        assert!(decrypt_secret(&key, "account-a", "refresh_token", &encrypted).is_err());
    }
}
