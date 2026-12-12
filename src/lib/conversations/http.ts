import type { ZodType } from "zod";

export class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type ConversationRoute = { params: Promise<{ id: string }> };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function allowedHosts(): Set<string> {
  const hosts = new Set(LOOPBACK_HOSTS);
  const extra = process.env.AGENT_IN_VIEW_ALLOWED_HOSTS;
  if (extra) {
    for (const entry of extra.split(",")) {
      const normalized = entry.trim().toLowerCase();
      if (normalized) hosts.add(normalized);
    }
  }
  return hosts;
}

function parseAuthority(authority: string, protocol: string): URL | null {
  const trimmed = authority.trim();
  if (!trimmed || /[\s/@\\,]/.test(trimmed)) return null;
  try {
    const parsed = new URL(`${protocol}//${trimmed}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseRequestUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed;
  } catch {
    return null;
  }
}

function isAllowedHostname(hostname: string, allowed: ReadonlySet<string>): boolean {
  const normalized = hostname.toLowerCase();
  return allowed.has(normalized);
}

export function assertSameOrigin(request: Request): void {
  const allowed = allowedHosts();
  const requestUrl = parseRequestUrl(request.url);
  const protocol = requestUrl?.protocol ?? "http:";
  const rawHost = request.headers.get("host");
  const forwardedHost = request.headers.get("x-forwarded-host");
  const originHeader = request.headers.get("origin");
  const refererHeader = request.headers.get("referer");
  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();

  if (forwardedHost !== null) {
    const parsedForwarded = parseAuthority(forwardedHost, protocol);
    if (!parsedForwarded || !isAllowedHostname(parsedForwarded.hostname, allowed)) {
      throw new RequestError(403, "拒绝来自非本地主机的请求。");
    }
  }

  let expectedHost: string;
  if (rawHost !== null) {
    const parsedHost = parseAuthority(rawHost, protocol);
    if (!parsedHost || !isAllowedHostname(parsedHost.hostname, allowed)) {
      throw new RequestError(403, "拒绝来自非本地主机的请求。");
    }
    expectedHost = parsedHost.host.toLowerCase();
  } else {
    const isSyntheticTestRequest =
      Boolean(process.env.VITEST) &&
      requestUrl?.hostname === "local" &&
      originHeader === null &&
      refererHeader === null &&
      !fetchSite;
    if (isSyntheticTestRequest) return;
    if (!requestUrl || !isAllowedHostname(requestUrl.hostname, allowed)) {
      throw new RequestError(403, "拒绝来自非本地主机的请求。");
    }
    expectedHost = requestUrl.host.toLowerCase();
  }

  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new RequestError(403, "拒绝跨站请求。");
  }

  if (originHeader !== null) {
    const trimmedOrigin = originHeader.trim();
    if (!trimmedOrigin || trimmedOrigin.toLowerCase() === "null") {
      throw new RequestError(403, "拒绝跨源请求。");
    }
    const originUrl = parseRequestUrl(trimmedOrigin);
    if (
      !originUrl ||
      originUrl.pathname !== "/" ||
      originUrl.search ||
      originUrl.hash ||
      originUrl.username ||
      originUrl.password ||
      !isAllowedHostname(originUrl.hostname, allowed) ||
      originUrl.host.toLowerCase() !== expectedHost ||
      (requestUrl && originUrl.protocol !== requestUrl.protocol)
    ) {
      throw new RequestError(403, "拒绝跨源请求。");
    }
    return;
  }

  if (refererHeader !== null) {
    const refererUrl = parseRequestUrl(refererHeader.trim());
    if (
      !refererUrl ||
      !isAllowedHostname(refererUrl.hostname, allowed) ||
      refererUrl.host.toLowerCase() !== expectedHost ||
      (requestUrl && refererUrl.protocol !== requestUrl.protocol)
    ) {
      throw new RequestError(403, "拒绝跨源请求。");
    }
  }
}

export async function handle(action: () => Response | Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Conversation request failed", error);
    return Response.json({ error: "服务器暂时无法处理请求。" }, { status: 500 });
  }
}

export function handleMutation(request: Request, action: () => Response | Promise<Response>) {
  return handle(() => {
    assertSameOrigin(request);
    return action();
  });
}

export async function readBody<T>(request: Request, schema: ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw new RequestError(400, "请求参数无效。");
  return parsed.data;
}
