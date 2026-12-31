// 仅供隔离测试。两个进程都只使用同一个带随机后缀的具名板。
#import <AppKit/AppKit.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static BOOL optedIn(void) {
    const char *mode = getenv("TODO_NOW_PRIVATE_BOARD");
    return mode && !strcmp(mode, "isolated") && [NSThread isMainThread];
}

static BOOL validName(const char *name) {
    static const char prefix[] = "local.todonow.test.";
    const size_t length = sizeof(prefix) - 1;
    return strlen(name) == length + 32 && !strncmp(name, prefix, length) &&
           strspn(name + length, "0123456789abcdef") == 32;
}

static NSPasteboard *namedBoard(const char *name) {
    if (!optedIn() || !validName(name)) return nil;
    return [NSPasteboard pasteboardWithName:[NSString stringWithUTF8String:name]];
}

static NSPasteboardType format(const char *type) {
    if (!strcmp(type, "text/plain")) return NSPasteboardTypeString;
    if (!strcmp(type, "image/png")) return NSPasteboardTypePNG;
    return nil;
}

static size_t byteLimit(NSPasteboardType type) {
    if ([type isEqualToString:NSPasteboardTypeString]) return 16 * 1024;
    if ([type isEqualToString:NSPasteboardTypePNG]) return 2 * 1024 * 1024;
    return 0;
}

#if PRIVATE_READER
#if PRIVATE_CHECKMARK
enum { pictureWidth = 192, pictureHeight = 128, editorHeight = 208 };
#else
enum { pictureWidth = 32, pictureHeight = 24, editorHeight = 92 };
#endif

// 在独立的接收进程中走 AppKit 的对象读取和图像解码，避免只比较两份原始字节。
static NSData *raster(CGImageRef image) {
    if (!image || CGImageGetWidth(image) != pictureWidth || CGImageGetHeight(image) != pictureHeight) return nil;
    NSMutableData *pixels = [NSMutableData dataWithLength:pictureWidth * pictureHeight * 4];
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return nil;
    CGContextRef canvas = CGBitmapContextCreate(pixels.mutableBytes, pictureWidth, pictureHeight, 8, pictureWidth * 4, space,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(space);
    if (!canvas) return nil;
    CGContextDrawImage(canvas, CGRectMake(0, 0, pictureWidth, pictureHeight), image);
    CGContextRelease(canvas);
    return pixels;
}

static BOOL receivable(NSPasteboard *board, NSPasteboardType type, NSData *bytes) {
    if ([type isEqualToString:NSPasteboardTypeString]) {
        NSString *expected = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        NSArray *values = [board readObjectsForClasses:@[NSString.class] options:@{}];
        return values.count == 1 && [expected isEqualToString:values.firstObject];
    }
    NSArray *values = [board readObjectsForClasses:@[NSImage.class] options:@{}];
    if (values.count != 1) return NO;
    NSImage *image = values.firstObject;
    NSBitmapImageRep *expected = [NSBitmapImageRep imageRepWithData:bytes];
    NSData *actual = raster([image CGImageForProposedRect:NULL context:nil hints:nil]);
    return [actual isEqualToData:raster(expected.CGImage)];
}

// 只从编辑器实际生成的附件取图，不能回退到板上原图或预期样本。
static NSImage *insertedImage(NSTextAttachment *attachment) {
    if (attachment.image) return attachment.image;
    NSFileWrapper *wrapper = attachment.fileWrapper;
    NSData *data = attachment.contents ?: (wrapper.isRegularFile ? wrapper.regularFileContents : nil);
    if (data.length && data.length <= byteLimit(NSPasteboardTypePNG)) {
        NSImage *image = [[NSImage alloc] initWithData:data];
        if (image) return image;
    }
    id cell = attachment.attachmentCell;
    return [cell isKindOfClass:NSCell.class] ? [(NSCell *)cell image] : nil;
}

// 仅把新插入的字形或附件绘制到内存。画布初始全透明，不读取屏幕，结果不落盘。
static BOOL drawsSelection(NSTextView *view, NSRange glyphs) {
    const size_t width = 460, height = editorHeight;
    NSMutableData *pixels = [NSMutableData dataWithLength:width * height * 4];
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!space) return NO;
    CGContextRef canvas = CGBitmapContextCreate(pixels.mutableBytes,width,height,8,width * 4,space,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(space);
    if (!canvas) return NO;
    CGContextTranslateCTM(canvas, 0, height);
    CGContextScaleCTM(canvas, 1, -1);
    [NSGraphicsContext saveGraphicsState];
    @try {
        NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithCGContext:canvas flipped:YES];
        [view.layoutManager drawGlyphsForGlyphRange:glyphs atPoint:view.textContainerOrigin];
    } @finally {
        [NSGraphicsContext restoreGraphicsState];
        CGContextRelease(canvas);
    }
    const uint8_t *rgba = pixels.bytes;
#if PRIVATE_CHECKMARK
    // 附件本身已经逐像素比过。再确认编辑器排版绘制的区域同时含有对勾和底色。
    NSUInteger index = [view.layoutManager characterIndexForGlyphAtIndex:glyphs.location];
    if ([view.textStorage attribute:NSAttachmentAttributeName atIndex:index effectiveRange:NULL]) {
        size_t mint = 0, dark = 0;
        for (size_t i = 0; i < pixels.length; i += 4) {
            if (rgba[i+3] < 240) continue;
            if (rgba[i] < 150 && rgba[i+1] > 205 && rgba[i+2] > 145) mint++;
            if (rgba[i] < 60 && rgba[i+1] < 60 && rgba[i+2] < 60) dark++;
        }
        return mint > 250 && dark > 1600;
    }
#endif
    size_t visible = 0;
    for (size_t i = 3; i < pixels.length; i+=4) if (rgba[i]) visible++;
    return visible > 16;
}

static void configureEditor(NSTextView *view, BOOL editable) {
    view.richText = YES;
    view.editable = editable;
    view.selectable = YES;
    view.importsGraphics = YES;
    view.usesFindBar = NO;
    view.allowsUndo = NO;
    view.continuousSpellCheckingEnabled = NO;
    view.automaticSpellingCorrectionEnabled = NO;
    view.automaticTextReplacementEnabled = NO;
    view.automaticLinkDetectionEnabled = NO;
    view.smartInsertDeleteEnabled = NO;
}

static int checkDrawing(NSTextView *view, NSRange characters) {
    [view.layoutManager ensureLayoutForTextContainer:view.textContainer];
    NSRange glyphs = [view.layoutManager glyphRangeForCharacterRange:characters actualCharacterRange:NULL];
    NSRect box = [view.layoutManager boundingRectForGlyphRange:glyphs inTextContainer:view.textContainer];
    if (!glyphs.length || NSIsEmptyRect(box) || !NSIntersectsRect(box,view.bounds)) return 18;
    return drawsSelection(view, glyphs) ? 0 : 12;
}

#if !PRIVATE_FOCUS
// 通过 AppKit 的指定板接口替换选区，不发系统按键，不请求前台。错误码只描述阶段。
static int checkEditor(NSPasteboard *board, NSPasteboardType type, NSData *bytes, BOOL automatic) {
    NSRect bounds = NSMakeRect(0, 0, 460, editorHeight);
    NSWindow *window = [[NSWindow alloc] initWithContentRect:bounds styleMask:NSWindowStyleMaskBorderless
        backing:NSBackingStoreBuffered defer:NO];
    if (!window || window.visible || window.keyWindow) return 11;
    window.releasedWhenClosed = NO;
    NSTextView *view = [[NSTextView alloc] initWithFrame:bounds];
    window.contentView = view;
    configureEditor(view, YES);
    view.string = @"[old]";
    view.selectedRange = NSMakeRange(1, 3);
    // AppKit 会为一种内容提供多种等价表示。自动协商和显式指定原始类型分别检查。
    BOOL inserted = automatic ? [view readSelectionFromPasteboard:board] :
        [view readSelectionFromPasteboard:board type:type];
    if (!inserted) return 13;
    BOOL text = [type isEqualToString:NSPasteboardTypeString];
    NSString *sample = text ? [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding] :
        [NSString stringWithCharacters:(unichar[]){NSAttachmentCharacter} length:1];
    if (!sample.length || ![view.string isEqualToString:[NSString stringWithFormat:@"[%@]",sample]]) return 14;
    NSTextAttachment *attachment = [view.textStorage attribute:NSAttachmentAttributeName atIndex:1 effectiveRange:NULL];
    if (text) {
        if (attachment || view.textStorage.containsAttachments) return 15;
    } else {
        if (![attachment isKindOfClass:NSTextAttachment.class]) return 16;
        NSImage *image = insertedImage(attachment);
        NSBitmapImageRep *expected = [NSBitmapImageRep imageRepWithData:bytes];
        NSData *rendered = raster([image CGImageForProposedRect:NULL context:nil hints:nil]);
        if (![rendered isEqualToData:raster(expected.CGImage)]) return 17;
    }
    int status = checkDrawing(view, NSMakeRange(1,sample.length));
    if (status) return status;
    if (window.visible || window.keyWindow) return 19;
    return 0;
}
#endif

#if PRIVATE_FOCUS
// 首次展示前创建文稿，回焦时不能重建编辑器、重置内容或补选占位符。
@interface FocusDocument : NSObject
@property(nonatomic, strong) NSTextView *view;
@property(nonatomic, strong) NSTextStorage *storage;
@property(nonatomic, strong) NSTextAttachment *attachment;
@property(nonatomic, copy) NSData *pixels;
@end
@implementation FocusDocument
@end

static NSString *const initialDocument = @"[PNG]\n[TEXT]";
static NSString *const sampleText = @"ToDo Now · 合成文字 🌱";

FocusDocument *createFocusDocument(NSWindow *window) {
    if (!optedIn() || !window || window.visible) return nil;
    FocusDocument *document = [FocusDocument new];
    NSTextView *view = [[NSTextView alloc] initWithFrame:window.contentView.bounds];
    configureEditor(view, NO);
    view.string = initialDocument;
    window.contentView = view;
    [view unregisterDraggedTypes];
    window.initialFirstResponder = view;
    if (![window makeFirstResponder:view] || window.firstResponder != view) return nil;
    view.selectedRange = [initialDocument rangeOfString:@"PNG"];
    document.view = view;
    document.storage = view.textStorage;
    return document;
}

static BOOL focusedDocument(NSWindow *window, FocusDocument *document) {
    NSTextView *view = document.view;
    return NSApp.active && window.visible && window.keyWindow && view && window.contentView == view &&
        window.firstResponder == view && view.window == window && view.textStorage == document.storage &&
        !view.editable && view.selectable;
}

static BOOL selected(NSTextView *view, NSRange range) {
    return view.selectedRanges.count == 1 && NSEqualRanges(view.selectedRange, range);
}

static BOOL preservedImage(FocusDocument *document) {
    if (!document.attachment || !document.pixels || document.storage.length < 2) return NO;
    for (NSUInteger i = 0; i < document.storage.length; i++) {
        id item = [document.storage attribute:NSAttachmentAttributeName atIndex:i effectiveRange:NULL];
        if (item != (i == 1 ? document.attachment : nil)) return NO;
    }
    NSImage *image = insertedImage(document.attachment);
    NSData *actual = raster([image CGImageForProposedRect:NULL context:nil hints:nil]);
    return [actual isEqualToData:document.pixels] && !checkDrawing(document.view, NSMakeRange(1, 1));
}

// 仅收指定的两次合成复制。进程间命令不能指定内容或板名。
NSInteger focusBoardCount(void) {
    const char *name = getenv("TODO_NOW_FOCUS_BOARD");
    NSPasteboard *board = name ? namedBoard(name) : nil;
    return board ? board.changeCount : -1;
}

BOOL importAfterFocus(NSWindow *window, FocusDocument *document, BOOL image, NSInteger before) {
    const char *name = getenv("TODO_NOW_FOCUS_BOARD");
    if (!name || before < 0 || before == NSIntegerMax || !window.isKeyWindow || !NSApp.active) return NO;
    NSString *middle = [NSString stringWithFormat:@"[%C]\n[TEXT]", (unichar)NSAttachmentCharacter];
    NSRange textRange = [middle rangeOfString:@"TEXT"];
    NSRange target = image ? [initialDocument rangeOfString:@"PNG"] : textRange;
    NSTextView *view = document.view;
    if (!focusedDocument(window, document) || !selected(view, target) ||
        ![view.string isEqualToString:(image ? initialDocument : middle)] ||
        (image ? document.storage.containsAttachments : !preservedImage(document))) return NO;
    NSPasteboard *board = namedBoard(name);
    NSPasteboardType type = format(image ? "image/png" : "text/plain");
    if (!board || board.changeCount != before + 1 || board.pasteboardItems.count != 1 ||
        ![board.pasteboardItems.firstObject.types containsObject:type]) return NO;
    NSData *bytes = [board dataForType:type];
    if (!bytes.length || bytes.length > byteLimit(type)) return NO;
    if (image) {
        const char *fixture = getenv("TODO_NOW_FOCUS_PNG");
        if (!fixture) return NO;
        NSData *reference = [[NSData alloc] initWithBase64EncodedString:[NSString stringWithUTF8String:fixture] options:0];
        NSBitmapImageRep *png = [NSBitmapImageRep imageRepWithData:bytes];
        NSBitmapImageRep *original = [NSBitmapImageRep imageRepWithData:reference];
        document.pixels = raster(original.CGImage);
        if (![raster(png.CGImage) isEqualToData:document.pixels]) return NO;
    } else if (![bytes isEqualToData:[sampleText dataUsingEncoding:NSUTF8StringEncoding]]) return NO;
    if (!receivable(board,type,bytes) || board.changeCount != before + 1) return NO;
    @try {
        view.editable = YES;
        if (!selected(view, target) || window.firstResponder != view ||
            ![view readSelectionFromPasteboard:board]) return NO;
    } @finally {
        view.editable = NO;
        [view unregisterDraggedTypes];
    }
    NSString *result = image ? middle : [middle stringByReplacingCharactersInRange:textRange withString:sampleText];
    if (!focusedDocument(window, document) || ![view.string isEqualToString:result]) return NO;
    if (image) {
        id attachment = [document.storage attribute:NSAttachmentAttributeName atIndex:1 effectiveRange:NULL];
        if (![attachment isKindOfClass:NSTextAttachment.class]) return NO;
        document.attachment = attachment;
        view.selectedRange = textRange;
        if (!selected(view, textRange)) return NO;
    } else if (checkDrawing(view, NSMakeRange(textRange.location, sampleText.length))) return NO;
    return preservedImage(document) && focusedDocument(window, document) && board.changeCount == before + 1;
}
#else
// 不返回内容、板名或错误正文。仅报告本次固定类型的字节是否完全一致。
int main(int argc, char **argv) {
    @autoreleasepool {
        @try {
            BOOL editor = argc == 4 && !strcmp(argv[3], "--check-editor");
            if ((argc != 3 && !editor) || !optedIn() || !validName(argv[1]) || isatty(STDIN_FILENO)) return 1;
            NSPasteboardType type = format(argv[2]);
            size_t limit = byteLimit(type);
            if (!limit) return 1;
            NSMutableData *expected = [NSMutableData dataWithLength:limit + 1];
            size_t n = fread(expected.mutableBytes, 1, limit + 1, stdin);
            if (!n || n > limit || ferror(stdin) || !feof(stdin)) return 1;
            expected.length = n;
            NSPasteboard *board = namedBoard(argv[1]);
            if (!board || ![board.types containsObject:type]) return 1;
            NSInteger count = board.changeCount;
            NSArray<NSPasteboardItem *> *items = board.pasteboardItems;
            if (items.count != 1 || ![items.firstObject.types containsObject:type]) return 1;
            NSData *actual = [board dataForType:type];
            if (![expected isEqualToData:actual] || count != board.changeCount ||
                !receivable(board, type, expected) || count != board.changeCount) return 1;
            if (!editor) return 0;
            [NSApplication sharedApplication];
            if (![NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory]) return 10;
            for (int step = 0; step < 2; ++step) {
                if (count != board.changeCount) return 1;
                int status = checkEditor(board, type, expected, step == 0);
                if (status) return status + step * 20;
            }
            return count == board.changeCount ? 0 : 1;
        } @catch (NSException *exception) {
            return 1;
        }
    }
}

#endif
#else

#include <node_api.h>

static napi_value fail(napi_env env) {
    napi_throw_error(env, NULL, "private-board-unavailable");
    return NULL;
}

// N-API 的字符串可能带内嵌 NUL，或长于目标缓冲区。不能截断后再判断板名。
static BOOL stringArg(napi_env env, napi_value value, char *out, size_t capacity) {
    size_t size = 0, copied = 0;
    return napi_get_value_string_utf8(env, value, NULL, 0, &size) == napi_ok &&
           size > 0 && size < capacity &&
           napi_get_value_string_utf8(env, value, out, capacity, &copied) == napi_ok &&
           copied == size && strlen(out) == size;
}

static napi_value writePrivate(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        @try {
            napi_value args[4], result;
            size_t argc = 4, size = 0;
            char name[64], type[16];
            bool buffer = false;
            void *bytes = NULL;
            if (!optedIn() || napi_get_cb_info(env, info, &argc, args, NULL, NULL) || argc != 3 ||
                !stringArg(env, args[0], name, sizeof(name)) || !validName(name) ||
                !stringArg(env, args[1], type, sizeof(type)) ||
                napi_is_buffer(env, args[2], &buffer) || !buffer ||
                napi_get_buffer_info(env, args[2], &bytes, &size)) return fail(env);
            BOOL release = !strcmp(type, "release");
            NSPasteboardType uti = format(type);
            if (release ? size != 0 : (!bytes || !size || size > byteLimit(uti))) return fail(env);
            NSPasteboard *board = namedBoard(name);
            if (!board) return fail(env);
            if (release) {
                [board releaseGlobally];
            } else {
                NSPasteboardItem *item = [NSPasteboardItem new];
                if (![item setData:[NSData dataWithBytes:bytes length:size] forType:uti]) return fail(env);
                NSInteger count = [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
                if (count < 0 || ![board writeObjects:@[item]] || board.changeCount != count) return fail(env);
            }
            if (napi_get_boolean(env, true, &result)) return fail(env);
            return result;
        } @catch (NSException *exception) {
            return fail(env);
        }
    }
}

NAPI_MODULE_INIT() {
    (void)exports;
    napi_value fn;
    if (!optedIn() || napi_create_function(env, "writePrivate", NAPI_AUTO_LENGTH, writePrivate, NULL, &fn))
        return fail(env);
    return fn;
}
#endif
