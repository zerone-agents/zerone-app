// macOS development only. Several local Electron builds share a bundle ID,
// so Launch Services cannot reliably route zerone:// to the initiating app.
#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#include <node_api.h>

@interface DevWebAuth : NSObject <ASWebAuthenticationPresentationContextProviding>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) ASWebAuthenticationSession *session;
@property(nonatomic) napi_threadsafe_function callback;
@end

@implementation DevWebAuth
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
  return self.window;
}
@end

static DevWebAuth *active;

// Deliver on Node's event loop, not directly from the Cocoa completion block.
static void deliver(napi_env env, napi_value fn, void *context, void *data) {
  NSString *result = (__bridge_transfer NSString *)data;
  if (!env || !fn) return;
  napi_value receiver, arg;
  napi_get_undefined(env, &receiver);
  if (result) napi_create_string_utf8(env, result.UTF8String, NAPI_AUTO_LENGTH, &arg);
  else napi_get_null(env, &arg);
  napi_call_function(env, receiver, fn, 1, &arg, NULL);
}

static void stop(void) {
  DevWebAuth *previous = active;
  if (!previous) return;
  active = nil;
  [previous.session cancel];
  napi_release_threadsafe_function(previous.callback, napi_tsfn_release);
}

static napi_value cancel(napi_env env, napi_callback_info info) {
  stop();
  return NULL;
}

static napi_value start(napi_env env, napi_callback_info info) {
  size_t argc = 2, length;
  napi_value args[2], label;
  NSWindow *window = NSApp.keyWindow ?: NSApp.mainWindow;
  if (!window || active || napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
      argc != 2 || napi_get_value_string_utf8(env, args[0], NULL, 0, &length) != napi_ok || length > 32768) {
    napi_throw_error(env, NULL, "Cannot start web authentication");
    return NULL;
  }
  NSMutableData *buffer = [NSMutableData dataWithLength:length + 1];
  napi_get_value_string_utf8(env, args[0], buffer.mutableBytes, length + 1, NULL);
  NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:buffer.bytes]];
  DevWebAuth *login = [DevWebAuth new];
  login.window = window;
  napi_threadsafe_function callback;
  napi_create_string_utf8(env, "ZeroneDevLogin", NAPI_AUTO_LENGTH, &label);
  if (![url.scheme isEqualToString:@"https"] ||
      napi_create_threadsafe_function(env, args[1], NULL, label, 0, 1, NULL, NULL, NULL, deliver, &callback) != napi_ok) {
    napi_throw_error(env, NULL, "Invalid web authentication request");
    return NULL;
  }
  login.callback = callback;
  active = login;
  __weak DevWebAuth *owner = login;
  login.session = [[ASWebAuthenticationSession alloc] initWithURL:url callbackURLScheme:@"zerone"
    completionHandler:^(NSURL *callbackURL, NSError *error) {
      dispatch_async(dispatch_get_main_queue(), ^{
        if (!active || active != owner) return;
        active = nil;
        NSString *result = callbackURL.absoluteString;
        if (!result && error.code != ASWebAuthenticationSessionErrorCodeCanceledLogin) result = @"";
        void *data = (__bridge_retained void *)result;
        if (napi_call_threadsafe_function(callback, data, napi_tsfn_nonblocking) != napi_ok && data) CFRelease(data);
        napi_release_threadsafe_function(callback, napi_tsfn_release);
      });
    }];
  login.session.presentationContextProvider = login;
  if (![login.session start]) {
    stop();
    napi_throw_error(env, NULL, "Web authentication unavailable");
  }
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor methods[] = {
    { "start", NULL, start, NULL, NULL, NULL, napi_default, NULL },
    { "cancel", NULL, cancel, NULL, NULL, NULL, napi_default, NULL },
  };
  napi_define_properties(env, exports, 2, methods);
  return exports;
}
