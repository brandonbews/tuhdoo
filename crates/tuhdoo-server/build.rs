fn main() {
    // Re-embed Web App assets whenever `web/dist` changes.
    println!("cargo:rerun-if-changed=../../web/dist");
}
