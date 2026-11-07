use std::path::PathBuf;

#[cfg(target_os = "windows")]
const DEFAULT_MANAGED_CLAUDE_HOME: &str = r"D:\AI\claude";

#[cfg(target_os = "windows")]
pub fn managed_claude_home_dir() -> PathBuf {
    crate::settings::get_claude_home_override_dir()
        .unwrap_or_else(|| PathBuf::from(DEFAULT_MANAGED_CLAUDE_HOME))
}

#[cfg(target_os = "windows")]
pub fn managed_claude_paths(target: PathBuf) -> Vec<crate::managed_home::ManagedPath> {
    vec![crate::managed_home::ManagedPath {
        source: crate::config::get_home_dir().join(".claude"),
        current_target: managed_claude_home_dir(),
        requested_target: target,
        preserve_internal_junctions: false,
    }]
}

/// Claude Code can keep credentials and settings open while running. Do not
/// replace its home Junction until its native wrapper or Node entrypoint exits.
#[cfg(target_os = "windows")]
pub fn ensure_claude_is_not_running() -> Result<(), String> {
    const SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$processes = Get-CimInstance Win32_Process -Filter "Name = 'claude.exe' OR Name = 'node.exe'"
$running = $processes | Where-Object {
  $_.Name -ieq 'claude.exe' -or $_.CommandLine -match '(?i)@anthropic-ai[\\/]claude-code'
} | Select-Object -First 1
if ($null -ne $running) { 'running' }
"#;
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT]);
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let output = cmd
        .output()
        .map_err(|error| format!("Unable to inspect Claude processes: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "Unable to inspect Claude processes: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    if String::from_utf8_lossy(&output.stdout)
        .lines()
        .any(|line| line.trim().eq_ignore_ascii_case("running"))
    {
        return Err("claude_managed_home:close_claude_before_migration".to_string());
    }
    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use std::fs;

    #[test]
    fn managed_claude_home_keeps_the_default_path_as_a_junction() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".claude");
        let target = root.path().join("managed").join("claude");
        fs::create_dir_all(source.join("projects")).expect("create source");
        fs::write(source.join("projects").join("session.json"), "history")
            .expect("write source data");

        crate::managed_home::prepare(
            &[crate::managed_home::ManagedPath {
                source: source.clone(),
                current_target: target.clone(),
                requested_target: target.clone(),
                preserve_internal_junctions: false,
            }],
            true,
        )
        .expect("migrate Claude home");

        assert!(junction::exists(&source).expect("inspect Junction"));
        assert_eq!(
            fs::canonicalize(&source).expect("resolve Junction"),
            fs::canonicalize(&target).expect("resolve target")
        );
        assert_eq!(
            fs::read_to_string(target.join("projects").join("session.json"))
                .expect("read migrated data"),
            "history"
        );
    }
}
