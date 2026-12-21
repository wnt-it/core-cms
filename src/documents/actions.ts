"use server";

// Server Actions für „Dokumente“ im Admin (ab v0.20.0). Jede Aktion prüft selbst, ob ein Admin angemeldet ist
// (Server Actions sind öffentlich aufrufbar), und arbeitet mit dessen Sitzung, also unter RLS.
//
// Hochladen in zwei Schritten, damit große Dateien nicht über den Server der Website gehen
// (Vercel nimmt nur ca. 4,5 MB pro Anfrage):
// 1. prepareDocumentUpload prüft Name, Typ und Größe und gibt eine einmalige Upload-Adresse für einen neuen,
//    vom Server festgelegten Pfad aus.
// 2. Der Browser lädt direkt in den privaten Speicherbereich, saveDocument prüft danach Größe und echten
//    Dateityp am Inhalt und trägt das Dokument ein. Was nicht passt, wird gelöscht.

import { revalidatePath } from "next/cache";
import { dbErrorMessage } from "../auth/auth-errors";
import { getAdminSession, NOT_LOGGED_IN, type ServerSupabase } from "../auth/session";
import { isMissingTable } from "../supabase/db-errors";
import {
  DOCUMENT_COLUMNS,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TITLE_MAX,
  DOCUMENT_TYPES,
  DOCUMENTS_BUCKET,
  DOCUMENTS_TABLE,
  documentStoragePath,
  isDocumentMime,
  isValidDocumentSlug,
  sniffDocumentType,
  type DocumentMime,
  type SiteDocument,
} from "./rules";

type Fail = { success: false; error: string; field?: "slug" | "title" | "file" };
export type DocumentActionResult<T = object> = ({ success: true } & T) | Fail;

export interface DocumentUploadTicket {
  bucket: string;
  path: string;
  token: string;
  mime: DocumentMime;
}

const ADMIN_PATH = "/admin/dokumente";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MISSING_TABLE = "Die Datenbank kennt noch keine Dokumente. Bitte die Datenbank-Aktualisierung für core-cms v0.20.0 (Dokumente) ausführen.";

function tableError(error: { code?: string; message?: string } | null, what: string): Fail {
  if (isMissingTable(error)) return { success: false, error: MISSING_TABLE };
  if (error?.code === "23505") return { success: false, field: "slug", error: "Diesen Kurznamen gibt es schon. Bitte wähle einen anderen." };
  return { success: false, error: dbErrorMessage(error ?? undefined, what) };
}

async function loadDocument(supabase: ServerSupabase, id: string): Promise<SiteDocument | Fail> {
  if (!UUID.test(id)) return { success: false, error: "Dokument nicht gefunden." };
  const { data, error } = await supabase.from(DOCUMENTS_TABLE).select(DOCUMENT_COLUMNS).eq("id", id).maybeSingle();
  if (error) return tableError(error, "Laden des Dokuments");
  if (!data) return { success: false, error: "Dokument nicht gefunden. Lade die Seite bitte neu." };
  return data as SiteDocument;
}

const isFail = (v: unknown): v is Fail => typeof v === "object" && v !== null && (v as Fail).success === false;

/** Schritt 1: Upload vorbereiten. Ohne documentId für ein neues Dokument (dann mit slug), sonst zum Austauschen. */
export async function prepareDocumentUpload(input: {
  documentId?: string;
  slug?: string;
  size: number;
  mime: string;
}): Promise<DocumentActionResult<{ ticket: DocumentUploadTicket }>> {
  const auth = await getAdminSession();
  if (!auth) return { success: false, error: NOT_LOGGED_IN };
  const { supabase } = auth;

  if (!isDocumentMime(input.mime)) return { success: false, field: "file", error: "Erlaubt sind PDF, JPG und PNG." };
  const size = Number(input.size);
  if (!Number.isFinite(size) || size <= 0) return { success: false, field: "file", error: "Die Datei ist leer." };
  if (size > DOCUMENT_MAX_BYTES) return { success: false, field: "file", error: `Die Datei ist zu groß (höchstens ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB).` };

  let slug: string;
  if (input.documentId) {
    const doc = await loadDocument(supabase, input.documentId);
    if (isFail(doc)) return doc;
    slug = doc.slug;
  } else {
    slug = String(input.slug ?? "").trim();
    if (!isValidDocumentSlug(slug)) {
      return { success: false, field: "slug", error: "Der Kurzname darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (ohne Umlaute, nicht mit Bindestrich beginnen oder enden)." };
    }
    const { data, error } = await supabase.from(DOCUMENTS_TABLE).select("id").eq("slug", slug).maybeSingle();
    if (error) return tableError(error, "Prüfen des Kurznamens");
    if (data) return { success: false, field: "slug", error: "Diesen Kurznamen gibt es schon. Bitte wähle einen anderen." };
  }

  const path = documentStoragePath(crypto.randomUUID(), slug, input.mime);
  const { data: signed, error } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUploadUrl(path);
  if (error || !signed?.token) {
    console.error("[core-cms/dokumente] Upload-Adresse fehlgeschlagen", error);
    if (/bucket not found/i.test(error?.message ?? "")) return { success: false, error: MISSING_TABLE };
    return { success: false, error: "Der Upload konnte nicht vorbereitet werden. Bitte versuche es noch einmal." };
  }
  return { success: true, ticket: { bucket: DOCUMENTS_BUCKET, path, token: signed.token, mime: input.mime } };
}

/** Bucket der Mediathek (wie MediaLibraryModal). */
const MEDIA_BUCKET = "images";

/**
 * Wie prepareDocumentUpload, aber mit einer Datei aus der Mediathek statt eines Uploads. Die Datei wird in den
 * privaten Speicherbereich kopiert: Das Dokument hängt danach nicht mehr an der Mediathek (Löschen oder Verschieben
 * dort bricht den Link nicht). Angenommen werden nur Einträge aus media_files, keine beliebigen Adressen.
 * Danach wie beim Upload createDocument bzw. replaceDocumentFile mit dem zurückgegebenen Pfad aufrufen.
 */
export async function prepareDocumentFromMedia(input: {
  documentId?: string;
  slug?: string;
  mediaUrl: string;
}): Promise<DocumentActionResult<{ path: string; name: string }>> {
  const auth = await getAdminSession();
  if (!auth) return { success: false, error: NOT_LOGGED_IN };
  const { supabase } = auth;

  const url = String(input.mediaUrl ?? "");
  if (!url || url.length > 2000) return { success: false, field: "file", error: "Bitte wähle eine Datei aus der Mediathek." };
  const { data: media, error: mediaError } = await supabase
    .from("media_files")
    .select("storage_path, display_name, mime_type, size")
    .eq("url", url)
    .limit(1)
    .maybeSingle();
  if (mediaError) return { success: false, error: dbErrorMessage(mediaError, "Lesen der Mediathek") };
  if (!media?.storage_path) return { success: false, field: "file", error: "Diese Datei steht nicht (mehr) in der Mediathek." };

  const name = String(media.display_name || media.storage_path.split("/").pop() || "Datei");
  const fromType = isDocumentMime(media.mime_type) ? media.mime_type : null;
  const ext = String(media.storage_path).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const mime: DocumentMime | null = fromType ?? (ext === "pdf" ? "application/pdf" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : null);
  if (!mime) return { success: false, field: "file", error: "Aus der Mediathek gehen nur PDF, JPG und PNG." };
  if (Number(media.size) > DOCUMENT_MAX_BYTES) return { success: false, field: "file", error: `Die Datei ist zu groß (höchstens ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB).` };

  let slug: string;
  if (input.documentId) {
    const doc = await loadDocument(supabase, input.documentId);
    if (isFail(doc)) return doc;
    slug = doc.slug;
  } else {
    slug = String(input.slug ?? "").trim();
    if (!isValidDocumentSlug(slug)) {
      return { success: false, field: "slug", error: "Der Kurzname darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (ohne Umlaute, nicht mit Bindestrich beginnen oder enden)." };
    }
    const { data, error } = await supabase.from(DOCUMENTS_TABLE).select("id").eq("slug", slug).maybeSingle();
    if (error) return tableError(error, "Prüfen des Kurznamens");
    if (data) return { success: false, field: "slug", error: "Diesen Kurznamen gibt es schon. Bitte wähle einen anderen." };
  }

  const path = documentStoragePath(crypto.randomUUID(), slug, mime);
  const { error } = await supabase.storage.from(MEDIA_BUCKET).copy(media.storage_path, path, { destinationBucket: DOCUMENTS_BUCKET });
  if (error) {
    console.error("[core-cms/dokumente] Kopieren aus der Mediathek fehlgeschlagen", error);
    if (/bucket not found/i.test(error.message ?? "")) return { success: false, error: MISSING_TABLE };
    return { success: false, field: "file", error: "Die Datei konnte nicht aus der Mediathek übernommen werden. Bitte versuche es noch einmal." };
  }
  return { success: true, path, name };
}

/** Prüft die hochgeladene Datei: Pfad passt zum Kurznamen, echter Typ am Inhalt, Größe. Gibt Typ und Größe zurück. */
async function verifyUpload(supabase: ServerSupabase, path: string, slug: string): Promise<{ mime: DocumentMime; size: number } | Fail> {
  const m = path.match(/^([0-9a-f-]{36})\/([a-z0-9-]+)\.(pdf|jpg|png)$/);
  if (!m || !UUID.test(m[1]) || m[2] !== slug) return { success: false, field: "file", error: "Ungültiger Upload. Bitte lade die Datei noch einmal hoch." };
  const fail = async (error: string): Promise<Fail> => {
    await supabase.storage.from(DOCUMENTS_BUCKET).remove([path]);
    return { success: false, field: "file", error };
  };
  try {
    const { data: signed } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUrl(path, 60);
    if (!signed?.signedUrl) return { success: false, field: "file", error: "Die Datei ist nicht angekommen. Bitte lade sie noch einmal hoch." };
    const res = await fetch(signed.signedUrl, { headers: { Range: "bytes=0-15" }, cache: "no-store" });
    if (!res.ok) return { success: false, field: "file", error: "Die Datei ist nicht angekommen. Bitte lade sie noch einmal hoch." };
    const head = new Uint8Array(await res.arrayBuffer()).slice(0, 16);
    const size = Number(res.headers.get("content-range")?.split("/")[1] ?? res.headers.get("content-length"));
    const mime = sniffDocumentType(head);
    if (!mime || DOCUMENT_TYPES[mime].ext !== m[3]) return fail("Die Datei ist kein echtes PDF, JPG oder PNG.");
    if (!Number.isFinite(size) || size <= 0 || size > DOCUMENT_MAX_BYTES) return fail(`Die Datei ist zu groß (höchstens ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB).`);
    return { mime, size };
  } catch (err) {
    console.error("[core-cms/dokumente] Prüfen fehlgeschlagen", err);
    return { success: false, field: "file", error: "Die Datei konnte nicht geprüft werden. Bitte versuche es noch einmal." };
  }
}

function cleanTitle(title: unknown): string | Fail {
  const t = String(title ?? "").replace(/\s+/g, " ").trim();
  if (!t) return { success: false, field: "title", error: "Bitte gib einen Titel ein." };
  if (t.length > DOCUMENT_TITLE_MAX) return { success: false, field: "title", error: `Der Titel ist zu lang (höchstens ${DOCUMENT_TITLE_MAX} Zeichen).` };
  return t;
}

/** Schritt 2 für ein neues Dokument: nach dem Hochladen eintragen. */
export async function createDocument(input: {
  slug: string;
  title: string;
  path: string;
  asDownload?: boolean;
  active?: boolean;
}): Promise<DocumentActionResult<{ id: string }>> {
  const auth = await getAdminSession();
  if (!auth) return { success: false, error: NOT_LOGGED_IN };
  const { supabase } = auth;

  const slug = String(input.slug ?? "").trim();
  if (!isValidDocumentSlug(slug)) return { success: false, field: "slug", error: "Ungültiger Kurzname." };
  const title = cleanTitle(input.title);
  if (isFail(title)) return title;
  const file = await verifyUpload(supabase, String(input.path ?? ""), slug);
  if (isFail(file)) return file;

  const { data, error } = await supabase
    .from(DOCUMENTS_TABLE)
    .insert({
      slug,
      title,
      storage_path: input.path,
      mime_type: file.mime,
      size: file.size,
      active: input.active !== false,
      as_download: Boolean(input.asDownload),
    })
    .select("id")
    .single();
  if (error || !data) {
    await supabase.storage.from(DOCUMENTS_BUCKET).remove([input.path]);
    return tableError(error, "Speichern des Dokuments");
  }
  revalidatePath(ADMIN_PATH);
  return { success: true, id: data.id as string };
}

/** Schritt 2 zum Austauschen: neue Datei eintragen, alte löschen. Kurzname und Link bleiben gleich. */
export async function replaceDocumentFile(input: { documentId: string; path: string }): Promise<DocumentActionResult> {
  const auth = await getAdminSession();
  if (!auth) return { success: false, error: NOT_LOGGED_IN };
  const { supabase } = auth;

  const doc = await loadDocument(supabase, input.documentId);
  if (isFail(doc)) return doc;
  const path = String(input.path ?? "");
  if (path === doc.storage_path) return { success: false, field: "file", error: "Ungültiger Upload. Bitte lade die Datei noch einmal hoch." };
  const file = await verifyUpload(supabase, path, doc.slug);
  if (isFail(file)) return file;

  const { error } = await supabase
    .from(DOCUMENTS_TABLE)
    .update({ storage_path: path, mime_type: file.mime, size: file.size, file_updated_at: new Date().toISOString() })
    .eq("id", doc.id);
  if (error) {
    await supabase.storage.from(DOCUMENTS_BUCKET).remove([path]);
    return tableError(error, "Austauschen der Datei");
  }
  const { error: removeError } = await supabase.storage.from(DOCUMENTS_BUCKET).remove([doc.storage_path]);
  if (removeError) console.error("[core-cms/dokumente] Alte Datei nicht gelöscht", doc.storage_path, removeError);
  revalidatePath(ADMIN_PATH);
  return { success: true };
}

/** Titel, Darstellung und online/offline ändern. Der Kurzname bleibt fest, damit gedruckte Links und QR-Codes stimmen. */
export async function updateDocument(input: {
  documentId: string;
  title?: string;
  asDownload?: boolean;
  active?: boolean;
}): Promise<DocumentActionResult> {
  const auth = await getAdminSession();
  if (!auth) return { success: false, error: NOT_LOGGED_IN };
  const { supabase } = auth;
  if (!UUID.test(String(input.documentId))) return { success: false, error: "Dokument nicht gefunden." };

  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) {
    const title = cleanTitle(input.title);
    if (isFail(title)) return title;
    patch.title = title;
  }
  if (input.asDownload !== undefined) patch.as_download = Boolean(input.asDownload);
  if (input.active !== undefined) patch.active = Boolean(input.active);
  if (Object.keys(patch).length === 0) return { success: true };

  const { data, error } = await supabase.from(DOCUMENTS_TABLE).update(patch).eq("id", input.documentId).select("id");
  if (error) return tableError(error, "Speichern des Dokuments");
  if (!data?.length) return { success: false, error: "Dokument nicht gefunden. Lade die Seite bitte neu." };
  revalidatePath(ADMIN_PATH);
  return { success: true };
}

/** Löscht Eintrag und Datei. Der Link führt danach ins Leere (404). */
export async function deleteDocument(documentId: string): Promise<DocumentActionResult> {
  const auth = await getAdminSession();
  if (!auth) return { success: false, error: NOT_LOGGED_IN };
  const { supabase } = auth;

  const doc = await loadDocument(supabase, documentId);
  if (isFail(doc)) return doc;
  const { error } = await supabase.from(DOCUMENTS_TABLE).delete().eq("id", doc.id);
  if (error) return tableError(error, "Löschen des Dokuments");
  const { error: removeError } = await supabase.storage.from(DOCUMENTS_BUCKET).remove([doc.storage_path]);
  if (removeError) console.error("[core-cms/dokumente] Datei nicht gelöscht", doc.storage_path, removeError);
  revalidatePath(ADMIN_PATH);
  return { success: true };
}

/** Bricht einen Upload ab, der nicht eingetragen wurde (z. B. Fehler beim Speichern im Browser). */
export async function discardDocumentUpload(path: string): Promise<DocumentActionResult> {
  const auth = await getAdminSession();
  if (!auth) return { success: false, error: NOT_LOGGED_IN };
  const { supabase } = auth;
  if (!/^[0-9a-f-]{36}\/[a-z0-9-]+\.(pdf|jpg|png)$/.test(String(path))) return { success: false, error: "Ungültiger Pfad." };
  // Nur, wenn kein Dokument die Datei nutzt
  const { data } = await supabase.from(DOCUMENTS_TABLE).select("id").eq("storage_path", path).maybeSingle();
  if (data) return { success: true };
  await supabase.storage.from(DOCUMENTS_BUCKET).remove([path]);
  return { success: true };
}
