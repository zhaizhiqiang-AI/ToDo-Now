[![ToDo Now · Four tools tucked into your Mac’s notch. Sample Codex data.](docs/media/hero-en.png)](docs/media/usage.png)

<p align="center">
  <a href="README.md">简体中文</a>　 /　 <strong>English</strong>　　 ·　　 <a href="PRIVACY.md">Privacy</a>　　 ·　　 <a href="CONTRIBUTING.md">Contributing</a>　　 ·　　 <a href="LICENSE">MIT</a>
</p>

# ToDo Now

Check your remaining Codex quota without leaving the editor. Hover over the top of your Mac’s screen to see when each limit resets. Move away and the panel folds back into the notch.

**0.1.0 is a source preview for Apple Silicon Macs.** The app interface is in Simplified Chinese. You can explore it without an account. Network queries, clipboard capture and external player controls each require a separate opt-in.

## Read the smaller number

The [compact view](docs/media/compact.png) shows the lowest **remaining** percentage among active Codex windows. In the example above, the five-hour window has 64% left and the weekly window has 82% left. The notch shows **64%**. Chat context usage is a separate metric.

Use your existing official Codex login for a one-time check or refresh every five minutes during this run. No OpenAI API key is required. Local snapshots, forwarded events and demo values carry source labels.

## Three more tools, one hover away

![Clipboard history, local audio controls, and a Pomodoro timer](docs/media/tools.png)

| Tool | Try this |
| --- | --- |
| [Clipboard](docs/media/clipboard.png) | Save a command, favorite it, or filter by text, links and PNG images. Press Space to preview an item. Optionally assign ⌘⇧V or ⌘⌥⇧V to open search. |
| [Music](docs/media/sound.png) | Choose local files, skip tracks and seek within a track. The queue lasts until you quit. |
| [Focus](docs/media/focus.png) | Start a 25-minute Pomodoro or set a custom duration. Fold the panel and get a reminder when your break is due. |

Screenshots show isolated app windows with synthetic values, sample text and a silent audio fixture.

## Build from source

Use macOS 13+, native arm64 Node.js 22.12+, npm and Apple Command Line Tools. This preview ships as source. There is no notarized installer.

```sh
git clone https://github.com/zhaizhiqiang-AI/ToDo-Now.git
cd ToDo-Now
npm install --include=dev
node node_modules/electron/install.js
npm run build:music-helper
npm test
npm start
```

In the development preview, hover at the top center of your screen. Choose **AI 额度 → 查看模拟** to explore sample values, or **专注 → 试跑 10 秒** for a ten-second timer. Esc backs out or folds the panel.

For **live Codex quota**, quit the development preview and build a local app.

```sh
npm run build:staging:usage
npm run verify:staging:usage
open "dist/staging-arm64-daily23/ToDo Now.app"
```

With an existing login in a supported official Codex client, choose **AI 额度 → Codex**. Select **查询一次** for a single check or **每 5 分钟刷新** for periodic checks. **停止并清除** stops the session. Locking the screen, sleep or a failed query stops refreshes until you opt in again.

## Privacy and limits

Clipboard history and favorites stay in memory for this run. Capture continues while the panel is folded. Stop capture before copying sensitive information as filters cannot catch every secret. Read the [data flow notes](PRIVACY.md) before enabling optional integrations.

The public build was tested with isolated profiles and synthetic inputs. Live Codex checks and automatic refreshes have been observed on one development Mac. Live AIHubMix balances, Apple Music and Spotify control, cross-app PNG paste and focus return, multi-display behavior and long-running sessions still need verification.

[Contribute](CONTRIBUTING.md) · [Report a reproducible issue](https://github.com/zhaizhiqiang-AI/ToDo-Now/issues) · [Credits](NOTICE.md) · [MIT license](LICENSE)
