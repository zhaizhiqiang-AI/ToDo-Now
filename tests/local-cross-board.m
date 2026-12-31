// 只编入隔离测试目录。原生子进程只写三份固定样本，Electron 侧仅接受计数及预定回写内容。
#import <AppKit/AppKit.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <cross-synthetic-png.h>

static BOOL optedIn(void) {
    const char *trial = getenv("TODO_NOW_BOARD_TRIAL");
    return trial && !strcmp(trial, "synthetic-cross-app-only") && [NSThread isMainThread];
}

static NSPasteboard *localBoard(void) {
    if (!optedIn()) return nil;
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    if (@available(macOS 15.4, *)) {
        if (board.accessBehavior == NSPasteboardAccessBehaviorAlwaysDeny) return nil;
    }
    return board;
}

static NSData *fixture(char key) {
    switch (key) {
        case 'B': return [@"ToDo Now · 合成基线" dataUsingEncoding:NSUTF8StringEncoding];
        case 'T': return [@"ToDo Now · 合成甲" dataUsingEncoding:NSUTF8StringEncoding];
        case 'P': return [NSData dataWithBytes:samplePNG length:sizeof(samplePNG)];
        case 'E': return [@"ToDo Now · 合成测试结束" dataUsingEncoding:NSUTF8StringEncoding];
        default: return nil;
    }
}

static NSPasteboardType format(char key) {
    return key == 'P' ? NSPasteboardTypePNG : NSPasteboardTypeString;
}

// 限定当前 Mac。每次改变所有权必须恰好前进一次，任何意外变化都不重试或清空。
static NSInteger replace(NSPasteboard *board, NSInteger previous, char key, NSData *bytes) {
    NSPasteboardItem *item = [NSPasteboardItem new];
    if (!board || previous < 0 || previous >= NSIntegerMax ||
        ![bytes isEqualToData:fixture(key)] || ![item setData:bytes forType:format(key)] ||
        board.changeCount != previous) return -1;
    NSInteger next = [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
    if (next != previous + 1 || ![board writeObjects:@[item]] || board.changeCount != next) return -1;
    return next;
}

#ifdef CROSS_BOARD_WRITER

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2 || strcmp(argv[1], "--synthetic-clipboard-producer") ||
            isatty(STDIN_FILENO) || isatty(STDOUT_FILENO) || !optedIn()) return 2;
        alarm(30);
        NSPasteboard *board = localBoard();
        if (!board) return 2;
        // 不读取任何已有内容。首次写入前仅取系统变更编号。
        NSInteger expected = board.changeCount;
        for (const char *step = "BTP"; *step; ++step) {
            if (getchar() != *step) return 2;
            expected = replace(board, expected, *step, fixture(*step));
            if (expected < 0 || printf("%ld\n", (long)expected) < 0 || fflush(stdout)) return 2;
        }
        return 0;
    }
}

#else

#include <node_api.h>
static NSInteger expected = -1;
static int phase = 0;
static napi_value stop(napi_env env) {
    phase = -1;
    napi_throw_error(env, NULL, "cross-board-stopped");
    return NULL;
}

static napi_value guard(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        napi_value args[3], result;
        size_t argc = 3, length = 0;
        char action[24] = {0};
        if (phase < 0 || !optedIn() || napi_get_cb_info(env, info, &argc, args, NULL, NULL) ||
            !argc || argc > 2 || napi_get_value_string_utf8(env,args[0],action,sizeof(action),&length) ||
            length >= sizeof(action)-1 || length != strlen(action)) return stop(env);
        NSPasteboard *board = localBoard();
        if (!board) return stop(env);
        if (phase < 3 && !strcmp(action, "accept") && argc == 2) {
            double count = 0;
            if (napi_get_value_double(env,args[1],&count) || !(count >= 0 && count < 9007199254740991.0) ||
                count != (NSInteger)count || (phase && count != expected + 1) ||
                board.changeCount != (NSInteger)count) return stop(env);
            expected = (NSInteger)count;
            phase++;
        } else {
            if (expected < 0 || board.changeCount != expected) return stop(env);
            if (!strcmp(action,"check") && argc == 1) {
                // 原生读取与延迟解包前后都只能核对本次合成样本的编号。
            } else if ((phase == 3 || phase == 4) && !strcmp(action,"copy") && argc == 2) {
                char key = phase == 3 ? 'T' : 'P';
                void *data = NULL;
                size_t size = 0;
                if (napi_get_buffer_info(env,args[1],&data,&size) || !data ||
                    size != fixture(key).length) return stop(env);
                NSData *bytes = [NSData dataWithBytes:data length:size];
                expected = replace(board,expected,key,bytes);
                if (expected < 0 || board.changeCount != expected ||
                    ![[board dataForType:format(key)] isEqualToData:bytes] ||
                    board.changeCount != expected) return stop(env);
                phase++;
            } else if (phase == 5 && !strcmp(action,"end") && argc == 1) {
                if (replace(board,expected,'E',fixture('E')) < 0) return stop(env);
                phase = -1;
            } else return stop(env);
        }
        napi_get_undefined(env,&result);
        return result;
    }
}

NAPI_MODULE_INIT() {
    (void)exports;
    napi_value fn;
    if (napi_create_function(env,"localCrossBoard",NAPI_AUTO_LENGTH,guard,NULL,&fn)) return stop(env);
    return fn;
}
#endif
