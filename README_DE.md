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

| Zweck | Beibehaltene Kennung |
| --- | --- |
| Datenverzeichnis | `.cc-switch` |
| SQLite-Datenbank | `cc-switch.db` |
| Deep-Link-Schema | `ccswitch` |
| Desktop-Kennung | `com.ccswitch.desktop` |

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

## Dokumentation

- [English user manual](docs/user-manual/en/README.md)
- [简体中文用户手册](docs/user-manual/zh/README.md)
- [日本語ユーザーマニュアル](docs/user-manual/ja/README.md)
- [Fork- und Kompatibilitätsrichtlinie](FORK.md)

## Veröffentlichungsstatus

Für diese Arbeitskopie sind weder ein öffentliches AIswitch+-Repository oder eine Website noch ein Release-Kanal, Update-Feed oder Signaturschlüssel konfiguriert. Aus diesem Repository dürfen keine offiziellen Downloads, Release-Artefakte, Sponsoren oder Support-Kanäle abgeleitet werden. Der beibehaltene Upstream-Remote dient ausschließlich der Herkunftsdokumentation und ist kein Veröffentlichungsziel für AIswitch+.

## Sicherheit bei der Validierung

Für die Funktionsvalidierung werden synthetische Fixtures und temporäre Verzeichnisse im Projekt verwendet. Echte Konfigurationsverzeichnisse für KI-Werkzeuge oder die produktive Datei `cc-switch.db` dürfen nicht gelesen, geändert, migriert oder gelöscht werden.

## Lizenz und Namensnennung

AIswitch+ behält die MIT-Lizenz des Upstream-Projekts bei. Den ursprünglichen Copyright-Hinweis und die Bedingungen finden Sie in [LICENSE](LICENSE).
