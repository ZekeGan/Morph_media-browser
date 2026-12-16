// R-407, R-620, R-640: comic archives that are RAR (CBR) or 7z (CB7), read by libarchive (../libarchive). That is C
// code working on untrusted files, so it runs in a process of its own: this same program started with READER. It
// copies the archive into memory, gives up its rights, and then only answers on its pipes: the list of entries, or one
// entry's bytes. What it says is checked here again; if it crashes, runs out of memory or is killed, only that
// archive fails. Nothing is written anywhere and nothing in an archive is run.
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};

use crate::host::Failure;
use crate::{picture_type, zip};

mod reader;
mod sandbox;

pub use reader::run_as_reader;

const READER: &str = "--read-archive";
const MAX_ARCHIVE: u64 = 512 * 1024 * 1024;
const MAX_ENTRY: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 20000;
const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;
// One line of an answer, and the whole list of MAX_ENTRIES long names.
const MAX_LINE: u64 = 1024 * 1024;
const MAX_LIST: u64 = 64 * 1024 * 1024;
// Longest wait for one answer; a page late in a large solid archive takes some seconds.
const MAX_WAIT: Duration = Duration::from_secs(120);
const TOO_LARGE: &str = "壓縮圖片大小超出限制";
const UNREADABLE: &str = "無法讀取壓縮檔目錄";
const CHANGED: &str = "壓縮檔已變更，請重新開啟";

// One entry as the reader tells it.
struct Listed {
    name: String,
    size: Option<u64>,
    file: bool,
    encrypted: bool,
}

type Answers = BufReader<ChildStdout>;

struct Opened {
    process: Mutex<Child>,
    // Ends the process with this one, and holds its limits.
    _job: sandbox::Job,
    pipes: Mutex<(ChildStdin, Answers)>,
    stamp: String,
}

impl Drop for Opened {
    fn drop(&mut self) {
        let mut process = lock(&self.process);
        let _ = process.kill();
        let _ = process.wait();
    }
}

static OPENED: Mutex<Option<HashMap<String, Arc<Opened>>>> = Mutex::new(None);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|broken| broken.into_inner())
}

impl Opened {
    fn start(stamp: String) -> Result<Self, Failure> {
        let mut command = Command::new(std::env::current_exe()?);
        command.arg(READER).env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        // Windows' own libraries look for it.
        if let Some(root) = std::env::var_os("SystemRoot") {
            command.env("SystemRoot", root);
        }
        sandbox::without_window(&mut command);
        let mut process = command.spawn()?;
        let pipes = (process.stdin.take().unwrap(), BufReader::new(process.stdout.take().unwrap()));
        match sandbox::Job::around(&process) {
            Ok(job) => Ok(Opened { process: Mutex::new(process), _job: job, pipes: Mutex::new(pipes), stamp }),
            Err(error) => {
                let _ = process.kill();
                Err(Failure { message: error.to_string(), system: true })
            }
        }
    }

    // Asks the process and reads its answer with `read`. One that takes too long is ended, which ends the reading.
    fn ask<T>(
        &self,
        request: &Value,
        read: impl FnOnce(&Value, &mut Answers) -> Result<T, Failure>,
    ) -> Result<T, Failure> {
        let (to, from) = &mut *lock(&self.pipes);
        let (done, waiting) = mpsc::channel::<()>();
        std::thread::scope(|scope| {
            std::thread::Builder::new().spawn_scoped(scope, move || {
                if waiting.recv_timeout(MAX_WAIT) == Err(mpsc::RecvTimeoutError::Timeout) {
                    let _ = lock(&self.process).kill();
                }
            })?;
            // Dropped on every way out, which ends the waiting.
            let _done = done;
            writeln!(to, "{request}").and_then(|()| to.flush()).map_err(|_| UNREADABLE)?;
            let answer = line(from, MAX_LINE)?;
            if let Some(error) = answer["error"].as_str() {
                return Err(error.into());
            }
            read(&answer, from)
        })
    }

    fn list(&self, request: &Value) -> Result<Vec<Listed>, Failure> {
        self.ask(request, |answer, from| {
            let count = answer["entries"].as_u64().ok_or(UNREADABLE)?;
            if count > MAX_ENTRIES as u64 {
                return Err("壓縮檔目錄超出限制".into());
            }
            let mut from = from.take(MAX_LIST);
            let mut entry = || {
                let entry = line(&mut from, MAX_LINE)?;
                Ok(Listed {
                    name: entry["name"].as_str().unwrap_or("").to_string(),
                    size: entry["size"].as_u64(),
                    file: entry["file"] == true,
                    encrypted: entry["encrypted"] == true,
                })
            };
            (0..count).map(|_| entry()).collect()
        })
    }

    fn page(&self, name: &Value, size: u64) -> Result<Vec<u8>, Failure> {
        self.ask(&json!({ "name": name, "size": size }), |answer, from| {
            if answer["bytes"].as_u64() != Some(size) {
                let _ = lock(&self.process).kill();
                return Err("壓縮圖片內容或校驗不符".into());
            }
            let mut bytes = vec![0; size as usize];
            from.read_exact(&mut bytes).map_err(|_| UNREADABLE)?;
            Ok(bytes)
        })
    }
}

fn line(from: &mut impl BufRead, most: u64) -> Result<Value, Failure> {
    let mut line = Vec::new();
    from.take(most).read_until(b'\n', &mut line).map_err(|_| UNREADABLE)?;
    Ok(serde_json::from_slice(&line).map_err(|_| UNREADABLE)?)
}

// The same rules as for a ZIP: nothing absolute, no drive letters, no parent steps, no control characters.
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(['/', '\\', '-', '@'])
        && !name.contains(':')
        && !name.chars().any(|c| c < ' ')
        && !name.split(['/', '\\']).any(|part| part == ".." || part == ".")
}

/// The content decides the format, not the extension.
pub fn open(path: &Path) -> Result<Value, Failure> {
    let mut head = Vec::new();
    std::fs::File::open(path)?.take(16).read_to_end(&mut head)?;
    if head.starts_with(b"PK\x03\x04") {
        return zip::index(path, false);
    }
    let format = if head.starts_with(b"Rar!") {
        "rar"
    } else if head.starts_with(b"7z\xbc\xaf\x27\x1c") {
        "7z"
    } else {
        return Err("不是支援的漫畫壓縮檔（ZIP／CBZ、RAR／CBR、7z／CB7）".into());
    };
    let meta = std::fs::metadata(path)?;
    if meta.len() > MAX_ARCHIVE {
        return Err("RAR／7z 壓縮檔超過大小上限（512 MiB）".into());
    }
    let opened = Opened::start(zip::stamp(&meta)?)?;
    let request = json!({ "path": path.to_str().ok_or("invalid path")?, "format": format, "size": meta.len() });
    let images = pages(&opened.list(&request)?)?;
    let memory = uuid::Uuid::new_v4().to_string();
    let index = json!({
        "stamp": opened.stamp,
        "modified": zip::modified_ms(&meta)?,
        "central": 0,
        "images": images,
        "format": format,
        "memory": memory,
    });
    lock(&OPENED).get_or_insert_default().insert(memory, Arc::new(opened));
    Ok(index)
}

fn pages(entries: &[Listed]) -> Result<Vec<Value>, Failure> {
    let mut names = HashSet::new();
    let mut total = 0;
    let mut images = Vec::new();
    for entry in entries {
        let name = Some(&entry.name[..]).filter(|name| safe_name(name)).ok_or("壓縮檔包含不安全路徑")?;
        if !names.insert(name) {
            return Err("壓縮檔包含重複路徑".into());
        }
        // Folders and links are skipped; only regular files can be pages.
        if !entry.file {
            continue;
        }
        // Every file counts toward the total, pages or not: in a solid archive the files before a page are decoded
        // to reach it, so a small file claiming a huge size would otherwise stall each page turn.
        let size = entry.size.filter(|&size| size <= MAX_TOTAL).ok_or(TOO_LARGE)?;
        total += size;
        if total > MAX_TOTAL {
            return Err(TOO_LARGE.into());
        }
        let Some(mime) = picture_type::by_name(name) else { continue };
        if entry.encrypted {
            return Err("壓縮檔已加密，無法開啟".into());
        }
        if size == 0 || size > MAX_ENTRY {
            return Err(TOO_LARGE.into());
        }
        images.push(json!({ "name": name, "size": size, "mime": mime }));
    }
    Ok(images)
}

pub fn entry(path: &Path, index: &Value, entry: &Value) -> Result<Vec<u8>, Failure> {
    let opened = lock(&OPENED).as_ref().and_then(|all| all.get(index["memory"].as_str()?).cloned()).ok_or(CHANGED)?;
    if zip::stamp(&std::fs::metadata(path)?)? != opened.stamp {
        return Err(CHANGED.into());
    }
    let size = entry["size"].as_u64().filter(|size| (1..=MAX_ENTRY).contains(size)).ok_or(TOO_LARGE)?;
    let bytes = opened.page(&entry["name"], size)?;
    if picture_type::by_content(&bytes) != entry["mime"].as_str() {
        return Err("壓縮圖片內容或校驗不符".into());
    }
    Ok(bytes)
}

/// Ends the process of an archive that is no longer open, even while it is decoding.
pub fn close(memory: &str) {
    let closed = lock(&OPENED).as_mut().and_then(|all| all.remove(memory));
    if let Some(opened) = closed {
        let _ = lock(&opened.process).kill();
    }
}
