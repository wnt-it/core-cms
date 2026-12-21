// Öffentliche Dokumente (ab v0.20.0): Dateien mit festem Link unter der Adresse der Website (/dokumente/<kurzname>),
// z. B. für Flyer, QR-Codes und Drucksachen. Verwaltung: /admin/dokumente über coreAdminPages.
// Migration: sql/0.20.0_dokumente.sql. Auslieferung: Route-Datei im Projekt, siehe route.ts und README.

export { default as DocumentsPage } from "./DocumentsPage";
export { createDocument, deleteDocument, prepareDocumentFromMedia, prepareDocumentUpload, replaceDocumentFile, updateDocument } from "./actions";
export type { DocumentActionResult, DocumentUploadTicket } from "./actions";
export {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TYPES,
  DOCUMENTS_BUCKET,
  DOCUMENTS_PATH,
  documentUrl,
  documentsOrigin,
  isValidDocumentSlug,
  slugifyDocument,
} from "./rules";
export type { DocumentMime, SiteDocument } from "./rules";
export { qrSvg } from "./qr";
