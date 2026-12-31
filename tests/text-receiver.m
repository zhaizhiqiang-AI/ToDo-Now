// 只接收同一轮试写的固定文本。仅响应窗口内的用户粘贴操作；演练构建没有通用板入口。
#import <AppKit/AppKit.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <unistd.h>
#include <signal.h>

static NSInteger expected;
static NSPasteboard *board;
static void finish(int status) __attribute__((noreturn));
static void finish(int status) { _exit(status); }
static void expired(int code) { (void)code; finish(18); }

static int checkText(void) {
    if (!board || board.changeCount!=expected) return 10;
    // 显式选择纯文本。控件不加入可见窗口，不调用通用粘贴或接受其他表示。
    NSTextView *editor=[[NSTextView alloc] initWithFrame:NSMakeRect(0,0,420,60)];
    editor.richText=NO;
    editor.importsGraphics=NO;
    editor.allowsUndo=NO;
    editor.continuousSpellCheckingEnabled=NO;
    editor.automaticSpellingCorrectionEnabled=NO;
    editor.automaticTextReplacementEnabled=NO;
    editor.automaticLinkDetectionEnabled=NO;
    editor.smartInsertDeleteEnabled=NO;
    editor.string=@"[old]";
    editor.selectedRange=NSMakeRange(1,3);
    if (board.changeCount!=expected) return 10;
    BOOL read=[editor readSelectionFromPasteboard:board type:NSPasteboardTypeString];
    if (board.changeCount!=expected) return 10;
    if (!read) return 11;
    return [editor.string isEqualToString:@"[ToDo Now · 合成文字 🌱]"]?0:12;
}

#if TEXT_SYSTEM
@interface Receiver : NSObject<NSApplicationDelegate,NSWindowDelegate>
@property(nonatomic,strong) NSWindow *window;
@property(nonatomic,strong) NSButton *confirm;
@property(nonatomic) BOOL used;
@end

@implementation Receiver
- (void)cancel:(id)sender { finish(13); }
- (void)windowWillClose:(NSNotification *)note { finish(13); }
- (void)paste:(id)sender {
    NSEvent *event=NSApp.currentEvent;
    if (sender!=self.confirm || self.used || !NSApp.active || !self.window.keyWindow || !event ||
        (event.type!=NSEventTypeLeftMouseUp && event.type!=NSEventTypeLeftMouseDown &&
         event.type!=NSEventTypeKeyDown)) return;
    self.used=YES;
    @try { finish(checkText()); } @catch (NSException *error) { finish(14); }
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.window=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,480,185)
        styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    self.window.delegate=self;
    self.window.title=@"ToDo Now · 文字粘贴验收";
    NSTextField *info=[NSTextField labelWithString:@"点「粘贴并核对」或按 ⌘V 一次"];
    info.font=[NSFont systemFontOfSize:20 weight:NSFontWeightSemibold];
    info.alignment=NSTextAlignmentCenter;
    info.frame=NSMakeRect(12,123,456,32);
    [self.window.contentView addSubview:info];
    NSTextField *noteText=[NSTextField labelWithString:@"仅在本机比对刚写入的文字，不显示或保存原文。"];
    noteText.textColor=NSColor.secondaryLabelColor;
    noteText.alignment=NSTextAlignmentCenter;
    noteText.frame=NSMakeRect(12,91,456,22);
    [self.window.contentView addSubview:noteText];
    self.confirm=[NSButton buttonWithTitle:@"粘贴并核对" target:self action:@selector(paste:)];
    self.confirm.keyEquivalent=@"v";
    self.confirm.keyEquivalentModifierMask=NSEventModifierFlagCommand;
    self.confirm.frame=NSMakeRect(215,28,160,38);
    [self.window.contentView addSubview:self.confirm];
    NSButton *cancel=[NSButton buttonWithTitle:@"取消" target:self action:@selector(cancel:)];
    cancel.frame=NSMakeRect(104,28,105,38);
    cancel.keyEquivalent=@"\033";
    [self.window.contentView addSubview:cancel];
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}
@end
#endif

int main(int argc,char **argv) {
    if (argc!=2 || strcmp(argv[1],"--local-check") || isatty(0) || getppid()==1) return 15;
    signal(SIGALRM,expired);
    alarm(60);
    @autoreleasepool {
        @try {
            const char *mode=getenv("TODO_NOW_TEXT_PEER");
#if TEXT_SYSTEM
            if (!mode || strcmp(mode,"authorized-text-check")) return 15;
            char value[32]={0};
            if (!fgets(value,sizeof value,stdin) || strspn(value,"0123456789")!=strlen(value)-1 ||
                value[strlen(value)-1]!='\n' || strlen(value)>17) return 15;
            expected=strtoll(value,NULL,10);
            if (expected<1 || expected>9007199254740991LL) return 15;
            board=NSPasteboard.generalPasteboard;
            if (!board || board.changeCount!=expected) return 10;
            if (@available(macOS 15.4,*)) {
                if (board.accessBehavior==NSPasteboardAccessBehaviorAlwaysDeny) return 16;
            }
            NSApplication *app=NSApplication.sharedApplication;
            if (![app setActivationPolicy:NSApplicationActivationPolicyRegular]) return 15;
            __attribute__((objc_precise_lifetime)) Receiver *ui=[Receiver new];
            app.delegate=ui;
            pid_t parent=getppid();
            [NSTimer scheduledTimerWithTimeInterval:.2 repeats:YES block:^(NSTimer *timer){
                (void)timer;
                if (getppid()!=parent || parent==1) finish(13);
                if (board.changeCount!=expected) finish(10);
            }];
            [app run];
            return 13;
#else
            if (!mode || strcmp(mode,"named-rehearsal")) return 15;
            const char *name=getenv("TODO_NOW_TEXT_BOARD");
            static const char prefix[]="local.todonow.test.";
            if (!name || strlen(name)!=sizeof(prefix)-1+32 || strncmp(name,prefix,sizeof(prefix)-1) ||
                strspn(name+sizeof(prefix)-1,"0123456789abcdef")!=32) return 15;
            [NSApplication sharedApplication];
            board=[NSPasteboard pasteboardWithName:[NSString stringWithUTF8String:name]];
            expected=board.changeCount;
            if (expected<1) return 15;
            expected++;
            if (checkText()!=10) return 17;
            expected--;
            return checkText();
#endif
        } @catch (NSException *error) { return 14; }
    }
}
