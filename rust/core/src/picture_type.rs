// The picture types the app shows, by extension (as src/shared/images.ts) and by content.

/// The extension of the last part of a name, in lower case, without the dot.
fn extension(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    match last.rfind('.') {
        Some(at) if at > 0 => last[at + 1..].to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn by_name(name: &str) -> Option<&'static str> {
    Some(match extension(name).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        _ => return None,
    })
}

/// The extension a picture of a type is saved with.
pub fn ending(kind: &str) -> &'static str {
    match kind {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/avif" => "avif",
        _ => "ico",
    }
}

pub fn by_content(bytes: &[u8]) -> Option<&'static str> {
    let has = |at: usize, text: &[u8]| bytes.get(at..).is_some_and(|rest| rest.starts_with(text));
    let brands = bytes.get(8..bytes.len().min(40)).unwrap_or_default();
    Some(if has(0, b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if has(0, &[255, 216, 255]) {
        "image/jpeg"
    } else if has(0, b"GIF87a") || has(0, b"GIF89a") {
        "image/gif"
    } else if has(0, b"RIFF") && has(8, b"WEBP") {
        "image/webp"
    } else if has(0, b"BM") {
        "image/bmp"
    } else if bytes.len() >= 6 && has(0, &[0, 0, 1, 0]) {
        "image/x-icon"
    } else if has(4, b"ftyp") && brands.windows(4).any(|brand| brand == b"avif" || brand == b"avis") {
        "image/avif"
    } else {
        return None;
    })
}
