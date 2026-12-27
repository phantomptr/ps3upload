//! A Mac's web view draws 60 pictures a second, also on a screen that shows 120. Remote Play has a use for all of them.

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{msg_send, sel};

const LIMIT: &[u8] = b"PreferPageRenderingUpdatesNear60FPSEnabled";

/// Takes the limit away. Apple has no documented way to, so everything is asked for first: where something is missing,
/// it stays at 60. Tried on macOS 27.3: 60 pictures a second before, 120 after.
pub fn as_fast_as_the_screen(view: *mut AnyObject) {
    let Some(kind) = AnyClass::get(c"WKPreferences") else {
        return;
    };
    // SAFETY: `view` is the window's WKWebView, on the main thread, and lives longer than this call. Each message is
    // only sent to what says that it answers to it; the answers are objects of the kinds that WebKit's source names.
    unsafe {
        let Some(view) = view.as_ref() else { return };
        let has: Bool = msg_send![kind, respondsToSelector: sel!(_features)];
        if !has.as_bool() {
            return;
        }
        let set: Option<Retained<AnyObject>> = msg_send![view, configuration];
        let Some(set) = set else { return };
        let choices: Option<Retained<AnyObject>> = msg_send![&*set, preferences];
        let Some(choices) = choices else { return };
        let has: Bool = msg_send![&*choices, respondsToSelector: sel!(_setEnabled:forFeature:)];
        if !has.as_bool() {
            return;
        }
        let all: Option<Retained<AnyObject>> = msg_send![kind, _features];
        let Some(all) = all else { return };
        let count: usize = msg_send![&*all, count];
        for n in 0..count {
            let one: Retained<AnyObject> = msg_send![&*all, objectAtIndex: n];
            let has: Bool = msg_send![&*one, respondsToSelector: sel!(key)];
            if has.as_bool() && is_the_limit(&one) {
                let _: () = msg_send![&*choices, _setEnabled: Bool::NO, forFeature: &*one];
            }
        }
    }
}

/// SAFETY: `feature` answers to `key`, with an NSString.
unsafe fn is_the_limit(feature: &AnyObject) -> bool {
    let key: Option<Retained<AnyObject>> = msg_send![feature, key];
    let Some(key) = key else { return false };
    let text: *const std::ffi::c_char = msg_send![&*key, UTF8String];
    !text.is_null() && std::ffi::CStr::from_ptr(text).to_bytes() == LIMIT
}
