//! Keep authenticator data and verification decisions inside webauthn-rs.
//! The application binds each ceremony to its original account, session,
//! exact web origin and a single local credential across asynchronous work.
use super::*;

pub(super) struct Enrollment {
    session: String,
    owner: String,
    account: String,
    name: String,
    handle: Uuid,
    state: PasskeyRegistration,
}

pub(super) fn start_registration(
    db: &Store,
    site: &Site,
    s: &Session,
    d: &V,
) -> Result<(Enrollment, V)> {
    let name = text(d, "name", 40)?.to_owned();
    let records = data::owned(db, &s.id)?;
    if records.len() >= MAX_KEYS {
        return Err(Error::invalid(
            "最多可添加 8 个通行密钥，请先撤销不再使用的密钥。",
        ));
    }
    let current = records
        .iter()
        .filter(|r| r.origin == site.origin)
        .collect::<Vec<_>>();
    let handle = current.first().map_or_else(
        || Uuid::from_bytes(crate::crypto::random::<16>()),
        |r| r.handle,
    );
    let ids = current
        .iter()
        .map(|r| r.credential.cred_id().clone())
        .collect::<Vec<_>>();
    let (options, state) = site
        .rp
        .start_passkey_registration(handle, &s.name, &s.name, (!ids.is_empty()).then_some(ids))
        .map_err(|_| Error::internal())?;
    // Discovery is required by the username-less sign-in button. Keep the
    // library's required UV policy and credential exclusion list intact.
    let mut out = json!({"publicKey":options.public_key});
    let selection = &mut out["publicKey"]["authenticatorSelection"];
    selection["residentKey"] = json!("required");
    selection["requireResidentKey"] = json!(true);
    Ok((
        Enrollment {
            session: s.hash.clone(),
            owner: s.id.clone(),
            account: data::account(db, &s.id)?.0,
            name,
            handle,
            state,
        },
        out,
    ))
}

fn checked(d: &V, site: &Site) -> Result<()> {
    let c = &d["credential"];
    let id = c["id"].as_str().ok_or_else(invalid)?;
    if c["type"] != "public-key"
        || c["rawId"] != id
        || id.len() > 1364
        || B64
            .decode(id)
            .map_or(true, |b| b.is_empty() || b.len() > 1023)
        || c["clientExtensionResults"]["credProps"]["rk"] == false
    {
        return Err(invalid());
    }
    let raw = B64
        .decode(
            c["response"]["clientDataJSON"]
                .as_str()
                .ok_or_else(invalid)?,
        )
        .map_err(|_| invalid())?;
    let client: V = serde_json::from_slice(&raw).map_err(|_| invalid())?;
    if client["origin"] != site.origin
        || client.get("crossOrigin").is_some_and(|v| v != false)
        || client.get("topOrigin").is_some()
    {
        return Err(invalid());
    }
    Ok(())
}

async fn offthread<T: Send + 'static>(
    app: &App,
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let permit = app
        .auth
        .workers
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::new(429, "busy", "登录请求过多，请稍后再试"))?;
    tokio::task::spawn_blocking(move || {
        let _guard = permit;
        f()
    })
    .await
    .map_err(|_| invalid())?
}

pub(super) async fn finish_registration(
    app: &App,
    site: Arc<Site>,
    enrollment: Enrollment,
    hash: String,
    csrf: String,
    mut d: V,
    expires: i64,
) -> Result<V> {
    let Enrollment {
        session,
        owner,
        account,
        name,
        handle,
        state,
    } = enrollment;
    if !same(&hash, &session) {
        return Err(expired());
    }
    let h = hash.clone();
    let token = csrf.clone();
    app.db
        .call(move |db| require(db, &h, Some(&token)).map(|_| ()))
        .await?;
    checked(&d, &site)?;
    let reg: RegisterPublicKeyCredential =
        serde_json::from_value(d["credential"].take()).map_err(|_| invalid())?;
    let verifier = site.clone();
    let credential = offthread(app, move || {
        let key = verifier
            .rp
            .finish_passkey_registration(&reg, &state)
            .map_err(|_| invalid())?;
        if key.cred_id().as_slice() != reg.raw_id.as_slice() {
            return Err(invalid());
        }
        Ok(key)
    })
    .await?;
    app.db
        .write(move |db| {
            let s = require(db, &hash, Some(&csrf))?;
            if expires <= now() || owner != s.id || !same(&account, &data::account(db, &s.id)?.0) {
                return Err(expired());
            }
            data::insert(db, &site, &s, handle, name, credential)
        })
        .await
}

pub(super) async fn verify(
    app: &App,
    site: Arc<Site>,
    state: DiscoverableAuthentication,
    hash: String,
    mut d: V,
    expires: i64,
) -> Result<data::Proof> {
    checked(&d, &site)?;
    let reg: PublicKeyCredential =
        serde_json::from_value(d["credential"].take()).map_err(|_| invalid())?;
    let (handle, raw) = site
        .rp
        .identify_discoverable_authentication(&reg)
        .map_err(|_| invalid())?;
    let storage = data::location(raw);
    let location = storage.clone();
    let origin = site.origin.clone();
    let (mut credential, stamp, account) = app
        .db
        .call(move |db| {
            data::anonymous(db, &hash)?;
            let (record, stamp) = data::get(db, &location)?;
            if record.origin != origin || record.handle != handle {
                return Err(invalid());
            }
            let account = data::account(db, &record.owner)?.0;
            Ok((record.credential, stamp, account))
        })
        .await?;
    let credential = offthread(app, move || {
        let result = site
            .rp
            .finish_discoverable_authentication_v2(&reg, state, &credential)
            .map_err(|_| invalid())?;
        if !result.user_verified() || credential.update_credential(&result).is_none() {
            return Err(invalid());
        }
        Ok(credential)
    })
    .await?;
    app.db
        .write(move |db| data::verified(db, storage, &stamp, &account, credential, expires))
        .await
}
