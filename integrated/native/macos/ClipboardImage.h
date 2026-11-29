#pragma once
#import "NativeAPI.h"
// Only the caller invoked by the explicit hotkey / capture intent obtains the
// general pasteboard; these routines never discover one, follow URLs or read files.
NSDictionary *ssjCaptureMiss(NSString *why);
NSDictionary *ssjCaptureItem(NSPasteboard *board,NSUInteger fieldLimit);
NSImage *ssjDraftPreview(NSString *wire);
