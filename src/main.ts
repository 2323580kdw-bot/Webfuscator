import { obfuscateLuau } from "./engine";
import { calculateJunkBlockCount } from "./transforms/junk";

type RustAnalysisReport = {
  ok: boolean;
  parser: string;
  input_bytes: number;
  line_count: number;
  top_level_statements: number;
  diagnostics: string[];
};

type RustAnalyzerModule = {
  default: () => Promise<unknown>;
  analyze_luau_json(source: string): string;
  generate_junk_json(seed: number, count: number): string;
};

let rustAnalyzerPromise: Promise<RustAnalyzerModule> | null = null;

async function getRustAnalyzer(): Promise<RustAnalyzerModule> {
  if (!rustAnalyzerPromise) {
    rustAnalyzerPromise = (async () => {
      const modulePath = "./rust-core/webfuscator_core.js";
      const loaded = (await import(modulePath)) as Partial<RustAnalyzerModule>;
      if (typeof loaded.default !== "function" || typeof loaded.analyze_luau_json !== "function") {
        throw new Error("The Rust WASM analyzer could not be initialized.");
      }
      await loaded.default();
      return loaded as RustAnalyzerModule;
    })();
  }
  return rustAnalyzerPromise;
}

async function analyzeWithRust(source: string): Promise<string> {
  try {
    const analyzer = await getRustAnalyzer();
    const report = JSON.parse(analyzer.analyze_luau_json(source)) as RustAnalysisReport;
    if (!report.ok) {
      return "Rust AST reported " + report.diagnostics.length + " diagnostic(s)";
    }
    return "Rust AST " + report.top_level_statements + " top-level statements";
  } catch {
    return "Rust AST sidecar unavailable";
  }
}

type NativeParserModule = {
  ccall(
    identifier: string,
    returnType: string,
    argumentTypes: string[],
    arguments_: string[]
  ): unknown;
};

type NativeParserFactory = (options?: {
  locateFile?: (path: string) => string;
}) => Promise<NativeParserModule>;

let nativeParserPromise: Promise<NativeParserModule> | null = null;

async function getOfficialLuauParser(): Promise<NativeParserModule> {
  if (!nativeParserPromise) {
    nativeParserPromise = (async () => {
      // The generated Emscripten module sits beside app.js in the Pages output.
      // A variable import path keeps esbuild from trying to bundle generated WASM.
      const modulePath = "./luau_core.js";
      const loaded = (await import(modulePath)) as {
        default?: NativeParserFactory;
      };

      if (typeof loaded.default !== "function") {
        throw new Error("The official Luau WASM parser could not be initialized.");
      }

      return loaded.default({
        locateFile: (path: string) => new URL(path, import.meta.url).toString()
      });
    })();
  }

  return nativeParserPromise;
}

async function validateWithOfficialParser(source: string): Promise<string | null> {
  const parser = await getOfficialLuauParser();
  const result = parser.ccall("parse_luau", "string", ["string"], [source]);

  return typeof result === "string" && result.length > 0 ? result : null;
}

function getElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);

  if (!element) {
    throw new Error("Missing required page element: " + id);
  }

  return element as T;
}

const sourceInput = getElement<HTMLTextAreaElement>("source");
const outputInput = getElement<HTMLTextAreaElement>("output");
const renameLocalsInput = getElement<HTMLInputElement>("renameLocals");
const stringEncryptionInput = getElement<HTMLInputElement>("stringEncryption");
const numericObfuscationInput = getElement<HTMLInputElement>("numericObfuscation");
const randomJunkInput = getElement<HTMLInputElement>("randomJunk");
const junkBlocksInput = getElement<HTMLInputElement>("junkBlocks");
const antiTamperInput = getElement<HTMLInputElement>("antiTamper");
const vmVirtualizationInput = getElement<HTMLInputElement>("vmVirtualization");
const cfgFlatteningInput = getElement<HTMLInputElement>("cfgFlattening");
const wrapperStartInput = getElement<HTMLTextAreaElement>("wrapperStart");
const wrapperEndInput = getElement<HTMLTextAreaElement>("wrapperEnd");
const obfuscateButton = getElement<HTMLButtonElement>("obfuscateButton");
const copyButton = getElement<HTMLButtonElement>("copyButton");
const status = getElement<HTMLDivElement>("status");

obfuscateButton.addEventListener("click", async () => {
  const source = sourceInput.value;

  if (!source.trim()) {
    outputInput.value = "";
    status.textContent = "Please enter Luau source code.";
    return;
  }

  const junkBlocks = Number(junkBlocksInput.value);

  if (!Number.isInteger(junkBlocks) || junkBlocks < 0 || junkBlocks > 50) {
    outputInput.value = "";
    status.textContent = "Junk blocks must be between 0 and 50.";
    return;
  }

  obfuscateButton.disabled = true;
  status.textContent = "Validating source with the official Luau C++ parser...";

  try {
    const inputDiagnostics = await validateWithOfficialParser(source);
    if (inputDiagnostics) {
      throw new Error("Input is not valid Luau:\n" + inputDiagnostics);
    }

    const rustSummary = await analyzeWithRust(source);
    const seedBuffer = new Uint32Array(1);
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(seedBuffer);
    } else {
      seedBuffer[0] = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    }
    const seed = seedBuffer[0] >>> 0;
    const junkCount = calculateJunkBlockCount(source, junkBlocks, randomJunkInput.checked);
    let rustJunkBlocks: string[] | undefined;
    try {
      const analyzer = await getRustAnalyzer();
      const generated = JSON.parse(analyzer.generate_junk_json(seed ^ 0x3c6ef372, junkCount)) as unknown;
      if (!Array.isArray(generated) || generated.length !== junkCount ||
          !generated.every(block => typeof block === "string")) {
        throw new Error("Rust junk generator returned an invalid payload.");
      }
      rustJunkBlocks = generated as string[];
    } catch {
      // Keep the TypeScript fallback for development/offline builds, but report it.
      rustJunkBlocks = undefined;
    }

    const result = obfuscateLuau(source, {
      renameLocals: renameLocalsInput.checked,
      stringEncryption: stringEncryptionInput.checked,
      numericObfuscation: numericObfuscationInput.checked,
      randomJunk: randomJunkInput.checked,
      junkBlocks,
      rustJunkBlocks,
      seed,
      antiTamper: antiTamperInput.checked,
      vmVirtualization: vmVirtualizationInput.checked,
      cfgFlattening: cfgFlatteningInput.checked,
      wrapperStart: wrapperStartInput.value.length > 0 ? wrapperStartInput.value : undefined,
      wrapperEnd: wrapperEndInput.value.length > 0 ? wrapperEndInput.value : undefined
    });

    status.textContent = "Checking generated output with the official Luau parser...";

    const outputDiagnostics = await validateWithOfficialParser(result.code);
    if (outputDiagnostics) {
      throw new Error("Generated output failed official Luau validation:\n" + outputDiagnostics);
    }

    outputInput.value = result.code;
    status.textContent =
      "Verified by official Luau C++ parser · " +
      result.renamedBindings + " locals · " +
      result.encryptedStrings + " encrypted strings · " +
      result.obfuscatedNumbers + " numbers · " +
      result.insertedJunkBlocks + " randomized junk blocks · " +
      result.virtualizedExpressions + " VM chunks · " +
      result.flattenedIfStatements + " CFG blocks · " +
      (result.antiTamperApplied ? "runtime integrity guard enabled" : "runtime integrity guard skipped") + " · " +
      (result.hookDetectionApplied ? "debug wrapper probes enabled" : "debug wrapper probes skipped") + " · " +
      (rustJunkBlocks !== undefined ? "Rust/WASM junk generator" : "TypeScript junk fallback") + " · " +
      rustSummary + ".";
  } catch (error) {
    outputInput.value = "";
    const message = error instanceof Error ? error.message : String(error);
    status.textContent = "Obfuscation failed: " + message;
  } finally {
    obfuscateButton.disabled = false;
  }
});

copyButton.addEventListener("click", async () => {
  const output = outputInput.value;

  if (!output) {
    status.textContent = "There is no output to copy.";
    return;
  }

  try {
    await navigator.clipboard.writeText(output);
    status.textContent = "Output copied.";
  } catch {
    status.textContent =
      "Clipboard access was blocked by the browser. Select the output and copy it manually.";
  }
});

status.textContent = "TypeScript transforms + official Luau parser + Rust WASM analyzer ready.";
