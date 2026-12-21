// The host's file work without a window, for unit tests (tests/support/core.ts): the same lines on stdin and stdout.
use std::io::{BufRead, Write};

use morph_core::host::{Answer, Reply};
use morph_core::sources::net;
use serde_json::Value;

fn send(message: &Value, bytes: &[u8]) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{message}").and_then(|()| out.write_all(bytes)).and_then(|()| out.flush());
}

// Unit tests answer the requests to websites themselves.
fn own(op: &str, args: &Value) -> Answer {
    match op {
        "netFake" => {
            net::ask_instead(args, Box::new(|question| send(question, &[])));
            Ok(Reply::Json(Value::Null))
        }
        "netReply" => net::reply(args),
        _ => Err(format!("unknown host operation {op}").into()),
    }
}

fn main() {
    if morph_core::run_as_reader() {
        return;
    }
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Some(request) = morph_core::host::request(&line) else { continue };
        std::thread::spawn(move || morph_core::host::answer(&request, own, &send));
    }
    morph_core::library::finish(std::time::Duration::from_secs(60));
}
