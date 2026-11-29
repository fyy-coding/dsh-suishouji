// Build on macOS with the real SDK. The cross-only declarations are the 64-bit
// public ABI used by this UI, not copies of a framework or an Objective-C runtime.
#pragma once
#if !defined(SSJ_CROSS)
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>
#else
#import <objc/objc.h>
#include <stddef.h>
#include <stdint.h>
typedef unsigned long NSUInteger; typedef long NSInteger; typedef double CGFloat;
typedef struct CGPoint { CGFloat x,y; } NSPoint; typedef struct CGSize { CGFloat width,height; } NSSize;
typedef struct CGRect { NSPoint origin; NSSize size; } NSRect;
typedef struct _NSRange { NSUInteger location,length; } NSRange;
#define NSMakeRect(x,y,w,h) ((NSRect){{x,y},{w,h}})
#define NSMakeSize(w,h) ((NSSize){w,h})
#define NSMakePoint(x,y) ((NSPoint){x,y})
@class NSString, NSArray, NSDictionary, NSMutableArray, NSData, NSError, NSEvent, NSView, NSWindow, NSApplication, NSButton, NSNotification, NSTextContainer, NSMenu, NSURL, NSClipView;
typedef struct {unsigned long state;id __unsafe_unretained *itemsPtr;unsigned long *mutationsPtr;unsigned long extra[5];} NSFastEnumerationState;
@protocol NSFastEnumeration
- (NSUInteger)countByEnumeratingWithState:(NSFastEnumerationState *)state objects:(id __unsafe_unretained [])buf count:(NSUInteger)len;
@end
__attribute__((objc_root_class)) @interface NSObject
+ (id)alloc; + (Class)class; - (id)init; - (Class)class; - (id)copy; - (id)mutableCopy; - (BOOL)isKindOfClass:(Class)c; - (BOOL)respondsToSelector:(SEL)s; - (BOOL)isEqual:(id)o;
- (void)performSelectorOnMainThread:(SEL)s withObject:(id)o waitUntilDone:(BOOL)wait modes:(NSArray *)m;
- (void)performSelector:(SEL)s withObject:(id)o afterDelay:(double)t;
+ (void)cancelPreviousPerformRequestsWithTarget:(id)target selector:(SEL)s object:(id)o;
@end
@interface NSException : NSObject @end
@interface NSString : NSObject
@property(readonly) NSUInteger length; @property(readonly) const char *UTF8String;
+ (id)stringWithFormat:(NSString *)format,...; - (BOOL)isEqualToString:(NSString *)s;
- (NSArray *)componentsSeparatedByString:(NSString *)s; - (NSUInteger)lengthOfBytesUsingEncoding:(NSUInteger)e;
enum {NSUTF8StringEncoding=4};
@end
@interface NSNumber : NSObject
+ (id)numberWithBool:(BOOL)b; - (BOOL)boolValue;
@end
@interface NSArray : NSObject <NSFastEnumeration>
+ (id)arrayWithObjects:(const id [])objects count:(NSUInteger)count;
@property(readonly) NSUInteger count; @property(readonly) id lastObject;
- (id)objectAtIndexedSubscript:(NSUInteger)i; - (NSString *)componentsJoinedByString:(NSString *)s;
@end
@interface NSMutableArray : NSArray
+ (id)array; - (void)addObject:(id)obj;
@end
@interface NSDictionary : NSObject <NSFastEnumeration>
+ (id)dictionaryWithObjects:(const id [])objects forKeys:(const id [])keys count:(NSUInteger)n;
- (id)objectForKeyedSubscript:(id)key;
@end
@interface NSMutableDictionary : NSDictionary
+ (id)dictionary; - (void)setObject:(id)o forKeyedSubscript:(id)k;
@end
@interface NSMutableSet : NSObject <NSFastEnumeration>
+ (id)set; @property(readonly) NSUInteger count; - (BOOL)containsObject:(id)o; - (void)addObject:(id)o; - (void)removeObject:(id)o; - (void)removeAllObjects;
@end
@interface NSData : NSObject
+ (id)dataWithBytesNoCopy:(void *)p length:(NSUInteger)n freeWhenDone:(BOOL)own;
- (id)initWithBase64EncodedString:(NSString *)s options:(NSUInteger)options;
- (NSString *)base64EncodedStringWithOptions:(NSUInteger)options;
+ (id)dataWithBytes:(const void *)p length:(NSUInteger)n; @property(readonly) NSUInteger length; @property(readonly) const void *bytes;
@end
@interface NSJSONSerialization : NSObject
+ (NSData *)dataWithJSONObject:(id)obj options:(NSUInteger)options error:(NSError **)e;
+ (id)JSONObjectWithData:(NSData *)data options:(NSUInteger)opts error:(NSError **)e;
@end
@interface NSURL : NSObject
@property(readonly) NSString *path;
@end
@interface NSNotification : NSObject
@property(readonly) id object;
@end
@interface NSUndoManager : NSObject
- (void)removeAllActions;
@end
@interface NSResponder : NSObject
@property(readonly) NSUndoManager *undoManager;
- (BOOL)hasMarkedText;
- (void)keyDown:(NSEvent *)event;
- (BOOL)performKeyEquivalent:(NSEvent *)event;
- (void)doCommandBySelector:(SEL)selector;
@end
@interface NSView : NSResponder
- (id)initWithFrame:(NSRect)r; - (void)addSubview:(NSView *)v; - (BOOL)isFlipped;
@property(copy) NSString *identifier;
@property NSRect frame; @property(readonly) NSRect bounds; @property NSUInteger autoresizingMask;
@end
@interface NSControl : NSView
@property(copy) NSString *stringValue; @property(weak) id target; @property SEL action; @property(getter=isEnabled) BOOL enabled;
@end
@interface NSFont : NSObject
+ (id)boldSystemFontOfSize:(CGFloat)s; + (id)systemFontOfSize:(CGFloat)s;
@end
@interface NSTextField : NSControl
+ (id)labelWithString:(NSString *)s; + (id)wrappingLabelWithString:(NSString *)s;
@property BOOL selectable; @property(copy) NSString *placeholderString; @property(strong) NSFont *font; @property NSInteger maximumNumberOfLines;
@end
@interface NSTextContainer : NSObject
@property BOOL widthTracksTextView; @property NSSize containerSize;
@end
@protocol NSTextViewDelegate @end
@interface NSTextView : NSView
@property NSRange selectedRange;
- (void)insertText:(id)value replacementRange:(NSRange)range;
- (void)setMarkedText:(id)value selectedRange:(NSRange)r replacementRange:(NSRange)rr;
- (void)unmarkText;
- (void)scrollRangeToVisible:(NSRange)range;
@property(copy) NSString *string; @property(getter=isRichText) BOOL richText; @property BOOL allowsUndo; @property(getter=isEditable) BOOL editable;
@property(getter=isHorizontallyResizable) BOOL horizontallyResizable; @property(getter=isVerticallyResizable) BOOL verticallyResizable; @property NSSize minSize; @property NSSize maxSize;
@property NSSize textContainerInset; @property(strong) NSFont *font; @property(readonly) NSTextContainer *textContainer; @property(weak) id<NSTextViewDelegate> delegate;
@property(getter=isAutomaticQuoteSubstitutionEnabled) BOOL automaticQuoteSubstitutionEnabled;
@property(getter=isAutomaticDashSubstitutionEnabled) BOOL automaticDashSubstitutionEnabled;
@property(getter=isContinuousSpellCheckingEnabled) BOOL continuousSpellCheckingEnabled;
@property(getter=isAutomaticSpellingCorrectionEnabled) BOOL automaticSpellingCorrectionEnabled;
@property(getter=isAutomaticTextReplacementEnabled) BOOL automaticTextReplacementEnabled;
@end
@interface NSClipView : NSView
- (void)scrollToPoint:(NSPoint)p;
@end
@interface NSScrollView : NSView
@property BOOL hasVerticalScroller; @property BOOL autohidesScrollers; @property NSUInteger borderType;
@property(strong) NSView *documentView; @property(readonly) NSClipView *contentView; @property(readonly) NSSize contentSize;
- (void)reflectScrolledClipView:(NSClipView *)v;
@end
@interface NSButton : NSControl
@property NSUInteger bezelStyle; - (BOOL)acceptsFirstResponder;
+ (id)buttonWithTitle:(NSString *)s target:(id)t action:(SEL)a; + (id)checkboxWithTitle:(NSString *)s target:(id)t action:(SEL)a;
@property(copy) NSString *title; @property NSInteger state;
@end
@protocol NSWindowDelegate @end
@interface NSWindow : NSResponder
- (id)initWithContentRect:(NSRect)r styleMask:(NSUInteger)m backing:(NSUInteger)b defer:(BOOL)d;
@property(copy) NSString *title; @property(strong) NSView *contentView; @property(weak) id<NSWindowDelegate> delegate;
@property BOOL releasedWhenClosed; @property NSInteger level; @property NSUInteger collectionBehavior;
@property(readonly) NSResponder *firstResponder; @property(readonly,getter=isVisible) BOOL visible;
- (void)setContentSize:(NSSize)s; - (void)center; - (void)makeKeyAndOrderFront:(id)o; - (void)orderOut:(id)o;
- (BOOL)makeFirstResponder:(NSResponder *)r; - (void)sendEvent:(NSEvent *)event;
@end
@interface NSEvent : NSObject
@property(readonly) NSUInteger type; @property(readonly) unsigned short keyCode; @property(readonly) NSUInteger modifierFlags; @property(readonly,getter=isARepeat) BOOL ARepeat;
@end
@interface NSMenuItem : NSObject
- (id)initWithTitle:(NSString *)s action:(SEL)a keyEquivalent:(NSString *)eq; @property(strong) NSMenu *submenu;
@end
@interface NSMenu : NSObject
- (id)initWithTitle:(NSString *)s; - (void)addItem:(NSMenuItem *)i; - (NSMenuItem *)addItemWithTitle:(NSString *)s action:(SEL)a keyEquivalent:(NSString *)eq;
@end
@protocol NSApplicationDelegate @end
@interface NSApplication : NSResponder
@property(weak) id<NSApplicationDelegate> delegate;
+ (NSApplication *)sharedApplication; @property(strong) NSMenu *mainMenu; @property(readonly,getter=isActive) BOOL active;
- (BOOL)setActivationPolicy:(NSInteger)p; - (void)activateIgnoringOtherApps:(BOOL)b; - (void)run; - (void)hide:(id)o;
@end
@interface NSAlert : NSObject
@property(copy) NSString *messageText; @property(copy) NSString *informativeText; - (NSButton *)addButtonWithTitle:(NSString *)s; - (NSInteger)runModal;
@end
@interface NSOpenPanel : NSWindow
+ (id)openPanel; @property BOOL canChooseDirectories; @property BOOL canChooseFiles; @property BOOL canCreateDirectories; @property BOOL allowsMultipleSelection;
@property(readonly) NSURL *URL; - (NSInteger)runModal;
@end
@interface NSPasteboardItem : NSObject
@property(readonly) NSArray *types;
- (NSData *)dataForType:(NSString *)type; - (NSString *)stringForType:(NSString *)type;
@end
@interface NSPasteboard : NSObject
+ (id)generalPasteboard; @property(readonly) NSArray *pasteboardItems;
@end
typedef const void *CFTypeRef; typedef const struct __CFData *CFDataRef; typedef const struct __CFDictionary *CFDictionaryRef; typedef const struct __CFString *CFStringRef;
typedef struct CGImage *CGImageRef; typedef struct CGImageSource *CGImageSourceRef; typedef struct CGContext *CGContextRef; typedef struct CGColorSpace *CGColorSpaceRef;
extern void CFRelease(CFTypeRef object);
extern CGImageSourceRef CGImageSourceCreateWithData(CFDataRef data,CFDictionaryRef opts);
extern size_t CGImageSourceGetCount(CGImageSourceRef source); extern int CGImageSourceGetStatusAtIndex(CGImageSourceRef source,size_t idx);
extern CGImageRef CGImageSourceCreateImageAtIndex(CGImageSourceRef source,size_t idx,CFDictionaryRef opts);
extern const CFStringRef kCGImageSourceShouldCache; enum {kCGImageStatusComplete=0};
extern size_t CGImageGetWidth(CGImageRef image),CGImageGetHeight(CGImageRef image);extern void CGImageRelease(CGImageRef image);
extern const CFStringRef kCGColorSpaceSRGB; extern CGColorSpaceRef CGColorSpaceCreateWithName(CFStringRef name); extern void CGColorSpaceRelease(CGColorSpaceRef space);
extern CGContextRef CGBitmapContextCreate(void *data,size_t width,size_t height,size_t bpc,size_t stride,CGColorSpaceRef space,uint32_t bitmapInfo);
extern void CGContextDrawImage(CGContextRef c,NSRect rect,CGImageRef image);extern void CGContextRelease(CGContextRef c);
enum {kCGImageAlphaPremultipliedLast=1,kCGBitmapByteOrder32Big=4<<12,NSImageScaleProportionallyDown=0};
@interface NSImage : NSObject
- (id)initWithCGImage:(CGImageRef)image size:(NSSize)size;
@end
@interface NSImageView : NSControl
@property(strong) NSImage *image; @property NSUInteger imageScaling;
@end
extern NSString *const NSPasteboardTypeString; extern NSString *const NSRunLoopCommonModes; extern NSString *const NSModalPanelRunLoopMode;
enum {NSApplicationActivationPolicyAccessory=1,NSWindowStyleMaskTitled=1,NSWindowStyleMaskClosable=2,NSBackingStoreBuffered=2,NSFloatingWindowLevel=3,NSWindowCollectionBehaviorMoveToActiveSpace=2,NSWindowCollectionBehaviorFullScreenAuxiliary=256,NSBezelBorder=2,NSViewWidthSizable=2,NSEventTypeKeyDown=10,NSEventModifierFlagShift=1<<17,NSEventModifierFlagControl=1<<18,NSEventModifierFlagOption=1<<19,NSEventModifierFlagCommand=1<<20,NSModalResponseOK=1,NSAlertSecondButtonReturn=1001};
typedef struct OpaqueEventHotKeyRef *EventHotKeyRef; typedef struct OpaqueEventHandlerRef *EventHandlerRef; typedef struct OpaqueEventRef *EventRef; typedef struct OpaqueEventTargetRef *EventTargetRef; typedef struct OpaqueEventHandlerCallRef *EventHandlerCallRef;
typedef int32_t OSStatus; typedef uint32_t UInt32; typedef struct {UInt32 signature,id;} EventHotKeyID; typedef struct {UInt32 eventClass,eventKind;} EventTypeSpec;
typedef OSStatus (*EventHandlerUPP)(EventHandlerCallRef,EventRef,void *);
extern EventTargetRef GetApplicationEventTarget(void);
extern OSStatus InstallEventHandler(EventTargetRef,EventHandlerUPP,UInt32,const EventTypeSpec *,void *,EventHandlerRef *);
extern OSStatus RegisterEventHotKey(UInt32,UInt32,EventHotKeyID,EventTargetRef,UInt32,EventHotKeyRef *);
extern OSStatus UnregisterEventHotKey(EventHotKeyRef); extern OSStatus RemoveEventHandler(EventHandlerRef);
extern OSStatus GetEventParameter(EventRef,UInt32,UInt32,UInt32 *,UInt32,UInt32 *,void *);
enum {kEventHotKeyExclusive=1,kEventClassKeyboard=0x6b657962,kEventHotKeyPressed=5,kEventParamDirectObject=0x2d2d2d2d,typeEventHotKeyID=0x686b6964,eventNotHandledErr=-9874,cmdKey=0x0100,shiftKey=0x0200,optionKey=0x0800,controlKey=0x1000};
#endif
