"use client";

// Verwaltung der Dokumente (ab v0.20.0): hinzufügen, Datei austauschen, online/offline, Link kopieren,
// QR-Code herunterladen, bearbeiten, löschen. Hochgeladen wird direkt in den privaten Speicher (siehe actions.ts).

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Copy, Download, ExternalLink, FileText, FolderOpen, Image as ImageIcon, MoreHorizontal, Plus, QrCode, Upload, X } from "lucide-react";
import MediaLibraryModal from "../media/MediaLibraryModal";
import { createClient } from "../supabase/client";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Badge, Button, Card, EmptyState, Field, Input, SwitchRow, Switch, TableCard, SearchInput } from "../ui/components";
import { Menu } from "../ui/Menu";
import { cx, hintClass, iconButtonClass } from "../ui/styles";
import {
  createDocument,
  deleteDocument,
  discardDocumentUpload,
  prepareDocumentFromMedia,
  prepareDocumentUpload,
  replaceDocumentFile,
  updateDocument,
  type DocumentUploadTicket,
} from "./actions";
import { qrPng, qrSvg } from "./qr";
import {
  DOCUMENT_ACCEPT,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_SLUG_MAX,
  DOCUMENT_TITLE_MAX,
  DOCUMENT_TYPES,
  DOCUMENTS_PATH,
  documentMimeFromFile,
  documentUrl,
  formatDocumentSize,
  isValidDocumentSlug,
  slugifyDocument,
  type SiteDocument,
} from "./rules";

type Props = { documents: SiteDocument[]; origin: string };

const dateFormat = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const formatDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "–" : dateFormat.format(d);
};

/** Prüft die Datei im Browser vor dem Upload (der Server prüft danach noch einmal am Inhalt). */
function checkFile(file: File): string | null {
  if (!documentMimeFromFile(file)) return "Erlaubt sind PDF, JPG und PNG.";
  if (file.size <= 0) return "Die Datei ist leer.";
  if (file.size > DOCUMENT_MAX_BYTES) return `Die Datei ist zu groß (höchstens ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB).`;
  return null;
}

async function uploadFile(ticket: DocumentUploadTicket, file: File): Promise<string | null> {
  const supabase = createClient();
  const { error } = await supabase.storage.from(ticket.bucket).uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: ticket.mime });
  if (error) {
    console.error("[dokumente] Upload fehlgeschlagen", error);
    return "Der Upload ist fehlgeschlagen. Bitte prüfe die Verbindung und versuche es noch einmal.";
  }
  return null;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Link kopiert.");
  } catch {
    toast.error("Kopieren ging nicht. Markiere den Link und kopiere ihn von Hand.");
  }
}

/* ---------- Dialog ---------- */

function Dialog({ open, title, onClose, children, footer }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseRef.current();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[rgba(15,23,42,.4)] p-4 text-left font-[family-name:var(--font-admin,ui-sans-serif,system-ui,sans-serif)] text-[14px] text-[#0F172A] antialiased"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="max-h-[90vh] w-full max-w-[480px] overflow-y-auto rounded-xl bg-white p-6 shadow-[0_20px_50px_rgba(15,23,42,.15)]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-[16px] font-semibold">{title}</h2>
        <div className="mt-4 space-y-4">{children}</div>
        {footer && <div className="mt-6 flex flex-wrap justify-end gap-2">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ---------- Neues Dokument ---------- */

function NewDocumentForm({ origin, onDone, onCancel }: { origin: string; onDone: () => void; onCancel: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [media, setMedia] = useState<{ url: string; name: string } | null>(null);
  const [mediaOpen, setMediaOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [asDownload, setAsDownload] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ field?: string; text: string } | null>(null);

  const suggest = (text: string) => {
    if (!slugTouched) setSlug(slugifyDocument(text));
  };

  const titleFromName = (name: string) => {
    if (title) return;
    const base = name.replace(/\.[^.]*$/, "").replace(/[_-]+/g, " ").trim();
    setTitle(base);
    suggest(base);
  };

  const onFile = (f: File | null) => {
    setError(null);
    setFile(f);
    if (!f) return;
    setMedia(null);
    const problem = checkFile(f);
    if (problem) setError({ field: "file", text: problem });
    titleFromName(f.name);
  };

  const onMedia = (selected: string | string[]) => {
    const url = Array.isArray(selected) ? selected[0] : selected;
    setMediaOpen(false);
    if (!url) return;
    setError(null);
    const name = decodeURIComponent(url.split("?")[0].split("/").pop() ?? "Datei");
    if (!documentMimeFromFile({ name, type: "" })) return setError({ field: "file", text: "Aus der Mediathek gehen nur PDF, JPG und PNG." });
    setFile(null);
    if (fileInput.current) fileInput.current.value = "";
    setMedia({ url, name });
    titleFromName(name);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!file && !media) return setError({ field: "file", text: "Bitte wähle eine Datei." });
    const problem = file ? checkFile(file) : null;
    if (problem) return setError({ field: "file", text: problem });
    if (!title.trim()) return setError({ field: "title", text: "Bitte gib einen Titel ein." });
    if (!isValidDocumentSlug(slug)) {
      return setError({ field: "slug", text: "Nur Kleinbuchstaben, Ziffern und Bindestriche (ohne Umlaute, nicht am Anfang oder Ende)." });
    }

    setBusy("Wird vorbereitet …");
    try {
      let path: string;
      if (media) {
        setBusy("Wird aus der Mediathek übernommen …");
        const copied = await prepareDocumentFromMedia({ slug, mediaUrl: media.url });
        if (!copied.success) return setError({ field: copied.field, text: copied.error });
        path = copied.path;
      } else {
        const prepared = await prepareDocumentUpload({ slug, size: file!.size, mime: documentMimeFromFile(file!)! });
        if (!prepared.success) return setError({ field: prepared.field, text: prepared.error });
        setBusy("Wird hochgeladen …");
        const uploadError = await uploadFile(prepared.ticket, file!);
        if (uploadError) return setError({ field: "file", text: uploadError });
        path = prepared.ticket.path;
      }
      setBusy("Wird geprüft …");
      const created = await createDocument({ slug, title, path, asDownload, active: true });
      if (!created.success) {
        await discardDocumentUpload(path);
        return setError({ field: created.field, text: created.error });
      }
      toast.success("Dokument ist online.");
      onDone();
    } catch (err) {
      console.error(err);
      setError({ text: "Etwas ist schiefgelaufen. Bitte versuche es noch einmal." });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <form onSubmit={submit} className="space-y-5" noValidate>
        <Field as="div" label="Datei" hint={`PDF, JPG oder PNG, höchstens ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB. Hochladen oder aus der Mediathek wählen.`} error={error?.field === "file" ? error.text : undefined}>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => fileInput.current?.click()} disabled={!!busy}>
              <Upload size={14} /> Datei hochladen
            </Button>
            <Button size="sm" onClick={() => setMediaOpen(true)} disabled={!!busy}>
              <FolderOpen size={14} /> Aus der Mediathek
            </Button>
            {(file || media) && (
              <span className="inline-flex min-w-0 items-center gap-1 text-[13px] text-[#334155]">
                <span className="truncate">{file ? file.name : media!.name}</span>
                {media && <span className="shrink-0 text-[#94A3B8]">(Mediathek)</span>}
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 text-[#94A3B8] hover:text-[#0F172A]"
                  aria-label="Auswahl entfernen"
                  disabled={!!busy}
                  onClick={() => {
                    setFile(null);
                    setMedia(null);
                    if (fileInput.current) fileInput.current.value = "";
                  }}
                >
                  <X size={14} />
                </button>
              </span>
            )}
          </div>
          <input
            ref={fileInput}
            type="file"
            accept={DOCUMENT_ACCEPT}
            onChange={(e) => onFile(e.target.files?.[0] ?? null)}
            disabled={!!busy}
            aria-label="Datei hochladen"
            className="hidden"
          />
        </Field>
        <MediaLibraryModal isOpen={mediaOpen} onClose={() => setMediaOpen(false)} onSelect={onMedia} />
        <Field label="Titel" hint="Nur für dich im Admin, z. B. „Infoflyer Windpark 2027“." error={error?.field === "title" ? error.text : undefined}>
          <Input
            value={title}
            maxLength={DOCUMENT_TITLE_MAX}
            onChange={(e) => {
              setTitle(e.target.value);
              suggest(e.target.value);
            }}
            disabled={!!busy}
            aria-invalid={error?.field === "title"}
          />
        </Field>
        <Field
          label="Kurzname (Link)"
          hint={
            <>
              Der Link lautet <span className="break-all font-medium text-[#0F172A]">{documentUrl(origin, slug || "kurzname")}</span>. Er lässt sich später nicht ändern, damit gedruckte Links und QR-Codes stimmen.
            </>
          }
          error={error?.field === "slug" ? error.text : undefined}
        >
          <Input
            value={slug}
            maxLength={DOCUMENT_SLUG_MAX}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"));
            }}
            onBlur={() => setSlug((s) => slugifyDocument(s))}
            disabled={!!busy}
            aria-invalid={error?.field === "slug"}
            autoCapitalize="none"
            spellCheck={false}
          />
        </Field>
        <SwitchRow
          label="Zum Herunterladen anbieten"
          hint="Aus: Das Dokument öffnet sich im Browser. An: Es wird als Datei gespeichert."
          checked={asDownload}
          onChange={(e) => setAsDownload(e.target.checked)}
          disabled={!!busy}
        />
        {error && !error.field && <p className="text-[13px] text-[#B91C1C]" role="alert">{error.text}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onCancel} disabled={!!busy}>Abbrechen</Button>
          <Button type="submit" variant="primary" disabled={!!busy}>{busy ?? "Hochladen und veröffentlichen"}</Button>
        </div>
      </form>
    </Card>
  );
}

/* ---------- QR-Code ---------- */

function QrDialog({ doc, url, onClose }: { doc: SiteDocument | null; url: string; onClose: () => void }) {
  const svg = useMemo(() => (doc ? qrSvg(url) : ""), [doc, url]);
  if (!doc) return null;
  const saveSvg = () => download(new Blob([svg], { type: "image/svg+xml" }), `qr-${doc.slug}.svg`);
  const savePng = async () => {
    try {
      download(await qrPng(url, 1200), `qr-${doc.slug}.png`);
    } catch {
      toast.error("Das PNG konnte nicht erstellt werden. Nimm bitte die SVG-Datei.");
    }
  };
  return (
    <Dialog
      open
      title={`QR-Code: ${doc.title}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Schließen</Button>
          <Button onClick={savePng}><Download size={16} /> PNG</Button>
          <Button variant="primary" onClick={saveSvg}><Download size={16} /> SVG für den Druck</Button>
        </>
      }
    >
      {/* SVG kommt aus qrSvg (nur Rechtecke, keine Fremddaten), als Bild eingebunden */}
      <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={`QR-Code für ${url}`} className="mx-auto h-56 w-56" />
      <p className="break-all text-center text-[13px] text-[#334155]">{url}</p>
      <p className={hintClass}>
        Der Code führt immer auf diesen Link. Tauschst du die Datei aus, musst du den QR-Code nicht neu drucken. Teste ihn vor dem Druck einmal mit dem Handy.
        {!doc.active && " Das Dokument ist gerade offline: Wer den Code scannt, sieht „nicht verfügbar“."}
      </p>
    </Dialog>
  );
}

/* ---------- Bearbeiten ---------- */

function EditDialog({ doc, onClose, onSaved }: { doc: SiteDocument | null; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState("");
  const [asDownload, setAsDownload] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (doc) {
      setTitle(doc.title);
      setAsDownload(doc.as_download);
      setError(null);
    }
  }, [doc]);
  if (!doc) return null;
  const save = async () => {
    setPending(true);
    const res = await updateDocument({ documentId: doc.id, title, asDownload });
    setPending(false);
    if (!res.success) return setError(res.error);
    toast.success("Gespeichert.");
    onSaved();
  };
  return (
    <Dialog
      open
      title="Dokument bearbeiten"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={pending}>Abbrechen</Button>
          <Button variant="primary" onClick={save} disabled={pending}>{pending ? "Bitte warten …" : "Speichern"}</Button>
        </>
      }
    >
      <Field label="Titel" error={error ?? undefined}>
        <Input value={title} maxLength={DOCUMENT_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <p className={hintClass}>
        Kurzname: <span className="font-medium text-[#0F172A]">{doc.slug}</span> (fest, damit gedruckte Links stimmen)
      </p>
      <SwitchRow
        label="Zum Herunterladen anbieten"
        hint="Aus: Das Dokument öffnet sich im Browser. An: Es wird als Datei gespeichert."
        checked={asDownload}
        onChange={(e) => setAsDownload(e.target.checked)}
      />
    </Dialog>
  );
}

/* ---------- Liste ---------- */

export default function DocumentsManager({ documents, origin }: Props) {
  const router = useRouter();
  const [adding, setAdding] = useState(documents.length === 0);
  const [query, setQuery] = useState("");
  const [qrDoc, setQrDoc] = useState<SiteDocument | null>(null);
  const [editDoc, setEditDoc] = useState<SiteDocument | null>(null);
  const [deleteDoc, setDeleteDoc] = useState<SiteDocument | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<SiteDocument | null>(null);
  const [mediaReplace, setMediaReplace] = useState<SiteDocument | null>(null);

  const refresh = () => router.refresh();

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter((d) => d.title.toLowerCase().includes(q) || d.slug.includes(q));
  }, [documents, query]);

  const toggleActive = async (doc: SiteDocument, active: boolean) => {
    setPendingId(doc.id);
    const res = await updateDocument({ documentId: doc.id, active });
    setPendingId(null);
    if (!res.success) return void toast.error(res.error);
    toast.success(active ? "Dokument ist online." : "Dokument ist offline. Der Link zeigt jetzt „nicht verfügbar“.");
    refresh();
  };

  const startReplace = (doc: SiteDocument) => {
    replaceTarget.current = doc;
    replaceInput.current?.click();
  };

  const onReplaceFile = async (file: File | null) => {
    const doc = replaceTarget.current;
    if (replaceInput.current) replaceInput.current.value = "";
    if (!file || !doc) return;
    const problem = checkFile(file);
    if (problem) return void toast.error(problem);
    setPendingId(doc.id);
    try {
      const prepared = await prepareDocumentUpload({ documentId: doc.id, size: file.size, mime: documentMimeFromFile(file)! });
      if (!prepared.success) return void toast.error(prepared.error);
      const uploadError = await uploadFile(prepared.ticket, file);
      if (uploadError) return void toast.error(uploadError);
      const res = await replaceDocumentFile({ documentId: doc.id, path: prepared.ticket.path });
      if (!res.success) {
        await discardDocumentUpload(prepared.ticket.path);
        return void toast.error(res.error);
      }
      toast.success("Datei ausgetauscht. Der Link bleibt gleich, nach spätestens einer Minute ist überall die neue Datei zu sehen.");
      refresh();
    } catch (err) {
      console.error(err);
      toast.error("Etwas ist schiefgelaufen. Bitte versuche es noch einmal.");
    } finally {
      setPendingId(null);
    }
  };

  const onReplaceMedia = async (selected: string | string[]) => {
    const doc = mediaReplace;
    setMediaReplace(null);
    const url = Array.isArray(selected) ? selected[0] : selected;
    if (!doc || !url) return;
    setPendingId(doc.id);
    try {
      const copied = await prepareDocumentFromMedia({ documentId: doc.id, mediaUrl: url });
      if (!copied.success) return void toast.error(copied.error);
      const res = await replaceDocumentFile({ documentId: doc.id, path: copied.path });
      if (!res.success) {
        await discardDocumentUpload(copied.path);
        return void toast.error(res.error);
      }
      toast.success("Datei ausgetauscht. Der Link bleibt gleich, nach spätestens einer Minute ist überall die neue Datei zu sehen.");
      refresh();
    } catch (err) {
      console.error(err);
      toast.error("Etwas ist schiefgelaufen. Bitte versuche es noch einmal.");
    } finally {
      setPendingId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteDoc) return;
    setPendingId(deleteDoc.id);
    const res = await deleteDocument(deleteDoc.id);
    setPendingId(null);
    if (!res.success) return void toast.error(res.error);
    toast.success("Dokument gelöscht.");
    setDeleteDoc(null);
    refresh();
  };

  return (
    <div className="space-y-4">
      <input ref={replaceInput} type="file" accept={DOCUMENT_ACCEPT} className="hidden" onChange={(e) => onReplaceFile(e.target.files?.[0] ?? null)} />

      {adding ? (
        <NewDocumentForm
          origin={origin}
          onCancel={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            refresh();
          }}
        />
      ) : null}

      <TableCard
        toolbar={
          <>
            <SearchInput placeholder="Dokumente durchsuchen" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Dokumente durchsuchen" />
            <span className="flex-1" />
            {!adding && (
              <Button variant="primary" onClick={() => setAdding(true)}>
                <Plus size={16} /> Dokument hinzufügen
              </Button>
            )}
          </>
        }
      >
        {documents.length === 0 ? (
          <EmptyState
            icon={<FileText size={20} />}
            title="Noch keine Dokumente"
            description={`Lade z. B. einen Flyer hoch. Er ist dann unter ${origin}${DOCUMENTS_PATH}/… erreichbar.`}
          />
        ) : visible.length === 0 ? (
          <EmptyState title="Nichts gefunden" description="Kein Dokument passt zur Suche." />
        ) : (
          <ul className="divide-y divide-[#F1F5F9]">
            {visible.map((doc) => {
              const url = documentUrl(origin, doc.slug);
              const busy = pendingId === doc.id;
              const Icon = doc.mime_type === "application/pdf" ? FileText : ImageIcon;
              return (
                <li key={doc.id} className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3", busy && "opacity-60")}>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#F1F5F9] text-[#64748B]" aria-hidden="true">
                    <Icon size={18} />
                  </span>
                  <div className="min-w-0 flex-1 basis-[240px]">
                    <p className="truncate font-medium">{doc.title}</p>
                    {/* Öffnen auf der Adresse, unter der der Admin läuft (Vorschau testbar); Kopieren und QR-Code nutzen die Live-Adresse */}
                    <a href={`${DOCUMENTS_PATH}/${doc.slug}`} title="Auf dieser Seite öffnen" target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 text-[13px] text-[#64748B] hover:text-[#0F172A] hover:underline">
                      <span className="truncate">{url.replace(/^https?:\/\//, "")}</span>
                      <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
                    </a>
                    <p className="text-[12.5px] text-[#94A3B8]">
                      {DOCUMENT_TYPES[doc.mime_type].label} · {formatDocumentSize(doc.size)} · Datei vom {formatDate(doc.file_updated_at)}
                      {doc.as_download && " · zum Herunterladen"}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {doc.active ? <Badge tone="green" dot>Online</Badge> : <Badge dot>Offline</Badge>}
                    <Switch
                      checked={doc.active}
                      disabled={busy}
                      onChange={(e) => toggleActive(doc, e.target.checked)}
                      aria-label={doc.active ? `${doc.title} offline nehmen` : `${doc.title} online stellen`}
                    />
                    <button type="button" className={iconButtonClass} onClick={() => copyText(url)} aria-label="Link kopieren" title="Link kopieren">
                      <Copy size={16} />
                    </button>
                    <button type="button" className={iconButtonClass} onClick={() => setQrDoc(doc)} aria-label="QR-Code" title="QR-Code">
                      <QrCode size={16} />
                    </button>
                    <Menu
                      label={`Aktionen für ${doc.title}`}
                      align="end"
                      width={250}
                      triggerClassName={iconButtonClass}
                      trigger={() => <MoreHorizontal size={16} />}
                      items={[
                        { label: <span className="inline-flex items-center gap-2"><Upload size={14} /> Datei austauschen</span>, onSelect: () => startReplace(doc), disabled: busy },
                        { label: <span className="inline-flex items-center gap-2"><FolderOpen size={14} /> Aus der Mediathek austauschen</span>, onSelect: () => setMediaReplace(doc), disabled: busy },
                        { label: "Bearbeiten", onSelect: () => setEditDoc(doc) },
                        { label: "Löschen", onSelect: () => setDeleteDoc(doc), danger: true },
                      ]}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </TableCard>

      <MediaLibraryModal isOpen={!!mediaReplace} onClose={() => setMediaReplace(null)} onSelect={onReplaceMedia} />
      <QrDialog doc={qrDoc} url={qrDoc ? documentUrl(origin, qrDoc.slug) : ""} onClose={() => setQrDoc(null)} />
      <EditDialog
        doc={editDoc}
        onClose={() => setEditDoc(null)}
        onSaved={() => {
          setEditDoc(null);
          refresh();
        }}
      />
      <ConfirmDialog
        open={!!deleteDoc}
        title="Dokument löschen?"
        pending={!!deleteDoc && pendingId === deleteDoc.id}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteDoc(null)}
      >
        „{deleteDoc?.title}“ wird gelöscht. Der Link {deleteDoc ? documentUrl(origin, deleteDoc.slug) : ""} und QR-Codes dazu führen danach ins Leere. Willst du es nur vorübergehend verbergen, nimm es stattdessen offline.
      </ConfirmDialog>
    </div>
  );
}
