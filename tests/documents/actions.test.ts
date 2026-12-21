import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: { removed: string[][]; inserted: unknown[]; loggedIn: boolean; bytes: Uint8Array; total: number } = {
  removed: [],
  inserted: [],
  loggedIn: true,
  bytes: new Uint8Array(),
  total: 0,
};

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("../../src/auth/session", () => ({
  NOT_LOGGED_IN: "Nicht angemeldet.",
  getAdminSession: async () =>
    calls.loggedIn
      ? {
          user: { id: "u" },
          supabase: {
            from: () => {
              const q = {
                select: () => q,
                eq: () => q,
                maybeSingle: async () => ({ data: null, error: null }),
                insert: (v: unknown) => {
                  calls.inserted.push(v);
                  return { select: () => ({ single: async () => ({ data: { id: "neu" }, error: null }) }) };
                },
              };
              return q;
            },
            storage: {
              from: () => ({
                createSignedUploadUrl: async (path: string) => ({ data: { token: "tok", path }, error: null }),
                createSignedUrl: async () => ({ data: { signedUrl: "https://x.supabase.co/sign" }, error: null }),
                remove: async (paths: string[]) => {
                  calls.removed.push(paths);
                  return { error: null };
                },
              }),
            },
          },
        }
      : null,
}));

import { createDocument, prepareDocumentUpload } from "../../src/documents/actions";

const PATH = "0b6f3c1e-1111-4222-8333-944455556666/infoflyer.pdf";

beforeEach(() => {
  calls.removed = [];
  calls.inserted = [];
  calls.loggedIn = true;
  calls.bytes = new TextEncoder().encode("%PDF-1.7\n");
  calls.total = 5000;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(calls.bytes, { status: 206, headers: { "content-range": `bytes 0-15/${calls.total}` } })),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Dokumente im Admin", () => {
  it("verlangt eine Anmeldung", async () => {
    calls.loggedIn = false;
    expect(await prepareDocumentUpload({ slug: "a", size: 1, mime: "application/pdf" })).toMatchObject({ success: false, error: "Nicht angemeldet." });
    expect(await createDocument({ slug: "a", title: "A", path: PATH })).toMatchObject({ success: false });
  });

  it("gibt Upload-Adressen nur für erlaubte Typen, Größen und Kurznamen aus", async () => {
    expect(await prepareDocumentUpload({ slug: "a", size: 1, mime: "image/svg+xml" })).toMatchObject({ success: false, field: "file" });
    expect(await prepareDocumentUpload({ slug: "a", size: 60 * 1024 * 1024, mime: "application/pdf" })).toMatchObject({ success: false, field: "file" });
    expect(await prepareDocumentUpload({ slug: "../x", size: 1, mime: "application/pdf" })).toMatchObject({ success: false, field: "slug" });
    const ok = await prepareDocumentUpload({ slug: "infoflyer", size: 1000, mime: "application/pdf" });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.ticket.path).toMatch(/^[0-9a-f-]{36}\/infoflyer\.pdf$/);
  });

  it("trägt ein geprüftes PDF ein, mit Typ und Größe vom Server", async () => {
    const res = await createDocument({ slug: "infoflyer", title: "  Infoflyer   2027 ", path: PATH });
    expect(res).toEqual({ success: true, id: "neu" });
    expect(calls.inserted[0]).toMatchObject({ slug: "infoflyer", title: "Infoflyer 2027", mime_type: "application/pdf", size: 5000, active: true, as_download: false });
  });

  it("löscht getarnte Dateien (HTML als .pdf) und trägt nichts ein", async () => {
    calls.bytes = new TextEncoder().encode("<html><script>alert(1)");
    const res = await createDocument({ slug: "infoflyer", title: "X", path: PATH });
    expect(res).toMatchObject({ success: false, field: "file" });
    expect(calls.removed).toEqual([[PATH]]);
    expect(calls.inserted).toEqual([]);
  });

  it("nimmt keine fremden Pfade an", async () => {
    for (const path of ["../images/logo.png", "anderer/infoflyer.pdf", "0b6f3c1e-1111-4222-8333-944455556666/anderes.pdf"]) {
      expect(await createDocument({ slug: "infoflyer", title: "X", path })).toMatchObject({ success: false, field: "file" });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(calls.removed).toEqual([]);
  });
});
