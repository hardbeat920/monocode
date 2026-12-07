//! Select the rendered text, retaining byte anchors instead of shaped history.
use super::*;
use gpui::{
    AnyElement, App, Element, ElementId, GlobalElementId, InspectorElementId, LayoutId,
    MouseButton, Point, TextLayout, WeakEntity,
};
use std::{cell::RefCell, ops::Range, rc::Rc};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Position {
    row: (usize, usize),
    byte: usize,
}
#[derive(Clone, Copy)]
enum Granularity {
    Character,
    Word,
    Paragraph,
}
struct Drag {
    origin: Point<Pixels>,
    anchor: Range<Position>,
    granularity: Granularity,
    moved: bool,
}
#[derive(Default)]
struct State {
    anchor: Option<Position>,
    head: Option<Position>,
    response: usize,
    quote: bool,
    drag: Option<Drag>,
    menu: Option<Menu>,
    hover: Option<Hover>,
    layouts: HashMap<((usize, usize), usize, usize), Fragment>,
}
struct Menu {
    position: Point<Pixels>,
    copied: Option<Instant>,
}
/// The inline code span under the pointer. Its menu acts on the span's text
/// and never touches the selection.
struct Hover {
    span: ((usize, usize), usize, usize),
    text: SharedString,
    response: usize,
    quote: bool,
    menu: Menu,
    over_span: bool,
    over_menu: bool,
}
struct Fragment {
    row: (usize, usize),
    response: usize,
    offset: usize,
    text: SharedString,
    row_text: SharedString,
    layout: TextLayout,
}
#[derive(Clone, Default)]
pub(super) struct Selection(Rc<RefCell<State>>);
#[derive(Clone)]
pub(crate) struct TextSelection {
    state: Selection,
    view: WeakEntity<TranscriptView>,
    row: (usize, usize),
    response: usize,
    offset: usize,
    quote: bool,
    row_text: Option<SharedString>,
    cursor: gpui::CursorStyle,
}
impl State {
    fn shown_menu(&mut self) -> Option<&mut Menu> {
        self.hover
            .as_mut()
            .map(|hover| &mut hover.menu)
            .or(self.menu.as_mut())
    }
}
impl Selection {
    pub(super) fn hide_menu(&self) {
        let mut state = self.0.borrow_mut();
        state.menu = None;
        state.drag = None;
    }
    pub(super) fn clear_if_not_dragging(&self) {
        let dragging = self.0.borrow().drag.is_some();
        if !dragging {
            self.clear();
        }
    }
    pub(super) fn active(&self) -> bool {
        let state = self.0.borrow();
        state.drag.is_some()
            || state.menu.is_some()
            || state.hover.is_some()
            || state.anchor != state.head
    }
    pub(super) fn clear(&self) {
        let mut state = self.0.borrow_mut();
        state.anchor = None;
        state.head = None;
        state.drag = None;
        state.menu = None;
        state.hover = None;
        state.layouts.clear();
    }
    pub(super) fn begin_frame(&self) {
        self.0.borrow_mut().layouts.clear();
    }
    fn range(
        &self,
        row: (usize, usize),
        response: usize,
        offset: usize,
        len: usize,
    ) -> Range<usize> {
        let s = self.0.borrow();
        let (Some(a), Some(b)) = (s.anchor, s.head) else {
            return 0..0;
        };
        if response != s.response {
            return 0..0;
        }
        let (a, b) = if a <= b { (a, b) } else { (b, a) };
        if row < a.row || row > b.row {
            return 0..0;
        }
        let start = if row == a.row {
            a.byte.saturating_sub(offset).min(len)
        } else {
            0
        };
        let end = if row == b.row {
            b.byte.saturating_sub(offset).min(len)
        } else {
            len
        };
        start.min(end)..end
    }
}
const MENU_DELAY: std::time::Duration = std::time::Duration::from_millis(300);
const COPIED_FEEDBACK: std::time::Duration = std::time::Duration::from_millis(1500);
const HOVER_LEAVE_GRACE: std::time::Duration = std::time::Duration::from_millis(200);
/// The top centre of the selection's first line, as React anchors to the
/// range's first client rect rather than the pointer.
fn menu_anchor(state: &State) -> Option<Point<Pixels>> {
    let (a, b) = (state.anchor?, state.head?);
    let (start, end) = if a < b { (a, b) } else { (b, a) };
    let fragment = state.layouts.values().find(|f| {
        f.response == state.response
            && f.row == start.row
            && f.offset <= start.byte
            && start.byte < f.offset + f.text.len()
    })?;
    let top = fragment
        .layout
        .position_for_index(start.byte - fragment.offset)?;
    let right = (end.row == start.row && end.byte <= fragment.offset + fragment.text.len())
        .then(|| {
            fragment
                .layout
                .position_for_index(end.byte - fragment.offset)
        })
        .flatten()
        .filter(|p| p.y == top.y)
        .map_or(fragment.layout.bounds().right(), |p| p.x);
    Some(gpui::point((top.x + right) / 2., top.y))
}
fn snap(text: &str, byte: usize) -> usize {
    if byte >= text.len() {
        return text.len();
    }
    text.grapheme_indices(true)
        .map(|(ix, _)| ix)
        .take_while(|ix| *ix <= byte)
        .last()
        .unwrap_or(0)
}
fn word(text: &str, byte: usize) -> Range<usize> {
    let at = if byte >= text.len() {
        text.grapheme_indices(true)
            .next_back()
            .map_or(0, |(ix, _)| ix)
    } else {
        snap(text, byte)
    };
    text.split_word_bound_indices()
        .find(|(ix, s)| *ix <= at && at < *ix + s.len())
        .map(|(ix, s)| ix..ix + s.len())
        .unwrap_or(at..at)
}
fn unit(text: &str, byte: usize, granularity: Granularity) -> Range<usize> {
    let byte = snap(text, byte);
    match granularity {
        Granularity::Character => byte..byte,
        Granularity::Word => word(text, byte),
        Granularity::Paragraph => {
            let start = text[..byte].rfind(['\n', '\t']).map_or(0, |ix| ix + 1);
            let end = text[byte..]
                .find(['\n', '\t'])
                .map_or(text.len(), |ix| byte + ix);
            start..end
        }
    }
}
impl TextSelection {
    pub(crate) fn with_text(mut self, text: SharedString) -> Self {
        self.row_text = Some(text);
        self
    }
    pub(crate) fn with_cursor(mut self, cursor: gpui::CursorStyle) -> Self {
        self.cursor = cursor;
        self
    }
    pub(crate) fn offset(&self, offset: usize) -> Self {
        let mut next = self.clone();
        next.offset += offset;
        next
    }
    pub(crate) fn hover_span(
        &self,
        text: SharedString,
        hovered: bool,
        window: &Window,
        cx: &mut App,
    ) {
        let span = (self.row, self.response, self.offset);
        let mut state = self.state.0.borrow_mut();
        if !hovered {
            if let Some(hover) = state.hover.as_mut().filter(|hover| hover.span == span) {
                hover.over_span = false;
                drop(state);
                let _ = self
                    .view
                    .update(cx, |view, cx| view.end_hover_after_grace(cx));
            }
            return;
        }
        if state.drag.is_some() || state.anchor != state.head {
            return;
        }
        if let Some(hover) = state.hover.as_mut().filter(|hover| hover.span == span) {
            hover.over_span = true;
            return;
        }
        let position = state.layouts.get(&span).map_or_else(
            || window.mouse_position(),
            |fragment| {
                let bounds = fragment.layout.bounds();
                gpui::point(bounds.center().x, bounds.top())
            },
        );
        state.hover = Some(Hover {
            span,
            text,
            response: self.response,
            quote: self.quote,
            menu: Menu {
                position,
                copied: None,
            },
            over_span: true,
            over_menu: false,
        });
        drop(state);
        let _ = self.view.update(cx, |_, cx| cx.notify());
    }
    pub(crate) fn has_selection(&self) -> bool {
        let state = self.state.0.borrow();
        state.anchor != state.head || state.drag.as_ref().is_some_and(|drag| drag.moved)
    }
    pub(crate) fn wrap(
        &self,
        text: SharedString,
        layout: TextLayout,
        child: AnyElement,
    ) -> AnyElement {
        let selection = self.clone();
        let click_layout = layout.clone();
        let click_text = text.clone();
        let row_text = self.row_text.clone().unwrap_or_else(|| text.clone());
        div()
            .relative()
            .cursor(self.cursor)
            .on_mouse_down(MouseButton::Left, move |event, window, cx| {
                let byte = click_layout
                    .index_for_position(event.position)
                    .unwrap_or_else(|ix| ix);
                let byte = snap(&click_text, byte);
                let granularity = if event.click_count >= 3 {
                    Granularity::Paragraph
                } else if event.click_count == 2 {
                    Granularity::Word
                } else {
                    Granularity::Character
                };
                let range = unit(&row_text, selection.offset + byte, granularity);
                let _ = selection.view.update(cx, |view, cx| {
                    let mut state = selection.state.0.borrow_mut();
                    let start = Position {
                        row: selection.row,
                        byte: range.start,
                    };
                    let end = Position {
                        row: selection.row,
                        byte: range.end,
                    };
                    let extend = event.modifiers.shift
                        && state.anchor.is_some()
                        && state.response == selection.response;
                    let anchor = if extend {
                        let anchor = state.anchor.unwrap();
                        anchor..anchor
                    } else {
                        start..end
                    };
                    state.anchor = Some(anchor.start);
                    state.head = Some(if start < anchor.start { start } else { end });
                    state.response = selection.response;
                    state.quote = selection.quote;
                    state.drag = Some(Drag {
                        origin: event.position,
                        anchor,
                        granularity,
                        moved: false,
                    });
                    state.menu = None;
                    state.hover = None;
                    drop(state);
                    if let Some(focus) = &view.selection_focus {
                        window.focus(focus, cx)
                    }
                    cx.notify();
                });
            })
            .child(SelectedText {
                context: self.clone(),
                text,
                layout,
                child,
            })
            .into_any_element()
    }
}
struct SelectedText {
    context: TextSelection,
    text: SharedString,
    layout: TextLayout,
    child: AnyElement,
}
impl IntoElement for SelectedText {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}
impl Element for SelectedText {
    type RequestLayoutState = ();
    type PrepaintState = ();
    fn id(&self) -> Option<ElementId> {
        None
    }
    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }
    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        (self.child.request_layout(window, cx), ())
    }
    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.child.prepaint(window, cx);
        self.context.state.0.borrow_mut().layouts.insert(
            (self.context.row, self.context.response, self.context.offset),
            Fragment {
                row: self.context.row,
                response: self.context.response,
                offset: self.context.offset,
                text: self.text.clone(),
                row_text: self
                    .context
                    .row_text
                    .clone()
                    .unwrap_or_else(|| self.text.clone()),
                layout: self.layout.clone(),
            },
        );
    }
    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let selected = self.context.state.range(
            self.context.row,
            self.context.response,
            self.context.offset,
            self.text.len(),
        );
        if !selected.is_empty() {
            let bounds = self.layout.bounds();
            let height = self.layout.line_height();
            if let (Some(a), Some(b)) = (
                self.layout.position_for_index(selected.start),
                self.layout.position_for_index(selected.end),
            ) {
                let mut y = a.y;
                while y <= b.y {
                    let left = if y == a.y { a.x } else { bounds.left() };
                    let right = if y == b.y { b.x } else { bounds.right() };
                    if right > left {
                        window.paint_quad(gpui::fill(
                            Bounds::new(gpui::point(left, y), size(right - left, height)),
                            crate::theme::text_selection(),
                        ))
                    }
                    y += height;
                }
            }
        }
        self.child.paint(window, cx);
    }
}
impl TranscriptView {
    fn end_hover_after_grace(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(HOVER_LEAVE_GRACE).await;
            let _ = this.update(cx, |this, cx| {
                let pointer_left = this
                    .selection
                    .0
                    .borrow()
                    .hover
                    .as_ref()
                    .is_some_and(|hover| !hover.over_span && !hover.over_menu);
                if pointer_left {
                    this.selection.0.borrow_mut().hover = None;
                    cx.notify()
                }
            });
        })
        .detach();
    }
    pub(super) fn selection_turn(&self) -> Option<usize> {
        let state = self.selection.0.borrow();
        let response = match &state.hover {
            Some(hover) => hover.response,
            None => state.menu.as_ref().map(|_| state.response)?,
        };
        self.messages
            .iter()
            .find(|m| m.start == response)
            .map(|m| m.turn)
    }
    /// The selection context for one rendered row of `response`. Documents
    /// select and copy like chat, but "Add to chat/notes" are conversation
    /// actions, so `quote` is dropped there and their menu offers Copy alone.
    pub(super) fn text_selection(
        &self,
        row: (usize, usize),
        response: usize,
        quote: bool,
        cx: &Context<Self>,
    ) -> Option<TextSelection> {
        Some(TextSelection {
            state: self.selection.clone(),
            view: cx.weak_entity(),
            row,
            response,
            offset: 0,
            quote: quote && !self.document,
            row_text: None,
            cursor: gpui::CursorStyle::IBeam,
        })
    }
    pub(super) fn move_selection(
        &mut self,
        event: &gpui::MouseMoveEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let mut state = self.selection.0.borrow_mut();
        let Some(drag) = state.drag.as_mut() else {
            return;
        };
        if event.pressed_button != Some(MouseButton::Left) {
            state.drag = None;
            return;
        }
        if !drag.moved {
            let delta = event.position - drag.origin;
            if delta.x.abs().max(delta.y.abs()) < px(3.) {
                return;
            }
            drag.moved = true;
        }
        let anchor = drag.anchor.clone();
        let granularity = drag.granularity;
        let response = state.response;
        let hit = state
            .layouts
            .values()
            .filter(|f| f.response == response)
            .min_by(|a, b| {
                let distance = |f: &Fragment| {
                    let bounds = f.layout.bounds();
                    let dx = (bounds.left() - event.position.x)
                        .max(px(0.))
                        .max(event.position.x - bounds.right());
                    let dy = (bounds.top() - event.position.y)
                        .max(px(0.))
                        .max(event.position.y - bounds.bottom());
                    f32::from(dy) * 10000. + f32::from(dx)
                };
                distance(a).total_cmp(&distance(b))
            });
        if let Some(fragment) = hit {
            let byte = fragment
                .layout
                .index_for_position(event.position)
                .unwrap_or_else(|ix| ix);
            let range = unit(&fragment.row_text, fragment.offset + byte, granularity);
            let start = Position {
                row: fragment.row,
                byte: range.start,
            };
            let end = Position {
                row: fragment.row,
                byte: range.end,
            };
            let (anchor, head) = if start < anchor.start {
                (anchor.end, start)
            } else {
                (anchor.start, end)
            };
            if state.anchor != Some(anchor) || state.head != Some(head) {
                state.anchor = Some(anchor);
                state.head = Some(head);
                drop(state);
                cx.notify()
            }
        }
    }
    pub(super) fn finish_selection(
        &mut self,
        event: &gpui::MouseUpEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let mut state = self.selection.0.borrow_mut();
        if state.drag.take().is_none() {
            return;
        }
        state.menu = None;
        let (anchor, head) = (state.anchor, state.head);
        drop(state);
        cx.notify();
        if anchor == head {
            return;
        }
        // Wait out a quick select-and-go before offering the menu, and drop
        // it if the selection moved on in the meantime.
        let fallback = event.position;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(MENU_DELAY).await;
            let _ = this.update(cx, |this, cx| {
                let mut state = this.selection.0.borrow_mut();
                if state.drag.is_some() || state.anchor != anchor || state.head != head {
                    return;
                }
                state.menu = Some(Menu {
                    position: menu_anchor(&state).unwrap_or(fallback),
                    copied: None,
                });
                drop(state);
                cx.notify();
            });
        })
        .detach();
    }
    pub(super) fn selected_text(&self) -> Option<String> {
        let state = self.selection.0.borrow();
        let (a, b) = (state.anchor?, state.head?);
        if a == b {
            return None;
        }
        let (a, b) = if a < b { (a, b) } else { (b, a) };
        let mut parts = Vec::new();
        for row in self.rows.iter().filter(|row| {
            row.key >= a.row
                && row.key <= b.row
                && self.messages[row.message].start == state.response
        }) {
            let text = match &row.body {
                Body::Markdown(md) => crate::markdown::selection_text(md),
                Body::Plain(text) => text.to_string(),
                Body::Interjection(note) => note.text.clone(),
                _ => continue,
            };
            let start = if row.key == a.row {
                snap(&text, a.byte)
            } else {
                0
            };
            let end = if row.key == b.row {
                snap(&text, b.byte)
            } else {
                text.len()
            };
            if start <= end {
                parts.push(text[start..end].to_owned())
            }
        }
        let text = parts.join("\n").trim().to_owned();
        (!text.is_empty()).then_some(text)
    }
    pub(super) fn copy_selection(
        &mut self,
        _: &crate::input::Copy,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(text) = self.selected_text() {
            cx.write_to_clipboard(ClipboardItem::new_string(text));
            cx.stop_propagation()
        }
    }
    pub(super) fn selection_menu(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let state = self.selection.0.borrow();
        let hover = state.hover.as_ref();
        let menu = hover.map(|hover| &hover.menu).or(state.menu.as_ref())?;
        let position = menu.position;
        let copied = menu.copied.is_some();
        let quote = hover.map_or(state.quote, |hover| hover.quote);
        let response = hover.map_or(state.response, |hover| hover.response);
        let hovered_text = hover.map(|hover| hover.text.to_string());
        drop(state);
        let text = match hovered_text {
            Some(text) => text,
            None => self.selected_text()?,
        };
        let copy = text.clone();
        let note = text.clone();
        let turn = self
            .messages
            .iter()
            .find(|m| m.start == response)
            .map_or(response, |m| m.turn);
        let button = |id: &'static str, label: &'static str, glyph: &'static str| {
            div()
                .id(id)
                .role(Role::Button)
                .aria_label(label)
                .flex()
                .items_center()
                .gap_2()
                .h(px(32.))
                .px_2p5()
                .rounded(px(8.))
                .text_size(px(13.))
                .hover(|s| s.bg(content(0.05)))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .child(icon(glyph, 14.))
                .child(label)
        };
        let panel = div()
            .id("transcript-selection-actions")
            .role(Role::Toolbar)
            .aria_label("Selected text actions")
            .p_1()
            .min_w(px(144.))
            .flex()
            .flex_col()
            .gap(px(2.))
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                let hovering_span = {
                    let mut state = this.selection.0.borrow_mut();
                    state
                        .hover
                        .as_mut()
                        .map(|hover| hover.over_menu = *hovered)
                        .is_some()
                };
                if hovering_span && !*hovered {
                    this.end_hover_after_grace(cx)
                }
            }))
            .child(
                button(
                    "selection-copy",
                    if copied { "Copied" } else { "Copy" },
                    if copied { "check" } else { "copy" },
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.write_to_clipboard(ClipboardItem::new_string(copy.clone()));
                    let born = Instant::now();
                    if let Some(menu) = this.selection.0.borrow_mut().shown_menu() {
                        menu.copied = Some(born)
                    }
                    cx.notify();
                    cx.spawn(async move |this, cx| {
                        cx.background_executor().timer(COPIED_FEEDBACK).await;
                        let _ = this.update(cx, |this, cx| {
                            let mut state = this.selection.0.borrow_mut();
                            if let Some(menu) =
                                state.shown_menu().filter(|menu| menu.copied == Some(born))
                            {
                                menu.copied = None;
                                drop(state);
                                cx.notify()
                            }
                        });
                    })
                    .detach();
                })),
            )
            .when(quote, |d| {
                d.child(
                    button("selection-chat", "Add to chat", "comment-add").on_click(cx.listener(
                        move |this, _, window, cx| {
                            if this.mono {
                                cx.emit(MonoResponseAction::Quote {
                                    text: text.clone(),
                                    window: window.window_handle(),
                                })
                            } else {
                                cx.emit(ResponseRequest::QuoteSelection { text: text.clone() })
                            }
                            this.selection.clear();
                            cx.notify();
                        },
                    )),
                )
            })
            .when(quote, |d| {
                d.child(
                    button("selection-note", "Add to notes", "response-note").on_click(
                        cx.listener(move |this, _, _, cx| {
                            if this.note_pending.insert(turn) {
                                cx.emit(ResponseRequest::SaveNote {
                                    turn,
                                    text: note.clone(),
                                    selection: true,
                                });
                                cx.notify()
                            }
                        }),
                    ),
                )
            })
            .when_some(
                self.note_feedback
                    .get(&turn)
                    .and_then(|result| result.as_ref().err()),
                |d, error| {
                    d.child(
                        div()
                            .id("selection-note-error")
                            .role(Role::Alert)
                            .max_w(px(280.))
                            .px_2p5()
                            .py_1()
                            .text_size(px(11.))
                            .text_color(rgb(0xf87171))
                            .child(format!("Could not save note: {error}")),
                    )
                },
            );
        let weak = cx.weak_entity();
        Some(
            popover("transcript-selection", Anchor::Point(position))
                .allow_outside_press()
                .side(Side::Top)
                .align(crate::popover::Align::Center)
                .child(panel)
                .on_dismiss(move |_, cx| {
                    let _ = weak.update(cx, |this, cx| {
                        let mut state = this.selection.0.borrow_mut();
                        state.menu = None;
                        state.hover = None;
                        drop(state);
                        cx.notify()
                    });
                })
                .into_any_element(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::TestAppContext;
    #[gpui::test]
    fn rendered_selection_crosses_markdown_and_code_without_chrome_or_other_responses(
        cx: &mut TestAppContext,
    ) {
        let view = cx.new(|_| TranscriptView::new());
        view.update(cx,|view,cx|{
            view.patch(0,vec![Row{role:"assistant".into(),text:"Hello **café**.\n\n```rs\nlet x = 1;\n```\n\nTail".into(),first:true,sent_at:None},Row{role:"user".into(),text:"Next".into(),first:true,sent_at:None},Row{role:"assistant".into(),text:"Other response".into(),first:true,sent_at:None}],cx);
            let first=view.rows.iter().find(|row|matches!(&row.body,Body::Markdown(md) if crate::markdown::selection_text(md)=="Hello café.")).unwrap().key;
            let code=view.rows.iter().find(|row|matches!(&row.body,Body::Markdown(md) if matches!(md.part,Part::Code{..}))).unwrap().key;
            {let mut selection=view.selection.0.borrow_mut();selection.response=0;selection.quote=true;selection.anchor=Some(Position{row:first,byte:6});selection.head=Some(Position{row:code,byte:10});}
            assert_eq!(view.selected_text().as_deref(),Some("café.\nlet x = 1;"));
            {let mut selection=view.selection.0.borrow_mut();let anchor=selection.anchor;selection.anchor=selection.head;selection.head=anchor;}
            assert_eq!(view.selected_text().as_deref(),Some("café.\nlet x = 1;"));
            view.selection.clear();assert!(view.selected_text().is_none());
        });
    }
    #[test]
    fn selection_ranges_are_direction_independent_and_response_scoped() {
        let selection = Selection::default();
        {
            let mut state = selection.0.borrow_mut();
            state.response = 5;
            state.anchor = Some(Position {
                row: (5, 2),
                byte: 8,
            });
            state.head = Some(Position {
                row: (5, 0),
                byte: 3,
            });
        }
        assert_eq!(selection.range((5, 0), 5, 0, 10), 3..10);
        assert_eq!(selection.range((5, 1), 5, 0, 20), 0..20);
        assert_eq!(selection.range((5, 2), 5, 4, 20), 0..4);
        assert_eq!(selection.range((5, 1), 6, 0, 20), 0..0);
    }
    #[test]
    fn unicode_anchors_do_not_split_composed_graphemes() {
        assert_eq!(snap("e\u{301}🙂", 2), 0);
        assert_eq!(snap("e\u{301}🙂", 4), 3);
        assert_eq!(word("hello café", 7), 6..11);
    }
    #[gpui::test]
    fn documents_are_selectable_and_copy_without_chat_actions(cx: &mut TestAppContext) {
        let view =
            cx.new(|cx| TranscriptView::document("# QA note\n\nSelect **this** text.".into(), cx));
        view.update(cx, |view, cx| {
            let row = view
                .rows
                .iter()
                .find(|row| matches!(&row.body, Body::Markdown(md) if crate::markdown::selection_text(md) == "Select this text."))
                .unwrap();
            let (key, response) = (row.key, view.messages[row.message].start);
            let selection = view.text_selection(key, response, true, cx).expect("documents select");
            assert!(!selection.quote, "documents offer Copy alone");
            {
                let mut state = view.selection.0.borrow_mut();
                state.response = response;
                state.anchor = Some(Position { row: key, byte: 7 });
                state.head = Some(Position { row: key, byte: 11 });
                state.menu = Some(Menu {
                    position: gpui::point(px(10.), px(10.)),
                    copied: None,
                });
            }
            assert_eq!(view.selected_text().as_deref(), Some("this"));
            assert!(view.selection_menu(cx).is_some());
        });
    }
    #[gpui::test]
    fn hovered_code_span_menu_follows_the_pointer_and_yields_to_a_selection(
        cx: &mut TestAppContext,
    ) {
        let window =
            cx.add_window(|_, cx| TranscriptView::document("Run `cargo test` now.".into(), cx));
        let (span, row) = window
            .update(cx, |view, _, cx| {
                let row = view
                    .rows
                    .iter()
                    .find(|row| matches!(&row.body, Body::Markdown(md) if crate::markdown::selection_text(md) == "Run cargo test now."))
                    .unwrap();
                let response = view.messages[row.message].start;
                let span = view.text_selection(row.key, response, true, cx).unwrap().offset(4);
                (span, row.key)
            })
            .unwrap();
        fn hover(
            span: &TextSelection,
            hovered: bool,
            window: gpui::WindowHandle<TranscriptView>,
            cx: &mut TestAppContext,
        ) {
            cx.update_window(window.into(), |_, window, cx| {
                span.hover_span("cargo test".into(), hovered, window, cx)
            })
            .unwrap();
        }
        fn leave_grace_passes(cx: &mut TestAppContext) {
            cx.executor().advance_clock(HOVER_LEAVE_GRACE);
            cx.run_until_parked();
        }
        fn menu_is_open(
            window: gpui::WindowHandle<TranscriptView>,
            cx: &mut TestAppContext,
        ) -> bool {
            window
                .update(cx, |view, _, cx| view.selection_menu(cx).is_some())
                .unwrap()
        }

        hover(&span, true, window, cx);
        assert!(menu_is_open(window, cx), "opens without a delay");
        window
            .update(cx, |view, _, _| assert!(view.selected_text().is_none()))
            .unwrap();

        hover(&span, false, window, cx);
        window
            .update(cx, |view, _, _| {
                view.selection
                    .0
                    .borrow_mut()
                    .hover
                    .as_mut()
                    .unwrap()
                    .over_menu = true
            })
            .unwrap();
        leave_grace_passes(cx);
        assert!(
            menu_is_open(window, cx),
            "stays while the pointer is on the menu"
        );

        window
            .update(cx, |view, _, cx| {
                view.selection
                    .0
                    .borrow_mut()
                    .hover
                    .as_mut()
                    .unwrap()
                    .over_menu = false;
                view.end_hover_after_grace(cx)
            })
            .unwrap();
        leave_grace_passes(cx);
        assert!(
            !menu_is_open(window, cx),
            "closes once the pointer left both"
        );

        window
            .update(cx, |view, _, _| {
                let mut state = view.selection.0.borrow_mut();
                state.response = span.response;
                state.anchor = Some(Position { row, byte: 0 });
                state.head = Some(Position { row, byte: 3 });
            })
            .unwrap();
        hover(&span, true, window, cx);
        assert!(!menu_is_open(window, cx), "a selection keeps its own menu");
        window
            .update(cx, |view, _, _| {
                assert_eq!(view.selected_text().as_deref(), Some("Run"))
            })
            .unwrap();
    }
}
