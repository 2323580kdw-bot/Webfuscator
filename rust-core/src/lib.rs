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

#[cfg(test)]
mod tests {
    use super::*;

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
