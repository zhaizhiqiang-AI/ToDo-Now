[![ToDo Now · 把常用工具收进 Mac 刘海。图中为合成的 Codex 额度。](docs/media/hero.png)](docs/media/usage.png)

<p align="center">
  <strong>简体中文</strong>　 /　 <a href="README.en.md">English</a>　　 ·　　 <a href="docs/独立运行准备.md">构建指南</a>　　 ·　　 <a href="PRIVACY.md">隐私说明</a>　　 ·　　 <a href="CHANGELOG.md">版本记录</a>
</p>

# ToDo Now

写代码时，抬眼就能看到 Codex 还剩多少额度。把指针移到刘海上，查看每个周期的重置时间。移开指针，面板随即收起，编辑器还在原处。

**0.1.0 是面向 Apple Silicon Mac 的开源预览版。** 界面为简体中文。首次启动无需账号，联网查询、剪贴板自动采集和外部播放控制都由你单独开启。

## 一眼看余量，展开看时间

[收起时](docs/media/compact.png)，在线读数只保留一个图标和百分比。上图里，5 小时额度剩余 64%，7 天额度剩余 82%，所以刘海显示 **64%**。它取有效周期里较低的剩余比例。会话上下文用量单独计算。

有官方 Codex 登录时，可以手动查一次，也可以在本次运行中每 5 分钟刷新。无需填写 OpenAI API 密钥。想先看效果，点「查看模拟」即可。本地快照、事件上报和模拟读数都标明来源。

## 另外三个随手可用的工具

![剪贴板收藏、手动选择的本地音频、25 分钟番茄钟](docs/media/tools.png)

| 工具 | 可以先试试 |
| --- | --- |
| [剪贴板](docs/media/clipboard.png) | 暂存一条命令，点星标收藏。按类型筛选文字、链接和 PNG，按空格预览。需要时可启用 ⌘⇧V 或 ⌘⌥⇧V 唤起搜索。 |
| [音乐](docs/media/sound.png) | 选择本地音频，在面板里切歌、播放或拖动进度。播放队列随退出清空。 |
| [专注](docs/media/focus.png) | 选 25 分钟或自定时长，收起后看进度。时间到了，刘海会提醒你休息。 |

所有图片都来自应用的隔离窗口。额度、文字与音频文件名为示例，播放器使用合成静音片段。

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
