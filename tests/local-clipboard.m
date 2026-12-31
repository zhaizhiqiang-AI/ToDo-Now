// 仅由独立的本机实测装配。不读旧内容，不清空别人的新内容，不提供任意数据写入接口。
#import <AppKit/AppKit.h>
#include <node_api.h>
#include <string.h>

static NSInteger expected = -1;
static BOOL stopped = NO;
static napi_value fail(napi_env env) {
    stopped = YES;
    napi_throw_error(env, NULL, "本机剪贴板标识变化、不可写或实测未授权，已停止");
    return NULL;
}

static napi_value fixture(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        napi_value arg, result;
        size_t n = 1, size = 0;
        char key[16] = {0};
        const char *approval = getenv("TODO_NOW_BOARD_TRIAL");
        if (stopped || !approval || strcmp(approval, "synthetic-local-only") ||
            ![NSThread isMainThread] ||
            napi_get_cb_info(env, info, &n, &arg, NULL, NULL) || n != 1 ||
            napi_get_value_string_utf8(env, arg, key, sizeof(key), &size) || strlen(key) != size)
            return fail(env);
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        if (!board) return fail(env);
        if (@available(macOS 15.4, *)) {
            if (board.accessBehavior == NSPasteboardAccessBehaviorAlwaysDeny) return fail(env);
        }
        if (expected == -1 ? strcmp(key, "start") != 0 :
            (board.changeCount != expected || !strcmp(key, "start"))) return fail(env);
        if (strcmp(key, "check")) {
            NSString *text = nil;
            NSData *png = nil;
            BOOL concealed = !strcmp(key, "marked");
            if (!strcmp(key,"start")) text = @"ToDo Now · 合成基线";
            else if (!strcmp(key,"alpha")) text = @"ToDo Now · 合成甲";
            else if (!strcmp(key,"beta")) text = @"ToDo Now · 合成乙";
            else if (concealed) text = @"ToDo Now · 合成保护项";
            else if (!strcmp(key,"end")) text = @"ToDo Now · 合成测试结束";
            else if (!strcmp(key,"png")) {
                NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc]
                    initWithBitmapDataPlanes:NULL pixelsWide:32 pixelsHigh:24
                    bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
                    colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:128 bitsPerPixel:32];
                if (!bitmap || !bitmap.bitmapData) return fail(env);
                for (NSInteger i = 0; i < 768; i++) {
                    unsigned char *p = bitmap.bitmapData + 4*i;
                    p[0] = 114; p[1] = i%32 < 16 ? 227 : 170; p[2] = i < 384 ? 203 : 178; p[3] = 255;
                }
                png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                if (!png) return fail(env);
            } else return fail(env);
            NSPasteboardItem *item = [NSPasteboardItem new];
            if (text && ![item setString:text forType:NSPasteboardTypeString]) return fail(env);
            if (png && ![item setData:png forType:NSPasteboardTypePNG]) return fail(env);
            if (concealed && ![item setString:@"1" forType:@"org.nspasteboard.ConcealedType"]) return fail(env);
            if (expected != -1 && board.changeCount != expected) return fail(env);
            expected = [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
            if (expected < 0 || ![board writeObjects:@[item]] || board.changeCount != expected) return fail(env);
            if (!strcmp(key,"end")) stopped = YES;
        }
        napi_get_undefined(env, &result);
        return result;
    }
}
NAPI_MODULE_INIT() {
    napi_value fn;
    if (napi_create_function(env, "localFixture", NAPI_AUTO_LENGTH, fixture, NULL, &fn)) return fail(env);
    return fn;
}
