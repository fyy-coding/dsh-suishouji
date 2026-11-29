#import "ClipboardImage.h"
#import "Raster.h"
#include <stdlib.h>

static NSData *take(struct SSJRaster r){return [NSData dataWithBytesNoCopy:r.data length:r.size freeWhenDone:YES];}
static CGImageRef pixels(struct SSJRaster r){
    NSData *safe=take(r);NSDictionary *nocache=@{(__bridge NSString *)kCGImageSourceShouldCache:@NO};
    CGImageSourceRef source=CGImageSourceCreateWithData((__bridge CFDataRef)safe,(__bridge CFDictionaryRef)nocache);
    if(!source)return NULL;
    CGImageRef cg=CGImageSourceGetCount(source)==1?CGImageSourceCreateImageAtIndex(source,0,(__bridge CFDictionaryRef)nocache):NULL;
    if(cg&&(CGImageGetWidth(cg)!=r.width||CGImageGetHeight(cg)!=r.height||CGImageSourceGetStatusAtIndex(source,0)!=kCGImageStatusComplete)){CGImageRelease(cg);cg=NULL;}
    CFRelease(source);return cg;
}
static NSString *normalized(NSData *input,BOOL png){
    struct SSJRaster r,out;if(!input||!(png?ssj_png(input.bytes,input.length,0,&r):ssj_tiff(input.bytes,input.length,&r)))return nil;
    CGImageRef image=pixels(r);if(!image)return nil;
    // Bounds have already been checked in the actual PNG IHDR / only TIFF IFD.
    // Extra byte + alignment lets the encoder pack filtered rows in place.
    size_t stride=((size_t)r.width*4+1+15)&~(size_t)15;
    unsigned char *rgba=calloc(r.height,stride);CGColorSpaceRef space=CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx=space&&rgba?CGBitmapContextCreate(rgba,r.width,r.height,8,stride,space,kCGImageAlphaPremultipliedLast|kCGBitmapByteOrder32Big):NULL;
    if(space)CGColorSpaceRelease(space);if(!ctx){CGImageRelease(image);free(rgba);return nil;}
    CGContextDrawImage(ctx,NSMakeRect(0,0,r.width,r.height),image);CGContextRelease(ctx);CGImageRelease(image);
    int ok=ssj_encode(rgba,r.width,r.height,stride,&out);free(rgba);return ok?[take(out) base64EncodedStringWithOptions:0]:nil;
}
NSImage *ssjDraftPreview(NSString *wire){
    if(![wire isKindOfClass:[NSString class]]||!wire.length||wire.length%4||wire.length>4*((SSJ_IMAGE_MAX+2)/3))return nil;
    NSData *d=[[NSData alloc]initWithBase64EncodedString:wire options:0];
    if(!d||d.length>SSJ_IMAGE_MAX||![[d base64EncodedStringWithOptions:0]isEqualToString:wire])return nil;
    struct SSJRaster r;if(!ssj_png(d.bytes,d.length,1,&r))return nil;CGImageRef cg=pixels(r);if(!cg)return nil;
    NSImage *view=[[NSImage alloc]initWithCGImage:cg size:NSMakeSize(r.width,r.height)];CGImageRelease(cg);return view;
}
// Origin describes the explicit operation, never whether reading succeeded.
NSDictionary *ssjCaptureMiss(NSString *why){return @{@"t":@"open",@"origin":@"clipboard",@"raw":@"",@"message":why};}
static BOOL has(NSArray *types,NSString *wanted){for(NSString *t in types)if([t isEqualToString:wanted])return YES;return NO;}
NSDictionary *ssjCaptureItem(NSPasteboard *board,NSUInteger fieldLimit){
    @try{
        NSArray *items=board.pasteboardItems;if(items.count!=1)return ssjCaptureMiss(items.count?@"这次未导入：请只复制一项文字或一张图片。":@"未读到剪贴板内容，可手动输入。");
        NSPasteboardItem *item=items[0];NSArray *types=item.types;
        for(NSString *type in @[@"public.file-url",@"NSFilenamesPboardType",@"com.apple.pasteboard.promised-file-url",@"com.apple.pasteboard.promised-file-content-type",@"NSFilesPromisePboardType"])
            if(has(types,type))return ssjCaptureMiss(@"这次未导入文件或路径。请复制图片内容，而不是文件。");
        BOOL png=has(types,@"public.png"),tiff=has(types,@"public.tiff");if(png||tiff){
            // NSPasteboard does not expose a promised datum's byte count before
            // delivery. Bound it immediately after dataForType:, BEFORE any decode.
            NSData *d=[item dataForType:png?@"public.png":@"public.tiff"];NSString *b64=normalized(d,png);
            if(!b64)return ssjCaptureMiss(@"这次图片未导入：需要支持的单张 PNG/TIFF，单边 ≤8192、总像素 ≤16777216，生成 PNG ≤8 MiB。");
            return @{@"t":@"open",@"origin":@"clipboard",@"raw":@"",@"source":@"",@"imagePng":b64};
        }
        for(NSString *type in @[@"public.svg-image",@"com.adobe.pdf",@"public.jpeg",@"public.jpeg-2000",@"com.compuserve.gif",@"public.heic",@"public.heif",@"org.webmproject.webp",@"com.microsoft.bmp"])
            if(has(types,type))return ssjCaptureMiss(@"这次未导入链接或不支持的图片格式。请直接复制单张 PNG/TIFF 图片内容。");
        NSString *raw=has(types,NSPasteboardTypeString)?[item stringForType:NSPasteboardTypeString]:nil;
        if(!raw.length){if(has(types,@"public.url")||has(types,@"Apple URL pasteboard type"))return ssjCaptureMiss(@"这次未导入：仅有链接，无可读文字或内嵌图片。");return ssjCaptureMiss(@"未读到支持的图片或文字，可手动输入。");}
        if([raw lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>fieldLimit)return ssjCaptureMiss(@"摘录超过 512 KiB，请手动分段粘贴。");
        return @{@"t":@"open",@"origin":@"clipboard",@"raw":raw,@"message":@""};
    }@catch(NSException *error){(void)error;return ssjCaptureMiss(@"这次未导入：剪贴板当前不可读，可手动输入。");}
}
