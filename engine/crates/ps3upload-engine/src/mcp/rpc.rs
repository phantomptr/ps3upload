//! JSON-RPC 2.0 and the protocol's own names. The endpoint and the bridge (`bridge.rs`) share these.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde_json::{json, Value};

/// Every request says its version and what the client can do; there is no handshake.
pub const MODERN: &str = "2026-07-28";
/// Those that begin with `initialize`, newest first.
pub const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

pub const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
pub const META_ABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
pub const META_CLIENT: &str = "io.modelcontextprotocol/clientInfo";
pub const META_SERVER: &str = "io.modelcontextprotocol/serverInfo";

pub const NOT_JSON: i64 = -32700;
pub const BAD_REQUEST: i64 = -32600;
pub const NO_METHOD: i64 = -32601;
pub const BAD_PARAMS: i64 = -32602;
pub const INTERNAL: i64 = -32603;
pub const BAD_HEADER: i64 = -32020;
pub const BAD_VERSION: i64 = -32022;

/// A mistake in the call itself. What goes wrong in a tool is an answer of the tool, which the model reads.
#[derive(Debug, Clone, PartialEq)]
pub struct Wrong(pub i64, pub String);

impl Wrong {
    pub fn params(why: impl Into<String>) -> Self {
        Self(BAD_PARAMS, why.into())
    }

    pub fn version(asked: &str) -> Self {
        Self(BAD_VERSION, format!("PS3Upload does not speak version {asked} of the protocol"))
    }

    /// `id`: null when the request's own could not be read.
    pub fn answer(&self, id: &Value) -> Value {
        let mut error = json!({ "code": self.0, "message": self.1 });
        if self.0 == BAD_VERSION {
            let all: Vec<_> = std::iter::once(MODERN).chain(LEGACY).collect();
            error["data"] = json!({ "supported": all });
        }
        json!({ "jsonrpc": "2.0", "id": id, "error": error })
    }
}

/// The version a request names in its `_meta`: that makes it a modern one.
pub fn version_of(params: &Value) -> Option<&Value> {
    params.get("_meta")?.get(META_VERSION)
}

/// What the `Mcp-Name` header has to repeat, on the three methods that name something.
pub fn subject<'a>(method: &str, params: &'a Value) -> Option<&'a str> {
    let key = match method {
        "tools/call" | "prompts/get" => "name",
        "resources/read" => "uri",
        _ => return None,
    };
    params.get(key)?.as_str()
}

const START: &str = "=?base64?";
const END: &str = "?=";

/// A name as a header can carry it.
pub fn header_name(name: &str) -> String {
    let plain = !name.is_empty()
        && name.bytes().all(|b| (0x20..=0x7e).contains(&b))
        && name.trim() == name
        && !name.starts_with(START);
    if plain {
        return name.into();
    }
    format!("{START}{}{END}", STANDARD.encode(name))
}

/// What such a header says; `None` when it is not text.
pub fn name_in(header: &str) -> Option<String> {
    match header.strip_prefix(START).and_then(|rest| rest.strip_suffix(END)) {
        Some(coded) => String::from_utf8(STANDARD.decode(coded).ok()?).ok(),
        None => Some(header.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_go_through_a_header() {
        assert_eq!(header_name("files_list"), "files_list");
        for odd in ["ゲーム", " a", "a ", "a\nb", "", "=?base64?x?="] {
            let header = header_name(odd);
            assert!(header.starts_with(START), "{header}");
            assert_eq!(name_in(&header).as_deref(), Some(odd));
        }
        assert_eq!(name_in("=?base64?abc").as_deref(), Some("=?base64?abc"));
        assert_eq!(name_in("=?base64?***?="), None);
    }

    #[test]
    fn an_unknown_version_says_which_are_known() {
        let answer = Wrong::version("1999").answer(&json!(3));
        assert_eq!((&answer["id"], &answer["error"]["code"]), (&json!(3), &json!(BAD_VERSION)));
        assert_eq!(answer["error"]["data"]["supported"][0], MODERN);
    }
}
