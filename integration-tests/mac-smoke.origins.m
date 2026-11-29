// Isolated in-memory unit for the actual clipboard item translator. The objects
// are inert Foundation fixtures, not a named OR general pasteboard. No application,
// hotkey, NSPasteboard lookup, user data, filesystem input or output.
#import "ClipboardImage.h"
#ifdef SSJ_CROSS
@interface NSException (FixtureFactory)
+ (id)exceptionWithName:(NSString *)n reason:(NSString *)r userInfo:(NSDictionary *)i;
@end
#endif
@interface FixtureBoard : NSObject
@property(copy) NSArray *items;
@property BOOL fails;
@end
@implementation FixtureBoard
- (NSArray *)pasteboardItems {if(self.fails)@throw [NSException exceptionWithName:@"Fixture" reason:@"Synthetic read failure" userInfo:nil];return self.items;}
@end
@interface FixtureItem : NSObject
@property(copy) NSArray *types;
@property(copy) NSString *text;
@property(strong) NSData *data;
@end
@implementation FixtureItem
- (NSString *)stringForType:(NSString *)t {(void)t;return self.text;}
- (NSData *)dataForType:(NSString *)t {(void)t;return self.data;}
@end
static BOOL miss(NSDictionary *d) {return [d[@"t"] isEqualToString:@"open"]&&[d[@"origin"] isEqualToString:@"clipboard"]&&[d[@"raw"] isEqualToString:@""]&&[d[@"message"] length]>0&&!d[@"source"]&&!d[@"imagePng"];}
int main(void){@autoreleasepool{
    FixtureBoard *b=[[FixtureBoard alloc]init];FixtureItem *i=[[FixtureItem alloc]init];NSPasteboard *in=(NSPasteboard *)(id)b;
    if(!miss(ssjCaptureItem(nil,9))||!miss(ssjCaptureItem(in,9)))return 1;
    b.items=@[i,i];if(!miss(ssjCaptureItem(in,9)))return 2;
    b.items=@[i];i.text=@"fixture";
    for(NSString *type in @[@"public.file-url",@"com.apple.pasteboard.promised-file-url",@"public.jpeg",@"public.svg-image",@"public.tiff",@"public.png"]){
        i.types=@[type,NSPasteboardTypeString];i.data=[NSData dataWithBytes:"bad" length:3];
        if(!miss(ssjCaptureItem(in,9)))return 3;
    }
    i.types=@[@"public.url"];if(!miss(ssjCaptureItem(in,9)))return 4;
    i.types=@[NSPasteboardTypeString];if(!miss(ssjCaptureItem(in,1)))return 5;
    i.text=@"";if(!miss(ssjCaptureItem(in,9)))return 6;
    i.text=@"synthetic";NSDictionary *ok=ssjCaptureItem(in,9);if(![ok[@"origin"] isEqualToString:@"clipboard"]||![ok[@"raw"] isEqualToString:i.text]||ok[@"imagePng"])return 7;
    b.fails=YES;if(!miss(ssjCaptureItem(in,9)))return 8;
    return 0;
}}
