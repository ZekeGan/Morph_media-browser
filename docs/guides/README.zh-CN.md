<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/morph-mark-dark.svg">
    <img src="../brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · 简体中文 · <a href="README.ja.md">日本語</a>
</p>

**用自己喜欢的布局浏览文件夹。**

M:orph 是一款 Windows 软件，适合用来浏览漫画、小说、相册、音乐、视频和游戏文件夹。你可以为它们添加封面、标签和评分，并自定义每张卡片显示的内容。

<table>
  <tr>
    <td width="33%" align="center"><img src="../images/01-main-card.png" alt="卡片视图"><br><sub><b>卡片视图</b></sub></td>
    <td width="33%" align="center"><img src="../images/02-table.png" alt="表格视图"><br><sub><b>表格视图</b></sub></td>
    <td width="33%" align="center"><img src="../images/03-tree.png" alt="树状图视图"><br><sub><b>树状图视图</b></sub></td>
  </tr>
</table>

截图为英文界面，软件语言可以在设置中切换成简体中文。

## 功能

- **三种视图**：提供卡片、表格和树状图三种视图，可以随时切换。
- **集中显示所有作品**：如果文件夹有很多层，可以切换到“所有作品”，把不同层级的作品列在一起，不用一层一层点开。
- **自定义卡片**：在画布上自由编辑卡片，加入自己的封面、标题、标签和评分，并调整位置、大小和颜色。游戏、书籍、音乐和视频可以分别使用不同的布局。
- **自定义字段**：可以添加文字、标签、单选、数字、日期和网址等字段，并用这些字段排序和搜索。
- **快速搜索**：按 `Ctrl+K` 即可搜索文件夹名称、路径和字段内容，也支持条件搜索。例如输入 `score:>=4`，可以找出 `score` 字段为 4 分及以上的作品。
- **文件总览**：集中显示当前文件夹和所有子文件夹里的文件，并可按文件类型筛选。
- **从网站导入信息**：输入作品名称或粘贴网址，即可获取封面、作者、标签等信息。导入前可以先预览，再选择需要的内容，不会覆盖你自己填写的内容。

## 支持的内容

M:orph 会自动判断文件夹的类型，你也可以手动指定。

### 漫画与图片

- 支持单页、双页和条漫模式，可以设置阅读方向，并会记住阅读进度。
- 可以直接打开 CBZ、CBR 和 CB7 漫画文件，不需要先解压，看完一本后可以接着看下一本。
- 图片可以用瀑布流、缩略图或列表显示，打开后可以放大查看细节。

### 小说

- 支持 TXT 和 EPUB，可以选择横排或竖排，并调整字体、字号、行距和背景颜色。
- 提供目录、书签和全文搜索功能。
- 自动识别中文、日文和韩文的文字编码，减少乱码问题。

### 音乐

- 音乐文件夹会以专辑页面显示，并自动读取歌名、艺术家和曲目顺序。
- 可以将不同文件夹的音乐和视频加入同一个播放队列，浏览其他文件夹时不会中断播放。
- 提供播客模式，会记住每期节目的播放进度。

### 视频

- 视频长度超过 5 分钟时，会自动记住观看进度，下次打开就能从上次的位置继续播放。
- 支持 SRT、VTT、ASS 和 SSA 字幕，以及 MKV 和 WebM 的内嵌文字字幕。ASS 和 SSA 只会显示文字，不支持特效。
- 可以调整字幕的时间、大小和颜色。

### 游戏

- 可以识别 Unity、Ren'Py、RPG Maker 等常见的游戏引擎。如果没有识别出来，也可以手动将文件夹设为游戏。
- 设置启动文件后，可以直接从卡片或详情页启动游戏，并记录游玩时间。通过 Locale Emulator 或 Steam 启动时，不会记录游玩时间。
- 可以搭配 Locale Emulator 启动日文游戏，或搭配 Flash 播放器打开 Flash 游戏。这些程序需要自行安装。

## 操作演示

### 编辑卡片布局

打开布局编辑器 → 将封面和字段拖到画布上 → 预览并保存。

![编辑卡片布局的操作演示](../images/demo-editor.gif)

### 切换视图

卡片 → 表格 → 树状图，点击文件夹即可预览内容。

![切换三种视图并预览文件夹内容](../images/demo-views.gif)

## 界面主题

除了默认的深色主题，还有两种主题可以选择。

<table>
  <tr>
    <td width="50%" align="center"><img src="../images/06-theme-glass.png" alt="雾白玻璃主题"><br><sub><b>雾白玻璃</b></sub></td>
    <td width="50%" align="center"><img src="../images/07-theme-paper.png" alt="暖纸墨橘主题"><br><sub><b>暖纸墨橘</b></sub></td>
  </tr>
</table>

## 开始使用

1. 到 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 下载**安装版**或**便携版**。安装版不需要管理员权限，便携版解压后运行 `Morph.exe` 即可使用。
2. 点击左下角的“新增项目”，选择要浏览的文件夹。
3. 创建完成后就可以开始浏览。如果想修改卡片外观，请点击工具栏上的“版面”。

软件目前没有数字签名，第一次运行时可能会出现 Windows SmartScreen 警告，请点击“更多信息 → 仍要运行”。

详细的操作步骤、备份和还原方法，请参考[使用指南（繁体中文）](USER_GUIDE.zh-TW.md)。

## 文件安全与隐私

- **不会改动你的文件**：M:orph 不会移动、重命名或删除你原有的文件和文件夹。添加项目后，软件会在扫描到的每个文件夹里创建一个名为 `.morph` 的隐藏文件夹，用来保存封面和标签等数据。
- **保护游戏文件**：识别为游戏的文件夹，只会在最外层创建 `.morph`，不会在里面的子文件夹写入任何数据。没有识别出来的游戏会被当作普通文件夹，子文件夹里也会创建 `.morph`，建议手动将它设为游戏。
- **不会自动联网**：只有在你搜索网站、导入信息、测试密钥或检查新版本时，软件才会联网。
- **数据可以随文件夹带走**：封面、标签和评分都保存在 `.morph` 里，将文件夹移到其他硬盘或电脑后，重新添加项目就能继续使用。游玩时间、视频观看进度和播客播放进度只保存在当前这台电脑上。

## 支持范围

- **操作系统**：Windows x64，需要 WebView2（Windows 11 已内置）。目前没有 macOS 和 Linux 版本。
- **界面语言**：简体中文、繁体中文、英文、日文和西班牙文。
- **图片**：JPG、PNG、GIF、WebP、BMP、AVIF。不支持 HEIC、RAW 和 TIFF。
- **文档与压缩文件**：TXT、EPUB、PDF、Markdown、ZIP／CBZ、RAR／CBR、7z／CB7。不支持加密的压缩文件。
- **视频**：建议使用 MP4（H.264）或 WebM。HEVC、AC3／DTS 音频和多数 MKV 文件可能无法播放，可以改用外部播放器打开。不支持切换音轨。

M:orph 是本地浏览工具，不提供作品下载、手机同步、流媒体播放或视频转码功能。

### 支持导入的网站

| 类型 | 网站 |
| --- | --- |
| 漫画、动画 | AniList、Bangumi、MangaDex、MangaUpdates、Kitsu、nhentai、E-Hentai／ExHentai＊、Hitomi＊ |
| 游戏、同人作品 | Steam、VNDB、DLsite、SteamGridDB（需要密钥）、itch.io＊、BOOTH＊ |
| 书籍、小说 | Open Library、Google Books、小説家になろう、カクヨム＊ |
| 音乐、影视 | MusicBrainz、Apple Music、Deezer、TMDB（需要密钥） |
| 图片、其他 | Wikimedia Commons、Wikidata、Pixiv＊、Danbooru＊、一般网页＊ |

标有＊的网站只能用网址导入，其他网站也可以用名称搜索。网站改版或限制流量时，可能会暂时无法使用。

## 许可协议

本项目采用 [GNU GPL v3 或更高版本](../../LICENSE)许可，Copyright © 2024–2026 Zeke Gan。官方版本免费提供，并且只在 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 发布。

- ✅ 可以免费使用、修改和分享。
- ✅ 如果要分发修改后的版本，必须以相同的许可协议公开源代码。
- ❌ 许可范围不包括“M:orph”的名称和标志，详情请参考 [TRADEMARK.md](../../TRADEMARK.md) 和 [NOTICE.md](../../NOTICE.md)。

## 反馈问题

如果遇到问题或有任何建议，欢迎到 [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues) 反馈，并附上 M:orph 版本、Windows 版本、复现步骤和截图。截图中如果有私人的文件夹路径，请先遮住，也不要上传私人收藏或未经授权的文件。安全漏洞请按照 [SECURITY.md](../../.github/SECURITY.md) 的说明私下报告。

## 项目状态

当前版本为 **0.46.0-beta.1**，仍处于测试阶段，建议使用前先备份重要数据。内置的备份功能只会备份软件设置和 `.morph` 里的数据，不包含媒体文件。

本项目由作者负责规划和验收，并使用 AI 协助开发。

[更新日志](../../CHANGELOG.md) · [使用指南（繁体中文）](USER_GUIDE.zh-TW.md) · [开发文档](../README.md)
