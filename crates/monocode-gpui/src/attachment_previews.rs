//! What both composers show for their attached files: thumbnails, folder icons
//! and a notice when some will be sent as paths.
use crate::transcript::attachments::{Origin, Photo};
use gpui::{App, AppContext, Context, Entity, Task};
use monocode_core::composer::{AttachmentOverview, attachment_overview, image_mime};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

/// A dropped batch has no size limit, so only this many chips are laid out.
pub(crate) const MAX_CHIPS: usize = 40;

#[derive(Default)]
pub(crate) struct Previews {
    /// Describes exactly `overview.paths`, or is still being worked out for
    /// them while `task` is set. Sending, removing a file and recalling a
    /// message all change the list, so none can leave a stale notice.
    overview: AttachmentOverview,
    task: Option<Task<()>>,
    photos: HashMap<PathBuf, Entity<Photo>>,
}

impl Previews {
    /// Call while rendering. `access` finds this value again once the files
    /// have been read in the background.
    pub(crate) fn sync<T: 'static>(
        &mut self,
        paths: &[PathBuf],
        access: fn(&mut T) -> &mut Self,
        cx: &mut Context<T>,
    ) {
        if self.overview.paths != paths {
            self.overview = AttachmentOverview {
                paths: paths.to_vec(),
                ..Default::default()
            };
            self.task = (!paths.is_empty()).then(|| {
                let paths = paths.to_vec();
                let work = cx
                    .background_executor()
                    .spawn(async move { attachment_overview(paths) });
                cx.spawn(async move |this, cx| {
                    let overview = work.await;
                    let _ = this.update(cx, |this, cx| {
                        let previews = access(this);
                        previews.overview = overview;
                        previews.task = None;
                        cx.notify();
                    });
                })
            });
        }
        // Removed chips release their thumbnail sprites with the entity.
        if self.task.is_some() {
            self.photos.retain(|path, _| paths.contains(path));
        } else {
            self.load_photos(cx);
        }
    }

    /// Only embedded images are decoded, so thumbnails share their 20 MB limit.
    fn load_photos(&mut self, cx: &mut App) {
        let images = &self.overview.images;
        self.photos.retain(|path, _| images.contains(path));
        for path in images {
            if let Some(mime) = image_mime(path)
                && !self.photos.contains_key(path)
            {
                let origin = Origin::Path(path.clone());
                let photo = cx.new(|cx| Photo::new(origin, mime.into(), cx));
                self.photos.insert(path.clone(), photo);
            }
        }
    }

    pub(crate) fn photo(&self, path: &Path) -> Option<Entity<Photo>> {
        self.photos.get(path).cloned()
    }

    /// Whether to show an image tile. Until the files are read, every image
    /// holds a tile's place.
    pub(crate) fn is_image(&self, path: &Path) -> bool {
        image_mime(path).is_some() && (self.task.is_some() || self.overview.images.contains(path))
    }

    pub(crate) fn is_folder(&self, path: &Path) -> bool {
        self.overview.folders.contains(path)
    }

    pub(crate) fn notice(&self) -> Option<String> {
        self.overview.notice.clone()
    }
}
