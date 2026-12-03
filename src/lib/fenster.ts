// Mehrere Fenster in der Desktop-App (z. B. auf zwei Bildschirmen): alle Fenster laufen im selben Programm
// und teilen sich die entsperrte Datenbank. Die Fenster sprechen über Tauri-Ereignisse miteinander:
// - neoss-daten:  ein Fenster hat etwas gespeichert, die anderen laden ihre Seite neu
// - neoss-sperre: ein Fenster wurde gesperrt (von Hand oder automatisch), alle anderen sperren mit
// - neoss-aktiv:  im Fenster wird gearbeitet, die automatische Sperre der anderen Fenster läuft neu an
import { getCurrentWindow } from '@tauri-apps/api/window';

const istTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const FENSTER_DATEN = 'neoss-fremde-daten';   // Fenster-Ereignis (im eigenen Fenster): anderes Fenster hat gespeichert
export const FENSTER_SPERRE = 'neoss-fremde-sperre'; // anderes Fenster wurde gesperrt
export const FENSTER_AKTIV = 'neoss-fremd-aktiv';    // im anderen Fenster wird gearbeitet

export const fenster = {
  aktiv: istTauri,
  /** Name dieses Fensters; das erste Fenster heißt „main“ */
  label(): string {
    if (!istTauri) return 'main';
    try { return getCurrentWindow().label || 'main'; } catch { return 'main'; }
  },
  /** Nur das erste Fenster erledigt Hintergrundarbeit (Bankabruf, Sicherung, wiederkehrende Rechnungen, Kalender) */
  istHaupt(): boolean { return fenster.label() === 'main'; },
  /** Neues Fenster mit derselben Seite (oder einer anderen) öffnen */
  async neu(hash = location.hash || '#/') {
    if (!istTauri) { window.open(location.pathname + hash, '_blank', 'width=1280,height=800'); return; }
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const w = new WebviewWindow(`neoss-${Date.now()}`, {
      url: `index.html${hash}`, title: 'NEOSS Verwaltung', width: 1280, height: 800, minWidth: 1000, minHeight: 640, resizable: true, dragDropEnabled: false,
    });
    await new Promise<void>((ok, fehler) => { w.once('tauri://created', () => ok()); w.once('tauri://error', (e) => fehler(new Error(String((e as any)?.payload ?? e)))); });
  },
  /** An alle anderen Fenster melden */
  async melden(art: 'daten' | 'sperre' | 'aktiv') {
    if (!istTauri) return;
    try { const { emit } = await import('@tauri-apps/api/event'); await emit(`neoss-${art}`, { von: fenster.label() }); } catch { /* nur ein Fenster */ }
  },
};

// Speichern melden, aber höchstens alle 400 ms (beim Buchen laufen oft mehrere Schreibvorgänge hintereinander)
let datenTimer = 0;
export function datenGeaendert() {
  if (!istTauri || datenTimer) return;
  datenTimer = window.setTimeout(() => { datenTimer = 0; fenster.melden('daten'); }, 400);
}
let aktivZuletzt = 0;
export function aktivMelden() {
  const jetzt = Date.now();
  if (!istTauri || jetzt - aktivZuletzt < 30000) return;
  aktivZuletzt = jetzt; fenster.melden('aktiv');
}

// Ereignisse der anderen Fenster empfangen und als Fenster-Ereignis weitergeben
if (istTauri) {
  import('@tauri-apps/api/event').then(({ listen }) => {
    const ich = fenster.label();
    const weiter = (art: string, ziel: string) => listen<{ von: string }>(`neoss-${art}`, (e) => { if (e.payload?.von !== ich) window.dispatchEvent(new Event(ziel)); });
    weiter('daten', FENSTER_DATEN); weiter('sperre', FENSTER_SPERRE); weiter('aktiv', FENSTER_AKTIV);
  }).catch(() => {});
}
