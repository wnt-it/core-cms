import { describe, expect, it } from "vitest";
import {
  documentHeaders,
  documentMimeFromFile,
  documentsOrigin,
  documentStoragePath,
  etagMatches,
  extensionMatches,
  isValidDocumentSlug,
  parseDocumentParam,
  slugifyDocument,
  sniffDocumentType,
} from "../../src/documents/rules";

const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const html = new TextEncoder().encode("<html><script>");
const svg = new TextEncoder().encode("<svg xmlns=");

const doc = {
  slug: "infoflyer",
  mime_type: "application/pdf" as const,
  as_download: false,
  storage_path: "0b6f3c1e-1111-4222-8333-944455556666/infoflyer.pdf",
  file_updated_at: "2026-12-21T10:00:00Z",
};

describe("Kurzname", () => {
  it("schlägt aus Titeln saubere Kurznamen vor", () => {
    expect(slugifyDocument("Infoflyer Windpark 2027")).toBe("infoflyer-windpark-2027");
    expect(slugifyDocument("Größe & Übersicht – Café")).toBe("groesse-uebersicht-cafe");
    expect(slugifyDocument("  --Flyer__ (neu)!  ")).toBe("flyer-neu");
    expect(slugifyDocument("a".repeat(120))).toHaveLength(80);
  });

  it("erlaubt nur Kleinbuchstaben, Ziffern und Bindestriche innen", () => {
    for (const ok of ["a", "infoflyer", "flyer-2027", "a1"]) expect(isValidDocumentSlug(ok)).toBe(true);
    for (const bad of ["", "-a", "a-", "A", "ä", "a/b", "../x", "a.pdf", "a b", "a".repeat(81), null]) expect(isValidDocumentSlug(bad)).toBe(false);
  });
});

describe("Adresse lesen", () => {
  it("liest Kurzname und optionale Endung", () => {
    expect(parseDocumentParam("infoflyer")).toEqual({ slug: "infoflyer", ext: null, canonical: true });
    expect(parseDocumentParam("infoflyer.pdf")).toEqual({ slug: "infoflyer", ext: "pdf", canonical: true });
    expect(parseDocumentParam("Infoflyer.PDF")).toEqual({ slug: "infoflyer", ext: "pdf", canonical: false });
  });

  it("lehnt Pfade, fremde Endungen und Kodierungstricks ab", () => {
    for (const bad of ["", "..", "../etc", "a%2Fb", "a/b", "a.html", "a.svg", "a.pdf.pdf", "%E0%A4%A", "-a", "a".repeat(200), undefined]) {
      expect(parseDocumentParam(bad)).toBeNull();
    }
  });

  it("prüft die Endung gegen den Typ", () => {
    expect(extensionMatches(null, "application/pdf")).toBe(true);
    expect(extensionMatches("pdf", "application/pdf")).toBe(true);
    expect(extensionMatches("jpeg", "image/jpeg")).toBe(true);
    expect(extensionMatches("png", "application/pdf")).toBe(false);
  });
});

describe("Dateityp", () => {
  it("erkennt den echten Typ am Inhalt", () => {
    expect(sniffDocumentType(pdf)).toBe("application/pdf");
    expect(sniffDocumentType(png)).toBe("image/png");
    expect(sniffDocumentType(jpg)).toBe("image/jpeg");
    expect(sniffDocumentType(html)).toBeNull();
    expect(sniffDocumentType(svg)).toBeNull();
  });

  it("nimmt im Browser nur PDF, JPG, PNG an", () => {
    expect(documentMimeFromFile({ name: "x.pdf", type: "" })).toBe("application/pdf");
    expect(documentMimeFromFile({ name: "x.JPEG", type: "" })).toBe("image/jpeg");
    expect(documentMimeFromFile({ name: "x.svg", type: "image/svg+xml" })).toBeNull();
    expect(documentMimeFromFile({ name: "x.html", type: "text/html" })).toBeNull();
  });

  it("legt jeden Upload in einen eigenen Ordner", () => {
    expect(documentStoragePath("abc", "infoflyer", "image/jpeg")).toBe("abc/infoflyer.jpg");
  });
});

describe("Antwort-Header", () => {
  it("setzt Typ, nosniff, Dateinamen und kurze CDN-Zeit", () => {
    const h = documentHeaders(doc);
    expect(h["Content-Type"]).toBe("application/pdf");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Content-Disposition"]).toBe('inline; filename="infoflyer.pdf"');
    expect(h["Cache-Control"]).toContain("must-revalidate");
    expect(h["CDN-Cache-Control"]).toContain("max-age=60");
    expect(h["Last-Modified"]).toBe("Mon, 21 Dec 2026 10:00:00 GMT");
    expect(h["Content-Security-Policy"]).toBeUndefined();
  });

  it("schottet Bilder ab und bietet Downloads als Datei an", () => {
    const h = documentHeaders({ ...doc, mime_type: "image/png", as_download: true });
    expect(h["Content-Security-Policy"]).toContain("sandbox");
    expect(h["Content-Disposition"]).toBe('attachment; filename="infoflyer.png"');
  });

  it("ändert das ETag bei neuer Datei und bei anderer Darstellung", () => {
    const a = documentHeaders(doc).ETag;
    const b = documentHeaders({ ...doc, storage_path: "11111111-1111-4111-8111-111111111111/infoflyer.pdf" }).ETag;
    const c = documentHeaders({ ...doc, as_download: true }).ETag;
    expect(new Set([a, b, c]).size).toBe(3);
    expect(etagMatches(a, a)).toBe(true);
    expect(etagMatches(`W/${a}, "x"`, a)).toBe(true);
    expect(etagMatches("*", a)).toBe(true);
    expect(etagMatches('"x"', a)).toBe(false);
    expect(etagMatches(null, a)).toBe(false);
  });
});

describe("Adresse für Links und QR-Codes", () => {
  it("nimmt die eingestellte Adresse, sonst die Produktions-Domain, sonst den Host", () => {
    expect(documentsOrigin("preview.vercel.app", "https", { NEXT_PUBLIC_SITE_URL: "https://www.kunde.de/" })).toBe("https://www.kunde.de");
    expect(documentsOrigin("preview.vercel.app", "https", { VERCEL_PROJECT_PRODUCTION_URL: "www.kunde.de" })).toBe("https://www.kunde.de");
    expect(documentsOrigin("localhost:3000", "http", {})).toBe("http://localhost:3000");
    expect(documentsOrigin("kunde.de", null, {})).toBe("https://kunde.de");
    expect(documentsOrigin("evil.com/<x>", null, {})).toBe("");
  });
});
