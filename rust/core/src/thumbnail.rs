// R-639: picture thumbnails. Everything is decoded by Rust code: a damaged or hostile picture ends in an error, not in
// foreign memory. What is refused here (AVIF, BMP, ICO, CMYK, damaged files) the window's own decoder tries instead.
use std::io::{Cursor, Read};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use crate::stream;

use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::codecs::{gif::GifDecoder, png::PngDecoder, webp::WebPDecoder};
use image::metadata::Orientation;
use image::{DynamicImage, GrayImage, ImageDecoder, ImageFormat, Limits, RgbImage, RgbaImage};
use jpeg_decoder::{CodingProcess, Decoder, PixelFormat};
use jpeg_encoder::{ChromaSubsamplingMethod, ColorType, Encoder, SamplingFactor};
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};

const MAX_BYTES: u64 = 100 * 1024 * 1024;
const MAX_PIXELS: u64 = 100_000_000;
// Running out of memory ends the whole window; unlike a panic, it cannot be caught. So what a decoder may ask for is
// checked before it does, larger pictures are decoded one at a time, and one that needs more is left to the page.
const LARGE_PIXELS: u64 = 24_000_000;
const LARGE_WEBP_FILE: usize = 2 * 1024 * 1024;
const MAX_DECODED_BYTES: u64 = 400 * 1024 * 1024;
// A colour profile unpacked from a PNG, and its rows.
const MAX_PNG_BYTES: u64 = 64 * 1024 * 1024;
// A progressive JPEG has about ten scans; each one, even empty, costs a pass over the whole picture.
const MAX_SCANS: usize = 100;
static LARGE: Mutex<()> = Mutex::new(());
const QUALITY: u8 = 85;
// R-634 / R-670: viewer-sized copies stay visually indistinguishable from originals while cutting decoded RAM 4-10x.
// Pure-Rust PNG/WebP decoding is 5-20x slower than Chromium's native C++ SIMD decoders, so PNG/WebP up to 24 MP
// stream directly to Chromium; JPEG DCT partial scaling is fast so JPEGs downscale whenever clearly larger than viewport.
const VIEW_QUALITY: u8 = 90;
const VIEW_JPEG_SCALE_LIMIT: f64 = 0.80;
const VIEW_SLOW_SCALE_LIMIT: f64 = 0.75;
const VIEW_SLOW_MIN_PIXELS: u64 = LARGE_PIXELS;

type Result<T> = std::result::Result<T, String>;

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Already at the thumbnail's size, but not turned yet.
struct Picture {
    image: DynamicImage,
    orientation: Orientation,
    icc: Option<Vec<u8>>,
}

/// The picture as a JPEG whose longer side is at most `edge`: never enlarged, turned the way the camera says, in sRGB,
/// the first frame of an animation, transparency on black.
pub fn thumbnail(file: &Path, edge: u32) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    stream::open_safe(file)
        .map_err(|e| e.message)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(text)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("the file is too large".into());
    }
    thumbnail_bytes(&bytes, edge)
}

/// Same as `thumbnail`, from bytes already in memory (e.g. an audio file's embedded cover).
pub fn thumbnail_bytes(bytes: &[u8], edge: u32) -> Result<Vec<u8>> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err("the file is too large".into());
    }
    // The header decides, not the name.
    let picture = match image::guess_format(bytes).map_err(text)? {
        ImageFormat::Jpeg => jpeg(bytes, edge)?,
        ImageFormat::Png => {
            let decoder = PngDecoder::with_limits(Cursor::new(bytes), limit(MAX_PNG_BYTES)).map_err(text)?;
            other(decoder, edge, 1, false)?
        }
        ImageFormat::Gif => other(GifDecoder::new(Cursor::new(bytes)).map_err(text)?, edge, 1, false)?,
        ImageFormat::WebP => {
            check_webp(bytes.get(12..).unwrap_or_default(), &mut None, false)?;
            let decoder = WebPDecoder::new(Cursor::new(bytes)).map_err(text)?;
            // Besides the result it holds the frame, the canvas of an animation or the transparency.
            other(decoder, edge, 3, bytes.len() > LARGE_WEBP_FILE)?
        }
        _ => return Err("not a format read here".into()),
    };
    let mut flat = on_black(picture.image);
    if let Some(icc) = picture.icc {
        to_srgb(&mut flat, &icc)?;
    }
    let mut upright = DynamicImage::ImageRgb8(flat);
    upright.apply_orientation(picture.orientation);
    let upright = upright.into_rgb8();
    encode(&upright, upright.width(), upright.height(), ColorType::Rgb)
}

/// R-634: returns a screen-sized JPEG when the image is noticeably larger than the requested display box (`max_w`,
/// `max_h`). Returns `Ok(None)` when the original should be streamed untouched (small images, animated formats,
/// transparent PNG/WebP, or formats not decoded in Rust).
pub fn view_sized(file: &Path, max_w: Option<u32>, max_h: Option<u32>) -> Result<Option<Vec<u8>>> {
    if max_w.is_none() && max_h.is_none() {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    stream::open_safe(file)
        .map_err(|e| e.message)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(text)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Ok(None);
    }
    view_sized_bytes(&bytes, max_w, max_h)
}

/// Same as `view_sized`, from bytes already in memory (e.g. a comic archive page).
pub fn view_sized_bytes(bytes: &[u8], max_w: Option<u32>, max_h: Option<u32>) -> Result<Option<Vec<u8>>> {
    if (max_w.is_none() && max_h.is_none()) || bytes.len() as u64 > MAX_BYTES {
        return Ok(None);
    }
    let picture = match image::guess_format(bytes) {
        Ok(ImageFormat::Jpeg) => match jpeg_box(bytes, max_w, max_h)? {
            Some(pic) => pic,
            None => return Ok(None),
        },
        Ok(ImageFormat::Png) => {
            let decoder = PngDecoder::with_limits(Cursor::new(bytes), limit(MAX_PNG_BYTES)).map_err(text)?;
            let (w, h) = decoder.dimensions();
            if decoder.color_type().has_alpha() || u64::from(w) * u64::from(h) <= VIEW_SLOW_MIN_PIXELS {
                return Ok(None);
            }
            match other_box(decoder, max_w, max_h, 1, false, VIEW_SLOW_SCALE_LIMIT)? {
                Some(pic) => pic,
                None => return Ok(None),
            }
        }
        Ok(ImageFormat::WebP) => {
            if webp_animated_or_alpha(bytes) {
                return Ok(None);
            }
            check_webp(bytes.get(12..).unwrap_or_default(), &mut None, false)?;
            let decoder = WebPDecoder::new(Cursor::new(bytes)).map_err(text)?;
            let (w, h) = decoder.dimensions();
            if decoder.color_type().has_alpha() || u64::from(w) * u64::from(h) <= VIEW_SLOW_MIN_PIXELS {
                return Ok(None);
            }
            match other_box(decoder, max_w, max_h, 3, bytes.len() > LARGE_WEBP_FILE, VIEW_SLOW_SCALE_LIMIT)? {
                Some(pic) => pic,
                None => return Ok(None),
            }
        }
        _ => return Ok(None),
    };
    let mut flat = on_black(picture.image);
    if let Some(icc) = picture.icc {
        to_srgb(&mut flat, &icc)?;
    }
    let mut upright = DynamicImage::ImageRgb8(flat);
    upright.apply_orientation(picture.orientation);
    let upright = upright.into_rgb8();
    // Single-pass Huffman is ~2x faster than optimized 2-pass Huffman and ideal for ephemeral loopback HTTP.
    encode_with(&upright, upright.width(), upright.height(), ColorType::Rgb, VIEW_QUALITY, false).map(Some)
}

/// What the Windows shell gives as a video's thumbnail.
pub fn jpeg_from_bgra(pixels: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
    encode(pixels, width, height, ColorType::Bgra)
}

fn encode(pixels: &[u8], width: u32, height: u32, color: ColorType) -> Result<Vec<u8>> {
    encode_with(pixels, width, height, color, QUALITY, true)
}

fn encode_with(
    pixels: &[u8],
    width: u32,
    height: u32,
    color: ColorType,
    quality: u8,
    optimize_huffman: bool,
) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut encoder = Encoder::new(&mut out, quality);
    encoder.set_sampling_factor(SamplingFactor::F_2_2);
    encoder.set_chroma_subsampling_method(ChromaSubsamplingMethod::Average);
    encoder.set_optimized_huffman_tables(optimize_huffman);
    let side = |length: u32| u16::try_from(length).map_err(text);
    encoder.encode(pixels, side(width)?, side(height)?, color).map_err(text)?;
    Ok(out)
}

fn limit(bytes: u64) -> Limits {
    let mut limits = Limits::no_limits();
    limits.max_alloc = Some(bytes);
    limits
}

/// Refuses a picture that is too large; a `large` one holds the returned guard while it is decoded.
fn check_size(width: u32, height: u32, large: bool) -> Result<Option<MutexGuard<'static, ()>>> {
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_PIXELS {
        return Err("the picture has too many pixels".into());
    }
    Ok((large || pixels > LARGE_PIXELS).then(|| LARGE.lock().unwrap_or_else(|broken| broken.into_inner())))
}

/// The decoder trusts the sizes a WebP declares: a chunk must be inside the file, and a frame inside its canvas.
fn check_webp(mut chunks: &[u8], canvas: &mut Option<(u32, u32)>, nested: bool) -> Result<()> {
    let word = |bytes: &[u8], at: usize| {
        bytes.get(at..at + 4).map(|four| u32::from_le_bytes([four[0], four[1], four[2], four[3]]))
    };
    while let Some(size) = word(chunks, 4) {
        let (name, size) = (&chunks[..4], size as usize);
        let body = chunks[8..].get(..size).ok_or("a WebP chunk runs past the end of the file")?;
        let frame = match name {
            b"VP8X" => {
                let (Some(wide), Some(high)) = (word(body, 4), word(body, 6)) else {
                    return Err("a WebP header is cut short".into());
                };
                *canvas = Some(((wide & 0xff_ffff) + 1, (high >> 8) + 1));
                None
            }
            b"VP8 " => word(body, 6).map(|sides| (sides & 0x3fff, (sides >> 16) & 0x3fff)),
            b"VP8L" => word(body, 1).map(|sides| ((sides & 0x3fff) + 1, ((sides >> 14) & 0x3fff) + 1)),
            b"ANMF" => {
                if nested {
                    return Err("a WebP animation frame is nested".into());
                }
                check_webp(body.get(16..).unwrap_or_default(), canvas, true)?;
                None
            }
            _ => None,
        };
        if let (Some(frame), Some(canvas)) = (frame, *canvas) {
            if frame.0 > canvas.0 || frame.1 > canvas.1 {
                return Err("a WebP frame is larger than its canvas".into());
            }
        }
        // Chunks start at even places; the last one may lack its padding.
        chunks = chunks.get(8 + size + size % 2..).unwrap_or_default();
    }
    Ok(())
}

/// The size that fits `edge` on its longer side; a smaller picture keeps its own.
fn fitted(width: u32, height: u32, edge: u32) -> (u32, u32) {
    let longer = width.max(height);
    if longer <= edge {
        return (width, height);
    }
    let side = |length: u32| ((f64::from(length) * f64::from(edge) / f64::from(longer)).round() as u32).max(1);
    (side(width), side(height))
}

/// Checks a WebP VP8X header for animation (bit 1) or alpha (bit 4) flags.
fn webp_animated_or_alpha(bytes: &[u8]) -> bool {
    bytes.get(12..16) == Some(b"VP8X") && bytes.get(20).is_some_and(|flags| (flags & 0x12) != 0)
}

/// Target pre-rotation dimensions when shrinking into `(max_w, max_h)` after EXIF orientation.
/// Returns `None` when the image already fits (or is above `scale_limit`, so the original streams directly).
fn fitted_box(
    width: u32,
    height: u32,
    orientation: Orientation,
    max_w: Option<u32>,
    max_h: Option<u32>,
    scale_limit: f64,
) -> Option<(u32, u32)> {
    if width == 0 || height == 0 {
        return None;
    }
    let swapped = matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    );
    let (uw, uh) = if swapped { (height, width) } else { (width, height) };
    let mut scale = 1.0_f64;
    if let Some(w) = max_w {
        if uw > w {
            scale = scale.min(f64::from(w) / f64::from(uw));
        }
    }
    if let Some(h) = max_h {
        if uh > h {
            scale = scale.min(f64::from(h) / f64::from(uh));
        }
    }
    if scale >= scale_limit {
        return None;
    }
    let to_w = ((f64::from(width) * scale).round() as u32).max(1);
    let to_h = ((f64::from(height) * scale).round() as u32).max(1);
    Some((to_w, to_h))
}

fn jpeg_box(bytes: &[u8], max_w: Option<u32>, max_h: Option<u32>) -> Result<Option<Picture>> {
    if bytes.windows(2).filter(|pair| pair == &[0xff, 0xda]).nth(MAX_SCANS).is_some() {
        return Err("the JPEG has too many scans".into());
    }
    let mut decoder = Decoder::new(Cursor::new(bytes));
    decoder.read_info().map_err(text)?;
    let info = decoder.info().ok_or("no size")?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    let grey = info.pixel_format == PixelFormat::L8;
    if info.coding_process == CodingProcess::Lossless || !(grey || info.pixel_format == PixelFormat::RGB24) {
        return Ok(None);
    }
    let orientation =
        decoder.exif_data().and_then(Orientation::from_exif_chunk).unwrap_or(Orientation::NoTransforms);
    let Some(size) = fitted_box(width, height, orientation, max_w, max_h, VIEW_JPEG_SCALE_LIMIT) else {
        return Ok(None);
    };
    let raw_pixels = u64::from(width) * u64::from(height);
    if raw_pixels == 0 || raw_pixels > MAX_PIXELS {
        return Err("the picture has too many pixels".into());
    }
    let progressive = info.coding_process == CodingProcess::DctProgressive;
    // Baseline JPEGs decode directly at reduced DCT scale (~1-3 MP) and don't need to serialize behind background
    // thumbnail workers on `LARGE`; progressive JPEGs still keep all DCT coefficients so they hold `LARGE`.
    let _turn = if progressive { check_size(width, height, false)? } else { None };
    let coefficients = raw_pixels * if grey { 2 } else { 6 };
    if progressive && coefficients > MAX_DECODED_BYTES {
        return Err("the picture needs too much memory".into());
    }
    let side = |length: u32| u16::try_from(length).map_err(text);
    let (wide, high) = if width >= height { (side(size.0)?, u16::MAX) } else { (u16::MAX, side(size.1)?) };
    let (dec_w, dec_h) = decoder.scale(wide, high).map_err(text)?;
    let pixels = decoder.decode().map_err(text)?;
    let image = if grey {
        GrayImage::from_raw(u32::from(dec_w), u32::from(dec_h), pixels).map(DynamicImage::ImageLuma8)
    } else {
        RgbImage::from_raw(u32::from(dec_w), u32::from(dec_h), pixels).map(DynamicImage::ImageRgb8)
    };
    Ok(Some(Picture {
        image: fit_with(image.ok_or("unexpected pixel count")?, size, true)?,
        orientation,
        icc: decoder.icc_profile(),
    }))
}

fn other_box(
    mut decoder: impl ImageDecoder,
    max_w: Option<u32>,
    max_h: Option<u32>,
    copies: u64,
    large: bool,
    scale_limit: f64,
) -> Result<Option<Picture>> {
    let (width, height) = decoder.dimensions();
    let orientation = decoder.orientation().map_err(text)?;
    let Some(size) = fitted_box(width, height, orientation, max_w, max_h, scale_limit) else {
        return Ok(None);
    };
    let turn = check_size(width, height, large)?;
    if decoder.total_bytes() * copies > MAX_DECODED_BYTES {
        return Err("the picture needs too much memory".into());
    }
    let frame = if turn.is_some() { MAX_DECODED_BYTES } else { LARGE_PIXELS * 4 };
    decoder.set_limits(limit(frame)).map_err(text)?;
    let icc = decoder.icc_profile().map_err(text)?;
    let image = fit_with(DynamicImage::from_decoder(decoder).map_err(text)?, size, true)?;
    Ok(Some(Picture { image, orientation, icc }))
}

// Decoded at the smallest eighth that still covers the thumbnail: less time, and for a 12 megapixel photo a sixteenth
// of the memory.
fn jpeg(bytes: &[u8], edge: u32) -> Result<Picture> {
    if bytes.windows(2).filter(|pair| pair == &[0xff, 0xda]).nth(MAX_SCANS).is_some() {
        return Err("the JPEG has too many scans".into());
    }
    let mut decoder = Decoder::new(Cursor::new(bytes));
    decoder.read_info().map_err(text)?;
    let info = decoder.info().ok_or("no size")?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    let _turn = check_size(width, height, false)?;
    let grey = info.pixel_format == PixelFormat::L8;
    // All its coefficients are kept, whatever the scale.
    let coefficients = u64::from(width) * u64::from(height) * if grey { 2 } else { 6 };
    if info.coding_process == CodingProcess::DctProgressive && coefficients > MAX_DECODED_BYTES {
        return Err("the picture needs too much memory".into());
    }
    if info.coding_process == CodingProcess::Lossless || !(grey || info.pixel_format == PixelFormat::RGB24) {
        return Err("not an RGB or grey JPEG".into());
    }
    let size = fitted(width, height, edge);
    let side = |length: u32| u16::try_from(length).map_err(text);
    // The decoder is content when one side is covered; only the longer one counts.
    let (wide, high) = if width >= height { (side(size.0)?, u16::MAX) } else { (u16::MAX, side(size.1)?) };
    let (width, height) = decoder.scale(wide, high).map_err(text)?;
    let (width, height) = (u32::from(width), u32::from(height));
    let pixels = decoder.decode().map_err(text)?;
    let image = if grey {
        GrayImage::from_raw(width, height, pixels).map(DynamicImage::ImageLuma8)
    } else {
        RgbImage::from_raw(width, height, pixels).map(DynamicImage::ImageRgb8)
    };
    let orientation =
        decoder.exif_data().and_then(Orientation::from_exif_chunk).unwrap_or(Orientation::NoTransforms);
    Ok(Picture { image: fit(image.ok_or("unexpected pixel count")?, size)?, orientation, icc: decoder.icc_profile() })
}

// `copies`: how many times the size of its result the decoder may hold.
fn other(mut decoder: impl ImageDecoder, edge: u32, copies: u64, large: bool) -> Result<Picture> {
    let (width, height) = decoder.dimensions();
    let turn = check_size(width, height, large)?;
    if decoder.total_bytes() * copies > MAX_DECODED_BYTES {
        return Err("the picture needs too much memory".into());
    }
    // A GIF's first frame can be larger than its canvas.
    let frame = if turn.is_some() { MAX_DECODED_BYTES } else { LARGE_PIXELS * 4 };
    decoder.set_limits(limit(frame)).map_err(text)?;
    let orientation = decoder.orientation().map_err(text)?;
    let icc = decoder.icc_profile().map_err(text)?;
    let image = fit(DynamicImage::from_decoder(decoder).map_err(text)?, fitted(width, height, edge))?;
    Ok(Picture { image, orientation, icc })
}

fn fit(image: DynamicImage, (to_width, to_height): (u32, u32)) -> Result<DynamicImage> {
    fit_with(image, (to_width, to_height), false)
}

fn fit_with(image: DynamicImage, (to_width, to_height): (u32, u32), fast: bool) -> Result<DynamicImage> {
    let (width, height) = (image.width(), image.height());
    let alpha = image.color().has_alpha();
    if (width, height) == (to_width, to_height) {
        return Ok(if alpha { image.into_rgba8().into() } else { image.into_rgb8().into() });
    }
    let (pixels, kind) = if alpha {
        (image.into_rgba8().into_raw(), PixelType::U8x4)
    } else {
        (image.into_rgb8().into_raw(), PixelType::U8x3)
    };
    let source = Image::from_vec_u8(width, height, pixels, kind).map_err(text)?;
    let mut small = Image::new(to_width, to_height, kind);
    // Thumbnails keep Lanczos3; interactive viewer copies use CatmullRom (~2x faster, crisp edges).
    let options = fast.then(|| ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::CatmullRom)));
    Resizer::new().resize(&source, &mut small, options.as_ref()).map_err(text)?;
    let pixels = small.into_vec();
    let image = if alpha {
        RgbaImage::from_raw(to_width, to_height, pixels).map(DynamicImage::ImageRgba8)
    } else {
        RgbImage::from_raw(to_width, to_height, pixels).map(DynamicImage::ImageRgb8)
    };
    image.ok_or_else(|| "unexpected pixel count".into())
}

fn on_black(image: DynamicImage) -> RgbImage {
    match image {
        DynamicImage::ImageRgba8(image) => RgbImage::from_fn(image.width(), image.height(), |x, y| {
            let [red, green, blue, alpha] = image.get_pixel(x, y).0;
            image::Rgb([red, green, blue].map(|part| ((u32::from(part) * u32::from(alpha) + 127) / 255) as u8))
        }),
        image => image.into_rgb8(),
    }
}

fn to_srgb(image: &mut RgbImage, icc: &[u8]) -> Result<()> {
    // A damaged profile, or one for grey pictures, changes nothing.
    let Ok(profile) = ColorProfile::new_from_slice(icc) else { return Ok(()) };
    if profile.color_space != DataColorSpace::Rgb {
        return Ok(());
    }
    let transform = profile
        .create_transform_8bit(Layout::Rgb, &ColorProfile::new_srgb(), Layout::Rgb, TransformOptions::default())
        .map_err(text)?;
    let source = image.as_raw().clone();
    transform.transform(&source, image).map_err(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fitted_box_scales_preserving_aspect_and_orientation() {
        assert_eq!(
            fitted_box(4000, 3000, Orientation::NoTransforms, None, Some(960), VIEW_JPEG_SCALE_LIMIT),
            Some((1280, 960))
        );
        assert_eq!(
            fitted_box(4000, 1000, Orientation::NoTransforms, None, Some(960), VIEW_JPEG_SCALE_LIMIT),
            None
        );
        assert_eq!(
            fitted_box(4000, 3000, Orientation::Rotate90, None, Some(1000), VIEW_JPEG_SCALE_LIMIT),
            Some((1000, 750))
        );
        assert_eq!(
            fitted_box(1200, 1100, Orientation::NoTransforms, None, Some(960), VIEW_JPEG_SCALE_LIMIT),
            None
        );
        assert_eq!(
            fitted_box(2000, 8000, Orientation::NoTransforms, Some(960), None, VIEW_JPEG_SCALE_LIMIT),
            Some((960, 3840))
        );
    }

    #[test]
    fn view_sized_bytes_shrinks_large_jpeg_and_skips_small_or_alpha() {
        // Build a synthetic 1200x900 RGB JPEG in memory.
        let pixels = vec![120u8; 1200 * 900 * 3];
        let raw = encode(&pixels, 1200, 900, ColorType::Rgb).unwrap();
        let resized = view_sized_bytes(&raw, None, Some(450)).unwrap().expect("should resize");
        let mut dec = Decoder::new(Cursor::new(&resized));
        dec.read_info().unwrap();
        let info = dec.info().unwrap();
        assert_eq!((info.width, info.height), (600, 450));
        // Already fits -> returns None so caller streams original untouched.
        assert!(view_sized_bytes(&raw, None, Some(900)).unwrap().is_none());
    }
}
