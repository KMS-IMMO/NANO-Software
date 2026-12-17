// Ablauf „Mieterwechsel“ (Wunsch 17.12.2026) in „Mieter und Mietverträge“: neuen Mieter ab einem Datum aktiv schalten.
// 1. Einheit und bisheriger Mieter, 2. Wechsel zum (Datum), 3. neuer Mieter (neu anlegen oder vorhandener Vertrag der Einheit),
// 4. Vorschau der Sollstellungen: Wechselmonat taggenau geteilt, Posten des alten Mieters danach entfallen, neuer Mieter ab dem Datum.
// Bezahlte Posten werden nicht geändert, sie stehen als Hinweis da. Erst „Mieterwechsel ausführen“ ändert etwas.
import { useEffect, useState } from 'react';
import { ArrowLeftRight, TriangleAlert } from 'lucide-react';
import { db, type Row } from '../db';
import { eur } from './EntityTable';
import { BetragFeld } from './BetragFeld';
import { DatumFeld } from './DatumFeld';
import { betragText, betragZahl } from '../lib/betrag';
import { mieteImMonat } from '../logic/soll';
import { andereVertraege, datumT, laufenderVertrag, vertragLaden, vortag, wechselAusfuehren, wechselPlanen, type NeuerMieter, type WechselPlan } from '../logic/mieterwechsel';

const monatT = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;
const ersterNaechster = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };
const zahl = (s: string) => betragZahl(s) ?? 0;

/**
 * `vertragId`: Zeile, aus der der Ablauf geöffnet wurde. Hat dieser Vertrag einen Vorgänger in der Einheit (Mieter davor),
 * wird er als neuer Mieter ab seinem Beginn aktiv geschaltet; sonst ist er der bisherige Vertrag und ein neuer Mieter folgt.
 */
export function MieterwechselDialog({ vertragId, objektId, onClose, onSaved }: { vertragId?: number; objektId?: number; onClose: () => void; onSaved: (text: string) => void }) {
  const [vertraege, setVertraege] = useState<Row[]>([]);
  const [altId, setAltId] = useState<number | null>(null);
  const [ab, setAb] = useState(ersterNaechster());
  const [modus, setModus] = useState<'neu' | 'vorhanden'>('neu');
  const [andere, setAndere] = useState<Row[]>([]);
  const [neuVertrag, setNeuVertrag] = useState<number | null>(null);
  const [d, setD] = useState({ vorname: '', nachname: '', firma: '', iban: '', kalt: '', nk: '', hk: '', ust: '0', personen: '1', kaution: '' });
  const [plan, setPlan] = useState<WechselPlan | null>(null);
  const [fehler, setFehler] = useState('');
  const [busy, setBusy] = useState(false);
  const [bereit, setBereit] = useState(false);

  // Start: Verträge der Liegenschaft laden und aus der Zeile vorbelegen
  useEffect(() => { (async () => {
    setVertraege(await db.select(`SELECT v.id, v.beginn, v.ende, e.nummer AS einheit, e.lfd_nr, TRIM(COALESCE(p.firma, '') || CASE WHEN p.firma IS NOT NULL AND p.nachname IS NOT NULL THEN ', ' ELSE '' END ||
        COALESCE(p.nachname, '') || CASE WHEN p.vorname IS NOT NULL THEN ', ' || p.vorname ELSE '' END) AS mieter
      FROM mietvertraege v JOIN einheiten e ON e.id = v.einheit_id LEFT JOIN personen p ON p.id = v.mieter_id
      ${objektId ? `WHERE e.objekt_id = ${Number(objektId)}` : ''} ORDER BY e.lfd_nr, e.nummer, v.beginn DESC`));
    if (vertragId) {
      const v = await vertragLaden(vertragId);
      const vor = v ? await laufenderVertrag(Number(v.einheit_id), String(v.beginn), v.id) : null;
      if (v && vor && (!vor.ende || String(vor.ende) >= vortag(String(v.beginn)) || String(vor.ende).slice(0, 7) >= String(v.beginn).slice(0, 7))) {
        // Vertrag hat einen Vorgänger: diesen Mieter ab seinem Beginn aktiv schalten
        setAltId(Number(vor.id)); setModus('vorhanden'); setNeuVertrag(Number(v.id)); setAb(String(v.beginn).slice(0, 10));
      } else if (v) setAltId(Number(v.id));
    }
    setBereit(true);
  })(); }, []);

  // Bisheriger Vertrag gewählt: andere Verträge der Einheit und Beträge als Vorschlag
  useEffect(() => { if (!altId) return; (async () => {
    const v = await vertragLaden(altId);
    if (!v) return;
    const a = await andereVertraege(v);
    setAndere(a.filter((x) => String(x.beginn) > String(v.beginn)));
    const m = mieteImMonat(v, await db.select('SELECT * FROM mietanpassungen WHERE vertrag_id = $1', [altId]), new Date().toISOString().slice(0, 7));
    setD((x) => (x.kalt || x.nk ? x : { ...x, kalt: m.kalt ? betragText(m.kalt) : '', nk: m.nk ? betragText(m.nk) : '', hk: m.hk ? betragText(m.hk) : '', ust: String(Number(v.ust_satz) || 0),
      personen: String(v.personenzahl ?? 1) }));
  })(); }, [altId]);

  const neuer = (): NeuerMieter => modus === 'vorhanden'
    ? { vertragId: neuVertrag }
    : { vorname: d.vorname, nachname: d.nachname, firma: d.firma, iban: d.iban, kaltmiete: zahl(d.kalt), nk_vorauszahlung: zahl(d.nk), hk_vorauszahlung: zahl(d.hk),
        ust_satz: Number(d.ust) || 0, personenzahl: Math.max(0, Math.round(zahl(d.personen))), kaution: zahl(d.kaution) };

  // Vorschau neu rechnen, sobald sich etwas ändert
  useEffect(() => {
    if (!bereit || !altId) { setPlan(null); return; }
    if (modus === 'vorhanden' && !neuVertrag) { setPlan(null); setFehler(''); return; }
    const t = setTimeout(() => {
      wechselPlanen(altId, ab, neuer()).then((p) => { setPlan(p); setFehler(''); })
        .catch((e) => { setPlan(null); setFehler(String(e?.message ?? e)); });
    }, 250);
    return () => clearTimeout(t);
  }, [bereit, altId, ab, modus, neuVertrag, JSON.stringify(d)]);

  async function ausfuehren() {
    if (!altId) return;
    setBusy(true); setFehler('');
    try { const r = await wechselAusfuehren(altId, ab, neuer()); onSaved(r.text); }
    catch (e: any) { setFehler(String(e?.message ?? e)); setBusy(false); }
  }

  const s = (k: keyof typeof d) => (x: { target: { value: string } }) => setD({ ...d, [k]: x.target.value });
  const abM = ab.slice(0, 7);
  const summe = (l: WechselPlan['zeilen'], f: (z: WechselPlan['zeilen'][number]) => number | null) => l.reduce((a, z) => a + (f(z) ?? 0), 0);
  const monateP = plan ? [...new Set(plan.zeilen.map((z) => z.monat))] : [];

  const Schritt = ({ n, titel, children }: { n: number; titel: string; children: React.ReactNode }) => (
    <div className="erin-schritt mieter-abschnitt" style={{ animationDelay: `${60 + n * 70}ms` }}>
      <span className="erin-nr">{n}</span>
      <div className="erin-feld"><span className="erin-label">{titel}</span>{children}</div>
    </div>);

  return (
    <div className="modal-bg erin-bg" onClick={onClose}>
      <div className="modal erin-modal mieter-modal wechsel-modal" onClick={(x) => x.stopPropagation()}>
        <div className="erin-kopf"><span className="erin-glocke"><ArrowLeftRight size={22} /></span>
          <div><h3>Mieterwechsel</h3><p className="muted small">Neuen Mieter ab einem Datum aktiv schalten. Der bisherige Vertrag endet am Vortag, die Sollstellungen werden ab dem Datum angepasst.</p></div></div>
        <div className="mieter-inhalt">
          {Schritt({ n: 1, titel: 'Einheit und bisheriger Mieter', children:
            <select value={altId ?? ''} onChange={(e) => { setAltId(Number(e.target.value) || null); setNeuVertrag(null); setD((x) => ({ ...x, kalt: '', nk: '', hk: '' })); }}>
              <option value="">Bitte wählen …</option>
              {vertraege.map((v) => <option key={v.id} value={v.id}>{v.einheit} – {v.mieter} (ab {datumT(v.beginn)}{v.ende ? ` bis ${datumT(v.ende)}` : ''})</option>)}
            </select> })}
          {Schritt({ n: 2, titel: 'Neuer Mieter gilt ab', children: <div className="row wechsel-datum">
            <DatumFeld value={ab} onChange={(e) => setAb(e.target.value)} />
            {plan && <span className="muted small">Der Vertrag von <b>{plan.alt.mieter}</b> endet am <b>{datumT(plan.altEnde)}</b>.</span>}
          </div> })}
          {Schritt({ n: 3, titel: 'Neuer Mieter', children: <>
            <div className="seg">
              <button type="button" className={modus === 'neu' ? 'on' : ''} onClick={() => setModus('neu')}>Neuen Mieter anlegen</button>
              <button type="button" className={modus === 'vorhanden' ? 'on' : ''} disabled={!andere.length} title={andere.length ? '' : 'In dieser Einheit gibt es keinen späteren Vertrag'}
                onClick={() => { setModus('vorhanden'); if (!neuVertrag && andere[0]) { setNeuVertrag(Number(andere[0].id)); } }}>Vorhandenen Vertrag aktiv schalten</button>
            </div>
            {modus === 'vorhanden'
              ? <select value={neuVertrag ?? ''} onChange={(e) => setNeuVertrag(Number(e.target.value) || null)}>
                  <option value="">Bitte wählen …</option>
                  {andere.map((v) => <option key={v.id} value={v.id}>{v.mieter} (bisher ab {datumT(v.beginn)}{v.ende ? ` bis ${datumT(v.ende)}` : ''})</option>)}
                </select>
              : <div className="mieter-raster">
                  <label><span>Vorname</span><input value={d.vorname} onChange={s('vorname')} /></label>
                  <label><span>Nachname</span><input value={d.nachname} onChange={s('nachname')} /></label>
                  <label className="breit2"><span>Firma (bei Gewerbe)</span><input value={d.firma} onChange={s('firma')} /></label>
                  <label><span>Kaltmiete / Monat</span><BetragFeld value={d.kalt} onChange={s('kalt')} /></label>
                  <label><span>NK-Vorauszahlung</span><BetragFeld value={d.nk} onChange={s('nk')} /></label>
                  <label><span>HK-Vorauszahlung</span><BetragFeld value={d.hk} onChange={s('hk')} /></label>
                  <label><span>Kaution</span><BetragFeld value={d.kaution} onChange={s('kaution')} /></label>
                  <label><span>Umsatzsteuer</span><select value={d.ust} onChange={s('ust')}><option value="0">keine</option><option value="7">7 %</option><option value="19">19 %</option></select></label>
                  <label className="breit2"><span>IBAN (erkennt seine Zahlungen)</span><input value={d.iban} onChange={s('iban')} placeholder="DE.." /></label>
                </div>}
          </> })}
          {Schritt({ n: 4, titel: 'Vorschau der Sollstellungen', children: <>
            {!plan && !fehler && <p className="muted small">Die Vorschau erscheint, sobald Mieter und Datum angegeben sind.</p>}
            {plan && !plan.mitSoll && <p className="muted small">Der Mieter zahlt an den Eigentümer, darum gibt es bei uns keine Sollstellungen. Es ändern sich nur die Vertragsdaten.</p>}
            {plan && plan.mitSoll && !plan.zeilen.length && <p className="muted small">Ab {monatT(abM)} gibt es noch keine Sollstellungen. Es ändern sich nur die Vertragsdaten; die Posten entstehen beim nächsten Stellen.</p>}
            {plan && plan.zeilen.length > 0 && <div className="wechsel-tabelle tablewrap"><table className="list">
              <thead><tr><th>Monat</th><th>Art</th><th className="num">{plan.alt.mieter} bisher</th><th className="num">danach</th><th className="num">{plan.neu.mieter} neu</th></tr></thead>
              <tbody>{monateP.map((m) => plan.zeilen.filter((z) => z.monat === m).map((z, i) => {
                const wechsel = m === abM && (z.altTage || z.neuTage);
                return <tr key={m + z.art} className={(wechsel ? 'wechsel-monat' : '') + (i === 0 ? ' erste' : '')}>
                  <td>{i === 0 ? <b>{monatT(m)}</b> : ''}{i === 0 && wechsel ? <span className="pill wechsel-pill">anteilig</span> : null}</td>
                  <td>{z.art}</td>
                  <td className="num">{z.altVorher === null ? <span className="muted">–</span> : eur(z.altVorher)}{z.altBezahlt > 0.005 ? <span className="pill bezahlt-pill" title="bereits bezahlt, bleibt unverändert">bezahlt</span> : null}</td>
                  <td className={'num' + (z.altVorher !== null && z.altNachher < z.altVorher - 0.005 ? ' weniger' : '')}>
                    {z.altNachher ? eur(z.altNachher) : z.altVorher !== null ? <span className="entfaellt">entfällt</span> : <span className="muted">–</span>}
                    {z.altTage ? <small className="muted"> {z.altTage}</small> : null}</td>
                  <td className="num neu">{z.neuNachher ? eur(z.neuNachher) : <span className="muted">–</span>}{z.neuTage ? <small className="muted"> {z.neuTage}</small> : null}</td>
                </tr>;
              }))}</tbody>
              <tfoot><tr><td colSpan={2}>Summe {monatT(monateP[0])} – {monatT(monateP[monateP.length - 1])}</td>
                <td className="num">{eur(summe(plan.zeilen, (z) => z.altVorher))}</td><td className="num">{eur(summe(plan.zeilen, (z) => z.altNachher))}</td>
                <td className="num">{eur(summe(plan.zeilen, (z) => z.neuNachher))}</td></tr></tfoot>
            </table></div>}
            {plan && plan.hinweise.length > 0 && <div className="wechsel-hinweise">
              <b><TriangleAlert size={15} /> Bereits bezahlt, wird nicht geändert</b>
              <ul>{plan.hinweise.map((h, i) => <li key={i}>{h}</li>)}</ul>
            </div>}
            {plan?.sperre && <p className="error">{plan.sperre}</p>}
          </> })}
        </div>
        {fehler && <p className="error" style={{ margin: '4px 22px' }}>{fehler}</p>}
        <div className="row end erin-fuss"><button onClick={onClose}>Abbrechen</button>
          <button className="primary" disabled={busy || !plan || !!plan.sperre} onClick={ausfuehren}><ArrowLeftRight size={16} />{busy ? 'Wird umgestellt …' : 'Mieterwechsel ausführen'}</button></div>
      </div>
    </div>
  );
}
