//! The source row selects a fixed URL. No caller-controlled URL, redirect or
//! custom header is ever combined with an upstream credential.
use crate::{adapter, money::usd, network::Network};
use reqwest::RequestBuilder;
use serde_json::{Value as V, json};
use std::time::Duration;

#[derive(Debug, Copy, Clone, PartialEq)]
pub(super) enum Vendor {
    DeepSeek,
    KimiCn,
    Kimi,
    OpenRouter,
    Novita,
}
#[derive(Debug, Copy, Clone, PartialEq)]
pub(super) enum Issue {
    Denied,
    InvalidKey,
    Limited,
    Transport,
    Format,
    Unavailable,
}
impl Issue {
    pub fn code(self) -> &'static str {
        match self {
            Self::Denied => "denied",
            Self::InvalidKey => "credential",
            Self::Limited => "limited",
            Self::Transport => "network",
            Self::Format => "format",
            Self::Unavailable => "unavailable",
        }
    }
}
type Check<T> = std::result::Result<T, Issue>;
impl Vendor {
    pub fn from_channel(row: &V) -> Option<Self> {
        if row["provider"] != "openai" {
            return None;
        }
        match (row["url"].as_str()?, row["profile"].as_str().unwrap_or("")) {
            ("https://api.deepseek.com" | "https://api.deepseek.com/v1", "") => {
                Some(Self::DeepSeek)
            }
            ("https://api.moonshot.cn/v1", "") => Some(Self::KimiCn),
            ("https://api.moonshot.ai/v1", "") => Some(Self::Kimi),
            ("https://api.novita.ai/openai/v1", "") => Some(Self::Novita),
            ("https://openrouter.ai/api/v1", "" | "openrouter") => Some(Self::OpenRouter),
            _ => None,
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::DeepSeek => "DeepSeek",
            Self::KimiCn => "Kimi · 中国",
            Self::Kimi => "Kimi · 国际",
            Self::OpenRouter => "OpenRouter",
            Self::Novita => "Novita AI",
        }
    }
    fn url(self, key_only: bool) -> &'static str {
        match self {
            Self::DeepSeek => "https://api.deepseek.com/user/balance",
            Self::KimiCn => "https://api.moonshot.cn/v1/users/me/balance",
            Self::Kimi => "https://api.moonshot.ai/v1/users/me/balance",
            Self::OpenRouter if key_only => "https://openrouter.ai/api/v1/key",
            Self::OpenRouter => "https://openrouter.ai/api/v1/credits",
            Self::Novita => "https://api.novita.ai/openapi/v1/billing/balance/detail",
        }
    }
    fn request(self, net: &Network, secret: &str, key_only: bool) -> RequestBuilder {
        net.public_client()
            .get(self.url(key_only))
            .timeout(Duration::from_secs(5))
            .header("accept", "application/json")
            .header("content-type", "application/json")
            .bearer_auth(secret)
    }
    pub async fn check(self, net: &Network, secret: &str) -> Check<V> {
        let result = get(self.request(net, secret, false)).await;
        // Non-admin inference keys may only see their own cap. Never probe
        // another account, region, or host after a failure.
        if self == Self::OpenRouter && matches!(result, Err(Issue::Denied)) {
            return key_scope(&get(self.request(net, secret, true)).await?).ok_or(Issue::Format);
        }
        self.decode(&result?).ok_or(Issue::Format)
    }
    fn decode(self, body: &V) -> Option<V> {
        let data = &body["data"];
        match self {
            Self::DeepSeek => {
                let usable = body["is_available"].as_bool()?;
                let mut entries = vec![];
                for item in body["balance_infos"].as_array()? {
                    let c = item["currency"].as_str()?;
                    if !matches!(c, "USD" | "CNY") || entries.iter().any(|x: &V| x["currency"] == c)
                    {
                        return None;
                    }
                    entries.push(json!({
                        "currency":c, "remaining":usd(read(&item["total_balance"])?),
                        "bonus":usd(read(&item["granted_balance"])?),
                        "cash":usd(read(&item["topped_up_balance"])?)
                    }));
                }
                (!entries.is_empty())
                    .then(|| json!({"scope":"account","usable":usable,"entries":entries}))
            }
            Self::KimiCn | Self::Kimi => {
                if body["status"] != true || body["code"] != 0 {
                    return None;
                }
                let c = if self == Self::KimiCn { "CNY" } else { "USD" };
                // If cash is negative Kimi may report the voucher value as
                // available. Always use the provider's own aggregate.
                let n = read(&data["available_balance"])?;
                Some(json!({"scope":"account","usable":n>0,"entries":[{
                    "currency":c,"remaining":usd(n),
                    "bonus":usd(read(&data["voucher_balance"])?),
                    "cash":usd(read(&data["cash_balance"])?)
                }]}))
            }
            Self::OpenRouter => {
                let total = read(&data["total_credits"])?;
                let used = read(&data["total_usage"])?;
                let remaining = total.checked_sub(used)?;
                Some(json!({"scope":"account","entries":[{
                    "currency":"USD","remaining":usd(remaining),"total":usd(total),"used":usd(used)
                }]}))
            }
            Self::Novita => {
                // Novita reports integer hundredths of a cent.
                let scaled = |k: &str| {
                    let i = body[k].as_str()?.parse::<i64>().ok()?;
                    Some(usd(i.checked_mul(100_000)?))
                };
                Some(json!({"scope":"account","entries":[{
                    "currency":"USD","remaining":scaled("availableBalance")?,
                    "cash":scaled("cashBalance")?,"limit":scaled("creditLimit")?,
                    "pending":scaled("pendingCharges")?,"debt":scaled("outstandingInvoices")?
                }]}))
            }
        }
    }
}

fn key_scope(body: &V) -> Option<V> {
    let d = &body["data"];
    let usage = usd(read(&d["usage"])?);
    let (limit, remaining) = if d.get("limit")?.is_null() && d.get("limit_remaining")?.is_null() {
        (None, None)
    } else {
        (
            Some(usd(read(&d["limit"])?)),
            Some(usd(read(&d["limit_remaining"])?)),
        )
    };
    let reset = d["limit_reset"]
        .as_str()
        .filter(|s| matches!(*s, "daily" | "weekly" | "monthly"));
    Some(json!({"scope":"key","entries":[{
        "currency":"USD","limit":limit,"remaining":remaining,"used":usage,"reset":reset
    }]}))
}

// Observation only. Normalize upstream numbers and strings to a bounded
// decimal before persisting them. The response can never become a ledger entry.
pub(super) fn read(v: &V) -> Option<i64> {
    let n = match v {
        V::String(s) if s.len() <= 48 => s.parse::<f64>().ok()?,
        V::Number(n) => n.as_f64()?,
        _ => return None,
    };
    (n.is_finite() && n.abs() <= 1e9).then(|| (n * 1e9).round() as i64)
}

fn status(code: u16) -> Check<()> {
    match code {
        200 => Ok(()),
        401 => Err(Issue::InvalidKey),
        403 => Err(Issue::Denied),
        429 => Err(Issue::Limited),
        _ => Err(Issue::Unavailable),
    }
}
async fn get(req: RequestBuilder) -> Check<V> {
    let resp = req.send().await.map_err(|_| Issue::Transport)?;
    status(resp.status().as_u16())?;
    let body = adapter::limited(resp, 32 * 1024)
        .await
        .map_err(|_| Issue::Format)?;
    serde_json::from_slice(&body).map_err(|_| Issue::Format)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balance_destinations_are_fixed_even_with_explicitly_allowed_private_origins() {
        let net = Network::new("http://127.0.0.1:9000", false).unwrap();
        let channel = |url: &str| json!({"provider":"openai","url":url});
        for (base, target) in [
            (
                "https://api.deepseek.com/v1",
                "https://api.deepseek.com/user/balance",
            ),
            (
                "https://api.moonshot.cn/v1",
                "https://api.moonshot.cn/v1/users/me/balance",
            ),
            (
                "https://api.moonshot.ai/v1",
                "https://api.moonshot.ai/v1/users/me/balance",
            ),
            (
                "https://api.novita.ai/openai/v1",
                "https://api.novita.ai/openapi/v1/billing/balance/detail",
            ),
            (
                "https://openrouter.ai/api/v1",
                "https://openrouter.ai/api/v1/credits",
            ),
        ] {
            let vendor = Vendor::from_channel(&channel(base)).unwrap();
            let request = vendor
                .request(&net, "balance-fixture", false)
                .build()
                .unwrap();
            assert_eq!(request.url().as_str(), target);
            assert_eq!(request.method(), "GET");
            assert_eq!(request.headers()["authorization"], "Bearer balance-fixture");
            assert!(request.headers()["authorization"].is_sensitive());
            assert!(request.body().is_none());
        }
        assert_eq!(
            Vendor::OpenRouter.url(true),
            "https://openrouter.ai/api/v1/key"
        );
        for bad in [
            "http://127.0.0.1:9000",
            "http://api.deepseek.com",
            "https://api.deepseek.com.example.org",
            "https://api.deepseek.com@other.example.org",
            "https://api.deepseek.com/v1/other",
            "https://api.moonshot.ai/v1?key=foo",
            "https://api.moonshot.cn:8080/v1",
            "https://openrouter.ai/api/v10",
            "https://api.siliconflow.cn/v1",
            "https://api.siliconflow.com/v1",
        ] {
            assert!(Vendor::from_channel(&channel(bad)).is_none());
        }
        let mut wrong = channel("https://api.deepseek.com");
        wrong["profile"] = json!("openrouter");
        assert!(Vendor::from_channel(&wrong).is_none());
        wrong["profile"] = V::Null;
        wrong["provider"] = json!("anthropic");
        assert!(Vendor::from_channel(&wrong).is_none());
        assert_eq!(status(302), Err(Issue::Unavailable));
        assert_eq!(status(403), Err(Issue::Denied));
        assert_eq!(status(429), Err(Issue::Limited));
    }

    #[test]
    fn currency_and_balance_are_not_inferred_from_total_or_account_name() {
        let mut data = json!({"is_available":false,"email":"private","balance_infos":[
            {"currency":"USD","total_balance":"12","topped_up_balance":"10","granted_balance":"2"},
            {"currency":"CNY","total_balance":"-0.01","topped_up_balance":"-0.01","granted_balance":"0"}
        ]});
        let v = Vendor::DeepSeek.decode(&data).unwrap();
        assert_eq!(v["usable"], false);
        assert_eq!(v["entries"][0]["bonus"], "2");
        assert_eq!(v["entries"][1]["remaining"], "-0.01");
        assert!(!v.to_string().contains("private"));
        data["balance_infos"][0]["currency"] = json!("CNY");
        assert!(Vendor::DeepSeek.decode(&data).is_none());
        let mut k = json!({"code":0,"status":true,"data":{"available_balance":49.58894,"cash_balance":-4,"voucher_balance":49.58894}});
        for (vendor, code) in [(Vendor::KimiCn, "CNY"), (Vendor::Kimi, "USD")] {
            let entry = vendor.decode(&k).unwrap();
            assert_eq!(entry["entries"][0]["currency"], code);
            assert_eq!(entry["entries"][0]["remaining"], "49.58894")
        }
        k["code"] = json!(1);
        assert!(Vendor::Kimi.decode(&k).is_none());
        let v=Vendor::Novita.decode(&json!({"availableBalance":"1000000","cashBalance":"800000","creditLimit":"200000","pendingCharges":"1","outstandingInvoices":"0"})).unwrap();
        assert_eq!(v["entries"][0]["remaining"], "100");
        assert_eq!(v["entries"][0]["pending"], "0.0001");
        for n in [
            json!("NaN"),
            json!("Infinity"),
            json!("secret"),
            json!(1e21),
            json!(null),
        ] {
            assert!(read(&n).is_none());
        }
    }

    #[test]
    fn router_account_and_key_limits_are_distinct() {
        let v = Vendor::OpenRouter
            .decode(&json!({"data":{"total_credits":1,"total_usage":1.00001}}))
            .unwrap();
        assert_eq!(v["scope"], "account");
        assert_eq!(v["entries"][0]["remaining"], "-0.00001");
        let mut d = json!({"data":{"label":"private","limit":50,"limit_remaining":3.2,"limit_reset":"weekly","usage":700}});
        let v = key_scope(&d).unwrap();
        assert_eq!(v["scope"], "key");
        assert_eq!(v["entries"][0]["remaining"], "3.2");
        assert!(!v.to_string().contains("private"));
        d["data"]["limit"] = V::Null;
        d["data"]["limit_remaining"] = V::Null;
        assert_eq!(key_scope(&d).unwrap()["entries"][0]["remaining"], V::Null);
        assert!(Vendor::OpenRouter.decode(&d).is_none());
        assert!(key_scope(&json!({"error":"do-not-leak"})).is_none());
    }
}
