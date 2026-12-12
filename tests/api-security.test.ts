import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as uploadAttachment } from "@/app/api/attachments/route";
import { GET as downloadAttachment } from "@/app/api/attachments/[id]/route";
import { POST as decideApproval } from "@/app/api/conversations/[id]/approvals/[approvalId]/route";
import { PATCH as saveArtifact } from "@/app/api/conversations/[id]/artifacts/[artifactId]/route";
import { POST as branchConversation } from "@/app/api/conversations/[id]/branch/route";
import { POST as sendChat } from "@/app/api/conversations/[id]/chat/route";
import { POST as retryRun } from "@/app/api/conversations/[id]/retry/route";
import { DELETE as deleteConversation, PATCH as updateConversation } from "@/app/api/conversations/[id]/route";
import { POST as stopRun } from "@/app/api/conversations/[id]/stop/route";
import { POST as createConversation } from "@/app/api/conversations/route";
import { POST as refreshMcp } from "@/app/api/mcp/servers/refresh/route";
import { assertSameOrigin, RequestError } from "@/lib/conversations/http";

function req(url: string, headers: Record<string, string>, method = "POST") {
  return new Request(url, { method, headers });
}

function expectForbidden(fn: () => void) {
  try {
    fn();
    expect.unreachable("expected RequestError(403)");
  } catch (error) {
    expect(error).toBeInstanceOf(RequestError);
    expect((error as RequestError).status).toBe(403);
  }
}

describe("assertSameOrigin", () => {
  afterEach(() => {
    delete process.env.AGENT_IN_VIEW_ALLOWED_HOSTS;
  });

  it("allows same-origin loopback requests on localhost, 127.0.0.1, and IPv6 ::1", () => {
    expect(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      origin: "http://localhost:3000",
      "sec-fetch-site": "same-origin",
    }))).not.toThrow();

    expect(() => assertSameOrigin(req("http://127.0.0.1:3187/api/attachments", {
      host: "127.0.0.1:3187",
      origin: "http://127.0.0.1:3187",
    }))).not.toThrow();

    expect(() => assertSameOrigin(req("http://[::1]:3000/api/conversations", {
      host: "[::1]:3000",
      origin: "http://[::1]:3000",
    }))).not.toThrow();

    expect(() => assertSameOrigin(req("http://localhost/api/conversations", {
      host: "LOCALHOST:80",
      origin: "http://localhost",
    }))).not.toThrow();
  });

  it("allows loopback requests with matching Referer when Origin is absent", () => {
    expect(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      referer: "http://localhost:3000/c/conv-1",
    }))).not.toThrow();
  });

  it("blocks DNS rebinding via non-loopback Host or X-Forwarded-Host even when Origin matches", () => {
    expectForbidden(() => assertSameOrigin(req("http://evil.example:3000/api/conversations", {
      host: "evil.example:3000",
      origin: "http://evil.example:3000",
    })));

    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      "x-forwarded-host": "evil.example:3000",
      origin: "http://localhost:3000",
    })));

    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000@evil.example",
    })));
  });

  it("blocks cross-origin Origin, null Origin, mismatched port/scheme, cross-site Sec-Fetch-Site, and cross-origin Referer", () => {
    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      origin: "https://evil.example",
    })));

    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      origin: "null",
    })));

    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      origin: "http://localhost:4000",
    })));

    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      origin: "https://localhost:3000",
    })));

    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      "sec-fetch-site": "cross-site",
    })));

    expectForbidden(() => assertSameOrigin(req("http://localhost:3000/api/conversations", {
      host: "localhost:3000",
      referer: "http://evil.example/attack.html",
    })));
  });

  it("honors AGENT_IN_VIEW_ALLOWED_HOSTS when explicitly configured", () => {
    process.env.AGENT_IN_VIEW_ALLOWED_HOSTS = "workstation.local";
    expect(() => assertSameOrigin(req("http://workstation.local:3000/api/conversations", {
      host: "workstation.local:3000",
      origin: "http://workstation.local:3000",
    }))).not.toThrow();
  });
});

describe("mutating API routes and attachment CSP", () => {
  let dir: string;
  const previousDb = process.env.AGENT_IN_VIEW_DB;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-in-view-security-"));
    process.env.AGENT_IN_VIEW_DB = join(dir, "test.sqlite");
  });

  afterEach(() => {
    if (previousDb === undefined) delete process.env.AGENT_IN_VIEW_DB;
    else process.env.AGENT_IN_VIEW_DB = previousDb;
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects cross-origin requests across every mutating route", async () => {
    const crossOriginHeaders = {
      host: "localhost:3000",
      origin: "https://attacker.example",
    };
    const form = new FormData();
    form.append("file", new File(["hello"], "note.txt", { type: "text/plain" }));

    const responses = await Promise.all([
      uploadAttachment(new Request("http://localhost:3000/api/attachments", { method: "POST", headers: crossOriginHeaders, body: form })),
      createConversation(new Request("http://localhost:3000/api/conversations", { method: "POST", headers: crossOriginHeaders, body: "{}" })),
      updateConversation(new Request("http://localhost:3000/api/conversations/c1", { method: "PATCH", headers: crossOriginHeaders, body: "{}" }), { params: Promise.resolve({ id: "c1" }) }),
      deleteConversation(new Request("http://localhost:3000/api/conversations/c1", { method: "DELETE", headers: crossOriginHeaders }), { params: Promise.resolve({ id: "c1" }) }),
      sendChat(new Request("http://localhost:3000/api/conversations/c1/chat", { method: "POST", headers: crossOriginHeaders, body: "{}" }), { params: Promise.resolve({ id: "c1" }) }),
      stopRun(new Request("http://localhost:3000/api/conversations/c1/stop", { method: "POST", headers: crossOriginHeaders, body: "{}" }), { params: Promise.resolve({ id: "c1" }) }),
      retryRun(new Request("http://localhost:3000/api/conversations/c1/retry", { method: "POST", headers: crossOriginHeaders, body: "{}" }), { params: Promise.resolve({ id: "c1" }) }),
      branchConversation(new Request("http://localhost:3000/api/conversations/c1/branch", { method: "POST", headers: crossOriginHeaders, body: "{}" }), { params: Promise.resolve({ id: "c1" }) }),
      decideApproval(new Request("http://localhost:3000/api/conversations/c1/approvals/a1", { method: "POST", headers: crossOriginHeaders, body: "{}" }), { params: Promise.resolve({ id: "c1", approvalId: "a1" }) }),
      saveArtifact(new Request("http://localhost:3000/api/conversations/c1/artifacts/art1", { method: "PATCH", headers: crossOriginHeaders, body: "{}" }), { params: Promise.resolve({ id: "c1", artifactId: "art1" }) }),
      refreshMcp(new Request("http://localhost:3000/api/mcp/servers/refresh", { method: "POST", headers: crossOriginHeaders })),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(403);
    }
  });

  it("sets sandboxed Content-Security-Policy on attachment downloads", async () => {
    const form = new FormData();
    form.append("file", new File(["<script>alert(1)</script>"], "snippet.txt", { type: "text/plain" }));
    const uploaded = await uploadAttachment(new Request("http://localhost:3000/api/attachments", {
      method: "POST",
      headers: { host: "localhost:3000", origin: "http://localhost:3000" },
      body: form,
    }));
    expect(uploaded.status).toBe(201);
    const { id } = await uploaded.json() as { id: string };

    const downloaded = await downloadAttachment(
      new Request(`http://localhost:3000/api/attachments/${id}`),
      { params: Promise.resolve({ id }) },
    );
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
    expect(downloaded.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
