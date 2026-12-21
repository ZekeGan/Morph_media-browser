// A PNG's colour profile is packed: a few MB can unpack to many GB, and running out of memory ends the program. Alone
// in this file, because it watches every allocation of the process.
use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Read;
use std::sync::atomic::{AtomicUsize, Ordering};

static LARGEST: AtomicUsize = AtomicUsize::new(0);

struct Watched;

unsafe impl GlobalAlloc for Watched {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LARGEST.fetch_max(layout.size(), Ordering::Relaxed);
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        System.dealloc(pointer, layout)
    }
    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        LARGEST.fetch_max(size, Ordering::Relaxed);
        System.realloc(pointer, layout, size)
    }
}

#[global_allocator]
static WATCHED: Watched = Watched;

#[test]
fn a_packed_colour_profile_is_unpacked_only_so_far() {
    let mut png = std::io::Cursor::new(Vec::new());
    image::RgbImage::new(8, 8).write_to(&mut png, image::ImageFormat::Png).unwrap();
    let png = png.into_inner();
    let mut packer = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    std::io::copy(&mut std::io::repeat(0).take(300 * 1024 * 1024), &mut packer).unwrap();
    let body = [&b"iCCPx\0\0"[..], &packer.finish().unwrap()].concat();
    let mut sum = flate2::Crc::new();
    sum.update(&body);
    let profile = [&(body.len() as u32 - 4).to_be_bytes()[..], &body, &sum.sum().to_be_bytes()].concat();
    // After the signature and the header chunk.
    let file = std::env::temp_dir().join(format!("morph-core-profile-{}.png", std::process::id()));
    std::fs::write(&file, [&png[..33], &profile, &png[33..]].concat()).unwrap();
    LARGEST.store(0, Ordering::Relaxed);
    let made = morph_core::thumbnail::thumbnail(&file, 640);
    let largest = LARGEST.load(Ordering::Relaxed);
    let _ = std::fs::remove_file(&file);
    assert!(made.is_ok(), "{made:?}");
    assert!((1024 * 1024..=128 * 1024 * 1024).contains(&largest), "{largest} bytes at once");
}
