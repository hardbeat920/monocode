use gpui::{
    AppContext as _, Context, Entity, InteractiveElement, IntoElement, ParentElement, Render,
    StyleRefinement, Styled, TestAppContext, Window, deferred, div, px,
};
use std::cell::Cell;
use std::rc::Rc;

struct ChildView {
    renders: Rc<Cell<usize>>,
}

impl Render for ChildView {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        self.renders.set(self.renders.get() + 1);
        div().size(px(14.))
    }
}

struct ParentView {
    child: Entity<ChildView>,
    defer_child: bool,
    renders: Rc<Cell<usize>>,
}

impl Render for ParentView {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        self.renders.set(self.renders.get() + 1);
        let child = div().id("child-wrap").child(
            self.child
                .clone()
                .cached(StyleRefinement::default().size(px(14.))),
        );
        if self.defer_child {
            div().size(px(40.)).child(deferred(child).with_priority(1))
        } else {
            div().size(px(40.)).child(child)
        }
    }
}

struct SiblingView {
    extra_deferred: usize,
    extra_text_lines: usize,
}

impl Render for SiblingView {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        let mut root = div().h(px(200.)).flex().flex_col();
        for i in 0..self.extra_deferred {
            root = root.child(deferred(div().id(("sibling-deferred", i))).with_priority(0));
        }
        for i in 0..self.extra_text_lines {
            root = root.child(div().child(format!("Sibling line {i}")));
        }
        root
    }
}

struct RootView {
    parent: Entity<ParentView>,
    sibling: Entity<SiblingView>,
    cache_parent: bool,
    sibling_first: bool,
}

impl Render for RootView {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        let parent_el = if self.cache_parent {
            self.parent
                .clone()
                .cached(StyleRefinement::default().size(px(40.)))
                .into_any_element()
        } else {
            self.parent.clone().into_any_element()
        };
        let sibling_el = self.sibling.clone().into_any_element();
        if self.sibling_first {
            div()
                .size(px(400.))
                .flex()
                .flex_col()
                .child(sibling_el)
                .child(parent_el)
        } else {
            div()
                .size(px(400.))
                .flex()
                .flex_col()
                .child(parent_el)
                .child(sibling_el)
        }
    }
}

#[gpui::test]
fn deferred_cached_child_after_reused_parent_and_shrunk_deferred_draws(cx: &mut TestAppContext) {
    let parent_renders = Rc::new(Cell::new(0));
    let child_renders = Rc::new(Cell::new(0));
    let child = cx.new(|_| ChildView {
        renders: child_renders.clone(),
    });
    let parent = cx.new(|_| ParentView {
        child: child.clone(),
        defer_child: true,
        renders: parent_renders.clone(),
    });
    let sibling = cx.new(|_| SiblingView {
        extra_deferred: 4,
        extra_text_lines: 0,
    });
    // Frame 1 (drawn by add_window): parent renders; child prepaints inside deferred draw after 4 sibling deferred draws.
    let _window = cx.add_window(|_, _| RootView {
        parent: parent.clone(),
        sibling: sibling.clone(),
        cache_parent: true,
        sibling_first: false,
    });
    assert_eq!(parent_renders.get(), 1);
    assert_eq!(child_renders.get(), 1);

    // Frame 2: sibling drops its deferred draws while parent is NOT dirty (reused).
    sibling.update(cx, |s, cx| {
        s.extra_deferred = 0;
        cx.notify();
    });
    assert_eq!(parent_renders.get(), 1);
    assert_eq!(child_renders.get(), 1);

    // Frame 3: parent re-renders and re-emits the deferred cached child at the same bounds.
    parent.update(cx, |_, cx| cx.notify());
    assert_eq!(parent_renders.get(), 2);
    assert_eq!(child_renders.get(), 2);
}

#[gpui::test]
fn deferred_cached_child_after_reused_parent_and_shrunk_line_layouts(cx: &mut TestAppContext) {
    let parent_renders = Rc::new(Cell::new(0));
    let child_renders = Rc::new(Cell::new(0));
    let child = cx.new(|_| ChildView {
        renders: child_renders.clone(),
    });
    let parent = cx.new(|_| ParentView {
        child: child.clone(),
        defer_child: true,
        renders: parent_renders.clone(),
    });
    let sibling = cx.new(|_| SiblingView {
        extra_deferred: 0,
        extra_text_lines: 12,
    });
    // Frame 1: sibling lays out 12 text lines before deferred child prepaints.
    let _window = cx.add_window(|_, _| RootView {
        parent: parent.clone(),
        sibling: sibling.clone(),
        cache_parent: true,
        sibling_first: false,
    });
    assert_eq!(parent_renders.get(), 1);
    assert_eq!(child_renders.get(), 1);

    // Frame 2: sibling drops all text lines while parent is reused.
    sibling.update(cx, |s, cx| {
        s.extra_text_lines = 0;
        cx.notify();
    });
    assert_eq!(parent_renders.get(), 1);
    assert_eq!(child_renders.get(), 1);

    // Frame 3: parent re-renders and re-emits the deferred cached child at the same bounds.
    parent.update(cx, |_, cx| cx.notify());
    assert_eq!(parent_renders.get(), 2);
    assert_eq!(child_renders.get(), 2);
}

#[gpui::test]
fn uncaching_reused_parent_with_cached_child_after_sibling_shrink(cx: &mut TestAppContext) {
    let parent_renders = Rc::new(Cell::new(0));
    let child_renders = Rc::new(Cell::new(0));
    let child = cx.new(|_| ChildView {
        renders: child_renders.clone(),
    });
    let parent = cx.new(|_| ParentView {
        child: child.clone(),
        defer_child: false,
        renders: parent_renders.clone(),
    });
    let sibling = cx.new(|_| SiblingView {
        extra_deferred: 4,
        extra_text_lines: 10,
    });
    // Frame 1: sibling prepaints before cached parent + cached child.
    let window = cx.add_window(|_, _| RootView {
        parent: parent.clone(),
        sibling: sibling.clone(),
        cache_parent: true,
        sibling_first: true,
    });
    assert_eq!(parent_renders.get(), 1);
    assert_eq!(child_renders.get(), 1);

    // Frame 2: sibling shrinks while parent stays reused (carrying child's Frame-1 state).
    sibling.update(cx, |s, cx| {
        s.extra_deferred = 0;
        s.extra_text_lines = 0;
        cx.notify();
    });
    assert_eq!(parent_renders.get(), 1);

    // Frame 3: parent is rendered uncached while child remains cached at the same bounds.
    window
        .update(cx, |root, _, cx| {
            root.cache_parent = false;
            cx.notify();
        })
        .unwrap();
    assert_eq!(parent_renders.get(), 2);
    assert_eq!(child_renders.get(), 2);
}

#[gpui::test]
fn cached_view_reuses_normally_across_consecutive_frames(cx: &mut TestAppContext) {
    let parent_renders = Rc::new(Cell::new(0));
    let child_renders = Rc::new(Cell::new(0));
    let child = cx.new(|_| ChildView {
        renders: child_renders.clone(),
    });
    let parent = cx.new(|_| ParentView {
        child: child.clone(),
        defer_child: true,
        renders: parent_renders.clone(),
    });
    let sibling = cx.new(|_| SiblingView {
        extra_deferred: 0,
        extra_text_lines: 2,
    });
    // Frame 1: initial render.
    let _window = cx.add_window(|_, _| RootView {
        parent: parent.clone(),
        sibling: sibling.clone(),
        cache_parent: true,
        sibling_first: false,
    });
    assert_eq!(parent_renders.get(), 1);
    assert_eq!(child_renders.get(), 1);

    // Frame 2: parent is dirty, and child's state IS from Frame 1 (rendered_frame),
    // so the deferred cached child can safely reuse its Frame-1 prepaint/paint ranges.
    parent.update(cx, |_, cx| cx.notify());
    assert_eq!(parent_renders.get(), 2);
    assert_eq!(child_renders.get(), 1);

    // Frame 3: sibling changes while parent is not dirty -> parent reuses cleanly.
    sibling.update(cx, |s, cx| {
        s.extra_text_lines = 4;
        cx.notify();
    });
    assert_eq!(parent_renders.get(), 2);
    assert_eq!(child_renders.get(), 1);

    // Frame 4: sibling changes again -> parent continues reusing across multiple frames.
    sibling.update(cx, |s, cx| {
        s.extra_text_lines = 1;
        cx.notify();
    });
    assert_eq!(parent_renders.get(), 2);
    assert_eq!(child_renders.get(), 1);
}
