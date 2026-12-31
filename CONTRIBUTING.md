# 参与 ToDo Now

欢迎用中文或英文提交问题与改动。请先说明你在做什么、预期看到什么、实际发生了什么。附上 macOS 主版本、芯片类型、应用版本和复现步骤即可。

**只使用虚构的样本。** 不要公开管理密钥、登录凭据、账号额度、对话、剪贴板内容、完整日志或本机绝对路径。涉及安全问题时，请先查看仓库的 Security 页面是否提供私密报告入口，不要把敏感细节贴到公开 Issue。

## 验证改动

按[构建指南](docs/独立运行准备.md)准备环境，在仓库根目录执行以下检查。

```sh
npm run build:music-helper
npm run check:music-helper
npm test
```

涉及渲染时，另用 `npm run smoke` 复查。预发包构建后可运行 `npm run test:staging:ui`，使用合成数据验证渲染和状态切换。不要批量运行 `scripts/check-*.js`，部分手工验收命令会主动写入系统剪贴板或注册全局快捷键。

提交时写明修改范围、复现步骤、已运行的测试和仍未验证的部分。请保留原有署名，不提交构建目录、原生二进制、密钥或运行时数据。

## English

Issues and pull requests are welcome in Chinese or English. Include steps, expected and actual behavior, macOS major version and chip type. Use synthetic examples. Keep credentials, account details, clipboard contents, private paths and raw logs out of public reports. Run the checks above and distinguish isolated tests from live verification. Some manual trial scripts interact with the system clipboard or global shortcuts. Do not run every script indiscriminately.
