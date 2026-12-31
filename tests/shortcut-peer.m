// 仅显示固定提示和报告本测试窗口的焦点。没有编辑控件、剪贴板访问或键盘监听。
#import <AppKit/AppKit.h>
#include <stdio.h>
#include <signal.h>
#include <unistd.h>
#include <string.h>

static void report(const char *event) {
    if (puts(event)==EOF || fflush(stdout)) _exit(2);
}
static void timeout(int code) { (void)code; _exit(2); }

@interface Trial : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property(nonatomic,strong) NSWindow *panel;
@property(nonatomic,strong) NSTextField *info;
@property(nonatomic,strong) NSButton *start;
@property(nonatomic) BOOL focused;
@end

@implementation Trial
- (void)check {
    BOOL current=NSApp.active && self.panel.keyWindow;
    if (self.focused==current) return;
    self.focused=current;
    report(current?"focused":"blurred");
}
- (void)applicationDidBecomeActive:(NSNotification *)n { [self check]; }
- (void)applicationDidResignActive:(NSNotification *)n { [self check]; }
- (void)windowDidBecomeKey:(NSNotification *)n { [self check]; }
- (void)windowDidResignKey:(NSNotification *)n { [self check]; }
- (void)windowWillClose:(NSNotification *)n { _exit(2); }
- (void)beginTrial:(id)sender {
    if (!self.focused || self.start.hidden || sender!=self.start) return;
    self.start.hidden=YES;
    self.info.stringValue=@"准备中，先不要按键…";
    report("confirmed");
}
- (void)applicationDidFinishLaunching:(NSNotification *)n {
    self.panel=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,470,164)
        styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    self.panel.delegate=self;
    self.panel.title=@"ToDo Now · 快捷键送达检查";
    self.info=[NSTextField labelWithString:@"准备中，请稍候…"];
    self.info.alignment=NSTextAlignmentCenter;
    self.info.font=[NSFont systemFontOfSize:20 weight:NSFontWeightSemibold];
    self.info.frame=NSMakeRect(12,111,446,32);
    [self.panel.contentView addSubview:self.info];
    NSTextField *note=[NSTextField labelWithString:@"不访问通用剪贴板。关闭窗口可取消。"];
    note.textColor=NSColor.secondaryLabelColor;
    note.alignment=NSTextAlignmentCenter;
    note.frame=NSMakeRect(12,81,446,20);
    [self.panel.contentView addSubview:note];
    self.start=[NSButton buttonWithTitle:@"准备好了，开始试按" target:self action:@selector(beginTrial:)];
    self.start.frame=NSMakeRect(120,22,230,36);
    self.start.hidden=YES;
    [self.panel.contentView addSubview:self.start];
    [self.panel center];
    [self.panel makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [self check];
}
@end

int main(int argc,char **argv) {
    if (argc!=2 || strcmp(argv[1],"--focus-only") || isatty(0) || isatty(1)) return 2;
    signal(SIGALRM,timeout);
    signal(SIGPIPE,SIG_IGN);
    alarm(81);
    @autoreleasepool {
        NSApplication *app=NSApplication.sharedApplication;
        if (![app setActivationPolicy:NSApplicationActivationPolicyRegular]) return 2;
        __attribute__((objc_precise_lifetime)) Trial *trial=[Trial new];
        app.delegate=trial;
        __attribute__((objc_precise_lifetime)) dispatch_source_t reader=
          dispatch_source_create(DISPATCH_SOURCE_TYPE_READ,0,0,dispatch_get_main_queue());
        if (!reader) return 2;
        dispatch_source_set_event_handler(reader,^{
            char mode;
            if (read(0,&mode,1)!=1) _exit(0);
            if (!trial.focused) _exit(2);
            if (mode=='S' || mode=='D') {
                trial.info.stringValue=mode=='S'?@"准备试按 ⌘ ⌥ ⇧ V · 尚未注册":@"隔离演练 · 无需按键";
                trial.start.hidden=NO;
                if (mode=='D') [trial.start performClick:nil];
                return;
            }
            if (mode!='T' && mode!='R') _exit(2);
            trial.info.stringValue=mode=='T'?@"请在 30 秒内按一次 ⌘ ⌥ ⇧ V":@"隔离演练 · 无需按键";
            [trial.panel displayIfNeeded];
            report("ready");
        });
        dispatch_resume(reader);
        [app run];
    }
    return 0;
}
