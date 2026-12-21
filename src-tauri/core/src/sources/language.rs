// Choosing a title or description by the user's preferred languages (R-381). A source writes its languages as ISO codes
// ("ja", "zh-Hant", "ja-ro", "pt_br"); the preference is a list of the app's languages. Only the language itself is
// matched, never a guess: a source that has none of them gives nothing, and the site's own default is kept.
use serde_json::Value;

// The codes that count as a language of the app, the best match first.
fn codes(locale: &str) -> Vec<String> {
    let known: &[&str] = match locale {
        "zh-TW" => &["zh-hant", "zh-tw", "zh-hk", "zh-mo", "zh"],
        "zh-CN" => &["zh-hans", "zh-cn", "zh-sg", "zh"],
        _ => return vec![plain(locale)],
    };
    known.iter().map(|code| code.to_string()).collect()
}

fn plain(code: &str) -> String {
    code.to_lowercase().replace('_', "-")
}

/// The first text in a preferred language; inside one language the closest code first.
pub fn pick<'a>(entries: &[(&str, &'a str)], languages: &[String]) -> Option<&'a str> {
    languages
        .iter()
        .flat_map(|locale| codes(locale))
        .find_map(|code| entries.iter().find(|(written, _)| plain(written) == code).map(|(_, text)| *text))
}

/// From an object of code → text.
pub fn pick_from<'a>(map: &'a Value, languages: &[String]) -> Option<&'a str> {
    pick(&entries(map), languages)
}

pub fn entries(map: &Value) -> Vec<(&str, &str)> {
    let all = map.as_object().into_iter().flatten();
    all.filter_map(|(code, text)| Some((code.as_str(), text.as_str()?))).collect()
}

fn first(languages: &[String]) -> &str {
    languages.first().map_or("", String::as_str)
}

pub fn tmdb(languages: &[String]) -> &'static str {
    match first(languages) {
        "zh-TW" => "zh-TW",
        "zh-CN" => "zh-CN",
        "ja" => "ja-JP",
        "es" => "es-ES",
        _ => "en-US",
    }
}

// The store falls back to English where it has no text.
pub fn steam(languages: &[String]) -> &'static str {
    match first(languages) {
        "zh-TW" => "tchinese",
        "zh-CN" => "schinese",
        "ja" => "japanese",
        "es" => "spanish",
        _ => "english",
    }
}

// None: the site's own default.
pub fn dlsite(languages: &[String]) -> Option<&'static str> {
    Some(match first(languages) {
        "zh-TW" => "zh_TW",
        "zh-CN" => "zh_CN",
        "ja" => "ja_JP",
        "en" => "en_US",
        "es" => "es_ES",
        _ => return None,
    })
}

pub fn itunes(languages: &[String]) -> Option<String> {
    dlsite(languages).map(str::to_lowercase)
}

pub fn country(languages: &[String]) -> &'static str {
    match first(languages) {
        "zh-TW" => "TW",
        "zh-CN" => "CN",
        "ja" => "JP",
        "es" => "ES",
        _ => "US",
    }
}

pub fn wikidata(languages: &[String]) -> &'static str {
    match first(languages) {
        "zh-TW" => "zh-hant",
        "zh-CN" => "zh-hans",
        "ja" => "ja",
        "es" => "es",
        _ => "en",
    }
}

/// The script a text is written in, when it is none of the preferred languages (R-420). Kana is Japanese, Hangul
/// Korean, Han alone Chinese or Japanese; Latin letters count only for a description, as a Latin title is often a name.
pub fn foreign_script(text: &str, description: bool, languages: &[String]) -> Option<&'static str> {
    let has = |from: char, to: char| text.chars().any(|c| (from..=to).contains(&c));
    let latin = |c: char| c.is_ascii_alphabetic() || ('À'..='ɏ').contains(&c);
    let word = || text.split(|c| !latin(c)).any(|word| word.chars().count() >= 3);
    let (script, accepted): (_, &[&str]) = if has('\u{3040}', '\u{30ff}') {
        ("ja", &["ja"])
    } else if has('\u{ac00}', '\u{d7af}') {
        ("ko", &[])
    } else if has('\u{3400}', '\u{9fff}') {
        ("zh", &["zh-TW", "zh-CN", "ja"])
    } else if description && word() {
        ("latin", &["en", "es"])
    } else {
        return None;
    };
    let fits = languages.iter().any(|language| accepted.contains(&language.as_str()));
    (!languages.is_empty() && !fits).then_some(script)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn languages(list: &[&str]) -> Vec<String> {
        list.iter().map(|one| one.to_string()).collect()
    }

    #[test]
    fn the_users_order_decides_and_only_the_language_itself_counts() {
        let titles = [("ja-ro", "Romaji"), ("en", "English"), ("zh-Hans", "简体"), ("zh-Hant", "繁體")]; // i18n-ignore: sample text
        let pick = |list: &[&str]| pick(&titles, &languages(list));
        assert_eq!(pick(&["zh-TW", "en"]), Some("繁體")); // i18n-ignore: sample text
        assert_eq!(pick(&["zh-CN"]), Some("简体")); // i18n-ignore: sample text
        assert_eq!(pick(&["ja", "en"]), Some("English"), "ja-ro is Romaji, not Japanese");
        assert_eq!(pick(&["es"]), None);
        assert_eq!(pick(&[]), None);
        assert_eq!(pick_from(&json!({ "en": "A", "ja": 1 }), &languages(&["ja"])), None);
        assert_eq!((tmdb(&languages(&["ja"])), tmdb(&[])), ("ja-JP", "en-US"));
        assert_eq!((steam(&languages(&["zh-TW"])), steam(&[])), ("tchinese", "english"));
        assert_eq!((dlsite(&languages(&["es"])), itunes(&languages(&["es"]))), (Some("es_ES"), Some("es_es".into())));
        assert_eq!((country(&languages(&["zh-TW"])), country(&[])), ("TW", "US"));
        assert_eq!((wikidata(&languages(&["zh-CN"])), wikidata(&[])), ("zh-hans", "en"));
    }

    #[test]
    fn a_text_in_no_preferred_language_is_noticed() {
        let script = |text: &str, description, list: &[&str]| foreign_script(text, description, &languages(list));
        assert_eq!(script("ひらがな", false, &["zh-TW"]), Some("ja"));
        assert_eq!(script("漢字", false, &["ja"]), None); // i18n-ignore: sample text
        assert_eq!(script("漢字", false, &["en"]), Some("zh")); // i18n-ignore: sample text
        assert_eq!(script("한글", true, &["ja", "en"]), Some("ko"));
        assert_eq!(script("A name", false, &["ja"]), None, "a Latin title may be a name");
        assert_eq!(script("A text", true, &["ja"]), Some("latin"));
        assert_eq!(script("ひらがな", true, &[]), None, "no preference, no notice");
    }
}
