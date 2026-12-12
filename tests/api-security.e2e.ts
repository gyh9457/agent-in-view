import { expect, test } from "@playwright/test";

test("rejects cross-origin, null-origin, and DNS-rebinding mutations while sandboxing attachment downloads", async ({ request }) => {
  const crossOrigin = await request.post("/api/conversations", {
    headers: { Origin: "https://evil.example" },
    data: { firstMessage: "csrf attempt" },
  });
  expect(crossOrigin.status()).toBe(403);

  const nullOrigin = await request.post("/api/mcp/servers/refresh", {
    headers: { Origin: "null" },
  });
  expect(nullOrigin.status()).toBe(403);

  const crossSiteUpload = await request.post("/api/attachments", {
    headers: { "Sec-Fetch-Site": "cross-site" },
    multipart: {
      file: {
        name: "evil.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("cross-site upload"),
      },
    },
  });
  expect(crossSiteUpload.status()).toBe(403);

  const rebinding = await request.post("/api/conversations", {
    headers: {
      Host: "evil.example:3187",
      Origin: "http://evil.example:3187",
    },
    data: { firstMessage: "dns rebinding attempt" },
  });
  expect(rebinding.status()).toBe(403);

  const uploaded = await request.post("/api/attachments", {
    multipart: {
      file: {
        name: "safe.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("<script>alert('xss')</script>"),
      },
    },
  });
  expect(uploaded.status()).toBe(201);
  const { id } = await uploaded.json() as { id: string };

  const downloaded = await request.get(`/api/attachments/${id}`);
  expect(downloaded.status()).toBe(200);
  expect(downloaded.headers()["content-security-policy"]).toBe("default-src 'none'; sandbox");
  expect(downloaded.headers()["x-content-type-options"]).toBe("nosniff");
});
