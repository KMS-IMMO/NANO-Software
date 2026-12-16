// Schreiben je Liegenschaft: Briefe auf dem KMS-Briefpapier anlegen, mit Vorschau, als PDF in der Ablage der Liegenschaft
// (Dokumente › Schreiben) speichern, drucken oder als E-Mail senden. Serienbrief an alle Eigentümer oder alle Mieter.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FileDown, Mail, PenLine, Plus, Printer, Save, Trash2 } from 'lucide-react';
import { db, type Row } from '../db';
import { loeschen } from '../db/papierkorb';
import { datum } from '../components/EntityTable';
import { DatumFeld } from '../components/DatumFeld';
import { PdfSeiten, pdfDrucken } from '../components/PdfVorschau';
import { MailFenster, type MailStart } from '../components/MailFenster';
import { absender, type Absender } from '../lib/pdf';
import { oeffnen, speichern } from '../lib/dateien';
import { fuellen } from '../logic/ms365';
import {
  EMPFAENGER_ARTEN, SCHREIBEN_FELDER, VORGABE_TEXT, empfaengerLaden, empfaengerText, personenDerLiegenschaft, schreibenListe, schreibenPdf,
  schreibenSpeichern, vorlageAlsBrief, type Empfaenger, type Schreiben,
} from '../logic/schreiben';
import { heuteLokal } from '../lib/heute';

const heute = () => heuteLokal();

export function SchreibenBereich({ objektId, objektName, weg, rest }: { objektId: number; objektName: string; weg: boolean; rest: string[] }) {
  const [liste, setListe] = useState<Row[]>([]);
  const [offen, setOffen] = useState<Schreiben | null>(null);
  const [info, setInfo] = useState('');
  const laden = async () => setListe(await schreibenListe(objektId));
  useEffect(() => { laden(); }, [objektId]);
  // Direkt ein Schreiben öffnen: /objekte/:id/schreiben/:sid
  useEffect(() => {
    const sid = Number(rest[1]);
    if (sid) db.select('SELECT * FROM schreiben WHERE id = $1 AND objekt_id = $2', [sid, objektId]).then((r) => r[0] && setOffen(r[0] as Schreiben));
  }, [rest[1], objektId]);

  const neu = () => { setInfo(''); setOffen({ objekt_id: objektId, datum: heute(), betreff: '', text: VORGABE_TEXT, empfaenger: weg ? 'eigentuemer' : 'person', gruss: 1 }); };

  async function weg_(r: Row) {
    if (!window.confirm(`Schreiben „${r.betreff || 'ohne Betreff'}“ vom ${datum(r.datum)} löschen? Es liegt danach 30 Tage im Papierkorb. Eine schon abgelegte PDF bleibt in den Dokumenten.`)) return;
    await loeschen('schreiben', r.id, 'Schreiben', `${r.betreff || 'ohne Betreff'} (${objektName})`);
    setInfo('Schreiben gelöscht (im Papierkorb).'); laden();
  }

  if (offen) return <SchreibenEditor start={offen} objektName={objektName} weg={weg} onZurueck={(m) => { setOffen(null); setInfo(m ?? ''); laden(); }} />;

  return (
    <>
      <div className="page-head"><h1 className="title-ico"><PenLine size={26} />Schreiben</h1>
        <p className="muted">Briefe für {objektName} auf dem KMS-Briefpapier: an eine Person, einen Dienstleister, eine freie Anschrift oder als Serienbrief an alle Eigentümer oder Mieter.</p></div>
      <section className="card">
        <div className="card-head"><h2 style={{ margin: 0 }}>Schreiben dieser Liegenschaft ({liste.length})</h2>
          <button className="primary" id="schreiben-neu" onClick={neu}><Plus size={15} />Neues Schreiben</button></div>
        {info && <p className="info">{info}</p>}
        {liste.length === 0 ? <p className="muted">Noch keine Schreiben. Mit „Neues Schreiben“ legst du das erste an.</p> : (
          <table className="list schreiben-liste">
            <thead><tr><th>Datum</th><th>Betreff</th><th>An</th><th>Status</th><th /></tr></thead>
            <tbody>{liste.map((r) => (
              <tr key={r.id} className="klickbar" onClick={() => { setInfo(''); setOffen(r as Schreiben); }}>
                <td>{datum(r.datum)}</td>
                <td><b>{r.betreff || <span className="muted">ohne Betreff</span>}</b></td>
                <td>{empfaengerText(r)}</td>
                <td><span className={'pill ' + (r.pfad ? 'st-beglichen' : 'st-offen')}>{r.pfad ? 'PDF erstellt' : 'Entwurf'}</span></td>
                <td className="actions nowrap" onClick={(e) => e.stopPropagation()}>
                  {r.pfad && <button className="link" onClick={() => oeffnen(r.pfad)}>PDF öffnen</button>}{' '}
                  <button className="link danger-link" title="Schreiben löschen" onClick={() => weg_(r)}><Trash2 size={14} /></button>
                </td>
              </tr>))}</tbody>
          </table>)}
      </section>
    </>
  );
}

function SchreibenEditor({ start, objektName, weg, onZurueck }: { start: Schreiben; objektName: string; weg: boolean; onZurueck: (info?: string) => void }) {
  const [s, setS] = useState<Schreiben>({ ...start, gruss: start.gruss ?? 1 });
  const [personen, setPersonen] = useState<Row[]>([]);
  const [firmen, setFirmen] = useState<Row[]>([]);
  const [vorlagen, setVorlagen] = useState<Row[]>([]);
  const [empf, setEmpf] = useState<Empfaenger[]>([]);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [abs, setAbs] = useState<Absender | null>(null);
  const [busy, setBusy] = useState('');
  const [info, setInfo] = useState('');
  const [mail, setMail] = useState<MailStart | null>(null);
  const [geaendert, setGeaendert] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    personenDerLiegenschaft(s.objekt_id).then(setPersonen);
    db.select('SELECT id, name, gewerk FROM firmen ORDER BY name').then(setFirmen);
    db.select('SELECT * FROM mail_vorlagen ORDER BY name').then(setVorlagen);
    absender().then(setAbs);
  }, [s.objekt_id]);

  // Empfänger und Vorschau (erster Brief) neu, kurz nach der letzten Änderung
  useEffect(() => {
    if (!abs) return;
    let aktiv = true;
    const t = setTimeout(async () => {
      const e = await empfaengerLaden(s);
      if (!aktiv) return;
      setEmpf(e);
      const r = await schreibenPdf(s, { abs, empfaenger: e, nur: 1 });
      if (aktiv) setBytes(r.bytes);
    }, 450);
    return () => { aktiv = false; clearTimeout(t); };
  }, [s, abs]);

  const set = (p: Partial<Schreiben>) => { setS((x) => ({ ...x, ...p })); setGeaendert(true); setInfo(''); };
  const arten = useMemo(() => EMPFAENGER_ARTEN.filter((a) => a.wert !== 'eigentuemer' || weg || personen.some((p) => String(p.rolle).startsWith('Eigentümer'))), [weg, personen]);

  function feldEinsetzen(f: string) {
    const el = textRef.current, t = s.text ?? '';
    const pos = el ? el.selectionStart : t.length;
    set({ text: t.slice(0, pos) + `{${f}}` + t.slice(el ? el.selectionEnd : t.length) });
    setTimeout(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = pos + f.length + 2; } }, 0);
  }
  function vorlageNehmen(id: string) {
    const v = vorlagen.find((x) => String(x.id) === id);
    if (!v) return;
    const leer = !String(s.text ?? '').replace(VORGABE_TEXT, '').trim() && !s.betreff?.trim();
    if (!leer && !window.confirm(`Betreff und Text durch die Vorlage „${v.name}“ ersetzen?`)) return;
    set({ betreff: v.betreff ?? '', text: vorlageAlsBrief(v.text ?? '') });
  }

  async function sichern(mitPdf = false): Promise<Schreiben | null> {
    if (!s.datum) { setInfo('Bitte ein Datum eintragen.'); return null; }
    const neu = { ...s };
    neu.id = await schreibenSpeichern(neu);
    setS(neu); setGeaendert(false);
    if (!mitPdf) setInfo('Gespeichert.');
    return neu;
  }

  async function pdfErstellen() {
    if (!empf.length) { setInfo('Bitte zuerst einen Empfänger wählen.'); return; }
    setBusy('pdf');
    try {
      const x = await sichern(true); if (!x) return;
      const r = await schreibenPdf(x, { abs: abs ?? undefined });
      const an = empf.length > 1 ? (x.empfaenger === 'mieter' ? 'alle Mieter' : 'alle Eigentümer') : empf[0].name;
      const betreff = fuellen(x.betreff?.trim() || 'Schreiben', { Sachbearbeiter: abs?.unterschrift?.name || abs?.name || '', ...empf[0].werte });
      const pfad = await speichern(r.bytes, `${x.datum} ${betreff} an ${an}.pdf`, { bezug: 'Objekt', bezugId: x.objekt_id, ordner: [objektName, 'Schreiben'] });
      const fertig = { ...x, pfad };
      await schreibenSpeichern(fertig); setS(fertig); setGeaendert(false);
      setInfo(`${r.anzahl > 1 ? `${r.anzahl} Briefe` : 'Brief'} als PDF abgelegt unter Dokumente › Schreiben: ${pfad}`);
      oeffnen(pfad);
    } catch (e: any) { setInfo('Fehler: ' + (e?.message ?? e)); } finally { setBusy(''); }
  }

  async function drucken() {
    if (!empf.length) { setInfo('Bitte zuerst einen Empfänger wählen.'); return; }
    setBusy('druck');
    try { const r = await schreibenPdf(s, { abs: abs ?? undefined }); await pdfDrucken(r.bytes, `${s.betreff || 'Schreiben'}.pdf`); }
    catch (e: any) { setInfo('Fehler: ' + (e?.message ?? e)); } finally { setBusy(''); }
  }

  async function alsMail() {
    const e = empf[0];
    if (!e) return;
    setBusy('mail');
    try {
      const x = await sichern(true); if (!x) return;
      const r = await schreibenPdf(x, { abs: abs ?? undefined });
      const name = `${x.datum} ${x.betreff?.trim() || 'Schreiben'}.pdf`;
      setMail({ an: e.email ? `${e.name} <${e.email}>` : '', betreff: x.betreff ?? '', text: `${e.werte.Briefanrede},\n\nanbei erhalten Sie unser Schreiben als PDF.\n\nMit freundlichen Grüßen\n`,
        dateien: [{ name, bytes: r.bytes }], akte: e.person_id ? { person_id: e.person_id, objekt_id: x.objekt_id, name: e.name } : { objekt_id: x.objekt_id, name: e.name } });
      if (!e.email) setInfo(`Für ${e.name} ist keine E-Mail-Adresse hinterlegt. Bitte im Fenster eintragen.`);
    } finally { setBusy(''); }
  }

  const serie = s.empfaenger === 'eigentuemer' || s.empfaenger === 'mieter';
  const gruppen = ['Eigentümer', 'Mieter', 'Eigentümer des Hauses'].map((g) => ({ g, l: personen.filter((p) => p.rolle === g) })).filter((x) => x.l.length);

  return (
    <>
      <div className="page-head">
        <button className="link" onClick={() => { if (!geaendert || window.confirm('Änderungen verwerfen?')) onZurueck(); }}><ArrowLeft size={15} />Alle Schreiben</button>
        <h1 className="title-ico"><PenLine size={26} />{s.id ? 'Schreiben bearbeiten' : 'Neues Schreiben'}</h1>
      </div>
      <div className="schreiben-editor">
        <section className="card schreiben-form">
          <div className="form">
            <label><span>An</span>
              <div className="seg schreiben-art">{arten.map((a) => (
                <button key={a.wert} type="button" className={s.empfaenger === a.wert ? 'on' : ''} onClick={() => set({ empfaenger: a.wert })}>{a.label}</button>))}</div>
            </label>
            {s.empfaenger === 'person' && <label><span>Person</span>
              <select id="schreiben-person" value={s.person_id ?? ''} onChange={(e) => set({ person_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Bitte wählen …</option>
                {gruppen.map(({ g, l }) => <optgroup key={g} label={g}>{l.map((p) => <option key={g + p.id} value={p.id}>{p.name}{p.einheiten ? ` (${String(p.einheiten).split(',').join(', ')})` : ''}</option>)}</optgroup>)}
              </select></label>}
            {s.empfaenger === 'firma' && <label><span>Dienstleister</span>
              <select id="schreiben-firma" value={s.firma_id ?? ''} onChange={(e) => set({ firma_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Bitte wählen …</option>
                {firmen.map((f) => <option key={f.id} value={f.id}>{f.name}{f.gewerk ? ` (${f.gewerk})` : ''}</option>)}
              </select></label>}
            {s.empfaenger === 'frei' && <label><span>Anschrift (eine Zeile je Zeile)</span>
              <textarea id="schreiben-anschrift" rows={4} placeholder={'Stadt Köln\nAmt für Wohnungswesen\nWilly-Brandt-Platz 2\n50679 Köln'} value={s.anschrift ?? ''} onChange={(e) => set({ anschrift: e.target.value })} /></label>}
            {serie && <p className="schreiben-serie small">{empf.length
              ? <>Serienbrief: <b>{empf.length} Briefe</b>, je einer an {empf.slice(0, 4).map((e) => e.name).join(', ')}{empf.length > 4 ? ` und ${empf.length - 4} weitere` : ''}. Die Vorschau zeigt den ersten.</>
              : <>In dieser Liegenschaft gibt es zurzeit keine {s.empfaenger === 'mieter' ? 'Mieter mit laufendem Mietvertrag' : 'Eigentümer'}.</>}</p>}
            <div className="form f2">
              <label><span>Datum</span><DatumFeld value={s.datum} onChange={(e) => set({ datum: e.target.value })} /></label>
              <label><span>Textvorlage einsetzen</span>
                <select value="" onChange={(e) => vorlageNehmen(e.target.value)}>
                  <option value="">– keine –</option>
                  {vorlagen.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select></label>
            </div>
            <label><span>Betreff</span><input id="schreiben-betreff" placeholder="z. B. Treppenhausreinigung ab Januar 2027" value={s.betreff ?? ''} onChange={(e) => set({ betreff: e.target.value })} /></label>
            <label><span>Text</span><textarea id="schreiben-text" ref={textRef} rows={14} value={s.text ?? ''} onChange={(e) => set({ text: e.target.value })} /></label>
            <p className="small muted" style={{ margin: 0 }}>Felder für jeden Empfänger: {SCHREIBEN_FELDER.map((f) => <code key={f} className="tv-feld" onClick={() => feldEinsetzen(f)}>{`{${f}}`}</code>)}</p>
            <label className="check"><input type="checkbox" checked={!!s.gruss} onChange={(e) => set({ gruss: e.target.checked ? 1 : 0 })} /> „Mit freundlichen Grüßen“ und Unterschrift anfügen</label>
          </div>
          {info && <p className="info">{info}</p>}
          <div className="row end schreiben-knoepfe">
            <button onClick={() => sichern()} disabled={!!busy}><Save size={15} />Speichern</button>
            <button onClick={drucken} disabled={!!busy || !empf.length}><Printer size={15} />Drucken</button>
            {!serie && <button onClick={alsMail} disabled={!!busy || !empf.length} title="Über Outlook senden, das PDF hängt an"><Mail size={15} />Als E-Mail</button>}
            <button className="primary" id="schreiben-pdf" onClick={pdfErstellen} disabled={!!busy || !empf.length}><FileDown size={15} />{busy === 'pdf' ? 'Wird erstellt …' : serie && empf.length > 1 ? `${empf.length} Briefe als PDF ablegen` : 'PDF erstellen und ablegen'}</button>
          </div>
          {s.pfad && <p className="muted small">Zuletzt abgelegt: <button className="link" onClick={() => oeffnen(s.pfad!)}>{String(s.pfad).split(/[\\/]/).pop()}</button></p>}
        </section>
        <section className="card schreiben-vorschau">
          <div className="card-head"><h2 style={{ margin: 0 }}>Vorschau auf dem Briefpapier</h2>{empf[0] && <span className="muted small">an {empf[0].name}</span>}</div>
          <PdfSeiten bytes={bytes} />
        </section>
      </div>
      {mail && <MailFenster start={mail} onClose={() => setMail(null)} onGesendet={setInfo} />}
    </>
  );
}
