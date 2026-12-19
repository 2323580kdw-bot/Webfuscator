import { obfuscateLuau } from "./engine";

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
const stringProtectionInput = getElement<HTMLInputElement>("stringProtection");
const numericObfuscationInput = getElement<HTMLInputElement>("numericObfuscation");
const memeDecoysInput = getElement<HTMLInputElement>("memeDecoys");
const junkBlocksInput = getElement<HTMLInputElement>("junkBlocks");
const antiTamperInput = getElement<HTMLInputElement>("antiTamper");
const hookDetectionInput = getElement<HTMLInputElement>("hookDetection");
// Debug APIs differ between Roblox, Studio, and executor runtimes; keep this probe opt-in.
const debugDetectionInput = getElement<HTMLInputElement>("debugDetection");
const vmVirtualizationInput = getElement<HTMLInputElement>("vmVirtualization");
const cfgFlatteningInput = getElement<HTMLInputElement>("cfgFlattening");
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

    const result = obfuscateLuau(source, {
      renameLocals: renameLocalsInput.checked,
      stringProtection: stringProtectionInput.checked,
      numericObfuscation: numericObfuscationInput.checked,
      memeDecoys: memeDecoysInput.checked,
      junkBlocks,
      antiTamper: antiTamperInput.checked,
      hookDetection: hookDetectionInput.checked,
      debugDetection: debugDetectionInput.checked,
      vmVirtualization: vmVirtualizationInput.checked,
      cfgFlattening: cfgFlatteningInput.checked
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
      result.protectedStrings + " strings · " +
      result.obfuscatedNumbers + " numbers · " +
      result.memeExpressions + " meme phrases · " +
      result.insertedJunkBlocks + " junk blocks · " +
      result.virtualizedExpressions + " VM expressions · " +
      result.flattenedIfStatements + " CFG blocks · " +
      (result.antiTamperApplied ? "anti-tamper enabled" : "anti-tamper skipped") + " · " +
      (result.hookDetectionApplied ? "hook detection enabled" : "hook detection skipped") + " · " +
      (result.debugDetectionApplied ? "debug detection enabled." : "debug detection skipped.");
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

status.textContent = "TypeScript transforms + official Luau C++/WASM parser ready.";
