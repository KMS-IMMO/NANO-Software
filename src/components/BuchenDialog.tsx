// Buchen-Fenster: Konto auf Karteikarten durchblättern (oder suchen), dann Einheiten, Buchungsjahr, Rechnungsnummer (wenn das Konto sie verlangt) und § 35a.
// Wird für Bankumsätze (Betrag und Datum stehen fest) und für freie Einnahmen und Ausgaben benutzt.
import { BetragFeld } from './BetragFeld';
import { betragZahl, betragText } from '../lib/betrag';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as KE, type PointerEvent as PE } from 'react';
import { Check, Plus, Search, Split, StickyNote, X } from 'lucide-react';
import { db, insert, type Row } from '../db';
import { einheitLabel, einheitPerson } from '../db/labels';
import { eur } from './EntityTable';
import { gesperrt, sperrText } from '../logic/abschluss';
import { DatumFeld } from './DatumFeld';
import { artenFuerKonto, handzahlungAufPosten, handzahlungText, istHausgeld, sollVorschau, type RestModus } from '../logic/handzahlung';
import { guthabenAutomatisch, guthabenText } from '../logic/zahlungsstand';
import { AUSGLEICH_ARTEN } from '../logic/ausgleich';
import { HausgeldMonate } from './HausgeldMonate';
import { handGebuchtMerken } from '../logic/hausgeldMuster';
import { loseZahlungenVerbinden } from '../logic/soll';
import { KontoKarten } from './KontoBlaetter';

const zahl = (s: string) => betragZahl(s) ?? 0;
const r2 = (n: number) => Math.round(n * 100) / 100;
const heute = () => new Date().toISOString().slice(0, 10);

/** Teil einer Splittbuchung: Konto, Betrag, eigener Text und § 35a-Anteil */
type Teil = { konto: number | null; betrag: string; text: string; a35: string };
/** Schlüssel für gemerkte Aufteilungen: IBAN des Zahlungspartners, sonst sein Name */
export const partnerSchluessel = (u?: Row | null) => String(u?.gegen_iban || u?.gegenpartei || '').replace(/\s+/g, '').toLowerCase();
/** Verteilt `gesamt` auf Gewichte; der Rundungsrest geht auf den größten Teil, damit die Summe auf den Cent stimmt */
export function verteileCent(gesamt: number, gewichte: number[]): number[] {
  const s = gewichte.reduce((a, b) => a + b, 0);
  if (!s) return gewichte.map(() => 0);
  const t = gewichte.map((g) => Math.floor((gesamt * g / s) * 100 + 1e-6) / 100);
  const rest = r2(gesamt - t.reduce((a, b) => a + b, 0));
  const i = gewichte.indexOf(Math.max(...gewichte));
  t[i] = r2(t[i] + rest);
  return t;
}

/* ---------- Konto-Rad ---------- */

const SCHRITT = 17;      // Grad je Konto auf dem Rad
const RADIUS = 150;      // Abstand der Konten von der Drehachse in px
const ZEILE = 44;        // Ziehweg in px je Konto

export function KontoRad({ konten, wert, onWahl }: { konten: Row[]; wert: number | null; onWahl: (id: number) => void }) {
  const start = Math.max(0, konten.findIndex((k) => Number(k.id) === wert));
  const [pos, setPos] = useState(start + 9);            // startet weiter oben und dreht sich beim Öffnen ins Ziel
  const ziel = useRef(start);
  const posRef = useRef(start + 9);
  const raf = useRef(0);
  const zieh = useRef<{ y: number; p: number; bewegt: boolean } | null>(null);
  const ruhe = useRef(0);
  const max = konten.length - 1;

  const laufen = () => {
    cancelAnimationFrame(raf.current);
    // zeitbasiert statt pro Bild: dreht gleich schnell, auch wenn der Rechner weniger Bilder pro Sekunde schafft
    let vorher = performance.now();
    const schritt = (jetzt: number) => {
      const dt = Math.min(Math.max(jetzt - vorher, 0), 200); vorher = jetzt;
      const d = ziel.current - posRef.current;
      posRef.current = Math.abs(d) < 0.002 ? ziel.current : posRef.current + d * (1 - Math.pow(0.84, dt / 16.67));
      setPos(posRef.current);
      if (posRef.current !== ziel.current) raf.current = requestAnimationFrame(schritt);
    };
    raf.current = requestAnimationFrame(schritt);
  };
  const setzen = (z: number, einrasten = true) => {
    ziel.current = Math.max(0, Math.min(max, einrasten ? Math.round(z) : z));
    laufen();
    if (einrasten && konten[Math.round(ziel.current)]) onWahl(Number(konten[Math.round(ziel.current)].id));
  };
  useEffect(() => { laufen(); if (konten[start] && wert == null) onWahl(Number(konten[start].id)); return () => cancelAnimationFrame(raf.current); }, []);
  // Wahl von außen (Suche, Vorschlag) dreht das Rad dorthin
  useEffect(() => {
    const i = konten.findIndex((k) => Number(k.id) === wert);
    if (i >= 0 && i !== Math.round(ziel.current)) { ziel.current = i; laufen(); }
  }, [wert, konten]);

  const box = useRef<HTMLDivElement>(null);
  const rad = (e: WheelEvent) => {
    e.preventDefault();
    ziel.current = Math.max(0, Math.min(max, ziel.current + e.deltaY / 60));
    laufen();
    clearTimeout(ruhe.current);
    ruhe.current = window.setTimeout(() => setzen(ziel.current), 140);
  };
  // Mausrad nicht passiv abhören, damit nur das Rad dreht und nicht das Fenster scrollt
  const radRef = useRef(rad); radRef.current = rad;
  useEffect(() => {
    const el = box.current; if (!el) return;
    const h = (e: WheelEvent) => radRef.current(e);
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, []);
  const runter = (e: PE) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); zieh.current = { y: e.clientY, p: ziel.current, bewegt: false }; };
  const ziehen = (e: PE) => {
    if (!zieh.current) return;
    const d = (zieh.current.y - e.clientY) / ZEILE;
    if (Math.abs(d) > 0.1) zieh.current.bewegt = true;
    ziel.current = Math.max(-0.4, Math.min(max + 0.4, zieh.current.p + d));
    laufen();
  };
  const los = (e: PE) => {
    const z = zieh.current; zieh.current = null;
    if (!z) return;
    if (!z.bewegt) {   // Klick: Konto oberhalb oder unterhalb der Mitte anwählen
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const versatz = Math.round((e.clientY - (box.top + box.height / 2)) / 40);
      setzen(z.p + versatz);
    } else setzen(ziel.current);
  };
  const taste = (e: KE) => {
    const m: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 };
    if (e.key in m) { e.preventDefault(); setzen(Math.round(ziel.current) + m[e.key]); }
    if (e.key === 'Home') { e.preventDefault(); setzen(0); }
    if (e.key === 'End') { e.preventDefault(); setzen(max); }
  };

  const mitte = Math.round(pos);
  return (
    <div ref={box} className="krad" tabIndex={0} role="listbox" aria-label="Buchungskonto" onPointerDown={runter} onPointerMove={ziehen} onPointerUp={los} onPointerCancel={los} onKeyDown={taste}>
      <div className="krad-band" />
      <div className="krad-trommel" style={{ transform: `translateZ(-${RADIUS}px) rotateX(${pos * SCHRITT}deg)` }}>
        {konten.map((k, i) => {
          const abst = Math.abs(i - pos);
          if (abst > 7) return null;
          return (
            <div key={k.id} role="option" aria-selected={i === mitte} className={'krad-eintrag' + (i === mitte ? ' mitte' : '')}
              style={{ transform: `rotateX(${-i * SCHRITT}deg) translateZ(${RADIUS}px)`, opacity: Math.max(0.08, 1 - abst * 0.17) }}>
              <b>{k.nummer}</b><span>{k.name}</span>
              {(k.hdl || k.hwl) ? <i className="krad-tag">§ 35a</i> : null}
              {k.rechnung_pflicht ? <i className="krad-tag">Rg.-Nr.</i> : null}
            </div>);
        })}
      </div>
    </div>
  );
}

/* ---------- Buchen-Fenster ---------- */

export type BuchenVorlage = {
  umsatz?: Row;             // Bankumsatz: Datum, Betrag und Text stehen fest
  objektId?: number;        // feste Liegenschaft
  kontoId?: number;         // Vorschlag
  einheitId?: number;       // vorgewählte Einheit (z. B. Hausgeld eines Eigentümers aus der Bankzuordnung)
  richtung?: 'Einnahme' | 'Ausgabe';
};

export function BuchenDialog({ vorlage, onClose, onSaved }: { vorlage: BuchenVorlage; onClose: () => void; onSaved: (text: string) => void }) {
  const u = vorlage.umsatz;
  const [konten, setKonten] = useState<Row[]>([]);
  const [objekte, setObjekte] = useState<Row[]>([]);
  const [objekt, setObjekt] = useState<number | ''>(vorlage.objektId ?? '');
  const [weg, setWeg] = useState(false);
  const [einheiten, setEinheiten] = useState<Row[]>([]);
  const [richtung, setRichtung] = useState<'Einnahme' | 'Ausgabe'>(u ? (u.betrag > 0 ? 'Einnahme' : 'Ausgabe') : vorlage.richtung ?? 'Ausgabe');
  const [datum, setDatum] = useState<string>(u?.datum ?? heute());
  const [betrag, setBetrag] = useState(u ? String(Math.abs(u.betrag)).replace('.', ',') : '');
  const [text, setText] = useState(u ? `${u.gegenpartei ?? ''} ${u.verwendungszweck ?? ''}`.trim().slice(0, 200) : '');
  const [konto, setKonto] = useState<number | null>(vorlage.kontoId ?? null);
  const [suche, setSuche] = useState('');
  const [wahl, setWahl] = useState<string[]>([]);              // gewählte Einheiten, leer = alle / ganzes Objekt
  const [anteile, setAnteile] = useState<Record<string, string>>({});
  const [jahr, setJahr] = useState(Number(String(u?.datum ?? heute()).slice(0, 4)));
  const [rechnungsnr, setRechnungsnr] = useState('');
  const [a35, setA35] = useState('');
  const [notiz, setNotiz] = useState('');
  const [fehler, setFehler] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const [teile, setTeile] = useState<Teil[]>([]);              // leer = ein Konto, sonst Splittbuchung
  const [aktiv, setAktiv] = useState(0);                       // Teil, dessen Konto das Rad gerade setzt
  const [merken, setMerken] = useState(false);
  const [bar, setBar] = useState(false);                       // ohne Bankumsatz: bar bezahlt bzw. ohne Bankkonto
  const [vorgeschlagen, setVorgeschlagen] = useState('');
  const [monate, setMonate] = useState<string[]>([]);          // Hausgeld: von Hand gewählte Monate
  const einheitVorlage = useRef(vorlage.einheitId ?? null);
  const rgRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    db.select('SELECT id, nummer, name, gruppe, art, hdl, hwl, rechnung_pflicht FROM buchungskonten ORDER BY nummer').then(setKonten);
    if (vorlage.objektId == null) db.select('SELECT id, name FROM objekte ORDER BY name').then((o) => {
      setObjekte(o);
      if (u && objekt === '') db.select('SELECT objekt_id FROM bankkonten WHERE id = $1', [u.bankkonto_id]).then((r) => { if (r[0]?.objekt_id) setObjekt(r[0].objekt_id); });
    });
    // Gemerkte Aufteilung für diesen Zahlungspartner vorschlagen
    const sl = partnerSchluessel(u);
    if (sl) db.select('SELECT * FROM aufteilung_vorlagen WHERE schluessel = $1', [sl]).then((r) => {
      const v = r[0]; if (!v) return;
      try {
        const t = JSON.parse(v.teile) as { konto_id: number; anteil: number; text?: string }[];
        if (t.length < 2) return;
        const b = verteileCent(Math.abs(Number(u!.betrag)), t.map((x) => x.anteil));
        setTeile(t.map((x, i) => ({ konto: x.konto_id, betrag: betragText(b[i]), text: x.text ?? '', a35: '' })));
        setAktiv(0); setMerken(true); setVorgeschlagen(v.name || u!.gegenpartei || '');
      } catch { /* defekte Vorlage: ignorieren */ }
    });
  }, []);
  useEffect(() => {
    setWahl([]); setAnteile({});
    if (objekt === '') { setEinheiten([]); setWeg(false); return; }
    db.select('SELECT verwaltungsart FROM objekte WHERE id = $1', [Number(objekt)]).then((r) => setWeg(r[0]?.verwaltungsart === 'WEG'));
    db.select(`SELECT e.id, e.nummer, ${einheitPerson('e')} AS person, ${einheitLabel('e')} AS label FROM einheiten e WHERE e.objekt_id = $1 ORDER BY e.lfd_nr, e.nummer`, [Number(objekt)]).then((l) => {
      setEinheiten(l);
      const v = einheitVorlage.current; einheitVorlage.current = null;
      if (v && l.some((x) => Number(x.id) === v)) setWahl([String(v)]);
    });
  }, [objekt]);

  // Einnahmen zeigen Einnahme- und Ertragskonten zuerst, Ausgaben die Aufwandskonten
  const liste = useMemo(() => {
    // Eigentümer-Verrechnung (Auszahlung an / Einzahlung vom Eigentümer) gibt es nur in der Mietverwaltung
    const da = konten.filter((k) => k.art !== 'Eigentümer' || !weg);
    const passt = (k: Row) => richtung === 'Einnahme' ? ['Einnahme', 'Ertrag'].includes(k.art) || k.nummer === '1701' : ['Aufwand', 'Ertrag'].includes(k.art) || k.nummer === '1700';
    return [...da.filter(passt), ...da.filter((k) => !passt(k))];
  }, [konten, richtung, weg]);
  const split = teile.length > 0;
  const radWert = split ? teile[aktiv]?.konto ?? null : konto;
  const radWahl = (id: number) => { if (split) setTeile((t) => t.map((x, i) => i === aktiv ? { ...x, konto: id } : x)); else setKonto(id); };
  const kontoVon = (id: number | null) => konten.find((x) => Number(x.id) === id);
  const k = kontoVon(split ? radWert : konto);
  const ist35 = (x?: Row) => !!x && !!(x.hdl || x.hwl) && richtung === 'Ausgabe';
  const mit35 = !split && ist35(k);
  const rgKonto = split ? teile.map((t) => kontoVon(t.konto)).find((x) => x?.rechnung_pflicht) : k?.rechnung_pflicht ? k : undefined;
  const mitRg = !!rgKonto;
  const gesamt = Math.abs(zahl(betrag));
  const teilSumme = r2(teile.reduce((a, t) => a + Math.abs(zahl(t.betrag)), 0));
  const offen = r2(gesamt - teilSumme);
  const aufteilen = () => {
    setTeile([{ konto, betrag: '', text: '', a35: '' }, { konto: null, betrag: '', text: '', a35: '' }]);
    setAktiv(konto ? 1 : 0); setSuche('');
  };
  const teilSetzen = (i: number, w: Partial<Teil>) => setTeile((t) => {
    const n = t.map((x, j) => j === i ? { ...x, ...w } : x);
    // Bei zwei Teilen bekommt der andere automatisch den Rest
    if (w.betrag !== undefined && n.length === 2 && gesamt) {
      const rest = r2(gesamt - Math.abs(zahl(w.betrag)));
      if (rest >= 0) n[1 - i] = { ...n[1 - i], betrag: betragText(rest) };
    }
    return n;
  });
  const teilDazu = () => { setTeile((t) => [...t, { konto: null, betrag: offen > 0 ? betragText(offen) : '', text: '', a35: '' }]); setAktiv(teile.length); };
  const teilWeg = (i: number) => {
    const n = teile.filter((_, j) => j !== i);
    if (n.length < 2) { setKonto(n[0]?.konto ?? konto); setTeile([]); setAktiv(0); return; }
    setTeile(n); setAktiv(Math.min(aktiv, n.length - 1));
  };
  // Rest in den Teil schreiben, der noch leer ist (bequem beim zweiten Teil)
  const restHier = (i: number) => teilSetzen(i, { betrag: betragText(r2(Math.abs(zahl(teile[i].betrag)) + offen)) });

  const suchen = (s: string) => {
    setSuche(s);
    const t = s.trim().toLowerCase();
    if (!t) return;
    const treffer = liste.find((x) => String(x.nummer).startsWith(t)) ?? liste.find((x) => String(x.name).toLowerCase().includes(t));
    if (treffer) radWahl(Number(treffer.id));
  };

  const verteilen = (ids: string[]) => {
    if (!ids.length) return {};
    const teil = Math.floor((gesamt / ids.length) * 100) / 100, rest = r2(gesamt - teil * ids.length);
    return Object.fromEntries(ids.map((id, i) => [id, gesamt ? betragText(i === 0 ? r2(teil + rest) : teil) : '']));
  };
  const einheitUmschalten = (id: string) => {
    const neu = wahl.includes(id) ? wahl.filter((x) => x !== id) : [...wahl, id];
    setWahl(neu); setAnteile(verteilen(neu));
  };
  const summe = r2(wahl.reduce((a, id) => a + zahl(anteile[id] ?? ''), 0));
  const jahrNr = Number(String(datum).slice(0, 4)) || new Date().getFullYear();
  // Hausgeld (1010) auf eine Einheit: Monat(e) von Hand wählen, nichts wird automatisch zugeordnet
  const hausgeldMonat = !split && richtung === 'Einnahme' && wahl.length === 1 && !!k && istHausgeld(artenFuerKonto(k.nummer));
  useEffect(() => { setMonate([]); }, [wahl.join(','), k?.nummer, split, richtung]);
  // Soll-Ist-Hinweis (Wunsch 16.12.2026): Miete oder Hausgeld auf eine Einheit zeigt Soll, Betrag und Differenz, bevor gebucht wird
  const [restModus, setRestModus] = useState<RestModus>('monat');
  const [sollIst, setSollIst] = useState<{ monate: string[]; soll: number; naechster: string | null } | null>(null);
  const mitSollIst = !split && richtung === 'Einnahme' && wahl.length === 1 && !!k && artenFuerKonto(k.nummer).length > 0;
  useEffect(() => {
    if (!mitSollIst) { setSollIst(null); return; }
    let weg = false;
    sollVorschau(Number(wahl[0]), k!.nummer, datum, text, hausgeldMonat ? monate : undefined).then((v) => { if (!weg) setSollIst(v); }).catch(() => setSollIst(null));
    return () => { weg = true; };
  }, [mitSollIst, wahl.join(','), k?.nummer, datum, text, monate.join(','), hausgeldMonat]);
  const diff = sollIst && sollIst.monate.length ? r2(gesamt - sollIst.soll) : 0;
  // Nur NK- und Hausgeld-Posten nehmen eine Mehrzahlung am Monat auf; bei anderen Konten (z. B. nur Kaltmiete) geht der Rest in den Folgemonat oder ist Guthaben
  const amMonat = !!k && artenFuerKonto(k.nummer).some((a) => AUSGLEICH_ARTEN.includes(a));
  const stdModus: RestModus = amMonat ? 'monat' : sollIst?.naechster ? 'folgemonat' : 'guthaben';
  useEffect(() => { if (diff <= 0.005 || (!amMonat && restModus === 'monat')) setRestModus(stdModus); }, [diff > 0.005, stdModus]);

  async function buchen() {
    setFehler('');
    if (objekt === '') { setFehler('Bitte die Liegenschaft wählen.'); return; }
    if (!split && !konto) { setFehler('Bitte ein Konto wählen.'); return; }
    if (!datum || !gesamt) { setFehler('Bitte Datum und Betrag angeben.'); return; }
    if (split) {
      const ohne = teile.findIndex((t) => !t.konto);
      if (ohne >= 0) { setAktiv(ohne); setFehler(`Bitte für Teil ${ohne + 1} ein Konto wählen.`); return; }
      const leer = teile.findIndex((t) => !Math.abs(zahl(t.betrag)));
      if (leer >= 0) { setFehler(`Bitte für Teil ${leer + 1} einen Betrag eingeben.`); return; }
      if (Math.abs(offen) > 0.005) { setFehler(offen > 0 ? `Es sind noch ${eur(offen)} nicht verteilt.` : `Die Teile sind zusammen ${eur(-offen)} höher als der Betrag.`); return; }
      for (const [i, t] of teile.entries()) {
        const a = t.a35.trim() === '' ? 0 : Math.abs(zahl(t.a35));
        if (a > Math.abs(zahl(t.betrag)) + 0.005) { setFehler(`Der § 35a-Anteil von Teil ${i + 1} ist größer als sein Betrag.`); return; }
      }
    }
    if (mitRg && !rechnungsnr.trim()) { setFehler(`Das Konto ${rgKonto?.nummer} verlangt eine Rechnungsnummer.`); rgRef.current?.focus(); return; }
    if (wahl.length > 1 && Math.abs(summe - gesamt) > 0.005) { setFehler(`Die Beträge der Einheiten (${eur(summe)}) ergeben nicht den Gesamtbetrag (${eur(gesamt)}).`); return; }
    const anteil35 = mit35 && a35.trim() !== '' ? Math.abs(zahl(a35)) : null;
    if (anteil35 !== null && anteil35 > gesamt + 0.005) { setFehler(`Der § 35a-Anteil (${eur(anteil35)}) kann nicht größer sein als der Betrag (${eur(gesamt)}).`); return; }
    const sp = (await gesperrt(Number(objekt), `${jahr}-01-01`)) ?? (await gesperrt(Number(objekt), datum));
    if (sp) { setFehler(sperrText(sp)); return; }
    setLaeuft(true);
    try {
      const vz = u ? Math.sign(u.betrag) || -1 : richtung === 'Einnahme' ? 1 : -1;
      // Vorher gebuchte Zahlungen ohne Posten erst mit ihren Monaten verbinden, sonst würde die neue Zahlung schon bezahlte Monate füllen
      if (vz > 0) await loseZahlungenVerbinden(Number(objekt)).catch(() => null);
      const basis = { datum, objekt_id: Number(objekt), buchungskonto_id: konto, text: text.trim() || null, jahr: jahr === jahrNr ? null : jahr,
        rechnungsnr: rechnungsnr.trim() || null, notiz: notiz.trim() || null, bankumsatz_id: u?.id ?? null, zahlweg: !u && bar ? 'bar' : null };
      if (split) {
        // Jeder Teil auf sein Konto; bei mehreren Einheiten wird jeder Teil im Verhältnis der Einheiten-Beträge verteilt
        const gew = wahl.length > 1 ? wahl.map((id) => zahl(anteile[id] ?? '')) : [1];
        const eids: (number | null)[] = wahl.length === 0 ? [null] : wahl.length === 1 ? [Number(wahl[0])] : wahl.map(Number);
        let gruppe: number | null = null;
        const teilIds: number[] = [];
        for (const t of teile) {
          const tb = Math.abs(zahl(t.betrag)), stuecke = verteileCent(tb, gew);
          const a = t.a35.trim() === '' || !ist35(kontoVon(t.konto)) ? null : Math.abs(zahl(t.a35));
          for (const [j, eid] of eids.entries()) {
            const id: number = await insert('buchungen', { ...basis, buchungskonto_id: t.konto, einheit_id: eid, betrag: vz * stuecke[j],
              text: [text.trim(), t.text.trim()].filter(Boolean).join(' · ') || null, aufteilung: gruppe,
              anteil_35a: a === null || !tb ? null : r2(a * stuecke[j] / tb) });
            if (gruppe === null) { gruppe = id; await db.execute('UPDATE buchungen SET aufteilung = $1 WHERE id = $1', [id]); }
            teilIds.push(id);
          }
        }
        // Teile auf Miet-/Hausgeldkonten mit Einheit gleich mit den Sollstellungen verbinden
        const verteiltS: string[] = [];
        if (vz > 0) for (const id of teilIds) { const t = handzahlungText(await handzahlungAufPosten(id).catch(() => null)); if (t) verteiltS.push(t); }
        const sl = partnerSchluessel(u);
        if (sl && merken) await db.execute(`INSERT INTO aufteilung_vorlagen (schluessel, name, teile) VALUES ($1, $2, $3)
          ON CONFLICT(schluessel) DO UPDATE SET name = excluded.name, teile = excluded.teile`,
          [sl, u?.gegenpartei ?? null, JSON.stringify(teile.map((t) => ({ konto_id: t.konto, anteil: r2(Math.abs(zahl(t.betrag)) / gesamt * 10000) / 10000, text: t.text.trim() })))]);
        else if (sl && vorgeschlagen && !merken) await db.execute('DELETE FROM aufteilung_vorlagen WHERE schluessel = $1', [sl]);
        if (u) await db.execute(`UPDATE bankumsaetze SET status = 'zugeordnet' WHERE id = $1`, [u.id]);
        onSaved(`${eur(gesamt)} auf ${teile.length} Konten aufgeteilt: ${teile.map((t) => `${kontoVon(t.konto)?.nummer} ${eur(Math.abs(zahl(t.betrag)))}`).join(', ')}${sl && merken ? '. Die Aufteilung wird beim nächsten Umsatz vorgeschlagen' : ''}.${verteiltS.length ? ' ' + verteiltS.join(' ') : ''}`);
        return;
      }
      const eTeile: [number | null, number][] = wahl.length === 0 ? [[null, gesamt]] : wahl.length === 1 ? [[Number(wahl[0]), gesamt]] : wahl.map((id) => [Number(id), zahl(anteile[id] ?? '')]);
      const neueIds: number[] = [];
      for (const [eid, b] of eTeile) neueIds.push(await insert('buchungen', { ...basis, einheit_id: eid, betrag: vz * b,
        anteil_35a: anteil35 === null || !gesamt ? null : r2(anteil35 * b / gesamt) }));
      if (u) await db.execute(`UPDATE bankumsaetze SET status = 'zugeordnet' WHERE id = $1`, [u.id]);
      // Hausgeld aus dem Kontoauszug von Hand auf eine Einheit: merken, nach 3 gleichen Zahlungen gibt es „Übernehmen“
      if (u && vz > 0 && eTeile.length === 1 && eTeile[0][0] && k?.nummer === '1010') await handGebuchtMerken(Number(u.id), Number(eTeile[0][0])).catch(() => null);
      // Miete/Hausgeld auf eine Einheit: gleich mit den Sollstellungen verbinden und Abweichungen melden
      const verteilt: string[] = [];
      if (vz > 0) for (const [i, id] of neueIds.entries()) {
        const t = handzahlungText(await handzahlungAufPosten(id, hausgeldMonat ? monate : undefined, diff > 0.005 ? restModus : 'monat').catch(() => null));
        if (t) verteilt.push(eTeile.length > 1 ? `${einheiten.find((x) => Number(x.id) === eTeile[i][0])?.nummer ?? 'Einheit'}: ${t}` : t);
      }
      if (vz > 0 && hausgeldMonat && !monate.length) verteilt.push('Keinem Monat zugeordnet: die Zahlung steht unter Sollstellungen › Abweichungen, dort kannst du den Monat wählen.');
      // Guthaben gleich mit fälligen Raten derselben Einheit verrechnen (abschaltbar unter Einstellungen)
      if (vz > 0) { const g = guthabenText(await guthabenAutomatisch(Number(objekt)).catch(() => null)); if (g) verteilt.push(g); }
      onSaved(`${eur(gesamt)} auf ${k?.nummer} ${k?.name} gebucht${eTeile.length > 1 ? ` (${eTeile.length} Einheiten)` : ''}${jahr !== jahrNr ? `, Buchungsjahr ${jahr}` : ''}.${verteilt.length ? ' ' + verteilt.join(' ') : ''}`);
    } catch (e: any) {
      setFehler('Buchen fehlgeschlagen: ' + (e?.message ?? e)); setLaeuft(false);
    }
  }

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal buchen-fenster" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); buchen(); } }}>
        <div className="card-head">
          <h3>Buchen</h3>
          {u ? <b className={u.betrag < 0 ? 'neg' : 'pos'}>{eur(u.betrag)}</b>
            : <div className="seg">{(['Ausgabe', 'Einnahme'] as const).map((r) => <button key={r} className={richtung === r ? 'on' : ''} onClick={() => setRichtung(r)}>{r}</button>)}</div>}
        </div>
        {u ? <p className="muted small bf-umsatz">{new Date(u.datum).toLocaleDateString('de-DE')} · {u.gegenpartei} · {u.verwendungszweck}</p>
          : <div className="bf-kopf">
              <label><span>Datum</span><DatumFeld value={datum} onChange={(e) => { setDatum(e.target.value); const j = Number(e.target.value.slice(0, 4)); if (j) setJahr(j); }} /></label>
              <label><span>Betrag</span><BetragFeld autoFocus value={betrag} onChange={(e) => { setBetrag(e.target.value); setAnteile({}); setWahl([]); }} /></label>
              <label className="grow"><span>Buchungstext</span><input value={text} onChange={(e) => setText(e.target.value)} /></label>
              <label><span>Bezahlt über</span><div className="seg bf-zahlweg">
                <button className={!bar ? 'on' : ''} onClick={() => setBar(false)} title="Der Betrag läuft über das Bankkonto der Liegenschaft. Bis der Kontoumsatz da ist, steht die Buchung rot als „ohne Kontoumsatz“.">Bankkonto</button>
                <button className={bar ? 'on' : ''} onClick={() => setBar(true)} title="Von Hand erfasst ohne Kontoumsatz (bar, Umbuchung, Verrechnung): zählt im Stand laut Buchungen mit und wird nicht rot als fehlender Kontoumsatz gemeldet">Bar / ohne Bank</button></div></label>
            </div>}

        <div className="bf-schritt" style={{ animationDelay: '.05s' }}>
          <div className="bf-titel"><span className="bf-nr">1</span>Konto
            <label className="bf-suche"><Search size={14} /><input placeholder="Nummer oder Name …" value={suche} onChange={(e) => suchen(e.target.value)} /></label></div>
          {liste.length > 0 && <KontoKarten konten={liste} wert={radWert} onWahl={radWahl} />}
          {!split && k && <p className="bf-gewaehlt"><Check size={14} /> {k.nummer} {k.name}<span className="muted"> · {k.gruppe}</span></p>}
          {!split && <button className="link bf-aufteilen" onClick={aufteilen}><Split size={14} /> Auf mehrere Konten aufteilen</button>}
          {split && <div className="bf-teile">
            {vorgeschlagen && <p className="muted small bf-vorschlag">Aufteilung wie beim letzten Mal für {vorgeschlagen} vorgeschlagen. Beträge bitte prüfen.</p>}
            {teile.map((t, i) => {
              const kt = kontoVon(t.konto);
              return (
                <div key={i} className={'bf-teil' + (i === aktiv ? ' aktiv' : '')} onClick={() => setAktiv(i)}>
                  <span className="bf-teil-nr">{i + 1}</span>
                  <span className="bf-teil-konto">{kt ? <><b>{kt.nummer}</b> {kt.name}</> : <span className="muted">{i === aktiv ? 'Konto oben wählen' : 'Klicken und Konto wählen'}</span>}</span>
                  <input className="bf-teil-text" placeholder="Text (z. B. Wasser)" value={t.text} onClick={(e) => e.stopPropagation()} onFocus={() => setAktiv(i)} onChange={(e) => teilSetzen(i, { text: e.target.value })} />
                  <BetragFeld zelle value={t.betrag} onFocus={() => setAktiv(i)} onChange={(e) => teilSetzen(i, { betrag: e.target.value })} />
                  {ist35(kt) && <BetragFeld zelle value={t.a35} title="davon Arbeitskosten nach § 35a, leer = keine" placeholder="§ 35a" onFocus={() => setAktiv(i)} onChange={(e) => teilSetzen(i, { a35: e.target.value })} />}
                  {!ist35(kt) && <span />}
                  <button className="icon-btn" title={`Teil ${i + 1} entfernen`} onClick={(e) => { e.stopPropagation(); teilWeg(i); }}><X size={14} /></button>
                </div>);
            })}
            <div className="bf-teil-fuss">
              <button className="link" onClick={teilDazu}><Plus size={14} /> Weiteren Teil</button>
              <span className="grow" />
              {gesamt > 0 && <span className={'bf-rest ' + (Math.abs(offen) < 0.005 ? 'ok' : 'offen')}>{Math.abs(offen) < 0.005 ? <><Check size={13} /> vollständig verteilt</> : offen > 0 ? <>noch {eur(offen)} zu verteilen{teile[aktiv] && <button className="link" onClick={() => restHier(aktiv)}>in Teil {aktiv + 1}</button>}</> : <>{eur(-offen)} zu viel</>}</span>}
            </div>
            {partnerSchluessel(u) && <label className="check small"><input type="checkbox" checked={merken} onChange={(e) => setMerken(e.target.checked)} /> Aufteilung für {u?.gegenpartei || 'diesen Zahlungspartner'} merken und beim nächsten Mal vorschlagen</label>}
          </div>}
        </div>

        <div className="bf-schritt" style={{ animationDelay: '.12s' }}>
          <div className="bf-titel"><span className="bf-nr">2</span>Einheiten</div>
          {vorlage.objektId == null && <select value={objekt} onChange={(e) => setObjekt(e.target.value ? Number(e.target.value) : '')}>
            <option value="">– Liegenschaft wählen –</option>{objekte.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}
          {objekt !== '' && <div className="bf-liste">
            <button className={'bf-zeile alle' + (wahl.length === 0 ? ' an' : '')} onClick={() => { setWahl([]); setAnteile({}); }}>
              <span className="bf-haken">{wahl.length === 0 && <Check size={13} />}</span>
              <b>{richtung === 'Einnahme' ? 'Gesamtes Objekt' : 'Alle Einheiten'}</b><span className="bf-name muted">{richtung === 'Einnahme' ? 'ohne Einheit' : 'Umlage nach Schlüssel'}</span>
            </button>
            {einheiten.map((x, i) => {
              const id = String(x.id), an = wahl.includes(id);
              return (
                <div key={x.id} className={'bf-zeile' + (an ? ' an' : '')} style={{ animationDelay: `${0.03 * i}s` }} onClick={() => einheitUmschalten(id)} role="checkbox" aria-checked={an}>
                  <span className="bf-haken">{an && <Check size={13} />}</span>
                  <b>{x.nummer}</b>
                  <span className="bf-name">{x.person ?? <span className="muted">leer stehend</span>}</span>
                  {an && wahl.length > 1 && <BetragFeld zelle value={anteile[id] ?? ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setAnteile({ ...anteile, [id]: e.target.value })} />}
                </div>);
            })}
          </div>}
          {hausgeldMonat && <div className="bf-monate"><div className="bf-titel small">Für welchen Monat? <span className="muted small">Hausgeld wird nur auf die Monate gebucht, die du anklickst</span></div>
            <HausgeldMonate einheitId={Number(wahl[0])} kontoNummer={String(k!.nummer)} wert={monate} onChange={setMonate} /></div>}
          {mitSollIst && sollIst && sollIst.monate.length > 0 && gesamt > 0 && <SollIstHinweis soll={sollIst.soll} betrag={gesamt} monate={sollIst.monate}
            naechster={sollIst.naechster} hausgeld={hausgeldMonat} amMonat={amMonat} modus={restModus} onModus={setRestModus} />}
          {mitSollIst && sollIst && !sollIst.monate.length && !hausgeldMonat && gesamt > 0 && <p className="soll-ist warn small">Für diese Einheit ist im Jahr nichts offen. Der ganze Betrag steht als Guthaben und wird mit der nächsten fälligen Rate verrechnet.</p>}
          {wahl.length > 1 && <p className={'small ' + (Math.abs(summe - gesamt) > 0.005 ? 'warn' : 'muted')}>{wahl.length} Einheiten · Summe {eur(summe)} von {eur(gesamt)}, gleichmäßig aufgeteilt und änderbar.</p>}
        </div>

        <div className="bf-schritt" style={{ animationDelay: '.19s' }}>
          <div className="bf-titel"><span className="bf-nr">3</span>Buchungsjahr</div>
          <div className="bf-jahre" style={{ ['--i' as any]: [jahrNr - 1, jahrNr, jahrNr + 1].indexOf(jahr) }}>
            <span className="bf-jahr-gleiter" />
            {[jahrNr - 1, jahrNr, jahrNr + 1].map((j) => <button key={j} className={jahr === j ? 'an' : ''} onClick={() => setJahr(j)}>{j}</button>)}
          </div>
          {jahr !== jahrNr && <p className="muted small">Gebucht am {new Date(datum).toLocaleDateString('de-DE')}, zählt aber für die Abrechnung {jahr}.</p>}
        </div>

        {mitRg && <div className="bf-schritt bf-neu">
          <div className="bf-titel"><span className="bf-nr">4</span>Rechnungsnummer <span className="muted small">vom Konto {rgKonto?.nummer} verlangt</span></div>
          <input ref={rgRef} value={rechnungsnr} onChange={(e) => setRechnungsnr(e.target.value)} placeholder="z. B. RE-2026-0815" />
        </div>}

        {mit35 && <div className="bf-schritt bf-neu">
          <div className="bf-titel"><span className="bf-nr">{mitRg ? 5 : 4}</span>§ 35a <span className="muted small">{k?.hdl ? 'haushaltsnahe Dienstleistung' : 'Handwerkerleistung'}</span></div>
          <BetragFeld value={a35} onChange={(e) => setA35(e.target.value)} placeholder="davon Arbeitskosten, leer = ganzer Betrag" />
        </div>}

        <div className="bf-schritt bf-notiz" style={{ animationDelay: '.26s' }}>
          <div className="bf-titel"><StickyNote size={15} className="bf-notiz-symbol" />Notiz <span className="muted small">freiwillig, bleibt an der Buchung sichtbar</span></div>
          <textarea rows={2} value={notiz} onChange={(e) => setNotiz(e.target.value)} placeholder="z. B. Rücksprache mit Beirat, Rechnung folgt, Teilzahlung …" />
        </div>

        {fehler && <p className="error">{fehler}</p>}
        <div className="row end">
          <button onClick={onClose}>Abbrechen</button>
          <button className="primary bf-buchen" data-ohne-icon disabled={laeuft} onClick={buchen}><Check size={18} />Buchen</button>
        </div>
      </div>
    </div>
  );
}

const monatK = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

/** Soll, Betrag und Differenz vor dem Buchen; bei Mehrzahlung die Wahl, wohin der Rest geht */
function SollIstHinweis({ soll, betrag, monate, naechster, hausgeld, amMonat, modus, onModus }: { soll: number; betrag: number; monate: string[]; naechster: string | null;
  hausgeld: boolean; amMonat: boolean; modus: RestModus; onModus: (m: RestModus) => void }) {
  const d = r2(betrag - soll), mehr = d > 0.005, weniger = d < -0.005;
  const optionen: { m: RestModus; titel: string; text: string }[] = [
    ...(amMonat ? [{ m: 'monat' as const, titel: `Am Monat ${monatK(monate[monate.length - 1])}`, text: `als „${eur(d)} mehr gezahlt“` }] : []),
    ...(naechster ? [{ m: 'folgemonat' as const, titel: `In den Folgemonat ${monatK(naechster)}`, text: 'bezahlt ihn zum Teil an' }] : []),
    { m: 'guthaben', titel: 'Als Guthaben', text: 'wird mit der nächsten fälligen Rate verrechnet' },
  ];
  return (
    <div className={'soll-ist' + (mehr ? ' mehr' : weniger ? ' weniger' : ' gleich')}>
      <div className="soll-ist-zahlen">
        <span><small>Soll {monate.map(monatK).join(', ')}</small><b>{eur(soll)}</b></span>
        <span><small>Betrag</small><b>{eur(betrag)}</b></span>
        <span className="soll-ist-diff"><small>Differenz</small><b>{mehr ? `${eur(d)} mehr` : weniger ? `${eur(-d)} zu wenig` : 'passt genau'}</b></span>
      </div>
      {mehr && <><p className="small">Wohin soll der Rest von {eur(d)}?</p>
        <div className="soll-ist-wahl">{optionen.map((o) => (
          <button key={o.m} type="button" className={modus === o.m ? 'an' : ''} aria-pressed={modus === o.m} onClick={() => onModus(o.m)}>
            {modus === o.m && <Check size={13} />}<b>{o.titel}</b><span>{o.text}</span></button>))}</div></>}
      {weniger && <p className="small">Der Rest von {eur(-d)} bleibt als offener Posten am Monat stehen. Du siehst ihn unter Offene Posten › Je Einheit und kannst von dort mahnen.{hausgeld || !amMonat ? '' : ' Die Kaltmiete wird zuerst voll bezahlt, es fehlt bei den Nebenkosten.'}</p>}
    </div>
  );
}
