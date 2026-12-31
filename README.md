![ToDo Now · Mac 刘海效率面板。示例余量显示在 MacBook 的刘海上。](docs/media/silver/00-cover.png)

<p align="center">
  <strong>简体中文</strong>　 /　 <a href="README.en.md">English</a>　　 ·　　 <a href="#从源码开始">从源码运行</a>　　 ·　　 <a href="docs/media/silver/07-overview.png">功能总览</a>　　 ·　　 <a href="PRIVACY.md">隐私说明</a>　　 ·　　 <a href="CHANGELOG.md">版本记录</a>
</p>

# ToDo Now

写代码时，抬眼就能看到 Codex 还剩多少额度。把指针移到 Mac 刘海，还能找回刚才的命令、换首歌，或开始一轮专注。移开指针，面板就收起来。

**v0.1.0 源码预览**　·　macOS 13+　·　Apple Silicon　·　[MIT](LICENSE)

界面为简体中文，首次体验无需账号。联网查询、剪贴板自动采集和外部播放器控制都需单独开启。

## 收起看余量，展开看时间

[![刘海收起时只显示 Codex 图标和 64% 的示例余量。点击查看展开效果。](docs/media/silver/01-compact.png)](docs/media/silver/02-expanded.png)

5 小时额度剩 64%，7 天额度剩 82%。刘海显示两个有效周期中较低的 **64%**。把指针移上去，就能看到各自的重置倒计时。[查看展开大图](docs/media/silver/02-expanded.png)

[![Codex 额度面板，5 小时和 7 天两个周期分别显示余量和重置时间。](docs/media/silver/03-usage.png)](docs/media/usage.png)

在本地构建的应用里，可以通过已登录的官方 Codex 查询一次，也可以选择每 5 分钟刷新，仅本次运行有效。无需填写 OpenAI API 密钥。想先看效果，点「查看模拟」即可。会话上下文用量单独计算，本地快照、事件上报和模拟读数都标明来源。

## 找回刚才那条命令

[![剪贴板里可以搜索已保存的命令、按类型筛选和收藏。](docs/media/silver/04-clipboard.png)](docs/media/clipboard.png)

手动存一段文字，或主动开启自动采集。按类型筛选文字、链接和 PNG，按空格预览。常用的内容可以点亮星标。也可以设置 ⌘⇧V 或 ⌘⌥⇧V 直接唤起搜索。

## 换首歌，开始一轮专注

[![本地音乐面板提供上一首、播放或暂停、下一首和进度条。](docs/media/silver/05-sound.png)](docs/media/sound.png)

选好本地音频，直接在刘海里暂停、切歌或拖动进度。播放队列随应用退出清空。

[![番茄钟选中 25 分钟，可切换预设或自定时长。](docs/media/silver/06-focus.png)](docs/media/focus.png)

给手上的事留 25 分钟，或自定时长。开始后收起面板，仍然能看进度。时间到了，刘海会提醒你休息。

*点击功能图可查看对应界面。设备与静物为 AI 生成的概念图，应用面板取自隔离环境。额度、文字和曲名均为示例，音频为合成静音片段。ToDo Now 目前仅适用于 Mac。*

## 从源码开始

需要 macOS 13 或更高版本、原生 arm64 Node.js 22.12+、npm 和 Apple Command Line Tools。此版本提供源码，尚无经过 Developer ID 签名和公证的安装包。

```sh
git clone https://github.com/zhaizhiqiang-AI/ToDo-Now.git
cd ToDo-Now
npm install --include=dev
node node_modules/electron/install.js
npm run build:music-helper
npm test
npm start
```

启动开发预览后，把指针移到屏幕顶部中央。试试「专注 → 试跑 10 秒」或「剪贴板 → 示例」。按 Esc 返回或收起。右上角电源按钮可退出应用。

**要接入 Codex**，请退出开发预览，在项目目录中构建本地应用。

```sh
npm run build:staging:usage
npm run verify:staging:usage
open "dist/staging-arm64-daily23/ToDo Now.app"
```

确认官方 Codex 已在本机登录，打开「AI 额度 → Codex」选择查询频率。点击「停止并清除」即可停用。锁屏、休眠或查询失败后需重新开启。[查看构建要求和排错方法](docs/独立运行准备.md)

## 你决定哪些数据可以进入面板

- 剪贴板历史和收藏只在本次运行的内存中保留。自动采集开启后，收起面板仍会读取新的内容。应用无法识别所有密码，请在复制敏感内容前停止采集。
- 可在「显示设置」单独隐藏 Codex，或让可选账户余额只出现在展开页。AIHubMix 余额查询需要单独确认并使用管理密钥。请勿将密钥写入仓库或问题报告。
- [隐私与数据流](PRIVACY.md)说明哪些操作会联网、保存什么，以及如何停用。

## 0.1 的验证范围

在 Apple Silicon Mac 上验证了本地构建、启动、额度展示、剪贴板操作、播放器界面与计时。公开源码回归使用隔离目录和合成数据。开发期间，真实 Codex 查询和定时刷新已在一台 Mac 上验证。不同账号、客户端和系统版本仍需实测。

AIHubMix 真实余额、Apple Music 与 Spotify 的[外部控制](docs/音乐助手构建与验证.md)、跨应用 PNG 粘贴与回焦、多屏及长时间运行仍在验证中。请参阅[已知限制](CHANGELOG.md)。

## 参与项目

欢迎[提交可复现的问题](https://github.com/zhaizhiqiang-AI/ToDo-Now/issues)或阅读[贡献指南](CONTRIBUTING.md)。提供示例时请使用虚构内容。

ToDo Now 基于 [TO-DO Panel](https://github.com/xiaopu-ai/TO-DO-Panel) 的顶部窗口等工作开发，剪贴板交互参考了 [NotchTodo](https://github.com/chusimin/notch-todo)。感谢两组作者。[来源与致谢](NOTICE.md) · [MIT 许可](LICENSE)
