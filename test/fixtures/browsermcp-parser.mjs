// The command parser of the Browser MCP daemon, copied verbatim from @browsermcp/mcp@2.5.0 (dist/daemon.js:
// src/commands/parser.ts and normalizeUrl), Apache-2.0, (c) its authors. Only `export` keywords and this header were
// added. Tests use it as the oracle of what the daemon decodes from a command line (fixtures/fake-browser-mcp.mjs).
// src/commands/parser.ts
export var ParseError = class extends Error {
};
export function parseCommands(input) {
  const lines = (Array.isArray(input) ? input : [input]).flatMap(
    (entry) => entry.split(/\r?\n/)
  );
  const commands = [];
  for (const raw of lines) {
    const source = raw.trim();
    if (!source || source.startsWith("#")) continue;
    commands.push({ step: commands.length + 1, source });
  }
  return commands;
}
export function commandName(source) {
  return source.split(/\s/, 1)[0] ?? "";
}
var CLOSERS = { "(": ")", "[": "]", "{": "}" };
export function tokenize(line) {
  const tokens = [];
  const verbatim = commandName(line) === "eval";
  let i = 0;
  while (i < line.length) {
    if (/\s/.test(line[i])) {
      i++;
      continue;
    }
    if (line[i] === '"' || line[i] === "'") {
      const end = scanQuoted(line, i, line[i]);
      tokens.push({ text: unquote(line, i, end, verbatim), quoted: true });
      i = end;
      continue;
    }
    const start = i;
    const stack = [];
    while (i < line.length) {
      const ch = line[i];
      if (stack.length === 0 && /\s/.test(ch)) break;
      if (ch in CLOSERS) {
        stack.push(CLOSERS[ch]);
        i++;
      } else if (stack.length > 0 && ch === stack.at(-1)) {
        stack.pop();
        i++;
      } else if (stack.length > 0 && (ch === "'" || ch === '"' || ch === "`")) {
        i = scanQuoted(line, i, ch);
      } else if (stack.length > 0 && ch === "/" && isRegexStart(line, i)) {
        i = scanQuoted(line, i, "/");
        while (/[a-z]/.test(line[i] ?? "")) i++;
      } else {
        i++;
      }
    }
    if (stack.length > 0) {
      throw new ParseError(
        `Unbalanced brackets in the argument at column ${start + 1}: missing ${stack.reverse().join("")}`
      );
    }
    tokens.push({ text: line.slice(start, i), quoted: false });
  }
  return tokens;
}
function scanQuoted(line, start, quote) {
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === "\\") i += 2;
    else if (line[i] === quote) return i + 1;
    else i++;
  }
  throw new ParseError(
    `Missing closing ${quote} for the quote at column ${start + 1}`
  );
}
function unquote(line, start, end, verbatim) {
  if (verbatim) {
    const quote = line[start];
    return line.slice(start + 1, end - 1).replace(
      /\\([^])/g,
      (match, next) => next === quote ? quote : match
    );
  }
  let literal = line.slice(start, end);
  if (line[start] === "'") {
    literal = `"${literal.slice(1, -1).replace(/\\(.)|"/g, (match, escaped) => escaped === "'" ? "'" : escaped === void 0 ? '\\"' : match)}"`;
  }
  try {
    return JSON.parse(literal);
  } catch {
    throw new ParseError(
      `Bad escaping in the quoted argument at column ${start + 1}. Escape like JSON (\\" and \\\\)`
    );
  }
}
function isRegexStart(line, i) {
  const before = line.slice(0, i).trimEnd().at(-1);
  return before === "(" || before === "," || before === ":";
}
export function parseArgs(command, tokens, spec) {
  const positional2 = [];
  const flags = {};
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const isFlag = !token.quoted && /^(--[a-z][a-z-]*|-[a-z])$/.test(token.text);
    if (!isFlag) {
      positional2.push(token);
      continue;
    }
    const name = token.text.replace(/^-+/, "");
    if (!(name in spec)) {
      throw new ParseError(
        `${command} has no ${token.text} flag. Run \`help ${command}\``
      );
    }
    if (spec[name]) {
      const value = tokens[i + 1];
      if (!value) throw new ParseError(`${token.text} needs a value`);
      flags[name] = value.text;
      i++;
    } else {
      flags[name] = true;
    }
  }
  return { positional: positional2, flags };
}

export function normalizeUrl(url) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  if (/^(localhost|127\.|\[::1\])/.test(url)) return `http://${url}`;
  return `https://${url}`;
}
export var REF = /^(f\d+)?e\d+$/;
