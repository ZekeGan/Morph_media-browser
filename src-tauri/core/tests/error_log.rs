// R-690: the error log. A program of its own: a test of the archive reader takes away its program's right to write.
use morph_core::error_log::{file, note, open};

#[test]
fn a_failure_is_one_line_without_keys_and_old_ones_make_room() {
    let dir = std::env::temp_dir().join(format!("morph-log-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    open(&dir);
    assert_eq!(file(), None);
    let lines = || -> Vec<String> {
        let text = std::fs::read_to_string(file().unwrap()).unwrap();
        // The time comes first: 2026-12-22T04:05:06.789Z
        text.lines().map(|line| line[25..].to_string()).collect()
    };
    note("scan", "disk is full");
    note("scan", "disk is full");
    note("scan", "a\r\nb? C:\\a?b");
    note("net", "GET https://x.test/a?api_key=SECRET failed (http://x.test/?key=SECRET)");
    let wanted = ["scan: disk is full", "scan: a  b? C:\\a?b", "net: GET https://x.test/a?… failed (http://x.test/?…"];
    assert_eq!(lines(), wanted);
    note("page", &"長".repeat(9000));
    assert_eq!(lines()[3].chars().count(), "page: ".len() + 2000);

    std::fs::write(dir.join("errors.log"), vec![b'x'; 256 * 1024 + 1]).unwrap();
    note("scan", "after a full file");
    assert_eq!(lines(), ["scan: after a full file"]);
    assert!(dir.join("errors.old.log").is_file());

    // A log that cannot be put aside stops growing.
    std::fs::remove_file(dir.join("errors.old.log")).unwrap();
    std::fs::create_dir(dir.join("errors.old.log")).unwrap();
    std::fs::write(dir.join("errors.log"), vec![b'x'; 256 * 1024 + 1]).unwrap();
    note("scan", "no room");
    assert_eq!(std::fs::metadata(dir.join("errors.log")).unwrap().len(), 256 * 1024 + 1);
    std::fs::remove_dir_all(dir).unwrap();
}
