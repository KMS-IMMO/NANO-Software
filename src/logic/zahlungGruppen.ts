// Eine Überweisung, die auf mehrere offene Posten verrechnet wurde (z. B. 250 € Januar + 100 € Februar), steht intern
// als mehrere Buchungen (je Posten eine). In Listen und PDFs zeigen wir sie als eine Zahlung mit dem kompletten Betrag;
// die Verrechnung auf die Posten bleibt darunter sichtbar.

type Teil = { [k: string]: any; id?: any; bankumsatz_id?: any; aufteilung?: any; text?: any; betrag?: any };

/** Schlüssel der Zahlung: alle Buchungen aus demselben Kontoumsatz gehören zu einer Überweisung (auch ein Teil, dessen
 *  Posten später gelöscht wurde, oder eine Überzahlung). Splittbuchungen (Aufteilung) zeigen ihre Teile selbst. */
export function zahlungSchluessel(b: Teil): string | null {
  return b.bankumsatz_id != null && !b.aufteilung ? `u${b.bankumsatz_id}` : null;
}

/** Fasst Teilbuchungen derselben Zahlung zusammen. Reihenfolge: wie die erste Buchung jeder Zahlung. */
export function zahlungenBuendeln<T extends Teil>(rows: T[], zusatz: (b: T) => string = () => ''): T[][] {
  const out: T[][] = [];
  const offen = new Map<string, T[]>();
  for (const r of rows) {
    const k = zahlungSchluessel(r);
    if (!k) { out.push([r]); continue; }
    const key = k + '|' + zusatz(r);
    const g = offen.get(key);
    if (g) g.push(r); else { const n = [r]; offen.set(key, n); out.push(n); }
  }
  return out;
}

const MUSTER = /^(.+?) (\d{4})-(\d{2}): (.*)$/;
const monatKurz = (j: string, m: string) => `${m}/${j}`;

/** Buchungstext der ganzen Zahlung, z. B. „Hausgeld 01/2025 + 02/2025: Monika Lutschak“ */
export function zahlungText(teile: Teil[]): string {
  const texte = teile.map((t) => String(t.text ?? ''));
  if (teile.length === 1) return texte[0];
  const m = texte.map((t) => MUSTER.exec(t));
  if (m.every(Boolean)) {
    const namen = [...new Set(m.map((x) => x![4]))];
    const arten = [...new Set(m.map((x) => x![1]))];
    const monate = [...new Set(m.map((x) => monatKurz(x![2], x![3])))];
    if (namen.length === 1) {
      const posten = arten.length === 1 ? `${arten[0]} ${monate.join(' + ')}` : [...new Set(m.map((x) => `${x![1]} ${monatKurz(x![2], x![3])}`))].join(' + ');
      return `${posten}: ${namen[0]}`;
    }
  }
  return [...new Set(texte.filter(Boolean))].join(' + ');
}

/** Wie die Zahlung verrechnet wurde, z. B. „verrechnet: 01/2025 250,00 € · 02/2025 100,00 €“ */
export function zahlungVerrechnung(teile: Teil[], eur: (n: number) => string): string {
  if (teile.length < 2) return '';
  const arten = new Set(teile.map((t) => MUSTER.exec(String(t.text ?? ''))?.[1] ?? ''));
  return 'verrechnet: ' + teile.map((t) => {
    const x = MUSTER.exec(String(t.text ?? ''));
    const was = x ? (arten.size > 1 ? `${x[1]} ${monatKurz(x[2], x[3])}` : monatKurz(x[2], x[3])) : String(t.text ?? '');
    return `${was} ${eur(Math.abs(Number(t.betrag)))}`;
  }).join(' · ');
}

export const summeTeile = (teile: Teil[]) => Math.round(teile.reduce((a, t) => a + Number(t.betrag), 0) * 100) / 100;
