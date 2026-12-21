// Auslieferung öffentlicher Dokumente unter der Adresse der Website (ab v0.20.0).
// Das Projekt legt EINMALIG an:
//
//   src/app/dokumente/[slug]/route.ts
//   export { GET, HEAD } from "core-cms/src/documents/route";
//
// Danach ist jedes Dokument aus dem Admin („Dokumente“) unter https://<domain>/dokumente/<kurzname> erreichbar.
// Die Datei liegt im privaten Speicherbereich „dokumente“ bei Supabase. Die Website holt sie über den Server
// (Service-Role) und reicht sie gestreamt durch, Besucher sehen nur die Adresse der Website.
//
// Sicherheit:
// - Nur Dokumente, die im Admin eingeschaltet sind. Ausgeschaltete und unbekannte Kurznamen: 404 (gleiche Antwort).
// - Kurzname streng geprüft, bevor die Datenbank gefragt wird. Keine Pfadangaben aus der Adresse.
// - Typ kommt aus der Datenbank (beim Hochladen am Inhalt geprüft), nie vom Speicher oder vom Hochladenden.
// - nosniff, Dateiname nur aus Kurzname und Endung, Bilder zusätzlich mit CSP sandbox.
// - Keine Cookies, keine Anmeldung: Die Route berührt die Sitzung nicht und bleibt im CDN zwischenspeicherbar.

import "server-only";
import { isMissingTable } from "../supabase/db-errors";
import { createServiceRoleClient } from "../supabase/service-role";
import {
  DOCUMENT_COLUMNS,
  DOCUMENTS_BUCKET,
  DOCUMENTS_PATH,
  DOCUMENTS_TABLE,
  documentEtag,
  documentHeaders,
  etagMatches,
  extensionMatches,
  parseDocumentParam,
  type SiteDocument,
} from "./rules";

type Context = { params: Promise<{ slug?: string | string[] }> };

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Type": "text/plain; charset=utf-8",
};

function notFound() {
  // Kurz im CDN halten: schützt die Datenbank vor wiederholten Abrufen unbekannter Adressen.
  return new Response("Dieses Dokument ist nicht (mehr) verfügbar.", {
    status: 404,
    headers: { ...BASE_HEADERS, "Cache-Control": "public, max-age=0, must-revalidate", "CDN-Cache-Control": "public, max-age=60" },
  });
}

function unavailable() {
  return new Response("Das Dokument kann gerade nicht geladen werden. Bitte versuchen Sie es später erneut.", {
    status: 503,
    headers: { ...BASE_HEADERS, "Cache-Control": "no-store", "Retry-After": "60" },
  });
}

async function findDocument(slug: string): Promise<SiteDocument | null | "error"> {
  const service = createServiceRoleClient();
  if (!service) {
    console.error("[core-cms/dokumente] SUPABASE_SERVICE_ROLE_KEY fehlt, Dokumente können nicht ausgeliefert werden.");
    return "error";
  }
  const { data, error } = await service.from(DOCUMENTS_TABLE).select(DOCUMENT_COLUMNS).eq("slug", slug).eq("active", true).maybeSingle();
  if (error) {
    // Tabelle fehlt (SQL noch nicht ausgeführt): wie „nicht gefunden“
    if (isMissingTable(error)) return null;
    console.error("[core-cms/dokumente] Lesen fehlgeschlagen", error);
    return "error";
  }
  return (data as SiteDocument | null) ?? null;
}

async function serve(request: Request, context: Context, headOnly: boolean): Promise<Response> {
  const { slug: raw } = await context.params;
  const param = parseDocumentParam(Array.isArray(raw) ? (raw.length === 1 ? raw[0] : undefined) : raw);
  if (!param) return notFound();

  if (!param.canonical) {
    // z. B. /dokumente/Infoflyer -> /dokumente/infoflyer (von Hand abgetippt)
    const url = new URL(request.url);
    url.pathname = `${DOCUMENTS_PATH}/${param.slug}${param.ext ? `.${param.ext}` : ""}`;
    return Response.redirect(url, 308);
  }

  const doc = await findDocument(param.slug);
  if (doc === "error") return unavailable();
  if (!doc || !extensionMatches(param.ext, doc.mime_type)) return notFound();

  const headers = documentHeaders(doc);
  if (etagMatches(request.headers.get("if-none-match"), documentEtag(doc))) {
    return new Response(null, { status: 304, headers: Object.fromEntries(Object.entries(headers).filter(([k]) => !/^content-(type|disposition)$/i.test(k))) });
  }
  if (headOnly) return new Response(null, { status: 200, headers: { ...headers, "Content-Length": String(doc.size) } });

  const service = createServiceRoleClient();
  if (!service) return unavailable();
  const { data: signed, error } = await service.storage.from(DOCUMENTS_BUCKET).createSignedUrl(doc.storage_path, 60);
  if (error || !signed?.signedUrl) {
    console.error("[core-cms/dokumente] Datei nicht gefunden", doc.slug, error);
    return unavailable();
  }

  let upstream: Response;
  try {
    upstream = await fetch(signed.signedUrl, { cache: "no-store", signal: request.signal });
  } catch (err) {
    console.error("[core-cms/dokumente] Abruf fehlgeschlagen", doc.slug, err);
    return unavailable();
  }
  if (!upstream.ok || !upstream.body) {
    console.error("[core-cms/dokumente] Speicher antwortet mit", upstream.status, doc.slug);
    await upstream.body?.cancel().catch(() => {});
    return unavailable();
  }

  const length = upstream.headers.get("content-length");
  if (length && /^\d+$/.test(length)) headers["Content-Length"] = length;
  // Gestreamt: keine Größengrenze für die Antwort (Vercel begrenzt nur nicht gestreamte Antworten auf 4,5 MB).
  return new Response(upstream.body, { status: 200, headers });
}

export async function GET(request: Request, context: Context): Promise<Response> {
  return serve(request, context, false);
}

export async function HEAD(request: Request, context: Context): Promise<Response> {
  return serve(request, context, true);
}
