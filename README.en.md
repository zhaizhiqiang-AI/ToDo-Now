![ToDo Now · A notch panel for Mac. The MacBook notch shows a sample Codex quota.](docs/media/silver/00-cover.png)

<p align="center">
  <a href="README.md">简体中文</a>　 /　 <strong>English</strong>　　 ·　　 <a href="#build-from-source">Build from source</a>　　 ·　　 <a href="docs/media/silver/07-overview.png">Gallery</a>　　 ·　　 <a href="PRIVACY.md">Privacy</a>　　 ·　　 <a href="CHANGELOG.md">Changelog</a>
</p>

# ToDo Now

Glance at your Mac’s notch to check how much Codex quota you have left. Hover to find a command, change tracks or start a focus session. Move the pointer away and the panel folds back into the notch.

**v0.1.0 source preview**　·　macOS 13+　·　Apple Silicon　·　[MIT](LICENSE)

The app and artwork are in Simplified Chinese. You can explore the app without an account. Online queries, clipboard capture and external player controls each require a separate opt-in.

## Glance at your quota, hover for reset times

[![The compact view shows the Codex icon and 64% remaining. Click for the expanded view.](docs/media/silver/01-compact.png)](docs/media/silver/02-expanded.png)

In this example, the five-hour window has 64% left and the weekly window has 82% left. The notch shows the lower remaining percentage, **64%**. Hover to see when each window resets. [View the expanded panel](docs/media/silver/02-expanded.png)

[![The five-hour and weekly Codex limits each have a remaining percentage and reset countdown.](docs/media/silver/03-usage.png)](docs/media/usage.png)

In a locally built app, use your existing official Codex login to check once or refresh every five minutes for this session. No OpenAI API key is required. Select **查看模拟** to explore sample data. Chat context usage is tracked separately. Local snapshots, forwarded events and demo values carry source labels.

## Find that command again

[![Search saved commands, filter by type or star an item in the clipboard.](docs/media/silver/04-clipboard.png)](docs/media/clipboard.png)

Save text manually or enable automatic capture. Filter by text, link or PNG, press Space to preview an item and star your favorites. You can also assign ⌘⇧V or ⌘⌥⇧V to open search.

## Pick a track and start a focus session

[![The local player has previous, pause, next and seek controls.](docs/media/silver/05-sound.png)](docs/media/sound.png)

Choose local audio files, then pause, skip tracks or seek from the notch. The queue clears when you quit.

[![A 25-minute Pomodoro is ready to start, with presets and a custom duration.](docs/media/silver/06-focus.png)](docs/media/focus.png)

Start with 25 minutes or set your own duration. The compact view shows your progress and the notch reminds you when it’s time for a break.

*Click a feature image to see the app interface. The devices and props are AI-generated illustrations. The panels are screenshots from an isolated run with sample quotas, text, track names and silent audio. ToDo Now is currently available only for Mac.*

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
