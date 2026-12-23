// Textfeld für E-Mails mit Format-Leiste wie in Outlook: Schrift, Größe, Fett, Kursiv, Unterstrichen, Farben,
// Listen, Einzug, Ausrichtung, Link, Bild, Tabelle, Linie, Formatierung löschen, Rückgängig.
// Der Inhalt ist HTML; für die Akte und die Vorlagen wird zusätzlich der reine Text geliefert.
import { useEffect, useRef, useState } from 'react';
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Highlighter, ImagePlus, IndentDecrease, IndentIncrease, Italic, Link2, List, ListOrdered,
  Minus, Redo2, RemoveFormatting, Strikethrough, Subscript, Superscript, Table, Type, Underline, Undo2,
} from 'lucide-react';
import { escHtml } from '../logic/ms365';

export const SCHRIFTEN = ['Aptos', 'Arial', 'Calibri', 'Georgia', 'Montserrat', 'Tahoma', 'Times New Roman', 'Verdana', 'Courier New'];
const GROESSEN: [string, string][] = [['1', '8'], ['2', '10'], ['3', '12'], ['4', '14'], ['5', '18'], ['6', '24'], ['7', '36']];
const FARBEN = ['#000000', '#444444', '#888888', '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#2980b9', '#8e44ad', '#8a5a2b'];
const MARKER = ['#fff59d', '#c8e6c9', '#bbdefb', '#f8bbd0', '#ffe0b2', 'transparent'];

/** Reiner Text → HTML (Absätze bleiben erhalten) */
export const textZuHtml = (t: string) => escHtml(t).replace(/\r?\n/g, '<br>');

/** HTML → reiner Text (für die Akte, Vorschau, Suche) */
export function htmlZuText(html: string): string {
  const d = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  d.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
  d.querySelectorAll('p, div, li, tr, h1, h2, h3, blockquote').forEach((b) => b.append('\n'));
  d.querySelectorAll('li').forEach((b) => b.prepend('• '));
  return (d.body.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

type Props = {
  /** Anfangsinhalt als HTML; ändert sich der Schlüssel, wird der Inhalt neu gesetzt (z. B. nach Wahl einer Vorlage) */
  html: string; schluessel: number;
  onChange: (html: string, text: string) => void;
  platzhalter?: string;
};

export function MailEditor({ html, schluessel, onChange, platzhalter }: Props) {
  const feld = useRef<HTMLDivElement>(null);
  const bild = useRef<HTMLInputElement>(null);
  const auswahl = useRef<Range | null>(null);
  const [pop, setPop] = useState<'' | 'farbe' | 'marker' | 'link' | 'tabelle'>('');
  const [link, setLink] = useState('');
  const [aktiv, setAktiv] = useState<Record<string, boolean>>({});
  const [schrift, setSchrift] = useState('');
  const [groesse, setGroesse] = useState('');
  const [leer, setLeer] = useState(!html);

  useEffect(() => {
    if (!feld.current) return;
    feld.current.innerHTML = html;
    setLeer(!htmlZuText(html));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nur bei neuem Schlüssel neu setzen, sonst springt der Cursor
  }, [schluessel]);

  useEffect(() => {
    // Format-Knöpfe zeigen den Stand an der Schreibmarke (wie in Outlook)
    const stand = () => {
      const s = document.getSelection();
      if (!s || !feld.current || !s.anchorNode || !feld.current.contains(s.anchorNode)) return;
      auswahl.current = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
      const q = (c: string) => { try { return document.queryCommandState(c); } catch { return false; } };
      setAktiv({ bold: q('bold'), italic: q('italic'), underline: q('underline'), strikeThrough: q('strikeThrough'), superscript: q('superscript'), subscript: q('subscript'),
        insertUnorderedList: q('insertUnorderedList'), insertOrderedList: q('insertOrderedList'),
        justifyLeft: q('justifyLeft'), justifyCenter: q('justifyCenter'), justifyRight: q('justifyRight'), justifyFull: q('justifyFull') });
      try {
        const f = String(document.queryCommandValue('fontName') ?? '').replace(/["']/g, '').split(',')[0].trim();
        setSchrift(SCHRIFTEN.find((x) => x.toLowerCase() === f.toLowerCase()) ?? '');
      } catch { setSchrift(''); }
    };
    document.addEventListener('selectionchange', stand);
    return () => document.removeEventListener('selectionchange', stand);
  }, []);

  function melden() {
    const h = feld.current?.innerHTML ?? '';
    const t = htmlZuText(h);
    setLeer(!t && !/<(img|table|hr)\b/i.test(h));
    onChange(h, t);
  }
  function zurueck() {
    feld.current?.focus();
    const r = auswahl.current, s = document.getSelection();
    if (r && s && feld.current?.contains(r.startContainer)) { s.removeAllRanges(); s.addRange(r); }
  }
  function befehl(c: string, wert?: string) {
    zurueck();
    document.execCommand('styleWithCSS', false, c === 'fontSize' ? 'false' : 'true');
    document.execCommand(c, false, wert);
    setPop('');
    melden();
  }
  function einfuegen(h: string) { zurueck(); document.execCommand('insertHTML', false, h); setPop(''); melden(); }

  async function bildDazu(f: FileList | null) {
    const x = f?.[0];
    if (bild.current) bild.current.value = '';
    if (!x || !/^image\//.test(x.type)) return;
    if (x.size > 1024 * 1024) { alertText('Das Bild ist größer als 1 MB. Bitte ein kleineres Bild wählen.'); return; }
    const url = await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(x); });
    einfuegen(`<img src="${url}" alt="${escHtml(x.name)}" style="max-width:100%">`);
  }
  const [meldung, setMeldung] = useState('');
  const alertText = (t: string) => { setMeldung(t); setTimeout(() => setMeldung(''), 4000); };

  function linkSetzen() {
    let u = link.trim();
    if (!u) return;
    if (!/^(https?:|mailto:)/i.test(u)) u = /@/.test(u) && !/\//.test(u) ? `mailto:${u}` : `https://${u}`;
    zurueck();
    const s = document.getSelection();
    if (s && s.isCollapsed) einfuegen(`<a href="${escHtml(u)}">${escHtml(link.trim())}</a>`);
    else befehl('createLink', u);
    setLink('');
  }
  function tabelle(z: number, sp: number) {
    const zelle = '<td style="border:1px solid #bbb;padding:4px 8px;min-width:60px">&nbsp;</td>';
    einfuegen(`<table style="border-collapse:collapse;margin:6px 0">${Array.from({ length: z }, () => `<tr>${zelle.repeat(sp)}</tr>`).join('')}</table><br>`);
  }

  const K = ({ c, t, children, wert }: { c: string; t: string; children: React.ReactNode; wert?: string }) => (
    <button type="button" className={'me-k' + (aktiv[c] ? ' an' : '')} title={t} aria-label={t} aria-pressed={!!aktiv[c]}
      onMouseDown={(x) => x.preventDefault()} onClick={() => befehl(c, wert)}>{children}</button>);

  return (
    <div className="me">
      <div className="me-leiste" role="toolbar" aria-label="Text formatieren">
        <button type="button" className="me-k" title="Rückgängig (⌘Z)" aria-label="Rückgängig" onMouseDown={(x) => x.preventDefault()} onClick={() => befehl('undo')}><Undo2 size={15} /></button>
        <button type="button" className="me-k" title="Wiederholen" aria-label="Wiederholen" onMouseDown={(x) => x.preventDefault()} onClick={() => befehl('redo')}><Redo2 size={15} /></button>
        <span className="me-tr" />
        <select className="me-schrift" title="Schriftart" value={schrift} onMouseDown={() => zurueck()} onChange={(x) => { setSchrift(x.target.value); befehl('fontName', x.target.value); }}>
          <option value="">Schriftart</option>{SCHRIFTEN.map((s) => <option key={s} value={s} style={{ fontFamily: s }}>{s}</option>)}
        </select>
        <select className="me-groesse" title="Schriftgröße" value={groesse} onChange={(x) => { setGroesse(x.target.value); befehl('fontSize', x.target.value); }}>
          <option value="">Größe</option>{GROESSEN.map(([w, pt]) => <option key={w} value={w}>{pt}</option>)}
        </select>
        <span className="me-tr" />
        <K c="bold" t="Fett (⌘B)"><Bold size={15} /></K>
        <K c="italic" t="Kursiv (⌘I)"><Italic size={15} /></K>
        <K c="underline" t="Unterstrichen (⌘U)"><Underline size={15} /></K>
        <K c="strikeThrough" t="Durchgestrichen"><Strikethrough size={15} /></K>
        <K c="superscript" t="Hochgestellt"><Superscript size={15} /></K>
        <K c="subscript" t="Tiefgestellt"><Subscript size={15} /></K>
        <span className="me-menue">
          <button type="button" className="me-k" title="Hervorheben" aria-label="Hervorheben" onMouseDown={(x) => x.preventDefault()} onClick={() => setPop(pop === 'marker' ? '' : 'marker')}><Highlighter size={15} /></button>
          {pop === 'marker' && <div className="me-pop me-farben">{MARKER.map((f) => <button type="button" key={f} title={f === 'transparent' ? 'Keine Hervorhebung' : f} className={f === 'transparent' ? 'ohne' : ''} style={{ background: f }} onMouseDown={(x) => x.preventDefault()} onClick={() => befehl('hiliteColor', f)} />)}</div>}
        </span>
        <span className="me-menue">
          <button type="button" className="me-k" title="Schriftfarbe" aria-label="Schriftfarbe" onMouseDown={(x) => x.preventDefault()} onClick={() => setPop(pop === 'farbe' ? '' : 'farbe')}><Type size={15} /></button>
          {pop === 'farbe' && <div className="me-pop me-farben">{FARBEN.map((f) => <button type="button" key={f} title={f} style={{ background: f }} onMouseDown={(x) => x.preventDefault()} onClick={() => befehl('foreColor', f)} />)}</div>}
        </span>
        <span className="me-tr" />
        <K c="insertUnorderedList" t="Aufzählung"><List size={15} /></K>
        <K c="insertOrderedList" t="Nummerierung"><ListOrdered size={15} /></K>
        <K c="outdent" t="Einzug verkleinern"><IndentDecrease size={15} /></K>
        <K c="indent" t="Einzug vergrößern"><IndentIncrease size={15} /></K>
        <span className="me-tr" />
        <K c="justifyLeft" t="Linksbündig"><AlignLeft size={15} /></K>
        <K c="justifyCenter" t="Zentriert"><AlignCenter size={15} /></K>
        <K c="justifyRight" t="Rechtsbündig"><AlignRight size={15} /></K>
        <K c="justifyFull" t="Blocksatz"><AlignJustify size={15} /></K>
        <span className="me-tr" />
        <span className="me-menue">
          <button type="button" className="me-k" title="Link einfügen" aria-label="Link einfügen" onMouseDown={(x) => x.preventDefault()} onClick={() => setPop(pop === 'link' ? '' : 'link')}><Link2 size={15} /></button>
          {pop === 'link' && <form className="me-pop me-link" onSubmit={(x) => { x.preventDefault(); linkSetzen(); }}>
            <input autoFocus placeholder="www.beispiel.de oder name@firma.de" value={link} onChange={(x) => setLink(x.target.value)} />
            <button type="submit" className="primary small-btn">Einfügen</button></form>}
        </span>
        <button type="button" className="me-k" title="Bild einfügen" aria-label="Bild einfügen" onMouseDown={(x) => x.preventDefault()} onClick={() => bild.current?.click()}><ImagePlus size={15} /></button>
        <input ref={bild} type="file" accept="image/png,image/jpeg,image/gif" hidden onChange={(x) => bildDazu(x.target.files)} />
        <span className="me-menue">
          <button type="button" className="me-k" title="Tabelle einfügen" aria-label="Tabelle einfügen" onMouseDown={(x) => x.preventDefault()} onClick={() => setPop(pop === 'tabelle' ? '' : 'tabelle')}><Table size={15} /></button>
          {pop === 'tabelle' && <div className="me-pop me-tabellen">{[[2, 2], [3, 2], [3, 3], [4, 3], [5, 4]].map(([z, s]) =>
            <button type="button" key={`${z}x${s}`} onMouseDown={(x) => x.preventDefault()} onClick={() => tabelle(z, s)}>{z} Zeilen × {s} Spalten</button>)}</div>}
        </span>
        <button type="button" className="me-k" title="Horizontale Linie" aria-label="Horizontale Linie" onMouseDown={(x) => x.preventDefault()} onClick={() => einfuegen('<hr>')}><Minus size={15} /></button>
        <K c="removeFormat" t="Formatierung löschen"><RemoveFormatting size={15} /></K>
      </div>
      {meldung && <p className="info mail-fehler me-meldung">{meldung}</p>}
      <div ref={feld} className={'mail-text me-feld' + (leer ? ' leer' : '')} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true"
        aria-label="Text der E-Mail" data-platzhalter={platzhalter ?? 'Text der E-Mail'} onInput={melden} onBlur={melden}
        onKeyDown={(x) => { if (x.key === 'Tab' && !x.shiftKey && (aktiv.insertUnorderedList || aktiv.insertOrderedList)) { x.preventDefault(); befehl('indent'); } }} />
    </div>
  );
}
