<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/morph-mark-dark.svg">
    <img src="../brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · 简体中文 · <a href="README.ja.md">日本語</a>
</p>

**不用挪动本地文件，用自己顺眼的布局逛文件夹。**

M:orph 是给 Windows 用的本地文件夹浏览器。漫画、小说、相册、影音或游戏都留在原来的文件夹就好，不用重新整理或改名，就能补上封面、标签和评分，也能自己调整卡片排版。

## 功能

- **切换浏览方式**：同一份收藏可以用卡片、表格或树状图来逛，每个项目各自记住筛选和排序。
- **自己调卡片布局**：封面、标题、标签、评分都能拖进画布调整，直接用你的文件夹实时预览。
- **在软件里直接查看和打开**：内置看图、读漫画和小说、播放音乐和带字幕的视频，也能配置游戏启动方式（含 Locale Emulator、Flash）。
- **需要时再联网查资料**：搜名字或粘贴网址后先预览，只挑要补的字段导入，不会全部覆盖。
- **三种主题与五种语言**：内置深色经典、雾白玻璃、暖纸墨橘，以及简中、繁中、英、日、西界面。

## 操作演示

演示和预览截图均为英文界面，可在设置里切换成简体中文。

### 自己调卡片布局

打开版面编辑器 → 拖进封面与字段 → 用真实数据预览并保存。

![版面编辑器操作演示](../images/demo-editor.gif)

### 同一份收藏，换方式逛

卡片 → 表格 → 树状图，点开直接预览内容。

![切换卡片、表格与树状图并预览内容](../images/demo-views.gif)

## 界面预览

<table>
  <tr>
    <td width="33%" align="center"><img src="../images/01-main-card.png" alt="卡片模式"><br><sub><b>卡片模式</b></sub></td>
    <td width="33%" align="center"><img src="../images/02-table.png" alt="表格模式"><br><sub><b>表格模式</b></sub></td>
    <td width="33%" align="center"><img src="../images/03-tree.png" alt="树状图模式"><br><sub><b>树状图模式</b></sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center"><img src="../images/06-theme-glass.png" alt="雾白玻璃主题"><br><sub><b>雾白玻璃</b></sub></td>
    <td width="50%" align="center"><img src="../images/07-theme-paper.png" alt="暖纸墨橘主题"><br><sub><b>暖纸墨橘</b></sub></td>
  </tr>
</table>

## 开始使用

1. 到 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 下载 Windows **安装版**（`Morph-Setup-*.exe`，不用管理员权限）或 **便携版**（`Morph-Portable-*.exe`，双击即用）。第一次打开若弹出 Windows SmartScreen，点“更多信息 → 仍要运行”。
2. 点左下角“新增项目”，选你的收藏文件夹。
3. 开始浏览文件，想改外观就从工具栏打开版面编辑器。

详细步骤、数据存放位置、备份与问题恢复，见 [5 分钟使用指南（繁体中文）](USER_GUIDE.zh-TW.md)。

## 三个承诺

1. **不动原始文件。** 不会主动移动、改名或删掉你原本的文件和文件夹。
2. **不写进游戏文件夹。** 检测到游戏主目录会自动避开，不会在里面建 `.morph` 或写入任何文件。
3. **数据跟着文件夹走，平时不联网。** 封面和标签都存在各文件夹里的 `.morph` 隐藏目录，拷到别的硬盘也能直接接着用。只有你主动上网查资料或下载封面时才会联网。

## 支持范围

- 目前只提供 **Windows x64** 版本，还没有 macOS 和 Linux 的打包文件。
- 内置支持常见图片、CBZ/CBR/ZIP/7z 压缩包、TXT/EPUB、PDF、Markdown 及常见音视频格式。遇上播不了的视频编码，可以改用外部播放器打开。
- 网站资料来源：Steam、DLsite、VNDB、Bangumi、AniList、E-Hentai/ExHentai、Hitomi、Pixiv、MusicBrainz、Open Library、Wikimedia Commons（受各站改版、锁区或 API 密钥设置影响，部分来源有时会暂时获取不到）。

## 许可协议

[GNU GPL v3 或更新版本](../../LICENSE)，Copyright © 2024–2026 Zeke Gan。

- ✅ 可以免费使用、修改与分享。
- ✅ 修改后若对外分发，衍生版本须以相同协议公开源代码。
- ❌ “M:orph”名称与标志不在授权范围内，见 [TRADEMARK.md](../../TRADEMARK.md) 与 [NOTICE.md](../../NOTICE.md)。

## 代码签名政策

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).（申请中：获批前发布的文件尚未签名。）

- **签名范围**：只签本项目 [Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 上的 Windows 安装版与便携版。这些文件由 GitHub Actions 从打了 tag 的源码构建（[发布流程](../../.github/workflows/release.yml)），在其他地方构建的文件一律不签。内置的 libarchive WebAssembly 由[另一个流程](../../.github/workflows/libarchive-wasm.yml)从固定版本、核对过哈希的源码构建。
- **团队角色**：
  - 提交与审查：[Zeke Gan](https://github.com/ZekeGan)
  - 批准（每次签名都由人工批准）：[Zeke Gan](https://github.com/ZekeGan)
- **隐私政策**：This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.（除非用户或安装、操作本程序的人明确要求，本程序不会将任何信息传输到其他网络系统。）M:orph 只在你搜索或导入网站信息时才联网（例如按名称搜索，或从网址添加封面）；没有遥测，也不会自动检查更新。

## 反馈问题

遇到 Bug 或有建议请到 [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues) 提交，附上 M:orph 版本、Windows 版本、复现步骤和截图。记得隐去个人文件夹路径，也不要上传私密收藏或未授权文件。安全漏洞请按 [SECURITY.md](../../SECURITY.md) 私下反馈。

## 项目状态

当前版本是 **0.44.0-beta.1**（公开测试版，还没到 1.0），使用前建议先留一份备份或用内置备份功能。产品方向、需求与验收由作者主导，代码开发由 AI 协助完成。

[更新记录](../../CHANGELOG.md) · [使用指南（繁中）](USER_GUIDE.zh-TW.md) · [贡献方式](../../CONTRIBUTING.md) · [开发文档](../README.md)
