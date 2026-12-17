// Briefvorlage (angelehnt an DIN 5008) für Mahnungen und Abrechnungen.
import { jsPDF } from 'jspdf';
import autoTable, { type RowInput } from 'jspdf-autotable';
import { db } from '../db';
import { briefpapierLaden, type Briefpapier } from './briefpapier';
import { unterschriftLaden, type Unterschrift } from './unterschrift';
import { logoPng } from '../components/logoPfade';
import { SCHRIFT, pdfSchriftLaden, schriftEinbinden } from './pdfSchrift';
import { summeTeile, zahlungText, zahlungVerrechnung, zahlungenBuendeln } from '../logic/zahlungGruppen';

export interface Absender { name: string; strasse?: string; plz?: string; ort?: string; telefon?: string; email?: string; ustId?: string; briefpapier?: Briefpapier | null; unterschrift?: Unterschrift | null; logo?: string | null }

export async function absender(): Promise<Absender> {
  await pdfSchriftLaden();
  const e = Object.fromEntries((await db.select('SELECT * FROM einstellungen')).map((r) => [r.schluessel, r.wert ?? '']));
  return { name: e.firma_name || 'KMS Immobilien', strasse: e.firma_strasse, plz: e.firma_plz, ort: e.firma_ort, telefon: e.firma_telefon, email: e.firma_email, ustId: e.firma_ust_id,
    briefpapier: await briefpapierLaden().catch(() => null), unterschrift: await unterschriftLaden().catch(() => null), logo: await logoPng(1200).catch(() => null) };
}

export const geld = (n: number) => (Math.abs(n) < 0.005 ? 0 : n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
export const dDatum = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Farben für Abrechnungsergebnisse (PDF bleibt hell): Nachzahlung rot, Guthaben grün */
export const ROT: [number, number, number] = [192, 57, 43], GRUEN: [number, number, number] = [46, 125, 50];
/** Farbe einer Ergebniszeile nach ihrer Bezeichnung („Nachzahlung …“, „Guthaben …“, „Nachschuss …“, „Erstattung …“, „Überschuss“, „Fehlbetrag“) */
function ergebnisFarbe(raw: unknown): [number, number, number] | null {
  const erste = Array.isArray(raw) ? raw[0] : null;
  const t = String(erste && typeof erste === 'object' && 'content' in (erste as object) ? (erste as { content: unknown }).content : erste ?? '').trim();
  if (/^(Nachzahlung|Nachschuss|Fehlbetrag)\b/.test(t)) return ROT;
  if (/^(Guthaben|Erstattung|Überschuss)(\s|$|\()/.test(t) && !t.includes('/')) return GRUEN;
  return null;
}
/** Betrag als farbige Tabellenzelle: positiv = Forderung/Nachzahlung (rot), negativ = Guthaben (grün) */
export const saldoZelle = (wert: number, text: string) => ({ content: text, styles: { textColor: wert > 0.005 ? ROT : wert < -0.005 ? GRUEN : 0 } as never });

/** Helles N+C-Design (Stand 16.11.2026): Tabellenkopf weiß mit Goldlinien, zarte Zebra-Zeilen, Summenzeile mit dunkler Linie */
const GOLD: [number, number, number] = [176, 138, 74], GOLD_DUNKEL: [number, number, number] = [147, 115, 59], LINIE: [number, number, number] = [232, 228, 220];
const KOPF_STIL = { fillColor: [255, 255, 255] as [number, number, number], textColor: GOLD_DUNKEL, fontStyle: 'bold' as const, lineColor: GOLD, lineWidth: { top: 0.35, bottom: 0.35, left: 0, right: 0 } };
const ZEILE_STIL = { lineColor: LINIE, lineWidth: { bottom: 0.15, top: 0, left: 0, right: 0 } };
const FUSS_STIL = { fillColor: [255, 255, 255] as [number, number, number], textColor: [31, 35, 40] as [number, number, number], fontStyle: 'bold' as const, lineColor: [31, 35, 40] as [number, number, number], lineWidth: { top: 0.45, bottom: 0, left: 0, right: 0 } };
const ZEBRA = { fillColor: [247, 246, 243] as [number, number, number] };

export class Brief {
  doc = new jsPDF({ unit: 'mm', format: 'a4' });
  y = 0;
  abs: Absender;
  private seiten = 0;
  private naechsteErste = false;
  constructor(abs: Absender) {
    this.abs = abs;
    schriftEinbinden(this.doc);
    const bp = abs.briefpapier;
    if (bp) {
      // Briefpapier liegt unter dem Text: beim Anlegen jeder Seite zuerst das Bild zeichnen
      this.hintergrund(bp.erste, 'bp-erste');
      (this.doc as any).internal.events.subscribe('addPage', () => {
        const erste = this.naechsteErste; this.naechsteErste = false;
        if (erste) this.hintergrund(bp.erste, 'bp-erste');
        else if (bp.folge) this.hintergrund(bp.folge, 'bp-folge');
      });
    }
  }

  private hintergrund(bild: string, alias: string) {
    this.doc.addImage(bild, 'JPEG', 0, 0, 210, 297, alias, 'FAST');
  }

  /** Unterer Rand (mm vom Seitenende), oberer Rand auf Folgeseiten */
  get grenzeUnten() { return 297 - (this.abs.briefpapier?.unten ?? 27); }
  get obenFolge() { return this.abs.briefpapier?.obenFolge ?? 25; }

  /** Weiteren Brief im selben Dokument beginnen (für eine Gesamtvorschau aller Abrechnungen) */
  neuerBrief() {
    if (this.seiten++ > 0) { this.naechsteErste = true; this.doc.addPage(); this.y = 0; }
    return this;
  }

  /** Schriftzug „ENTWURF“ quer über alle Seiten, solange die Abrechnung nicht abgeschlossen ist */
  entwurf(text = 'ENTWURF') {
    const d = this.doc, n = d.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      d.setPage(i); d.setFont(SCHRIFT(), 'bold'); d.setFontSize(80); d.setTextColor(225, 215, 200);
      d.text(text, 105, 170, { align: 'center', angle: 35 });
    }
    d.setTextColor(0); d.setFont(SCHRIFT(), 'normal'); d.setFontSize(10.5);
    return this;
  }

  kopf(empfaenger: string[], datum: string, ort?: string) {
    const d = this.doc;
    const bp = this.abs.briefpapier;
    if (!bp || bp.kopfDrucken) {
      this.firmenkopf();
      d.setFont(SCHRIFT(), 'normal'); d.setFontSize(8.5); d.setTextColor(90);
      const zeile = [this.abs.strasse, [this.abs.plz, this.abs.ort].filter(Boolean).join(' '), this.abs.telefon, this.abs.email, this.abs.ustId && `USt-IdNr. ${this.abs.ustId}`].filter(Boolean).join(' · ');
      if (zeile) d.text(zeile, 20, 25);
    }
    d.setFont(SCHRIFT(), 'normal'); d.setTextColor(90);
    // Rücksendeangabe und Anschriftfeld (Fensterumschlag DIN lang); beim Briefpapier steht die Rücksendeangabe meist schon drauf
    d.setFontSize(7); if (!bp || bp.kopfDrucken) d.text([this.abs.name, this.abs.strasse, [this.abs.plz, this.abs.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '), 20, 47);
    d.setTextColor(0); d.setFontSize(10.5);
    d.text(empfaenger.filter(Boolean), 20, 55);
    d.text(`${ort || this.abs.ort || ''}${ort || this.abs.ort ? ', ' : ''}${dDatum(datum)}`, 190, 90, { align: 'right' });
    this.y = 100;
  }

  betreff(text: string) {
    this.doc.setFont(SCHRIFT(), 'bold'); this.doc.setFontSize(11.5);
    this.doc.text(text, 20, this.y); this.y += 10;
    this.doc.setFont(SCHRIFT(), 'normal'); this.doc.setFontSize(10.5);
  }

  absatz(text: string, abstand = 5) {
    const lines = this.doc.splitTextToSize(text, 170);
    this.platz(lines.length * 5);
    this.doc.text(lines, 20, this.y);
    this.y += lines.length * 5 + abstand;
  }

  tabelle(head: string[], body: RowInput[], foot?: RowInput[], rechtsAb = 1) {
    const align: Record<number, { halign: 'right'; cellWidth: 'wrap' | number }> = {};
    for (let i = rechtsAb; i < head.length; i++) align[i] = { halign: 'right', cellWidth: 'wrap' };
    // Beträge in Summenzeilen (oft mit zusammengefassten Zellen davor) dürfen nicht umbrechen:
    // dann bekommt die Spalte die Breite ihres längsten Eintrags aus Zeilen und Summenzeilen
    if (foot?.length) {
      const breite: Record<number, number> = {};
      const messen = (zeilen: RowInput[], fett: boolean) => {
        this.doc.setFont(SCHRIFT(), fett ? 'bold' : 'normal'); this.doc.setFontSize(9.5);
        for (const z of zeilen) {
          if (!Array.isArray(z)) continue;
          let spalte = 0;
          for (const c of z as unknown[]) {
            const o = c && typeof c === 'object' ? c as { content?: unknown; colSpan?: number } : null;
            const span = o?.colSpan ?? 1;
            if (span === 1 && align[spalte]) breite[spalte] = Math.max(breite[spalte] ?? 0, this.doc.getTextWidth(String(o ? o.content ?? '' : c ?? '')) + 3.8);
            spalte += span;
          }
        }
      };
      messen(body, false); messen(foot, true);
      this.doc.setFont(SCHRIFT(), 'bold'); this.doc.setFontSize(9.5);
      for (const i of Object.keys(breite).map(Number)) {
        const kopf = this.doc.getTextWidth(head[i]) + 3.8;   // Spaltenkopf bleibt einzeilig wie bisher
        align[i].cellWidth = Math.max(breite[i], kopf);
      }
      this.doc.setFont(SCHRIFT(), 'normal'); this.doc.setFontSize(10.5);
    }
    autoTable(this.doc, {
      startY: this.y, head: [head], body, foot, showFoot: 'lastPage', margin: { left: 20, right: 20, top: this.abs.briefpapier ? this.obenFolge : 15, bottom: this.abs.briefpapier ? 297 - this.grenzeUnten : 15 },
      theme: 'plain',
      styles: { font: SCHRIFT(), fontSize: 9.5, cellPadding: { top: 2, bottom: 2, left: 1.8, right: 1.8 }, textColor: 25, ...ZEILE_STIL },
      headStyles: KOPF_STIL, footStyles: FUSS_STIL, alternateRowStyles: ZEBRA,
      columnStyles: align,
      didParseCell: (h) => {
        if (h.section !== 'body' && h.column.index >= rechtsAb) h.cell.styles.halign = 'right';
        // Ergebniszeile einer Abrechnung: Nachzahlung rot, Guthaben grün
        if (h.section === 'foot') { const f = ergebnisFarbe(h.row.raw); if (f) h.cell.styles.textColor = f; }
      },
    });
    this.y = (this.doc as any).lastAutoTable.finalY + 8;
  }

  platz(mm: number) {
    if (this.y + mm > this.grenzeUnten) { this.doc.addPage(); this.y = this.obenFolge; }
  }

  /** Angaben nach § 35a EStG, kompakt: Abs. 1 bis 3 getrennt, darunter die Hinweise nach Gesetz und BMF-Schreiben vom 9. November 2016 */
  steuer35a(w: { hbg?: number; hdl: number; hwl: number }, fuer: 'eigentuemer' | 'mieter') {
    const zeilen: string[][] = [];
    if (w.hbg) zeilen.push(['Minijob im Haushalt (Abs. 1)', geld(w.hbg)]);
    zeilen.push(['Haushaltsnahe Dienstleistungen, z. B. Reinigung, Garten, Winterdienst (Abs. 2)', geld(w.hdl)], ['Handwerkerleistungen, z. B. Reparatur, Wartung (Abs. 3)', geld(w.hwl)]);
    this.platz(70);
    this.tabelle(['Steuerermäßigung § 35a EStG: Ihr Anteil an den Arbeitskosten', 'Betrag'], zeilen);
    this.y -= 4;
    const d = this.doc;
    d.setFontSize(8); d.setTextColor(85);
    const hinweise = [
      'Enthalten sind nur Arbeits-, Maschinen- und Fahrtkosten inkl. Umsatzsteuer, kein Material. Für alle Beträge liegen Rechnungen vor, gezahlt wurde per Überweisung.',
      'Die Steuer sinkt um 20 % dieser Beträge, höchstens um 510 € (Abs. 1), 4.000 € (Abs. 2) und 1.200 € (Abs. 3) im Jahr, je Haushalt nur einmal.',
      'Nicht möglich, soweit die Kosten Werbungskosten oder Betriebsausgaben sind (z. B. bei Vermietung) oder öffentlich gefördert wurden.',
      fuer === 'eigentuemer'
        ? 'Absetzbar im Jahr der Zahlung oder, nach dem BMF-Schreiben vom 9. November 2016, im Jahr des Beschlusses über die Jahresabrechnung.'
        : 'Diese Abrechnung genügt dem Finanzamt als Nachweis (BFH, Urteil vom 20. April 2023, VI R 24/20). Absetzbar im Jahr der Zahlung.',
    ];
    for (const h of hinweise) {
      const l = d.splitTextToSize(h, 166);
      this.platz(l.length * 3.5 + 1);
      d.text('•', 20, this.y); d.text(l, 24, this.y);
      this.y += l.length * 3.5 + 1;
    }
    d.setFontSize(10.5); d.setTextColor(0);
    this.y += 5;
  }

  /** Platz, den der Gruß braucht (mit gedruckter Unterschrift mehr) */
  get grussHoehe() { const u = this.abs.unterschrift; return u && u.drucken && (u.bild || u.name) ? 40 : 25; }

  gruss() {
    const u = this.abs.unterschrift;
    if (!u || !u.drucken || (!u.bild && !u.name)) {
      this.platz(25);
      this.doc.text(['Mit freundlichen Grüßen', '', this.abs.name], 20, this.y);
      this.y += 20;
      return;
    }
    this.platz(40);
    this.doc.text('Mit freundlichen Grüßen', 20, this.y);
    this.unterschrift(20, this.y + 3);
  }

  /** Unterschrift mit Name, Funktion und Firma ab Position y (oberer Rand des Bildes) */
  unterschrift(x: number, y: number) {
    const d = this.doc, u = this.abs.unterschrift;
    let unten = y + 4;
    if (u?.bild) {
      const ratio = u.breite && u.hoehe ? u.breite / u.hoehe : 3.3;
      let h = 15, w = h * ratio;
      if (w > 70) { w = 70; h = w / ratio; }
      d.addImage(u.bild, 'PNG', x, y + (15 - h), w, h, 'unterschrift', 'FAST');
      unten = y + 16;
    }
    d.setDrawColor(150); d.setLineWidth(0.2); d.line(x, unten, x + 70, unten);
    d.setFontSize(9.5); d.setTextColor(0);
    const zeilen = [u?.name, u?.funktion, this.abs.name].filter((z, i, a) => z && a.indexOf(z) === i) as string[];
    d.text(zeilen[0] ?? this.abs.name, x, unten + 4.5);
    d.setTextColor(95); d.setFontSize(8.5);
    if (zeilen.length > 1) d.text(zeilen.slice(1), x, unten + 8.8);
    d.setTextColor(0); d.setFontSize(10.5);
    this.y = unten + 6 + zeilen.length * 4;
  }

  /** Ohne Briefpapier: originales Logo oben rechts, sonst der Firmenname */
  private firmenkopf() {
    const d = this.doc;
    if (this.abs.logo) { d.addImage(this.abs.logo, 'PNG', 148, 10, 42, 42 * 616 / 1182, 'kms-logo', 'FAST'); return; }
    d.setFont(SCHRIFT(), 'bold'); d.setFontSize(16); d.setTextColor(80); d.text(this.abs.name, 20, 20);
    d.setDrawColor(176, 138, 74); d.setLineWidth(0.6); d.line(20, 22, 20 + d.getTextWidth(this.abs.name), 22);
  }

  /** Kopf für Berichte und Stammblätter: Titel statt Anschriftfeld */
  berichtKopf(titel: string, zeilen: string[], datum: string) {
    const d = this.doc, bp = this.abs.briefpapier;
    let y = 50;
    if (!bp || bp.kopfDrucken) {
      this.firmenkopf();
      d.setFont(SCHRIFT(), 'normal'); d.setFontSize(8.5); d.setTextColor(90);
      const zeile = [this.abs.strasse, [this.abs.plz, this.abs.ort].filter(Boolean).join(' '), this.abs.telefon, this.abs.email, this.abs.ustId && `USt-IdNr. ${this.abs.ustId}`].filter(Boolean).join(' · ');
      if (zeile) d.text(zeile, 20, 25);
      if (!bp) y = 32;
    }
    // Titel links im Anschriftbereich, Ort und Datum darunter: rechts bleibt Platz für den Informationsblock des Briefpapiers
    const z = [...zeilen.filter(Boolean), `${this.abs.ort ? this.abs.ort + ', ' : ''}${dDatum(datum)}`];
    d.setFont(SCHRIFT(), 'bold'); d.setFontSize(16); d.setTextColor(30);
    const t = d.splitTextToSize(titel, bp ? 100 : 170) as string[];
    d.text(t, 20, y + 6);
    y += (t.length - 1) * 6.5;
    d.setFont(SCHRIFT(), 'normal'); d.setFontSize(10); d.setTextColor(85);
    const zl = z.flatMap((x) => d.splitTextToSize(x, bp ? 100 : 170) as string[]);
    d.text(zl, 20, y + 13);
    this.y = Math.max(y + 13 + zl.length * 5 + 2, bp ? 86 : 0);
    d.setDrawColor(176, 138, 74); d.setLineWidth(0.4); d.line(20, this.y - 2, 190, this.y - 2);
    d.setTextColor(0); d.setFontSize(10.5);
    this.y += 6;
  }

  /** Zwischenüberschrift mit feiner Bronze-Linie */
  abschnitt(titel: string) {
    this.platz(34);   // Überschrift nie allein am Seitenende
    const d = this.doc;
    // kurzer Goldbalken über der Überschrift wie im hellen N+C-Design
    d.setFillColor(...GOLD); d.rect(20, this.y - 6.2, 11, 0.9, 'F');
    d.setFont(SCHRIFT(), 'bold'); d.setFontSize(10.5); d.setTextColor(...GOLD_DUNKEL);
    d.text(titel.toUpperCase(), 20, this.y, { charSpace: 0.35 });
    d.setTextColor(0); d.setFont(SCHRIFT(), 'normal'); d.setFontSize(10.5);
    this.y += 4;
  }

  private get raender() {
    return { left: 20, right: 20, top: this.abs.briefpapier ? this.obenFolge : 18, bottom: this.abs.briefpapier ? 297 - this.grenzeUnten : 18 };
  }

  /** Feld/Wert-Paare in zwei Spalten (Stammblatt) */
  felder(paare: [string, string][]) {
    const zeilen: string[][] = [];
    for (let i = 0; i < paare.length; i += 2) zeilen.push([paare[i][0], paare[i][1], paare[i + 1]?.[0] ?? '', paare[i + 1]?.[1] ?? '']);
    autoTable(this.doc, {
      startY: this.y, body: zeilen, theme: 'plain', margin: this.raender,
      styles: { font: SCHRIFT(), fontSize: 9.5, cellPadding: { top: 1.25, bottom: 1.25, left: 0, right: 3 }, textColor: 20, overflow: 'linebreak' },
      columnStyles: { 0: { cellWidth: 34, textColor: 110, fontSize: 8.5 }, 1: { cellWidth: 51, fontStyle: 'bold' }, 2: { cellWidth: 34, textColor: 110, fontSize: 8.5 }, 3: { cellWidth: 51, fontStyle: 'bold' } },
    });
    this.y = (this.doc as any).lastAutoTable.finalY + 5.5;
  }

  /** Tabelle mit Gruppen (z. B. je Buchungskonto) und Zwischensummen */
  gruppenTabelle(head: string[], gruppen: { titel: string; zeilen: string[][]; summe: string }[], gesamt: string, breiten: number[], farbe: [number, number, number] = [176, 138, 74]) {
    const n = head.length, letzte = n - 1;
    const body: RowInput[] = [];
    // Je Konto zuerst die Gesamtsumme, darunter die einzelnen Zeilen
    for (const g of gruppen) {
      const kopf = { fontStyle: 'bold' as const, fillColor: [246, 239, 227] as [number, number, number], textColor: 30 };
      body.push([{ content: g.titel, colSpan: letzte, styles: kopf }, { content: g.summe, styles: { ...kopf, halign: 'right' } }]);
      for (const z of g.zeilen) body.push(z);
    }
    const cs: Record<number, any> = {};
    breiten.forEach((w, i) => { cs[i] = { cellWidth: w }; });
    cs[letzte] = { ...cs[letzte], halign: 'right' };
    autoTable(this.doc, {
      startY: this.y, head: [head], body, foot: [[{ content: 'Gesamt', colSpan: letzte, styles: { halign: 'right' } }, { content: gesamt, styles: { halign: 'right' } }]], showFoot: 'lastPage', showHead: 'everyPage',
      margin: this.raender, theme: 'plain',
      styles: { font: SCHRIFT(), fontSize: 9, cellPadding: { top: 2.2, bottom: 2.2, left: 2, right: 2 }, textColor: 25, ...ZEILE_STIL },
      // Kopf in der Farbe der Gruppe (Einnahmen grün, Ausgaben gold) als Linie und Schrift, nicht als Fläche
      headStyles: { ...KOPF_STIL, textColor: farbe.map((c) => Math.round(c * 0.85)) as [number, number, number], lineColor: farbe },
      footStyles: FUSS_STIL,
      columnStyles: cs,
      didParseCell: (h) => { if (h.section === 'head' && h.column.index === letzte) h.cell.styles.halign = 'right'; },
    });
    this.y = (this.doc as any).lastAutoTable.finalY + 9;
  }

  /** Kleine Übersicht, z. B. Einnahmen, Ausgaben, Ergebnis: helle Karten mit feinem Rahmen, eine Karte (hervor) in Gold hervorgehoben */
  kennzahlen(werte: [string, string][], hervor = -1) {
    const w = 170 / werte.length, d = this.doc;
    this.platz(18);
    werte.forEach(([t, v], i) => {
      const x = 20 + i * w, h = i === hervor;
      d.setLineWidth(h ? 0.45 : 0.25); d.setDrawColor(...(h ? GOLD : LINIE)); d.setFillColor(...(h ? [246, 239, 227] as [number, number, number] : [255, 255, 255] as [number, number, number]));
      d.roundedRect(x, this.y, w - 3, 15, 2, 2, 'FD');
      d.setTextColor(...(h ? GOLD_DUNKEL : [107, 111, 118] as [number, number, number]));
      // Überschrift passt in die Kachel: Schrift bis 6 pt verkleinern (Zeichenabstand mitrechnen)
      const T = t.toUpperCase(), platzT = w - 3 - 6.5; let gT = 7.5; d.setFontSize(gT);
      while (gT > 6 && d.getTextWidth(T) + 0.25 * T.length > platzT) d.setFontSize(gT -= 0.25);
      d.text(T, x + 3.5, this.y + 5.2, { charSpace: d.getTextWidth(T) + 0.25 * T.length > platzT ? 0 : 0.25 });
      // Wert passt sich der Kachel an: erst kleiner (bis 8 pt), dann mit „…“ gekürzt
      d.setFont(SCHRIFT(), 'bold'); d.setTextColor(25);
      const frei = w - 3 - 6.5; let gr = 12; d.setFontSize(gr);
      while (gr > 8 && d.getTextWidth(v) > frei) d.setFontSize(gr -= 0.5);
      let txt = v; while (txt.length > 1 && d.getTextWidth(txt) > frei) txt = txt.slice(0, -2).trimEnd() + '…';
      d.text(txt, x + 3.5, this.y + 11.6);
      d.setFont(SCHRIFT(), 'normal');
    });
    d.setTextColor(0); d.setFontSize(10.5);
    this.y += 23;
  }

  /** Kleiner grauer Text (Erklärungen), gibt die Höhe in mm zurück */
  klein(text: string, x: number, y: number, breite: number, farbe: [number, number, number] = [107, 111, 118], groesse = 8.5) {
    const d = this.doc;
    d.setFont(SCHRIFT(), 'normal'); d.setFontSize(groesse); d.setTextColor(...farbe);
    const l = d.splitTextToSize(text, breite) as string[]; d.text(l, x, y);
    d.setTextColor(0); d.setFontSize(10.5);
    return l.length * groesse * 0.42;
  }

  /** Neue Seite beginnen (Folgeseite des Briefpapiers) */
  neueSeite() { this.doc.addPage(); this.y = this.obenFolge + 4; }

  /** Großer Ergebnis-Kasten für das Deckblatt: links Ergebnis und Betrag, rechts was zu tun ist */
  ergebnisKasten(o: { titel: string; art: string; betrag: string; farbe: [number, number, number]; tunTitel: string; tun: string; fett?: string; klein?: string }) {
    this.platz(40);
    const d = this.doc, y0 = this.y;
    d.setDrawColor(...GOLD); d.setLineWidth(0.5); d.setFillColor(246, 239, 227);
    d.roundedRect(20, y0, 170, 36, 2.5, 2.5, 'FD');
    d.setFont(SCHRIFT(), 'bold'); d.setFontSize(8); d.setTextColor(...GOLD_DUNKEL);
    d.text(o.titel.toUpperCase(), 26, y0 + 8, { charSpace: 0.35 });
    d.setFontSize(12); d.setTextColor(31, 35, 40); d.text(o.art, 26, y0 + 16);
    let gr = 26; d.setFontSize(gr); while (gr > 14 && d.getTextWidth(o.betrag) > 72) d.setFontSize(gr -= 1);
    d.setTextColor(...o.farbe); d.text(o.betrag, 26, y0 + 28);
    d.setDrawColor(...LINIE); d.setLineWidth(0.3); d.line(104, y0 + 6, 104, y0 + 30);
    d.setFont(SCHRIFT(), 'bold'); d.setFontSize(8); d.setTextColor(...GOLD_DUNKEL);
    d.text(o.tunTitel.toUpperCase(), 109, y0 + 8, { charSpace: 0.35 });
    d.setFont(SCHRIFT(), 'normal'); d.setFontSize(8.8); d.setTextColor(31, 35, 40);
    const l = (d.splitTextToSize(o.tun, 76) as string[]).slice(0, o.fett ? 3 : 5);
    d.text(l, 109, y0 + 13.5);
    if (o.fett) { d.setFont(SCHRIFT(), 'bold'); d.text(o.fett, 109, y0 + 27); d.setFont(SCHRIFT(), 'normal'); }
    if (o.klein) { d.setTextColor(107, 111, 118); d.setFontSize(8); d.text(o.klein, 109, y0 + 31); }
    d.setTextColor(0); d.setFontSize(10.5);
    this.y = y0 + 45;
  }

  /** Rechnung in wenigen großen Zeilen (z. B. Kosten − Vorschüsse = Ergebnis); die letzte Zeile mit Linie, fett und farbig, rechts je eine Erklärung */
  rechnung(zeilen: { text: string; betrag: string; erklaerung: string }[], farbe: [number, number, number]) {
    const d = this.doc;
    zeilen.forEach((z, i) => {
      const letzte = i === zeilen.length - 1;
      this.platz(10);
      if (letzte) { d.setDrawColor(31, 35, 40); d.setLineWidth(0.45); d.line(20, this.y - 4.6, 100, this.y - 4.6); }
      d.setFont(SCHRIFT(), letzte ? 'bold' : 'normal'); d.setFontSize(11.5); d.setTextColor(...(letzte ? farbe : [31, 35, 40] as [number, number, number]));
      d.text(z.text, 20, this.y); d.text(z.betrag, 100, this.y, { align: 'right' });
      const h = this.klein(z.erklaerung, 108, this.y - 0.6, 82);
      this.y += Math.max(8.5, h + 4.5);
    });
    d.setFont(SCHRIFT(), 'normal'); d.setTextColor(0); d.setFontSize(10.5);
    this.y += 4;
  }

  /** Hinweis-Kasten mit Goldkante: fette Titelzeile (rechts optional ein Betrag), darunter Text */
  hinweisKasten(titel: string, text: string, betrag?: string) {
    const d = this.doc;
    const l = (() => { d.setFontSize(8.5); return d.splitTextToSize(text, 160) as string[]; })();
    const h = 11 + l.length * 3.6;
    this.platz(h + 6);
    const y0 = this.y;
    d.setDrawColor(...GOLD); d.setLineWidth(0.3); d.setFillColor(255, 255, 255); d.roundedRect(20, y0, 170, h, 2, 2, 'FD');
    d.setFillColor(...GOLD); d.rect(20, y0, 1.6, h, 'F');
    d.setFont(SCHRIFT(), 'bold'); d.setFontSize(9.5); d.setTextColor(31, 35, 40);
    d.text(titel, 25, y0 + 6.5);
    if (betrag) d.text(betrag, 186, y0 + 6.5, { align: 'right' });
    this.klein(text, 25, y0 + 11.5, 160, [31, 35, 40], 8.5);
    d.setFont(SCHRIFT(), 'normal');
    this.y = y0 + h + 8;
  }

  /** Erklärkarten in zwei Spalten: Kürzel als Etikett, Titel, Text */
  karten(liste: { kurz: string; titel: string; text: string }[]) {
    const d = this.doc, kw = 83;
    for (let i = 0; i < liste.length; i += 2) {
      const paar = liste.slice(i, i + 2);
      d.setFontSize(8.4);
      const hoehe = Math.max(...paar.map((k) => (d.splitTextToSize(k.text, kw - 7) as string[]).length)) * 3.55 + 17;
      this.platz(hoehe + 4);
      paar.forEach((k, j) => {
        const kx = 20 + j * (kw + 4), ky = this.y;
        d.setDrawColor(...LINIE); d.setLineWidth(0.3); d.setFillColor(255, 255, 255); d.roundedRect(kx, ky, kw, hoehe, 2, 2, 'FD');
        d.setFont(SCHRIFT(), 'bold'); d.setFontSize(8.5);
        const ew = Math.max(22, d.getTextWidth(k.kurz) + 6);
        d.setFillColor(246, 239, 227); d.roundedRect(kx + 3.5, ky + 3.5, ew, 6, 1.2, 1.2, 'F');
        d.setTextColor(...GOLD_DUNKEL); d.text(k.kurz, kx + 3.5 + ew / 2, ky + 7.6, { align: 'center' });
        d.setTextColor(31, 35, 40); d.setFontSize(9.5); d.text(k.titel, kx + ew + 6.5, ky + 7.8);
        this.klein(k.text, kx + 3.5, ky + 14.5, kw - 7, [60, 64, 70], 8.4);
      });
      this.y += hoehe + 4;
    }
    d.setFont(SCHRIFT(), 'normal');
    this.y += 4;
  }

  /** Seitenzahlen „Seite x von n“ knapp über dem unteren Rand */
  seitenzahlen() {
    const d = this.doc, n = d.getNumberOfPages();
    if (n < 2) return this;
    for (let i = 1; i <= n; i++) {
      d.setPage(i); d.setFontSize(7.5); d.setTextColor(130);
      d.text(`Seite ${i} von ${n}`, 190, this.grenzeUnten + 3.2, { align: 'right' });
    }
    d.setTextColor(0); d.setFontSize(10.5);
    return this;
  }

  /** PDF als Bytes. jsPDF schreibt bei eingebetteten Schriften „/Ordering (Identity-H)“ statt des richtigen „Identity“;
   *  das wird hier gleich lang ersetzt (Leerzeichen), damit strenge PDF-Programme die Schrift sicher lesen. */
  bytes(): Uint8Array {
    const u = new Uint8Array(this.doc.output('arraybuffer'));
    const such = Array.from('/Ordering (Identity-H)', (c) => c.charCodeAt(0)), neu = Array.from('/Ordering (Identity)  ', (c) => c.charCodeAt(0));
    for (let i = 0; i <= u.length - such.length; i++) {
      if (u[i] !== 47) continue;
      let gleich = true;
      for (let j = 1; j < such.length; j++) if (u[i + j] !== such[j]) { gleich = false; break; }
      if (gleich) { u.set(neu, i); i += such.length - 1; }
    }
    return u;
  }
}

/** Liste als PDF hochkant auf dem Briefpapier (Mieterliste, Eigentümerliste, Journal …). Viele Spalten: kleinere Schrift, Text bricht um. */
export async function listePdf(titel: string, untertitel: string, head: string[], body: RowInput[], foot?: RowInput[], rechts: number[] = []): Promise<Uint8Array> {
  const b = new Brief(await absender()).neuerBrief();
  b.berichtKopf(titel, [untertitel], new Date().toISOString().slice(0, 10));
  // Keine Trennung mitten im Wort: jede Spalte ist mindestens so breit wie ihr längstes Wort (Beträge und Daten nie umbrechen).
  // Passt das nicht auf 170 mm, wird die Schrift kleiner.
  const text = (c: any) => String(c && typeof c === 'object' && 'content' in c ? c.content : c ?? '');
  const zeilen = [...body, ...(foot ?? [])].map((r) => (Array.isArray(r) ? r : Object.values(r as object)));
  const mindest = (pt: number) => head.map((h, i) => {
    b.doc.setFontSize(pt);
    const woerter = (t: string, ganz: boolean) => (ganz ? [t] : t.split(/\s+/));
    b.doc.setFont(SCHRIFT(), 'bold');
    let w = Math.max(...woerter(h, false).map((x) => b.doc.getTextWidth(x)));
    for (const z of zeilen) { b.doc.setFont(SCHRIFT(), 'bold'); w = Math.max(w, ...woerter(text(z[i]), rechts.includes(i) || /^\d{2}\.\d{2}\.\d{4}$/.test(text(z[i]))).map((x) => b.doc.getTextWidth(x))); }
    return w + 3.4;
  });
  let schrift = head.length <= 5 ? 9.5 : head.length <= 7 ? 8.5 : 8;
  while (schrift > 6 && mindest(schrift).reduce((a, x) => a + x, 0) > 170) schrift -= 0.3;
  b.doc.setFont(SCHRIFT(), 'normal');
  const cs: Record<number, { halign?: 'right'; minCellWidth: number }> = {};
  mindest(schrift).forEach((w, i) => { cs[i] = { minCellWidth: w, ...(rechts.includes(i) ? { halign: 'right' as const } : {}) }; });
  autoTable(b.doc, {
    startY: b.y, head: [head], body, foot, showFoot: 'lastPage', showHead: 'everyPage',
    margin: { left: 20, right: 20, top: b.abs.briefpapier ? b.obenFolge : 18, bottom: b.abs.briefpapier ? 297 - b.grenzeUnten : 18 },
    theme: 'plain',
    styles: { font: SCHRIFT(), fontSize: schrift, cellPadding: { top: 1.8, bottom: 1.8, left: 1.6, right: 1.6 }, textColor: 25, overflow: 'linebreak', ...ZEILE_STIL },
    headStyles: KOPF_STIL, footStyles: FUSS_STIL, alternateRowStyles: ZEBRA,
    columnStyles: cs,
    didParseCell: (h) => { if (h.section !== 'body' && rechts.includes(h.column.index)) h.cell.styles.halign = 'right'; },
  });
  return b.seitenzahlen().bytes();
}

/** CSV mit Semikolon und BOM (öffnet sich in Excel korrekt) */
export function csv(head: string[], rows: (string | number | null | undefined)[][]): Uint8Array {
  const esc = (v: any) => { const t = v == null ? '' : typeof v === 'number' ? v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }) : String(v); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const text = '\uFEFF' + [head, ...rows].map((r) => r.map(esc).join(';')).join('\r\n');
  return new TextEncoder().encode(text);
}

/** Einnahmen und Ausgaben einer Liegenschaft auf dem Briefpapier, gegliedert nach Buchungskonten (Anlage zur Jahresabrechnung) */
/** Ausgaben-Zeilen: eine Rechnung, die auf mehrere gewählte Einheiten verteilt wurde (gleicher Kontoumsatz oder Aufteilung),
 *  steht als eine Zeile mit der gebuchten Gesamtsumme; darunter je Einheit (in fester Reihenfolge) ihr Anteil. */
type AusBuchung = { datum: string; firma?: string | null; text?: string | null; objekt?: string | null; einheit?: string | null; einheit_lfd?: number | null; betrag: number; bankumsatz_id?: number | null; sollstellung_id?: number | null; aufteilung?: number | null };
const einheitReihe = (a: AusBuchung, b: AusBuchung) => (Number(a.einheit_lfd ?? 1e9) - Number(b.einheit_lfd ?? 1e9)) || String(a.einheit ?? '').localeCompare(String(b.einheit ?? ''), 'de', { numeric: true });
function ausgabenZeilen<T extends AusBuchung>(z: T[], wo: (x: T) => string): string[][] {
  const out: string[][] = [], offen = new Map<string, T[]>(), reihe: T[][] = [];
  for (const x of z) {
    const k = x.aufteilung ? 'a' + x.aufteilung : x.bankumsatz_id != null ? 'u' + x.bankumsatz_id : null;
    const g = k ? offen.get(k) : undefined;
    if (g) g.push(x); else { const n = [x]; if (k) offen.set(k, n); reihe.push(n); }
  }
  for (const t of reihe) {
    const x = t[0], einh = new Set(t.map((y) => y.einheit).filter(Boolean));
    if (t.length > 1 && einh.size > 1) {
      // Auf mehrere Einheiten verteilt: Gesamtsumme, darunter die Anteile
      out.push([dDatum(x.datum), [x.firma, x.text].filter(Boolean).join(' · ') || '–', `${einh.size} Einheiten`, geld(Math.abs(summeTeile(t)))]);
      for (const y of [...t].sort(einheitReihe)) out.push(['', `      Anteil ${y.einheit ?? 'alle'}`, wo(y), geld(Math.abs(y.betrag))]);
    } else {
      const v = zahlungVerrechnung(t, geld);
      out.push([dDatum(x.datum), [x.firma, zahlungText(t)].filter(Boolean).join(' · ') + (v ? `\n${v}` : '') || '–', [...new Set(t.map(wo))].join(', '), geld(Math.abs(summeTeile(t)))]);
    }
  }
  return out;
}

export async function einnahmenAusgabenPdf(p: { objekt: string; adresse?: string; zeitraum: string; anlage?: string; buchungen: { datum: string; konto: string; firma?: string | null; text?: string | null; einheit?: string | null; einheit_lfd?: number | null; betrag: number; eigentuemer?: boolean; bankumsatz_id?: number | null; sollstellung_id?: number | null; aufteilung?: number | null }[] }): Promise<Uint8Array> {
  const b = new Brief(await absender()).neuerBrief();
  b.berichtKopf('Einnahmen und Ausgaben', [[p.objekt, p.adresse].filter(Boolean).join(', '), p.zeitraum, p.anlage ?? ''], new Date().toISOString().slice(0, 10));
  // Auszahlungen an den Eigentümer (Mietverwaltung) sind keine Ausgaben: eigener Block unter dem Ergebnis
  const eig = p.buchungen.filter((x) => x.eigentuemer), rest = p.buchungen.filter((x) => !x.eigentuemer);
  const ein = rest.filter((x) => x.betrag > 0), aus = rest.filter((x) => x.betrag < 0);
  const summe = (l: typeof ein) => l.reduce((a, x) => a + Math.abs(x.betrag), 0);
  const sEig = eig.reduce((a, x) => a + x.betrag, 0);
  b.kennzahlen([['Einnahmen', geld(summe(ein))], ['Ausgaben', geld(summe(aus))], ['Ergebnis', geld(summe(ein) - summe(aus))],
    ...(eig.length ? [['An Eigentümer ausgezahlt', geld(-sEig)] as [string, string]] : [])], 2);
  const nachKonto = (l: typeof ein) => {
    const m = new Map<string, typeof ein>();
    for (const x of [...l].sort((a, c) => a.konto.localeCompare(c.konto, 'de', { numeric: true }) || a.datum.localeCompare(c.datum))) { if (!m.has(x.konto)) m.set(x.konto, []); m.get(x.konto)!.push(x); }
    return [...m];
  };
  // Einnahmen: je Konto die Gesamtsumme, darunter die Zahlmonate (alle Zahlungen eines Monats in einer Zeile)
  const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const einGruppen = nachKonto(ein).map(([titel, z]) => {
    const monate = new Map<string, typeof ein>();
    for (const x of z) { const k = x.datum.slice(0, 7); if (!monate.has(k)) monate.set(k, []); monate.get(k)!.push(x); }
    return { titel, summe: geld(summe(z)), zeilen: [...monate].map(([k, mz]) => {
      const einh = [...new Set(mz.map((x) => x.einheit).filter(Boolean))] as string[];
      const n = zahlungenBuendeln(mz).length;
      return [`${MON[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`, `${n} ${n === 1 ? 'Zahlung' : 'Zahlungen'}`, einh.length ? einh.join(', ') : '–', geld(summe(mz))];
    }) };
  });
  const ausGruppen = nachKonto(aus).map(([titel, z]) => ({ titel, summe: geld(summe(z)),
    zeilen: ausgabenZeilen(z, (x) => x.einheit ?? '') }));
  if (ein.length) { b.abschnitt('Einnahmen'); b.gruppenTabelle(['Zahlmonat', 'Zahlungen', 'Einheiten', 'Betrag'], einGruppen, geld(summe(ein)), [34, 30, 80, 26], [91, 140, 104]); }
  if (aus.length) { b.abschnitt('Ausgaben'); b.gruppenTabelle(['Datum', 'Unternehmen / Buchungstext', 'Einheit', 'Betrag'], ausGruppen, geld(summe(aus)), [22, 98, 24, 26], [176, 138, 74]); }
  if (eig.length) {
    b.abschnitt('Auszahlungen an den Eigentümer');
    b.gruppenTabelle(['Monat', 'Überwiesen am', 'Buchungstext', 'Betrag'], eigentuemerGruppen(eig), geld(-sEig), [34, 30, 80, 26], [91, 104, 140]);
    b.platz(50);
    b.tabelle(['Kontoentwicklung', 'Betrag'], [['Ergebnis (Einnahmen − Ausgaben)', geld(summe(ein) - summe(aus))], [eig.some((x) => x.betrag > 0) ? 'Auszahlungen und Einzahlungen Eigentümer' : 'Auszahlungen an den Eigentümer', geld(sEig)]],
      [['Veränderung des Kontostands', geld(summe(ein) - summe(aus) + sEig)]]);
    b.absatz(EIGENTUEMER_HINWEIS, 6);
  }
  if (!rest.length && !eig.length) b.absatz('Im Zeitraum gibt es keine Buchungen.');
  b.platz(45);
  b.absatz(`Aufgestellt für ${p.objekt}. Die Belege liegen in der Verwaltung zur Einsicht bereit.`, 6);
  b.unterschrift(20, b.y + 2);
  return b.seitenzahlen().bytes();
}

export const HINWEIS_35A_VERMIETER = 'Für eine vermietete Wohnung sind diese Kosten beim Vermieter Werbungskosten. Eine Steuerermäßigung nach § 35a EStG ist dafür ausgeschlossen (§ 35a Abs. 5 Satz 1 EStG). Begünstigt sind die Mieter mit ihrem Anteil; er wird ihnen in der Nebenkostenabrechnung bescheinigt.';
export const EIGENTUEMER_HINWEIS = 'Auszahlungen an den Eigentümer sind Entnahmen und keine Kosten. Sie mindern das Ergebnis nicht, gehören nicht in die Nebenkostenabrechnung und sind keine Werbungskosten.';
const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
/** Auszahlungen an / Einzahlungen vom Eigentümer: je Konto oben die Summe, darunter jeder Monat mit Überweisungsdatum (Auszahlung positiv) */
export function eigentuemerGruppen(l: { datum: string; konto: string; text?: string | null; betrag: number }[]) {
  const m = new Map<string, typeof l>();
  for (const x of [...l].sort((a, c) => a.konto.localeCompare(c.konto, 'de', { numeric: true }) || a.datum.localeCompare(c.datum))) { if (!m.has(x.konto)) m.set(x.konto, []); m.get(x.konto)!.push(x); }
  return [...m].map(([titel, z]) => ({ titel, summe: geld(Math.abs(z.reduce((a, x) => a + x.betrag, 0))),
    zeilen: z.map((x) => [`${MONATE[Number(x.datum.slice(5, 7)) - 1]} ${x.datum.slice(0, 4)}`, dDatum(x.datum), x.text || '–', geld(Math.abs(x.betrag))]) }));
}

/** Stammblatt (Person, Eigentum, Mietvertrag, Liegenschaft) auf dem Briefpapier */
export async function stammblattPdf(titel: string, zeilen: string[], gruppen: { titel: string; felder: [string, string][] }[], tabellen: { titel: string; head: string[]; body: string[][] }[] = []): Promise<Uint8Array> {
  const b = new Brief(await absender()).neuerBrief();
  b.berichtKopf(titel, zeilen, new Date().toISOString().slice(0, 10));
  for (const g of gruppen) { if (!g.felder.length) continue; b.abschnitt(g.titel); b.felder(g.felder); }
  for (const t of tabellen) { b.abschnitt(t.titel); b.tabelle(t.head, t.body, undefined, t.head.length); }
  return b.seitenzahlen().bytes();
}

/** Nur Einnahmen oder nur Ausgaben als Liste auf dem Briefpapier: je Buchungskonto die Summe, darunter jede einzelne Buchung.
 *  Auszahlungen an den / Einzahlungen vom Eigentümer sind weder Einnahmen noch Ausgaben und stehen nicht in der Liste. */
export async function einnahmenOderAusgabenPdf(p: { art: 'Einnahmen' | 'Ausgaben'; objekt: string; adresse?: string; zeitraum: string; mitLiegenschaft?: boolean;
  buchungen: { datum: string; konto: string; firma?: string | null; text?: string | null; objekt?: string | null; einheit?: string | null; einheit_lfd?: number | null; betrag: number; eigentuemer?: boolean; bankumsatz_id?: number | null; sollstellung_id?: number | null; aufteilung?: number | null }[] }): Promise<Uint8Array> {
  const ein = p.art === 'Einnahmen';
  const b = new Brief(await absender()).neuerBrief();
  b.berichtKopf(p.art, [[p.objekt, p.adresse].filter(Boolean).join(', '), p.zeitraum], new Date().toISOString().slice(0, 10));
  const liste = p.buchungen.filter((x) => !x.eigentuemer && (ein ? x.betrag > 0 : x.betrag < 0));
  const ohne = p.buchungen.filter((x) => x.eigentuemer && (ein ? x.betrag > 0 : x.betrag < 0)).length;
  const summe = liste.reduce((a, x) => a + Math.abs(x.betrag), 0);
  const m = new Map<string, typeof liste>();
  for (const x of [...liste].sort((a, c) => a.konto.localeCompare(c.konto, 'de', { numeric: true }) || a.datum.localeCompare(c.datum))) { if (!m.has(x.konto)) m.set(x.konto, []); m.get(x.konto)!.push(x); }
  // Eine Überweisung, die auf mehrere Monate verrechnet wurde, steht als eine Zeile mit dem kompletten Betrag
  const buendel = new Map([...m].map(([k, z]) => [k, zahlungenBuendeln(z)] as const));
  const anzahl = [...buendel.values()].reduce((a, l) => a + l.length, 0);
  b.kennzahlen([[`Summe ${p.art}`, geld(summe)], [ein ? 'Zahlungen' : 'Buchungen', String(anzahl)], ['Buchungskonten', String(m.size)]], 0);
  const wo = (x: (typeof liste)[number]) => (p.mitLiegenschaft ? [x.objekt, x.einheit].filter(Boolean).join(' · ') : x.einheit ?? '') || (ein ? '' : 'alle');
  const gruppen = [...buendel].map(([titel, z]) => ({ titel, summe: geld(z.flat().reduce((a, x) => a + Math.abs(x.betrag), 0)),
    zeilen: ein ? z.map((t) => { const x = t[0]; const v = zahlungVerrechnung(t, geld);
      return [dDatum(x.datum), [x.firma, zahlungText(t)].filter(Boolean).join(' · ') + (v ? `\n${v}` : '') || '–', [...new Set(t.map(wo))].join(', '), geld(Math.abs(summeTeile(t)))]; })
      : ausgabenZeilen(m.get(titel) ?? z.flat(), wo) }));
  if (liste.length) {
    b.gruppenTabelle(['Datum', ein ? 'Zahler / Buchungstext' : 'Unternehmen / Buchungstext', p.mitLiegenschaft ? 'Liegenschaft · Einheit' : 'Einheit', 'Betrag'], gruppen, geld(summe),
      p.mitLiegenschaft ? [22, 80, 42, 26] : [22, 98, 24, 26], ein ? [91, 140, 104] : [176, 138, 74]);
  } else b.absatz(`Im Zeitraum gibt es keine ${p.art}.`);
  if (ohne) b.absatz(ein ? `Nicht enthalten: ${ohne} ${ohne === 1 ? 'Einzahlung' : 'Einzahlungen'} vom Eigentümer. Sie sind keine Einnahmen, sondern nur eine Bewegung auf dem Konto.`
    : `Nicht enthalten: ${ohne} ${ohne === 1 ? 'Auszahlung' : 'Auszahlungen'} an den Eigentümer. ${EIGENTUEMER_HINWEIS}`, 6);
  if (!ein) b.absatz('Enthalten sind die gebuchten, also bezahlten Ausgaben. Noch offene Rechnungen stehen unter „Offene Rechnungen“.', 4);
  return b.seitenzahlen().bytes();
}

/** Zahlungsliste je Einheit (Sollstellungen): jeder Posten mit Soll, Zahldatum, bezahltem und offenem Betrag.
 *  Mehrere Einheiten: vorne eine Übersicht, danach jede Einheit auf eigener Seite mit eigenem Briefkopf. */
export type ZahlPosten = { einheit: string; objekt: string; schuldner?: string | null; monat: string; art: string; faellig?: string | null; betrag: number; bezahlt: number; zahldaten: string[] };
export async function zahlungslistePdf(p: { objekt: string; adresse?: string; zeitraum: string; einheiten: { name: string; objekt: string; posten: ZahlPosten[] }[] }): Promise<Uint8Array> {
  const b = new Brief(await absender());
  const heute = new Date().toISOString().slice(0, 10);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const summen = (l: ZahlPosten[]) => { const soll = r2(l.reduce((a, x) => a + x.betrag, 0)), bez = r2(l.reduce((a, x) => a + x.bezahlt, 0)); return { soll, bez, offen: r2(soll - bez) }; };
  const zahler = (l: ZahlPosten[]) => [...new Set(l.map((x) => x.schuldner).filter(Boolean))].join(' / ');
  const kopfZeile = (objekt: string) => [objekt || p.objekt, objekt && objekt !== p.objekt ? '' : p.adresse].filter(Boolean).join(', ');
  const monatText = (m: string) => /^\d{4}-\d{2}$/.test(m) ? `${MONATE[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : m;
  const offenZelle = (n: number) => saldoZelle(n, geld(n));
  const mehrere = p.einheiten.length > 1;
  if (mehrere) {
    b.neuerBrief();
    b.berichtKopf('Zahlungsliste aller Einheiten', [[p.objekt, p.adresse].filter(Boolean).join(', '), `Zeitraum ${p.zeitraum}`, 'Hausgeld und Vorauszahlungen laut Sollstellungen'], heute);
    const alle = summen(p.einheiten.flatMap((e) => e.posten));
    b.kennzahlen([['Soll im Zeitraum', geld(alle.soll)], ['Bezahlt', geld(alle.bez)], ['Offen', geld(alle.offen)], ['Einheiten', String(p.einheiten.length)]], alle.offen > 0.005 ? 2 : -1);
    const mitObjekt = new Set(p.einheiten.map((e) => e.objekt)).size > 1;
    b.tabelle(['Einheit', 'Zahler', 'Soll', 'Bezahlt', 'Offen'],
      p.einheiten.map((e) => { const s = summen(e.posten); return [mitObjekt ? `${e.objekt} · ${e.name}` : e.name, zahler(e.posten) || '–', geld(s.soll), geld(s.bez), offenZelle(s.offen)]; }),
      [['Summe', '', geld(alle.soll), geld(alle.bez), offenZelle(alle.offen)]], 2);
    b.absatz('Auf den folgenden Seiten steht für jede Einheit die genaue Liste: jeder Monat mit Soll, Zahldatum, bezahltem und offenem Betrag.', 4);
  }
  for (const e of p.einheiten) {
    b.neuerBrief();
    const s = summen(e.posten);
    b.berichtKopf(`Zahlungsliste Einheit ${e.name}`, [kopfZeile(e.objekt), zahler(e.posten) ? `Zahler: ${zahler(e.posten)}` : '', `Zeitraum ${p.zeitraum}`], heute);
    b.kennzahlen([['Soll im Zeitraum', geld(s.soll)], ['Bezahlt', geld(s.bez)], ['Offen', geld(s.offen)], ['Posten', String(e.posten.length)]], s.offen > 0.005 ? 2 : -1);
    if (!e.posten.length) { b.absatz('Im Zeitraum gibt es für diese Einheit keine Sollstellungen.'); continue; }
    const arten = [...new Set(e.posten.map((x) => x.art))];
    b.tabelle(['Monat', 'Art', 'Fällig', 'Bezahlt am', 'Soll', 'Bezahlt', 'Offen'],
      e.posten.map((x) => [monatText(x.monat), x.art, x.faellig ? dDatum(String(x.faellig).slice(0, 10)) : '–', x.zahldaten.length ? x.zahldaten.map((d) => dDatum(d)).join('\n') : '–', geld(x.betrag), geld(x.bezahlt), offenZelle(r2(x.betrag - x.bezahlt))]),
      [['Summe', '', '', '', geld(s.soll), geld(s.bez), offenZelle(s.offen)]], 4);
    if (arten.length > 1) {
      b.tabelle(['Summe je Art', 'Soll', 'Bezahlt', 'Offen'], arten.map((a) => { const t = summen(e.posten.filter((x) => x.art === a)); return [a, geld(t.soll), geld(t.bez), offenZelle(t.offen)]; }), undefined, 1);
    }
    b.absatz('Offene Beträge sind rot, Überzahlungen (Guthaben) grün. Maßgeblich sind die in der Verwaltung gebuchten Zahlungen.', 4);
  }
  return b.seitenzahlen().bytes();
}

/** Kontoumsätze eines Bankkontos wie ein Kontoauszug auf dem Briefpapier: Anfangsstand, jede Zeile mit laufendem Kontostand, Endstand.
 *  „Gebucht auf“ zeigt das Buchungskonto (mit Buchungsnummer) oder „offen“/„ignoriert“. */
export type UmsatzZeile = { datum: string; gegenpartei?: string | null; verwendungszweck?: string | null; gebuchtAuf: string; betrag: number; stand: number; ignoriert?: boolean };
export async function kontoumsaetzePdf(p: { objekt: string; adresse?: string; konto: string; zeitraum: string; von: string; bis: string; start: number; ende: number; zeilen: UmsatzZeile[]; hinweis?: string }): Promise<Uint8Array> {
  const b = new Brief(await absender()).neuerBrief();
  b.berichtKopf('Kontoumsätze', [[p.objekt, p.adresse].filter(Boolean).join(', '), p.konto, p.zeitraum, p.hinweis ?? ''], new Date().toISOString().slice(0, 10));
  // Ignorierte Umsätze haben keine Buchung: nicht bei Eingängen/Ausgängen (wie im Bestandsabgleich), sondern als eigener Posten
  const gezaehlt = p.zeilen.filter((z) => !z.ignoriert);
  const ein = gezaehlt.filter((z) => z.betrag > 0).reduce((a, z) => a + z.betrag, 0);
  const aus = gezaehlt.filter((z) => z.betrag < 0).reduce((a, z) => a + z.betrag, 0);
  const ign = Math.round(p.zeilen.filter((z) => z.ignoriert).reduce((a, z) => a + z.betrag, 0) * 100) / 100;
  const mitIgn = Math.abs(ign) >= 0.005;
  b.kennzahlen([['Anfangsstand', geld(p.start)], ['Eingänge', geld(ein)], ['Ausgänge', geld(aus)], ...(mitIgn ? [['Ignoriert', geld(ign)] as [string, string]] : []), ['Endstand', geld(p.ende)]], mitIgn ? 4 : 3);
  const fett = { fontStyle: 'bold' as const };
  const body: RowInput[] = [
    [dDatum(p.von), { content: 'Kontostand zu Beginn des Zeitraums', colSpan: 4, styles: { textColor: 90 } }, { content: geld(p.start), styles: fett }],
    ...p.zeilen.map((z) => [dDatum(z.datum), z.gegenpartei || '–', { content: z.verwendungszweck ?? '', styles: { textColor: 90, fontSize: 7 } }, z.gebuchtAuf,
      { content: geld(z.betrag), styles: { ...fett, textColor: z.betrag < 0 ? ROT : 25 } }, { content: geld(z.stand), styles: fett }] as RowInput),
  ];
  const foot: RowInput[] = [[dDatum(p.bis), { content: `Kontostand am Ende des Zeitraums (${p.zeilen.length} ${p.zeilen.length === 1 ? 'Umsatz' : 'Umsätze'})`, colSpan: 4 }, { content: geld(p.ende), styles: { halign: 'right' } }]];
  autoTable(b.doc, {
    startY: b.y, head: [['Datum', 'Gegenpartei', 'Verwendungszweck', 'Gebucht auf', 'Betrag', 'Kontostand']], body, foot, showFoot: 'lastPage', showHead: 'everyPage',
    margin: { left: 20, right: 20, top: b.abs.briefpapier ? b.obenFolge : 18, bottom: b.abs.briefpapier ? 297 - b.grenzeUnten : 18 },
    theme: 'plain',
    styles: { font: SCHRIFT(), fontSize: 8, cellPadding: { top: 1.7, bottom: 1.7, left: 1.4, right: 1.4 }, textColor: 25, overflow: 'linebreak', valign: 'top', ...ZEILE_STIL },
    headStyles: KOPF_STIL, footStyles: FUSS_STIL, alternateRowStyles: ZEBRA,
    columnStyles: { 0: { cellWidth: 18 }, 1: { cellWidth: 31 }, 2: { cellWidth: 'auto' }, 3: { cellWidth: 30 }, 4: { cellWidth: 20, halign: 'right' }, 5: { cellWidth: 21, halign: 'right' } },
    didParseCell: (h) => { if (h.section === 'head' && h.column.index >= 4) h.cell.styles.halign = 'right'; },
  });
  b.y = (b.doc as any).lastAutoTable.finalY + 8;
  b.platz(14);
  b.doc.setFontSize(8.5); b.doc.setTextColor(110);
  b.absatz(`Der Kontostand läuft Zeile für Zeile mit, wie auf dem Kontoauszug: Anfangsstand ${geld(p.start)} + Eingänge ${geld(ein)} − Ausgänge ${geld(-aus)}${mitIgn ? ` + ignorierte Umsätze ${geld(ign)}` : ''} = Endstand ${geld(p.ende)}.${p.zeilen.some((z) => z.ignoriert) ? ' Ignorierte Umsätze (ohne Buchung) zählen nicht bei Eingängen und Ausgängen.' : ''}`, 4);
  b.doc.setTextColor(0); b.doc.setFontSize(10.5);
  return b.seitenzahlen().bytes();
}
