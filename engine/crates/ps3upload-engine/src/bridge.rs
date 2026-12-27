//! `mcp`: for assistants that can only start a program and talk to it through its input and output, such as Claude
//! Desktop. Each line is one message, which goes to the engine that runs, and its answer is one line. It never starts an
//! engine of its own: two must not work on the same transfers.

use std::io::{BufRead, Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::mcp::rpc::{self, Wrong};

const HELP: &str = "mcp [--url http://127.0.0.1:19510]: passes an assistant's messages on to the PS3Upload that runs";

/// `host:port` of `http://host:port`, also with `/mcp` at its end.
fn authority(url: &str) -> Result<String, String> {
    let rest = url.trim().strip_prefix("http://").ok_or("The address starts with http://")?;
    let rest = rest.trim_end_matches('/').trim_end_matches("/mcp").trim_end_matches('/');
    let odd = |c: char| !(c.is_ascii_alphanumeric() || ".-:[]".contains(c));
    if rest.is_empty() || rest.contains(odd) {
        return Err(format!("This is not the address of a PS3Upload: {url}"));
    }
    let port = rest.rsplit_once(':').is_some_and(|(_, p)| p.parse::<u16>().is_ok());
    Ok(if port { rest.into() } else { format!("{rest}:80") })
}

/// What a request of the modern kind repeats in its headers.
fn headers(message: &Value) -> String {
    let (params, method) = (&message["params"], message["method"].as_str().unwrap_or_default());
    let Some(version) = rpc::version_of(params).and_then(Value::as_str) else {
        return String::new();
    };
    let name = rpc::subject(method, params).map(rpc::header_name);
    let name = name.map(|n| format!("Mcp-Name: {n}\r\n")).unwrap_or_default();
    // A line break in one of them would start another header.
    let plain = |t: &str| t.chars().filter(|c| c.is_ascii_graphic()).collect::<String>();
    format!("MCP-Protocol-Version: {}\r\nMcp-Method: {}\r\n{name}", plain(version), plain(method))
}

/// The answer's body; empty when there is none.
fn post(to: &str, message: &Value) -> std::io::Result<String> {
    let mut stream = TcpStream::connect(to)?;
    // Longer than any tool waits.
    stream.set_read_timeout(Some(Duration::from_secs(20 * 60)))?;
    let body = message.to_string();
    let head = format!(
        "POST /mcp HTTP/1.1\r\nHost: {to}\r\nConnection: close\r\nContent-Type: application/json\r\n{}Content-Length: {}\r\n\r\n",
        headers(message),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer)?;
    let answer = String::from_utf8_lossy(&answer);
    Ok(answer.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).unwrap_or_default())
}

/// The ids of a message, or of several at once, that wait for an answer.
fn waiting(message: &Value) -> Vec<&Value> {
    let one = |m: &'_ Value| m.get("method").is_some();
    let all = message.as_array().map_or_else(|| vec![message], |all| all.iter().collect());
    all.into_iter().filter(|m| one(m)).filter_map(|m| m.get("id")).collect()
}

fn pass_on(to: &str, message: &Value) -> Vec<Value> {
    let ids = waiting(message);
    let said = post(to, message);
    if ids.is_empty() {
        return Vec::new();
    }
    let why = match said.map(|text| serde_json::from_str::<Value>(&text)) {
        Ok(Ok(answer)) if answer.is_array() || answer.get("jsonrpc").is_some() => {
            return vec![answer];
        }
        Ok(Ok(answer)) => answer["error"].as_str().unwrap_or("It gave an odd answer").to_string(),
        Ok(Err(_)) => format!("What answers at http://{to} is not PS3Upload"),
        Err(_) => format!("PS3Upload is not open at http://{to}. Ask the user to open it on this computer, then try again"),
    };
    ids.into_iter().map(|id| Wrong(rpc::INTERNAL, why.clone()).answer(id)).collect()
}

/// Until the input ends.
pub fn carry(
    to: &str,
    input: impl BufRead,
    output: impl Write + Send + 'static,
) -> std::io::Result<()> {
    let output = Arc::new(Mutex::new(output));
    let mut under_way = Vec::new();
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let (to, output) = (to.to_string(), output.clone());
        // Each by itself: a tool that waits must not hold up the others.
        under_way.push(std::thread::spawn(move || {
            let answers = match serde_json::from_str::<Value>(&line) {
                Ok(message) => pass_on(&to, &message),
                Err(_) => {
                    vec![Wrong(rpc::NOT_JSON, "This is not JSON".into()).answer(&json!(null))]
                }
            };
            let mut output = output.lock().unwrap();
            for answer in answers {
                let _ = writeln!(output, "{answer}");
            }
            let _ = output.flush();
        }));
        under_way.retain(|t| !t.is_finished());
    }
    for one in under_way {
        let _ = one.join();
    }
    Ok(())
}

/// `args`: what comes after `mcp`. The program's exit code.
pub fn run(args: &[String]) -> i32 {
    let port = std::env::var("PS3UPLOAD_PORT").ok().and_then(|p| p.parse().ok());
    let usual = format!("http://127.0.0.1:{}", port.unwrap_or(crate::PORT));
    let url = match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => usual.as_str(),
        ["--url", url] => url,
        _ => {
            eprintln!("{HELP}");
            return 2;
        }
    };
    let to = match authority(url) {
        Ok(to) => to,
        Err(why) => {
            eprintln!("{why}\n{HELP}");
            return 2;
        }
    };
    match carry(&to, std::io::stdin().lock(), std::io::stdout()) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_an_address() {
        assert_eq!(authority("http://127.0.0.1:19510").as_deref(), Ok("127.0.0.1:19510"));
        assert_eq!(authority("http://[::1]:5/mcp/").as_deref(), Ok("[::1]:5"));
        assert_eq!(authority("http://nas").as_deref(), Ok("nas:80"));
        for wrong in ["", "https://x", "http://", "http://a b", "http://a/b", "http://a\r\nX: y"] {
            assert!(authority(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn repeats_in_headers_what_a_modern_request_says() {
        let message = json!({ "method": "tools/call", "params": { "name": "files_list", "_meta": { rpc::META_VERSION: "2026-07-28\r\nX: y" } } });
        assert_eq!(
            headers(&message),
            "MCP-Protocol-Version: 2026-07-28X:y\r\nMcp-Method: tools/call\r\nMcp-Name: files_list\r\n"
        );
        assert_eq!(headers(&json!({ "method": "tools/list" })), "");
    }
}
