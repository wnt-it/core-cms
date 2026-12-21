// Regeln für öffentliche Dokumente (ab v0.20.0), ohne Server- oder Browser-Abhängigkeiten.
// Genutzt vom Admin (Prüfen vor dem Hochladen), von den Server Actions und von der Auslieferung.

export const DOCUMENTS_BUCKET = "dokumente";
export const DOCUMENTS_TABLE = "site_documents";
/** Adresse auf der Website: /dokumente/<kurzname> */
export const DOCUMENTS_PATH = "/dokumente";
/** Wie file_size_limit des Speicherbereichs in sql/0.20.0_dokumente.sql. */
export const DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;
export const DOCUMENT_TITLE_MAX = 200;
export const DOCUMENT_SLUG_MAX = 80;

/** Erlaubte Dateitypen. Bewusst kein SVG, HTML o. Ä.: Die Dateien laufen unter der Domain der Website. */
export const DOCUMENT_TYPES = {
  "application/pdf": { ext: "pdf", label: "PDF" },
  "image/jpeg": { ext: "jpg", label: "JPG" },
  "image/png": { ext: "png", label: "PNG" },
} as const;

export type DocumentMime = keyof typeof DOCUMENT_TYPES;

export const DOCUMENT_ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";

/** Kleinbuchstaben, Ziffern, Bindestriche; nicht am Anfang/Ende. Gleiche Regel wie in der Datenbank. */
export const DOCUMENT_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

export interface SiteDocument {
  id: string;
  slug: string;
  title: string;
  storage_path: string;
  mime_type: DocumentMime;
  size: number;
  active: boolean;
  as_download: boolean;
  file_updated_at: string;
  created_at: string;
  updated_at: string;
}

export const DOCUMENT_COLUMNS = "id, slug, title, storage_path, mime_type, size, active, as_download, file_updated_at, created_at, updated_at";

export function isDocumentMime(value: unknown): value is DocumentMime {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(DOCUMENT_TYPES, value);
}

export function isValidDocumentSlug(value: unknown): value is string {
  return typeof value === "string" && DOCUMENT_SLUG_RE.test(value);
}

/** Vorschlag für den Kurznamen aus einem Titel oder Dateinamen: „Infoflyer Windpark 2027“ -> „infoflyer-windpark-2027“. */
export function slugifyDocument(input: string): string {
  return input
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, DOCUMENT_SLUG_MAX)
    .replace(/-+$/g, "");
}

/** Typ aus Angabe des Browsers oder Endung (nur Vorprüfung, maßgeblich ist sniffDocumentType am Inhalt). */
export function documentMimeFromFile(file: { name: string; type: string }): DocumentMime | null {
  if (isDocumentMime(file.type)) return file.type;
  const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === "pdf") return "application/pdf";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  return null;
}

/** Erkennt den echten Dateityp an den ersten Bytes, unabhängig von Endung und Angabe des Browsers. */
export function sniffDocumentType(b: Uint8Array): DocumentMime | null {
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return "application/pdf";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return "image/png";
  }
  return null;
}

/** Speicherpfad: eigener Ordner je Upload, damit nie eine Datei überschrieben wird und alte Links im Cache eindeutig bleiben. */
export function documentStoragePath(id: string, slug: string, mime: DocumentMime): string {
  return `${id}/${slug}.${DOCUMENT_TYPES[mime].ext}`;
}

/**
 * Liest den Kurznamen aus dem letzten Teil der Adresse. Erlaubt ist auch die passende Endung
 * (/dokumente/infoflyer.pdf). Großbuchstaben (z. B. abgetippt von einem Flyer) werden kleingeschrieben,
 * die Auslieferung leitet dann auf die richtige Schreibweise um.
 */
export function parseDocumentParam(raw: unknown): { slug: string; ext: string | null; canonical: boolean } | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > DOCUMENT_SLUG_MAX + 5) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const lower = decoded.toLowerCase();
  const m = lower.match(/^([a-z0-9-]+?)(?:\.(pdf|jpe?g|png))?$/);
  if (!m || !DOCUMENT_SLUG_RE.test(m[1])) return null;
  return { slug: m[1], ext: m[2] ?? null, canonical: lower === decoded };
}

export function extensionMatches(ext: string | null, mime: DocumentMime): boolean {
  if (ext === null) return true;
  const wanted = DOCUMENT_TYPES[mime].ext;
  return ext === wanted || (ext === "jpeg" && wanted === "jpg");
}

/** Validierung von ETag-Vergleichen (If-None-Match kann mehrere Werte oder * enthalten). */
export function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  const bare = etag.replace(/^W\//, "");
  return header.split(",").some((part) => {
    const v = part.trim();
    return v === "*" || v.replace(/^W\//, "") === bare;
  });
}

export function documentEtag(doc: Pick<SiteDocument, "storage_path" | "as_download">): string {
  // Der Pfad ändert sich bei jedem Austausch (eigener Ordner je Upload), die Darstellung fließt mit ein.
  const folder = doc.storage_path.split("/")[0].replace(/[^a-zA-Z0-9-]/g, "");
  return `"${folder}${doc.as_download ? "-d" : ""}"`;
}

/** Content-Disposition mit sicherem Dateinamen (nur Kurzname und Endung, keine Angaben des Hochladenden). */
export function documentDisposition(doc: Pick<SiteDocument, "slug" | "mime_type" | "as_download">): string {
  const name = `${doc.slug}.${DOCUMENT_TYPES[doc.mime_type].ext}`;
  return `${doc.as_download ? "attachment" : "inline"}; filename="${name}"`;
}

/**
 * Antwort-Header für ein Dokument. Browser fragen bei jedem Aufruf kurz nach (ETag, meist 304 ohne Datei),
 * das Vercel-CDN hält die Datei eine Minute, ein ausgetauschtes Dokument ist also nach spätestens einer Minute überall neu.
 */
export function documentHeaders(doc: Pick<SiteDocument, "slug" | "mime_type" | "as_download" | "storage_path" | "file_updated_at">): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": doc.mime_type,
    "Content-Disposition": documentDisposition(doc),
    "Cache-Control": "public, max-age=0, must-revalidate",
    "CDN-Cache-Control": "public, max-age=60",
    ETag: documentEtag(doc),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  const modified = new Date(doc.file_updated_at);
  if (!Number.isNaN(modified.getTime())) headers["Last-Modified"] = modified.toUTCString();
  // Bilder in einer abgeschotteten Umgebung ohne Skripte. PDFs bekommen das nicht: Chrome zeigt PDFs mit „sandbox“
  // nicht an. Ihr Typ ist am Inhalt geprüft, nosniff verhindert eine andere Deutung.
  if (doc.mime_type !== "application/pdf") headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";
  return headers;
}

export function formatDocumentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "–";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
}

type Env = Record<string, string | undefined>;

/**
 * Adresse der Website für Links und QR-Codes. Immer die Produktions-Domain, auch wenn der Admin gerade in der
 * Vorschau geöffnet ist: Gedruckte Links sollen auf die Live-Seite zeigen.
 * Reihenfolge: NEXT_PUBLIC_SITE_URL bzw. SITE_URL, sonst die Produktions-Domain von Vercel, sonst der Host der Anfrage.
 */
export function documentsOrigin(host: string | null, proto: string | null, env: Env = process.env): string {
  for (const candidate of [env.NEXT_PUBLIC_SITE_URL, env.SITE_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (!candidate) continue;
    try {
      const u = new URL(/^https?:\/\//.test(candidate) ? candidate : `https://${candidate}`);
      if (u.protocol === "https:" || u.protocol === "http:") return u.origin;
    } catch {
      // nächster Kandidat
    }
  }
  const h = (host ?? "").trim().toLowerCase();
  if (/^[a-z0-9.-]+(:\d+)?$/.test(h)) {
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h);
    return `${local && proto !== "https" ? "http" : "https"}://${h}`;
  }
  return "";
}

export function documentUrl(origin: string, slug: string): string {
  return `${origin}${DOCUMENTS_PATH}/${slug}`;
}
