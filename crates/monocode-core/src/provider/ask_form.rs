//! omp's `ask` tool sends one HTML `<form>` over RPC (`extension_ui_request`
//! with `method: "form"`, omp 19+). This maps the documented subset of that
//! form onto the shared question contract and encodes the answers back into
//! the `{"name": value}` data the tool expects.
//!
//! The subset follows the tool's own instructions: radio and checkbox groups
//! (with an automatic free-text "Other"), `<select>`, text-like inputs and
//! `<textarea>`, and `<booldeck>` yes/no cards. A question's prompt is its
//! `<legend>`, the `<p>` right before it, or its `<label>`. Other text becomes
//! the dialog's context.
use serde_json::{json, Map, Value};

pub(super) struct Form {
    pub title: String,
    /// Rows for `Protocol::question`, plus `kind` for encoding answers.
    pub questions: Value,
    /// Hidden inputs, submitted unchanged.
    pub hidden: Value,
}

#[derive(Clone, Copy, PartialEq)]
enum Control {
    Radio,
    Checkbox,
    Select {
        multiple: bool,
    },
    Text {
        number: bool,
    },
    /// A password field: never collected as conversation text.
    Secret,
    Card,
}

struct Question {
    name: String,
    control: Control,
    prompt: Option<String>,
    /// Form text shown before this question: findings, tradeoffs, drafts.
    context: Vec<String>,
    /// A card's text after its question.
    after: Vec<String>,
    /// `(value, label)` pairs.
    options: Vec<(String, String)>,
}

/// Returns `None` when the form holds nothing a user could answer here.
pub(super) fn parse(html: &str) -> Option<Form> {
    let mut builder = Builder::default();
    for token in tokens(html) {
        builder.token(token);
    }
    builder.finish()
}

/// Encodes one answer list per question into the form's submitted data.
/// Unanswered questions are omitted, as an unanswered form control is.
pub(super) fn data(request: &Value, answers: &[(String, Vec<String>)]) -> Value {
    let mut data = request["hidden"].as_object().cloned().unwrap_or_default();
    let rows = request["questions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    for (name, answer) in answers {
        let Some(row) = rows.iter().find(|row| row["id"] == name.as_str()) else {
            continue;
        };
        if answer.iter().all(|value| value.trim().is_empty()) {
            continue;
        }
        let value_of = |answer: &String| {
            row["options"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|option| option["label"] == answer.as_str())
                .and_then(|option| option["id"].as_str())
                .unwrap_or(answer)
                .to_owned()
        };
        let value = match row["kind"].as_str().unwrap_or("") {
            "checkbox" | "select-multiple" => {
                json!(answer.iter().map(value_of).collect::<Vec<_>>())
            }
            "card" => json!(row["options"][0]["label"] == answer[0].as_str()),
            "number" => {
                let text = answer.join(" ");
                text.trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|number| number.is_finite())
                    .map_or_else(|| json!(text), |number| json!(number))
            }
            "text" => json!(answer.join("\n")),
            _ => json!(value_of(&answer[0])),
        };
        data.insert(name.clone(), value);
    }
    Value::Object(data)
}

#[derive(Debug, PartialEq)]
enum Token {
    Open {
        name: String,
        attrs: Vec<(String, String)>,
    },
    Close(String),
    Text(String),
}

impl Token {
    fn attr<'a>(attrs: &'a [(String, String)], key: &str) -> Option<&'a str> {
        attrs
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }
}

fn tokens(html: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut rest = html;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix("<!--") {
            rest = after.find("-->").map_or("", |end| &after[end + 3..]);
            continue;
        }
        let tag_start = rest.starts_with('<')
            && rest[1..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '/' || c == '!' || c == '?');
        if !tag_start {
            // Skip the first character, not byte: text may start with `é`.
            let end = rest
                .char_indices()
                .skip(1)
                .find(|&(_, c)| c == '<')
                .map_or(rest.len(), |(at, _)| at);
            out.push(Token::Text(decode(&rest[..end])));
            rest = &rest[end..];
            continue;
        }
        let Some(end) = tag_end(rest) else {
            out.push(Token::Text(decode(rest)));
            break;
        };
        let inner = &rest[1..end];
        rest = &rest[end + 1..];
        if inner.starts_with('!') || inner.starts_with('?') {
            continue;
        }
        if let Some(name) = inner.strip_prefix('/') {
            out.push(Token::Close(name.trim().to_ascii_lowercase()));
            continue;
        }
        let inner = inner.strip_suffix('/').unwrap_or(inner);
        let name_end = inner
            .find(|c: char| c.is_whitespace())
            .unwrap_or(inner.len());
        let name = inner[..name_end].to_ascii_lowercase();
        let attrs = attributes(&inner[name_end..]);
        // Raw text: scripts and styles are never shown; text areas and
        // preformatted blocks keep their text as written.
        if matches!(name.as_str(), "script" | "style" | "textarea" | "pre") {
            let close = format!("</{name}");
            let end = rest.to_ascii_lowercase().find(&close).unwrap_or(rest.len());
            let text = decode(&rest[..end]);
            rest = rest[end..].find('>').map_or("", |at| &rest[end + at + 1..]);
            if matches!(name.as_str(), "script" | "style") {
                continue;
            }
            out.push(Token::Open {
                name: name.clone(),
                attrs,
            });
            out.push(Token::Text(text));
            out.push(Token::Close(name));
            continue;
        }
        out.push(Token::Open { name, attrs });
    }
    out
}

/// The `>` closing a tag, skipping any inside quoted attribute values.
fn tag_end(tag: &str) -> Option<usize> {
    let mut quote = None;
    for (at, c) in tag.char_indices().skip(1) {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => return Some(at),
            _ => {}
        }
    }
    None
}

fn attributes(mut text: &str) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    loop {
        text = text.trim_start();
        let name_end = text
            .find(|c: char| c.is_whitespace() || c == '=')
            .unwrap_or(text.len());
        if name_end == 0 {
            return attrs;
        }
        let name = text[..name_end].to_ascii_lowercase();
        text = text[name_end..].trim_start();
        let value = if let Some(after) = text.strip_prefix('=') {
            let after = after.trim_start();
            let (value, rest) = match after.chars().next() {
                Some(q @ ('"' | '\'')) => {
                    let body = &after[1..];
                    let end = body.find(q).unwrap_or(body.len());
                    (&body[..end], body.get(end + 1..).unwrap_or(""))
                }
                _ => {
                    let end = after.find(char::is_whitespace).unwrap_or(after.len());
                    (&after[..end], &after[end..])
                }
            };
            text = rest;
            decode(value)
        } else {
            String::new()
        };
        attrs.push((name, value));
    }
}

fn decode(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let entity = rest[1..]
            .find(';')
            .filter(|end| *end <= 10)
            .map(|end| &rest[1..end + 1]);
        let decoded = entity.and_then(|entity| match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some('\u{a0}'),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .map(|hex| u32::from_str_radix(hex, 16))
                .or_else(|| entity.strip_prefix('#').map(str::parse::<u32>))
                .and_then(Result::ok)
                .and_then(char::from_u32),
        });
        match (entity, decoded) {
            (Some(entity), Some(c)) => {
                out.push(c);
                rest = &rest[entity.len() + 2..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Collapses runs of whitespace; `<pre>` text keeps its lines.
fn tidy(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// An open `<label>`: its text, and the questions (`None`) or options it names.
struct Label {
    text: String,
    targets: Vec<(usize, Option<usize>)>,
    /// `for`: the id of a control outside the label.
    control: Option<String>,
}
/// A question (`None`) or one of its options.
type Target = (usize, Option<usize>);

#[derive(Default)]
struct Builder {
    questions: Vec<Question>,
    hidden: Map<String, Value>,
    /// Text blocks outside controls; `true` once one became a prompt.
    blocks: Vec<(String, bool)>,
    /// The last block closed since a question was created.
    pending: Option<usize>,
    /// The first block not yet shown with a question.
    next_block: usize,
    block: Option<String>,
    block_depth: usize,
    legends: Vec<Option<String>>,
    legend: Option<String>,
    label: Option<Label>,
    select: Option<usize>,
    option: Option<(Option<String>, String)>,
    deck: Option<(String, String)>,
    card: Option<usize>,
    /// Inside a `<textarea>`: its prefill is not label or context text.
    in_textarea: bool,
    option_disabled: bool,
    /// The open block is a `<pre class="mermaid">` diagram.
    diagram: bool,
    /// Controls by `id`, and `label[for]` text seen before its control.
    ids: std::collections::HashMap<String, Target>,
    labels_for: std::collections::HashMap<String, String>,
}

impl Builder {
    fn token(&mut self, token: Token) {
        match token {
            Token::Text(text) => self.text(&text),
            Token::Open { name, attrs } => self.open(&name, &attrs),
            Token::Close(name) => self.close(&name),
        }
    }

    fn text(&mut self, text: &str) {
        if self.in_textarea {
            return;
        }
        if let Some((_, label)) = &mut self.option {
            label.push_str(text);
            return;
        }
        if let Some(legend) = &mut self.legend {
            legend.push_str(text);
            return;
        }
        if let Some(label) = &mut self.label {
            label.text.push_str(text);
            return;
        }
        if let Some(block) = &mut self.block {
            block.push_str(text);
        } else if !text.trim().is_empty() && self.card.is_none() {
            // Loose text outside any block still gives context.
            self.blocks.push((tidy(text), false));
            self.pending = Some(self.blocks.len() - 1);
        }
    }
    fn open(&mut self, name: &str, attrs: &[(String, String)]) {
        let attr = |key| Token::attr(attrs, key);
        match name {
            "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "tr" | "pre" | "blockquote"
            | "dt" | "dd" => {
                if self.block.is_none() {
                    self.diagram = name == "pre"
                        && attr("class")
                            .is_some_and(|class| class.split_whitespace().any(|c| c == "mermaid"));
                    self.block = Some(if name == "li" {
                        "• ".into()
                    } else {
                        String::new()
                    });
                }
                self.block_depth += 1;
            }
            "td" | "th" => {
                if let Some(block) = &mut self.block {
                    if !block.trim().is_empty() {
                        block.push_str(" | ");
                    }
                }
            }
            "br" => self.text("\n"),
            "img" => {
                if let Some(alt) = attr("alt").filter(|alt| !alt.trim().is_empty()) {
                    self.text(&format!(" [{alt}] "));
                }
            }
            "fieldset" => self.legends.push(None),
            "legend" => self.legend = Some(String::new()),
            "label" => {
                self.label = Some(Label {
                    text: String::new(),
                    targets: Vec::new(),
                    control: attr("for").filter(|id| !id.is_empty()).map(str::to_owned),
                })
            }
            "booldeck" => {
                self.deck = Some((
                    attr("yes").unwrap_or("Yes").to_owned(),
                    attr("no").unwrap_or("No").to_owned(),
                ));
            }
            "card" => {
                if let (Some(name), Some((yes, no))) = (
                    attr("name").filter(|name| !name.is_empty()),
                    self.deck.clone(),
                ) {
                    let at = self.question(name, Control::Card, false, None);
                    self.questions[at].options = vec![(yes.clone(), yes), (no.clone(), no)];
                    self.card = Some(at);
                    self.pending = None;
                }
            }
            "input" => self.input(attrs),
            "textarea" => {
                if let Some(name) = attr("name").filter(|name| !name.is_empty()) {
                    let at = self.labelled(name, Control::Text { number: false }, attrs);
                    self.fallback_prompt(at, attr("placeholder"));
                }
                self.in_textarea = true;
            }
            "select" => {
                if let Some(name) = attr("name").filter(|name| !name.is_empty()) {
                    let multiple = attr("multiple").is_some();
                    let at = self.labelled(name, Control::Select { multiple }, attrs);
                    self.select = Some(at);
                }
            }
            "option" if self.select.is_some() => {
                // A disabled option, often a placeholder, is not an answer.
                self.option_disabled = attr("disabled").is_some();
                self.option = Some((attr("value").map(str::to_owned), String::new()));
            }
            _ => {}
        }
    }

    fn close(&mut self, name: &str) {
        match name {
            "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "tr" | "pre" | "blockquote"
            | "dt" | "dd" => {
                self.block_depth = self.block_depth.saturating_sub(1);
                if self.block_depth > 0 {
                    if let Some(block) = &mut self.block {
                        block.push('\n');
                    }
                    return;
                }
                let Some(block) = self.block.take() else {
                    return;
                };
                let text = if name == "pre" {
                    block.trim_matches('\n').to_owned()
                } else {
                    tidy(&block)
                };
                if text.is_empty() || text == "•" {
                    return;
                }
                if let Some(card) = self.card {
                    // A card's question is its first paragraph or heading, and
                    // later text is shown under it. Diagram source is not text.
                    if !std::mem::take(&mut self.diagram) {
                        let card = &mut self.questions[card];
                        if card.prompt.is_none() {
                            card.prompt = Some(text);
                        } else {
                            card.after.push(text);
                        }
                    }
                    return;
                }
                self.diagram = false;
                self.blocks.push((text, false));
                self.pending = Some(self.blocks.len() - 1);
            }
            "legend" => {
                let legend = self.legend.take().map(|text| tidy(&text));
                if let Some(slot) = self.legends.last_mut() {
                    *slot = legend.filter(|text| !text.is_empty());
                }
            }
            "fieldset" => {
                self.legends.pop();
            }
            "label" => {
                let Some(Label {
                    text,
                    targets,
                    control,
                }) = self.label.take()
                else {
                    return;
                };
                let text = tidy(&text);
                if text.is_empty() {
                    return;
                }
                if targets.is_empty() {
                    if let Some(id) = control {
                        match self.ids.get(&id) {
                            Some(&target) => self.name_target(target, text, true),
                            None => {
                                self.labels_for.insert(id, text);
                            }
                        }
                    }
                    return;
                }
                for target in targets {
                    self.name_target(target, text.clone(), false);
                }
            }
            "option" => {
                let disabled = std::mem::take(&mut self.option_disabled);
                if let (Some(select), Some((value, label)), false) =
                    (self.select, self.option.take(), disabled)
                {
                    let label = tidy(&label);
                    let value = value.unwrap_or_else(|| label.clone());
                    if !label.is_empty() || !value.is_empty() {
                        let label = if label.is_empty() {
                            value.clone()
                        } else {
                            label
                        };
                        self.questions[select].options.push((value, label));
                    }
                }
            }
            "select" => {
                self.option = None;
                self.select = None;
            }
            "textarea" => self.in_textarea = false,
            "card" => self.card = None,
            "booldeck" => self.deck = None,
            _ => {}
        }
    }

    fn input(&mut self, attrs: &[(String, String)]) {
        let attr = |key| Token::attr(attrs, key);
        let Some(name) = attr("name").filter(|name| !name.is_empty()) else {
            return;
        };
        let kind = attr("type").unwrap_or("text").to_ascii_lowercase();
        match kind.as_str() {
            "radio" | "checkbox" => {
                let control = if kind == "radio" {
                    Control::Radio
                } else {
                    Control::Checkbox
                };
                let at = self.question(name, control, false, None);
                let value = attr("value").unwrap_or("on").to_owned();
                self.questions[at].options.push((value.clone(), value));
                let option = self.questions[at].options.len() - 1;
                if let Some(label) = &mut self.label {
                    label.targets.push((at, Some(option)));
                }
                self.link_id(attr("id"), (at, Some(option)));
            }
            "hidden" => {
                self.hidden
                    .insert(name.into(), json!(attr("value").unwrap_or("")));
            }
            "submit" | "button" | "reset" | "image" | "file" => {}
            _ => {
                let control = if kind == "password" {
                    Control::Secret
                } else {
                    Control::Text {
                        number: matches!(kind.as_str(), "number" | "range"),
                    }
                };
                let at = self.labelled(name, control, attrs);
                self.fallback_prompt(at, attr("placeholder"));
            }
        }
    }

    /// Finds or creates the question for `name`. A group's prompt is its
    /// legend or the paragraph right before it; a `labelled` control takes
    /// its label text instead when it sits inside a `<label>`, and a card
    /// takes its own first paragraph. Earlier unused text becomes its context.
    fn question(
        &mut self,
        name: &str,
        control: Control,
        labelled: bool,
        explicit: Option<String>,
    ) -> usize {
        if let Some(at) = self.questions.iter().position(|q| q.name == name) {
            return at;
        }
        let in_label = labelled && self.label.is_some() && explicit.is_none();
        let prompt = if explicit.is_some() {
            explicit
        } else if in_label || control == Control::Card {
            None
        } else {
            self.legends.last().cloned().flatten().or_else(|| {
                self.pending.map(|at| {
                    self.blocks[at].1 = true;
                    self.blocks[at].0.clone()
                })
            })
        };
        self.pending = None;
        let context = self.take_context();
        self.questions.push(Question {
            name: name.into(),
            control,
            prompt,
            context,
            after: Vec::new(),
            options: Vec::new(),
        });
        let at = self.questions.len() - 1;
        if in_label {
            if let Some(label) = &mut self.label {
                label.targets.push((at, None));
            }
        }
        at
    }

    /// A control prompted by its label: the `<label>` around it, or a
    /// `label[for]` naming its `id`, which may come before or after it.
    fn labelled(&mut self, name: &str, control: Control, attrs: &[(String, String)]) -> usize {
        let id = Token::attr(attrs, "id");
        let explicit = id.and_then(|id| self.labels_for.remove(id));
        let at = self.question(name, control, true, explicit);
        self.link_id(id, (at, None));
        at
    }

    fn link_id(&mut self, id: Option<&str>, target: Target) {
        let Some(id) = id.filter(|id| !id.is_empty()) else {
            return;
        };
        match self.labels_for.remove(id) {
            Some(text) => self.name_target(target, text, true),
            None => {
                self.ids.insert(id.into(), target);
            }
        }
    }

    /// Names an option, or prompts a question. An explicit `label[for]`
    /// replaces a prompt taken from nearby text; a wrapping label does not.
    fn name_target(&mut self, (question, option): Target, text: String, explicit: bool) {
        let question = &mut self.questions[question];
        match option {
            Some(option) => question.options[option].1 = text,
            None if explicit => question.prompt = Some(text),
            None => {
                question.prompt.get_or_insert(text);
            }
        }
    }

    fn take_context(&mut self) -> Vec<String> {
        let context = self.blocks[self.next_block..]
            .iter()
            .filter(|(_, used)| !used)
            .map(|(text, _)| text.clone())
            .collect();
        self.next_block = self.blocks.len();
        context
    }

    fn fallback_prompt(&mut self, at: usize, placeholder: Option<&str>) {
        if self.label.is_none() && self.questions[at].prompt.is_none() {
            self.questions[at].prompt = placeholder
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_owned);
        }
    }

    fn finish(mut self) -> Option<Form> {
        // Text after the last question still belongs to the form.
        let trailing = self.take_context();
        let mut carried = Vec::new();
        let mut rows = Vec::new();
        let mut title = None;
        for mut q in std::mem::take(&mut self.questions) {
            carried.append(&mut q.context);
            if matches!(q.control, Control::Select { .. }) && q.options.is_empty() {
                continue;
            }
            let lone = q.control == Control::Checkbox && q.options.len() == 1;
            let (kind, multiple, custom) = match q.control {
                Control::Radio => ("radio", false, true),
                Control::Checkbox if lone => ("choice", false, false),
                Control::Checkbox => ("checkbox", true, true),
                Control::Select { multiple: true } => ("select-multiple", true, false),
                Control::Select { multiple: false } => ("choice", false, false),
                Control::Text { number: true } => ("number", false, true),
                Control::Text { number: false } | Control::Secret => ("text", false, true),
                Control::Card => ("card", false, false),
            };
            let prompt = q
                .prompt
                .or_else(|| lone.then(|| q.options[0].1.clone()))
                .unwrap_or_else(|| q.name.clone());
            title.get_or_insert_with(|| prompt.clone());
            carried.push(prompt);
            carried.append(&mut q.after);
            rows.push(json!({
                "id": q.name,
                "question": std::mem::take(&mut carried).join("\n\n"),
                "kind": kind,
                "multiple": multiple,
                "allowCustom": custom,
                // Makes the shared question contract refuse the form.
                "isSecret": q.control == Control::Secret,
                "options": q.options.iter().map(|(value, label)| json!({"id": value, "label": label})).collect::<Vec<_>>(),
            }));
        }
        let last = rows.last_mut()?;
        if !trailing.is_empty() {
            let prompt = last["question"].as_str().unwrap_or_default();
            last["question"] = format!("{prompt}\n\n{}", trailing.join("\n\n")).into();
        }
        Some(Form {
            title: title.unwrap_or_default(),
            questions: Value::Array(rows),
            hidden: Value::Object(self.hidden),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(form: &Form) -> Vec<(String, String, String, Vec<String>)> {
        form.questions
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                (
                    row["id"].as_str().unwrap().into(),
                    row["kind"].as_str().unwrap().into(),
                    row["question"].as_str().unwrap().into(),
                    row["options"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|o| {
                            format!(
                                "{}={}",
                                o["id"].as_str().unwrap(),
                                o["label"].as_str().unwrap()
                            )
                        })
                        .collect(),
                )
            })
            .collect()
    }

    #[test]
    fn the_tool_example_becomes_a_choice_and_a_number_with_context() {
        // The example from omp's own ask tool instructions.
        let form = parse(r#"<form>
  <p>Sessions live in memory and are lost on restart.</p>
  <fieldset>
    <legend>Session store</legend>
    <label><input type="radio" name="store" value="sqlite" checked> SQLite: one file, no new service</label>
    <label><input type="radio" name="store" value="redis"> Redis: shared across instances, needs ops</label>
  </fieldset>
  <label>Session lifetime (days) <input type="number" name="ttl_days" value="30" min="1"></label>
</form>"#).unwrap();
        assert_eq!(form.title, "Session store");
        assert_eq!(
            rows(&form),
            [
                (
                    "store".into(),
                    "radio".into(),
                    "Sessions live in memory and are lost on restart.\n\nSession store".into(),
                    vec![
                        "sqlite=SQLite: one file, no new service".into(),
                        "redis=Redis: shared across instances, needs ops".into()
                    ]
                ),
                (
                    "ttl_days".into(),
                    "number".into(),
                    "Session lifetime (days)".into(),
                    vec![]
                ),
            ]
        );
        let request = json!({"questions": form.questions, "hidden": form.hidden});
        assert_eq!(
            data(
                &request,
                &[
                    (
                        "store".into(),
                        vec!["Redis: shared across instances, needs ops".into()]
                    ),
                    ("ttl_days".into(), vec!["7".into()]),
                ]
            ),
            json!({"store":"redis","ttl_days":7.0})
        );
    }

    #[test]
    fn groups_take_the_paragraph_before_them_and_encode_each_answer_shape() {
        let form = parse(r#"<form>
<p>Which checks?</p>
<label><input type="checkbox" name="checks" value="lint"> Lint</label>
<label><input type="checkbox" name="checks" value="test"> Tests</label>
<label><input type="checkbox" name="agree"> Ship it after</label>
<label>Branch <select name="branch"><option value="main">Main</option><option>dev</option></select></label>
<label>Notes <textarea name="notes" placeholder="Anything else">  </textarea></label>
<input type="hidden" name="token" value="abc">
</form>"#).unwrap();
        let rows = rows(&form);
        assert_eq!(rows[0].1, "checkbox");
        assert_eq!(rows[0].2, "Which checks?");
        assert_eq!(
            (rows[1].1.as_str(), rows[1].2.as_str()),
            ("choice", "Ship it after")
        );
        assert_eq!(rows[2].2, "Branch");
        assert_eq!(rows[2].3, ["main=Main", "dev=dev"]);
        assert_eq!((rows[3].1.as_str(), rows[3].2.as_str()), ("text", "Notes"));
        assert_eq!(form.title, "Which checks?");
        let request = json!({"questions": form.questions, "hidden": form.hidden});
        assert_eq!(
            data(
                &request,
                &[
                    ("checks".into(), vec!["Tests".into(), "Typecheck".into()]),
                    ("agree".into(), vec![]),
                    ("branch".into(), vec!["dev".into()]),
                    ("notes".into(), vec!["Keep it small".into()]),
                ]
            ),
            json!({"checks":["test","Typecheck"],"branch":"dev","notes":"Keep it small","token":"abc"})
        );
    }

    #[test]
    fn booldeck_cards_answer_true_false_and_skips_are_omitted() {
        let form = parse(
            r#"<form><p>Which findings should I fix?</p>
<booldeck yes="Fix" no="Ignore">
  <card name="n_plus_one"><pre class="mermaid">flowchart LR
  a --> b</pre><p>N+1 queries in /orders</p></card>
  <card name="stale_badge"><img src="x.png" alt="Badge"><p>Badge lags after logout</p></card>
</booldeck></form>"#,
        )
        .unwrap();
        let rows = rows(&form);
        assert_eq!(rows[0].1, "card");
        assert_eq!(
            rows[0].2,
            "Which findings should I fix?\n\nN+1 queries in /orders"
        );
        assert_eq!(rows[1].2, "Badge lags after logout");
        assert_eq!(rows[0].3, ["Fix=Fix", "Ignore=Ignore"]);
        let request = json!({"questions": form.questions, "hidden": form.hidden});
        assert_eq!(
            data(
                &request,
                &[
                    ("n_plus_one".into(), vec!["Fix".into()]),
                    ("stale_badge".into(), vec![]),
                ]
            ),
            json!({"n_plus_one":true})
        );
    }

    #[test]
    fn entities_quotes_and_comments_are_read_as_written() {
        let form = parse(r#"<form><!-- <input name="ghost"> --><fieldset><legend>Use &lt;b&gt; &amp; &#x2014;</legend>
<label><input type=radio name='q' value="a>b"> A &gt; B</label></fieldset></form>"#)
        .unwrap();
        assert_eq!(
            rows(&form),
            [(
                "q".into(),
                "radio".into(),
                "Use <b> & \u{2014}".into(),
                vec!["a>b=A > B".into()]
            )]
        );
    }

    #[test]
    fn a_form_without_controls_is_not_a_question() {
        assert!(parse("<form><p>Nothing to answer</p><script>x()</script></form>").is_none());
        assert!(parse("").is_none());
    }

    #[test]
    fn text_that_starts_with_a_multibyte_character_is_read_whole() {
        let form = parse(
            "<form><p>équipe</p><fieldset><legend>Équipe</legend>\
             <label><input type=radio name=e value=a> 🚀 Lançar</label></fieldset></form>",
        )
        .unwrap();
        assert_eq!(rows(&form)[0].2, "équipe\n\nÉquipe");
        assert_eq!(rows(&form)[0].3, ["a=🚀 Lançar"]);
    }

    #[test]
    fn label_for_names_its_control_before_or_after_it() {
        let form = parse(
            r#"<form><p>Pick carefully.</p>
<label for="project">Project to modify</label><input id="project" name="q">
<input type="radio" id="fast" name="speed" value="fast"><label for="fast">Fast lane</label>
<select name="region" id="region"><option value="" disabled>Choose region</option><option value="eu">Europe</option></select>
<label for="region">Region</label></form>"#,
        )
        .unwrap();
        let rows = rows(&form);
        assert_eq!(rows[0].2, "Pick carefully.\n\nProject to modify");
        assert_eq!(rows[1].3, ["fast=Fast lane"]);
        assert_eq!(
            (rows[2].2.as_str(), rows[2].3.clone()),
            ("Region", vec!["eu=Europe".into()])
        );
    }

    #[test]
    fn unnamed_controls_and_passwords_are_not_ordinary_questions() {
        assert!(parse(r#"<form><textarea name=""></textarea><select name=""><option>a</option></select><booldeck><card name=""><p>Ok?</p></card></booldeck></form>"#).is_none());
        let form =
            parse(r#"<form><label>Token <input type="password" name="token"></label></form>"#)
                .unwrap();
        assert_eq!(form.questions[0]["isSecret"], true);
        assert_eq!(
            parse(r#"<form><label>Name <input name="n"></label></form>"#)
                .unwrap()
                .questions[0]["isSecret"],
            false
        );
    }

    #[test]
    fn card_text_after_its_question_stays_with_it() {
        let form = parse(
            r#"<form><booldeck><card name="apply"><p>Apply this fix?</p><pre class="mermaid">flowchart LR
  a --> b</pre><p>This removes backward compatibility.</p></card></booldeck></form>"#,
        )
        .unwrap();
        assert_eq!(
            rows(&form)[0].2,
            "Apply this fix?\n\nThis removes backward compatibility."
        );
    }
}
