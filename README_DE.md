# AIswitch+

AIswitch+ ist ein lokal gepflegter, privater Kompatibilitäts-Fork von [CC Switch](https://github.com/farion1231/cc-switch). Es ist ein Desktop-Arbeitsbereich zur Verwaltung lokaler Konfigurationen für KI-Werkzeuge, einschließlich der Integrationen für Claude Code, Codex und Gemini CLI.

AIswitch+ basiert auf dem Upstream-Projekt, ist jedoch **weder mit CC Switch oder dessen Betreuern verbunden noch von ihnen unterstützt oder veröffentlicht**.

[English](README.md) · [简体中文](README_ZH.md) · [日本語](README_JA.md) · Deutsch

## Lokale Funktionen

- Lokale Provider- und Konfigurationsverwaltung für die unterstützten KI-Werkzeug-Integrationen.
- Verwaltungsoberflächen für MCP-Konfiguration, Prompts und Skills, sofern diese Integrationen aktiviert sind.
- Ein separater Kontokatalog ausschließlich für Konten, die Ihnen gehören oder für deren Verwaltung Sie ausdrücklich berechtigt sind: begrenzter JSON-, JSON5-, TOML- oder CSV-Import, redigierte Vorschau, ausdrückliche Bestätigung und verschlüsselte lokale Speicherung. Es gibt nur manuelle Konnektivitätsprüfungen für jeweils ein Konto und zulässige offizielle Endpunktformen; keine Massenprüfungen, Zeitpläne, Proxy-Rotation oder Ableitung eines Kontostatus.
- Lokale SQLite-Daten und beibehaltene Deep-Link-Kompatibilität.

## Kompatibilitätsrichtlinie

Damit vorhandene lokale Installationen weiter funktionieren, bleiben diese gerätebezogenen Kennungen absichtlich unverändert:

| Zweck            | Beibehaltene Kennung   |
| ---------------- | ---------------------- |
| Datenverzeichnis | `.cc-switch`           |
| SQLite-Datenbank | `cc-switch.db`         |
| Deep-Link-Schema | `ccswitch`             |
| Desktop-Kennung  | `com.ccswitch.desktop` |

Dies sind Kompatibilitätsdetails und **nicht** der Produktname AIswitch+. Benennen, migrieren oder löschen Sie diese Kennungen nicht manuell, um eine bestehende Installation umzubenennen.

## Lokale Entwicklung

```bash
pnpm install
pnpm dev

# Prüfungen
pnpm typecheck
pnpm format:check
pnpm test:unit
```

`pnpm build` erstellt einen lokalen Build. Daraus folgt nicht, dass eine öffentliche Veröffentlichung existiert.

## Repository- und Workspace-Struktur

Dies ist ein Git-Projekt mit zwei unabhängigen Arbeitskopien, kein gemeinsam genutzter Ordner:

- Windows-Quellarbeitsbereich: `G:\Download_G\AIswitch+`
- Debian-Quellarbeitsbereich (SSD): `/home/y/work/AIswitch+`

Beide Klone enthalten denselben versionierten Quellcode und synchronisieren über das private GitHub-Remote. Abhängigkeiten und Build-Caches werden auf jeder Maschine separat erzeugt. Kopieren Sie `node_modules/`, `dist/`, `src-tauri/target/`, `.tmp/` oder `.cargo/` nicht zwischen den Rechnern.

```text
AIswitch+/
├── src/                React/Vite-Renderer: components, hooks, contexts, i18n
├── src-tauri/          Rust/Tauri-Backend: commands, services, database, proxy
├── tests/              Vitest-, Testing-Library- und MSW-Tests
├── docs/               Handbücher, Linux-CLI/TUI-Übergabe, Synchronisationsrichtlinie
├── assets/             Verpackte Bilder und andere statische Assets
├── scripts/            Hilfen für Entwicklung und Release
├── package.json        Frontend-Befehle und Abhängigkeiten
└── AGENTS.md           Regeln für Mitwirkende
```

Unter Debian liegen Quellcode, `node_modules` und Cargo-Targets in `/home/y/work/AIswitch+`. Die HDD unter `/srv/data` enthält nur lokale, nicht von Git verfolgte Betriebsdateien:

```text
/srv/data/builds/       fertige Pakete
/srv/data/downloads/    heruntergeladene Dateien
/srv/data/archives/     komprimierte Backups
```

Echte Einstellungen und Datenbanken der KI-Werkzeuge liegen außerhalb des Repositorys und werden nie committet. Details zum Ablauf und zum aktuellen Linux-Umfang stehen in der [GitHub-Synchronisationsrichtlinie](docs/github-sync-policy.md) und der [Linux-CLI/TUI-Übergabe](docs/linux-tui-handoff.md).

## Dokumentation

- [English user manual](docs/user-manual/en/README.md)
- [简体中文用户手册](docs/user-manual/zh/README.md)
- [日本語ユーザーマニュアル](docs/user-manual/ja/README.md)
- [Fork- und Kompatibilitätsrichtlinie](FORK.md)

## Veröffentlichungsstatus

Das private GitHub-Repository dient ausschließlich der Entwicklungssynchronisierung. Es gibt kein öffentliches AIswitch+-Repository, keine Website, keinen Release-Kanal, keinen Update-Feed und keinen Signaturschlüssel. Aus diesem Repository dürfen keine offiziellen Downloads, Release-Artefakte, Sponsoren oder Support-Kanäle abgeleitet werden. Der beibehaltene Upstream-Remote dient ausschließlich der Herkunftsdokumentation und ist kein Veröffentlichungsziel für AIswitch+.

## Sicherheit bei der Validierung

Für die Funktionsvalidierung werden synthetische Fixtures und temporäre Verzeichnisse im Projekt verwendet. Echte Konfigurationsverzeichnisse für KI-Werkzeuge oder die produktive Datei `cc-switch.db` dürfen nicht gelesen, geändert, migriert oder gelöscht werden.

## Lizenz und Namensnennung

AIswitch+ behält die MIT-Lizenz des Upstream-Projekts bei. Den ursprünglichen Copyright-Hinweis und die Bedingungen finden Sie in [LICENSE](LICENSE).
