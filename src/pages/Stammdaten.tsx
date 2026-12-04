// Stammdaten der Liegenschaft, in vier Abschnitten:
//   1. Liegenschaftsinformationen (Adresse, Flächen, MEA, Einheiten mit Etage, m² und MEA)
//   2. Haustechnik (Heizanlage, Warmwasser, Baujahr der Anlage, Wartungsfirma)
//   3. Energieversorger Gas, Wasser, Strom (Versorger, Kunden- und Zählernummer, Kundenportal mit Zugang)
//   4. Ableseunternehmen (Kundennummer, Kundenportal mit Zugang, Ansprechpartner)
// Jedes Feld wird beim Verlassen gespeichert. Oben zeigen Kacheln, wie vollständig jeder Abschnitt ist.
// Passwörter liegen in der verschlüsselten Datenbank und sind nur nach Klick auf das Auge sichtbar.
import { useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, ExternalLink, Eye, EyeOff, Flame, Gauge, Building2, Zap } from 'lucide-react';
import { db, update, type Row } from '../db';
import { einheitLabel, HEIZUNGSARTEN, WARMWASSER } from '../db/labels';

type Art = 'gas' | 'wasser' | 'strom' | 'ablese';
const MEDIEN: { art: Art; titel: string }[] = [{ art: 'gas', titel: 'Gas' }, { art: 'wasser', titel: 'Wasser' }, { art: 'strom', titel: 'Strom' }];
const VERSORGER_FELDER = ['firma', 'kundennummer', 'zaehlernummer', 'portal', 'benutzer', 'passwort', 'ansprechpartner', 'notiz'] as const;
const zahlText = (v: unknown) => (v == null || v === '' ? '' : Number(v).toLocaleString('de-DE', { maximumFractionDigits: 3 }));
const zahlLesen = (s: string) => { const t = s.trim().replace(/\./g, '').replace(',', '.'); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : NaN; };
const gefuellt = (v: unknown) => v != null && String(v).trim() !== '';

/** Versorger einer Liegenschaft speichern (eine Zeile je Art) */
export async function versorgerSpeichern(objekt: number, art: Art, feld: string, wert: string | null) {
  if (!(VERSORGER_FELDER as readonly string[]).includes(feld)) throw new Error('Unbekanntes Feld');
  await db.execute(`INSERT INTO objekt_versorger (objekt_id, art, ${feld}, geaendert_am) VALUES ($1, $2, $3, datetime('now', 'localtime'))
    ON CONFLICT (objekt_id, art) DO UPDATE SET ${feld} = excluded.${feld}, geaendert_am = excluded.geaendert_am`, [objekt, art, wert]);
}

async function portalOeffnen(url: string) {
  const u = /^https?:\/\//i.test(url) ? url : 'https://' + url;
  if ('__TAURI_INTERNALS__' in window) { const { openUrl } = await import('@tauri-apps/plugin-opener'); await openUrl(u); }
  else window.open(u, '_blank', 'noopener');
}

export function StammdatenPage({ o, reload }: { o: Row; reload: () => void }) {
  const objekt = Number(o.id);
  const weg = o.verwaltungsart === 'WEG';
  const [einheiten, setEinheiten] = useState<Row[]>([]);
  const [versorger, setVersorger] = useState<Record<string, Row>>({});
  const [offen, setOffen] = useState<number[]>([1]);
  const [medium, setMedium] = useState<Art>('gas');
  const [info, setInfo] = useState('');
  const [fehler, setFehler] = useState('');
  const laden = async () => {
    setEinheiten(await db.select(`SELECT e.id, e.nummer, e.typ, e.lage, e.flaeche, e.mea, ${einheitLabel('e')} AS label FROM einheiten e WHERE e.objekt_id = $1 ORDER BY e.lfd_nr, e.nummer`, [objekt]));
    setVersorger(Object.fromEntries((await db.select('SELECT * FROM objekt_versorger WHERE objekt_id = $1', [objekt])).map((r) => [r.art, r])));
  };
  useEffect(() => { laden(); }, [objekt]);

  const gespeichert = (t: string) => { setFehler(''); setInfo(t); window.setTimeout(() => setInfo((x) => (x === t ? '' : x)), 2500); };
  const objektFeld = async (feld: string, wert: unknown, name: string) => {
    if ((o[feld] ?? null) === (wert ?? null)) return;
    try { await update('objekte', objekt, { [feld]: wert }); gespeichert(`${name} gespeichert.`); reload(); }
    catch (e: any) { setFehler('Speichern fehlgeschlagen: ' + (e?.message ?? e)); }
  };
  const einheitFeld = async (e: Row, feld: string, wert: unknown) => {
    if ((e[feld] ?? null) === (wert ?? null)) return;
    try { await update('einheiten', Number(e.id), { [feld]: wert }); gespeichert(`Einheit ${e.nummer} gespeichert.`); await laden(); reload(); }
    catch (x: any) { setFehler('Speichern fehlgeschlagen: ' + (x?.message ?? x)); }
  };
  const vFeld = async (art: Art, feld: string, wert: string) => {
    const w = wert.trim() || null;
    if ((versorger[art]?.[feld] ?? null) === w) return;
    try { await versorgerSpeichern(objekt, art, feld, w); gespeichert('Gespeichert.'); await laden(); }
    catch (x: any) { setFehler('Speichern fehlgeschlagen: ' + (x?.message ?? x)); }
  };

  // Vollständigkeit je Abschnitt
  const felder1 = [o.strasse, o.plz, o.ort, o.gesamt_flaeche, o.baujahr, ...(weg ? [o.gesamt_mea] : [])];
  const einhVoll = einheiten.filter((e) => gefuellt(e.lage) && gefuellt(e.flaeche) && (!weg || gefuellt(e.mea))).length;
  const v = (art: Art, f: string) => gefuellt(versorger[art]?.[f]);
  const medienVoll = MEDIEN.filter((m) => v(m.art, 'firma') && v(m.art, 'kundennummer')).length;
  const abschnitte = [
    { nr: 1, titel: 'Liegenschaftsinformationen', kurz: `Adresse, Fläche${weg ? ', MEA' : ''} und alle Einheiten mit Etage, m²${weg ? ' und MEA' : ''}`, icon: <Building2 size={20} />,
      stand: `${felder1.filter(gefuellt).length} von ${felder1.length} Feldern · ${einhVoll} von ${einheiten.length} Einheiten`,
      pct: (felder1.filter(gefuellt).length + einhVoll) / Math.max(1, felder1.length + einheiten.length) },
    { nr: 2, titel: 'Haustechnik', kurz: 'Heizanlage und Warmwasserbereitung', icon: <Flame size={20} />,
      stand: `${[o.heizungsart, o.warmwasser, o.heizung_baujahr, o.heizung_wartung].filter(gefuellt).length} von 4 Feldern`,
      pct: [o.heizungsart, o.warmwasser, o.heizung_baujahr, o.heizung_wartung].filter(gefuellt).length / 4 },
    { nr: 3, titel: 'Energieversorger', kurz: 'Gas, Wasser und Strom mit Kunden- und Zählernummer und Zugang', icon: <Zap size={20} />,
      stand: `${medienVoll} von 3 Versorgern`, pct: medienVoll / 3 },
    { nr: 4, titel: 'Ableseunternehmen', kurz: 'Kundennummer und Zugang zum Kundenportal', icon: <Gauge size={20} />,
      stand: v('ablese', 'firma') ? (v('ablese', 'kundennummer') ? 'vollständig' : 'Kundennummer fehlt') : 'noch leer',
      pct: (['firma', 'kundennummer', 'benutzer'] as const).filter((f) => v('ablese', f)).length / 3 },
  ];
  const umschalten = (nr: number) => setOffen((x) => (x.includes(nr) ? x.filter((n) => n !== nr) : [...x, nr]));
  const allesOffen = offen.length === 4;

  const inhalt: Record<number, ReactNode> = {
    1: <>
      <div className="sd-raster">
        <Feld label="Straße und Hausnummer" wert={o.strasse} onSave={(w) => objektFeld('strasse', w || null, 'Straße')} />
        <Feld label="PLZ" wert={o.plz} onSave={(w) => objektFeld('plz', w || null, 'PLZ')} />
        <Feld label="Ort" wert={o.ort} onSave={(w) => objektFeld('ort', w || null, 'Ort')} />
        <Feld label="Gesamtfläche (m²)" wert={zahlText(o.gesamt_flaeche)} zahl onSave={(w) => { const n = zahlLesen(w); if (Number.isNaN(n)) return setFehler('Die Fläche ist keine Zahl.'); objektFeld('gesamt_flaeche', n, 'Gesamtfläche'); }} />
        {weg && <Feld label="MEA gesamt" wert={zahlText(o.gesamt_mea)} zahl onSave={(w) => { const n = zahlLesen(w); if (Number.isNaN(n)) return setFehler('MEA ist keine Zahl.'); objektFeld('gesamt_mea', n, 'MEA gesamt'); }} />}
        <Feld label="Baujahr" wert={o.baujahr ?? ''} zahl onSave={(w) => { const n = zahlLesen(w); if (Number.isNaN(n)) return setFehler('Das Baujahr ist keine Zahl.'); objektFeld('baujahr', n, 'Baujahr'); }} />
      </div>
      <div className="sd-unterkopf"><b>Einheiten</b><span className="muted small">Einheiten anlegen und löschen unter „Übersicht & Einheiten“</span></div>
      {einheiten.length === 0 ? <p className="muted small">Noch keine Einheiten angelegt.</p> :
        <div className="tablewrap sd-einheiten"><table className="list">
          <thead><tr><th>Einheit</th><th>Lage / Etage</th><th className="num">Fläche m²</th>{weg && <th className="num">MEA</th>}</tr></thead>
          <tbody>{einheiten.map((e) => <tr key={`${e.id}-${e.lage}-${e.flaeche}-${e.mea}`}>
            <td><b>{e.label}</b><div className="muted small">{e.typ}</div></td>
            <td><Eingabe wert={e.lage ?? ''} label={`Lage ${e.nummer}`} placeholder="z. B. EG links" onSave={(w) => einheitFeld(e, 'lage', w.trim() || null)} /></td>
            <td className="num"><Eingabe zahl wert={zahlText(e.flaeche)} label={`Fläche ${e.nummer}`} onSave={(w) => { const n = zahlLesen(w); if (Number.isNaN(n)) return setFehler('Die Fläche ist keine Zahl.'); einheitFeld(e, 'flaeche', n); }} /></td>
            {weg && <td className="num"><Eingabe zahl wert={zahlText(e.mea)} label={`MEA ${e.nummer}`} onSave={(w) => { const n = zahlLesen(w); if (Number.isNaN(n)) return setFehler('MEA ist keine Zahl.'); einheitFeld(e, 'mea', n); }} /></td>}
          </tr>)}</tbody>
          <tfoot><tr><td colSpan={2}>Summe</td><td className="num">{zahlText(einheiten.reduce((a, e) => a + Number(e.flaeche ?? 0), 0))}</td>
            {weg && <td className="num">{zahlText(einheiten.reduce((a, e) => a + Number(e.mea ?? 0), 0))}</td>}</tr></tfoot>
        </table></div>}
    </>,
    2: <div className="sd-raster">
      <label className="sd-feld"><span>Heizanlage</span><select value={o.heizungsart ?? ''} onChange={(e) => objektFeld('heizungsart', e.target.value || null, 'Heizanlage')}>
        <option value="">– bitte wählen –</option>{HEIZUNGSARTEN.map((h) => <option key={h}>{h}</option>)}</select></label>
      <label className="sd-feld"><span>Warmwasser</span><select value={o.warmwasser ?? ''} onChange={(e) => objektFeld('warmwasser', e.target.value || null, 'Warmwasser')}>
        <option value="">– bitte wählen –</option>{WARMWASSER.map((h) => <option key={h}>{h}</option>)}</select></label>
      <Feld label="Baujahr der Anlage" wert={o.heizung_baujahr ?? ''} zahl placeholder="z. B. 2012" onSave={(w) => { const n = zahlLesen(w); if (Number.isNaN(n)) return setFehler('Das Baujahr ist keine Zahl.'); objektFeld('heizung_baujahr', n, 'Baujahr der Anlage'); }} />
      <Feld label="Wartungsfirma" wert={o.heizung_wartung} placeholder="Heizungsbauer" onSave={(w) => objektFeld('heizung_wartung', w.trim() || null, 'Wartungsfirma')} />
    </div>,
    3: <>
      <div className="seg sd-medien">{MEDIEN.map((m) => <button key={m.art} className={medium === m.art ? 'on' : ''} onClick={() => setMedium(m.art)}>
        {m.titel}{v(m.art, 'firma') && v(m.art, 'kundennummer') ? <Check size={13} /> : null}</button>)}</div>
      <Versorger key={medium} art={medium} titel={`${MEDIEN.find((m) => m.art === medium)!.titel}-Versorger`} r={versorger[medium]} zaehler onSave={(f, w) => vFeld(medium, f, w)} />
    </>,
    4: <Versorger art="ablese" titel="Ableseunternehmen" r={versorger.ablese} onSave={(f, w) => vFeld('ablese', f, w)} />,
  };

  return (
    <>
      <div className="page-head sd-kopf"><div><h1>Stammdaten der Liegenschaft</h1>
        <p className="muted">{[o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || o.name} · {o.verwaltungsart}{o.objekt_nr ? ` · H-ID ${o.objekt_nr}` : ''}. Jedes Feld wird beim Verlassen gespeichert.</p></div>
        <button onClick={() => setOffen(allesOffen ? [] : [1, 2, 3, 4])}>{allesOffen ? 'Alle zuklappen' : 'Alle aufklappen'}</button></div>
      <div className="sd-kacheln">{abschnitte.map((a, i) => (
        <button key={a.nr} className={'sd-kachel' + (offen.includes(a.nr) ? ' an' : '')} style={{ animationDelay: `${0.06 * i}s` }}
          onClick={() => { setOffen((x) => (x.includes(a.nr) ? x : [...x, a.nr])); window.setTimeout(() => document.getElementById(`sd-abschnitt-${a.nr}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); }}>
          <span className="sd-kachel-kopf"><span className="sd-nr">{a.icon}</span><span className="muted small">{a.stand}</span></span>
          <b>{a.nr}. {a.titel}</b>
          <span className="sd-balken"><span style={{ width: `${Math.round(a.pct * 100)}%` }} className={a.pct > 0.99 ? 'voll' : a.pct >= 0.5 ? 'halb' : ''} /></span>
        </button>))}</div>
      {info && <p className="info sd-info"><Check size={14} /> {info}</p>}
      {fehler && <p className="error">{fehler}</p>}
      {abschnitte.map((a, i) => (
        <section key={a.nr} id={`sd-abschnitt-${a.nr}`} className={'card sd-abschnitt' + (offen.includes(a.nr) ? ' offen' : '')} style={{ animationDelay: `${0.06 * i + 0.2}s` }}>
          <button className="sd-abschnitt-kopf" onClick={() => umschalten(a.nr)} aria-expanded={offen.includes(a.nr)}>
            <span className="sd-nr">{a.nr}</span>
            <span className="sd-titel"><b>{a.titel}</b><span className="muted small">{a.kurz}</span></span>
            <ChevronDown size={20} className="sd-pfeil" />
          </button>
          {offen.includes(a.nr) && <div className="sd-inhalt">{inhalt[a.nr]}</div>}
        </section>))}
    </>
  );
}

/** Versorger oder Ableseunternehmen: Firma, Nummern, Kundenportal mit Zugang */
function Versorger({ art, titel, r, zaehler, onSave }: { art: Art; titel: string; r?: Row; zaehler?: boolean; onSave: (feld: string, wert: string) => void }) {
  const [zeigen, setZeigen] = useState(false);
  const [kopiert, setKopiert] = useState('');
  const kopieren = async (t: string, was: string) => { try { await navigator.clipboard.writeText(t); setKopiert(was); window.setTimeout(() => setKopiert(''), 1800); } catch { /* ohne Zwischenablage */ } };
  return (
    <div className="sd-versorger" data-art={art}>
      <div className="sd-raster">
        <Feld label={titel} wert={r?.firma} placeholder="Name der Firma" onSave={(w) => onSave('firma', w)} />
        <Feld label={art === 'ablese' ? 'Kundennummer / Liegenschaftsnummer' : 'Kundennummer'} wert={r?.kundennummer} onSave={(w) => onSave('kundennummer', w)} />
        {zaehler && <Feld label="Zählernummer" wert={r?.zaehlernummer} onSave={(w) => onSave('zaehlernummer', w)} />}
        <label className="sd-feld"><span>Kundenportal (Internetadresse)</span>
          <span className="sd-mit-knopf"><Eingabe wert={r?.portal ?? ''} label={`Kundenportal ${titel}`} placeholder="https://…" onSave={(w) => onSave('portal', w)} />
            <button className="icon-btn" title="Kundenportal öffnen" aria-label="Kundenportal öffnen" disabled={!gefuellt(r?.portal)} onClick={() => portalOeffnen(String(r?.portal))}><ExternalLink size={16} /></button></span></label>
        <label className="sd-feld"><span>Benutzername</span>
          <span className="sd-mit-knopf"><Eingabe wert={r?.benutzer ?? ''} label={`Benutzername ${titel}`} onSave={(w) => onSave('benutzer', w)} />
            <button className="icon-btn" title={kopiert === 'b' ? 'Kopiert' : 'Benutzername kopieren'} aria-label="Benutzername kopieren" disabled={!gefuellt(r?.benutzer)} onClick={() => kopieren(String(r?.benutzer), 'b')}>{kopiert === 'b' ? <Check size={16} /> : <Copy size={16} />}</button></span></label>
        <label className="sd-feld"><span>Passwort</span>
          <span className="sd-mit-knopf"><Eingabe wert={r?.passwort ?? ''} label={`Passwort ${titel}`} typ={zeigen ? 'text' : 'password'} onSave={(w) => onSave('passwort', w)} />
            <button className="icon-btn" title={zeigen ? 'Passwort verbergen' : 'Passwort zeigen'} aria-label={zeigen ? 'Passwort verbergen' : 'Passwort zeigen'} onClick={() => setZeigen(!zeigen)}>{zeigen ? <EyeOff size={16} /> : <Eye size={16} />}</button>
            <button className="icon-btn" title={kopiert === 'p' ? 'Kopiert' : 'Passwort kopieren'} aria-label="Passwort kopieren" disabled={!gefuellt(r?.passwort)} onClick={() => kopieren(String(r?.passwort), 'p')}>{kopiert === 'p' ? <Check size={16} /> : <Copy size={16} />}</button></span></label>
        <Feld label="Ansprechpartner / Telefon" wert={r?.ansprechpartner} onSave={(w) => onSave('ansprechpartner', w)} />
        <Feld label="Notiz" wert={r?.notiz} onSave={(w) => onSave('notiz', w)} />
      </div>
      <p className="muted small">Passwörter liegen in der verschlüsselten NEOSS-Datenbank und sind nur nach Klick auf das Auge sichtbar.</p>
    </div>
  );
}

function Feld({ label, wert, onSave, zahl, placeholder }: { label: string; wert: unknown; onSave: (w: string) => void; zahl?: boolean; placeholder?: string }) {
  return <label className="sd-feld"><span>{label}</span><Eingabe wert={wert == null ? '' : String(wert)} label={label} zahl={zahl} placeholder={placeholder} onSave={onSave} /></label>;
}

/** Textfeld, das beim Verlassen (oder Enter) speichert, wenn sich etwas geändert hat */
function Eingabe({ wert, onSave, label, zahl, placeholder, typ }: { wert: string; onSave: (w: string) => void; label: string; zahl?: boolean; placeholder?: string; typ?: string }) {
  const [w, setW] = useState(wert);
  useEffect(() => { setW(wert); }, [wert]);
  return <input type={typ ?? 'text'} value={w} aria-label={label} placeholder={placeholder} className={zahl ? 'sd-zahl' : ''} autoComplete="off"
    onChange={(e) => setW(e.target.value)} onBlur={() => { if (w !== wert) onSave(w); }}
    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setW(wert); }} />;
}
