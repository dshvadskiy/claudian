/**
 * Splits a CLI argument string into an argv array without invoking a shell.
 * Supports whitespace separation, single quotes, double quotes, and backslash escapes outside single quotes.
 */
export function parseACPCLIArgs(text: string): string[] {
  const args: string[] = [];
  let current = '';
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && index + 1 < text.length) {
        const next = text[index + 1];
        if (next === '"' || next === '\\') {
          current += next;
          index += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        args.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === '\\' && index + 1 < text.length) {
      current += text[index + 1];
      index += 1;
      inToken = true;
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (inToken) {
    args.push(current);
  }
  return args;
}
