// ToDo Now：仅向指定的现有本机进程发送一条播放命令。没有启动、激活或读取曲目接口。
#import <Foundation/Foundation.h>
#import <CoreServices/CoreServices.h>
#ifndef TN_SYNTHETIC
#import <AppKit/AppKit.h>
// 只在正式构建中嵌入协议版本。主进程读取标记即可核对，无需运行助手探测播放器。
#ifndef TN_HELPER_VERSION
#error "Build with node native/build-music-helper.js"
#endif
__attribute__((used)) static const char helperVersion[] = "todo-now.music-send/" TN_HELPER_VERSION;
#endif

typedef struct {
    pid_t (*find)(NSString *, NSString *);
    NSData *(*dictionary)(NSString *);
    OSStatus (*permission)(pid_t, AEEventClass, AEEventID, Boolean);
    OSStatus (*send)(pid_t, AEEventClass, AEEventID, AESendMode);
} TNDriver;

static NSString *resultFor(OSStatus status) {
    if (status == noErr) return @"acknowledged";
    if (status == errAEEventNotPermitted || status == errAEEventWouldRequireUserConsent) return @"denied";
    if (status == procNotFound) return @"not-running";
    if (status == errAETimeout) return @"timeout";
    if (status == errAEEventNotHandled) return @"unsupported";
    return @"failed";
}

static UInt32 fourBytes(NSString *s) {
    NSData *bytes = [s dataUsingEncoding:NSASCIIStringEncoding];
    if (bytes.length != 4) return 0;
    const uint8_t *p = bytes.bytes;
    return ((UInt32)p[0] << 24) | ((UInt32)p[1] << 16) | ((UInt32)p[2] << 8) | p[3];
}

// 从播放器本身的静态脚本字典核对事件。只识别这三个无参数指令，拒绝缺失和重名定义。
static UInt32 commandClass(NSData *xml, NSString *name, NSString *suffix, BOOL apple) {
    if (!xml || !xml.length || xml.length > 1024 * 1024) return 0;
    NSXMLDocument *doc = [[NSXMLDocument alloc] initWithData:xml
        options:NSXMLNodeLoadExternalEntitiesNever error:NULL];
    if (![[doc rootElement].name isEqualToString:@"dictionary"]) return 0;
    UInt32 value = 0;
    for (NSXMLElement *suite in [[doc rootElement] elementsForName:@"suite"]) {
        NSString *suiteCode = [suite attributeForName:@"code"].stringValue;
        for (NSXMLElement *item in [suite elementsForName:@"command"]) {
            if (![[item attributeForName:@"name"].stringValue isEqualToString:name]) continue;
            NSString *code = [item attributeForName:@"code"].stringValue;
            if (value || code.length != 8 || ![code hasSuffix:suffix] ||
                ![[code substringToIndex:4] isEqualToString:suiteCode]) return 0;
            if (apple && ![suiteCode isEqualToString:@"hook"]) return 0;
            value = fourBytes(suiteCode);
            if (!value) return 0;
        }
    }
    return value;
}

static NSString *transport(NSString *player, NSString *action, TNDriver driver) {
    const BOOL apple = [player isEqualToString:@"apple"];
    if (!apple && ![player isEqualToString:@"spotify"]) return @"invalid";
    NSArray *command = @{@"previous": @[@"previous track", @"Prev"], @"toggle": @[@"playpause", @"PlPs"],
                         @"next": @[@"next track", @"Next"]}[action];
    if (!command) return @"invalid";
    NSString *bundle = apple ? @"com.apple.Music" : @"com.spotify.client";
    NSString *path = apple ? @"/System/Applications/Music.app" : @"/Applications/Spotify.app";
    const pid_t pid = driver.find(bundle, path);
    if (!pid) return @"not-running";
    if (pid < 2) return @"ambiguous";
    const AEEventClass suite = commandClass(driver.dictionary(path), command[0], command[1], apple);
    if (!suite) return @"unsupported";
    const AEEventID verb = fourBytes(command[1]);
    // 检查权限时禁止询问。实际投递时也禁止询问，避免检查之后权限变化而弹框。
    const OSStatus permission = driver.permission(pid, suite, verb, false);
    if (permission != noErr) return resultFor(permission);
    if (driver.find(bundle, path) != pid) return @"changed";
    const AESendMode mode = kAEWaitReply | kAENeverInteract | kAEDoNotPromptForUserConsent |
                            kAEDontRecord | kAEDontReconnect;
    return resultFor(driver.send(pid, suite, verb, mode));
}

#ifndef TN_SYNTHETIC
static pid_t running(NSString *bundle, NSString *path) {
    NSArray<NSRunningApplication *> *matches = [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle];
    if (matches.count == 0) return 0;
    if (matches.count != 1) return -1;
    NSRunningApplication *target = matches.firstObject;
    if (target.terminated || !target.finishedLaunching) return 0;
    if (![target.bundleIdentifier isEqualToString:bundle] || !target.bundleURL.isFileURL ||
        ![target.bundleURL.path isEqualToString:path] ||
        ![target.bundleURL.URLByResolvingSymlinksInPath.path isEqualToString:path]) return -1;
    return target.processIdentifier;
}

static NSData *definition(NSString *path) {
    // 只读取对应进程的固定安装目录内的声明和字典。拒绝符号链接和异常大小的资源。
    NSString *plist = [path stringByAppendingPathComponent:@"Contents/Info.plist"];
    if (![plist.stringByResolvingSymlinksInPath isEqualToString:plist]) return nil;
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfURL:[NSURL fileURLWithPath:plist] error:NULL];
    NSString *resource = info[@"OSAScriptingDefinition"];
    if (![resource isKindOfClass:NSString.class] || ![resource.lastPathComponent isEqualToString:resource] ||
        ![resource.pathExtension isEqualToString:@"sdef"]) return nil;
    NSString *file = [[path stringByAppendingPathComponent:@"Contents/Resources"] stringByAppendingPathComponent:resource];
    if (![file.stringByResolvingSymlinksInPath isEqualToString:file]) return nil;
    NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:file error:NULL];
    if (![attrs.fileType isEqualToString:NSFileTypeRegular] || attrs.fileSize > 1024 * 1024) return nil;
    return [NSData dataWithContentsOfFile:file];
}

static OSStatus authorized(pid_t pid, AEEventClass suite, AEEventID verb, Boolean prompt) {
    NSAppleEventDescriptor *target = [NSAppleEventDescriptor descriptorWithProcessIdentifier:pid];
    if (!target.aeDesc) return procNotFound;
    return AEDeterminePermissionToAutomateTarget(target.aeDesc, suite, verb, prompt);
}

static OSStatus dispatchCommand(pid_t pid, AEEventClass suite, AEEventID verb, AESendMode mode) {
    NSAppleEventDescriptor *target = [NSAppleEventDescriptor descriptorWithProcessIdentifier:pid];
    if (!target.aeDesc) return procNotFound;
    NSAppleEventDescriptor *message = [NSAppleEventDescriptor appleEventWithEventClass:suite eventID:verb
        targetDescriptor:target returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
    if (!message.aeDesc) return errAEEventNotHandled;
    AppleEvent reply = { typeNull, NULL };
    OSStatus status = AESendMessage(message.aeDesc, &reply, mode, 120); // 最多等两秒回复
    if (status == noErr) {
        SInt32 result = 0;
        OSStatus read = AEGetParamPtr(&reply, keyErrorNumber, typeSInt32, NULL, &result, sizeof(result), NULL);
        if (read == noErr) status = result;
        else if (read != errAEDescNotFound) status = read;
    }
    AEDisposeDesc(&reply);
    return status;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 3) return 2;
        @try {
            TNDriver driver = { running, definition, authorized, dispatchCommand };
            NSString *result = transport([NSString stringWithUTF8String:argv[1]],
                                         [NSString stringWithUTF8String:argv[2]], driver);
            puts(result.UTF8String);
        } @catch (NSException *ignored) { puts("failed"); }
        return 0;
    }
}
#endif
