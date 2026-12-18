const KEYWORDS = new Set([
  "and", "break", "continue", "do", "else", "elseif", "end", "export",
  "false", "for", "function", "if", "in", "local", "nil", "not", "or",
  "repeat", "return", "then", "true", "type", "until", "while"
]);

const FIRST = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_";
const REST = FIRST + "0123456789";

export function createUniqueNameGenerator(
  random: () => number,
  existingNames: Iterable<string>
): () => string {
  const used = new Set(existingNames);

  return () => {
    let candidate = "";

    do {
      candidate = FIRST[random() % FIRST.length];

      for (let index = 0; index < 7; index += 1) {
        candidate += REST[random() % REST.length];
      }
    } while (used.has(candidate) || KEYWORDS.has(candidate));

    used.add(candidate);
    return candidate;
  };
}
