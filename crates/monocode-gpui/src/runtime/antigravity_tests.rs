use super::*;
use monocode_core::agent::TurnInfo;
use std::{
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "monocode-runtime-antigravity-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Starts on Flash like the real server, and logs what it is asked to change.
const SERVER: &str = r#"#!/usr/bin/env python3
import json, os, sys
values = {'model': 'gemini-3.8-flash', 'thinking_level': 'high'}
choices = {'model': ['gemini-3.8-flash', 'gemini-4-neon'], 'thinking_level': ['medium', 'high']}
def options():
    return [{'id': id, 'type': 'select', 'currentValue': value,
             'options': [{'value': choice} for choice in choices[id]]}
            for id, value in values.items()]
for line in sys.stdin:
    request = json.loads(line)
    method, params = request.get('method'), request.get('params', {})
    result = {}
    if method == 'session/new':
        result = {'sessionId': 's', 'configOptions': options(), 'models': {
            'currentModelId': values['model'] + '-' + values['thinking_level']}}
    elif method == 'session/set_config_option':
        with open(os.path.join(os.path.dirname(__file__), 'selected'), 'a') as log:
            log.write(params['configId'] + '=' + params['value'] + ' ')
        if os.path.exists(os.path.join(os.path.dirname(__file__), 'reject')):
            print(json.dumps({'id': request['id'], 'error': {'message': 'not available'}}), flush=True)
            continue
        values[params['configId']] = params['value']
        result = {'configOptions': options()}
    elif method == 'session/prompt':
        result = {'stopReason': 'end_turn'}
    print(json.dumps({'id': request['id'], 'result': result}), flush=True)
"#;

struct Turn {
    models: Vec<RunningModel>,
    status: String,
    selected: String,
    store: Database,
    session: i64,
}

fn turn(dir: &Path, model: Option<&str>, reject: bool) -> Turn {
    let binary = dir.join("mock-antigravity");
    std::fs::write(&binary, SERVER).unwrap();
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
    if reject {
        std::fs::write(dir.join("reject"), "").unwrap();
    }
    let store = Store::open_monocode(&dir.join("sessions.db")).unwrap();
    let summary = store.create("antigravity", dir.to_str().unwrap()).unwrap();
    let session = summary.id;
    let store = Arc::new(Mutex::new(store));
    let worker_store = store.clone();
    let settings = Settings {
        text_only: true,
        model: model.map(str::to_owned),
        effort: Some("high".into()),
        turn_model: Some(TurnInfo {
            provider: "antigravity".into(),
            model: "Antigravity".into(),
            model_id: model.map(str::to_owned),
            ..Default::default()
        }),
        ..Default::default()
    };
    let (updates, receive) = async_channel::bounded(64);
    let (_controls, control_rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        run_turn_using(
            TurnInput {
                summary,
                prompt: "Hello".into(),
                settings,
            },
            control_rx,
            worker_store,
            Arc::new(AtomicBool::new(false)),
            updates,
            |_| Some(binary),
        );
    });
    let mut models = Vec::new();
    let status = loop {
        let update = receive.recv_blocking().unwrap();
        models.extend(update.model);
        if update.finished {
            break update.status;
        }
    };
    worker.join().unwrap();
    Turn {
        models,
        status,
        selected: std::fs::read_to_string(dir.join("selected")).unwrap_or_default(),
        store,
        session,
    }
}

#[test]
fn running_model_and_saved_turn_use_the_confirmed_catalog_id() {
    for (requested, confirmed, selected) in [
        (
            Some("gemini-4-neon"),
            "gemini-4-neon",
            "model=gemini-4-neon ",
        ),
        // No model is the provider's default: nothing is sent, and the turn
        // is saved without an id until the server says what it ran.
        (None, "gemini-3.8-flash", ""),
    ] {
        let dir = Fixture::new();
        let turn = turn(&dir.0, requested, false);
        assert_eq!(turn.status, "Ready");
        assert_eq!(turn.selected, selected);
        assert_eq!(
            turn.models,
            vec![RunningModel {
                id: confirmed.into(),
                effort: Some("high".into()),
            }]
        );
        let store = locked(&turn.store).unwrap();
        let mut settings = store.agent_settings(turn.session).unwrap().unwrap();
        assert_eq!(settings.model.as_deref(), requested);
        let info = settings.turns.values_mut().next().unwrap();
        let saved = requested.map(|id| format!("antigravity:{id}"));
        assert_eq!(info.model_id, saved);
        // The conversation records the reported id when the turn ends.
        info.model_id = Some(turn.models[0].id.clone());
        store.save_agent_settings(turn.session, &settings).unwrap();
        let settings = store.agent_settings(turn.session).unwrap().unwrap();
        assert_eq!(
            settings.turns.values().next().unwrap().model_id.as_deref(),
            Some(format!("antigravity:{confirmed}").as_str())
        );
    }
}

#[test]
fn rejected_model_fails_the_turn_without_reporting_one() {
    let dir = Fixture::new();
    let turn = turn(&dir.0, Some("gemini-4-neon"), true);
    assert_eq!(turn.selected, "model=gemini-4-neon ");
    assert!(
        turn.status.contains("Antigravity: not available"),
        "{}",
        turn.status
    );
    assert!(turn.models.is_empty());
}
