// The host's file work without a window, for unit tests (src/backend/core.ts): the same lines on stdin and stdout.
use std::io::{BufRead, Write};

fn unknown(op: &str, _: &serde_json::Value) -> morph_core::host::Answer {
    Err(format!("unknown host operation {op}").into())
}

fn main() {
    if morph_core::run_as_reader() {
        return;
    }
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Some(body) = line.strip_prefix("MORPH_HOST ") else { continue };
        let Ok(request) = serde_json::from_str::<serde_json::Value>(body) else { continue };
        std::thread::spawn(move || {
            morph_core::host::answer(&request, unknown, &|message, bytes| {
                let mut out = std::io::stdout().lock();
                let _ = writeln!(out, "{message}").and_then(|()| out.write_all(bytes)).and_then(|()| out.flush());
            });
        });
    }
}
