import * as vscode from "vscode";
import { parseFunctions } from "./parser";
import { analyzeFunctions, clearCache } from "./analyzer";

const DIAGNOSTIC_SOURCE = "Liar Liar";
let diagnosticCollection: vscode.DiagnosticCollection;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
const debounceTimers = new Map<string, NodeJS.Timeout>();

function log(msg: string) {
  outputChannel.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`);
}

export function activate(context: vscode.ExtensionContext) {
  outputChannel = vscode.window.createOutputChannel("Liar Liar");
  context.subscriptions.push(outputChannel);
  log("Extension activated.");

  diagnosticCollection = vscode.languages.createDiagnosticCollection("liarLiar");
  context.subscriptions.push(diagnosticCollection);

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = "liarLiar.analyzeFile";
  statusBarItem.text = "$(eye) Liar Liar";
  statusBarItem.tooltip = "Click to analyze function names";
  context.subscriptions.push(statusBarItem);

  context.subscriptions.push(
    vscode.commands.registerCommand("liarLiar.analyzeFile", () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) analyzeDocument(editor.document, true);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("liarLiar.clearDiagnostics", () => {
      diagnosticCollection.clear();
      clearCache();
      statusBarItem.text = "$(eye) Liar Liar";
    })
  );

  // Analyze on save (only if it's the active file)
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc === vscode.window.activeTextEditor?.document) {
        analyzeDocument(doc, true);
      }
    })
  );

  // Debounced analysis while editing (only if it's the active file)
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === vscode.window.activeTextEditor?.document) {
        scheduleAnalysis(e.document);
      }
    })
  );

  // Analyze + update status bar when switching tabs
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && isSupportedLanguage(editor.document.languageId)) {
        statusBarItem.show();
        scheduleAnalysis(editor.document);
      } else {
        statusBarItem.hide();
      }
    })
  );

  // Analyze currently open document
  if (vscode.window.activeTextEditor) {
    const doc = vscode.window.activeTextEditor.document;
    if (isSupportedLanguage(doc.languageId)) {
      statusBarItem.show();
      scheduleAnalysis(doc);
    }
  }
}

function isSupportedLanguage(languageId: string): boolean {
  const config = vscode.workspace.getConfiguration("liarLiar");
  const languages: string[] = config.get("languages") ?? [];
  return languages.includes(languageId);
}

function getApiKey(): string | null {
  const config = vscode.workspace.getConfiguration("liarLiar");
  const configKey: string = config.get("apiKey") ?? "";
  return configKey || process.env.OPENAI_API_KEY || null;
}

function scheduleAnalysis(document: vscode.TextDocument) {
  if (!isSupportedLanguage(document.languageId)) {
    log(`Skipped (unsupported language: ${document.languageId}): ${document.fileName}`);
    return;
  }

  const config = vscode.workspace.getConfiguration("liarLiar");
  if (!config.get("enabled")) {
    log("Skipped (extension disabled).");
    return;
  }

  const uri = document.uri.toString();
  const existing = debounceTimers.get(uri);
  if (existing) clearTimeout(existing);

  log(`Scheduled analysis in 2s: ${document.fileName}`);

  const timer = setTimeout(() => {
    debounceTimers.delete(uri);
    analyzeDocument(document, false);
  }, 2000);

  debounceTimers.set(uri, timer);
}

async function analyzeDocument(document: vscode.TextDocument, immediate: boolean) {
  if (!isSupportedLanguage(document.languageId)) return;

  const config = vscode.workspace.getConfiguration("liarLiar");
  if (!config.get("enabled")) return;

  const apiKey = getApiKey();
  if (!apiKey) {
    log("ERROR: No API key. Set liarLiar.apiKey in settings or OPENAI_API_KEY env var.");
    if (immediate) {
      vscode.window.showErrorMessage(
        "Liar Liar: No API key found. Set liarLiar.apiKey in settings or OPENAI_API_KEY env var."
      );
    }
    return;
  }

  const functions = parseFunctions(document);
  log(`Parsed ${functions.length} function(s) from ${document.fileName}: [${functions.map(f => f.name).join(", ")}]`);

  if (functions.length === 0) {
    diagnosticCollection.set(document.uri, []);
    return;
  }

  statusBarItem.text = "$(sync~spin) Liar Liar: Analyzing…";
  statusBarItem.show();
  log(`Sending ${functions.length} function(s) to Claude…`);

  try {
    const results = await analyzeFunctions(functions, apiKey);
    log(`Claude responded. Results:`);
    for (const [name, result] of results) {
      log(`  ${name}: ${result.verdict}${result.reason ? ` — ${result.reason}` : ""}`);
    }

    const diagnostics: vscode.Diagnostic[] = [];

    for (const fn of functions) {
      const result = results.get(fn.name);
      if (!result || result.verdict !== "mismatch") continue;

      const diagnostic = new vscode.Diagnostic(
        fn.nameRange,
        `"${fn.name}" doesn't do what it says: ${result.reason ?? "behavior doesn't match the name"}`,
        vscode.DiagnosticSeverity.Warning
      );
      diagnostic.source = DIAGNOSTIC_SOURCE;
      diagnostic.code = "name-mismatch";
      diagnostics.push(diagnostic);
    }

    diagnosticCollection.set(document.uri, diagnostics);

    const count = diagnostics.length;
    statusBarItem.text = count > 0
      ? `$(warning) Liar Liar: ${count} liar${count > 1 ? "s" : ""} found`
      : "$(check) Liar Liar: All clear";
    log(`Done. ${count} mismatch(es) flagged.`);

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    log(`ERROR: ${message}`);
    statusBarItem.text = "$(error) Liar Liar: Error";
    if (immediate) {
      vscode.window.showErrorMessage(`Liar Liar: ${message}`);
    }
  }
}

export function deactivate() {
  for (const timer of debounceTimers.values()) clearTimeout(timer);
  debounceTimers.clear();
}
