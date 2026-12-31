// 仅供 arm64 预发包内的两个固定用量命令。GUI 入口不接受这些参数。
#include <CommonCrypto/CommonDigest.h>
#include <crt_externs.h>
#include <fcntl.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

// 与项目内 Electron 44.0.0 macOS 原生入口相同。先检查框架是否允许 Node 模式。
// C++ 符号为 electron::fuses::IsRunAsNodeEnabled()。更换框架时必须重新核对 ABI。
extern bool IsRunAsNodeEnabled(void) __asm__("__ZN8electron5fuses18IsRunAsNodeEnabledEv");
extern int ElectronInitializeICUandStartNode(int argc, char **argv);

// 构建时固定所使用的 JS 和包清单。移动应用不改变这些文件的相对路径。
static const struct { const char *name; unsigned char digest[CC_SHA256_DIGEST_LENGTH]; } files[] = {
#include <usage-files.h>
};

static int intact(const char *base, size_t index) {
    char file[PATH_MAX], actual[PATH_MAX];
    int n = snprintf(file, sizeof(file), "%s/%s", base, files[index].name);
    if (n <= 0 || n >= (int)sizeof(file) || !realpath(file, actual) || strcmp(file, actual)) return 0;
    int fd = open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return 0;
    struct stat s;
    unsigned char data[65536], digest[CC_SHA256_DIGEST_LENGTH];
    int ok = !fstat(fd, &s) && S_ISREG(s.st_mode) && s.st_nlink == 1 &&
        (s.st_uid == getuid() || s.st_uid == 0) && !(s.st_mode & 06022) &&
        s.st_size > 0 && s.st_size <= (off_t)sizeof(data) &&
        read(fd, data, sizeof(data)) == s.st_size &&
        CC_SHA256(data, (CC_LONG)s.st_size, digest) &&
        !memcmp(digest, files[index].digest, sizeof(digest));
    close(fd);
    return ok;
}

// 只影响本次进程。不把宿主的 Node 选项、模块搜索目录或日志目标传给框架。
static int prepare_environment(void) {
    const char *home = getenv("HOME");
    if (!home || *home != '/' || !home[1]) return 0;
    for (size_t i = 0; (*_NSGetEnviron())[i];) {
        const char *entry = (*_NSGetEnviron())[i];
        if (!strncmp(entry, "HOME=", 5) || !strncmp(entry, "TMPDIR=", 7)) {
            i++;
            continue;
        }
        const char *eq = strchr(entry, '=');
        if (!eq || eq == entry) return 0;
        char *key = strndup(entry, (size_t)(eq - entry));
        if (!key) return 0;
        int status = unsetenv(key);
        free(key);
        if (status) return 0;
    }
    return !setenv("PATH", "", 1) && !setenv("ELECTRON_RUN_AS_NODE", "1", 1);
}

int main(int argc, char **argv) {
    const bool hook = argc == 3 && !strcmp(argv[1], "hook") && !strcmp(argv[2], "codex");
    const bool snapshot = argc == 3 && !strcmp(argv[1], "snapshot") &&
        (!strcmp(argv[2], "codex") || !strcmp(argv[2], "aihubmix") || !strcmp(argv[2], "provider"));
    if ((!hook && !snapshot) || isatty(STDIN_FILENO)) {
        fputs("预发包用法 todo-now-usage hook codex 或 snapshot codex|aihubmix|provider，标准输入一份 JSON。\n", stderr);
        return 2;
    }
    char executable[PATH_MAX], resolved[PATH_MAX], base[PATH_MAX], script[PATH_MAX];
    uint32_t size = sizeof(executable);
    const char suffix[] = "/Contents/MacOS/todo-now-usage";
    for (int fd = 0; fd < 3; fd++) if (fcntl(fd, F_GETFD) < 0) goto invalid;
    if (!IsRunAsNodeEnabled() || _NSGetExecutablePath(executable, &size) ||
        !realpath(executable, resolved)) goto invalid;
    size_t len = strlen(resolved);
    if (len < sizeof(suffix) || strcmp(resolved + len - sizeof(suffix) + 1, suffix)) goto invalid;
    int n = snprintf(base, sizeof(base), "%.*s/Contents/Resources/app",
                     (int)(len - sizeof(suffix) + 1), resolved);
    if (n <= 0 || n >= (int)sizeof(base)) goto invalid;
    for (size_t i = 0; i < sizeof(files) / sizeof(files[0]); i++) {
        if (!intact(base, i)) goto invalid;
    }
    n = snprintf(script, sizeof(script), "%s/main/%s", base,
                 hook ? "usage-hook.js" : "usage-input.js");
    if (n <= 0 || n >= (int)sizeof(script) || chdir(base) || !prepare_environment()) goto invalid;
    // 不转发原始命令行。只运行包内已核验的两个入口，不接受脚本、路径或调试参数。
    char *args[] = {resolved, "--no-global-search-paths", "--no-addons", script, argv[2], NULL};
    return ElectronInitializeICUandStartNode(5, args);

invalid:
    fputs("用量入口的路径、资源或运行环境不匹配，已停止。\n", stderr);
    return 2;
}
