// libarchive's own reading files for RAR and 7z (libarchive/, see its README) with the libraries their packing methods
// need; everything is linked into the program.
fn main() {
    println!("cargo:rerun-if-changed=libarchive");
    let mut build = cc::Build::new();
    for entry in std::fs::read_dir("libarchive").unwrap() {
        let file = entry.unwrap().path();
        if file.extension().is_some_and(|extension| extension == "c") {
            build.file(file);
        }
    }
    for name in ["Z", "BZIP2", "LZMA"] {
        for dir in std::env::var(format!("DEP_{name}_INCLUDE")).iter().flat_map(std::env::split_paths) {
            build.include(dir);
        }
    }
    build
        .include("libarchive")
        .define("HAVE_CONFIG_H", None)
        .define("LIBARCHIVE_STATIC", None)
        .define("LZMA_API_STATIC", None)
        .warnings(false)
        .opt_level(2)
        .compile("morph_archive");
    println!("cargo:rustc-link-lib=advapi32");
    println!("cargo:rustc-link-lib=bcrypt");
}
