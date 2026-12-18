import { obfuscateLuau } from "./engine";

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
const obfuscateButton = getElement<HTMLButtonElement>("obfuscateButton");
const copyButton = getElement<HTMLButtonElement>("copyButton");
const status = getElement<HTMLDivElement>("status");

obfuscateButton.addEventListener("click", () => {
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
  status.textContent = "Parsing and transforming Luau...";

  try {
    const result = obfuscateLuau(source, {
      renameLocals: renameLocalsInput.checked,
      stringProtection: stringProtectionInput.checked,
      numericObfuscation: numericObfuscationInput.checked,
      memeDecoys: memeDecoysInput.checked,
      junkBlocks
    });

    outputInput.value = result.code;
    status.textContent =
      "Completed · " +
      result.renamedBindings + " locals · " +
      result.protectedStrings + " strings · " +
      result.obfuscatedNumbers + " numbers · " +
      result.memeExpressions + " meme expressions · " +
      result.insertedJunkBlocks + " junk blocks.";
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

status.textContent = "TypeScript engine ready. Processing happens in your browser.";