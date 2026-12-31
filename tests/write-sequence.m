// 仅供另行批准的 Electron 写入测试。只提供系统变更编号，不读内容或格式，不修改板。
#import <AppKit/AppKit.h>
#include <node_api.h>
#include <stdlib.h>
#include <string.h>

static napi_value stop(napi_env env) {
    napi_throw_error(env, NULL, "sequence-unavailable");
    return NULL;
}

static napi_value sequence(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        const char *mode = getenv("TODO_NOW_WRITE_TRIAL");
        size_t argc = 1;
        napi_value arg;
        if (!mode || (strcmp(mode, "authorized-system-pair") && strcmp(mode, "authorized-paste-pair") &&
                      strcmp(mode, "authorized-text-check") && strcmp(mode, "authorized-png-only")) || ![NSThread isMainThread] ||
            napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) || argc) return stop(env);
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        if (!board) return stop(env);
        if (@available(macOS 15.4, *)) {
            if (board.accessBehavior == NSPasteboardAccessBehaviorAlwaysDeny) return stop(env);
        }
        NSInteger changed = board.changeCount;
        napi_value result;
        if (changed < 0 || changed > 9007199254740991LL ||
            napi_create_int64(env, changed, &result)) return stop(env);
        return result;
    }
}

NAPI_MODULE_INIT() {
    (void)exports;
    napi_value fn;
    if (napi_create_function(env, "sequence", NAPI_AUTO_LENGTH, sequence, NULL, &fn)) return stop(env);
    return fn;
}
