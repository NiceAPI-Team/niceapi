use crate::{
    error::{Error, Result},
    network::header,
};
use axum::{body::Body, http::HeaderMap, response::Response};
use bytes::Bytes;
use std::io::Read;

#[cfg(embedded_ui)]
include!(concat!(env!("OUT_DIR"), "/niceapi_modules.rs"));
pub fn accepts_gzip(h: &HeaderMap) -> bool {
    header(h, "accept-encoding").is_some_and(|s| {
        s.split(',').any(|enc| {
            let mut split = enc.split(';');
            split
                .next()
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("gzip"))
                && split.all(|param| {
                    param
                        .trim()
                        .strip_prefix("q=")
                        .and_then(|v| v.parse::<f32>().ok())
                        != Some(0.0)
                })
        })
    })
}
fn module(name: &str) -> bool {
    name.strip_prefix("module-")
        .and_then(|name| name.strip_suffix(".js"))
        .is_some_and(|key| {
            key.len() == 8
                && key
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        })
}
#[cfg(embedded_ui)]
fn embedded(name: &str) -> Option<&'static [u8]> {
    Some(match name {
        "index.html" => include_bytes!("../web/dist/index.html.gz").as_slice(),
        "qrcode.js" => include_bytes!("../web/dist/qrcode.js.gz").as_slice(),
        "app.js" => include_bytes!("../web/dist/app.js.gz").as_slice(),
        "app.css" => include_bytes!("../web/dist/app.css.gz").as_slice(),
        "mark.svg" => include_bytes!("../web/dist/mark.svg.gz").as_slice(),
        "licenses.txt" => include_bytes!("../web/dist/licenses.txt.gz").as_slice(),
        _ => return embedded_module(name),
    })
}
#[cfg(not(embedded_ui))]
fn embedded(_name: &str) -> Option<&'static [u8]> {
    None
}
fn asset(name: &str) -> Option<Bytes> {
    #[cfg(debug_assertions)]
    if let Ok(data) = std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("web/dist")
            .join(format!("{name}.gz")),
    ) {
        return Some(Bytes::from(data));
    }
    embedded(name).map(Bytes::from_static)
}
pub fn render(path: &str, h: &HeaderMap) -> Result<Response> {
    let (file, mime) = match path {
        "/" | "/index.html" => ("index.html", "text/html; charset=utf-8"),
        "/qrcode.js" => ("qrcode.js", "text/javascript; charset=utf-8"),
        "/app.js" => ("app.js", "text/javascript; charset=utf-8"),
        "/app.css" => ("app.css", "text/css; charset=utf-8"),
        "/mark.svg" | "/favicon.ico" => ("mark.svg", "image/svg+xml"),
        "/licenses.txt" => ("licenses.txt", "text/plain; charset=utf-8"),
        _ if path.strip_prefix('/').is_some_and(module) => {
            (&path[1..], "text/javascript; charset=utf-8")
        }
        _ => return Err(Error::missing()),
    };
    let packed = asset(file).ok_or_else(|| {
        if module(file) {
            return Error::missing();
        }
        Error::new(
            503,
            "ui_missing",
            "此构建仅提供 API。请运行 npm run build --prefix web 并重新构建。",
        )
    })?;
    let gzip = accepts_gzip(h);
    let mut reply = Response::builder()
        .header("content-type", mime)
        .header("vary", "Accept-Encoding")
        .header(
            "cache-control",
            if module(file) {
                "public, max-age=31536000, immutable"
            } else if file == "index.html" {
                "no-cache"
            } else {
                "public, max-age=3600"
            },
        );
    let data = if gzip {
        reply = reply.header("content-encoding", "gzip");
        packed
    } else {
        let mut data = Vec::new();
        flate2::read::GzDecoder::new(packed.as_ref())
            .read_to_end(&mut data)
            .map_err(|_| Error::internal())?;
        Bytes::from(data)
    };
    reply.body(Body::from(data)).map_err(|_| Error::internal())
}
