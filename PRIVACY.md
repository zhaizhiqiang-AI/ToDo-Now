# 哪些数据会离开这台 Mac？

[项目首页](README.md) · [English summary](#english-summary)

启动后，你可以在没有账号的情况下使用专注计时、手动保存文字或选择本地音频。网络查询、系统剪贴板自动采集、全局快捷键和外部播放器控制需要分别主动启用。

## 额度与余额

**Codex**　选择在线查询后，ToDo Now 在固定位置查找并核验官方程序签名。官方程序以已有登录运行，通过本机标准输入输出接收额度查询。它可能联网、更新自己的认证状态或运行记录。ToDo Now 只请求额度，不发起模型对话。展示用的额度比例、周期、更新时间和重置时间留在本次运行的内存中。可选的每五分钟刷新在退出、锁屏、休眠、隐藏 Codex 或查询失败后停止。[传输代码](main/codex-transport.js) · [刷新逻辑](main/codex-account.js)

**本地输入**　手动启用的事件接收器需要调用方另行转发允许的事件。开启接收只表示已准备好接收数据。离线快照命令可将经过校验的数值保存到应用目录，退出后文件仍可能存在。有效期只限制展示时间。不要把原始会话、密钥或带个人路径的日志交给快照命令。[事件处理](main/usage-hook.js) · [快照处理](main/usage-input.js)

**AIHubMix**　仅在独立输入窗口确认后，应用使用管理密钥向 `https://aihubmix.com/api/user/self` 请求账户余额。管理密钥可能具有超出余额查询的能力。无需使用这项功能即可正常体验应用。输入窗口打开时会停止本应用的自动采集，但不会清理系统剪贴板或其他工具的历史。单次查询结束后应用释放密钥引用，可选的连续查询在本次运行中保留密钥引用，最长一小时。应用不把在线查询密钥写入偏好或快照。该路径使用模拟响应验收，尚未用真实余额验证。[请求与停用逻辑](main/account-query.js)

## 剪贴板

- 手动保存和主动粘贴不需要开启自动采集。开启后会读取当前内容作为比对基线，随后采集新文本、链接或 PNG。橙点亮起时，换页或收起面板仍会继续采集。
- 会过滤可识别的敏感格式与文件引用。普通文本里的密码、验证码、令牌与私人信息可能无法识别。复制前请先点「停止采集」。
- 本次历史和收藏保存在内存中。停止采集后可在面板分别清除普通项和收藏，退出也会清空。点击复制会覆盖系统剪贴板，系统或其他工具可能保留或同步内容。
- 全局快捷键只唤起搜索，不会模拟粘贴。请自行在目标应用粘贴。[采集实现](main/clipboard-capture.js)

## 播放与计时

本地播放只处理你选择的文件。队列、计时进度和专注轮次随进程结束。可选的[播放器助手](native/music-transport.m)只给已运行且已有权限的 Apple Music 或 Spotify 发送上一首、播放或暂停、下一首命令。播放器本身可能访问网络。单独使用「唤起播放器」会尝试打开指定应用。

## 本地文件

| 运行方式 | 数据位置 |
| --- | --- |
| 开发预览 | 工程内 `.runtime/preview/` |
| 便携构建 | 应用旁的 `.todo-now/preview/` |
| 本地预发构建 | `~/Library/Application Support/local.todonow.staging/profile/` |

显示偏好和用户提供的快照可跨重启保留。运行目录也可能包含 Electron 缓存、锁文件及诊断信息。不要将整个运行目录、调试日志或未经检查的截图发到公开仓库。

## English summary

The app works without an account. Live Codex checks use the signed local Codex client and its current login. Online AIHubMix checks send a management key to the provider only after confirmation. Repeating queries keep the key in memory for up to one hour. Local snapshot files and display preferences may outlive the process.

Capture reads the current clipboard as a baseline, then watches for changes even when folded. Stop capture before copying passwords or personal data. History and favorites stay in memory for this run. Copying an item replaces the system clipboard, which may sync across devices. External playback controls require a running player and existing permission. Never upload profiles, logs, credentials or unredacted screenshots to a public issue.
