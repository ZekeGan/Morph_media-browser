// R-661: SRT / VTT / ASS / SSA validation (`parse_subtitles`) and SRT formatting (`cues_to_srt`),
// mirroring src/shared/subtitles.ts for explorer `subtitle` and `embeddedSubtitle` requests.
use regex::Regex;
use std::sync::LazyLock;

use crate::host::Failure;
use crate::sources::values::length;

#[derive(Clone, Debug)]
pub struct Cue {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

const MAX_SUBTITLE_CHARS: usize = 5 * 1024 * 1024;
const MAX_CUES: usize = 200_000;

fn parse_time(value: &str) -> Result<f64, Failure> {
    let normalized = value.replace(',', ".");
    let parts: Result<Vec<f64>, _> = normalized.split(':').map(|part| part.trim().parse::<f64>()).collect();
    let parts = parts.map_err(|_| Failure::from("字幕時間格式不合法"))?;
    if !(2..=3).contains(&parts.len()) || parts.iter().any(|n| !n.is_finite() || *n < 0.0) {
        return Err("字幕時間格式不合法".into());
    }
    Ok(if parts.len() == 3 {
        parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]
    } else {
        parts[0] * 60.0 + parts[1]
    })
}

/// Mirrors src/shared/subtitles.ts `assText`.
pub fn ass_text(raw: &str) -> String {
    static BRACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{[^}]*\}").unwrap());
    static DRAW_MODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\\p(\d+)").unwrap());
    let mut drawing = false;
    let mut out = String::new();
    let mut last = 0;
    for found in BRACE.find_iter(raw) {
        if !drawing {
            out.push_str(&raw[last..found.start()]);
        }
        let block = found.as_str();
        if let Some(caps) = DRAW_MODE.captures(block) {
            if let Ok(mode) = caps[1].parse::<u32>() {
                drawing = mode > 0;
            }
        }
        last = found.end();
    }
    if !drawing {
        out.push_str(&raw[last..]);
    }
    let out = out.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " ");
    out.split('\n')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn parse_ass(input: &str) -> Result<Vec<Cue>, Failure> {
    static SECTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\[.*\]$").unwrap());
    static KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(format|dialogue)\s*:").unwrap());
    let mut cues = Vec::new();
    let mut events = false;
    let mut format: Vec<String> = [
        "layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text",
    ]
    .into_iter()
    .map(String::from)
    .collect();

    let stripped = input.strip_prefix('\u{feff}').unwrap_or(input).replace('\r', "");
    for line in stripped.split('\n') {
        let trimmed = line.trim();
        if SECTION.is_match(trimmed) {
            events = trimmed.eq_ignore_ascii_case("[events]");
            continue;
        }
        if !events {
            continue;
        }
        let Some(matched) = KEY.find(trimmed) else { continue };
        let key_word = trimmed[..matched.end()].trim_end_matches(':').trim();
        let rest = trimmed[matched.end()..].trim();
        if key_word.eq_ignore_ascii_case("format") {
            format = rest.split(',').map(|name| name.trim().to_ascii_lowercase()).collect();
            continue;
        }
        let mut fields: Vec<&str> = Vec::with_capacity(format.len());
        let mut remaining = rest;
        for _ in 0..format.len().saturating_sub(1) {
            let Some(at) = remaining.find(',') else { break };
            fields.push(&remaining[..at]);
            remaining = &remaining[at + 1..];
        }
        fields.push(remaining);
        let start_idx = format.iter().position(|f| f == "start");
        let end_idx = format.iter().position(|f| f == "end");
        let text_idx = format.iter().position(|f| f == "text");
        let (Some(si), Some(ei), Some(ti)) = (start_idx, end_idx, text_idx) else { continue };
        if fields.len() <= ti || fields.len() <= si || fields.len() <= ei {
            continue;
        }
        let words = ass_text(fields[ti]);
        let Ok(start) = parse_time(fields[si].trim()) else { continue };
        let Ok(end) = parse_time(fields[ei].trim()) else { continue };
        if !words.is_empty() && end > start {
            cues.push(Cue { start, end, text: words });
        }
        if cues.len() > MAX_CUES {
            return Err("字幕過大".into());
        }
    }
    Ok(cues)
}

/// Validates and parses SRT / VTT / ASS / SSA subtitle text (mirrors src/shared/subtitles.ts `parseSubtitles`).
pub fn parse_subtitles(input: &str) -> Result<Vec<Cue>, Failure> {
    static ASS_HEADER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?im)^\s*\[(?:Script Info|Events|V4\+? Styles)\]").unwrap());
    static ARROW: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*([\d:.,]+)\s+-->\s+([\d:.,]+)(?:\s.*)?$").unwrap());
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());

    if length(input) > MAX_SUBTITLE_CHARS {
        return Err("字幕過大".into());
    }
    if ASS_HEADER.is_match(input) {
        let mut cues = parse_ass(input)?;
        if cues.is_empty() {
            return Err("找不到有效 SRT／VTT／ASS 字幕，原字幕保留".into());
        }
        cues.sort_by(|a, b| a.start.total_cmp(&b.start).then_with(|| a.end.total_cmp(&b.end)));
        return Ok(cues);
    }

    let stripped = input.strip_prefix('\u{feff}').unwrap_or(input).replace('\r', "");
    let lines: Vec<&str> = stripped.split('\n').collect();
    let mut cues = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        if let Some(caps) = ARROW.captures(lines[i]) {
            let mut text_lines = Vec::new();
            while i + 1 < lines.len() && !lines[i + 1].trim().is_empty() {
                i += 1;
                text_lines.push(lines[i]);
            }
            let start = parse_time(&caps[1])?;
            let end = parse_time(&caps[2])?;
            if end <= start {
                return Err("字幕結束時間需晚於開始".into());
            }
            let joined = text_lines.join("\n");
            let cleaned = TAG.replace_all(&joined, "").into_owned();
            cues.push(Cue { start, end, text: cleaned });
            if cues.len() > MAX_CUES {
                return Err("字幕過大".into());
            }
        }
        i += 1;
    }
    if cues.is_empty() {
        return Err("找不到有效 SRT／VTT／ASS 字幕，原字幕保留".into());
    }
    cues.sort_by(|a, b| a.start.total_cmp(&b.start).then_with(|| a.end.total_cmp(&b.end)));
    Ok(cues)
}

/// Formats cues as SRT text (mirrors src/shared/subtitles.ts `cuesToSrt`).
pub fn cues_to_srt(cues: &[Cue]) -> String {
    let stamp = |seconds: f64| {
        let ms = (seconds * 1000.0).round() as i64;
        let ms = ms.max(0);
        let hours = ms / 3_600_000;
        let minutes = (ms / 60_000) % 60;
        let secs = (ms / 1000) % 60;
        let frac = ms % 1000;
        format!("{hours:02}:{minutes:02}:{secs:02},{frac:03}")
    };
    cues.iter()
        .enumerate()
        .map(|(index, cue)| {
            let body = cue
                .text
                .split('\n')
                .filter(|line| !line.trim().is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            format!("{}\n{} --> {}\n{}\n", index + 1, stamp(cue.start), stamp(cue.end), body)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_srt_ass_and_formats_srt() {
        let srt = "1\n00:00:01,000 --> 00:00:02,500\n<i>Hello</i>\n";
        let cues = parse_subtitles(srt).unwrap();
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "Hello");
        assert_eq!(cues_to_srt(&cues), "1\n00:00:01,000 --> 00:00:02,500\nHello\n");

        let ass = "[Script Info]\n[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:03.00,{\\an8}Hi\\Nthere\n";
        let cues = parse_subtitles(ass).unwrap();
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "Hi\nthere");

        assert!(parse_subtitles("not a subtitle").is_err());
    }
}
