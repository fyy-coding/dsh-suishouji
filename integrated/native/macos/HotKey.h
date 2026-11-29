#pragma once
#import "NativeAPI.h"
// Main-thread-only; target receives capture only for our currently owned key.
@interface SSJHotKey : NSObject
- (id)initWithTarget:(id)target;
- (NSDictionary *)bind:(NSString *)key;
- (void)close;
@end
