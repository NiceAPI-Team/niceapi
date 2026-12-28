use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::fmt;

pub type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
pub struct Error {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}
impl Error {
    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            code,
            message: message.into(),
        }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(400, "invalid_request", message)
    }
    pub fn missing() -> Self {
        Self::new(404, "not_found", "未找到该资源")
    }
    pub fn forbidden() -> Self {
        Self::new(403, "forbidden", "当前账号没有该操作权限")
    }
    pub fn conflict() -> Self {
        Self::new(409, "conflict", "数据已经变更，请刷新后重试")
    }
    pub fn busy() -> Self {
        Self::new(503, "busy", "服务繁忙，请稍后再试")
    }
    pub fn internal() -> Self {
        Self::new(500, "internal", "无法完成操作，请核对服务日志")
    }
    pub fn as_json(&self) -> Value {
        json!({"error":{"message":self.message,"type":self.code,"code":self.code},"message":self.message,"code":self.code})
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for Error {}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.status, Json(self.as_json())).into_response()
    }
}
impl From<rusqlite::Error> for Error {
    fn from(err: rusqlite::Error) -> Self {
        use rusqlite::{Error as E, ErrorCode as C};
        match &err {
            E::QueryReturnedNoRows => return Self::missing(),
            E::SqliteFailure(e, _) if e.code == C::ConstraintViolation => return Self::conflict(),
            E::SqliteFailure(e, _) if matches!(e.code, C::DatabaseLocked | C::DatabaseBusy) => {
                return Self::busy();
            }
            _ => {}
        }
        // Never send SQL, bound parameters, or file paths back to a client.
        eprintln!("SQLite operation failed: {err}");
        Self::internal()
    }
}

pub fn text<'a>(data: &'a Value, key: &str, max: usize) -> Result<&'a str> {
    data[key]
        .as_str()
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && s.len() <= max * 4
                && s.chars().count() <= max
                && !s.chars().any(char::is_control)
        })
        .ok_or_else(|| Error::invalid(format!("{key} 不能为空，且不超过 {max} 个字符")))
}
pub fn number(data: &Value, key: &str, default: i64, min: i64, max: i64) -> Result<i64> {
    let n = match data.get(key) {
        None => Some(default),
        Some(x) => x.as_i64(),
    };
    n.filter(|v| (min..=max).contains(v))
        .ok_or_else(|| Error::invalid(format!("{key} 需要是 {min} 至 {max} 的整数")))
}
pub fn flag(data: &Value, key: &str, default: bool) -> Result<bool> {
    data.get(key).map_or(Ok(default), |v| {
        v.as_bool()
            .ok_or_else(|| Error::invalid(format!("{key} 需要布尔值")))
    })
}
pub fn choice<'a>(v: &'a str, options: &[&str]) -> Result<&'a str> {
    if options.contains(&v) {
        Ok(v)
    } else {
        Err(Error::invalid("请选择有效的选项"))
    }
}
pub fn strings(data: &Value, max: usize) -> Result<Vec<String>> {
    if data.is_null() {
        return Ok(vec![]);
    }
    let items = data
        .as_array()
        .filter(|a| a.len() <= max)
        .ok_or_else(|| Error::invalid("列表数量或格式错误"))?;
    let mut output = Vec::with_capacity(items.len());
    for val in items {
        let s = val
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160 && !s.chars().any(char::is_control))
            .ok_or_else(|| Error::invalid("无效的列表项"))?;
        if !output.iter().any(|x| x == s) {
            output.push(s.to_owned());
        }
    }
    Ok(output)
}
