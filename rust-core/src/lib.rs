//! Experimental Rust analysis sidecar for Webfuscator.
//!
//! This module is deliberately limited to syntax analysis and AST metrics.
//! It does not execute scripts, change the runtime environment, or interfere
//! with debuggers and external inspection tools.

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

const MAX_SOURCE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalysisReport {
    pub ok: bool,
    pub parser: String,
    pub input_bytes: usize,
    pub line_count: usize,
    pub top_level_statements: usize,
    pub diagnostics: Vec<String>,
}

fn report_for_source(source: &str) -> AnalysisReport {
    let input_bytes = source.len();
    let line_count = source.bytes().filter(|byte| *byte == b'\n').count() + 1;
    let parser = "full_moon".to_owned();

    if input_bytes > MAX_SOURCE_BYTES {
        return AnalysisReport {
            ok: false,
            parser,
            input_bytes,
            line_count,
            top_level_statements: 0,
            diagnostics: vec![format!(
                "Source exceeds the Rust analyzer limit of {} bytes.",
                MAX_SOURCE_BYTES
            )],
        };
    }

    match full_moon::parse(source) {
        Ok(ast) => AnalysisReport {
            ok: true,
            parser,
            input_bytes,
            line_count,
            top_level_statements: ast.nodes().stmts().count(),
            diagnostics: Vec::new(),
        },
        Err(errors) => AnalysisReport {
            ok: false,
            parser,
            input_bytes,
            line_count,
            top_level_statements: 0,
            diagnostics: errors
                .iter()
                .map(|error| error.error_message().to_string())
                .collect(),
        },
    }
}

/// Analyze Luau syntax and return a JSON report.
///
/// The JSON string is used as a stable boundary between Rust/WASM and
/// TypeScript. The report contains syntax diagnostics and coarse AST metrics
/// only; it never executes or evaluates the supplied source.
#[wasm_bindgen]
pub fn analyze_luau_json(source: &str) -> String {
    let report = report_for_source(source);

    serde_json::to_string(&report).unwrap_or_else(|_| {
        "{\"ok\":false,\"parser\":\"full_moon\",\"input_bytes\":0,\"line_count\":0,\"top_level_statements\":0,\"diagnostics\":[\"Could not serialize analysis report.\"]}".to_owned()
    })
}


struct JunkRng {
    state: u32,
}

impl JunkRng {
    fn new(seed: u32) -> Self {
        let state = if seed == 0 { 0x9e37_79b9 } else { seed };
        Self { state }
    }

    fn next(&mut self) -> u32 {
        self.state ^= self.state << 13;
        self.state ^= self.state >> 17;
        self.state ^= self.state << 5;
        self.state
    }

    fn range(&mut self, minimum: u32, maximum: u32) -> u32 {
        minimum + (self.next() % (maximum - minimum + 1))
    }

    fn identifier(&mut self) -> String {
        const FIRST: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        const REST: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        let length = self.range(7, 18) as usize;
        let mut output = String::with_capacity(length);
        output.push(FIRST[(self.next() as usize) % FIRST.len()] as char);
        for _ in 1..length {
            output.push(REST[(self.next() as usize) % REST.len()] as char);
        }
        output
    }

    fn number(&mut self, value: u32) -> String {
        match self.next() % 3 {
            0 => format!("0x{:x}", value),
            1 => format!("{}.0", value),
            _ => value.to_string(),
        }
    }

    fn text(&mut self) -> String {
        const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        let length = self.range(5, 16) as usize;
        let mut output = String::with_capacity(length + 2);
        output.push('"');
        for _ in 0..length {
            output.push(CHARS[(self.next() as usize) % CHARS.len()] as char);
        }
        output.push('"');
        output
    }
}

fn make_rust_junk_block(rng: &mut JunkRng) -> String {
    let x = rng.identifier();
    let y = rng.identifier();
    let a_value = rng.range(5, 4095);
    let b_value = rng.range(2, 127);
    let c_value = rng.range(17, 997);
    let d_value = rng.range(101, 2047);
    let a = rng.number(a_value);
    let b = rng.number(b_value);
    let c = rng.number(c_value);
    let d = rng.number(d_value);

    match rng.next() % 48 {
        0 => format!("do local {}=({}+{})-{} end", x, a, b, b),
        1 => format!("do local {}=({}*{})/{} end", x, a, b, b),
        2 => format!("do local {}=({}^2)%{} end", x, a, c),
        3 => format!("do local {}=not ({}<{}) end", x, a, b),
        4 => format!("do local {}={}; {}=({}+{})-{} end", x, a, x, x, b, b),
        5 => format!("do local {},{}={},{}; {}={}+{}; {}={}-{} end", x, y, a, b, x, x, y, y, x, y),
        6 => format!("do local {}={}; do local {}=({}*{})/{}; {}={} end end", x, a, y, x, b, b, x, y),
        7 => format!("do local {}=({}-{})+({}-{}) end", x, a, b, b, a),
        8 => format!("do local {}={} % {}; {}={}+{} end", x, a, b, x, x, c),
        9 => format!("do local {}=({}>{}) and {} or {} end", x, a, b, a, b),
        10 => format!("do local {}=(({}*{})%{})==({}%{}) end", x, a, b, c, a, c),
        11 => format!("do local {}=-({}-{}) end", x, a, b),
        12 => format!("do local {}=not not ({}=={}) end", x, a, b),
        13 => format!("do local {}=(({}+{})*{})-(({}*{})+({}*{})) end", x, a, b, c, a, c, b, c),
        14 => format!("do local {}=({}//{})+({}%{}) end", x, a, b, a, b),
        15 => format!("do local {}=({}<={}) or ({}>={}) end", x, a, b, b, c),
        16 => format!("do local {}={}; {}={}^2; {}={}%{} end", x, a, x, x, x, x, c),
        17 => format!("do local {},{}={},{}; {}=({}+{})%{}; {}=({}+{})%{} end", x, y, a, b, y, x, y, c, x, y, b, c),
        18 => format!("do local {}={} end", x, rng.text()),
        19 => format!("do local {}=({}..{}) end", x, rng.text(), rng.text()),
        20 => format!("do local {}=#{} end", x, rng.text()),
        21 => format!("do local {}=({}=={}) end", x, rng.text(), rng.text()),
        22 => format!("do local {}=({}/{})>0 end", x, a, b),
        23 => format!("do local {}=({}>{}) and ({}<{}) end", x, a, b, b, c),
        24 => format!("do local {}=({}*{}+{})//{} end", x, a, b, c, b),
        25 => format!("do local {}=({}+{})%({}+1) end", x, a, c, b),
        26 => format!("do local {}=({}=={}) ~= ({}~={}) end", x, a, b, a, b),
        27 => format!("do local {}=not ({}>={}) and ({}~={}) end", x, a, b, c, d),
        28 => format!("do local {}=({}+{})..({}+{}) end", x, a, b, c, d),
        29 => format!("do local {}={}; do local {}=not ({}<{}); {}={} and {} or {} end end", x, a, y, a, b, x, y, x, y),
        30 => format!("do local {}=({}+{})//{} end", x, a, b, c),
        31 => format!("do local {}=({}^2+{}^2)%{} end", x, a, b, c),
        32 => format!("do local {}=({}<{})==({}>{}) end", x, a, b, c, d),
        33 => format!("do local {}=not (({}~={}) and ({}=={})) end", x, a, b, c, d),
        34 => format!("do local {}={{{},{},{}}}; {}[1]={}[2]; local {}={}[1] end", x, a, b, c, x, x, y, x),
        35 => format!("do local {}={{[{}]={}}}; local {}={}[{}] end", x, a, b, y, x, a),
        36 => format!("do local function {}(v) return (v+{})-{} end; local {}={}({}) end", x, b, b, y, x, a),
        37 => format!("do local function {}(v,w) return (v*w)/w end; local {}={}({},{}) end", x, y, x, a, b),
        38 => format!("do local {}={}; if {}>{} then {}={}-{} else {}={}+{} end end", x, a, x, b, x, x, b, x, x, b),
        39 => format!("do local {}={}; do local {}={}; {}=({}+{})-{} end end", x, a, y, b, x, x, y, y),
        40 => format!("do local {}=({}<{}) and ({}>={}) or ({}=={}) end", x, a, b, c, b, d, a),
        41 => format!("do local {}={{{},{},{}}}; {}[1],{}[2]={}[2],{}[1] end", x, a, b, c, x, x, x, x),
        42 => format!("do local {}={{}}; {}[{}]={}; {}[{}]=nil end", x, x, a, b, x, a),
        43 => format!("do local {}={}..{}..{} end", x, rng.text(), rng.text(), rng.text()),
        44 => format!("do local {}=#({}) end", x, rng.text()),
        45 => format!("do local {}=({}<={}) and not ({}=={}) end", x, a, b, c, d),
        46 => format!("do local {}={{[{}]={},[{}]={}}}; local {}={}[{}] end", x, a, b, c, d, y, x, c),
        _ => format!("do local {}=(({}+{})*({}+{}))-(({}*{})+({}*{})+({}*{})+({}*{})) end", x, a, b, c, d, a, c, a, d, b, c, b, d),
    }
}

/// Generate randomized, side-effect-free Luau filler blocks for the browser VM.
/// The output is seeded so a build can be reproduced while each fresh run can
/// provide a different seed. Blocks only use local values and literals.
#[wasm_bindgen]
pub fn generate_junk_json(seed: u32, count: u32) -> String {
    let mut rng = JunkRng::new(seed ^ 0xa511_e9b3);
    let capped_count = count.min(50) as usize;
    let mut blocks = Vec::with_capacity(capped_count);
    for _ in 0..capped_count {
        blocks.push(make_rust_junk_block(&mut rng));
    }
    serde_json::to_string(&blocks).unwrap_or_else(|_| "[]".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_junk_generation_is_seeded_and_uses_multiple_shapes() {
        let first = generate_junk_json(12345, 24);
        let repeat = generate_junk_json(12345, 24);
        let other_seed = generate_junk_json(54321, 24);
        assert_eq!(first, repeat);
        assert_ne!(first, other_seed);

        let blocks: Vec<String> = serde_json::from_str(&first).expect("junk JSON");
        assert_eq!(blocks.len(), 24);
        assert!(blocks.iter().all(|block| block.starts_with("do local ") && block.ends_with(" end")));
        assert!(blocks.iter().collect::<std::collections::HashSet<_>>().len() >= 20);
        for block in &blocks {
            assert!(full_moon::parse(block).is_ok(), "invalid generated Luau junk: {}", block);
        }
    }

    #[test]
    fn parses_luau_and_counts_top_level_statements() {
        let source = "local count: number = 4\ncount += 1\nprint(count)";
        let report: AnalysisReport =
            serde_json::from_str(&analyze_luau_json(source)).expect("valid JSON report");

        assert!(report.ok, "{:?}", report.diagnostics);
        assert_eq!(report.parser, "full_moon");
        assert_eq!(report.top_level_statements, 3);
        assert_eq!(report.line_count, 3);
        assert_eq!(report.input_bytes, source.len());
    }

    #[test]
    fn returns_diagnostics_for_invalid_luau() {
        let report: AnalysisReport =
            serde_json::from_str(&analyze_luau_json("local =")).expect("valid JSON report");

        assert!(!report.ok);
        assert!(!report.diagnostics.is_empty());
    }

    #[test]
    fn rejects_sources_over_the_analysis_limit_without_parsing_them() {
        let source = "x".repeat(MAX_SOURCE_BYTES + 1);
        let report = report_for_source(&source);

        assert!(!report.ok);
        assert_eq!(report.top_level_statements, 0);
        assert!(report.diagnostics[0].contains("exceeds"));
    }

    #[test]
    fn empty_source_is_a_valid_chunk() {
        let report = report_for_source("");

        assert!(report.ok);
        assert_eq!(report.line_count, 1);
        assert_eq!(report.top_level_statements, 0);
    }
}
