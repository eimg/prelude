import { FakeAuthor } from "./fakeAuthor.js";
import { AUTHOR_SYSTEM_PROMPT } from "./prompt.js";
import { parseAuthorResponse } from "./parseResponse.js";
import type { Author, AuthorInventory, AuthorMessage, AuthorTurn } from "./types.js";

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
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages,
      }),
    });

    const body = await response.json().catch(() => null) as {
      error?: { message?: string };
      choices?: Array<{ message?: { content?: string } }>;
    } | null;

    if (!response.ok) {
      const message = body?.error?.message ?? `${response.status} ${response.statusText}`;
      throw new Error(`OpenRouter author failed: ${message}`);
    }

    const content = body?.choices?.[0]?.message?.content ?? "";
    const parsed = parseAuthorResponse(content);
    if (!parsed) {
      throw new Error("Author returned an unparseable response; expected one JSON object");
    }
    return parsed;
  }
}

export function resolveAuthorModel(): string {
  return process.env.PRELUDE_MODEL
    ?? process.env.HELIX_MODEL
    ?? "openrouter/xiaomi/mimo-v2.5-pro";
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
  ].join("\n");
}
