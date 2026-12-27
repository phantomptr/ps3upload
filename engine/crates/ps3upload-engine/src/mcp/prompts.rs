//! Ready-made beginnings that an assistant's app can offer: which tools in which order, and what not to do unasked.

use serde_json::{json, Value};

use super::rpc::Wrong;

struct Prompt {
    name: &'static str,
    title: &'static str,
    about: &'static str,
    /// Name, whether it is needed, what it means. All of them also take `console`.
    takes: &'static [(&'static str, bool, &'static str)],
    text: &'static str,
}

const CONSOLE: (&str, bool, &str) =
    ("console", false, "Which PS3: its name or address. Not needed when there is only one");

const PROMPTS: &[Prompt] = &[
    Prompt {
        name: "install_package",
        title: "Install a package",
        about: "Send a .pkg to a PS3, install it, and follow it to the end.",
        takes: &[("file", true, "The .pkg on this computer: a full path")],
        text: "Install this package on {console}: {file}\n\n\
1. Call console_status. If the PS3 does not answer, say why and stop. If `running.state` is not menu, tell me what is open and wait.\n\
2. Call size_here for the file, and compare it with the free space of /dev_hdd0. Say so if there is not enough.\n\
3. Call files_list for /dev_hdd0/packages. If a file with this name is there, ask me before you replace it.\n\
4. Call send with `into` /dev_hdd0/packages and `install` true, then transfers_wait until `finished` is true.\n\
5. Say in plain words how it ended. If it failed, tell me its message and what you would do, and do not try again by yourself.\n\n\
Delete nothing to make room, and do not start the game afterwards.",
    },
    Prompt {
        name: "free_up_space",
        title: "Free up space",
        about: "See what takes the room on a PS3. Deletes only what you agree to.",
        takes: &[("gigabytes", false, "How much should be free in the end")],
        text: "Help me free up space on {console}. {gigabytes}\n\n\
1. Call console_status for the free space of every drive, and leftovers_list for what is not needed any more.\n\
2. Call games_list and discs_list, and folder_size for the games, one after the other.\n\
3. Show me a short list, the largest first: what it is, how large, and what is lost with it. A game's saves are not in its folder and stay. Leave out what you cannot explain.\n\
4. Delete only what I agree to by name, with leftovers_remove or files_delete. It does not come back.\n\
5. Call console_status again and tell me what it brought.",
    },
    Prompt {
        name: "find_the_problem",
        title: "Why does my PS3 not answer?",
        about: "Finds out why a PS3 does not answer or a transfer stopped. Changes nothing.",
        takes: &[("what", false, "What you saw")],
        text: "Find out what is wrong with {console}, and tell me what to do about it. {what} Only look: change nothing.\n\n\
1. Call console_status. If it answers, go on with step 3.\n\
2. Call consoles_find. If the PS3 is there with another address, that is why: say so. If it is not there, it is off, on another network, or PS3Upload is not open on it (it is in the Game column).\n\
3. Call transfers_list and read the `message` of those that failed or are paused, then engine_log for the time around it.\n\
4. Call console_health if the PS3 answers.\n\
5. Tell me in plain words what you found, how sure you are, and the one next step that helps most. If you cannot tell, offer to save a bug report with bug_report.",
    },
    Prompt {
        name: "back_up_saves",
        title: "Back up saves",
        about: "Copies saves of a PS3 to this computer. The PS3 is only read.",
        takes: &[
            ("game", false, "Only this game, by name or ID"),
            ("folder", false, "Where to, on this computer: a full path"),
        ],
        text: "Back up the saves on {console} to this computer. {game} {folder}\n\n\
1. Call saves_list. Match a game's name with the saves' titles; if it is not clear which I mean, ask.\n\
2. If I named no folder, call places_here and suggest one. Wait for my answer.\n\
3. Call saves_back_up with the paths, then transfers_wait until `finished` is true.\n\
4. Say what was backed up and where each backup is.\n\n\
Never call save_restore unless I ask for it.",
    },
    Prompt {
        name: "update_games",
        title: "Update my games",
        about: "Looks for newer updates of the games on a PS3, and installs those you choose.",
        takes: &[("game", false, "Only this game, by name or ID")],
        text: "Look for updates of the games on {console}. {game}\n\n\
1. Call games_list. Updates exist only for IDs like BLES01234: four letters, five digits.\n\
2. Call game_updates for each, one after the other. An answer without updates means it is up to date.\n\
3. Show me the games with newer updates: what I have, what is new, how large it is.\n\
4. For those I choose, one after the other: game_updates_install, game_updates_status until `finished` is true, then transfers_wait.\n\
5. Say what was installed and what was not, and why.",
    },
];

pub fn list() -> Value {
    let one = |p: &Prompt| {
        let takes = p.takes.iter().chain([&CONSOLE]);
        let takes: Vec<_> = takes
            .map(|(name, needed, about)| json!({ "name": name, "description": about, "required": needed }))
            .collect();
        json!({ "name": p.name, "title": p.title, "description": p.about, "arguments": takes })
    };
    json!({ "prompts": PROMPTS.iter().map(one).collect::<Vec<_>>() })
}

pub fn get(params: &Value) -> Result<Value, Wrong> {
    let name = params["name"].as_str().unwrap_or_default();
    let prompt = PROMPTS.iter().find(|p| p.name == name);
    let prompt = prompt.ok_or_else(|| Wrong::params(format!("There is no prompt {name}")))?;
    let given = |key: &str| params["arguments"][key].as_str().map(str::trim).unwrap_or_default();
    let console = match given("console") {
        "" => {
            "my PS3 (consoles_list has them; if there are several and it is not clear which, ask)"
                .to_string()
        }
        console => format!("the PS3 \"{console}\" (consoles_list has its id)"),
    };
    let mut text = prompt.text.replace("{console}", &console);
    for (key, needed, _) in prompt.takes {
        let value = given(key);
        if *needed && value.is_empty() {
            return Err(Wrong::params(format!("The prompt {name} needs \"{key}\"")));
        }
        let words = match *key {
            _ if value.is_empty() => String::new(),
            "gigabytes" => format!("I want {value} GB free."),
            "what" => format!("What I saw: {value}."),
            "game" => format!("Only this game: {value}."),
            "folder" => format!("Put them into {value}."),
            _ => value.to_string(),
        };
        text = text.replace(&format!("{{{key}}}"), &words);
    }
    let text = text.replace("  ", " ").replace(" \n", "\n");
    Ok(json!({
        "description": prompt.about,
        "messages": [{ "role": "user", "content": { "type": "text", "text": text } }],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_prompt_answers_and_names_only_tools_that_exist() {
        for p in PROMPTS {
            let answer = get(&json!({ "name": p.name, "arguments": { "file": "/x/a.pkg" } }));
            let answer = answer.unwrap();
            let text = answer["messages"][0]["content"]["text"].as_str().unwrap();
            assert!(!text.contains('{') && !text.contains("  "), "{text}");
            for word in text.split(|c: char| !(c.is_ascii_lowercase() || c == '_')) {
                if word.contains('_') && !["dev_hdd", "PARAM_SFO"].contains(&word) {
                    assert!(super::super::tools::find(word).is_some(), "{}: {word}", p.name);
                }
            }
        }
        assert!(get(&json!({ "name": "install_package" })).is_err());
        assert!(get(&json!({ "name": "nothing" })).is_err());
        let text = get(
            &json!({ "name": "free_up_space", "arguments": { "gigabytes": "20", "console": "Bob's" } }),
        );
        let text = text.unwrap()["messages"][0]["content"]["text"].to_string();
        assert!(text.contains("I want 20 GB free.") && text.contains("Bob's"), "{text}");
    }
}
