
use wasm_bindgen::prelude::*;

fn next_random(state: &mut u32) -> u32 {
    *state ^= *state << 13;
    *state ^= *state >> 17;
    *state ^= *state << 5;
    *state
}

fn generate_junk(state: &mut u32, count: u32) -> String {
    let mut output = String::new();

    for _ in 0..count {
        let id = next_random(state);
        let value = next_random(state);

        output.push_str(&format!(
            "\ndo\n    local __wf_junk_{:08x} = {}\nend\n",
            id, value
        ));
    }

    output
}

fn insertion_position(source: &str) -> usize {
    let mut position = 0;

    for line in source.split_inclusive('\n') {
        let trimmed = line.trim();

        if trimmed.is_empty() || trimmed.starts_with("--!") {
            position += line.len();
        } else {
            break;
        }
    }

    position
}

#[wasm_bindgen]
pub fn obfuscate(
    source: &str,
    seed: u32,
    junk_blocks: u32
) -> String {
    let mut state = if seed == 0 {
        0x12345678
    } else {
        seed
    };

    let count = junk_blocks.min(100);

    let junk = generate_junk(&mut state, count);
    let position = insertion_position(source);

    format!(
        "{}{}{}",
        &source[..position],
        junk,
        &source[position..]
    )
}

#[wasm_bindgen]
pub fn engine_version() -> String {
    "Webfuscator 0.1.0".to_string()
}
