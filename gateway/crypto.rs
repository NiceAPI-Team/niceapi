//! Wire and storage compatibility with NiceAPI v0.1.0-alpha.2.
use crate::error::{Error, Result};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce, Tag, aead::AeadInPlace};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as URL64};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

pub fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    rand::rng().fill_bytes(&mut bytes);
    bytes
}
pub fn token() -> String {
    URL64.encode(random::<32>())
}
pub fn id(prefix: &str) -> String {
    format!("{prefix}_{}", URL64.encode(random::<12>()))
}
pub fn sha(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
pub fn same(a: &str, b: &str) -> bool {
    bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = OpenOptions::new();
    file.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        file.mode(0o600);
    }
    let mut f = file.open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}
pub struct Vault(Zeroizing<[u8; 32]>);
impl Vault {
    pub fn ephemeral() -> Self {
        Self(Zeroizing::new(random::<32>()))
    }
    pub fn load(dir: &Path, supplied: Option<&str>) -> anyhow::Result<Self> {
        let file = dir.join("master.key");
        let bytes = if let Some(s) = supplied {
            URL64
                .decode(s)
                .map_err(|_| anyhow::anyhow!("NICEAPI_MASTER_KEY 需要 32 字节的 Base64URL 密钥"))?
        } else if file.exists() {
            fs::read(file)?
        } else {
            anyhow::ensure!(
                !dir.join("niceapi.sqlite").exists(),
                "已有数据库缺少 master.key，请恢复原密钥"
            );
            let key = random::<32>();
            write_private(&file, &key)?;
            key.to_vec()
        };
        Ok(Self(Zeroizing::new(
            bytes
                .try_into()
                .map_err(|_| anyhow::anyhow!("无效的主密钥长度"))?,
        )))
    }
    fn cipher(&self) -> Aes256Gcm {
        Aes256Gcm::new((&*self.0).into())
    }
    pub fn seal(&self, plain: &str, label: &str) -> Result<String> {
        let nonce = random::<12>();
        let mut buf = plain.as_bytes().to_vec();
        let tag = self
            .cipher()
            .encrypt_in_place_detached(Nonce::from_slice(&nonce), label.as_bytes(), &mut buf)
            .map_err(|_| Error::internal())?;
        Ok(URL64.encode([&nonce[..], &tag[..], &buf[..]].concat()))
    }
    pub fn open(&self, sealed: &str, label: &str) -> Result<String> {
        let all = URL64.decode(sealed).map_err(|_| Error::internal())?;
        if all.len() < 28 {
            return Err(Error::internal());
        }
        let mut buf = all[28..].to_vec();
        self.cipher()
            .decrypt_in_place_detached(
                Nonce::from_slice(&all[..12]),
                label.as_bytes(),
                &mut buf,
                Tag::from_slice(&all[12..28]),
            )
            .map_err(|_| Error::internal())?;
        String::from_utf8(buf).map_err(|_| Error::internal())
    }
}
pub fn password_hash(password: &str, stored: Option<&str>) -> Result<String> {
    if !(12..=256).contains(&password.encode_utf16().count()) {
        return Err(Error::invalid("密码需为 12 至 256 个字符"));
    }
    let salt = stored
        .and_then(|s| s.split_once(':'))
        .map(|(salt, _)| salt.to_owned())
        .unwrap_or_else(|| URL64.encode(random::<16>()));
    let mut bytes = Zeroizing::new([0u8; 64]);
    let params = scrypt::Params::new(15, 8, 3, 64).map_err(|_| Error::internal())?;
    scrypt::scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut *bytes)
        .map_err(|_| Error::internal())?;
    Ok(format!("{}:{}", salt, URL64.encode(*bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vault_bound_to_channel() {
        let vault = Vault(Zeroizing::new(random()));
        let secret = vault.seal("stored secret", "ch1").unwrap();
        assert_eq!(vault.open(&secret, "ch1").unwrap(), "stored secret");
        assert!(vault.open(&secret, "ch2").is_err());
        assert!(vault.open("unreadable", "ch1").is_err());
    }
}
