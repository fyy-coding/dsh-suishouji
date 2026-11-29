// A DSH-managed view, never a standalone note application. No application files,
// port, URL scheme, global input monitor, accessibility request or clipboard timer.
#import "HotKey.h"
#import "ClipboardImage.h"
#include <unistd.h>
#include <sys/stat.h>
#include <signal.h>
#include <pthread.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>

static const NSUInteger fieldLimit=512*1024, frameLimit=16*1024*1024;
static NSString *str(id v){return [v isKindOfClass:[NSString class]] ? v : @"";}
static NSDictionary *dict(id v){return [v isKindOfClass:[NSDictionary class]] ? v : @{};}
static NSArray *array(id v){return [v isKindOfClass:[NSArray class]] ? v : @[];}
static BOOL eq(NSString *a,NSString *b){return [a isEqualToString:b];}
static NSArray *fields(void){return @[@"raw",@"title",@"thoughts",@"tags",@"source"];}
static BOOL pipeFD(int fd){struct stat st;return !isatty(fd)&&!fstat(fd,&st)&&(S_ISFIFO(st.st_mode)||S_ISSOCK(st.st_mode));}
// All writes are from the main thread. Complete both partial writes and EINTRs.
static void bytesOut(const void *p,size_t n){const unsigned char *b=p;while(n){ssize_t w=write(1,b,n);if(w<0&&errno==EINTR)continue;if(w<=0)_exit(0);b+=w;n-=(size_t)w;}}
static void sendFrame(NSDictionary *value){NSData *d=[NSJSONSerialization dataWithJSONObject:value options:(1UL<<3) /* NSJSONWritingWithoutEscapingSlashes */ error:NULL];if(!d || d.length>frameLimit)_exit(1);bytesOut(d.bytes,d.length);bytesOut("\n",1);}
static void action(NSString *name){sendFrame(@{@"t":name});}
// Bounded framing, including malformed input without LF. EOF is an immediate
// process lifetime boundary even while a system sheet is open. Nothing is logged.
static NSDictionary *readFrame(void){
    size_t cap=4096,n=0;unsigned char *b=malloc(cap);if(!b)_exit(1);
    for(;;){int c=getc(stdin);if(c==EOF){if(ferror(stdin)&&errno==EINTR){clearerr(stdin);continue;}free(b);return nil;}if(c=='\n')break;
        if(n==frameLimit){free(b);return nil;}if(n==cap){cap*=2;unsigned char *v=realloc(b,cap);if(!v)_exit(1);b=v;}b[n++]=(unsigned char)c;}
    NSData *d=[NSData dataWithBytes:b length:n];free(b);id msg=[NSJSONSerialization JSONObjectWithData:d options:0 error:NULL];return [msg isKindOfClass:[NSDictionary class]]?msg:nil;
}

@class CaptureController;
@interface Canvas : NSView @end
@implementation Canvas
- (BOOL)isFlipped{return YES;}
@end
@protocol EditorActions
- (void)save:(id)sender;
- (void)hide:(id)sender;
- (void)cycleField:(id)sender;
- (void)committedChange:(id)sender;
@end

// Map only commands that AppKit's input method has actually delivered to the
// text client. A candidate confirmation/cancellation may consume the key itself;
// never turn one physical key into both an IME operation and a save/hide.
typedef enum { EditOrdinary, EditSave, EditNewline, EditLater, EditField } EditorKey;
static NSUInteger editModifiers(NSEvent *e){return e.modifierFlags&(NSEventModifierFlagControl|NSEventModifierFlagCommand|NSEventModifierFlagOption|NSEventModifierFlagShift);}
@interface DraftTextView : NSTextView
@property(weak) id<EditorActions> actions;
- (BOOL)composing;
@end
@implementation DraftTextView { EditorKey _pending; NSUInteger _imeDepth; }
// NSTextView may deliver textDidChange inside input-client calls. Publish only
// committed text, never intermediate marked strings. Recheck after IME returns,
// even if there was no final change notification (e.g. candidate cancellation).
- (BOOL)composing{return _imeDepth!=0||[self hasMarkedText];}
- (void)setMarkedText:(id)s selectedRange:(NSRange)r replacementRange:(NSRange)rr {
    _imeDepth++;@try{[super setMarkedText:s selectedRange:r replacementRange:rr];}@finally{_imeDepth--;}
    if(![self composing])[self.actions committedChange:self];
}
- (void)insertText:(id)s replacementRange:(NSRange)r {
    _imeDepth++;@try{[super insertText:s replacementRange:r];}@finally{_imeDepth--;}
    if(![self composing])[self.actions committedChange:self];
}
- (void)unmarkText {
    BOOL was=[self composing];_imeDepth++;@try{[super unmarkText];}@finally{_imeDepth--;}
    if(was&&![self composing])[self.actions committedChange:self];
}
- (void)keyDown:(NSEvent *)event {
    NSUInteger mods=editModifiers(event);EditorKey key=EditOrdinary;
    if(event.keyCode==36||event.keyCode==76){
        if(!mods)key=EditSave;
        else if(mods==NSEventModifierFlagShift)key=EditNewline;
    }else if(event.keyCode==53&&!mods)key=EditLater;
    else if(event.keyCode==48&&(mods==0||mods==NSEventModifierFlagShift))key=EditField;
    if(key!=EditOrdinary&&event.isARepeat)return;
    EditorKey previous=_pending;
    _pending=[self hasMarkedText]?EditOrdinary:key;
    [super keyDown:event]; // NSTextInputContext first; preserve text bindings/IME.
    _pending=previous;
}
- (void)doCommandBySelector:(SEL)sel {
    BOOL newline=sel==@selector(insertNewline:)||sel==@selector(insertLineBreak:)||sel==@selector(insertNewlineIgnoringFieldEditor:)||sel==@selector(insertParagraphSeparator:);
    if(![self hasMarkedText]&&(_pending==EditSave||_pending==EditNewline)&&newline){
        EditorKey key=_pending;_pending=EditOrdinary;
        if(key==EditSave)[self.actions save:self];
        else if(self.isEditable)[self insertText:@"\n" replacementRange:self.selectedRange];
        return;
    }
    if(![self hasMarkedText]&&_pending==EditLater&&(sel==@selector(cancelOperation:)||sel==@selector(complete:))){
        _pending=EditOrdinary;[self.actions hide:self];return;
    }
    if(![self hasMarkedText]&&_pending==EditField&&(sel==@selector(insertTab:)||sel==@selector(insertTabIgnoringFieldEditor:)||sel==@selector(insertBacktab:))){
        _pending=EditOrdinary;[self.actions cycleField:self];return;
    }
    [super doCommandBySelector:sel];
}
@end
@interface CapturePanel : NSWindow
@property(weak) CaptureController *owner;
@end
@interface CaptureController : NSObject <NSApplicationDelegate,NSWindowDelegate,NSTextViewDelegate,EditorActions>
- (id)initWithInit:(NSDictionary *)msg;
- (void)handle:(NSDictionary *)msg;
- (void)capture;
- (BOOL)consumeEvent:(NSEvent *)e;
- (BOOL)removeImageKey:(NSEvent *)e;
@end
@implementation CapturePanel
- (BOOL)performKeyEquivalent:(NSEvent *)e{return [self.owner removeImageKey:e]||[super performKeyEquivalent:e];}
- (void)sendEvent:(NSEvent *)e{if(![self.owner consumeEvent:e])[super sendEvent:e];}
@end

// Widgets have explicit frames in a flipped content view. No nib, bundled fonts,
// web engine or desktop package. Use AppKit's system colors and text engine.
static NSTextField *caption(NSView *p,NSString *value,double x,double y,double w,double h,BOOL heading){
    NSTextField *f=[NSTextField wrappingLabelWithString:value];f.frame=NSMakeRect(x,y,w,h);f.font=heading?[NSFont boldSystemFontOfSize:16]:[NSFont systemFontOfSize:13];[p addSubview:f];return f;
}
static NSButton *button(NSView *p,NSString *title,id target,SEL sel,double x,double y,double w){
    NSButton *b=[NSButton buttonWithTitle:title target:target action:sel];b.frame=NSMakeRect(x,y,w,30);[p addSubview:b];return b;
}
static NSButton *check(NSView *p,NSString *title,id target,SEL sel,double y,double w){
    NSButton *b=[NSButton checkboxWithTitle:title target:target action:sel];b.frame=NSMakeRect(6,y,w-12,24);[p addSubview:b];return b;
}
static NSScrollView *scroll(NSView *p,double x,double y,double w,double h){
    NSScrollView *s=[[NSScrollView alloc] initWithFrame:NSMakeRect(x,y,w,h)];s.hasVerticalScroller=YES;s.autohidesScrollers=YES;s.borderType=NSBezelBorder;[p addSubview:s];return s;
}
static NSTextView *textBox(NSView *p,NSString *text,BOOL editable,double x,double y,double w,double h){
    NSScrollView *sv=scroll(p,x,y,w,h);NSSize size=sv.contentSize;
    NSTextView *f=editable?[[DraftTextView alloc] initWithFrame:NSMakeRect(0,0,size.width,size.height)]:[[NSTextView alloc] initWithFrame:NSMakeRect(0,0,size.width,size.height)];f.minSize=NSMakeSize(0,size.height);f.maxSize=NSMakeSize(1e7,1e7);f.verticallyResizable=YES;f.horizontallyResizable=NO;f.autoresizingMask=NSViewWidthSizable;
    f.textContainer.containerSize=NSMakeSize(size.width,1e7);f.textContainer.widthTracksTextView=YES;f.textContainerInset=NSMakeSize(5,3);
    f.richText=NO;f.editable=editable;f.allowsUndo=editable;f.automaticDashSubstitutionEnabled=NO;f.automaticQuoteSubstitutionEnabled=NO;f.continuousSpellCheckingEnabled=NO;f.automaticSpellingCorrectionEnabled=NO;f.automaticTextReplacementEnabled=NO;f.font=[NSFont systemFontOfSize:14];f.string=text;sv.documentView=f;return f;
}
static NSTextField *single(NSView *p,NSString *s,double y,double w){NSTextField *f=[[NSTextField alloc]initWithFrame:NSMakeRect(20,y,w,26)];f.stringValue=s;[p addSubview:f];return f;}
static void editMenu(void){
    NSMenu *bar=[[NSMenu alloc]initWithTitle:@""];NSMenuItem *top=[[NSMenuItem alloc]initWithTitle:@"编辑" action:NULL keyEquivalent:@""];[bar addItem:top];NSMenu *edit=[[NSMenu alloc]initWithTitle:@"编辑"];top.submenu=edit;
    [edit addItemWithTitle:@"撤销" action:@selector(undo:) keyEquivalent:@"z"];[edit addItemWithTitle:@"重做" action:@selector(redo:) keyEquivalent:@"Z"];[edit addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];[edit addItemWithTitle:@"复制" action:@selector(copy:) keyEquivalent:@"c"];[edit addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];[edit addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];[NSApplication sharedApplication].mainMenu=bar;
}
static void *readLoop(void *target){
    CaptureController *controller=(__bridge CaptureController *)target;
    for(;;){@autoreleasepool{
        NSDictionary *m=readFrame();if(!m)_exit(0);
        [controller performSelectorOnMainThread:@selector(handle:) withObject:m waitUntilDone:NO modes:@[NSRunLoopCommonModes,NSModalPanelRunLoopMode]];
    }}
}

@implementation CaptureController {
    NSDictionary *_init,*_batch,*_pendingOpen;SSJHotKey *_keys;CapturePanel *_win;Canvas *_page;NSString *_mode,*_id,*_notice;
    NSMutableDictionary *_values,*_inputs,*_cfg,*_listIDs,*_resultIDs;NSMutableSet *_selected,*_approved,*_known;
    NSTextField *_status;NSButton *_generate,*_publish;NSScrollView *_listScroll,*_resultsScroll;
    BOOL _modal,_saving,_saved,_delayedHide,_tooBig,_sendingBatch,_awaitEditor,_awaitOpen,_hasImage,_previewOK;
}
- (id)initWithInit:(NSDictionary *)m {if((self=[super init])){_init=m;_selected=[NSMutableSet set];_approved=[NSMutableSet set];_known=[NSMutableSet set];}return self;}
- (void)applicationDidFinishLaunching:(NSNotification *)n {
    editMenu();_keys=[[SSJHotKey alloc]initWithTarget:self];sendFrame([_keys bind:str(_init[@"key"])]);_init=nil;
    pthread_t thread;if(pthread_create(&thread,NULL,readLoop,(__bridge void *)self))_exit(1);pthread_detach(thread);
}
- (void)cancelTimer{if(_delayedHide){[NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(hideNow:) object:nil];_delayedHide=NO;}}
- (void)message:(NSString *)s{_notice=s;_status.stringValue=s;}
- (void)detachEditor {
    _awaitOpen=NO;_pendingOpen=nil;[NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(flushOpen:) object:nil];
    for(NSString *k in _inputs){DraftTextView *f=_inputs[k];f.delegate=nil;f.actions=nil;}
    if(_inputs)[_win.undoManager removeAllActions];_inputs=nil;
}
- (void)page:(NSString *)mode width:(double)w height:(double)h {
    [self cancelTimer];[self detachEditor];BOOL fresh=!_win;if(fresh){_win=[[CapturePanel alloc]initWithContentRect:NSMakeRect(0,0,w,h) styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];_win.releasedWhenClosed=NO;_win.level=NSFloatingWindowLevel;_win.collectionBehavior=NSWindowCollectionBehaviorMoveToActiveSpace|NSWindowCollectionBehaviorFullScreenAuxiliary;_win.delegate=self;_win.owner=self;}
    _mode=mode;_status=nil;_generate=nil;_publish=nil;_listScroll=nil;_resultsScroll=nil;_inputs=nil;_cfg=nil;
    _page=[[Canvas alloc]initWithFrame:NSMakeRect(0,0,w,h)];_win.contentView=_page;[_win setContentSize:NSMakeSize(w,h)];if(fresh)[_win center];_win.title=eq(mode,@"editor")?@"随手记":eq(mode,@"settings")?@"随手记 · 设置":@"随手记 · 批量整理";
}
- (void)front:(NSResponder *)focus{[[NSApplication sharedApplication]activateIgnoringOtherApps:YES];[_win makeKeyAndOrderFront:nil];if(focus)[_win makeFirstResponder:focus];}
- (void)hideNow:(id)sender{(void)sender;[self cancelTimer];[self detachEditor];if([NSApplication sharedApplication].isActive)[[NSApplication sharedApplication]hide:nil];[_win orderOut:nil];_mode=nil;_id=nil;_values=nil;_inputs=nil;_cfg=nil;_batch=nil;_status=nil;_saving=_saved=_sendingBatch=_awaitEditor=_hasImage=_previewOK=NO;_page=nil;_win.contentView=nil;}
- (BOOL)validDraft {NSUInteger total=0;for(NSString *k in fields())total+=[str(_values[k]) lengthOfBytesUsingEncoding:NSUTF8StringEncoding];if(total>fieldLimit){_tooBig=YES;[self message:@"草稿超过 512 KiB。请分段摘录，当前文字仍在窗口内。 "];return NO;}if(_tooBig){_tooBig=NO;[self message:@""];}return YES;}
- (BOOL)snapshot:(NSString *)type {
    if(!eq(_mode,@"editor")||!_id.length||_saved)return YES;if(![self validDraft])return NO;
    NSMutableDictionary *v=[_values mutableCopy];v[@"t"]=type;v[@"id"]=_id;sendFrame(v);return YES;
}
- (void)editField:(NSString *)k label:(NSString *)l y:(double)y height:(double)h {
    caption(_page,l,20,y,490,18,NO);
    DraftTextView *f=(DraftTextView *)textBox(_page,str(_values[k]),YES,20,y+20,490,h);
    f.identifier=[NSString stringWithFormat:@"suishouji.%@",k];f.delegate=self;f.actions=self;_inputs[k]=f;
}
- (void)editorPaint:(NSImage *)image {
    double dy=_hasImage?134:0;[self page:@"editor" width:530 height:315+dy];_inputs=[NSMutableDictionary dictionary];
    if(_hasImage){caption(_page,@"图片预览",20,10,490,20,NO);if(image){
        NSImageView *preview=[[NSImageView alloc]initWithFrame:NSMakeRect(20,32,490,106)];preview.identifier=@"suishouji.image";preview.imageScaling=NSImageScaleProportionallyDown;preview.image=image;[_page addSubview:preview];
    }else caption(_page,@"这张草稿图片无法预览，已禁止保存。按 ⌘⇧⌫ 移除图片，文字和备注会保留。",20,44,490,72,NO);}
    [self editField:@"raw" label:@"原文" y:14+dy height:99];
    [self editField:@"thoughts" label:@"备注（可选）" y:145+dy height:64];
    caption(_page,_hasImage?@"Enter 保存 · Shift+Enter 换行 · Esc 暂存 · ⌘⇧⌫ 移除图片":@"Enter 保存 · Shift+Enter 换行 · Esc 暂存",20,241+dy,490,20,NO);
    _status=caption(_page,str(_notice),20,265+dy,490,40,NO);
    DraftTextView *focus=_inputs[(_hasImage||str(_values[@"raw"]).length)?@"thoughts":@"raw"];
    [self front:focus];focus.selectedRange=(NSRange){focus.string.length,0};
    [focus scrollRangeToVisible:focus.selectedRange];
}
- (void)cycleField:(id)sender {
    if(eq(_mode,@"editor")&&!_saving&&!_saved)[_win makeFirstResponder:_inputs[sender==_inputs[@"raw"]?@"thoughts":@"raw"]];
}
- (void)textDidChange:(NSNotification *)n {[self committedChange:n.object];}
- (void)committedChange:(id)sender {
    if(!eq(_mode,@"editor")||_saved||_saving||_awaitEditor)return;
    for(NSString *k in _inputs){DraftTextView *f=_inputs[k];if(sender!=f||[f composing])continue;
        if(!eq(_values[k],f.string)){_values[k]=f.string;[self snapshot:@"patch"];}
        if(_pendingOpen){[NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(flushOpen:) object:nil];[self performSelector:@selector(flushOpen:) withObject:nil afterDelay:0];}return;
    }
}
- (BOOL)composing {for(NSString *k in _inputs)if([((DraftTextView *)_inputs[k]) composing])return YES;return NO;}
- (void)save:(id)s{if(!eq(_mode,@"editor")||!_id.length||_saving||_saved||_awaitEditor)return;if(_hasImage&&!_previewOK){[self message:@"图片不可用，不能保存。按 ⌘⇧⌫ 移除图片后，可保存文字和备注。"];return;}if([self snapshot:@"save"]){_saving=YES;for(NSString *k in _inputs)((NSTextView *)_inputs[k]).editable=NO;}}
- (void)hide:(id)s{if(_saving||_awaitEditor)return;if([self snapshot:@"patch"])action(@"hide");}
- (BOOL)windowShouldClose:(id)sender{[self hide:sender];return NO;}
- (void)batch:(id)s{if(!_saving&&[self snapshot:@"patch"])action(@"batch");}
- (void)flushOpen:(id)sender {
    if(!_pendingOpen||_saving||_awaitEditor||[self composing])return;
    NSDictionary *next=_pendingOpen;_pendingOpen=nil;
    if(![self snapshot:@"patch"]){[self message:@"当前输入未能暂存，本次没有切换；请缩短后再按热键。"];return;}
    [self waitForEditor];_awaitOpen=YES;sendFrame(next);
}
- (void)open:(NSString *)origin {
    BOOL clipboard=eq(origin,@"clipboard");if(_modal||_saving||(_awaitEditor&&(!clipboard||!_awaitOpen)))return;
    [self cancelTimer];
    // Read at activation, not after IME/Host ACK. Never poll. At most one newer
    // snapshot can wait here, and leaving this editor drops it (including pixels).
    _pendingOpen=nil;
    if(clipboard){@try{_pendingOpen=ssjCaptureItem([NSPasteboard generalPasteboard],fieldLimit);}
        @catch(NSException *e){(void)e;_pendingOpen=ssjCaptureMiss(@"这次未导入：剪贴板当前不可读。");}}
    else _pendingOpen=@{@"t":@"open",@"origin":origin,@"raw":@"",@"message":@""};
    [self flushOpen:nil];
}
- (void)capture{[self open:@"clipboard"];}
- (void)returnToEditor:(id)s{[self open:@"return"];}
- (void)waitForEditor{_awaitEditor=YES;_awaitOpen=NO;for(NSString *k in _inputs)((NSTextView *)_inputs[k]).editable=NO;}
- (BOOL)removeImageKey:(NSEvent *)e {
    if(!eq(_mode,@"editor")||!_hasImage||!_id.length||e.type!=NSEventTypeKeyDown||e.keyCode!=51||editModifiers(e)!=(NSEventModifierFlagCommand|NSEventModifierFlagShift))return NO;
    NSResponder *r=_win.firstResponder;if([r respondsToSelector:@selector(hasMarkedText)]&&[(id)r hasMarkedText])return NO;
    if(!e.isARepeat&&!_awaitEditor&&!_saving&&!_saved&&[self snapshot:@"removeImage"])[self waitForEditor];return YES;
}
- (BOOL)consumeEvent:(NSEvent *)e {
    if([self removeImageKey:e])return YES;
    // Never intercept editor input in front of AppKit's input method. Only
    // settings/batch keep their existing window-level Escape behavior.
    if(eq(_mode,@"editor")||e.type!=NSEventTypeKeyDown||_modal||e.keyCode!=53||editModifiers(e))return NO;
    NSResponder *r=_win.firstResponder;if([r respondsToSelector:@selector(hasMarkedText)]&&[(id)r hasMarkedText])return NO;
    if(!e.isARepeat)[self hide:nil];return YES;
}
- (void)showSettings:(NSDictionary *)msg {
    [self page:@"settings" width:530 height:333];_cfg=[NSMutableDictionary dictionary];NSDictionary *cfg=dict(msg[@"cfg"]);
    caption(_page,@"保存位置与快捷键",20,16,490,25,YES);caption(_page,@"现有 Obsidian 笔记库目录",20,53,480,18,NO);_cfg[@"vault"]=single(_page,str(cfg[@"vault"]),74,385);button(_page,@"选择…",self,@selector(choose:),415,71,96);
    caption(_page,@"收件箱（相对于笔记库）",20,113,490,18,NO);_cfg[@"inbox"]=single(_page,str(cfg[@"inbox"]),134,490);caption(_page,@"全局快捷键，例如 Alt+Command+N",20,174,490,18,NO);_cfg[@"hotkey"]=single(_page,str(cfg[@"hotkey"]),195,490);
    _status=caption(_page,str(msg[@"message"]),20,237,490,45,NO);_status.selectable=YES;button(_page,@"取消",self,@selector(returnToEditor:),304,288,86);button(_page,@"保存设置",self,@selector(configure:),397,288,115);[self front:_cfg[@"vault"]];
}
- (void)choose:(id)s{NSOpenPanel *p=[NSOpenPanel openPanel];p.title=@"选择已有 Obsidian 笔记库";p.canChooseFiles=NO;p.canChooseDirectories=YES;p.allowsMultipleSelection=NO;p.canCreateDirectories=NO;_modal=YES;NSInteger r=[p runModal];_modal=NO;if(r==NSModalResponseOK && eq(_mode,@"settings"))((NSTextField *)_cfg[@"vault"]).stringValue=str(p.URL.path);}
- (void)configure:(id)s {sendFrame(@{@"t":@"configure",@"vault":[_cfg[@"vault"] stringValue],@"inbox":[_cfg[@"inbox"] stringValue],@"hotkey":[_cfg[@"hotkey"] stringValue]});}
- (BOOL)running{return [_batch[@"running"]boolValue];}
- (void)batchButtons {_generate.enabled=![self running]&&!_sendingBatch&&_selected.count>0&&_selected.count<=6;_publish.enabled=![self running]&&!_sendingBatch&&_approved.count>0&&!str(_batch[@"report"]).length;}
- (void)pick:(NSButton *)sender {NSString *key=[NSString stringWithFormat:@"%p",(__bridge void *)sender];NSString *item=_listIDs[key]?:_resultIDs[key];if(!item)return;NSMutableSet *set=_listIDs[key]?_selected:_approved;if(sender.state)[set addObject:item];else[set removeObject:item];[self batchButtons];}
- (NSArray *)ids:(NSArray *)rows selected:(NSMutableSet *)s {NSMutableArray *out=[NSMutableArray array];for(id row in rows){NSString *i=str(dict(row)[@"id"]);if([s containsObject:i])[out addObject:i];}return out;}
- (void)generate:(id)s {if(!_generate.enabled)return;_sendingBatch=YES;[self batchButtons];sendFrame(@{@"t":@"generate",@"ids":[self ids:array(_batch[@"list"]) selected:_selected]});}
- (void)publish:(id)s {if(!_publish.enabled)return;_sendingBatch=YES;[self batchButtons];sendFrame(@{@"t":@"publish",@"ids":[self ids:array(_batch[@"results"]) selected:_approved]});}
- (void)stop:(id)s {action(@"stop");}
- (void)showBatch:(NSDictionary *)msg {
    BOOL was=eq(_mode,@"batch");NSPoint lp=was?_listScroll.contentView.bounds.origin:NSMakePoint(0,0),rp=was?_resultsScroll.contentView.bounds.origin:NSMakePoint(0,0);NSArray *list=array(msg[@"list"]),*results=array(msg[@"results"]);
    _batch=msg;_sendingBatch=NO;[self page:@"batch" width:600 height:535];_listIDs=[NSMutableDictionary dictionary];_resultIDs=[NSMutableDictionary dictionary];BOOL busy=[self running],published=str(msg[@"report"]).length>0;
    caption(_page,@"批量整理已存摘录",18,12,250,24,YES);button(_page,@"返回",self,@selector(returnToEditor:),491,9,90);
    caption(_page,@"点击生成时，仅发送勾选的原文和备注给模型（最多 6 条），可能联网。\n旧格式的「我的想法」不会作为备注发送。",18,40,565,39,NO);_listScroll=scroll(_page,18,82,564,86);double width=_listScroll.contentSize.width-12;
    Canvas *ld=[[Canvas alloc]initWithFrame:NSMakeRect(0,0,width,list.count?list.count*26+6:70)];_listScroll.documentView=ld;NSMutableSet *picked=[NSMutableSet set];double y=2;
    for(id r in list){NSDictionary *n=dict(r);NSString *i=str(n[@"id"]);if(!i.length)continue;NSButton *b=check(ld,[NSString stringWithFormat:@"%@  ·  %@",str(n[@"title"]),str(n[@"created"])],self,@selector(pick:),y,width);_listIDs[[NSString stringWithFormat:@"%p",(__bridge void *)b]]=i;b.enabled=!busy;b.state=[_selected containsObject:i]?1:0;if(b.state)[picked addObject:i];y+=26;}_selected=picked;if(!list.count)caption(ld,@"还没有可整理的摘录。",8,12,width-12,24,NO);
    NSButton *refresh=button(_page,@"刷新列表",self,@selector(batch:),15,172,100);refresh.enabled=!busy;_generate=button(_page,@"发送勾选的原文和备注并生成",self,@selector(generate:),125,172,231);NSButton *stop=button(_page,@"停止生成",self,@selector(stop:),469,172,110);stop.enabled=busy;
    caption(_page,@"预览建议 · 可取消采用单条结果",18,211,562,24,YES);_resultsScroll=scroll(_page,18,240,564,177);width=_resultsScroll.contentSize.width-12;
    Canvas *rd=[[Canvas alloc]initWithFrame:NSMakeRect(0,0,width,results.count?results.count*112+4:80)];_resultsScroll.documentView=rd;
    NSMutableSet *known=[NSMutableSet set],*approved=[NSMutableSet set];y=2;
    for(id row in results){NSDictionary *r=dict(row),*g=dict(r[@"suggestion"]);NSString *i=str(r[@"id"]),*err=str(r[@"error"]);if(!i.length)continue;
        if(!g[@"title"]||err.length){caption(rd,str(r[@"title"]),7,y+2,width-14,23,YES);textBox(rd,err.length?err:@"未生成建议",NO,7,y+26,width-14,79);}
        else{NSButton *b=check(rd,[NSString stringWithFormat:@"采用 · %@",str(r[@"title"])],self,@selector(pick:),y,width);_resultIDs[[NSString stringWithFormat:@"%p",(__bridge void *)b]]=i;b.enabled=!busy&&!published;b.state=([_approved containsObject:i]||![_known containsObject:i])?1:0;[known addObject:i];if(b.state)[approved addObject:i];NSString *preview=[NSString stringWithFormat:@"建议标题：%@\n%@\n标签：%@",str(g[@"title"]),str(g[@"summary"]),[array(g[@"tags"]) componentsJoinedByString:@"、"]];textBox(rd,preview,NO,7,y+26,width-14,79);}y+=112;}
    _known=known;_approved=approved;if(!results.count)caption(rd,@"生成后在这里逐项预览；仅浏览列表不会调用模型。",8,12,width-12,37,NO);
    [_listScroll.contentView scrollToPoint:lp];[_listScroll reflectScrolledClipView:_listScroll.contentView];[_resultsScroll.contentView scrollToPoint:rp];[_resultsScroll reflectScrolledClipView:_resultsScroll.contentView];
    NSString *msgText=str(msg[@"batchNotice"]);if(published)msgText=[NSString stringWithFormat:@"%@\n%@",msgText,str(msg[@"report"])];_status=caption(_page,msgText,18,429,563,50,NO);_status.selectable=YES;
    _publish=button(_page,@"确认采用所选建议并发布报告",self,@selector(publish:),321,485,261);[self batchButtons];if(!was)[self front:nil];
}
- (void)handle:(NSDictionary *)msg {
    NSString *t=str(msg[@"t"]);if(eq(t,@"quit")){[_keys close];_exit(0);}if(eq(t,@"init")||eq(t,@"bind")){sendFrame([_keys bind:str(msg[@"key"])]);return;}
    if(eq(t,@"intent")){NSString *a=str(msg[@"action"]);if(eq(a,@"capture"))[self capture];else if(eq(a,@"manual"))[self open:@"manual"];return;}
    if(eq(t,@"editor")){NSDictionary *d=dict(msg[@"draft"]);NSString *i=str(d[@"id"]);if(!i.length)return;NSDictionary *latest=_awaitOpen?_pendingOpen:nil;[self detachEditor];_awaitOpen=NO;_id=i;_notice=str(msg[@"message"]);_values=[NSMutableDictionary dictionary];for(NSString *k in fields())_values[k]=str(d[k]);_saving=_saved=_tooBig=_awaitEditor=NO;BOOL unavailable=[d[@"imageUnavailable"] boolValue];_hasImage=d[@"imagePng"]!=nil||unavailable;NSImage *preview=nil;
        if(_hasImage&&!unavailable){@try{preview=ssjDraftPreview(d[@"imagePng"]);}@catch(NSException *e){(void)e;}}
        _previewOK=preview!=nil;[self editorPaint:preview];if(latest){_pendingOpen=latest;[self flushOpen:nil];}return;}
    if(eq(t,@"settings")){_saving=_saved=_awaitEditor=NO;[self showSettings:msg];return;}
    if(eq(t,@"batch")){_saving=_saved=_awaitEditor=NO;[self showBatch:msg];return;}
    if(eq(t,@"drain")){[self snapshot:@"patch"];action(@"drained");return;}
    if(eq(t,@"error")){BOOL missed=_pendingOpen!=nil;_pendingOpen=nil;_saving=_awaitEditor=_awaitOpen=NO;_sendingBatch=NO;for(NSString *k in _inputs)((NSTextView *)_inputs[k]).editable=!_saved;[self batchButtons];NSString *why=str(msg[@"message"]);[self message:missed?[NSString stringWithFormat:@"%@ 本次没有切换，请再按热键。",why]:why];return;}
    if(eq(t,@"hide")){[self hideNow:nil];return;}
    if(eq(t,@"saved")){[self cancelTimer];_saving=NO;_saved=YES;for(NSString *k in _inputs)((NSTextView *)_inputs[k]).editable=NO;[self message:str(msg[@"message"])];_delayedHide=YES;[self performSelector:@selector(hideNow:) withObject:nil afterDelay:0.65];}
}
@end
int main(int argc,char **argv){
    if(argc!=2||strcmp(argv[1],"--dsh-managed-v1")||getppid()<=1||!pipeFD(0)||!pipeFD(1))return 0;
    signal(SIGPIPE,SIG_IGN);
    @autoreleasepool {NSDictionary *m=readFrame();if(!eq(str(m[@"t"]),@"init"))return 0;
        NSApplication *app=[NSApplication sharedApplication];[app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        __attribute__((objc_precise_lifetime)) CaptureController *controller=[[CaptureController alloc]initWithInit:m];app.delegate=controller;[app run];
    }return 0;
}
