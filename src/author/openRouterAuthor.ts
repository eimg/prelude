import { FakeAuthor } from "./fakeAuthor.js";
import { AUTHOR_SYSTEM_PROMPT } from "./prompt.js";
import { parseAuthorResponse } from "./parseResponse.js";
import type {
  Author,
  AuthorCompleteOptions,
  AuthorInventory,
  AuthorMessage,
  AuthorMode,
  AuthorTurn,
} from "./types.js";

export type FetchFn = typeof fetch;

export class OpenRouterAuthor implements Author {
  constructor(
    private readonly opts: {
      apiKey: string;
      model: string;
      fetchFn?: FetchFn;
    },
  ) {}

  async complete(
    userText: string,
    history: AuthorMessage[],
    inventory: AuthorInventory,
    opts?: AuthorCompleteOptions,
  ): Promise<AuthorTurn> {
    const fetchFn = this.opts.fetchFn ?? fetch;
    const model = normalizeModel(this.opts.model);
    const messages = [
      { role: "system", content: AUTHOR_SYSTEM_PROMPT },
      {
        role: "user",
        content: buildInventoryPrompt(inventory),
      },
      ...history.map((message) => ({ role: message.role, content: message.content })),
      { role: "user", content: `${userText.trim()}\n\nReply with ONE JSON object only.` },
    ];

    const response = await fetchFn("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.opts.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/eimg/prelude",
        "X-Title": "Prelude",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        stream: true,
        messages,
      }),
    });

    if (!response.ok) {
      const body = await response.json().catch(() => null) as {
        error?: { message?: string; code?: string };
      } | null;
      const detail = body?.error?.message
        ?? (body?.error?.code ? String(body.error.code) : undefined)
        ?? `${response.status} ${response.statusText}`;
      throw new Error(`OpenRouter author failed: ${detail}`);
    }

    const contentType = response.headers.get("content-type") ?? "";
    let content = "";
    if (contentType.includes("text/event-stream") && response.body) {
      content = await readOpenRouterStream(response.body, opts?.onDelta);
    } else {
      const body = await response.json().catch(() => null) as {
        error?: { message?: string };
        choices?: Array<{ message?: { content?: string } }>;
      } | null;
      if (body?.error?.message) {
        throw new Error(`OpenRouter author failed: ${body.error.message}`);
      }
      content = body?.choices?.[0]?.message?.content ?? "";
      if (content) opts?.onDelta?.(content, content);
    }

    if (!content.trim()) {
      throw new Error("OpenRouter author failed: model returned empty content");
    }

    const parsed = parseAuthorResponse(content);
    if (!parsed) {
      const preview = content.replace(/\s+/g, " ").trim().slice(0, 240);
      throw new Error(
        `Author returned an unparseable response; expected one JSON object with message/drafts/deletions. Preview: ${preview || "(empty)"}`,
      );
    }
    return parsed;
  }
}

export function resolveAuthorModel(): string {
  return process.env.PRELUDE_MODEL
    ?? process.env.HELIX_MODEL
    ?? "openrouter/xiaomi/mimo-v2.5-pro";
}

export function resolveAuthorMode(): AuthorMode {
  return process.env.OPENROUTER_API_KEY?.trim() ? "openrouter" : "fake";
}

export function createDefaultAuthor(fetchFn?: FetchFn): Author {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return new FakeAuthor();
  return new OpenRouterAuthor({
    apiKey,
    model: resolveAuthorModel(),
    fetchFn,
  });
}

async function readOpenRouterStream(
  body: ReadableStream<Uint8Array>,
  onDelta?: (chunk: string, accumulated: string) => void,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let parsed: {
        error?: { message?: string };
        choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
      };
      try {
        parsed = JSON.parse(data) as typeof parsed;
      } catch {
        continue;
      }
      if (parsed.error?.message) {
        throw new Error(`OpenRouter author failed: ${parsed.error.message}`);
      }
      const chunk = parsed.choices?.[0]?.delta?.content
        ?? parsed.choices?.[0]?.message?.content
        ?? "";
      if (!chunk) continue;
      content += chunk;
      onDelta?.(chunk, content);
    }
  }

  return content;
}

function normalizeModel(model: string): string {
  return model.replace(/^openrouter\//, "");
}

function buildInventoryPrompt(inventory: AuthorInventory): string {
  const docs = inventory.documents.length
    ? inventory.documents.map((doc) => `- ${doc.path} (${doc.title}): ${doc.bodyPreview || "(empty)"}`).join("\n")
    : "- (none yet)";
  const recommendations = inventory.recommendations
    .map((item) => `- ${item.path} — ${item.title}: ${item.description}`)
    .join("\n");
  const primer = inventory.primerNotes.length
    ? inventory.primerNotes.map((note) => `- Q: ${note.question}\n  A: ${note.answerPreview}`).join("\n")
    : "- (none)";
  const discussions = inventory.discussions.length
    ? inventory.discussions.map((topic) => {
      const opener = topic.bodyPreview
        ? `  ${topic.authorName}: ${topic.bodyPreview}`
        : "  (empty opener)";
      const replies = topic.replies.length
        ? topic.replies.map((reply) => `  - ${reply.authorName}: ${reply.bodyPreview}`).join("\n")
        : "  - (no replies)";
      return `- ${topic.title}\n${opener}\n${replies}`;
    }).join("\n")
    : "- (none)";
  return [
    "Current inception inventory:",
    `Name: ${inventory.inceptionName}`,
    `Brief: ${inventory.brief || "(empty)"}`,
    `Primer URL: ${inventory.primerUrl || "(default local Primer)"}`,
    "",
    "Existing documents:",
    docs,
    "",
    "Recommended starting documents (optional):",
    recommendations,
    "",
    "Saved Primer notes (grounding from Primer; reuse these, do not invent org facts):",
    primer,
    "",
    "Human discussion topics marked include-in-context (full thread; treat as optional grounding):",
    discussions,
  ].join("\n");
}
