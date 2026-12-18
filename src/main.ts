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

  obfuscateButton.disabled = true;
  status.textContent = "Parsing and transforming Luau...";

  try {
    const result = obfuscateLuau(source, {
      renameLocals: renameLocalsInput.checked
    });

    outputInput.value = result.code;
    status.textContent =
      "Completed. Renamed " +
      result.renamedBindings +
      " local binding(s). Formatting and comments were preserved.";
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