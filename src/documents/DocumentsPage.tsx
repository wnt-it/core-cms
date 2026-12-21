// Admin-Seite /admin/dokumente (über coreAdminPages, ab v0.20.0). Lädt die Liste mit der Sitzung des Admins.

import { headers } from "next/headers";
import { getAdminSession } from "../auth/session";
import { isMissingTable } from "../supabase/db-errors";
import { Note, PageHeader } from "../ui/components";
import DocumentsManager from "./DocumentsManager";
import { DOCUMENT_COLUMNS, DOCUMENTS_TABLE, documentsOrigin, type SiteDocument } from "./rules";

export default async function DocumentsPage() {
  const auth = await getAdminSession();
  let documents: SiteDocument[] = [];
  let missingTable = false;
  let loadError = false;
  if (auth) {
    const { data, error } = await auth.supabase.from(DOCUMENTS_TABLE).select(DOCUMENT_COLUMNS).order("title", { ascending: true });
    if (error) {
      if (isMissingTable(error)) missingTable = true;
      else {
        console.error("[core-cms/dokumente] Liste laden fehlgeschlagen", error);
        loadError = true;
      }
    }
    documents = (data as SiteDocument[] | null) ?? [];
  }

  const h = await headers();
  const origin = documentsOrigin(h.get("x-forwarded-host") ?? h.get("host"), h.get("x-forwarded-proto"));
  // withCoreCms meldet, ob das Projekt die Route /dokumente/[slug] eingebunden hat ("0" = nein, leer = unbekannt)
  const routeMissing = process.env.CORE_CMS_DOKUMENTE_ROUTE === "0";

  return (
    <>
      <PageHeader
        title="Dokumente"
        description="PDFs und Bilder mit festem Link unter deiner Website-Adresse, z. B. für Flyer, QR-Codes und Drucksachen. Tauschst du die Datei aus, bleibt der Link gleich."
      />
      {missingTable && (
        <Note tone="warn">
          Dokumente sind in der Datenbank noch nicht eingerichtet. WNT-IT muss dafür einmal die Datenbank-Aktualisierung für core-cms v0.20.0 ausführen.
        </Note>
      )}
      {routeMissing && (
        <Note tone="warn">
          Die Website liefert Dokumente noch nicht aus: Die Links führen ins Leere. Bitte gib WNT-IT Bescheid, damit die Adresse /dokumente eingebunden wird.
        </Note>
      )}
      {loadError && <Note tone="error">Die Dokumente konnten nicht geladen werden. Lade die Seite bitte neu.</Note>}
      {!missingTable && !loadError && <DocumentsManager documents={documents} origin={origin} />}
    </>
  );
}
