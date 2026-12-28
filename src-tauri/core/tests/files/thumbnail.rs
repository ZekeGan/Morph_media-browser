// R-518, R-639: the longer side becomes the asked size, never larger than the picture, turned the way the camera
// says, and only real picture formats are decoded.
use std::path::PathBuf;

use image::{DynamicImage, ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
use jpeg_encoder::{ColorType, Encoder};
use morph_core::thumbnail::{jpeg_from_bgra, thumbnail};

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("morph-core-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Folder(dir)
    }
    fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let file = self.0.join(name);
        std::fs::write(&file, bytes).unwrap();
        file
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// Left half red, right half blue.
fn halves(width: u32, height: u32) -> RgbImage {
    RgbImage::from_fn(width, height, |x, _| if x < width / 2 { Rgb([220, 20, 20]) } else { Rgb([20, 20, 220]) })
}

fn bytes(image: impl Into<DynamicImage>, format: ImageFormat) -> Vec<u8> {
    let mut out = std::io::Cursor::new(Vec::new());
    image.into().write_to(&mut out, format).unwrap();
    out.into_inner()
}

fn jpeg(image: &RgbImage, prepare: impl FnOnce(&mut Encoder<&mut Vec<u8>>)) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = Encoder::new(&mut out, 90);
    prepare(&mut encoder);
    encoder.encode(image, image.width() as u16, image.height() as u16, ColorType::Rgb).unwrap();
    out
}

fn read(jpeg: &[u8]) -> RgbImage {
    let mut decoder = jpeg_decoder::Decoder::new(jpeg);
    let pixels = decoder.decode().unwrap();
    let info = decoder.info().unwrap();
    RgbImage::from_raw(info.width.into(), info.height.into(), pixels).unwrap()
}

fn close(pixel: &Rgb<u8>, to: [u8; 3]) -> bool {
    pixel.0.iter().zip(to).all(|(a, b)| a.abs_diff(b) < 12)
}

#[test]
fn every_format_fits_the_asked_size_and_is_never_enlarged() {
    let dir = Folder::new("formats");
    for (name, format) in [("a.png", ImageFormat::Png), ("a.gif", ImageFormat::Gif), ("a.webp", ImageFormat::WebP)] {
        let small = read(&thumbnail(&dir.file(name, &bytes(halves(2000, 1000), format)), 640).unwrap());
        assert_eq!(small.dimensions(), (640, 320), "{name}");
        assert!(close(small.get_pixel(50, 100), [220, 20, 20]), "{name}");
        assert!(close(small.get_pixel(600, 100), [20, 20, 220]), "{name}");
        let same = read(&thumbnail(&dir.file(name, &bytes(halves(100, 50), format)), 640).unwrap());
        assert_eq!(same.dimensions(), (100, 50), "{name}");
    }
    for (width, height, progressive) in [(2000, 1000, false), (1300, 650, true), (641, 320, false)] {
        let file = dir.file("a.jpg", &jpeg(&halves(width, height), |encoder| encoder.set_progressive(progressive)));
        assert_eq!(read(&thumbnail(&file, 640).unwrap()).dimensions(), (640, 320));
        assert_eq!(read(&thumbnail(&file, 320).unwrap()).dimensions(), (320, 160));
    }
    let thin = dir.file("thin.png", &bytes(halves(8000, 3), ImageFormat::Png));
    assert_eq!(read(&thumbnail(&thin, 640).unwrap()).dimensions(), (640, 1));
}

#[test]
fn a_photo_stored_sideways_comes_out_upright() {
    let dir = Folder::new("turned");
    // Little-endian TIFF with one entry: orientation 6 (turn clockwise), so the left half becomes the top half.
    let exif = [b'I', b'I', 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
    let file = dir.file("turned.jpg", &jpeg(&halves(1200, 800), |encoder| encoder.add_exif_metadata(&exif).unwrap()));
    let upright = read(&thumbnail(&file, 640).unwrap());
    assert_eq!(upright.dimensions(), (427, 640));
    assert!(close(upright.get_pixel(200, 60), [220, 20, 20]));
    assert!(close(upright.get_pixel(200, 580), [20, 20, 220]));
}

#[test]
fn transparency_is_black_and_a_wide_gamut_becomes_srgb() {
    let dir = Folder::new("colours");
    let clear =
        RgbaImage::from_fn(
            800,
            400,
            |x, _| if x < 400 { Rgba([255, 255, 255, 0]) } else { Rgba([255, 255, 255, 255]) },
        );
    let flat = read(&thumbnail(&dir.file("clear.png", &bytes(clear, ImageFormat::Png)), 640).unwrap());
    assert!(close(flat.get_pixel(20, 100), [0, 0, 0]) && close(flat.get_pixel(620, 100), [255, 255, 255]));

    let p3 = moxcms::ColorProfile::new_display_p3().encode().unwrap();
    let green = RgbImage::from_pixel(800, 400, Rgb([100, 200, 100]));
    let file = dir.file("p3.jpg", &jpeg(&green, |encoder| encoder.add_icc_profile(&p3).unwrap()));
    let converted = read(&thumbnail(&file, 640).unwrap());
    assert!(converted.get_pixel(100, 100).0[0] < 80, "{:?}", converted.get_pixel(100, 100));
}

#[test]
fn what_is_not_read_here_is_refused() {
    let dir = Folder::new("refused");
    let refused = |name: &str, bytes: &[u8]| assert!(thumbnail(&dir.file(name, bytes), 640).is_err(), "{name}");
    // The header decides, not the name.
    refused("drawing.png", br#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>"#);
    refused("text.jpg", b"not a picture");
    refused("empty.jpg", b"");
    refused("scan.jpg", &[0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    refused("picture.avif", b"\0\0\0\x20ftypavif\0\0\0\0avifmif1");
    // Cut short: no half grey thumbnail.
    let photo = jpeg(&halves(800, 600), |_| {});
    refused("cut.jpg", &photo[..photo.len() / 2]);
    for (name, format) in
        [("cut.png", ImageFormat::Png), ("cut.webp", ImageFormat::WebP), ("cut.gif", ImageFormat::Gif)]
    {
        let whole = bytes(halves(800, 600), format);
        refused(name, &whole[..whole.len() / 2]);
    }
    let mut cmyk = Vec::new();
    Encoder::new(&mut cmyk, 90).encode(&[90; 64 * 64 * 4], 64, 64, ColorType::Cmyk).unwrap();
    refused("cmyk.jpg", &cmyk);
    // 30000 x 30000 in the header: refused before any pixel is decoded.
    let mut huge = bytes(halves(8, 8), ImageFormat::Gif);
    huge[6..10].copy_from_slice(&[0x30, 0x75, 0x30, 0x75]);
    refused("huge.gif", &huge);
    assert!(thumbnail(&dir.0.join("missing.jpg"), 640).is_err());
}

fn chunk(name: &[u8; 4], declared: usize, body: &[u8]) -> Vec<u8> {
    [&name[..], &(declared as u32).to_le_bytes(), body].concat()
}

fn webp(chunks: &[Vec<u8>]) -> Vec<u8> {
    let body = chunks.concat();
    [&b"RIFF"[..], &(body.len() as u32 + 4).to_le_bytes(), b"WEBP", &body].concat()
}

// Small files that ask for gigabytes or hours. Running out of memory cannot be caught, so they must be refused for
// their size, before the decoder starts.
#[test]
fn small_files_that_ask_for_too_much_are_refused() {
    let dir = Folder::new("greedy");
    let error = |name: &str, bytes: &[u8]| thumbnail(&dir.file(name, bytes), 640).unwrap_err();

    // A 1 x 1 canvas with a frame of 65535 x 65535.
    let mut gif = b"GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff".to_vec();
    gif.extend(b"\x2c\0\0\0\0\xff\xff\xff\xff\0\x02\x02\x44\x01\0\x3b");
    assert!(error("frame.gif", &gif).contains("limit"), "{}", error("frame.gif", &gif));

    let whole = bytes(halves(8, 8), ImageFormat::WebP);
    let frame = whole[12..].to_vec();
    // 8 x 8.
    let header = chunk(b"VP8X", 10, &[0, 0, 0, 0, 7, 0, 0, 7, 0, 0]);
    let long = webp(&[header.clone(), frame.clone(), chunk(b"EXIF", 0xffff_fff0, b"abcd")]);
    assert!(error("long.webp", &long).contains("past the end"));
    // 1 x 1 canvases, plain and animated, with the 8 x 8 frame in them.
    let tiny = chunk(b"VP8X", 10, &[0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert!(error("tiny.webp", &webp(&[tiny.clone(), frame.clone()])).contains("canvas"));
    let moving = chunk(b"ANMF", 16 + frame.len(), &[&[0; 16][..], &frame].concat());
    assert!(error("moving.webp", &webp(&[tiny, moving])).contains("canvas"));
    assert!(thumbnail(&dir.file("fine.webp", &webp(&[header, frame])), 640).is_ok());

    let mut scans = jpeg(&halves(64, 64), |encoder| encoder.set_progressive(true));
    let end = scans.len() - 2;
    scans.splice(end..end, [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0, 0x10].repeat(200));
    assert!(error("scans.jpg", &scans).contains("scans"));
}

#[test]
fn a_thin_photo_stays_sharp() {
    let dir = Folder::new("thin");
    let lines = RgbImage::from_fn(3000, 6, |x, _| if x / 8 % 2 == 0 { Rgb([250; 3]) } else { Rgb([5; 3]) });
    let small = read(&thumbnail(&dir.file("thin.jpg", &jpeg(&lines, |_| {})), 1500).unwrap());
    assert_eq!(small.dimensions(), (1500, 3));
    let row: Vec<u8> = (100..200).map(|x| small.get_pixel(x, 1).0[0]).collect();
    assert!(row.iter().max().unwrap() - row.iter().min().unwrap() > 200, "{row:?}");
}

#[test]
fn damaged_bytes_never_panic() {
    let dir = Folder::new("damaged");
    let picture = halves(200, 150);
    let samples = [
        jpeg(&picture, |_| {}),
        jpeg(&picture, |encoder| encoder.set_progressive(true)),
        bytes(picture.clone(), ImageFormat::Png),
        bytes(picture.clone(), ImageFormat::Gif),
        bytes(picture, ImageFormat::WebP),
    ];
    let mut random = 1u32;
    for (kind, sample) in samples.iter().enumerate() {
        for round in 0..150 {
            let mut broken = sample.clone();
            for _ in 0..4 {
                random ^= random << 13;
                random ^= random >> 17;
                random ^= random << 5;
                let at = 4 + random as usize % (broken.len() - 4);
                broken[at] = (random >> 24) as u8;
            }
            // Any answer is fine; a panic fails the test.
            let _ = thumbnail(&dir.file(&format!("{kind}-{round}"), &broken), 64);
        }
    }
}

#[test]
fn a_video_frame_keeps_its_colours() {
    let frame: Vec<u8> = [200, 100, 30, 255].repeat(64 * 32);
    let picture = read(&jpeg_from_bgra(&frame, 64, 32).unwrap());
    assert_eq!(picture.dimensions(), (64, 32));
    assert!(close(picture.get_pixel(30, 15), [30, 100, 200]));
}
