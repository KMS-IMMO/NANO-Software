// Auswahl „Eigentümer / Mieter …“ beim Buchen eines Zahlungseingangs: eine Zeile je Einheit und Person (Einheit · Etage · Name · Offen),
// damit Eigentümer oder Mieter mehrerer Einheiten klar auf die jeweilige Einheit gebucht werden. Suche, Reiter Eigentümer/Mieter/Alle,
// Vorschlag aus dem Verwendungszweck (auch abgekürzt, z. B. „3 OG. re“), Bedienung mit ↑ ↓ Enter Esc.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search, Sparkles } from 'lucide-react';
import { db, type Row } from '../db';
import { personLabel } from '../db/labels';
import { OP_SQL } from '../logic/soll';
import { einheitAusText } from '../logic/bank';
import { eur } from './EntityTable';

export type ZahlerZeile = {
  key: string; personId: number; einheitId: number | null; gruppe: string; aktiv: boolean; name: string; iban: string;
  einheit: string; etage: string; seite: string; nummer: string; offen: number; offenMonat: string; anzahl: number;
};

const norm = (s: string) => (s ?? '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, ' ').trim();
const MONATE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const monatKurz = (m: string) => /^\d{4}-\d{2}/.test(m) ? `${MONATE[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : '';

/** „2. OG links“ → Etage „2. OG“, Seite „links“. Mit eigener Lage (Stammdaten) gilt diese. */
const ETAGE = /^(.*?(?:\d+\s*\.?\s*(?:OG|UG|Obergeschoss|Etage|Stock)|\bEG|\bDG|\bUG|\bKG|\bSG|Erdgeschoss|Dachgeschoss|Souterrain|Hochparterre|Keller|Anbau))\b\.?\s*(.*)$/i;
export function etageTeilen(nummer: string, lage: string | null | undefined): { etage: string; seite: string } {
  const quelle = (lage || nummer || '').trim();
  const m = quelle.match(ETAGE);
  return m ? { etage: m[1].trim(), seite: m[2].trim() } : { etage: lage ? quelle : '–', seite: '' };
}
/** Spalte „Einheit“: die Nummer aus den Stammdaten; ist die Nummer selbst nur eine Lage („2. OG links“), die laufende Nummer „WE 4“ */
const einheitKurz = (nummer: string, lfd: number | null) => (ETAGE.test(nummer) && lfd ? `WE ${lfd}` : nummer || (lfd ? `WE ${lfd}` : '–'));

/** Eigentümer und Mieter je Einheit für das Bankkonto (kurz zwischengespeichert). Ohne Liegenschaft: alle Personen ohne Einheit. */
const cache = new Map<number, { zeit: number; p: Promise<{ weg: boolean; l: ZahlerZeile[] }> }>();
export function zahlerFuerKonto(bankkontoId: number) {
  const c = cache.get(bankkontoId);
  if (c && Date.now() - c.zeit < 15000) return c.p;
  const p = (async () => {
    const o = (await db.select('SELECT o.id, o.verwaltungsart FROM bankkonten b JOIN objekte o ON o.id = b.objekt_id WHERE b.id = $1', [bankkontoId]))[0];
    if (!o) {
      const l = await db.select(`SELECT p.id, ${personLabel('p')} AS name, p.iban, p.rolle FROM personen p ORDER BY name`);
      return { weg: false, l: l.map((r): ZahlerZeile => ({ key: 'p' + r.id, personId: Number(r.id), einheitId: null, gruppe: r.rolle === 'Mieter' ? 'Mieter' : r.rolle === 'Eigentümer' ? 'Eigentümer' : '',
        aktiv: true, name: r.name, iban: r.iban ?? '', einheit: '–', etage: '–', seite: '', nummer: '', offen: 0, offenMonat: '', anzahl: 1 })) };
    }
    const id = Math.trunc(Number(o.id));
    const l = await db.select(`SELECT x.pid, x.gruppe, x.eid, MAX(x.aktiv) AS aktiv, e.nummer, e.lfd_nr, e.lage, ${personLabel('p')} AS name, p.iban
      FROM (
        SELECT ei.person_id AS pid, 'Eigentümer' AS gruppe, ei.einheit_id AS eid, CASE WHEN ei.bis IS NULL OR ei.bis >= date('now') THEN 1 ELSE 0 END AS aktiv
          FROM eigentum ei JOIN einheiten e ON e.id = ei.einheit_id WHERE e.objekt_id = ${id}
        UNION ALL
        SELECT v.mieter_id, 'Mieter', v.einheit_id, CASE WHEN v.ende IS NULL OR v.ende >= date('now') THEN 1 ELSE 0 END
          FROM mietvertraege v JOIN einheiten e ON e.id = v.einheit_id WHERE e.objekt_id = ${id}
        UNION ALL
        SELECT s.person_id, CASE WHEN s.vertrag_id IS NULL THEN 'Eigentümer' ELSE 'Mieter' END, s.einheit_id, 0
          FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id WHERE e.objekt_id = ${id} AND s.person_id IS NOT NULL
      ) x JOIN personen p ON p.id = x.pid JOIN einheiten e ON e.id = x.eid
      GROUP BY x.pid, x.gruppe, x.eid ORDER BY COALESCE(e.lfd_nr, 9999), e.nummer, name`);
    const offen = await db.select(`SELECT person_id, einheit_id, SUM(betrag - bezahlt) AS offen, MIN(monat) AS monat FROM (${OP_SQL})
      WHERE objekt_id = ${id} AND person_id IS NOT NULL AND betrag - bezahlt > 0.005 GROUP BY person_id, einheit_id`);
    const anzahl = new Map<string, number>();
    for (const r of l) anzahl.set(r.pid + r.gruppe, (anzahl.get(r.pid + r.gruppe) ?? 0) + 1);
    const zeilen = l.map((r): ZahlerZeile => {
      const of = offen.find((x) => x.person_id === r.pid && x.einheit_id === r.eid);
      const { etage, seite } = etageTeilen(String(r.nummer ?? ''), r.lage);
      return { key: `${r.gruppe}:${r.pid}:${r.eid}`, personId: Number(r.pid), einheitId: Number(r.eid), gruppe: r.gruppe, aktiv: !!r.aktiv, name: r.name, iban: r.iban ?? '',
        einheit: einheitKurz(String(r.nummer ?? ''), r.lfd_nr ? Number(r.lfd_nr) : null), etage, seite, nummer: String(r.nummer ?? ''),
        offen: Math.round(Number(of?.offen ?? 0) * 100) / 100, offenMonat: String(of?.monat ?? ''), anzahl: anzahl.get(r.pid + r.gruppe) ?? 1 };
    });
    return { weg: o.verwaltungsart === 'WEG', l: zeilen };
  })();
  cache.set(bankkontoId, { zeit: Date.now(), p });
  return p;
}

/** Wer passt zum Umsatz? Gleiche IBAN oder Nachname/Firma im Auftraggeber. */
function passtZumZahler(z: ZahlerZeile, u: Row) {
  const iban = String(u.gegen_iban ?? '').replace(/\s/g, '');
  if (iban && z.iban && z.iban.replace(/\s/g, '') === iban) return true;
  const g = ' ' + norm(`${u.gegenpartei ?? ''}`) + ' ';
  const erstes = norm(z.name.split(',')[0] ?? '');
  return erstes.length > 2 && g.includes(' ' + erstes + ' ');
}

export function EinheitWahl({ u, weg, zeilen, onWahl }: { u: Row; weg: boolean; zeilen: ZahlerZeile[]; onWahl: (z: ZahlerZeile) => void }) {
  const [offen, setOffen] = useState(false);
  const [suche, setSuche] = useState('');
  const gruppen = [...new Set(zeilen.map((z) => z.gruppe).filter(Boolean))];
  const passend = useMemo(() => zeilen.filter((z) => passtZumZahler(z, u)), [zeilen, u]);
  const vorschlag = useMemo(() => {
    const basis = passend.length ? passend : zeilen;
    const e = einheitAusText(String(u.verwendungszweck ?? ''), basis.filter((z) => z.nummer));
    if (e) return e;
    const eigene = [...new Set(passend.map((z) => z.einheitId))];
    return eigene.length === 1 ? passend[0] : null;
  }, [zeilen, passend, u]);
  const start = vorschlag?.gruppe || passend[0]?.gruppe || (weg ? 'Eigentümer' : 'Mieter');
  const [reiter, setReiter] = useState<string>('');
  const aktReiter = gruppen.length > 1 ? (reiter || (gruppen.includes(start) ? start : gruppen[0])) : 'Alle';
  const s = norm(suche);
  const sichtbar = zeilen.filter((z) => (aktReiter === 'Alle' || z.gruppe === aktReiter) && (!s || norm(`${z.einheit} ${z.nummer} ${z.etage} ${z.seite} ${z.name}`).includes(s)));
  const oben = s ? [] : sichtbar.filter((z) => passend.includes(z));
  const rest = sichtbar.filter((z) => !oben.includes(z));
  const reihe = [...oben, ...rest];
  const [aktiv, setAktiv] = useState(0);
  const knopf = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; oben: boolean }>({ top: 0, left: 0, oben: false });
  const listeRef = useRef<HTMLDivElement>(null);

  const lage = () => {
    const r = knopf.current?.getBoundingClientRect(); if (!r) return;
    const b = Math.min(600, window.innerWidth - 24), h = 470;
    const left = Math.max(12, Math.min(r.right - b, window.innerWidth - b - 12));
    const nachOben = r.bottom + h > window.innerHeight && r.top > h;
    setPos({ top: nachOben ? r.top - 8 : r.bottom + 8, left, oben: nachOben });
  };
  useLayoutEffect(() => { if (offen) lage(); }, [offen]);
  useEffect(() => {
    if (!offen) return;
    const zu = (e: Event) => { const t = e.target as Node; if (document.querySelector('.ew-pop')?.contains(t) || knopf.current?.contains(t)) return; setOffen(false); };
    const neu = () => lage();
    document.addEventListener('mousedown', zu); window.addEventListener('resize', neu); window.addEventListener('scroll', neu, true);
    return () => { document.removeEventListener('mousedown', zu); window.removeEventListener('resize', neu); window.removeEventListener('scroll', neu, true); };
  }, [offen]);
  useEffect(() => {   // beim Öffnen und Filtern: Vorschlag bzw. erste Zeile markieren
    const i = vorschlag ? reihe.indexOf(vorschlag) : -1;
    setAktiv(i >= 0 ? i : 0);
  }, [offen, suche, aktReiter]);
  useEffect(() => { listeRef.current?.querySelector('.ew-zeile.an')?.scrollIntoView({ block: 'nearest' }); }, [aktiv]);

  const waehlen = (z: ZahlerZeile) => { setOffen(false); setSuche(''); onWahl(z); };
  const taste = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAktiv((a) => Math.min(reihe.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAktiv((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (reihe[aktiv]) waehlen(reihe[aktiv]); }
    else if (e.key === 'Escape') { e.preventDefault(); setOffen(false); }
  };
  const titel = gruppen.length === 1 ? `${gruppen[0]} …` : weg ? 'Eigentümer / Mieter …' : 'Mieter / Eigentümer …';
  const zeile = (z: ZahlerZeile) => {
    const i = reihe.indexOf(z);
    return (
      <div key={z.key} role="option" aria-selected={i === aktiv} className={'ew-grid ew-zeile' + (i === aktiv ? ' an' : '') + (z === vorschlag ? ' vor' : '')}
        style={{ animationDelay: `${Math.min(i, 12) * 28}ms` }} onMouseEnter={() => setAktiv(i)} onClick={() => waehlen(z)}>
        <span><span className="ew-badge">{z.einheit}</span></span>
        <span className="ew-etage">{z.etage} {z.seite && <small>{z.seite}</small>}</span>
        <span className="ew-name">{z.name}
          {z.anzahl > 1 && <span className="ew-mehr">{z.anzahl} Einheiten</span>}
          {!z.aktiv && <span className="ew-mehr">früher</span>}
          {aktReiter === 'Alle' && gruppen.length > 1 && z.gruppe && <span className="ew-mehr">{z.gruppe}</span>}
          {z === vorschlag && <span className="ew-tag">Vorschlag</span>}</span>
        <span className="ew-offen">{z.offen > 0 ? <>{eur(z.offen)}<small>{monatKurz(z.offenMonat)}</small></> : <span className="muted">–</span>}</span>
      </div>);
  };
  return (
    <>
      <button ref={knopf} type="button" className={'small-btn ew-knopf' + (offen ? ' auf' : '')} aria-haspopup="listbox" aria-expanded={offen} onClick={() => setOffen((x) => !x)}>
        <span>{titel}</span><ChevronDown size={14} />
      </button>
      {offen && createPortal(
        <div className={'ew-pop' + (pos.oben ? ' nach-oben' : '')} style={{ top: pos.top, left: pos.left }} onKeyDown={taste}>
          <div className="ew-kopf">
            <label className="ew-suche"><Search size={14} /><input autoFocus placeholder="Name, Einheit oder Etage suchen …" value={suche} onChange={(e) => setSuche(e.target.value)} aria-label="Zahler suchen" /></label>
            {gruppen.length > 1 && <div className="seg ew-seg">
              {[...gruppen, 'Alle'].map((g) => <button key={g} type="button" className={aktReiter === g ? 'on' : ''} onClick={() => setReiter(g)}>{g}</button>)}
            </div>}
          </div>
          {vorschlag && !s && <div className="ew-hinweis"><Sparkles size={13} />Aus dem Verwendungszweck erkannt: <b>{vorschlag.einheit}{vorschlag.nummer && vorschlag.nummer !== vorschlag.einheit ? ` · ${vorschlag.nummer}` : ''}</b></div>}
          <div className="ew-grid ew-th"><span>Einheit</span><span>Etage</span><span>Name</span><span style={{ textAlign: 'right' }}>Offen</span></div>
          <div className="ew-liste" role="listbox" ref={listeRef}>
            {oben.length > 0 && <div className="ew-trenner">Passt zum Zahler „{u.gegenpartei}“</div>}
            {oben.map(zeile)}
            {oben.length > 0 && rest.length > 0 && <div className="ew-trenner">Weitere</div>}
            {rest.map(zeile)}
            {!reihe.length && <p className="muted small" style={{ padding: '10px 16px' }}>Niemand gefunden.</p>}
          </div>
          <div className="ew-fuss"><span><kbd>↑</kbd> <kbd>↓</kbd> wählen · <kbd>↵</kbd> auf diese Einheit buchen · <kbd>Esc</kbd> schließen</span></div>
        </div>, document.body)}
    </>
  );
}
