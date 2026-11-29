#import "HotKey.h"
#include <string.h>
#include <stdlib.h>
@protocol CaptureAction
- (void)capture;
@end
// Carbon virtual-key codes (ANSI letter/digit positions, plus the system F1–F20
// codes). macOS has no public Carbon virtual codes for F21–F24: return failure.
static int virtualKey(NSString *key) {
    static const unsigned char letters[]={0,11,8,2,14,3,5,4,34,38,40,37,46,45,31,35,12,15,1,17,32,9,13,7,16,6};
    static const unsigned char digits[]={29,18,19,20,21,23,22,26,28,25};
    static const unsigned char fkeys[]={122,120,99,118,96,97,98,100,101,109,103,111,105,107,113,106,64,79,80,90};
    const char *s=key.UTF8String; if(!s)return -1;
    if(key.length==1 && s[0]>='A' && s[0]<='Z')return letters[s[0]-'A'];
    if(key.length==1 && s[0]>='0' && s[0]<='9')return digits[s[0]-'0'];
    if([key isEqualToString:@"Space"])return 49;
    if(s[0]=='F' && key.length>=2 && key.length<=3 && s[1]>='1' && s[1]<='9') {
        char *end=NULL; long n=strtol(s+1,&end,10); if(end && !*end && n>0 && n<=20)return fkeys[n-1];
    }
    return -1;
}
static BOOL parse(NSString *text, UInt32 *code,UInt32 *mods) {
    NSArray *p=[text componentsSeparatedByString:@"+"]; if(p.count<2 || p.count>5)return NO;
    UInt32 flags=0;
    for(NSUInteger i=0;i<p.count-1;i++) {
        NSString *k=p[i]; UInt32 bit=[k isEqualToString:@"Command"]?cmdKey:[k isEqualToString:@"Ctrl"]?controlKey:[k isEqualToString:@"Alt"]?optionKey:[k isEqualToString:@"Shift"]?shiftKey:0;
        if(!bit || (flags&bit))return NO; flags|=bit;
    }
    int n=virtualKey(p.lastObject); if(n<0)return NO; *code=(UInt32)n; *mods=flags; return YES;
}
static const UInt32 signature=0x53534a31; // SSJ1
@interface SSJHotKey () { __weak id<CaptureAction> _target; EventHandlerRef _handler; EventHotKeyRef _key; UInt32 _code,_mods,_serial; }
- (OSStatus)event:(EventRef)event;
@end
static OSStatus onPress(EventHandlerCallRef ignored,EventRef e,void *context) {
    (void)ignored; return [(__bridge SSJHotKey *)context event:e];
}
@implementation SSJHotKey
- (id)initWithTarget:(id)target {
    if((self=[super init])) { _target=target; const EventTypeSpec spec={kEventClassKeyboard,kEventHotKeyPressed};
        InstallEventHandler(GetApplicationEventTarget(),onPress,1,&spec,(__bridge void *)self,&_handler);
    } return self;
}
- (OSStatus)event:(EventRef)event {
    EventHotKeyID kid={0}; OSStatus s=GetEventParameter(event,kEventParamDirectObject,typeEventHotKeyID,NULL,sizeof(kid),NULL,&kid);
    if(s || !_key || kid.signature!=signature || kid.id!=_serial)return eventNotHandledErr;
    [_target capture]; return 0;
}
- (NSDictionary *)bind:(NSString *)key {
    UInt32 code=0,mods=0; NSString *why=nil;
    if(!parse(key,&code,&mods))why=@"请输入修饰键加字母、数字、Space 或 F1–F20。";
    else if(!_handler)why=@"当前没有可用的桌面热键事件目标。";
    else if(!_key || code!=_code || mods!=_mods) {
        EventHotKeyRef next=NULL; EventHotKeyID idNew={signature,_serial+1};
        OSStatus s=RegisterEventHotKey(code,mods,idNew,GetApplicationEventTarget(),kEventHotKeyExclusive,&next);
        if(s || !next)why=@"系统未能注册此快捷键，可能已被占用或保留。请更换。";
        else { if(_key)UnregisterEventHotKey(_key); _key=next; _serial=idNew.id; _code=code; _mods=mods; }
    }
    return why?@{@"t":@"key",@"key":key,@"ok":@NO,@"why":why}:@{@"t":@"key",@"key":key,@"ok":@YES};
}
- (void)close { if(_key){UnregisterEventHotKey(_key);_key=NULL;} if(_handler){RemoveEventHandler(_handler);_handler=NULL;} }
@end
