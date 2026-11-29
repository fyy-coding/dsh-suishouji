// Test-only dylib (not linked into, copied to, or installed with the plugin).
// The Python harness loads it into ONLY the child it starts. Synthetic NSEvents
// go directly to that child's own window; never post to an app/system event queue.
// No event tap, Accessibility/Screen Recording permission or system-wide hook.
#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>
#import <objc/runtime.h>
#import <mach-o/dyld.h>
#include <dlfcn.h>
#include <limits.h>
#include <stdlib.h>
#include <unistd.h>

static NSPasteboard *fixturePasteboard(id receiver, SEL selector) {
    (void)receiver; (void)selector;
    // A direct call from CaptureWindow on any tested path is a regression.
    // Allow incidental AppKit calls (e.g. when building an Edit menu) only
    // against an empty private board; never call the original implementation.
    Dl_info info = {0};
    if (dladdr(__builtin_return_address(0), &info) &&
        info.dli_fbase == (const void *)_dyld_get_image_header(0)) _exit(87);
    static NSPasteboard *board;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ board = [NSPasteboard pasteboardWithUniqueName]; });
    return board;
}

// Walk only the content tree (never mistake titlebar controls for capture buttons).
static BOOL inspectControls(NSView *v, NSMutableArray<NSTextView *> *fields) {
    if ([v isKindOfClass:[NSButton class]]) return NO;
    if ([v isKindOfClass:[NSTextField class]] && [(NSTextField *)v isEditable]) return NO;
    if ([v isKindOfClass:[NSTextView class]] && [(NSTextView *)v isEditable]) {
        if (v.isHiddenOrHasHiddenAncestor || NSIsEmptyRect(v.visibleRect)) return NO;
        [fields addObject:(NSTextView *)v];
    }
    for (NSView *child in v.subviews) if (!inspectControls(child, fields)) return NO;
    return YES;
}

// Inspect only the preview in this helper's content tree. Never read a screen
// pixel. The fixture host owns the only image (3×2 static RGB PNG).
static void collectPreviews(NSView *v, NSMutableArray<NSView *> *previews) {
    if ([v.identifier isEqualToString:@"suishouji.image"]) [previews addObject:v];
    for (NSView *child in v.subviews) collectPreviews(child, previews);
}

static char fixturePreview(NSWindow *editor) {
    NSMutableArray<NSView *> *previews = [NSMutableArray array];
    collectPreviews(editor.contentView, previews);
    if (previews.count == 0) return '-';
    if (previews.count != 1 || ![previews.firstObject isKindOfClass:[NSImageView class]]) return '?';
    NSImageView *v = (NSImageView *)previews.firstObject;
    if (!v.image) return '-';
    if (v.isHiddenOrHasHiddenAncestor || NSIsEmptyRect(v.visibleRect) || !v.image.isValid) return '?';
    for (NSImageRep *r in v.image.representations) {
        if (r.pixelsWide == 3 && r.pixelsHigh == 2) return 'I';
    }
    return '?';
}

static char inspectOrSendLocalKey(char request) {
    NSWindow *editor = nil;
    for (NSWindow *w in [NSApp windows]) {
        if (!w.isVisible || !(w.styleMask & NSWindowStyleMaskTitled)) continue;
        if (editor || ![w.title isEqualToString:@"随手记"]) return '?';
        editor = w;
    }
    if (request == 'V') return editor ? 'E' : 'H';
    if (!editor) return '?';
    if (request == 'I') return fixturePreview(editor); // independent of editability while awaiting Host ACK
    NSMutableArray<NSTextView *> *fields = [NSMutableArray array];
    if (!inspectControls(editor.contentView, fields) || fields.count != 2) return '?';
    NSTextView *raw = nil, *notes = nil;
    for (NSTextView *field in fields) {
        if ([field.identifier isEqualToString:@"suishouji.raw"]) raw = field;
        if ([field.identifier isEqualToString:@"suishouji.thoughts"]) notes = field;
    }
    if (!raw || !notes) return '?';
    char focus = (editor.firstResponder == raw) ? 'R' : (editor.firstResponder == notes) ? 'N' : '?';
    if (request == 'F' || focus == '?') return focus;

    // These are the ONLY test keys, only sent when one trusted editor is present
    // and the first responder is one of its named editable controls. NSWindow
    // routes keyDown through the production NSTextView and input context.
    unsigned short code;
    NSString *chars;
    NSEventModifierFlags mods = 0;
    switch (request) {
        case 'X': code = 7; chars = @"x"; break;
        case 'T': code = 48; chars = @"\t"; break;
        case 'B': code = 48; chars = @"\x19"; mods = NSEventModifierFlagShift; break; // NSBackTabCharacter
        case 'J': code = 36; chars = @"\r"; mods = NSEventModifierFlagShift; break;
        case 'S': code = 36; chars = @"\r"; break;
        case 'L': code = 53; chars = @"\x1b"; break;
        case 'D': code = 51; chars = @"\x7f"; mods = NSEventModifierFlagCommand | NSEventModifierFlagShift; break;
        default: return '?';
    }
    NSEvent *e = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
                              modifierFlags:mods timestamp:NSProcessInfo.processInfo.systemUptime
                               windowNumber:editor.windowNumber context:nil
                                 characters:chars charactersIgnoringModifiers:chars isARepeat:NO keyCode:code];
    if (!e) return '?';
    // Command shortcuts are first offered as key equivalents by AppKit before
    // NSWindow's ordinary keyDown dispatch. Route within this window only.
    if (request == 'D' && [editor performKeyEquivalent:e]) return 'K';
    [editor sendEvent:e];
    return 'K';
}

@interface SSJSmokePrivacyGuard : NSObject @end
@implementation SSJSmokePrivacyGuard
+ (void)load {
    // Fail closed: handshake on a private inherited socketpair before init is sent.
    const char *s = getenv("SSJ_GUARD_FD");
    if (!s) _exit(88);
    char *end = NULL;
    long fd = strtol(s, &end, 10);
    if (*s == '\0' || *end != '\0' || fd < 3 || fd > INT_MAX) _exit(88);
    Method m = class_getClassMethod([NSPasteboard class], @selector(generalPasteboard));
    if (!m || !method_setImplementation(m, (IMP)fixturePasteboard)) _exit(88);
    if (write((int)fd, "G", 1) != 1) _exit(88);
    // Query/interact solely with this child's AppKit objects. No WindowServer
    // enumeration, pixels, global input, window titles in logs, or AX access.
    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        char request;
        while (read((int)fd, &request, 1) == 1) {
            __block char state = '?';
            dispatch_sync(dispatch_get_main_queue(), ^{
                @autoreleasepool { state = inspectOrSendLocalKey(request); }
            });
            if (write((int)fd, &state, 1) != 1) break;
        }
        close((int)fd);
    });
}
@end
