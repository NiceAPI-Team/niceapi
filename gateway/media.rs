//! Physical units stay separate from tokens. Holds use the request quantity
//! (or the configured cap for recordings), final invoices use observed delivery.
use crate::{
    error::{Error, Result, choice, number, text},
    money::{self, Invoice, Usage},
    quality,
};
use serde_json::{Value as V, json};
fn basis(unit: &str) -> i64 {
    match unit {
        "audioSecond" => 60,
        "character" => 1_000_000,
        _ => 1,
    }
}
fn limits(unit: &str) -> (i64, i64) {
    match unit {
        "audioSecond" => (600, 86400),
        "character" => (4096, 1_000_000),
        _ => (1, 10),
    }
}
pub fn normalize(raw: &V) -> Result<V> {
    let unit = choice(
        text(raw, "unit", 20)?,
        &["audioSecond", "character", "image"],
    )?;
    let (default, max) = limits(unit);
    let cap = number(raw, "maxQuantity", default, 1, max)?;
    let floor = number(
        raw,
        "minQuantity",
        1,
        1,
        if unit == "image" { 1 } else { cap },
    )?;
    let step = number(raw, "step", 1, 1, if unit == "image" { 1 } else { cap })?;
    let each = money::canonical(&raw["each"])?;
    let mut p = json!({"mode":"metered","each":each,"unit":unit,"basis":basis(unit),"maxQuantity":cap,"minQuantity":floor,"step":step});
    p["quantity"] = json!(cap);
    if invoice(&p, Usage::default())?.amount == 0 || money::units(&p["each"])? <= 0 {
        return Err(Error::invalid("请填写大于零的单位价"));
    }
    p.as_object_mut()
        .ok_or_else(Error::internal)?
        .remove("quantity");
    Ok(p)
}
pub fn validate(rate: &V, kind: &str) -> Result<()> {
    if rate["mode"] == "metered"
        && !matches!(
            (rate["unit"].as_str(), kind),
            (Some("audioSecond"), "transcription" | "translation")
                | (Some("character"), "speech")
                | (Some("image"), "image" | "imageEdit")
        )
    {
        return Err(Error::invalid("计量单位与模型接口不匹配"));
    }
    Ok(())
}
pub fn select(rate: &V, quantity: i64) -> Result<V> {
    let mut p = rate.clone();
    if !(1..=rate["maxQuantity"].as_i64().unwrap_or_default()).contains(&quantity) {
        return Err(Error::new(
            400,
            "quantity_limit",
            "本次用量超过模型允许的单次上限",
        ));
    }
    p["quantity"] = json!(quantity);
    Ok(p)
}
pub fn requires_measurement(rate: &V) -> bool {
    rate["mode"] == "metered"
        || rate["mode"] == "variant"
            && rate["unit"] == "image"
            && rate["quantity"].as_i64().unwrap_or(1) > 1
}
pub fn observed(rate: &V, usage: Usage) -> i64 {
    match rate["unit"].as_str() {
        Some("audioSecond") => usage.detail.audio_seconds,
        Some("character") => usage.detail.characters,
        Some("image") => usage.detail.images,
        _ => 0,
    }
}
pub fn verify(rate: &V, u: Usage) -> Result<()> {
    if !requires_measurement(rate) {
        return Ok(());
    }
    let actual = observed(rate, u);
    if actual <= 0 {
        return Err(Error::new(
            400,
            "measurement_missing",
            "未收到可靠的实际数量，请按上游用量核对或释放预留",
        ));
    }
    if rate["unit"] != "audioSecond" && actual > rate["quantity"].as_i64().unwrap_or_default() {
        return Err(Error::invalid("核对数量超出请求上限"));
    }
    Ok(())
}
pub fn invoice(rate: &V, u: Usage) -> Result<Invoice> {
    let unit = text(rate, "unit", 20)?;
    let actual = observed(rate, u);
    let cap = number(rate, "quantity", 0, 1, limits(unit).1)?;
    let q = if actual > 0 { actual } else { cap };
    let step = number(rate, "step", 1, 1, 1_000_000)?;
    let min = number(rate, "minQuantity", 1, 1, 1_000_000)?;
    let quantity = ((q.max(min) + step - 1) / step) * step;
    let divider = i128::from(basis(unit)) * 10_000;
    let raw = money::units(&rate["each"])?
        * 1000
        * i128::from(quantity)
        * crate::agreements::factor(rate);
    let amount = money::bound((raw + divider - 1) / divider)?;
    Ok(Invoice {
        amount,
        tier: false,
        threshold: None,
        lines: vec![
            json!({"kind":unit,"quantity":quantity,"observed":q,"basis":basis(unit),"unit":rate["each"],"factorBps":rate["agreement"]["bps"],"step":step,"minimum":min,"amount":amount}),
        ],
    })
}

fn count_chars(v: &V) -> Result<i64> {
    let text = v["input"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| Error::invalid("请提供非空的语音合成文本"))?;
    Ok(text.chars().count() as i64)
}
pub fn quantity(ep: &str, body: &V, rate: &V) -> Result<i64> {
    match ep {
        "speech" => count_chars(body),
        "image" | "imageEdit" => {
            let limit = rate["maxQuantity"].as_i64().unwrap_or(1);
            number(body, "n", 1, 1, limit)
        }
        "transcription" | "translation" => {
            let cap = rate["maxQuantity"].as_i64();
            if cap.is_some()
                && !matches!(
                    body["response_format"].as_str(),
                    None | Some("json" | "verbose_json" | "diarized_json")
                )
            {
                return Err(Error::new(
                    400,
                    "duration_required",
                    "按时长计价需要返回音频时长，请使用 JSON 或 verbose_json",
                ));
            }
            Ok(cap.unwrap_or(1))
        }
        _ => Ok(1),
    }
}
fn seconds(b: &V) -> Option<i64> {
    let usage = &b["usage"];
    let v = if usage["type"] == "duration" {
        &usage["seconds"]
    } else {
        &b["duration"]
    };
    let n = v.as_f64()?;
    if !n.is_finite() || n <= 0.0 || n > 86400.0 {
        return None;
    }
    Some(n.ceil() as i64)
}
pub fn measure(ep: &str, body: &V, b: &V, usage: Option<Usage>) -> Option<Usage> {
    let mut u = usage.unwrap_or_default();
    match ep {
        "image" | "imageEdit" => {
            let n = b["data"]
                .as_array()?
                .iter()
                .filter(|v| quality::image(v))
                .count() as i64;
            if n == 0 {
                return None;
            }
            u.detail.images = n.min(body["n"].as_i64().unwrap_or(1))
        }
        "transcription" | "translation" => u.detail.audio_seconds = seconds(b).unwrap_or_default(),
        "speech" => u.detail.characters = count_chars(body).ok()?,
        _ => return usage,
    }
    if u.detail.empty() && usage.is_none() {
        return None;
    }
    Some(u)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn minimum_quantum_and_character_basis() {
        let price=normalize(&json!({"mode":"metered","unit":"audioSecond","each":"0.006","minQuantity":12,"step":5})).unwrap();
        let p = select(&price, 60).unwrap();
        let u = measure(
            "translation",
            &V::Null,
            &json!({"duration":99.99,"usage":{"type":"duration","seconds":8.5}}),
            None,
        )
        .unwrap();
        let result = invoice(&p, u).unwrap();
        assert_eq!(result.amount, 1_500_000);
        assert_eq!(result.lines[0]["observed"], 9);
        assert!(verify(&p, Usage::default()).is_err());
        assert!(
            measure(
                "transcription",
                &V::Null,
                &json!({"duration":10,"usage":{"type":"duration","seconds":-1}}),
                None
            )
            .is_none()
        );
        let p = normalize(&json!({"mode":"metered","unit":"character","each":"15"})).unwrap();
        let u = measure("speech", &json!({"input":"A你🚲"}), &V::Null, None).unwrap();
        assert_eq!(invoice(&select(&p, 3).unwrap(), u).unwrap().amount, 45000);
        assert!(validate(&p, "image").is_err());
        assert!(normalize(&json!({"mode":"metered","unit":"image","each":"1","step":2})).is_err());
    }
}
