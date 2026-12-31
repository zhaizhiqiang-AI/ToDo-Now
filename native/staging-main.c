// macOS arm64 预发入口。仅链接本项目已核验的 Electron 44 框架。
// 参数须在 ElectronMain 处理 Chromium 用户目录、日志等开关之前检查。
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern int ElectronMain(int argc, char **argv);

static int finder_token(const char *s) {
    if (strncmp(s, "-psn_", 5) != 0) return 0;
    const char *start = s + 5;
    size_t n = strspn(start, "0123456789");
    if (!n || start[n] != '_') return 0;
    start += n + 1;
    return *start && start[strspn(start, "0123456789")] == '\0';
}

int main(int argc, char **argv) {
    int has_finder = 0;
    const char *tool = NULL;
    for (int i = 1; i < argc; i++) {
        if (!has_finder && finder_token(argv[i])) {
            has_finder = 1;
        } else if (!tool && (!strcmp(argv[i], "--clip") || !strcmp(argv[i], "--quota") ||
                   !strcmp(argv[i], "--music") || !strcmp(argv[i], "--focus") || !strcmp(argv[i], "--aihubmix") ||
                   !strcmp(argv[i], "--codex-once") || !strcmp(argv[i], "--codex-live"))) {
            tool = argv[i];
        } else {
            fputs("预发包拒绝非工具参数或重复参数。\n", stderr);
            return 2;
        }
    }
    // GUI 入口不向框架传递宿主的 Node 启动选项或搜索路径。
    unsetenv("NODE_OPTIONS");
    unsetenv("NODE_PATH");
    unsetenv("ELECTRON_RUN_AS_NODE");
    return ElectronMain(argc, argv);
}
