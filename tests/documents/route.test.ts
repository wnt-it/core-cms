import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state: { row: Record<string, unknown> | null; error: unknown; signed: string | null; queried: string[] } = { row: null, error: null, signed: null, queried: [] };

vi.mock("../../src/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    from: () => {
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => {
          state.queried.push(`${col}=${val}`);
          return q;
        },
        maybeSingle: async () => ({ data: state.row, error: state.error }),
      };
      return q;
    },
    storage: { from: () => ({ createSignedUrl: async () => ({ data: state.signed ? { signedUrl: state.signed } : null, error: null }) }) },
  }),
}));

import { GET, HEAD } from "../../src/documents/route";

const row = {
  id: "d1",
  slug: "infoflyer",
  title: "Infoflyer",
  storage_path: "0b6f3c1e-1111-4222-8333-944455556666/infoflyer.pdf",
  mime_type: "application/pdf",
  size: 1234,
  active: true,
  as_download: false,
  file_updated_at: "2026-12-21T10:00:00Z",
};

const ctx = (slug: string) => ({ params: Promise.resolve({ slug }) });
const req = (path: string, headers: Record<string, string> = {}) => new Request(`https://www.kunde.de/dokumente/${path}`, { headers });

beforeEach(() => {
  state.row = row;
  state.error = null;
  state.signed = "https://x.supabase.co/storage/v1/object/sign/dokumente/abc?token=t";
  state.queried = [];
  vi.stubGlobal("fetch", vi.fn(async () => new Response("%PDF-1.7 inhalt", { status: 200, headers: { "content-length": "15", "content-type": "text/html" } })));
});
afterEach(() => vi.unstubAllGlobals());

describe("Auslieferung /dokumente/[slug]", () => {
  it("streamt die Datei mit Typ aus der Datenbank, nicht vom Speicher", async () => {
    const res = await GET(req("infoflyer"), ctx("infoflyer"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-length")).toBe("15");
    expect(await res.text()).toBe("%PDF-1.7 inhalt");
    expect(state.queried).toEqual(["slug=infoflyer", "active=true"]);
  });

  it("fragt nur eingeschaltete Dokumente ab und antwortet sonst 404", async () => {
    state.row = null;
    const res = await GET(req("weg"), ctx("weg"));
    expect(res.status).toBe(404);
    expect(state.queried).toContain("active=true");
  });

  it("fragt die Datenbank bei ungültigen Adressen gar nicht erst", async () => {
    for (const bad of ["../geheim", "a.html", "x%00"]) {
      const res = await GET(req("x"), ctx(bad));
      expect(res.status).toBe(404);
    }
    expect(state.queried).toEqual([]);
  });

  it("leitet Großschreibung auf den richtigen Link um", async () => {
    const res = await GET(req("Infoflyer"), ctx("Infoflyer"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://www.kunde.de/dokumente/infoflyer");
  });

  it("404 bei falscher Endung", async () => {
    const res = await GET(req("infoflyer.png"), ctx("infoflyer.png"));
    expect(res.status).toBe(404);
  });

  it("304 bei unverändertem ETag, ohne die Datei zu laden", async () => {
    const first = await GET(req("infoflyer"), ctx("infoflyer"));
    const etag = first.headers.get("etag")!;
    (fetch as ReturnType<typeof vi.fn>).mockClear();
    const res = await GET(req("infoflyer", { "if-none-match": etag }), ctx("infoflyer"));
    expect(res.status).toBe(304);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("HEAD liefert Header ohne Datei", async () => {
    const res = await HEAD(req("infoflyer.pdf"), ctx("infoflyer.pdf"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("1234");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("503 ohne Zwischenspeicher, wenn der Speicher nicht antwortet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    const res = await GET(req("infoflyer"), ctx("infoflyer"));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("fehlende Tabelle (SQL noch nicht ausgeführt) wie nicht gefunden", async () => {
    state.row = null;
    state.error = { code: "PGRST205", message: "Could not find the table" };
    const res = await GET(req("infoflyer"), ctx("infoflyer"));
    expect(res.status).toBe(404);
  });
});
