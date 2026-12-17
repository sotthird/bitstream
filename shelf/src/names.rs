//! Names of files: kept inside the folder, short enough for the file system, and safe to send.

/// A name that stays inside the folder, is not hidden and fits the file system.
pub fn safe_name(name: &str) -> String {
    let replaced: String = name.chars().map(|c| if c == '/' || c == '\\' || c < '\u{20}' || c == '\u{7f}' { '_' } else { c }).collect();
    // A run of dots at the start would hide the file or climb out of the folder.
    let without_dots = replaced.trim_start_matches('.');
    let safe = if without_dots.len() != replaced.len() { format!("_{without_dots}") } else { replaced };
    // File systems limit the bytes, not the characters; keep the extension.
    let extension = match safe.rfind('.') {
        Some(dot) if dot > 0 && safe[dot..].encode_utf16().count() <= 12 => safe[dot..].to_string(),
        _ => String::new(),
    };
    let mut stem: Vec<char> = safe[..safe.len() - extension.len()].chars().collect();
    while stem.iter().map(|c| c.len_utf8()).sum::<usize>() + extension.len() > 200 {
        stem.pop();
    }
    let safe: String = stem.into_iter().collect::<String>() + &extension;
    if safe.is_empty() { "file".into() } else { safe }
}

/// What kind of file it was, without saying which: "jpg", or "" if it has no extension.
pub fn file_kind(name: &str) -> String {
    let extension = std::path::Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if (1..=8).contains(&extension.len()) && extension.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) { extension } else { String::new() }
}

/// Like JavaScript's encodeURIComponent, and also for ' ( ) *, as a header value needs.
pub fn encode_component(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// What a page sent in an address, with `%20` and `+` turned back into characters.
pub fn decode_component(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() && bytes[i + 1].is_ascii_hexdigit() && bytes[i + 2].is_ascii_hexdigit() => {
                out.push(u8::from_str_radix(&text[i + 1..i + 3], 16).unwrap());
                i += 2;
            }
            other => out.push(other),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_names_inside_the_folder_and_short_enough() {
        assert_eq!(safe_name("../../etc/passwd"), "__.._etc_passwd");
        assert_eq!(safe_name(".bashrc"), "_bashrc");
        assert_eq!(safe_name(""), "file");
        let long = safe_name(&format!("{}.jpg", "é".repeat(300)));
        assert!(long.len() <= 200);
        assert!(long.ends_with(".jpg"));
        assert_eq!(safe_name(&long), long);
    }

    #[test]
    fn names_the_kind_of_file_only() {
        assert_eq!(file_kind("private name.JPG"), "jpg");
        assert_eq!(file_kind(".bashrc"), "");
        assert_eq!(file_kind("noextension"), "");
        assert_eq!(file_kind("a.toolongextension"), "");
        assert_eq!(file_kind("a.t!x"), "");
    }

    #[test]
    fn encodes_and_decodes_like_the_browser() {
        assert_eq!(encode_component("a b (1)'s.txt"), "a%20b%20%281%29%27s.txt");
        assert_eq!(encode_component("é"), "%C3%A9");
        assert_eq!(decode_component("a%20b+c%C3%A9"), "a b cé");
        assert_eq!(decode_component("100%"), "100%");
    }
}
