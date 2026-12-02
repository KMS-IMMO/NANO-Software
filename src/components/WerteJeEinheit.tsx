// Eingabe je Einheit für Konten mit Schlüssel „Verbrauch“ (Menge) oder „Summe“ (fester Betrag in €).
import { BetragFeld, MengeFeld } from './BetragFeld';
import { betragZahl } from '../lib/betrag';
import { useEffect, useState } from 'react';
import { db, type Row } from '../db';
import { personLabel } from '../db/labels';
import { eur, num } from './EntityTable';
import { ZaehlerstaendeKnopf } from './Zaehlerstaende';
import type { Position } from '../logic/verteilung';

const zahl = (s: string) => betragZahl(s) ?? 0;

export function WerteJeEinheit({ objekt, jahr, einheiten, konten, onSaved }: { objekt: number; jahr: number; einheiten: Row[]; konten: Position[]; onSaved: () => void }) {
  const [werte, setWerte] = useState<Record<string, string>>({});
  const [masse, setMasse] = useState<Record<number, string>>({});
  const [personen, setPersonen] = useState<Record<number, { eig: string[]; mie: string[] }>>({});
  useEffect(() => {
    // Eigentümer und Mieter, die im Abrechnungsjahr zur Einheit gehörten (Wechsel im Jahr: beide)
    const von = `${jahr}-01-01`, bis = `${jahr}-12-31`;
    Promise.all([
      db.select(`SELECT ei.einheit_id AS e, ${personLabel('p')} AS n FROM eigentum ei JOIN personen p ON p.id = ei.person_id JOIN einheiten x ON x.id = ei.einheit_id
        WHERE x.objekt_id = $1 AND (ei.von IS NULL OR ei.von <= $3) AND (ei.bis IS NULL OR ei.bis >= $2) ORDER BY ei.von, ei.id`, [objekt, von, bis]),
      db.select(`SELECT v.einheit_id AS e, ${personLabel('p')} AS n FROM mietvertraege v JOIN personen p ON p.id = v.mieter_id JOIN einheiten x ON x.id = v.einheit_id
        WHERE x.objekt_id = $1 AND v.beginn <= $3 AND (v.ende IS NULL OR v.ende >= $2) ORDER BY v.beginn, v.id`, [objekt, von, bis]),
    ]).then(([eig, mie]) => {
      const m: Record<number, { eig: string[]; mie: string[] }> = {};
      const dazu = (e: number, art: 'eig' | 'mie', n: string) => { const x = (m[e] ??= { eig: [], mie: [] }); if (n && !x[art].includes(n)) x[art].push(n); };
      eig.forEach((r) => dazu(Number(r.e), 'eig', r.n)); mie.forEach((r) => dazu(Number(r.e), 'mie', r.n));
      setPersonen(m);
    });
    db.select('SELECT buchungskonto_id, masseinheit FROM objekt_schluessel_jahr WHERE objekt_id = $1 AND jahr = $2 AND masseinheit IS NOT NULL', [objekt, jahr])
      .then((m) => setMasse(Object.fromEntries(m.map((x) => [Number(x.buchungskonto_id), String(x.masseinheit)]))));
    db.select(`SELECT v.* FROM verbrauch v JOIN einheiten e ON e.id = v.einheit_id WHERE e.objekt_id = $1 AND v.jahr = $2`, [objekt, jahr])
      .then((v) => setWerte(Object.fromEntries(v.map((x) => [`${x.einheit_id}-${x.buchungskonto_id}`, String(x.menge).replace('.', ',')]))));
  }, [objekt, jahr]);
  if (!konten.length) return null;

  async function speichern() {
    for (const [k, m] of Object.entries(werte)) {
      const [eid, kid] = k.split('-').map(Number);
      if (m === '') await db.execute('DELETE FROM verbrauch WHERE einheit_id = $1 AND jahr = $2 AND buchungskonto_id = $3', [eid, jahr, kid]);
      else await db.execute(`INSERT INTO verbrauch (einheit_id, jahr, buchungskonto_id, menge) VALUES ($1, $2, $3, $4)
        ON CONFLICT (einheit_id, jahr, buchungskonto_id) DO UPDATE SET menge = excluded.menge`, [eid, jahr, kid, zahl(m)]);
    }
    onSaved();
  }
  const abw = konten.filter((p) => p.schluessel === 'Summe')
    .map((p) => ({ p, s: einheiten.reduce((a, e) => a + zahl(werte[`${e.id}-${p.konto_id}`] ?? '0'), 0) }))
    .filter((x) => Math.abs(x.s - x.p.betrag) > 0.005);

  return (
    <section className="card">
      <div className="card-head"><h2>Beträge und Verbrauch je Einheit für {jahr}</h2><div className="row">
        <ZaehlerstaendeKnopf objekt={objekt} jahr={jahr} einheiten={einheiten} konten={konten.filter((p) => p.schluessel === 'Verbrauch').map((p) => ({ konto_id: p.konto_id, name: p.name }))} onSaved={onSaved} />
        <button onClick={speichern}>Speichern und neu berechnen</button></div></div>
      <table className="list">
        <thead><tr><th>Einheit</th>{konten.map((k) => <th key={k.konto_id} className="num">{k.schluessel === 'Summe' ? `${k.name} (€, manuell)` : `Verbrauch ${k.name}${masse[k.konto_id] ? ` (${masse[k.konto_id]})` : ''}`}</th>)}</tr></thead>
        <tbody>{einheiten.map((e) => (
          <tr key={e.id}><td><b className="wje-einheit">{e.nummer}</b>
            {personen[e.id]?.eig.length ? <div className="small wje-person"><span className="muted">Eigentümer:</span> {personen[e.id].eig.join(', ')}</div> : null}
            {personen[e.id]?.mie.length ? <div className="small wje-person"><span className="muted">Mieter:</span> {personen[e.id].mie.join(', ')}</div> : null}
            {!personen[e.id] && <div className="small muted">niemand hinterlegt</div>}</td>
            {konten.map((k) => (
              <td key={k.konto_id} className="num">{k.schluessel === 'Summe'
                ? <BetragFeld zelle className="cell" placeholder="" value={werte[`${e.id}-${k.konto_id}`] ?? ''} onChange={(ev) => setWerte({ ...werte, [`${e.id}-${k.konto_id}`]: ev.target.value })} />
                : masse[k.konto_id] === '€'
                  ? <BetragFeld zelle className="cell" placeholder="" value={werte[`${e.id}-${k.konto_id}`] ?? ''} onChange={(ev) => setWerte({ ...werte, [`${e.id}-${k.konto_id}`]: ev.target.value })} />
                  : <MengeFeld zelle className="cell" einheit={masse[k.konto_id]} value={werte[`${e.id}-${k.konto_id}`] ?? ''}
                    onChange={(ev) => setWerte({ ...werte, [`${e.id}-${k.konto_id}`]: ev.target.value })} />}</td>))}
          </tr>))}
        </tbody>
        <tfoot><tr><td>Summe</td>{konten.map((k) => <td key={k.konto_id} className="num">{k.schluessel === 'Summe'
          ? <>{eur(einheiten.reduce((a, e) => a + zahl(werte[`${e.id}-${k.konto_id}`] ?? '0'), 0))}<div className="muted small">von {eur(k.betrag)}</div></>
          : `${num(einheiten.reduce((a, e) => a + zahl(werte[`${e.id}-${k.konto_id}`] ?? '0'), 0))}${masse[k.konto_id] ? ' ' + masse[k.konto_id] : ''}`}</td>)}</tr></tfoot>
      </table>
      {abw.map(({ p, s }) => <p key={p.konto_id} className="warn">{p.name} (manuell): eingetragen {eur(s)}, Kosten laut Buchhaltung {eur(p.betrag)}. Es fehlen {eur(p.betrag - s)} zur Gesamtsumme.</p>)}
    </section>
  );
}
