// Eigene Ordner in der Dokumentenablage: anlegen, umbenennen, löschen und Dokumente verschieben.
// Ordner aus der Vorlage lassen sich je Objekt/Einheit/Person ausblenden (Zeile mit ausgeblendet = 1),
// eigene Ordner stehen als Zeile mit ausgeblendet = 0 in dokument_ordner. Die Ordner auf dem Rechner werden mitgeführt.
import { db, mehrplatz, type Row } from '../db';
import { ablagePfad, aufloesen, sicher } from '../lib/dateien';

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export type OrdnerBezug = 'Objekt' | 'Einheit' | 'Mietvertrag' | 'Person' | 'Firma';

/** Teile eines Ordnerpfads „a/b/c“ */
export const teile = (p: string) => String(p || '').split('/').map((x) => x.trim()).filter(Boolean);
/** liegt p in oder unter ordner? */
export const unter = (p: string, ordner: string) => p === ordner || p.startsWith(ordner + '/');

/** Ordnername prüfen und bereinigen; Fehlertext oder null */
export function nameFehler(name: string): string | null {
  const n = sicher(name);
  if (!n) return 'Bitte einen Namen eingeben.';
  if (n === '.' || n === '..') return 'Dieser Name ist nicht erlaubt.';
  return null;
}

/** Eigene und ausgeblendete Ordner eines Bezugs */
export async function ordnerLaden(bezug: OrdnerBezug, id: number) {
  const r = await db.select('SELECT pfad, ausgeblendet FROM dokument_ordner WHERE bezug = $1 AND bezug_id = $2', [bezug, id]);
  return { eigene: r.filter((x) => !Number(x.ausgeblendet)).map((x) => String(x.pfad)), aus: r.filter((x) => Number(x.ausgeblendet)).map((x) => String(x.pfad)) };
}

/**
 * Sichtbare Ordner: Vorlage + eigene + Ordner mit Dateien, ohne ausgeblendete (samt Unterordnern).
 * Ordner mit Dateien bleiben immer sichtbar.
 */
export function sichtbareOrdner(vorlage: string[], eigene: string[], aus: string[], mitDateien: string[]): string[] {
  const versteckt = (p: string) => aus.some((a) => unter(p, a));
  const l = [...vorlage.filter((p) => !versteckt(p)), ...eigene.filter((p) => !versteckt(p)), ...mitDateien];
  return [...new Set(l.map((p) => teile(p).join('/')))];
}

async function setzen(bezug: OrdnerBezug, id: number, pfad: string, ausgeblendet: 0 | 1) {
  await db.execute('DELETE FROM dokument_ordner WHERE bezug = $1 AND bezug_id = $2 AND pfad = $3', [bezug, id, pfad]);
  await db.execute('INSERT INTO dokument_ordner (bezug, bezug_id, pfad, ausgeblendet) VALUES ($1, $2, $3, $4)', [bezug, id, pfad, ausgeblendet]);
}

async function verzeichnis(basis: string[], ordner: string): Promise<string> {
  const { join } = await import('@tauri-apps/api/path');
  return join(await ablagePfad(), ...basis.map(sicher), ...teile(ordner).map(sicher));
}

/** Neuen Ordner unter eltern anlegen. Gibt den neuen Pfad zurück. */
export async function ordnerNeu(bezug: OrdnerBezug, id: number, basis: string[], eltern: string, name: string): Promise<string> {
  const pfad = [...teile(eltern), sicher(name)].join('/');
  await setzen(bezug, id, pfad, 0);
  if (isTauri) {
    try { const { mkdir } = await import('@tauri-apps/plugin-fs'); await mkdir(await verzeichnis(basis, pfad), { recursive: true }); } catch { /* Ordner in der Liste reicht */ }
  }
  return pfad;
}

/** Freier Dateiname im Zielordner: „Name.pdf“, sonst „Name (2).pdf“ … */
async function freierName(dir: string, name: string): Promise<string> {
  const { join } = await import('@tauri-apps/api/path');
  const { exists } = await import('@tauri-apps/plugin-fs');
  const m = name.match(/^(.*?)(\.[^.]*)?$/)!;
  for (let i = 1; i < 1000; i++) {
    const n = i === 1 ? name : `${m[1]} (${i})${m[2] ?? ''}`;
    if (!(await exists(await join(dir, n)).catch(() => false))) return n;
  }
  return name;
}

/** Dokument in einen anderen Ordner verschieben (Liste und Datei auf dem Rechner). Meldung bei Problemen, sonst null. */
export async function dokumentVerschieben(d: Row, basis: string[], ziel: string): Promise<string | null> {
  const zielPfad = teile(ziel).join('/');
  if ((d.ordner || '') === zielPfad) return null;
  let neuerPfad = String(d.pfad), name = String(d.dateiname), hinweis: string | null = null;
  if (isTauri) {
    try {
      const { join } = await import('@tauri-apps/api/path');
      const { mkdir, rename, exists } = await import('@tauri-apps/plugin-fs');
      const alt = await aufloesen(String(d.pfad));
      if (await exists(alt).catch(() => false)) {
        const dir = await verzeichnis(basis, zielPfad);
        await mkdir(dir, { recursive: true });
        name = await freierName(dir, name);
        const neu = await join(dir, name);
        await rename(alt, neu);
        neuerPfad = mehrplatz.aktiv ? 'ablage:' + [...basis.map(sicher), ...teile(zielPfad).map(sicher), name].join('/') : neu;
      } else hinweis = `„${d.dateiname}“ wurde auf dem Rechner nicht gefunden, nur in der Liste verschoben.`;
    } catch (e) {
      return `„${d.dateiname}“ konnte nicht verschoben werden: ${(e as Error)?.message ?? e}`;
    }
  }
  await db.execute('UPDATE dokumente SET ordner = $1, pfad = $2, dateiname = $3 WHERE id = $4', [zielPfad, neuerPfad, name, d.id]);
  return hinweis;
}

/**
 * Ordner umbenennen (mit allen Unterordnern und Dateien).
 * alle: alle derzeit bekannten Ordner, docs: Dokumente dieses Bezugs. Gibt Hinweise zurück (leer = alles gut).
 */
export async function ordnerUmbenennen(bezug: OrdnerBezug, id: number, basis: string[], alt: string, neuerName: string, alle: string[], docs: Row[]): Promise<string[]> {
  const neu = [...teile(alt).slice(0, -1), sicher(neuerName)].join('/');
  if (neu === alt) return [];
  const map = (p: string) => neu + p.slice(alt.length);
  // Ordnerliste: alte Pfade ausblenden, neue als eigene anlegen
  for (const p of alle.filter((x) => unter(x, alt))) { await setzen(bezug, id, p, 1); await setzen(bezug, id, map(p), 0); }
  await setzen(bezug, id, neu, 0);
  const betroffen = docs.filter((d) => d.bezug === bezug && Number(d.bezug_id) === id && unter(String(d.ordner || ''), alt));
  const hinweise: string[] = [];
  // Auf dem Rechner zuerst den ganzen Ordner umbenennen; klappt das nicht, Datei für Datei verschieben
  let ganz = false;
  if (isTauri) {
    try {
      const { rename, exists, mkdir } = await import('@tauri-apps/plugin-fs');
      const von = await verzeichnis(basis, alt), nach = await verzeichnis(basis, neu);
      if (await exists(von).catch(() => false) && !(await exists(nach).catch(() => false))) {
        await mkdir(await verzeichnis(basis, teile(neu).slice(0, -1).join('/')), { recursive: true });
        await rename(von, nach); ganz = true;
        const vonRel = [...basis.map(sicher), ...teile(alt).map(sicher)].join('/'), nachRel = [...basis.map(sicher), ...teile(neu).map(sicher)].join('/');
        for (const d of betroffen) {
          const p = String(d.pfad);
          const np = p.startsWith('ablage:' + vonRel + '/') ? 'ablage:' + nachRel + p.slice(7 + vonRel.length)
            : p.startsWith(von) ? nach + p.slice(von.length) : p;
          await db.execute('UPDATE dokumente SET ordner = $1, pfad = $2 WHERE id = $3', [map(String(d.ordner || '')), np, d.id]);
        }
      } else await mkdir(nach, { recursive: true }).catch(() => {});
    } catch { ganz = false; }
  }
  if (!ganz) for (const d of betroffen) { const h = await dokumentVerschieben(d, basis, map(String(d.ordner || ''))); if (h) hinweise.push(h); }
  return hinweise;
}

/** Ordner löschen (nur wenn keine Dateien darin liegen). Der Ordner auf dem Rechner bleibt stehen. */
export async function ordnerLoeschen(bezug: OrdnerBezug, id: number, pfad: string, alle: string[]) {
  for (const p of alle.filter((x) => unter(x, pfad))) await setzen(bezug, id, p, 1);
}
