# AIswitch+

AIswitch+ は、[CC Switch](https://github.com/farion1231/cc-switch) を基にローカルで保守されている非公開の互換フォークです。Claude Code、Codex、Gemini CLI などのローカル AI ツール設定を管理するデスクトップワークスペースです。

AIswitch+ は上流プロジェクト由来ですが、CC Switch およびその保守者と**提携・関連・承認関係はなく、同者による配布物でもありません**。

[English](README.md) · [简体中文](README_ZH.md) · 日本語 · [Deutsch](README_DE.md)

## ローカル機能

- 対応する AI ツール統合のローカルプロバイダーおよび設定管理。
- 有効な統合では、MCP 設定、プロンプト、スキルの管理画面を提供。
- 所有者または明示的な管理権限があるアカウント専用の独立したアカウントカタログ：上限付き JSON、JSON5、TOML、CSV のインポート、秘匿情報を伏せたプレビュー、明示的な権限確認、暗号化したローカル保存。承認済み公式エンドポイントに対し、1 アカウントずつ手動で接続確認します。バルク確認、スケジュール確認、プロキシローテーション、アカウント状態の推測は行いません。
- ローカル SQLite データと、維持されたディープリンク互換性。

## 互換性ポリシー

既存のローカルインストールを維持するため、次の端末内識別子は意図的に変更しません。

| 用途                   | 維持する識別子         |
| ---------------------- | ---------------------- |
| データディレクトリ     | `.cc-switch`           |
| SQLite データベース    | `cc-switch.db`         |
| ディープリンクスキーム | `ccswitch`             |
| デスクトップ識別子     | `com.ccswitch.desktop` |

これらは互換性のための詳細であり、AIswitch+ の製品名では**ありません**。リブランド目的で手動の名前変更、移行、削除をしないでください。

## ローカル開発

```bash
pnpm install
pnpm dev

# チェック
pnpm typecheck
pnpm format:check
pnpm test:unit
```

`pnpm build` はローカルビルドを作成するだけで、公開リリースの存在を意味しません。

## リポジトリとワークスペースの配置

これは 1 つの Git プロジェクトであり、共有フォルダーではなく 2 つの独立した作業コピーを使用します。

- Windows のソースワークスペース: `G:\Download_G\AIswitch+`
- Debian のソースワークスペース（SSD）: `/home/y/work/AIswitch+`

両方のクローンには同じ追跡対象ソースがあり、非公開 GitHub リモートで同期します。依存関係とビルドキャッシュは各マシンで作成します。`node_modules/`、`dist/`、`src-tauri/target/`、`.tmp/`、`.cargo/` をマシン間でコピーしないでください。

```text
AIswitch+/
├── src/                React/Vite レンダラー: components、hooks、contexts、i18n
├── src-tauri/          Rust/Tauri バックエンド: commands、services、database、proxy
├── tests/              Vitest、Testing Library、MSW のテスト
├── docs/               ユーザーマニュアル、Linux CLI/TUI 引き継ぎ、同期ポリシー
├── assets/             パッケージ化する画像などの静的アセット
├── scripts/            開発・リリース補助スクリプト
├── package.json        フロントエンドのコマンドと依存関係
└── AGENTS.md           コントリビューター規則
```

Debian ではソース、`node_modules`、Cargo target を `/home/y/work/AIswitch+` に置きます。HDD の `/srv/data` には、ローカル専用かつ Git 非追跡の運用ファイルだけを置きます。

```text
/srv/data/builds/       完成したパッケージ
/srv/data/downloads/    ダウンロードファイル
/srv/data/archives/     圧縮バックアップ
```

実際の AI ツール設定とデータベースはリポジトリ外に置き、決してコミットしません。ワークフローと現在の Linux 範囲は、[GitHub 同期ポリシー](docs/github-sync-policy.md) および [Linux CLI/TUI 引き継ぎ](docs/linux-tui-handoff.md) を参照してください。

## ドキュメント

- [English user manual](docs/user-manual/en/README.md)
- [简体中文用户手册](docs/user-manual/zh/README.md)
- [日本語ユーザーマニュアル](docs/user-manual/ja/README.md)
- [フォークと互換性ポリシー](FORK.md)

## リリース状況

非公開 GitHub リポジトリは開発同期専用です。公開 AIswitch+ リポジトリ、Web サイト、リリースチャネル、更新フィード、署名鍵はありません。このリポジトリから、公式ダウンロード、リリース成果物、スポンサー、サポートチャネルの存在を推測しないでください。保持されている upstream remote は来歴記録専用であり、AIswitch+ の公開先ではありません。

## 検証時の安全性

機能検証では合成フィクスチャとプロジェクト内の一時ディレクトリを使用します。実際のユーザーの AI ツール設定ディレクトリや本番の `cc-switch.db` を読み取り、変更、移行、削除してはいけません。

## ライセンスと謝辞

AIswitch+ は上流プロジェクトの MIT ライセンスを保持しています。元の著作権表示と条件は [LICENSE](LICENSE) を参照してください。
