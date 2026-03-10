import OpenAI from "openai";
import { FunctionInfo } from "./parser";

export interface AnalysisResult {
  name: string;
  verdict: "ok" | "mismatch";
  reason?: string;
}

const CACHE = new Map<string, AnalysisResult>();

function cacheKey(fn: FunctionInfo): string {
  return `${fn.name}::${fn.body}`;
}

function getClient(apiKey: string): OpenAI {
  return new OpenAI({ apiKey });
}

const SYSTEM_PROMPT = `You are a code reviewer specializing in naming conventions.
Given a list of functions (name + body), determine whether each function's name accurately describes what it does.

Rules:
- A name is a MISMATCH if it clearly implies different behavior than the body performs.
  Examples: "getUserById" that deletes a user, "isValid" that sends an email, "calculateTotal" that returns a hardcoded value.
- A name is OK if it roughly matches the intent, even if imperfect or abbreviated.
- Ignore style preferences — only flag genuine semantic mismatches.
- Very short or trivial bodies (empty, single return) → OK unless name is wildly wrong.

Respond ONLY with a JSON array, no markdown, no explanation:
[{"name":"functionName","verdict":"ok"|"mismatch","reason":"brief reason if mismatch"}]`;

export async function analyzeFunctions(
  functions: FunctionInfo[],
  apiKey: string
): Promise<Map<string, AnalysisResult>> {
  const results = new Map<string, AnalysisResult>();
  const toAnalyze: FunctionInfo[] = [];

  for (const fn of functions) {
    const cached = CACHE.get(cacheKey(fn));
    if (cached) {
      results.set(fn.name, cached);
    } else {
      toAnalyze.push(fn);
    }
  }

  if (toAnalyze.length === 0) return results;

  const client = getClient(apiKey);

  const BATCH_SIZE = 15;
  for (let i = 0; i < toAnalyze.length; i += BATCH_SIZE) {
    const batch = toAnalyze.slice(i, i + BATCH_SIZE);
    const batchResults = await analyzeBatch(client, batch);
    for (const [name, result] of batchResults) {
      results.set(name, result);
    }
  }

  return results;
}

async function analyzeBatch(
  client: OpenAI,
  functions: FunctionInfo[]
): Promise<Map<string, AnalysisResult>> {
  const results = new Map<string, AnalysisResult>();

  const payload = functions.map((fn) => ({
    name: fn.name,
    body: fn.body.slice(0, 800),
  }));

  const response = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(payload, null, 2) },
    ],
    max_tokens: 2048,
    response_format: { type: "json_object" },
  });

  const raw = response.choices[0]?.message?.content?.trim() ?? "";

  // response_format: json_object wraps in an object, so handle both array and wrapped
  const jsonStart = raw.indexOf("[");
  const jsonEnd = raw.lastIndexOf("]");
  if (jsonStart === -1 || jsonEnd === -1) return results;

  const parsed: Array<{ name: string; verdict: string; reason?: string }> =
    JSON.parse(raw.slice(jsonStart, jsonEnd + 1));

  for (const item of parsed) {
    const result: AnalysisResult = {
      name: item.name,
      verdict: item.verdict === "mismatch" ? "mismatch" : "ok",
      reason: item.reason,
    };
    results.set(item.name, result);

    const fn = functions.find((f) => f.name === item.name);
    if (fn) CACHE.set(cacheKey(fn), result);
  }

  return results;
}

export function clearCache(): void {
  CACHE.clear();
}
