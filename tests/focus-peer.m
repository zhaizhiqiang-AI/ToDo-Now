// 仅供隔离测试。只报告自身焦点和固定样本的导入状态，不接受键盘输入。
#import <AppKit/AppKit.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
@class FocusDocument;
extern NSInteger focusBoardCount(void);
extern FocusDocument *createFocusDocument(NSWindow *window);
extern BOOL importAfterFocus(NSWindow *window, FocusDocument *document, BOOL image, NSInteger before);

static BOOL isPipe(int fd) {
    struct stat st;
    if (fstat(fd, &st) != 0) return NO;
    if (S_ISFIFO(st.st_mode)) return YES;
    // Node 的子进程管道也可能由本地匿名 socketpair 提供。只核对本端描述符类型。
    if (!S_ISSOCK(st.st_mode)) return NO;
    struct sockaddr_un local = {0};
    socklen_t size = sizeof(local);
    return getsockname(fd, (struct sockaddr *)&local, &size) == 0 &&
           local.sun_family == AF_UNIX && local.sun_path[0] == '\0';
}

static void deadline(int signalNumber) {
    (void)signalNumber;
    _exit(0);
}

// 只分派进程和窗口管理事件，键盘、鼠标及手势都不交给响应链。
@interface FocusApplication : NSApplication
@end
@implementation FocusApplication
- (void)sendEvent:(NSEvent *)event {
    switch (event.type) {
        case NSEventTypeAppKitDefined:
        case NSEventTypeApplicationDefined:
        case NSEventTypeSystemDefined:
        case NSEventTypePeriodic:
            [super sendEvent:event];
            break;
        default:
            break;
    }
}
@end

@interface FocusPeer : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) FocusDocument *document;
@property(nonatomic) BOOL focused;
@property(nonatomic) BOOL left;
@property(nonatomic) NSInteger baseline;
@property(nonatomic) NSInteger imports;
@end

@implementation FocusPeer
- (void)report {
    BOOL focused = NSApp.isActive && self.window.isKeyWindow;
    if (focused == self.focused) return;
    if (!focused) self.left = YES;
    self.focused = focused;
    if (fputs(focused ? "focused\n" : "blurred\n", stdout) == EOF || fflush(stdout)) _exit(0);
}
- (void)applicationDidBecomeActive:(NSNotification *)note { [self report]; }
- (void)applicationDidResignActive:(NSNotification *)note { [self report]; }
- (void)windowDidBecomeKey:(NSNotification *)note { [self report]; }
- (void)windowDidResignKey:(NSNotification *)note { [self report]; }
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.baseline = focusBoardCount();
    if (self.baseline < 0) _exit(2);
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 460, PRIVATE_CHECKMARK ? 208 : 92)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    self.window.delegate = self;
    self.window.title = @"ToDo Now · 合成内容回焦测试";
    self.window.ignoresMouseEvents = YES;
    self.document = createFocusDocument(self.window);
    if (!self.document) _exit(2);
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
    // 仅第一次尝试成为测试起点。后续绝不主动激活，靠真实焦点事件核对回退。
    [NSApp activateIgnoringOtherApps:YES];
    fputs("ready\n", stdout);
    fflush(stdout);
    [self report];
}
@end

int main(int argc, char **argv) {
    const char *mode = getenv("TODO_NOW_PRIVATE_BOARD");
    if (argc != 2 || strcmp(argv[1], "--synthetic-focus") || !mode || strcmp(mode, "isolated") ||
        !isPipe(STDIN_FILENO) || !isPipe(STDOUT_FILENO)) return 2;
    signal(SIGPIPE, SIG_IGN);
    signal(SIGALRM, deadline);
    alarm(15);
    @autoreleasepool {
        NSApplication *app = [FocusApplication sharedApplication];
        if (![app isKindOfClass:FocusApplication.class] ||
            ![app setActivationPolicy:NSApplicationActivationPolicyRegular]) return 2;
        __attribute__((objc_precise_lifetime)) FocusPeer *peer = [FocusPeer new];
        app.delegate = peer;
        __attribute__((objc_precise_lifetime)) dispatch_source_t input =
            dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, dispatch_get_main_queue());
        if (!input) return 2;
        dispatch_source_set_event_handler(input, ^{
            char command[2];
            ssize_t n = read(STDIN_FILENO, command, sizeof(command));
            if (n == 0 || (n < 0 && errno != EINTR && errno != EAGAIN)) _exit(0);
            if (n < 0) return;
            BOOL image = peer.imports == 0;
            if (n != 1 || peer.imports >= 2 || command[0] != (image ? 'P' : 'T') ||
                !peer.left || !peer.focused) _exit(3);
            @try {
                if (!importAfterFocus(peer.window,peer.document,image,peer.baseline)) _exit(4);
            } @catch (NSException *exception) { _exit(5); }
            peer.left = NO;
            peer.baseline++;
            peer.imports++;
            fputs(image ? "image-ok\n" : "text-document-ok\n",stdout);
            fflush(stdout);
        });
        dispatch_resume(input);
        [app run];
    }
    return 0;
}
