export type FetchFn = typeof fetch;

export class PrimerClientError extends Error {}

export interface PrimerAccountSummary {
  id: string;
  displayName?: string;
  name?: string;
}

export interface PrimerAccountsResponse {
  users: PrimerAccountSummary[];
  projects: Array<{ id: string; name?: string }>;
}

export interface PrimerAskResult {
  question: string;
  answer: string;
  projectId: string;
  evidenceJson: string;
  raw: unknown;
}

export type PrimerReachability = "online" | "offline" | "unconfigured";

export interface PrimerStatus {
  status: PrimerReachability;
  url: string | null;
  checkedAt: number;
}

export function normalizePrimerUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PrimerClientError("Primer URL must be a valid HTTP URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PrimerClientError("Primer URL must use http or https");
  }
  return url.toString().replace(/\/$/, "");
}

/** Soft reachability for the Primer box badge — never throws. */
export async function probePrimerStatus(
  fetchFn: FetchFn,
  primerUrl: string | undefined,
): Promise<PrimerStatus> {
  const checkedAt = Date.now();
  const raw = primerUrl?.trim() ?? "";
  if (!raw) {
    return { status: "unconfigured", url: null, checkedAt };
  }

  let url: string;
  try {
    url = normalizePrimerUrl(raw);
  } catch {
    return { status: "offline", url: null, checkedAt };
  }

  try {
    const response = await fetchFn(`${url}/api/health`, {
      method: "GET",
      signal: AbortSignal.timeout(2_500),
    });
    if (!response.ok) return { status: "offline", url, checkedAt };
    const body = (await response.json().catch(() => null)) as { ok?: unknown } | null;
    if (body && body.ok === true) return { status: "online", url, checkedAt };
    return { status: "offline", url, checkedAt };
  } catch {
    return { status: "offline", url, checkedAt };
  }
}

/** @deprecated Prefer probePrimerStatus for UI; kept for callers that want throw-on-fail. */
export async function checkPrimerHealth(
  fetchFn: FetchFn,
  primerUrl: string,
): Promise<{ ok: boolean; url: string }> {
  const probed = await probePrimerStatus(fetchFn, primerUrl);
  if (probed.status !== "online" || !probed.url) {
    throw new PrimerClientError("Primer health check failed");
  }
  return { ok: true, url: probed.url };
}

export async function listPrimerAccounts(
  fetchFn: FetchFn,
  primerUrl: string,
): Promise<PrimerAccountsResponse> {
  const baseUrl = normalizePrimerUrl(primerUrl);
  const response = await fetchFn(`${baseUrl}/api/accounts`);
  const body = await readJson(response, "list Primer accounts") as {
    users?: PrimerAccountSummary[];
    projects?: Array<{ id: string; name?: string }>;
  };
  return {
    users: Array.isArray(body.users) ? body.users : [],
    projects: Array.isArray(body.projects) ? body.projects : [],
  };
}

/**
 * Uses Primer's session + grounded chat API. Cookie jar is process-local via fetch headers.
 */
export async function askPrimer(
  fetchFn: FetchFn,
  input: {
    primerUrl: string;
    userId: string;
    question: string;
    projectId?: string;
    limit?: number;
  },
): Promise<PrimerAskResult> {
  const baseUrl = normalizePrimerUrl(input.primerUrl);
  const userId = input.userId.trim();
  const question = input.question.trim();
  if (!userId) throw new PrimerClientError("Primer user id is required");
  if (!question) throw new PrimerClientError("A Primer question is required");

  const sessionResponse = await fetchFn(`${baseUrl}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  const cookie = sessionCookie(sessionResponse.headers.get("set-cookie"));
  if (!cookie) {
    await readJson(sessionResponse, "create Primer session");
    throw new PrimerClientError("Primer did not return a session cookie");
  }
  if (!sessionResponse.ok) {
    await readJson(sessionResponse, "create Primer session");
  }

  try {
    const chatResponse = await fetchFn(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        question,
        ...(input.projectId?.trim() ? { projectId: input.projectId.trim() } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      }),
    });
    if (!chatResponse.ok) {
      const errBody = await chatResponse.text().catch(() => "");
      throw new PrimerClientError(
        `Primer chat failed: ${chatResponse.status} ${chatResponse.statusText}${errBody ? ` — ${errBody}` : ""}`,
      );
    }
    const answer = await readNdjsonAnswer(chatResponse);
    return {
      question,
      answer: extractAnswerText(answer),
      projectId: input.projectId?.trim() ?? "",
      evidenceJson: JSON.stringify(extractEvidence(answer), null, 2),
      raw: answer,
    };
  } finally {
    await fetchFn(`${baseUrl}/api/session`, {
      method: "DELETE",
      headers: { Cookie: cookie },
    }).catch(() => undefined);
  }
}

function sessionCookie(setCookie: string | null): string | undefined {
  if (!setCookie) return undefined;
  const first = setCookie.split(";")[0]?.trim();
  return first || undefined;
}

async function readNdjsonAnswer(response: Response): Promise<unknown> {
  const text = await response.text();
  let lastResult: unknown;
  let lastError: string | undefined;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event: { type?: string; answer?: unknown; error?: { message?: string } };
    try {
      event = JSON.parse(trimmed) as typeof event;
    } catch {
      continue;
    }
    if (event.type === "result") lastResult = event.answer ?? event;
    if (event.type === "error") {
      lastError = event.error?.message ?? "Primer chat returned an error";
    }
  }
  if (lastError) throw new PrimerClientError(lastError);
  if (lastResult === undefined) {
    throw new PrimerClientError("Primer chat stream ended without a result");
  }
  return lastResult;
}

function extractAnswerText(answer: unknown): string {
  if (!answer || typeof answer !== "object") return String(answer ?? "");
  const record = answer as Record<string, unknown>;
  if (typeof record.answer === "string") return record.answer;
  if (typeof record.text === "string") return record.text;
  return JSON.stringify(answer, null, 2);
}

function extractEvidence(answer: unknown): unknown {
  if (!answer || typeof answer !== "object") return [];
  const record = answer as Record<string, unknown>;
  if (Array.isArray(record.evidence)) return record.evidence;
  if (Array.isArray(record.citations)) return record.citations;
  if (record.context && typeof record.context === "object") return record.context;
  return record;
}

async function readJson(response: Response, action: string): Promise<unknown> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body
      ? String((body as { error: unknown }).error)
      : body && typeof body === "object" && "message" in body
        ? String((body as { message: unknown }).message)
        : `${response.status} ${response.statusText}`;
    throw new PrimerClientError(`Could not ${action}: ${message}`);
  }
  return body;
}
