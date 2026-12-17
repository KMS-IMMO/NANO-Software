// Text zur Vollmacht in der Einladung zur Eigentümerversammlung (Wunsch 16.12.2026):
// Standard unter Einstellungen → Versammlungs-Vorlagen, je Versammlung zusätzlich änderbar.
// Beides liegt in der Tabelle „einstellungen“ (ohne neue Spalte), je Versammlung unter „vollmacht_text:<id>“.
import { db } from '../db';

export const VOLLMACHT_TEXT_AB_WERK = 'Sollten Sie nicht teilnehmen können, können Sie sich durch eine Person Ihres Vertrauens vertreten lassen. Dafür liegt dieser Einladung ein vorausgefülltes Vollmachtsformular bei (§ 25 Abs. 3 WEG: Textform genügt).';

const STANDARD = 'vollmacht_text';
const jeVersammlung = (id: number) => `vollmacht_text:${id}`;

async function lesen(k: string): Promise<string | undefined> {
  const w = (await db.select('SELECT wert FROM einstellungen WHERE schluessel = $1', [k]))[0]?.wert;
  return w == null || String(w).trim() === '' ? undefined : String(w);
}
async function schreiben(k: string, wert: string) {
  if (!wert.trim()) { await db.execute('DELETE FROM einstellungen WHERE schluessel = $1', [k]); return; }
  await db.execute('INSERT INTO einstellungen (schluessel, wert) VALUES ($1, $2) ON CONFLICT (schluessel) DO UPDATE SET wert = excluded.wert', [k, wert]);
}

/** Standard für alle Einladungen (leer = Text ab Werk) */
export async function vollmachtTextStandard() { return (await lesen(STANDARD)) ?? VOLLMACHT_TEXT_AB_WERK; }
export const vollmachtTextStandardSpeichern = (t: string) => schreiben(STANDARD, t.trim() === VOLLMACHT_TEXT_AB_WERK ? '' : t);

/** Eigener Text dieser Versammlung, sonst undefined */
export const vollmachtTextEigen = (id: number) => lesen(jeVersammlung(id));
/** Text, der in der Einladung dieser Versammlung steht */
export async function vollmachtTextFuer(id?: number) { return (id ? await vollmachtTextEigen(id) : undefined) ?? vollmachtTextStandard(); }
/** Eigenen Text der Versammlung speichern; gleicher Text wie der Standard oder leer = wieder der Standard */
export async function vollmachtTextSpeichern(id: number, t: string) {
  await schreiben(jeVersammlung(id), t.trim() === (await vollmachtTextStandard()).trim() ? '' : t);
}
