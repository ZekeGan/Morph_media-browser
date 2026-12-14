<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/morph-mark-dark.svg">
    <img src="../brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.zh-CN.md">简体中文</a> · 日本語
</p>

**元のファイルはそのまま、好みのレイアウトでフォルダーを眺める。**

M:orph は Windows 向けのローカルフォルダーブラウザーです。マンガ、小説、写真アルバム、音楽、動画、ゲームは今あるフォルダーに置いたままで大丈夫です。ファイルを移動したり名前を変えたりせずに、表紙・タグ・評価を付けて、カードのレイアウトも自分で組めます。

## できること

- **表示形式の切り替え**：同じコレクションをカード・表・ツリーで切り替えられます。絞り込みや並び順はプロジェクトごとに記憶します。
- **カードレイアウトの編集**：表紙・タイトル・タグ・評価をキャンバスにドラッグして配置でき、自分のフォルダーのデータでそのままプレビューできます。
- **アプリ内でそのまま開く**：画像やマンガ・小説の閲覧、音楽や字幕付き動画の再生ができます。ゲームの起動方法（Locale Emulator、Flash を含む）も設定できます。
- **必要なときだけサイトから情報取得**：タイトル検索や URL 貼り付けで内容をプレビューし、既存の内容を丸ごと上書きせず欲しい項目だけ取り込めます。
- **3 つのテーマと 5 言語**：ダーク・すりガラス・ペーパー＆オレンジの 3 テーマと、日本語・英語・繁体字中国語・簡体字中国語・スペイン語に対応しています。

## 操作デモ

デモとスクリーンショットは英語 UI です。設定画面から日本語に切り替えられます。

### カードのレイアウトを自分で組む

レイアウトエディターを開く → 表紙や項目をドラッグ → 実データでプレビューして保存。

![レイアウトエディターの操作デモ](../images/demo-editor.gif)

### 同じコレクションを別の表示で眺める

カード → 表 → ツリーと切り替え、クリックして中身をプレビュー。

![カード・表・ツリーの切り替えとプレビューのデモ](../images/demo-views.gif)

## 画面一覧

<table>
  <tr>
    <td width="33%" align="center"><img src="../images/01-main-card.png" alt="カード表示"><br><sub><b>カード表示</b></sub></td>
    <td width="33%" align="center"><img src="../images/02-table.png" alt="表表示"><br><sub><b>表表示</b></sub></td>
    <td width="33%" align="center"><img src="../images/03-tree.png" alt="ツリー表示"><br><sub><b>ツリー表示</b></sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center"><img src="../images/06-theme-glass.png" alt="すりガラステーマ"><br><sub><b>すりガラス</b></sub></td>
    <td width="50%" align="center"><img src="../images/07-theme-paper.png" alt="ペーパー＆オレンジテーマ"><br><sub><b>ペーパー＆オレンジ</b></sub></td>
  </tr>
</table>

## はじめかた

1. [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) から Windows 向けの**インストーラー版**（`Morph-Setup-*.exe`、管理者権限不要）または**ポータブル版**（`Morph-Portable-*.exe`、ダブルクリックで起動）をダウンロードします。初回起動時に Windows SmartScreen が出た場合は「詳細情報 → 実行」を選んでください。
2. 左下の「プロジェクトを追加」からコレクションのフォルダーを選びます。
3. そのまま閲覧できます。カードの見た目を変えたいときはツールバーからレイアウトエディターを開いてください。

詳しい使い方、データの保存場所、バックアップや復元手順は [5 分ユーザーガイド](USER_GUIDE.ja.md) にまとめています。

## 3 つの約束

1. **元のファイルには触りません。** 元のフォルダーやファイルを勝手に移動・改名・削除することはありません。
2. **ゲームのフォルダーには書き込みません。** ゲーム本体と判定したフォルダーは自動で避け、中に `.morph` やファイルを作りません。
3. **データはフォルダーと一緒に持ち運べ、普段は通信しません。** 表紙やタグは各フォルダー内の隠しフォルダー `.morph` に保存されるので、別のドライブに移してもそのまま引き継げます。通信するのはサイト検索や画像取り込みを自分で実行したときだけです。

## 対応範囲

- 現在は **Windows x64** のみ提供しています。macOS・Linux 向けパッケージはまだありません。
- 画像、CBZ/CBR/ZIP/7z などの圧縮ファイル、TXT/EPUB、PDF、Markdown、一般的な音声・動画形式を内蔵ビューアーで扱えます。再生できないコーデックの動画は外部プレーヤーで開けます。
- 情報取得対応サイト：Steam、DLsite、VNDB、Bangumi、AniList、E-Hentai/ExHentai、Hitomi、Pixiv、MusicBrainz、Open Library、Wikimedia Commons（各サイトの仕様変更・地域制限・API キー設定によっては一時的に取得できない場合があります）。

## ライセンス

[GNU GPL v3 以降](../../LICENSE)、Copyright © 2024–2026 Zeke Gan。

- ✅ 自由に利用・改変・共有できます。
- ✅ 改変版を再配布する場合は、同じライセンスでソースコードを公開する必要があります。
- ❌ 「M:orph」の名称とロゴはこの許諾に含まれません。詳細は [TRADEMARK.md](../../TRADEMARK.md) と [NOTICE.md](../../NOTICE.md) をご覧ください。

## コード署名ポリシー

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).（申請中：承認されるまで、公開ファイルには署名がありません。）

- **署名の対象**：このリポジトリの [Releases](https://github.com/ZekeGan/Morph_media-browser/releases) で公開する Windows のインストーラー版とポータブル版だけです。これらはタグを付けたソースから GitHub Actions でビルドします（[リリースワークフロー](../../.github/workflows/release.yml)）。ほかの場所でビルドしたファイルには署名しません。同梱の libarchive WebAssembly は、バージョンを固定しハッシュを照合したソースから[別のワークフロー](../../.github/workflows/libarchive-wasm.yml)でビルドします。
- **チームの役割**：
  - コミットとレビュー：[Zeke Gan](https://github.com/ZekeGan)
  - 承認（署名のたびに手動で承認）：[Zeke Gan](https://github.com/ZekeGan)
- **プライバシーポリシー**：This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.（ユーザー、または本プログラムをインストール・操作する人が明示的に求めない限り、本プログラムは他のネットワークシステムに情報を送信しません。）M:orph がウェブサイトに接続するのは、情報を検索・取り込むとき（名前での検索や、URL からの表紙の追加など）だけです。テレメトリーや自動アップデート確認はありません。

## 不具合の報告

不具合や提案は [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues) へお願いします。M:orph と Windows のバージョン、再現手順、スクリーンショットを添えてください。ユーザー名などが分かる個人パスは隠し、非公開コレクションや再配布権のないファイルは添付しないでください。セキュリティ上の問題は [SECURITY.md](../../SECURITY.md) に沿って非公開で報告してください。

## プロジェクトの状況

現在のバージョンは **0.44.0-beta.1**（1.0 前の公開ベータ版）です。使い始める前に、ご自身でバックアップを取るか内蔵バックアップ機能を使うことをおすすめします。方針・仕様・最終確認は作者が主導し、実装は AI の補助で進めています。

[変更履歴](../../CHANGELOG.md) · [ユーザーガイド](USER_GUIDE.ja.md) · [コントリビュート](../../CONTRIBUTING.md) · [開発ドキュメント](../README.md)
