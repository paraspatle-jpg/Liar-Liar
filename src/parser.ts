import * as vscode from "vscode";

export interface FunctionInfo {
  name: string;
  body: string;
  range: vscode.Range;
  nameRange: vscode.Range;
}

// Patterns: each returns [fullMatchStart, name, nameOffset] via regex groups
const FUNCTION_PATTERNS: Record<string, RegExp[]> = {
  javascript: getJsTsPatterns(),
  typescript: getJsTsPatterns(),
  javascriptreact: getJsTsPatterns(),
  typescriptreact: getJsTsPatterns(),
  python: getPythonPatterns(),
  go: getGoPatterns(),
};

function getJsTsPatterns(): RegExp[] {
  return [
    // function declarations: function foo(
    /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*[(<]/gm,
    // arrow / function expressions: const foo = () =>  or  const foo = function(
    /^[ \t]*(?:export\s+)?(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s+)?(?:function\b|\(|[a-zA-Z_$][a-zA-Z0-9_$]*\s*=>)/gm,
    // class methods (non-constructor, non-get/set lines starting with optional async/static/private)
    /^[ \t]*(?:(?:public|private|protected|static|async|override)\s+)*([a-zA-Z_$][a-zA-Z0-9_$]+)\s*\([^)]*\)\s*(?::\s*\S+\s*)?\{/gm,
  ];
}

function getPythonPatterns(): RegExp[] {
  return [
    /^[ \t]*(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/gm,
  ];
}

function getGoPatterns(): RegExp[] {
  return [
    /^func\s+(?:\([^)]+\)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/gm,
  ];
}

// Extract function body starting at `startIndex` using brace counting
function extractBracedBody(text: string, startIndex: number, maxLines = 50): string {
  const bodyStart = text.indexOf("{", startIndex);
  if (bodyStart === -1) return "";

  let depth = 0;
  let i = bodyStart;
  let lines = 0;
  const lineLimit = text.indexOf("\n", bodyStart);
  let capEnd = -1;

  while (i < text.length) {
    const ch = text[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) { capEnd = i + 1; break; }
    } else if (ch === "\n") {
      lines++;
      if (lines >= maxLines && capEnd === -1) {
        capEnd = i;
        break;
      }
    }
    // Skip strings and template literals to avoid counting braces inside them
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i++;
      while (i < text.length) {
        if (text[i] === "\\" ) { i += 2; continue; }
        if (text[i] === quote) break;
        i++;
      }
    }
    i++;
  }

  if (capEnd === -1) capEnd = Math.min(bodyStart + 2000, text.length);
  return text.slice(bodyStart, capEnd);
}

// Extract Python body by indentation
function extractIndentedBody(text: string, defLineIndex: number, maxLines = 50): string {
  const lines = text.split("\n");
  const defLine = lines[defLineIndex];
  const baseIndent = defLine.match(/^[ \t]*/)?.[0].length ?? 0;

  const bodyLines: string[] = [defLine];
  let i = defLineIndex + 1;
  let count = 0;

  while (i < lines.length && count < maxLines) {
    const line = lines[i];
    if (line.trim() === "") { bodyLines.push(line); i++; continue; }
    const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
    if (indent <= baseIndent) break;
    bodyLines.push(line);
    i++;
    count++;
  }

  return bodyLines.join("\n");
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length - 1;
}

function colAt(text: string, index: number): number {
  const lastNewline = text.lastIndexOf("\n", index - 1);
  return lastNewline === -1 ? index : index - lastNewline - 1;
}

export function parseFunctions(document: vscode.TextDocument): FunctionInfo[] {
  const language = document.languageId;
  const patterns = FUNCTION_PATTERNS[language];
  if (!patterns) return [];

  const text = document.getText();
  const results: FunctionInfo[] = [];
  const seen = new Set<string>(); // avoid duplicates by name+line

  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(text)) !== null) {
      const name = match[1];
      if (!name || name === "constructor" || name === "if" || name === "for" ||
          name === "while" || name === "switch" || name === "catch") continue;

      const matchStart = match.index;
      const namePosInMatch = match[0].indexOf(name);
      const nameStart = matchStart + namePosInMatch;
      const nameEnd = nameStart + name.length;

      const startLine = lineAt(text, matchStart);
      const key = `${name}:${startLine}`;
      if (seen.has(key)) continue;
      seen.add(key);

      let body: string;
      if (language === "python") {
        body = extractIndentedBody(text, startLine);
      } else {
        body = extractBracedBody(text, matchStart);
      }

      if (!body || body.trim() === "{}") continue;

      const endLine = startLine + body.split("\n").length - 1;

      const nameStartPos = new vscode.Position(startLine, colAt(text, nameStart));
      const nameEndPos = new vscode.Position(startLine, colAt(text, nameEnd));
      const rangeStart = new vscode.Position(startLine, 0);
      const rangeEnd = new vscode.Position(Math.min(endLine, document.lineCount - 1), 0);

      results.push({
        name,
        body,
        range: new vscode.Range(rangeStart, rangeEnd),
        nameRange: new vscode.Range(nameStartPos, nameEndPos),
      });
    }
  }

  return results;
}
