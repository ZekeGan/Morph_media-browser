// Thumbnails of a folder's pictures, to compare two versions or to time them:
//   cargo run --release -p morph-core --example thumbnail -- <folder> [<output folder>] [--workers 4]
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut workers = 1;
    if let Some(at) = args.iter().position(|arg| arg == "--workers") {
        workers = args[at + 1].parse().unwrap();
        args.drain(at..at + 2);
    }
    let mut files: Vec<PathBuf> = std::fs::read_dir(&args[0]).unwrap().map(|entry| entry.unwrap().path()).collect();
    files.sort();
    let out = args.get(1).map(PathBuf::from);
    let count = files.len();
    let queue = Mutex::new(files);
    let started = Instant::now();
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let Some(file) = queue.lock().unwrap().pop() else { return };
                let name = file.file_name().unwrap().to_string_lossy().into_owned();
                let begun = Instant::now();
                match morph_core::thumbnail::thumbnail(&file, 640) {
                    Ok(jpeg) => {
                        if let Some(out) = &out {
                            println!("{name}: {} bytes, {} ms", jpeg.len(), begun.elapsed().as_millis());
                            std::fs::write(out.join(name + ".jpg"), jpeg).unwrap();
                        }
                    }
                    Err(error) => println!("refused {name}: {error}"),
                }
            });
        }
    });
    println!("{count} files, {workers} workers: {} ms", started.elapsed().as_millis());
}
