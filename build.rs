use std::{fs, path::Path};
fn main() {
    println!("cargo:rustc-check-cfg=cfg(embedded_ui)");
    println!("cargo:rerun-if-changed=web/dist");
    let dist = Path::new("web/dist");
    let ready = [
        "index.html.gz",
        "app.js.gz",
        "app.css.gz",
        "mark.svg.gz",
        "licenses.txt.gz",
        "qrcode.js.gz",
        "modules.txt",
        "version",
    ]
    .iter()
    .all(|name| dist.join(name).is_file());
    if ready {
        let mut source =
            String::from("fn embedded_module(name:&str)->Option<&'static [u8]>{match name{\n");
        for file in fs::read_to_string(dist.join("modules.txt"))
            .expect("read UI modules")
            .lines()
        {
            let key = file
                .strip_prefix("module-")
                .and_then(|p| p.strip_suffix(".js"))
                .expect("UI module name");
            assert!(
                key.len() == 8
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
            );
            source.push_str(&format!(r#""{file}"=>Some(include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"),"/web/dist/{file}.gz")).as_slice()),"#));
        }
        source.push_str("_=>None,}}\n");
        let out = std::env::var_os("OUT_DIR").expect("cargo build output path");
        fs::write(Path::new(&out).join("niceapi_modules.rs"), source).expect("embed UI modules");
        println!("cargo:rustc-cfg=embedded_ui");
    } else {
        println!(
            "cargo:warning=Building API only. Run npm ci --prefix web and npm run build --prefix web before cargo build --release to include the UI."
        );
    }
}
