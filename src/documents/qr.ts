// QR-Codes für Dokument-Links (ab v0.20.0). Läuft im Browser und auf dem Server, ohne Netz:
// Der Link wird nirgends hingeschickt. Fehlerkorrektur „M“ (15 %), Ruhezone 4 Module wie in der Norm vorgesehen.

import qrcode from "qrcode-generator";

const QUIET_ZONE = 4;

export interface QrMatrix {
  size: number;
  dark: (row: number, col: number) => boolean;
}

export function qrMatrix(text: string): QrMatrix {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  return { size: n, dark: (r, c) => qr.isDark(r, c) };
}

/** Vektorgrafik (für den Druck), schwarz auf weiß, skaliert ohne Qualitätsverlust. */
export function qrSvg(text: string): string {
  const m = qrMatrix(text);
  const total = m.size + QUIET_ZONE * 2;
  let d = "";
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (m.dark(r, c)) d += `M${c + QUIET_ZONE} ${r + QUIET_ZONE}h1v1h-1z`;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total * 10}" height="${total * 10}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`
  );
}

/** Rastergrafik als PNG (nur im Browser), mindestens `minPixels` breit, ganzzahlig je Modul für scharfe Kanten. */
export async function qrPng(text: string, minPixels = 1024): Promise<Blob> {
  const m = qrMatrix(text);
  const total = m.size + QUIET_ZONE * 2;
  const scale = Math.max(1, Math.ceil(minPixels / total));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = total * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas nicht verfügbar");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (m.dark(r, c)) ctx.fillRect((c + QUIET_ZONE) * scale, (r + QUIET_ZONE) * scale, scale, scale);
    }
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG fehlgeschlagen"))), "image/png"));
}
