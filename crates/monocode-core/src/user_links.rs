//! The first web link in a user message, following sessions/model/linkPreview.ts.
use std::{ops::Range, sync::LazyLock};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UserLink {
    /// The parsed, normalized address (`URL.href`).
    pub url: String,
    /// Lowercase host without `www.`.
    pub host: String,
    pub display_url: String,
    pub github_work_item: Option<GithubWorkItemLink>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GithubWorkItemLink {
    /// "pr" or "issue".
    pub kind: &'static str,
    pub repo: String,
    pub number: u64,
}

/// parseUserMessageLink: the link, and the bytes of `text` it replaces.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UserMessageLink {
    pub link: UserLink,
    pub range: Range<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrReference {
    pub range: Range<usize>,
    pub repo: Option<String>,
    pub number: u64,
}

pub const MONOCODE_PR_SCHEME: &str = "monocode-pr://";

pub fn monocode_pr_uri(repo: Option<&str>, number: u64) -> String {
    match repo {
        Some(repo) => format!("{MONOCODE_PR_SCHEME}repo/{repo}/{number}"),
        None => format!("{MONOCODE_PR_SCHEME}ref/{number}"),
    }
}

pub fn parse_monocode_pr_uri(url: &str) -> Option<(Option<String>, u64)> {
    let rest = url.strip_prefix(MONOCODE_PR_SCHEME)?;
    if let Some(digits) = rest.strip_prefix("ref/") {
        let number = parse_positive_ref_number(digits)?;
        return Some((None, number));
    }
    if let Some(repo_rest) = rest.strip_prefix("repo/") {
        let mut parts = repo_rest.split('/');
        let owner = parts.next()?;
        let name = parts.next()?;
        let digits = parts.next()?;
        if parts.next().is_some() || owner.is_empty() || name.is_empty() {
            return None;
        }
        let number = parse_positive_ref_number(digits)?;
        return Some((Some(format!("{owner}/{name}")), number));
    }
    None
}

pub fn parse_github_url(value: &str) -> Option<GithubWorkItemLink> {
    parse_http_url(value.trim())?.github_work_item
}

fn parse_positive_ref_number(digits: &str) -> Option<u64> {
    if digits.is_empty()
        || digits.len() > 7
        || digits.starts_with('0')
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    digits.parse::<u64>().ok().filter(|&n| n > 0)
}

fn is_valid_owner_segment(segment: &str) -> bool {
    let bytes = segment.as_bytes();
    if bytes.is_empty() || bytes.len() > 39 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() || !bytes[bytes.len() - 1].is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
}

fn is_valid_repo_segment(segment: &str) -> bool {
    let bytes = segment.as_bytes();
    if bytes.is_empty() || bytes.len() > 100 || segment == "." || segment == ".." {
        return false;
    }
    bytes.iter().any(|b| b.is_ascii_alphanumeric())
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'.' | b'_' | b'-'))
}

fn valid_ref_prefix(before: Option<char>) -> bool {
    match before {
        None => true,
        Some(ch) => {
            !ch.is_alphanumeric()
                && !matches!(
                    ch,
                    '_' | '/' | '#' | '&' | '$' | '.' | '=' | '?' | '+' | '%' | ':' | '@'
                )
        }
    }
}

/// Find `#123` and `owner/repo#123` pull request / issue references in plain prose.
pub fn find_pr_references(text: &str) -> Vec<PrReference> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'#' {
            i += 1;
            continue;
        }
        let digit_start = i + 1;
        let mut digit_end = digit_start;
        while digit_end < bytes.len() && bytes[digit_end].is_ascii_digit() {
            digit_end += 1;
        }
        let digits = &text[digit_start..digit_end];
        let next_char = text[digit_end..].chars().next();
        let next_ok = next_char.is_none_or(|ch| !ch.is_alphanumeric() && ch != '_');
        let Some(number) = parse_positive_ref_number(digits).filter(|_| next_ok) else {
            i = digit_end.max(i + 1);
            continue;
        };

        // Check for `owner/repo#N` immediately before `#`.
        let mut repo_start = i;
        while repo_start > 0 {
            let b = bytes[repo_start - 1];
            if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-') {
                repo_start -= 1;
            } else {
                break;
            }
        }
        if repo_start < i && repo_start > 0 && bytes[repo_start - 1] == b'/' {
            let slash = repo_start - 1;
            let mut owner_start = slash;
            while owner_start > 0 {
                let b = bytes[owner_start - 1];
                if b.is_ascii_alphanumeric() || b == b'-' {
                    owner_start -= 1;
                } else {
                    break;
                }
            }
            let owner = &text[owner_start..slash];
            let repo = &text[repo_start..i];
            let before_owner = text[..owner_start].chars().next_back();
            let owner_prefix_ok = before_owner.is_none_or(|ch| {
                !ch.is_alphanumeric() && !matches!(ch, '_' | '/' | ':' | '.' | '-' | '@')
            });
            if owner_prefix_ok && is_valid_owner_segment(owner) && is_valid_repo_segment(repo) {
                out.push(PrReference {
                    range: owner_start..digit_end,
                    repo: Some(format!("{owner}/{repo}")),
                    number,
                });
                i = digit_end;
                continue;
            }
        }

        let before = text[..i].chars().next_back();
        if valid_ref_prefix(before) {
            out.push(PrReference {
                range: i..digit_end,
                repo: None,
                number,
            });
        }
        i = digit_end;
    }
    out
}

/// Find the first web URL and preserve the rest of the user's message.
pub fn parse_user_message_link(text: &str) -> Option<UserMessageLink> {
    static URL: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#"(?i)https?://[^\s<>"']+"#).unwrap());
    let found = URL.find(text)?;
    let value = trim_url_punctuation(found.as_str());
    let link = parse_http_url(value)?;
    Some(UserMessageLink {
        link,
        range: found.start()..found.start() + value.len(),
    })
}

fn parse_http_url(value: &str) -> Option<UserLink> {
    let parsed = url::Url::parse(value).ok()?;
    if !matches!(parsed.scheme(), "https" | "http")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return None;
    }
    let host = parsed
        .host_str()
        .filter(|host| !host.is_empty())?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let display_host = host.strip_prefix("www.").unwrap_or(&host).to_owned();
    let path = if parsed.path() == "/" {
        ""
    } else {
        parsed.path()
    };
    let search = parsed.query().map(|q| format!("?{q}")).unwrap_or_default();
    let hash = parsed
        .fragment()
        .map(|f| format!("#{f}"))
        .unwrap_or_default();
    Some(UserLink {
        url: parsed.as_str().to_owned(),
        display_url: format!("{display_host}{path}{search}{hash}"),
        github_work_item: github_work_item(&parsed, &display_host),
        host: display_host,
    })
}

fn github_work_item(url: &url::Url, display_host: &str) -> Option<GithubWorkItemLink> {
    if display_host != "github.com" {
        return None;
    }
    let parts: Vec<&str> = url.path().split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() < 4 {
        return None;
    }
    let kind = match parts[2].to_ascii_lowercase().as_str() {
        "pull" => "pr",
        "issues" => "issue",
        _ => return None,
    };
    let digits = parts[3];
    if digits.starts_with('0') || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // Number.isSafeInteger.
    let number = digits.parse::<u64>().ok().filter(|&n| n < 1 << 53)?;
    let owner = decode_path_part(parts[0])?;
    let name = decode_path_part(parts[1])?;
    let valid =
        |part: &str| !part.is_empty() && !part.chars().any(|c| c.is_whitespace() || c == '/');
    if !valid(&owner) || !valid(&name) {
        return None;
    }
    Some(GithubWorkItemLink {
        kind,
        repo: format!("{owner}/{name}"),
        number,
    })
}

/// decodeURIComponent, which rejects malformed escapes and invalid UTF-8.
fn decode_path_part(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = value.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn trim_url_punctuation(value: &str) -> &str {
    let mut value = value.trim_end_matches(['.', ',', '!', ';', ':']);
    for (opening, closing) in [('(', ')'), ('[', ']'), ('{', '}')] {
        while value.ends_with(closing)
            && value.matches(closing).count() > value.matches(opening).count()
        {
            value = &value[..value.len() - 1];
        }
    }
    value
}

/// UserLinkPreview's plainTextSummary: a GitHub body as one run of prose.
pub fn plain_text_summary(value: &str) -> String {
    static STEPS: LazyLock<[(regex::Regex, &str); 5]> = LazyLock::new(|| {
        [
            (r"!\[[^\]]*\]\([^)]*\)", ""),
            (r"\[([^\]]+)\]\([^)]*\)", "$1"),
            (r"<[^>]+>", " "),
            (r"[`*_>#~|-]+", " "),
            (r"\s+", " "),
        ]
        .map(|(re, with)| (regex::Regex::new(re).unwrap(), with))
    });
    let mut text = value.to_owned();
    for (re, with) in STEPS.iter() {
        text = re.replace_all(&text, *with).into_owned();
    }
    text.trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_link_keeps_the_text_around_it() {
        let text = "hey lets review this pr\n\nhttps://github.com/hardbeat920/monocode/pull/1142 its for the native one";
        let found = parse_user_message_link(text).unwrap();
        assert_eq!(&text[..found.range.start], "hey lets review this pr\n\n");
        assert_eq!(&text[found.range.end..], " its for the native one");
        assert_eq!(
            found.link.github_work_item,
            Some(GithubWorkItemLink {
                kind: "pr",
                repo: "hardbeat920/monocode".into(),
                number: 1142,
            })
        );
        assert_eq!(found.link.host, "github.com");
    }

    #[test]
    fn trailing_punctuation_and_unbalanced_brackets_stay_text() {
        let text = "(see https://www.Example.com/a_(b)/c?q=1#x).";
        let found = parse_user_message_link(text).unwrap();
        assert_eq!(
            &text[found.range.clone()],
            "https://www.Example.com/a_(b)/c?q=1#x"
        );
        assert_eq!(found.link.host, "example.com");
        assert_eq!(found.link.display_url, "example.com/a_(b)/c?q=1#x");
        assert_eq!(found.link.github_work_item, None);
    }

    #[test]
    fn only_numbered_github_issues_and_pulls_are_work_items() {
        let item = |text: &str| parse_user_message_link(text).and_then(|f| f.link.github_work_item);
        assert_eq!(
            item("https://GitHub.com/a/b/Issues/7/").map(|i| (i.kind, i.number)),
            Some(("issue", 7))
        );
        assert_eq!(
            item("https://github.com/a/b/pull/12/files").map(|i| i.repo),
            Some("a/b".into())
        );
        for text in [
            "https://github.com/a/b/pull/0",
            "https://github.com/a/b/pull/012",
            "https://github.com/a/b/pull/12abc",
            "https://github.com/a/b/commit/12",
            "https://github.com/a/b/pull",
            "https://gist.github.com/a/b/pull/1",
            "https://github.com/a%2Fx/b/pull/1",
            "https://github.com/a%ZZ/b/pull/1",
        ] {
            assert_eq!(item(text), None, "{text}");
        }
        assert_eq!(
            parse_user_message_link("https://user:pw@github.com/a/b/pull/1"),
            None
        );
        assert_eq!(parse_user_message_link("no links here"), None);
    }

    #[test]
    fn summaries_drop_markdown_syntax() {
        assert_eq!(
            plain_text_summary(
                "## Summary\n\n![shot](a.png) Fixes [the bug](https://x.y) in `foo_bar`.\n- <b>one</b>\n> two"
            ),
            "Summary Fixes the bug in foo bar . one two"
        );
    }

    #[test]
    fn finds_bare_and_qualified_pr_references() {
        let text = "See #5, (#1340), PR #42. Also check acme/my.repo_1#7 and owner-1/app#99!";
        let refs = find_pr_references(text);
        let mapped: Vec<(Option<String>, u64, &str)> = refs
            .iter()
            .map(|r| (r.repo.clone(), r.number, &text[r.range.clone()]))
            .collect();
        assert_eq!(
            mapped,
            vec![
                (None, 5, "#5"),
                (None, 1340, "#1340"),
                (None, 42, "#42"),
                (Some("acme/my.repo_1".into()), 7, "acme/my.repo_1#7"),
                (Some("owner-1/app".into()), 99, "owner-1/app#99"),
            ]
        );
    }

    #[test]
    fn ignores_non_pr_hash_tokens() {
        for text in [
            "#0",
            "#05",
            "#5px",
            "#123abc",
            "foo#5",
            "https://example.com/page#5",
            "&#39;",
            "##5",
            "$#5",
            "a/#5",
            "@#5",
            "#12345678",
            "a/b/c#5",
            "https://github.com/acme/app#5",
        ] {
            assert_eq!(find_pr_references(text), Vec::new(), "for input: {text}");
        }
    }

    #[test]
    fn monocode_pr_uri_round_trips() {
        let bare = monocode_pr_uri(None, 5);
        assert_eq!(bare, "monocode-pr://ref/5");
        assert_eq!(parse_monocode_pr_uri(&bare), Some((None, 5)));

        let qualified = monocode_pr_uri(Some("acme/app"), 42);
        assert_eq!(qualified, "monocode-pr://repo/acme/app/42");
        assert_eq!(
            parse_monocode_pr_uri(&qualified),
            Some((Some("acme/app".into()), 42))
        );

        assert_eq!(parse_monocode_pr_uri("monocode-pr://ref/0"), None);
        assert_eq!(parse_monocode_pr_uri("monocode-pr://ref/05"), None);
        assert_eq!(parse_monocode_pr_uri("monocode-pr://repo/acme/42"), None);
        assert_eq!(
            parse_monocode_pr_uri("https://github.com/acme/app/pull/5"),
            None
        );
    }

    #[test]
    fn parses_github_work_item_urls() {
        assert_eq!(
            parse_github_url("https://github.com/acme/app/pull/5"),
            Some(GithubWorkItemLink {
                kind: "pr",
                repo: "acme/app".into(),
                number: 5,
            })
        );
        assert_eq!(
            parse_github_url("https://github.com/acme/app/issues/12#issuecomment-1"),
            Some(GithubWorkItemLink {
                kind: "issue",
                repo: "acme/app".into(),
                number: 12,
            })
        );
        assert_eq!(parse_github_url("https://github.com/acme/app"), None);
    }
}
