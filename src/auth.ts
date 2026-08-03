import type { NextFunction, Request, RequestHandler, Response } from "express";

export type PreludePrincipal = {
  id: string;
  issuer: string;
  username: string;
  displayName: string;
  email?: string;
  roles: string[];
  permissions: string[];
  kind: "human" | "service" | "development";
};

export type AuthRequest = {
  authorization?: string;
  cookie?: string;
};

export type SessionResult = {
  status: number;
  body: unknown;
  setCookie?: string;
};

/** Prelude-owned seam. External providers translate into this stable shape. */
export interface PreludeAuthAdapter {
  readonly provider: string;
  readonly accountUrl?: string;
  resolve(request: AuthRequest): Promise<PreludePrincipal>;
  signIn?(credentials: unknown, request: AuthRequest): Promise<SessionResult>;
  signOut?(request: AuthRequest): Promise<SessionResult>;
}

export class PreludeAuthError extends Error {
  constructor(
    message: string,
    readonly code: "unauthenticated" | "unavailable" | "config",
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "PreludeAuthError";
  }
}

type AuthLocals = { principal?: PreludePrincipal };

const PRELUDE_CAPABILITIES = [
  "prelude.read",
  "prelude.write",
  "prelude.export",
  "prelude.discuss",
  "prelude.context",
];

const standalonePrincipal: PreludePrincipal = {
  id: "standalone:admin",
  issuer: "prelude",
  username: "admin",
  displayName: "Local Prelude operator",
  roles: ["admin"],
  permissions: ["*"],
  kind: "development",
};

export function createStandaloneAuthAdapter(): PreludeAuthAdapter {
  return {
    provider: "standalone",
    async resolve() {
      return standalonePrincipal;
    },
  };
}

export function createAcmeIdentityAuthAdapter({
  baseUrl = process.env.PRELUDE_AUTH_URL ?? "http://127.0.0.1:8316",
  fetchFn = fetch,
  timeoutMs = 3_000,
}: {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
} = {}): PreludeAuthAdapter {
  const providerUrl = baseUrl.replace(/\/$/, "");
  const call = async (path: string, init: RequestInit): Promise<globalThis.Response> => {
    try {
      return await fetchFn(`${providerUrl}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new PreludeAuthError(
        `Authentication provider unavailable at ${providerUrl}`,
        "unavailable",
        { cause: error },
      );
    }
  };

  return {
    provider: "acme-identity",
    accountUrl: `${providerUrl}/?tab=account`,
    async resolve(request) {
      const response = await call("/api/principal", {
        method: "GET",
        headers: forwardedHeaders(request),
      });
      if (response.status === 401) {
        throw new PreludeAuthError("Authentication required", "unauthenticated");
      }
      if (!response.ok) {
        throw new PreludeAuthError(
          `Authentication provider lookup failed (${response.status})`,
          "unavailable",
        );
      }
      return translateAcmePrincipal(await response.json());
    },
    async signIn(credentials, request) {
      const response = await call("/api/session", {
        method: "POST",
        headers: { "content-type": "application/json", ...forwardedHeaders(request) },
        body: JSON.stringify(credentials ?? {}),
      });
      return sessionResult(response);
    },
    async signOut(request) {
      return sessionResult(await call("/api/session", {
        method: "DELETE",
        headers: forwardedHeaders(request),
      }));
    },
  };
}

export function createAuthAdapterFromEnv(
  provider = process.env.PRELUDE_AUTH_PROVIDER ?? "standalone",
): PreludeAuthAdapter {
  const normalized = provider.trim().toLowerCase();
  if (normalized === "standalone") return createStandaloneAuthAdapter();
  if (normalized === "acme-identity") return createAcmeIdentityAuthAdapter();
  throw new PreludeAuthError(
    `PRELUDE_AUTH_PROVIDER must be "standalone" or "acme-identity" (got ${JSON.stringify(provider)})`,
    "config",
  );
}

export function sessionRoutes(
  app: import("express").Express,
  adapter: PreludeAuthAdapter,
): void {
  app.get("/api/auth/session", async (req, res) => {
    try {
      res.json({
        schemaVersion: "prelude.session.v1",
        provider: adapter.provider,
        accountUrl: adapter.accountUrl,
        principal: await adapter.resolve(authRequest(req)),
      });
    } catch (error) {
      authError(res, error);
    }
  });
  app.post("/api/auth/session", async (req, res) => {
    if (!adapter.signIn) {
      res.status(405).json({ error: "Interactive sign-in is unavailable for this auth provider" });
      return;
    }
    try {
      sendSessionResult(res, await adapter.signIn(req.body, authRequest(req)));
    } catch (error) {
      authError(res, error);
    }
  });
  app.delete("/api/auth/session", async (req, res) => {
    if (!adapter.signOut) {
      res.json({ schemaVersion: "prelude.session.v1", signedOut: true });
      return;
    }
    try {
      sendSessionResult(res, await adapter.signOut(authRequest(req)));
    } catch (error) {
      authError(res, error);
    }
  });
}

export function authenticateRequests(adapter: PreludeAuthAdapter): RequestHandler {
  return async (req, res, next) => {
    try {
      (res.locals as AuthLocals).principal = await adapter.resolve(authRequest(req));
      next();
    } catch (error) {
      authError(res, error);
    }
  };
}

export function authorizePreludeRequest(req: Request, res: Response, next: NextFunction): void {
  const principal = (res.locals as AuthLocals).principal;
  if (!principal) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const requirement = permissionRequirement(req);
  const allowed = requirement.any
    ? hasAnyPermission(principal, requirement.permissions)
    : hasAllPermissions(principal, requirement.permissions);
  if (!allowed) {
    res.status(403).json({
      error: `Missing permission: ${requirement.permissions.join(requirement.any ? " or " : " and ")}`,
    });
    return;
  }
  next();
}

export function principalFrom(res: Response): PreludePrincipal {
  return (res.locals as AuthLocals).principal!;
}

export function sameOriginWrites(): RequestHandler {
  return (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    const site = req.headers["sec-fetch-site"];
    if (site === "same-origin" || site === "none") {
      next();
      return;
    }
    const origin = req.headers.origin;
    if (!origin) {
      next();
      return;
    }
    const expected = `${req.protocol}://${req.headers.host ?? ""}`;
    if (origin.replace(/\/$/, "") === expected) {
      next();
      return;
    }
    res.status(403).json({ error: "Cross-origin request blocked" });
  };
}

export function hasPermission(principal: PreludePrincipal, requested: string): boolean {
  const permission = requested.trim().toLowerCase();
  return principal.permissions.some((granted) =>
    granted === "*"
    || granted === permission
    || (granted.endsWith(".*") && permission.startsWith(granted.slice(0, -1))),
  );
}

function hasAnyPermission(principal: PreludePrincipal, permissions: string[]): boolean {
  return permissions.some((permission) => hasPermission(principal, permission));
}

function hasAllPermissions(principal: PreludePrincipal, permissions: string[]): boolean {
  return permissions.every((permission) => hasPermission(principal, permission));
}

function permissionRequirement(req: Request): { permissions: string[]; any: boolean } {
  if (req.method === "GET" || /\/primer\/(health|accounts)$/.test(req.path)) {
    return { permissions: PRELUDE_CAPABILITIES, any: true };
  }
  if (/\/primer\/ask$/.test(req.path)) {
    return { permissions: ["prelude.write", "primer.ask"], any: false };
  }
  if (req.path === "/steering/actions") {
    return { permissions: ["prelude.steering.export"], any: false };
  }
  if (req.method === "POST" && req.path === "/steering/decisions") {
    return { permissions: ["prelude.steering.receive"], any: false };
  }
  if (/\/export$/.test(req.path) || /^\/exports\/[^/]+\/(adopt|clear-adoption)$/.test(req.path)) {
    return { permissions: ["prelude.export"], any: false };
  }
  if (/^\/(discussions|discussion-replies)\//.test(req.path) || /\/discussions$/.test(req.path)) {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const permissions: string[] = [];
    const contextMutation = Object.hasOwn(body, "includeInContext")
      && (req.method !== "POST" || body.includeInContext === true);
    const discussionMutation = req.method === "DELETE"
      || /\/replies$/.test(req.path)
      || Object.keys(body).some((key) => key !== "includeInContext");
    if (discussionMutation) permissions.push("prelude.discuss");
    if (contextMutation) permissions.push("prelude.context");
    return { permissions: permissions.length ? permissions : ["prelude.discuss"], any: false };
  }
  return { permissions: ["prelude.write"], any: false };
}

function authRequest(req: Request): AuthRequest {
  return { authorization: req.headers.authorization, cookie: req.headers.cookie };
}

function forwardedHeaders(request: AuthRequest): Record<string, string> {
  return {
    ...(request.authorization ? { authorization: request.authorization } : {}),
    ...(request.cookie ? { cookie: request.cookie } : {}),
  };
}

async function sessionResult(response: globalThis.Response): Promise<SessionResult> {
  return {
    status: response.status,
    body: await response.json().catch(() => ({ error: response.statusText })),
    setCookie: response.headers.get("set-cookie") ?? undefined,
  };
}

function sendSessionResult(res: Response, result: SessionResult): void {
  if (result.setCookie) res.setHeader("set-cookie", result.setCookie);
  res.status(result.status).json(result.body);
}

function authError(res: Response, error: unknown): void {
  const status = error instanceof PreludeAuthError && error.code === "unauthenticated" ? 401 : 503;
  res.status(status).json({
    error: error instanceof Error ? error.message : "Authentication required",
  });
}

function translateAcmePrincipal(value: unknown): PreludePrincipal {
  if (!value || typeof value !== "object") {
    throw new PreludeAuthError("Authentication provider returned an invalid principal", "unavailable");
  }
  const principal = value as Record<string, unknown>;
  const id = text(principal.sub);
  const issuer = text(principal.iss);
  const username = text(principal.username);
  const displayName = text(principal.displayName);
  const roles = strings(principal.roles);
  const permissions = strings(principal.permissions);
  if (!id || !issuer || !username || !displayName || !roles || !permissions) {
    throw new PreludeAuthError("Authentication provider returned an invalid principal", "unavailable");
  }
  const kind = principal.kind === "service"
    ? "service"
    : principal.kind === "dev" ? "development" : "human";
  return {
    id,
    issuer,
    username,
    displayName,
    email: text(principal.email),
    roles,
    permissions,
    kind,
  };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value.map((item) => item.trim()).filter(Boolean)
    : undefined;
}
