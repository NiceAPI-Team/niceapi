fn main() {
    println!("cargo:rustc-check-cfg=cfg(embedded_ui)");
    println!("cargo:rerun-if-changed=web/dist");
    let ready = [
        "index.html.gz",
        "app.js.gz",
        "app.css.gz",
        "mark.svg.gz",
        "licenses.txt.gz",
        "qrcode.js.gz",
        "version",
    ]
    .iter()
    .all(|name| std::path::Path::new("web/dist").join(name).is_file());
    if ready {
        println!("cargo:rustc-cfg=embedded_ui");
    } else {
        println!(
            "cargo:warning=Building API only. Run npm ci --prefix web and npm run build --prefix web before cargo build --release to include the UI."
        );
    }
}
