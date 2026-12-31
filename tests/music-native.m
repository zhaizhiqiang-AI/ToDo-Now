// 测试构建不编入实际进程查询、系统权限检查、Apple 事件发送和生产 main。
#define TN_SYNTHETIC 1
#import "../native/music-transport.m"
#import <assert.h>

static int calls, permissions, sends;
static pid_t initial, finalPid;
static OSStatus preflightResult, sendResult;
static NSString *xml, *target;
static UInt32 expectedSuite, expectedVerb;

static pid_t findFake(NSString *bundle, NSString *path) {
    if ([target isEqualToString:@"apple"]) {
        assert([path isEqualToString:@"/System/Applications/Music.app"]);
        assert([bundle isEqualToString:@"com.apple.Music"]);
    } else {
        assert([path isEqualToString:@"/Applications/Spotify.app"]);
        assert([bundle isEqualToString:@"com.spotify.client"]);
    }
    return ++calls == 1 ? initial : finalPid;
}
static NSData *dictionaryFake(NSString *unused) {
    (void)unused;
    return [xml dataUsingEncoding:NSUTF8StringEncoding];
}
static OSStatus allowFake(pid_t pid, AEEventClass suite, AEEventID verb, Boolean ask) {
    assert(!ask && pid == initial && suite == expectedSuite && verb == expectedVerb);
    permissions++;
    return preflightResult;
}
static OSStatus sendFake(pid_t pid, AEEventClass suite, AEEventID verb, AESendMode flags) {
    assert(pid == initial && suite == expectedSuite && verb == expectedVerb);
    assert(flags & kAEDoNotPromptForUserConsent);
    assert(flags & kAENeverInteract);
    assert(flags & kAEDontRecord);
    assert(flags & kAEDontReconnect);
    assert((flags & kAEWaitReply) == kAEWaitReply);
    sends++;
    return sendResult;
}

static void check(NSString *action, NSString *reason, int expectedPermissions, int expectedSends) {
    TNDriver driver = { findFake, dictionaryFake, allowFake, sendFake };
    calls = permissions = sends = 0;
    assert([transport(target, action, driver) isEqualToString:reason]);
    assert(permissions == expectedPermissions && sends == expectedSends);
}
static NSString *dictionary(NSString *suite) {
    return [NSString stringWithFormat:
        @"<dictionary><suite code='%@'>"
        "<command name='previous track' code='%@Prev'/>"
        "<command name='playpause' code='%@PlPs'/>"
        "<command name='next track' code='%@Next'/>"
        "</suite></dictionary>",suite,suite,suite,suite];
}

// 跨进程回归只识别两个合成用例。两条路径都经过与正式构建共用的 transport。
static int runFixture(const char *argv[]) {
    target = [NSString stringWithUTF8String:argv[1]];
    NSString *action = [NSString stringWithUTF8String:argv[2]];
    if ([target isEqualToString:@"apple"] && [action isEqualToString:@"toggle"]) {
        xml = dictionary(@"hook");
        expectedSuite = 0x686f6f6b;
        expectedVerb = 0x506c5073;
        preflightResult = sendResult = noErr;
    } else if ([target isEqualToString:@"spotify"] && [action isEqualToString:@"next"]) {
        xml = dictionary(@"Test");
        expectedSuite = 0x54657374;
        expectedVerb = 0x4e657874;
        preflightResult = errAEEventNotPermitted;
    } else return 2;
    TNDriver driver = { findFake, dictionaryFake, allowFake, sendFake };
    NSString *result = transport(target, action, driver);
    assert(permissions == 1 && sends == (preflightResult == noErr ? 1 : 0));
    puts(result.UTF8String);
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        initial = finalPid = 1234;
        if (argc != 1) return argc == 3 ? runFixture(argv) : 2;
        target = @"other";
        check(@"toggle", @"invalid", 0, 0);
        assert(calls == 0);
        target = @"apple";
        check(@"launch", @"invalid", 0, 0);
        assert(calls == 0);
        initial = 0;
        check(@"toggle", @"not-running", 0, 0);
        initial = -1;
        check(@"toggle", @"ambiguous", 0, 0);
        initial = 1234;
        check(@"toggle", @"unsupported", 0, 0);
        xml = dictionary(@"Test");
        check(@"toggle", @"unsupported", 0, 0);
        xml = @"<dictionary><suite code='hook'><command name='playpause' code='hookNext'/></suite></dictionary>";
        check(@"toggle", @"unsupported", 0, 0);
        xml = @"<dictionary><suite code='hook'><command name='playpause' code='hookPlPs'/>"
               "<command name='playpause' code='hookPlPs'/></suite></dictionary>";
        check(@"toggle", @"unsupported", 0, 0);
        xml = dictionary(@"hook");
        expectedSuite = 0x686f6f6b;
        expectedVerb = 0x506c5073;
        preflightResult = errAEEventNotPermitted;
        check(@"toggle", @"denied", 1, 0);
        preflightResult = errAEEventWouldRequireUserConsent;
        check(@"toggle", @"denied", 1, 0);
        preflightResult = noErr;
        finalPid = 4321;
        check(@"toggle", @"changed", 1, 0);
        finalPid = initial;
        sendResult = errAEEventWouldRequireUserConsent;
        check(@"toggle", @"denied", 1, 1);
        sendResult = errAETimeout;
        check(@"toggle", @"timeout", 1, 1);
        sendResult = procNotFound;
        check(@"toggle", @"not-running", 1, 1);
        sendResult = noErr;
        check(@"toggle", @"acknowledged", 1, 1);
        expectedVerb = 0x4e657874;
        check(@"next", @"acknowledged", 1, 1);
        expectedVerb = 0x50726576;
        check(@"previous", @"acknowledged", 1, 1);
        target = @"spotify";
        // 合成套件名，不能当成已核实 Spotify 的本机字典或授权。
        xml = dictionary(@"Test");
        expectedSuite = 0x54657374;
        check(@"previous", @"acknowledged", 1, 1);
        puts("PASS synthetic transport");
    }
    return 0;
}
