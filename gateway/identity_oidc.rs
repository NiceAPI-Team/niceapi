//! Authorization-code OIDC only. Issuer and keys endpoint are pinned by the
//! operator. No network locations, algorithms or keys come from the token.
use super::*;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};

pub(super) fn nonce(verifier: &str) -> String {
    sha(&format!("niceapi.oidc.v1:{verifier}"))
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    iss: String,
    aud: V,
    azp: Option<String>,
    iat: i64,
    exp: i64,
    nonce: String,
}
fn subject(p: &Provider, c: Claims, verifier: &str, at: i64) -> Option<String> {
    if c.sub.is_empty()
        || c.sub.len() > 255
        || !c.sub.bytes().all(|b| b.is_ascii_graphic())
        || c.iss != p.issuer
        || c.nonce != nonce(verifier)
        || c.iat > at + 30
        || c.iat < at - 600
        || c.exp <= at
        || c.exp <= c.iat
        || c.azp.as_deref().is_some_and(|x| x != p.client)
    {
        return None;
    }
    // Only this relying party is trusted. Reject a token shared with another app.
    match c.aud {
        V::String(v) if v == p.client => (),
        V::Array(v) if v.len() == 1 && v[0] == p.client => (),
        _ => return None,
    }
    Some(c.sub)
}
fn authenticate(p: &Provider, token: &str, keys: &V, verifier: &str) -> Option<String> {
    if token.len() > 16384 {
        return None;
    }
    let h = decode_header(token).ok()?;
    if h.alg != Algorithm::RS256
        || h.jku.is_some()
        || h.jwk.is_some()
        || h.x5u.is_some()
        || h.crit.is_some()
        || h.typ
            .as_deref()
            .is_some_and(|v| !v.eq_ignore_ascii_case("JWT"))
    {
        return None;
    }
    let kid = h.kid?;
    if kid.is_empty() || kid.len() > 256 {
        return None;
    }
    let mut list = keys["keys"].as_array()?.iter().filter(|k| k["kid"] == kid);
    let k = list.next()?;
    if list.next().is_some()
        || k["kty"] != "RSA"
        || k.get("alg").is_some_and(|a| a != "RS256")
        || k.get("use").is_some_and(|v| v != "sig")
        || k.get("key_ops").is_some_and(|v| {
            !v.as_array()
                .is_some_and(|a| a.iter().any(|x| x == "verify"))
        })
    {
        return None;
    }
    let (n, e) = (k["n"].as_str()?, k["e"].as_str()?);
    if !(342..=1366).contains(&n.len()) || e.len() > 12 {
        return None;
    }
    let key = DecodingKey::from_rsa_components(n, e).ok()?;
    let mut opts = Validation::new(Algorithm::RS256);
    opts.set_issuer(&[&p.issuer]);
    opts.set_audience(&[&p.client]);
    opts.set_required_spec_claims(&["exp", "iss", "sub", "aud"]);
    opts.validate_nbf = true;
    opts.leeway = 30;
    let claims = decode::<Claims>(token, &key, &opts).ok()?.claims;
    subject(p, claims, verifier, crate::db::now() / 1000)
}
pub(super) async fn verify(
    p: &Provider,
    client: &reqwest::Client,
    body: &[u8],
    verifier: &str,
) -> Option<String> {
    #[derive(Deserialize)]
    struct Exchange<'a> {
        id_token: &'a str,
        error: Option<V>,
    }
    let grant: Exchange<'_> = serde_json::from_slice(body).ok()?;
    if grant.error.is_some() || grant.id_token.len() > 16384 {
        return None;
    }
    let response = client
        .get(&p.userinfo_url)
        .timeout(Duration::from_secs(8))
        .header("accept", "application/json")
        .send()
        .await
        .ok()?;
    let raw = handoff::body(response).await?;
    let keys: V = serde_json::from_slice(&raw).ok()?;
    authenticate(p, grant.id_token, &keys, verifier)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn app(entry: V) -> Option<Provider> {
        let mut v = json!({"id":"studio","clientId":"app-id"});
        for (k, x) in entry.as_object()? {
            v[k] = x.clone()
        }
        parse("https://nice.example.com", &json!([v]).to_string(), |_| {
            Some("testing-credential-fixture".into())
        })?
        .pop()
    }
    fn org() -> V {
        json!({"template":"oidc","origin":"https://login.example.com","issuerPath":"/realm/a","authorizePath":"/authorize","tokenPath":"/token","jwksPath":"/keys"})
    }
    #[test]
    fn issuer_nonce_audience_and_expiration_are_bound() {
        let p = app(org()).unwrap();
        let claims = json!({"iss":p.issuer,"sub":"some|stable:id","aud":"app-id","nonce":nonce("key"),"iat":1000,"exp":1600});
        let check = |v| subject(&p, serde_json::from_value(v).unwrap(), "key", 1200);
        assert_eq!(check(claims.clone()).unwrap(), "some|stable:id");
        for (k, x) in [
            ("iss", json!("https://login.example.com")),
            ("nonce", json!("old")),
            ("aud", json!(["app-id", "another"])),
            ("azp", json!("other")),
            ("iat", json!(1500)),
            ("exp", json!(1200)),
        ] {
            let mut v = claims.clone();
            v[k] = x;
            assert!(check(v).is_none());
        }
        let mut invalid = org();
        invalid["jwksPath"] = json!("//other.invalid/keys");
        assert!(app(invalid).is_none());
        let url = p.url("state", "key");
        assert!(
            url.contains("nonce=")
                && url.contains("code_challenge=")
                && url.contains("scope=openid")
        );
    }
    #[test]
    fn fixed_social_templates_keep_credentials_on_server() {
        for name in ["linuxdo", "wechat", "telegram"] {
            let p = app(json!({"template":name})).unwrap();
            let url = p.url("state", "verifier");
            assert!(url.contains("state=state") && !url.contains("testing-credential"));
            assert!(
                app(json!({"template":name,"origin":"https://override.example.com"})).is_none()
            );
            if name == "wechat" {
                assert!(url.ends_with("#wechat_redirect") && url.contains("appid="));
            } else {
                assert!(url.contains("S256"))
            }
        }
        let p = app(json!({"template":"linuxdo","minTrustLevel":2})).unwrap();
        let mut profile = json!({"id":123,"trust_level":1,"active":true,"silenced":false});
        let check = |v: &V| p.subject(v.to_string().as_bytes());
        assert!(check(&profile).is_none());
        profile["trust_level"] = json!(2);
        assert_eq!(check(&profile).unwrap(), "123");
        profile["silenced"] = json!(true);
        assert!(check(&profile).is_none());
    }
    #[test]
    fn signed_oidc_fixture() {
        // Generated on demand by scripts/rust/oidc.mjs with a disposable key.
        let Ok(raw) = std::env::var("NICEAPI_TEST_OIDC") else {
            return;
        };
        let data: V = serde_json::from_str(&raw).unwrap();
        let p = app(org()).unwrap();
        let verify =
            |name: &str| authenticate(&p, data[name].as_str().unwrap(), &data["jwks"], "verifier");
        assert_eq!(verify("valid").unwrap(), "team-member");
        assert!(verify("untrusted").is_none());
        assert!(verify("wrongAudience").is_none());
    }
}
