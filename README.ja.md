<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/morph-mark-dark.svg">
    <img src="docs/brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
  <br>
  M:orph
</h1>

<p align="center"><strong>Media Browser</strong><br><em>同じコレクションを、別のかたちで。</em></p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · 日本語
</p>

**M:orph** は、Windows を主な対象とした**ローカルのメディアコレクションブラウザー**です。

マンガ、小説、写真アルバム、音楽、動画、ゲームをパソコンのフォルダーでそのまま管理しているなら、M:orph を使うことで**元のファイルを一切移動・リネームせず**にカバー、タグ、評価を付け、自分好みの閲覧画面を自由に設計できます。

<p align="center">
  <img src="docs/images/01-main-card.png" width="840" alt="M:orph ダークテーマのカード表示メイン画面">
</p>

---

## 主な特長

### 1. 三つの閲覧モードで、同じコレクションを自在に見渡す
**カード**（カバー中心のビジュアル閲覧／メイソンリー）、**表**（列の並び替え・大量比較）、**ツリー**（階層構造の一覧）を自在に切り替えられ、フラットな「ファイル一覧」ビューにも対応します。フィルター・並び替え・表示設定はプロジェクトごとに記憶されます。

<table>
  <tr>
    <td align="center"><img src="docs/images/02-table.png" alt="表表示"><br>表表示</td>
    <td align="center"><img src="docs/images/03-tree.png" alt="ツリー表示"><br>ツリー表示</td>
  </tr>
</table>

### 2. レイアウトは自分で決める：ドラッグ＆ドロップのカードエディター
左パネルからカバー、名前、タグ、評価、起動ボタンなどをドラッグ＆ドロップし、テンプレートを適用しながら実データでリアルタイムにプレビューできます。**複数ソースのフォールバック（フィールドグループ）**にも対応し、たとえば Steam のタイトルを優先し、なければ DLsite や手動入力の名前を自動表示できます。

<p align="center">
  <img src="docs/images/04-editor.png" width="840" alt="M:orph ビジュアルレイアウトエディター">
</p>

### 3. 閲覧・読書・再生・ゲーム起動をひとつで完結
別アプリへ切り替える必要はありません。マンガ／縦読み Webtoon（CBZ／CBR／ZIP／7z 圧縮ファイルの直接閲覧に対応）、横書き／縦書き小説（TXT／EPUB）、音楽アルバム（下部のグローバル再生バーとプロジェクト横断キュー付き）、外付け・内蔵字幕付き動画の再生、さらにカスタム起動アクションや Locale Emulator／Flash によるゲーム起動まで内蔵しています。ゲームのルートフォルダーを検出すると自動的に保護領域となり、内部へ一切書き込みません。

### 4. ウェブサイトから作品情報を一括補完、データはフォルダーと一緒に移動
タイトル検索や URL の貼り付けで、**Steam、DLsite、VNDB、Bangumi、AniList、E-Hentai／ExHentai、Hitomi、Pixiv、MusicBrainz、Open Library、Wikimedia Commons** から情報をプレビューして選択的に取り込めます（明示的に操作したときのみ通信）。追加した情報は各フォルダー内の隠しディレクトリ `.morph` に保存され（旧 `.media-viewer` も互換読み込みと自動移行に対応）、ドライブ移動や PC 引っ越し後もそのまま復元できます。リンク切れ・重複 ID・破損レコードは下部ステータスバーの「**問題と復元**」から確認・修復できます。

### 5. 三つのテーマ × 五言語 × 狭いウィンドウへの自動適応
**ダーク**、**すりガラス**、**ペーパー＆オレンジ** の 3 テーマと 5 言語（繁体字中国語、簡体字中国語、英語、日本語、スペイン語）を内蔵し、選択するだけで即座に反映されます。ウィンドウ幅が狭くなるとツールバーや詳細パネルが自動で折りたたまれ、閲覧領域を圧迫しません。

<table>
  <tr>
    <td align="center"><img src="docs/images/06-theme-glass.png" alt="すりガラステーマ"><br>すりガラス</td>
    <td align="center"><img src="docs/images/07-theme-paper.png" alt="ペーパー＆オレンジテーマ"><br>ペーパー＆オレンジ</td>
    <td align="center"><img src="docs/images/08-narrow.png" alt="900px 狭幅ウィンドウ"><br>900px 狭幅表示</td>
  </tr>
</table>

---

## ダウンロードとクイックスタート

> **初めて使う方はこちら：[5 分ユーザーガイド](docs/guides/USER_GUIDE.ja.md)**

Windows 版は [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) からダウンロードできます（現在 **0.43 Beta**）：

| パッケージ | 説明 |
| :--- | :--- |
| **インストーラー版** `Morph-Setup-*.exe` | 現在のユーザー向けにインストール（管理者権限不要）。 |
| **ポータブル版** `Morph-Portable-*.exe` | ダブルクリックですぐ起動でき、試用に最適です。 |

ベータ版はまだコード署名が行われていないため、初回起動時に Windows SmartScreen が表示された場合は「**詳細情報 → 実行**」を選択してください。

---

## ソースからビルドする（Build from Source）

動作環境：**Node.js 24+**、**pnpm 10+**（Windows 優先）。

```bash
git clone https://github.com/ZekeGan/Morph_media-browser.git
cd Morph_media-browser
pnpm install
pnpm dev
```

### よく使うコマンド

| コマンド | 用途 |
| :--- | :--- |
| `pnpm dev` | Electron＋Vite 開発モードを起動（ホットリロード） |
| `pnpm build` | 型チェック（`tsc --noEmit`）＋`out/` をビルド |
| `pnpm test` | Node 24 で全ユニットテストを並列実行（`tests/*.test.ts`） |
| `pnpm test:ui:smoke` | 主要 6 本の Electron UI スモークテストを実行（約 45 秒） |
| `pnpm test:ui:changed` | 現在の変更に関連する UI テストのみ実行 |
| `pnpm check:static` | 静的チェック（UI 名称、翻訳網羅、レイヤー境界、領域登録、ドキュメントリンク） |
| `pnpm dist` | Windows インストーラー版とポータブル版を `release/` にビルド |

### ディレクトリ構成

- `src/`：React 画面（`browse/`、`panel/`、`editor/`、`reader/`、`novel/`、`media/`、`game/`、`settings/`、`storage/`）
- `electron/`：メインプロセス、フォルダー走査、SQLite インデックス、外部サイト取得（`sources/`）
- `shared/`：フロントエンド／バックエンド共通のデータモデル、検証、形式アップグレード、検索構文
- `src/i18n/messages.json`：5 言語の UI 辞書（ビルド時に言語ごとの遅延読み込みチャンクへ分割）
- `docs/areas.json`：領域とテストの対応表（ソースやテストの追加・移動時に同期更新）

技術スタック：Electron、React 19、Vite 8、TypeScript、Mantine 8、Node SQLite、Playwright。コントリビュート規則と設計詳細は [CONTRIBUTING.md](CONTRIBUTING.md)、[CLAUDE.md](CLAUDE.md)、[アーキテクチャ文書](docs/architecture/ARCHITECTURE.md) を参照してください。

---

## コード署名ポリシー

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).（申請中：承認されるまで、公開ファイルには署名がありません。）

- **署名の対象**：このリポジトリの [Releases](https://github.com/ZekeGan/Morph_media-browser/releases) で公開する Windows のインストーラー版とポータブル版だけです。これらはタグを付けたソースから GitHub Actions でビルドします（[リリース手順](.github/workflows/release.yml)）。ほかの場所でビルドしたファイルには署名しません。同梱の libarchive WebAssembly は、バージョンを固定しハッシュを照合したソースから[別のワークフロー](.github/workflows/libarchive-wasm.yml)でビルドします。
- **チームの役割**：
  - コミットとレビュー：[Zeke Gan](https://github.com/ZekeGan)
  - 承認（署名のたびに手動で承認）：[Zeke Gan](https://github.com/ZekeGan)
- **プライバシーポリシー**：This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.（ユーザー、または本プログラムをインストール・操作する人が明示的に求めない限り、本プログラムは他のネットワークシステムに情報を送信しません。）M:orph がウェブサイトに接続するのは、情報を検索・取り込むとき（名前での検索や、URL からの表紙の追加など）だけです。テレメトリーや自動アップデート確認はありません。

---

## 開発状況とライセンス

- **ステータス**：**0.43 Beta**（変更履歴は [CHANGELOG.md](CHANGELOG.md) と [WORK_ITEMS.md](docs/WORK_ITEMS.md)）· **Human-led, AI-built**
- **ドキュメント**：[ユーザーガイド](docs/guides/USER_GUIDE.ja.md) · [ドキュメント索引](docs/README.md) · [セキュリティポリシー](SECURITY.md)
- **ライセンス**：Copyright (C) 2024–2026 **Zeke Gan**（[GitHub](https://github.com/ZekeGan)）。**GNU GPL v3 以降**で公開しています。利用、改変、共有は自由です。「M:orph」の名称とロゴはこの許諾の対象外です。詳細は [TRADEMARK.md](TRADEMARK.md) と [NOTICE.md](NOTICE.md) をご確認ください。
