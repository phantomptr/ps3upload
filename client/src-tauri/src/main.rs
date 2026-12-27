#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // An assistant started this program to reach the PS3Upload that is open (engine: bridge.rs). No window.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "mcp") {
        std::process::exit(ps3upload_engine::bridge::run(&args[1..]));
    }
    ps3upload_desktop_lib::run();
}
