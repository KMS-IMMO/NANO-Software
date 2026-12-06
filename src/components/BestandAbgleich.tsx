// Transaktionsliste: Anfangsbestand + Einnahmen − Ausgaben = Endbestand.
// Anfangsbestand 01.01. und Endbestand 31.12. laut Kontoauszug je Bankkonto eintragen, dann zeigt die Karte, ob die Buchungen aufgehen.
// Gespeichert wird an denselben Stellen wie bisher: Anfangsbestand = „Stand 01.01.“ (Einnahmen & Ausgaben),
// Endbestand = „Kontoauszug 31.12.“ (Kontoabgleich der Jahresabrechnung). Beides erscheint also auch dort.
import { useEffect, useState } from 'react';
import { Scale } from 'lucide-react';
import { db, type Row } from '../db';
import { startLautUmsaetzen, startManuell, startSpeichern, betragLesen } from '../logic/kontostart';
import { auszugSpeichern } from '../logic/kontoabgleich';
import { gesperrt, sperrText } from '../logic/abschluss';
import { BetragFeld } from './BetragFeld';
import { eur } from './EntityTable';

const r2 = (n: number) => Math.round(n * 100) / 100;
const feld = (n: number | null | undefined) => (n == null ? '' : n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export interface Bestand { anfang: number; ein: number; aus: number; rechnerisch: number; ende: number | null; differenz: number | null; bar: number }
type Konto = { id: number; name: string; manuell: number | null; lautUmsaetzen: number; auszug: number | null };

/** Anfangs- und Endbestand der Bankkonten einer Liegenschaft im Jahr, dazu die Summe der Buchungen („bar / ohne Bank“ nur in Jahren ohne Kontoauszüge) */
export async function bestandLaden(objekt: number, jahr: number, rows: Row[]): Promise<{ konten: Konto[]; b: Bestand }> {
  const kk = await db.select('SELECT id, name FROM bankkonten WHERE objekt_id = $1 ORDER BY id', [objekt]);
  const konten: Konto[] = [];
  for (const k of kk) {
    const ab = (await db.select('SELECT saldo_auszug FROM kontoabgleich WHERE bankkonto_id = $1 AND jahr = $2', [k.id, jahr]))[0];
    konten.push({ id: Number(k.id), name: k.name ?? 'Bankkonto', manuell: await startManuell(Number(k.id), jahr),
      lautUmsaetzen: await startLautUmsaetzen(Number(k.id), `${jahr}-01-01`), auszug: ab?.saldo_auszug == null ? null : Number(ab.saldo_auszug) });
  }
  // „bar / ohne Bank“ zählt nicht, wenn das Jahr mit Kontoauszügen gebucht ist (dann ist bar wirklich bar, Umbuchung oder Verrechnung).
  // Wird ein Jahr ganz ohne Kontoauszüge von Hand gebucht, zählen auch diese Buchungen; nur der Rücklage-Ausgleich (1261/1262) nie.
  const mitAuszuegen = kk.length > 0 && Number((await db.select(`SELECT COUNT(*) AS n FROM bankumsaetze u JOIN bankkonten k ON k.id = u.bankkonto_id
    WHERE k.objekt_id = $1 AND u.datum BETWEEN $2 AND $3 AND (k.saldo_datum IS NULL OR u.datum > k.saldo_datum)`, [objekt, `${jahr}-01-01`, `${jahr}-12-31`]))[0]?.n) > 0;
  const ausgleich = new Set((await db.select("SELECT id FROM buchungskonten WHERE nummer IN ('1261', '1262')")).map((x) => Number(x.id)));
  const bank = rows.filter((r) => r.zahlweg !== 'bar' || (!mitAuszuegen && !ausgleich.has(Number(r.buchungskonto_id))));
  const ein = r2(bank.filter((r) => Number(r.betrag) > 0).reduce((a, r) => a + Number(r.betrag), 0));
  const aus = r2(bank.filter((r) => Number(r.betrag) < 0).reduce((a, r) => a - Number(r.betrag), 0));
  const anfang = r2(konten.reduce((a, k) => a + (k.manuell ?? k.lautUmsaetzen), 0));
  const rechnerisch = r2(anfang + ein - aus);
  const ende = konten.length && konten.every((k) => k.auszug !== null) ? r2(konten.reduce((a, k) => a + (k.auszug ?? 0), 0)) : null;
  return { konten, b: { anfang, ein, aus, rechnerisch, ende, differenz: ende === null ? null : r2(ende - rechnerisch), bar: rows.length - bank.length } };
}

export function BestandAbgleich({ objekt, jahr, rows, onBestand }: { objekt: number; jahr: number; rows: Row[]; onBestand?: (b: Bestand | null) => void }) {
  const [d, setD] = useState<{ konten: Konto[]; b: Bestand } | null>(null);
  const [fehler, setFehler] = useState('');
  const laden = () => bestandLaden(objekt, jahr, rows).then((x) => { setD(x); onBestand?.(x.konten.length ? x.b : null); });
  useEffect(() => { laden(); }, [objekt, jahr, rows]);
  if (!d) return null;
  if (!d.konten.length) return <section className="card tl-bestand"><p className="muted small"><Scale size={14} /> Für Anfangs- und Endbestand bitte zuerst unter „Bankkonten“ ein Bankkonto der Liegenschaft anlegen.</p></section>;

  const speichern = async (k: Konto, art: 'anfang' | 'ende', text: string) => {
    setFehler('');
    const n = betragLesen(text);
    if (n !== null && !Number.isFinite(n)) { setFehler('Bitte einen Betrag eingeben, z. B. 12.345,67.'); return; }
    try {
      if (art === 'anfang') { if (n !== k.manuell) await startSpeichern(k.id, jahr, n); }
      else if (n !== k.auszug) {
        const sp = await gesperrt(objekt, `${jahr}-12-31`); if (sp) throw new Error(sperrText(sp));
        await auszugSpeichern(k.id, jahr, n);
      }
      await laden();
    } catch (e: any) { setFehler(String(e?.message ?? e)); }
  };
  const { b } = d, mehrere = d.konten.length > 1;
  const stimmt = b.differenz !== null && Math.abs(b.differenz) < 0.005;
  return (
    <section className="card tl-bestand">
      <div className="tl-bestand-kopf"><h3 className="title-ico"><Scale size={18} />Bestandsabgleich {jahr}</h3>
        <span className="muted small">Anfangsbestand + Einnahmen − Ausgaben = Endbestand{b.bar ? ` · ${b.bar} Buchungen „bar / ohne Bank“ zählen nicht mit` : ''}</span></div>
      <div className="tl-bestand-reihe">
        <div className="tl-bestand-feld"><span>Anfangsbestand 01.01.{jahr}</span>
          {d.konten.map((k) => <label key={k.id} className="tl-bestand-eingabe">{mehrere && <small>{k.name}</small>}
            <Eingabe key={`a${k.id}-${k.manuell}`} start={feld(k.manuell)} placeholder={feld(k.lautUmsaetzen)} label={`Anfangsbestand ${k.name}`} fertig={(t) => speichern(k, 'anfang', t)} /></label>)}
          {mehrere && <b>{eur(b.anfang)}</b>}
          {d.konten.some((k) => k.manuell === null) && <small className="muted">leer = aus den Kontoumsätzen</small>}</div>
        <div className="tl-bestand-op">+</div>
        <div className="tl-bestand-feld"><span>Einnahmen</span><b className="pos">{eur(b.ein)}</b></div>
        <div className="tl-bestand-op">−</div>
        <div className="tl-bestand-feld"><span>Ausgaben</span><b className="neg">{eur(b.aus)}</b></div>
        <div className="tl-bestand-op">=</div>
        <div className="tl-bestand-feld"><span>Endbestand laut Buchungen</span><b>{eur(b.rechnerisch)}</b></div>
        <div className="tl-bestand-trenn" />
        <div className="tl-bestand-feld"><span>Endbestand 31.12.{jahr} laut Kontoauszug</span>
          {d.konten.map((k) => <label key={k.id} className="tl-bestand-eingabe">{mehrere && <small>{k.name}</small>}
            <Eingabe key={`e${k.id}-${k.auszug}`} start={feld(k.auszug)} placeholder="eintragen" label={`Endbestand ${k.name}`} fertig={(t) => speichern(k, 'ende', t)} /></label>)}
          {mehrere && b.ende !== null && <b>{eur(b.ende)}</b>}</div>
        <div className={'tl-bestand-feld tl-bestand-diff ' + (b.differenz === null ? 'offen' : stimmt ? 'ok' : 'nein')}><span>Differenz</span>
          <b>{b.differenz === null ? '–' : stimmt ? '✓ stimmt' : eur(b.differenz)}</b>
          <small>{b.differenz === null ? 'Endbestand eintragen' : stimmt ? 'Buchungen gehen auf' : b.differenz > 0 ? 'auf dem Konto ist mehr als gebucht' : 'gebucht ist mehr als auf dem Konto'}</small></div>
      </div>
      {fehler && <p className="error">{fehler}</p>}
    </section>
  );
}

/** Betragsfeld, das beim Verlassen (oder Enter) speichert */
function Eingabe({ start, placeholder, label, fertig }: { start: string; placeholder: string; label: string; fertig: (t: string) => void }) {
  const [w, setW] = useState(start);
  return <BetragFeld value={w} placeholder={placeholder} aria-label={label} onChange={(e) => setW(e.target.value)}
    onBlur={() => { if (w !== start) fertig(w); }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}
