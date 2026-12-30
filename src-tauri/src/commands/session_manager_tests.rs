use super::*;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

#[test]
fn content_search_accepts_cancellation_before_its_first_poll() {
    let request_id = uuid::Uuid::new_v4().to_string();
    cancel_session_content_search(request_id.clone());
    let error = tauri::async_runtime::block_on(search_session_content(
        "的".into(),
        None,
        None,
        Some(request_id),
    ))
    .unwrap_err();
    assert_eq!(error, "Session content search cancelled");
}

#[test]
#[serial_test::serial]
fn borrowed_session_responses_preserve_the_json_and_channel_contract() {
    let _home = crate::commands::startup_tests::TestHome::new();
    let root = crate::config::get_claude_settings_path()
        .parent()
        .unwrap()
        .join("projects/runtime");
    std::fs::create_dir_all(&root).unwrap();
    let path = root.join("runtime.jsonl");
    let record = json!({"type":"user", "uuid":"u1", "sessionId":"runtime",
        "message":{"role":"user", "content":"你好\n\"quoted\" 😀"}});
    std::fs::write(&path, format!("{record}\n")).unwrap();
    let source = path.to_string_lossy().into_owned();
    let expected =
        serde_json::to_value(session_manager::load_messages("claude", &source).unwrap()).unwrap();
    assert_eq!(expected.as_array().unwrap().len(), 1);

    let response =
        tauri::async_runtime::block_on(get_session_messages("claude".into(), source.clone()))
            .unwrap();
    assert_eq!(response.deserialize::<Value>().unwrap(), expected);

    let chunks = Arc::new(Mutex::new(Vec::<Value>::new()));
    let received = Arc::clone(&chunks);
    let channel = Channel::new(move |body| {
        received
            .lock()
            .unwrap()
            .push(body.deserialize::<Value>().unwrap());
        Ok(())
    });
    tauri::async_runtime::block_on(stream_session_messages("claude".into(), source, channel))
        .unwrap();
    let chunks = chunks.lock().unwrap();
    assert_eq!(chunks.len(), 3);
    assert_eq!(chunks[0]["type"], "header");
    assert_eq!(chunks[0]["total"], 1);
    assert!(chunks[0]["parseMs"].is_number());
    assert_eq!(
        chunks[1],
        json!({"type":"messages", "start":0, "messages":expected})
    );
    assert_eq!(chunks[2]["type"], "done");
    assert!(chunks[2]["payloadBytes"].as_u64().unwrap() > 0);
}

#[test]
fn failed_session_stream_still_sends_an_error_packet() {
    let chunks = Arc::new(Mutex::new(Vec::<Value>::new()));
    let received = Arc::clone(&chunks);
    let channel = Channel::new(move |body| {
        received
            .lock()
            .unwrap()
            .push(body.deserialize::<Value>().unwrap());
        Ok(())
    });
    let error = tauri::async_runtime::block_on(stream_session_messages(
        "unknown".into(),
        "missing".into(),
        channel,
    ))
    .unwrap_err();
    assert_eq!(
        *chunks.lock().unwrap(),
        [json!({"type":"error", "message":error})]
    );
}

#[test]
fn resume_command_carries_the_global_proxy() {
    let http = "http://127.0.0.1:7890";
    assert_eq!(
        with_resume_proxy("claude --resume abc", Some(http)),
        "HTTPS_PROXY='http://127.0.0.1:7890' https_proxy='http://127.0.0.1:7890' \
         HTTP_PROXY='http://127.0.0.1:7890' http_proxy='http://127.0.0.1:7890' \
         NO_PROXY='localhost,127.0.0.1,::1' no_proxy='localhost,127.0.0.1,::1' claude --resume abc"
    );
    // agy (Go) takes SOCKS5 too and needs no NO_PROXY; Node clients skip a SOCKS-only proxy
    assert_eq!(
        with_resume_proxy("agy --conversation=x", Some("socks5h://127.0.0.1:1080")),
        "HTTPS_PROXY='socks5://127.0.0.1:1080' https_proxy='socks5://127.0.0.1:1080' \
         HTTP_PROXY='socks5://127.0.0.1:1080' http_proxy='socks5://127.0.0.1:1080' \
         agy --conversation=x"
    );
    assert_eq!(
        with_resume_proxy("codex resume x", Some("socks5://127.0.0.1:1080")),
        "codex resume x"
    );
    // No proxy, or one carrying credentials that would show in the terminal: unchanged
    assert_eq!(with_resume_proxy("codex resume x", None), "codex resume x");
    assert_eq!(
        with_resume_proxy("codex resume x", Some("http://user:secret@127.0.0.1:7890")),
        "codex resume x"
    );
}

#[test]
fn custom_session_title_validation_rejects_empty_control_and_overlong_titles() {
    assert_eq!(
        normalize_session_custom_title("  中文标题 ✨  ").unwrap(),
        "中文标题 ✨"
    );
    assert!(normalize_session_custom_title("   ").is_err());
    assert!(normalize_session_custom_title("\t\n").is_err());
    assert!(normalize_session_custom_title("bad\ntitle").is_err());
    let too_long = "长".repeat(201);
    assert!(normalize_session_custom_title(&too_long).is_err());
    assert_eq!(
        normalize_session_custom_title(&"长".repeat(200)).unwrap(),
        "长".repeat(200)
    );
}

#[test]
#[serial_test::serial]
fn custom_session_title_persists_survives_rescan_and_never_touches_source_files() {
    let _home = crate::commands::startup_tests::TestHome::new();
    let root = crate::config::get_claude_settings_path()
        .parent()
        .unwrap()
        .join("projects/runtime-title");
    std::fs::create_dir_all(&root).unwrap();
    let path = root.join("runtime-title.jsonl");
    let record = json!({
        "type": "user",
        "uuid": "u1",
        "sessionId": "runtime-title",
        "message": {"role": "user", "content": "Original automatic title"}
    });
    let original_bytes = format!("{record}\n").into_bytes();
    std::fs::write(&path, &original_bytes).unwrap();

    let db = crate::database::Database::init().unwrap();
    let initial = list_sessions_inner(&db);
    let original = initial
        .iter()
        .find(|session| session.provider_id == "claude" && session.session_id == "runtime-title")
        .expect("scanned claude session");
    assert!(original.custom_title.is_none());
    let original_title = original.title.clone();
    assert_eq!(
        original
            .source_path
            .as_deref()
            .map(|path| path.replace('\\', "/").ends_with("runtime-title.jsonl")),
        Some(true)
    );

    let saved = set_session_custom_title_inner(&db, "claude", "runtime-title", " 第一版标题 ")
        .expect("set custom title");
    assert_eq!(saved.provider_id, "claude");
    assert_eq!(saved.session_id, "runtime-title");
    assert_eq!(saved.custom_title.as_deref(), Some("第一版标题"));

    let after = list_sessions_inner(&db);
    let renamed = after
        .iter()
        .find(|session| session.provider_id == "claude" && session.session_id == "runtime-title")
        .unwrap();
    assert_eq!(renamed.custom_title.as_deref(), Some("第一版标题"));
    assert_eq!(renamed.title, original_title);
    // 原始会话文件未被改动（不修改原始标题字段）。
    assert_eq!(std::fs::read(&path).unwrap(), original_bytes);

    // 更新同一个会话标题：按 (provider, session) 唯一，不新增重复行。
    set_session_custom_title_inner(&db, "claude", "runtime-title", "第二版标题 🚀")
        .expect("update custom title");
    let overrides = list_session_title_overrides_inner(&db).unwrap();
    assert_eq!(overrides.len(), 1);
    assert_eq!(overrides[0].custom_title.as_deref(), Some("第二版标题 🚀"));

    // 同一 session_id 在不同来源下是不同覆盖项。
    set_session_custom_title_inner(&db, "codex", "runtime-title", "Codex 同名会话")
        .expect("set other provider title");
    assert_eq!(list_session_title_overrides_inner(&db).unwrap().len(), 2);

    // 校验失败不写入数据库，也不影响已有覆盖。
    assert!(set_session_custom_title_inner(&db, "claude", "runtime-title", "   ").is_err());
    assert!(set_session_custom_title_inner(&db, "claude", "runtime-title", "bad\nline").is_err());
    assert!(
        set_session_custom_title_inner(&db, "claude", "runtime-title", &"x".repeat(201)).is_err()
    );
    assert_eq!(list_session_title_overrides_inner(&db).unwrap().len(), 2);

    // 清除后回退原始自动标题。
    let cleared = clear_session_custom_title_inner(&db, "claude", "runtime-title")
        .expect("clear custom title");
    assert!(cleared.custom_title.is_none());
    let restored = list_sessions_inner(&db);
    let cleaned = restored
        .iter()
        .find(|session| session.provider_id == "claude" && session.session_id == "runtime-title")
        .unwrap();
    assert!(cleaned.custom_title.is_none());
    assert_eq!(cleaned.title, original_title);
    // 清除不存在的覆盖也幂等成功。
    assert!(
        clear_session_custom_title_inner(&db, "claude", "runtime-title")
            .unwrap()
            .custom_title
            .is_none()
    );
    assert_eq!(list_session_title_overrides_inner(&db).unwrap().len(), 1);
    assert_eq!(std::fs::read(&path).unwrap(), original_bytes);
}
#[test]
#[serial_test::serial]
fn find_session_inner_returns_hidden_collab_worker_while_list_sessions_hides_it() {
    let _home = crate::test_support::TestHome::new();
    let _agent = crate::pi_config::test_support::TestAgentDir::new();
    let agent_dir = crate::pi_config::get_pi_agent_dir().expect("pi agent dir");
    let session_file = agent_dir
        .join("sessions")
        .join("project")
        .join("worker-session.jsonl");
    std::fs::create_dir_all(session_file.parent().unwrap()).unwrap();
    std::fs::write(
        &session_file,
        "{\"type\":\"session\",\"version\":3,\"id\":\"worker-session\",\"cwd\":\"/work\"}\n\
         {\"type\":\"message\",\"id\":\"root\",\"parentId\":null,\"message\":{\"role\":\"user\",\"content\":\"worker hidden question\"}}\n",
    )
    .unwrap();
    let collab_projects = crate::config::get_home_dir()
        .join(".aiswitch-collab")
        .join("projects");
    std::fs::create_dir_all(&collab_projects).unwrap();
    std::fs::write(
        collab_projects.join("worker.json"),
        r#"{"project":"/work","role":"coder","sessionId":"worker-session"}"#,
    )
    .unwrap();

    let db = crate::database::Database::init().unwrap();
    let listed = list_sessions_inner(&db);
    assert!(
        !listed.iter().any(|session| {
            session.provider_id == "pi" && session.session_id == "worker-session"
        }),
        "hidden collab worker must stay out of the default history list"
    );

    let found = find_session_inner(&db, "pi", "worker-session")
        .expect("lookup should not fail")
        .expect("hidden worker session should resolve directly");
    assert_eq!(found.provider_id, "pi");
    assert_eq!(found.session_id, "worker-session");
    assert!(found.source_path.as_deref().is_some_and(|path| path
        .replace('\\', "/")
        .ends_with("sessions/project/worker-session.jsonl")));
    assert!(find_session_inner(&db, "pi", "missing-session")
        .expect("missing lookup should not fail")
        .is_none());
    assert!(find_session_inner(&db, "  ", "worker-session").is_err());
}
