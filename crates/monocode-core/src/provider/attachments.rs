//! Translate the same planned local images into each transport's wire format.
//! Images over the embed budget are already path references in the prompt.
use super::*;
use crate::composer::{embedded_images, wire_image_data};
impl Request {
    pub(super) fn codex_input(&self) -> Value {
        // Codex reads and embeds the file itself, so the budget still applies.
        let mut blocks = vec![json!({"type":"text","text":self.prompt})];
        blocks.extend(
            embedded_images(&self.settings.attachments)
                .into_iter()
                .map(|(path, _)| json!({"type":"localImage","path":path})),
        );
        json!(blocks)
    }
    pub(super) fn claude_content(&self, prompt: &str) -> Result<Value, String> {
        let images = embedded_images(&self.settings.attachments);
        if images.is_empty() {
            return Ok(json!(prompt));
        }
        let mut blocks = vec![json!({"type":"text","text":prompt})];
        for (path, mime) in images {
            let (wire_mime, data) = wire_image_data(path, mime)?;
            blocks.push(json!({"type":"image","source":{"type":"base64","media_type":wire_mime,"data":data}}));
        }
        Ok(json!(blocks))
    }
    pub(super) fn acp_content(&self) -> Result<Value, String> {
        let mut blocks = vec![json!({"type":"text","text":self.prompt})];
        blocks.extend(self.image_blocks()?);
        Ok(json!(blocks))
    }
    pub(super) fn pi_images(&self) -> Result<Value, String> {
        Ok(json!(self.image_blocks()?))
    }
    fn image_blocks(&self) -> Result<Vec<Value>, String> {
        embedded_images(&self.settings.attachments)
            .into_iter()
            .map(|(path, mime)| {
                let (wire_mime, data) = wire_image_data(path, mime)?;
                Ok(json!({"type":"image","mimeType":wire_mime,"data":data}))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn images_use_native_transport_blocks_and_text_stays_text() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("image.png");
        std::fs::write(&path, [137, 80, 78, 71]).unwrap();
        let mut request = Request {
            kind: Kind::Codex,
            binary: "unused".into(),
            cwd: temp.path().into(),
            prompt: "Look at this".into(),
            provider_id: None,
            model: None,
            settings: Settings::default(),
        };
        assert_eq!(request.claude_content("hello").unwrap(), json!("hello"));
        request.settings.attachments.push(path.clone());
        assert_eq!(
            request.codex_input()[1],
            json!({"type":"localImage","path":path})
        );
        assert_eq!(
            request.claude_content("hello").unwrap()[1]["source"]["data"],
            "iVBORw=="
        );
        assert_eq!(request.acp_content().unwrap()[1]["mimeType"], "image/png");
        assert_eq!(request.pi_images().unwrap()[0]["type"], "image");
    }
    #[test]
    fn overflowed_images_never_reach_a_transport_or_fail_the_send() {
        let temp = tempfile::tempdir().unwrap();
        let limit = crate::composer::MAX_EMBED_BYTES;
        let sized = |name: &str, size| {
            let path = temp.path().join(name);
            std::fs::File::create(&path).unwrap().set_len(size).unwrap();
            path
        };
        let mut request = Request {
            kind: Kind::Claude,
            binary: "unused".into(),
            cwd: temp.path().into(),
            prompt: "Look".into(),
            provider_id: None,
            model: None,
            settings: Settings::default(),
        };
        request.settings.attachments = vec![sized("huge.png", limit + 1)];
        assert_eq!(request.claude_content("Look").unwrap(), json!("Look"));
        assert_eq!(request.codex_input().as_array().unwrap().len(), 1);
        assert_eq!(request.acp_content().unwrap().as_array().unwrap().len(), 1);
        assert_eq!(request.pi_images().unwrap(), json!([]));

        let small = sized("small.png", 3);
        let folder = temp.path().join("folder.png");
        std::fs::create_dir(&folder).unwrap();
        request
            .settings
            .attachments
            .extend([folder, small.clone(), sized("rest.png", limit - 2)]);
        assert_eq!(
            request.codex_input(),
            json!([{"type":"text","text":"Look"},{"type":"localImage","path":small}])
        );
        let claude = request.claude_content("Look").unwrap();
        assert_eq!(claude.as_array().unwrap().len(), 2);
        assert_eq!(claude[1]["source"]["data"], "AAAA");
        let acp = request.acp_content().unwrap();
        assert_eq!(acp.as_array().unwrap().len(), 2);
        assert_eq!(acp[1]["data"], "AAAA");
        assert_eq!(request.pi_images().unwrap().as_array().unwrap().len(), 1);

        request.settings.attachments = vec![sized("gone.png", 3)];
        std::fs::remove_file(&request.settings.attachments[0]).unwrap();
        assert!(request.claude_content("Look").is_err());
    }
    #[test]
    fn transports_emit_downscaled_jpeg_mime_for_large_opaque_png() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("screen.png");
        let mut img = image::RgbImage::new(1800, 1200);
        for (x, y, px) in img.enumerate_pixels_mut() {
            *px = image::Rgb([(x % 251) as u8, (y % 241) as u8, 90]);
        }
        img.save(&path).unwrap();
        let mut request = Request {
            kind: Kind::Claude,
            binary: "unused".into(),
            cwd: temp.path().into(),
            prompt: "Check".into(),
            provider_id: None,
            model: None,
            settings: Settings::default(),
        };
        request.settings.attachments.push(path);
        let claude = request.claude_content("Check").unwrap();
        assert_eq!(claude[1]["source"]["media_type"], "image/jpeg");
        let acp = request.acp_content().unwrap();
        assert_eq!(acp[1]["mimeType"], "image/jpeg");
        let pi = request.pi_images().unwrap();
        assert_eq!(pi[0]["mimeType"], "image/jpeg");
    }
}
