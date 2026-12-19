const KEYWORDS = new Set([
  "and", "break", "continue", "do", "else", "elseif", "end", "export",
  "false", "for", "function", "if", "in", "local", "nil", "not", "or",
  "repeat", "return", "then", "true", "type", "until", "while", "const", "declare"
]);

// Never generate a local that could shadow a standard Luau or Roblox global.
// The renamer only changes lexical locals; engine/runtime globals are preserved.
const RUNTIME_GLOBALS = new Set([
  "assert", "bit32", "buffer", "BrickColor", "CFrame", "Color3", "coroutine",
  "debug", "delay", "Enum", "error", "game", "getfenv", "getmetatable",
  "Instance", "ipairs", "math", "next", "os", "pairs", "pcall", "print",
  "printidentity", "rawequal", "rawget", "rawlen", "rawset", "require",
  "select", "setfenv", "setmetatable", "spawn", "string", "table", "task",
  "tick", "time", "tonumber", "tostring", "type", "typeof", "UDim", "UDim2",
  "unpack", "utf8", "Vector2", "Vector3", "Vector2int16", "Vector3int16",
  "warn", "wait", "workspace", "xpcall", "collectgarbage", "version",
  "Axes", "Faces", "DateTime", "Font", "NumberRange", "NumberSequence",
  "ColorSequence", "PhysicalProperties", "Ray", "RaycastParams",
  "OverlapParams", "Region3", "Region3int16", "TweenInfo", "Random",
  "PathWaypoint", "Rect", "RotationCurveKey", "SharedTable", "CatalogSearchParams",
  "Content", "vector", "gcinfo", "elapsedTime"
]);

const FIRST = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_";
const REST = FIRST + "0123456789";

export function createUniqueNameGenerator(
  random: () => number,
  existingNames: Iterable<string>
): () => string {
  const used = new Set([...existingNames, ...KEYWORDS, ...RUNTIME_GLOBALS]);

  return () => {
    let candidate = "";

    do {
      const length = 5 + (random() % 9);
      candidate = FIRST[random() % FIRST.length];

      for (let index = 1; index < length; index += 1) {
        candidate += REST[random() % REST.length];
      }
    } while (used.has(candidate));

    used.add(candidate);
    return candidate;
  };
}
