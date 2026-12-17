// Komplettest: startet die Vorschau (Demodaten im Browser) und prüft Abrechnungen, Bank, alle Seiten hell und dunkel,
// Mietverwaltung, Erfassen, Papierkorb, Excel-Import und Zählerstände. Aufruf: npm run komplettest. Ergebnis 0 = alles grün, sonst 1.
// Läuft vor jedem Update; schlägt etwas fehl, wird das Update nicht eingespielt.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HIER = dirname(fileURLToPath(import.meta.url));
const WURZEL = join(HIER, '..', '..');
const AUS = join(HIER, 'ausgabe'); mkdirSync(AUS, { recursive: true });
const PORT = 5179;

const frei = () => new Promise((ok) => { const s = net.createServer().once('error', () => ok(false)).once('listening', () => s.close(() => ok(true))).listen(PORT, '127.0.0.1'); });
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
async function bereit() {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) return true; } catch { /* startet noch */ } await warte(1000); }
  return false;
}
function lauf(datei, env = {}) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, [join(HIER, datei)], { cwd: WURZEL, env: { ...process.env, ...env, NEOSS_TEST_AUSGABE: AUS } });
    let aus = ''; p.stdout.on('data', (d) => { aus += d; }); p.stderr.on('data', (d) => { aus += d; });
    const t = setTimeout(() => p.kill('SIGKILL'), 15 * 60e3);
    p.on('close', (code) => { clearTimeout(t); ok({ code, aus }); });
  });
}

if (!(await frei())) { console.error(`Port ${PORT} ist belegt. Bitte die laufende Vorschau (vite) beenden und neu starten.`); process.exit(2); }
const vite = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vite', '--port', String(PORT), '--strictPort'], { cwd: WURZEL, stdio: 'ignore', detached: process.platform !== 'win32' });
const ende = () => { try { process.platform === 'win32' ? vite.kill() : process.kill(-vite.pid, 'SIGTERM'); } catch { /* schon beendet */ } };
process.on('exit', ende); process.on('SIGINT', () => process.exit(130));

const ergebnis = [];
const melde = (name, gut, info = '') => { ergebnis.push({ name, gut, info }); console.log(`${gut ? 'OK  ' : 'FAIL'} ${name}${info ? ' – ' + info : ''}`); };
try {
  if (!(await bereit())) { melde('Vorschau startet', false, 'vite antwortet nicht'); throw 0; }
  await warte(2000);
  // 1) Simulation eines Abrechnungsjahres (WEG): Ergebnis muss genau dem erwarteten Stand entsprechen
  const sim = await lauf('sim.cjs', { TEIL2: '1', TEIL3: '1', UI: '1' });
  writeFileSync(join(AUS, 'sim.txt'), sim.aus);
  const ohneUi = (t) => t.split('\n').filter((z) => !z.startsWith('UI')).join('\n').trim();
  const soll = ohneUi(readFileSync(join(HIER, 'sim-erwartet.txt'), 'utf8')), ist = ohneUi(sim.aus);
  if (soll === ist) melde('Abrechnungsjahr WEG (Bank, Hausgeld, Abrechnung, Vermögensbericht)', true);
  else {
    const a = soll.split('\n'), b = ist.split('\n'); const i = a.findIndex((z, k) => z !== b[k]);
    melde('Abrechnungsjahr WEG (Bank, Hausgeld, Abrechnung, Vermögensbericht)', false, `Abweichung ab Zeile ${i + 1}: erwartet „${(a[i] ?? '').trim().slice(0, 120)}“, ist „${(b[i] ?? '').trim().slice(0, 120)}“ (ganz: ausgabe/sim.txt)`);
  }
  // 2) Alle Seiten hell und dunkel: keine Fehler, kein „undefined“/„NaN“
  for (const [datei, name] of [['crawl.cjs', 'Alle Seiten hell'], ['crawl-dunkel.cjs', 'Alle Seiten dunkel']]) {
    const r = await lauf(datei); writeFileSync(join(AUS, datei.replace('.cjs', '.txt')), r.aus);
    const errs = /^ERRS \[\]$/m.test(r.aus), auff = /^AUFFAELLIG \[\]$/m.test(r.aus), n = (r.aus.match(/^URLS (\d+)/m) ?? [])[1];
    melde(name, r.code === 0 && errs && auff, `${n ?? '?'} Seiten${errs ? '' : ', Fehler in der Konsole'}${auff ? '' : ', auffällige Texte'} (ausgabe/${datei.replace('.cjs', '.txt')})`);
  }
  // 3) Prüflisten: jede Zeile OK, keine FAIL
  for (const [datei, name] of [['neu.cjs', 'Mietverwaltung über ein Jahr'], ['erfassen.cjs', 'Schneller erfassen'], ['papierkorb.cjs', 'Papierkorb'], ['import.cjs', 'Excel-Import und Zählerstände'], ['anschrift.cjs', 'Anschrift Eigentümer (WEG)'], ['hausgeld-aufteilung.cjs', 'Hausgeld mit NK des Mieters (WEG)'], ['eigentuemer-klick.cjs', 'Klick auf Eigentümer und Mieter (WEG)'], ['rechnung-erfassen.cjs', 'Rechnung erfassen mit Konto-Rad'], ['einheit-ordner.cjs', 'Ordner je Einheit in der Ablage'], ['eigene-ordner.cjs', 'Dokumente: eigene Ordner und Unterordner anlegen, umbenennen, löschen, Dokumente verschieben'], ['briefpapier.cjs', 'Briefpapier im App-Design und Schrift'], ['schreiben.cjs', 'Schreiben je Liegenschaft auf dem Briefpapier: Einzelbrief, Serienbrief an Eigentümer/Mieter, Ablage, Papierkorb'], ['microsoft365.cjs', 'Kommunikation mit Microsoft 365 (Postfach, Akte, Kalender)'], ['jahressperre.cjs', 'Jahressperre nach Buchungsjahr'], ['splittbuchung.cjs', 'Splittbuchung auf mehrere Konten'], ['ruecklage-sonder.cjs', 'Rücklage-Sonderzuführung von Hand und EÜR-Häkchen'], ['abrechnung-anpassen.cjs', 'Gesamtkosten anpassen und Verbrauch in €'], ['pruefbericht.cjs', 'Befunde Prüfbericht: offene Rechnungen, Jahressperre Bank, Rücklage'], ['vollstaendig.cjs', 'Echtbetrieb: Systemkonten, Protokoll, Heizkosten, Mehrheiten, Kontenentwicklung, Mahngebühren'], ['kontoabgleich.cjs', 'Kontoabgleich zur Jahresabrechnung, KI-Agent entfernt'], ['zahler-objekt.cjs', 'Hausgeld-/Mietzahlung: nur Zahler der Liegenschaft, falsche Zuordnung reparieren'], ['handzahlung-datum.cjs', 'Als bezahlt buchen: Vorjahresposten am Fälligkeitstag, späte Handzahlungen datieren'], ['kontoabgleich-differenz.cjs', 'Kontoabgleich: Ursache einer Differenz finden und fehlenden Umsatz nachtragen'], ['oberflaeche.cjs', 'Oberfläche: Suche, mehrere Zahler/Gemeinschaft, Datum je Einheit, Kalender, Prozentprognose, Arial'], ['kontostand-ea.cjs', 'Einnahmen & Ausgaben mit Kontostand: Bankstatus, Verbinden statt doppelt buchen, bar, laufender Stand'], ['hausgeld-bearbeiten.cjs', 'Hausgeld-Stände bearbeiten und löschen'], ['kontostart.cjs', 'Einnahmen & Ausgaben: Kontostand zum 01.01. von Hand je Bankkonto und Jahr'], ['auszug-anfangsstand.cjs', 'Kontoauszug-CSV: Anfangsstand aus den Rechnungsabschlüssen, beim erneuten Einlesen übernehmen'], ['abschluss-liste.cjs', 'Abschlüsse je Liegenschaft auflisten und den jüngsten löschen'], ['ignoriert.cjs', 'Einnahmen & Ausgaben: ignorierte Kontoumsätze nachträglich buchen, zurückholen, löschen'], ['differenz-gruende.cjs', 'Eigentümerabrechnung: Differenz in der Kontoentwicklung vollständig in Gründe zerlegt'], ['verteilung-direkt.cjs', 'Abrechnungen: einer Einheit zugeordnete Kosten gehen an diese Einheit, nur der Rest nach Schlüssel'], ['posten-loeschen.cjs', 'Sollstellungen löschen: verbundene Zahlungen werden gelöst (einzeln und mehrere)'], ['lose-zahlungen.cjs', 'Zahlungen aus der Transaktionsliste automatisch mit ihren Sollstellungen verbinden, Als bezahlt buchen ohne Doppelbuchung, doppelte Handbuchungen in den Papierkorb'], ['verteilung-belege.cjs', 'Abrechnung nach Verteilung in Einnahmen & Ausgaben: Schlüssel in der Tabelle, Anteil je Beleg und Einheit, Abgleich'], ['ruecklage-entnahme.cjs', 'WEG-Abrechnung: Entnahme Rücklage (1261) als Kostenzeile, verrechnet sich mit der bezahlten Rechnung'], ['ruecklage-block.cjs', 'WEG-Abrechnung: Rücklage Anfang, Ende und Veränderung (grün/rot) in Gesamt- und Einzelabrechnung, Endbestand laut Kontoauszug'], ['betrag-eingabe.cjs', 'Betragsfelder: Tausenderpunkte beim Tippen, Cent nach Komma, ,00 beim Verlassen, Einfügen umrechnen'], ['neue-konten.cjs', 'Neue Konten (Kabel-TV, Schädlingsbekämpfung, Legionellen, Rauchwarnmelder, Erträge, Büro, Mietverwaltung) im Kontenplan und in der Abrechnung'], ['zahlung-gebuendelt.cjs', 'Einnahmen & Ausgaben: auf mehrere Posten verrechnete Zahlung als eine Zeile mit vollem Betrag, im PDF ebenso'], ['nk-nur-mieter.cjs', 'WEG-Nebenkostenabrechnung: Kosten nur für den Mieter einer Einheit (z. B. Grundsteuer B), nicht in der Hausgeldabrechnung'], ['nk-guthaben.cjs', 'Nebenkostenabrechnung: Guthaben aus Überzahlung zählt nicht als Vorauszahlung, Summe oben = Mieter-Ergebnisse'], ['buchung-notiz.cjs', 'Notiz zur Buchung: im Buchen-Fenster erfassen, in Einnahmen & Ausgaben sichtbar, beim Bearbeiten ändern'], ['kontoumsaetze-druck.cjs', 'Kontoumsätze als PDF: Briefpapier, Anfangs- und Endstand, laufender Kontostand, Gebucht auf'], ['transaktionsliste.cjs', 'Transaktionsliste: alle Buchungen nach Datum, jedes Feld in der Zeile bearbeitbar, Jahressperre, Drucken, Löschen'], ['liegenschaft-rad.cjs', 'Liegenschaft wechseln über das drehende Rad'], ['abrechnung-jahre.cjs', 'Jahresabrechnungen als Liste: abgeschlossen oder in Bearbeitung, öffnen, Abrechnung eines Jahres löschen (Buchungen bleiben)'], ['zwei-fenster.cjs', 'Zwei Fenster: Seite lädt nach Speichern im anderen Fenster ohne Aufblitzen neu, offene Eingaben bleiben'], ['kontostand-hand.cjs', 'Einnahmen & Ausgaben: Kontostand laut Bank von Hand für Jahre ohne Kontoauszüge'], ['bestand-abgleich.cjs', 'Transaktionsliste: Bestandsabgleich Anfangsbestand + Buchungen = Endbestand laut Kontoauszug'], ['stammdaten.cjs', 'Stammdaten der Liegenschaft: Einheiten, Haustechnik, Energieversorger, Ableseunternehmen'], ['ruecklage-getrennt.cjs', 'Rücklagen als eigener Bereich: Anfang, Sonder, Entnahmen, Ende von Hand oder per Kontoauszug-Scan, Zuführung aus gezahltem Hausgeld je Einheit, Zinsen als Rest'], ['einnahmen-je-einheit.cjs', 'Hausgeldabrechnung: Einnahmen je Einheit als eigene Liste mit Zwischensumme'], ['heiz-mahn-eigentuemer.cjs', 'Heizkosten ohne Messdienst 70/30, Mahngebühren als Ertrag der WEG, Warnung ohne Eigentümer'], ['versammlung-zwischenspeichern.cjs', 'Versammlung einberufen: Zwischenspeichern-Knopf, Strg+S, Entwurf übersteht Neuladen, Verwerfen'], ['wirtschaftsplan-druck.cjs', 'Wirtschaftsplan: PDF ohne Entwurf, nach dem Drucken in Dokumente › 09 - Beschluss - EGT › Wirtschaftsplan Jahr abgelegt, kein doppelter Eintrag'], ['hand-hausgeld.cjs', 'Hausgeld nicht automatisch zuordnen: nur von Hand gewählte Monate, Abweichungen mit „Monat zuordnen“, kein Bank-Vorschlag'], ['miete-von-hand.cjs', 'Mieten wie Hausgeld mit Monat von Hand: Buchen-Fenster mit 1000 und Monatswahl, Teile auf 1000/1001, Bank „Miete buchen …“, „Übernehmen“ nach 3 gleichen'], ['nk-mehrzahlung.cjs', 'Mehr- oder Minderzahlung auf die NK des Monats: Hinweis in den Sollstellungen, zählt in der NK-Abrechnung, Konto passt nicht zum Posten umhängen'], ['einheit-wahl.cjs', 'Zahler-Auswahl beim Buchen: eine Zeile je Einheit (Einheit, Etage, Name), Vorschlag aus dem Verwendungszweck, Buchung nur auf die gewählte Einheit'], ['nk-pflicht.cjs', 'Mieter anlegen: Kaltmiete freiwillig, NK-Vorauszahlung Pflicht, Sollstellungen ohne Kaltmiete'], ['endpruefung.cjs', 'Endprüfung: Prüfhaus WEG und Mietverwaltung, von Hand gerechnete Sollwerte (Eigentümerwechsel, getrennte Rücklage, Personen, Gesamt-MEA, NK des Mieters)']]) {
    const r = await lauf(datei); writeFileSync(join(AUS, datei.replace('.cjs', '.txt')), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde(name, r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
  // 4) PDF-Export nur Einnahmen / nur Ausgaben (eigene Zeile, damit weitere Prüflisten oben ohne Konflikt dazukommen)
  {
    const r = await lauf('export-einnahmen-ausgaben.cjs'); writeFileSync(join(AUS, 'export-einnahmen-ausgaben.txt'), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde('PDF-Export nur Einnahmen und nur Ausgaben', r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
  // 5) Bankkonten bearbeiten und löschen (eigene Zeile, damit weitere Prüflisten oben ohne Konflikt dazukommen)
  {
    const r = await lauf('bankkonten.cjs'); writeFileSync(join(AUS, 'bankkonten.txt'), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde('Bankkonten bearbeiten und löschen (Papierkorb, Buchungen behalten)', r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
  // 6) Manuelle Verteilung mit negativer Gesamtsumme (Gutschrift/Erstattung)
  {
    const r = await lauf('verteilung-negativ.cjs'); writeFileSync(join(AUS, 'verteilung-negativ.txt'), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde('Manuelle Verteilung mit negativen Beträgen (Gutschrift)', r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
  // 7) Zahlungsliste je Einheit als PDF (Sollstellungen)
  {
    const r = await lauf('zahlungsliste.cjs'); writeFileSync(join(AUS, 'zahlungsliste.txt'), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde('Zahlungsliste je Einheit als PDF (eine Einheit, alle Einheiten)', r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
  // 8) Direkt einer Einheit zugeordnete Kosten als eigene Zeile in der Einzelabrechnung
  {
    const r = await lauf('direkt-zeilen.cjs'); writeFileSync(join(AUS, 'direkt-zeilen.txt'), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde('Einzelabrechnung: Direktkosten als eigene Zeile, Gesamt × Schlüssel = Anteil, Hinweis auf andere Einheiten', r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
  // 9) Rückgängig-Pfeil in der Abrechnung: Eingaben Schritt für Schritt zurücknehmen und wiederherstellen
  {
    const r = await lauf('rueckgaengig.cjs'); writeFileSync(join(AUS, 'rueckgaengig.txt'), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde('Abrechnung: Rückgängig-Pfeil nimmt Änderungen Schritt für Schritt zurück, Wiederherstellen, ⌘Z, Buchungen bleiben', r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
  // 10) Befunde der Prüfung vom 16.12.2026 (Miteigentümer, Rücklage, Auswertung, Eigentümerabrechnung, DATEV, Datum)
  {
    const r = await lauf('pruefung-1612.cjs'); writeFileSync(join(AUS, 'pruefung-1612.txt'), r.aus);
    const okN = (r.aus.match(/^OK /gm) ?? []).length, fail = r.aus.split('\n').filter((z) => /^(FAIL|FEHL)/.test(z));
    melde('Prüfung 16.12.: Miteigentümer gemeinsam, Rücklage nach Zahltag, gleicher Rücklagenstand, nur bezahlte Rechnungen, DATEV-Konten, Ortszeit', r.code === 0 && okN > 0 && !fail.length, `${okN} Prüfungen grün${fail.length ? `, ${fail.length} rot: ${fail.join(' | ').slice(0, 300)}` : ''}${r.code ? `, Abbruch (Code ${r.code})` : ''}`);
  }
} catch { /* Ergebnis steht unten */ }
const rot = ergebnis.filter((e) => !e.gut);
const text = `Komplettest ${new Date().toLocaleString('de-DE')}: ${rot.length ? `${rot.length} von ${ergebnis.length} ROT` : `alle ${ergebnis.length} Teile grün`}\n` + ergebnis.map((e) => `${e.gut ? 'OK  ' : 'FAIL'} ${e.name}${e.info ? ' – ' + e.info : ''}`).join('\n') + '\n';
writeFileSync(join(AUS, 'bericht.txt'), text);
console.log('\n' + text);
ende();
process.exit(rot.length || !ergebnis.length ? 1 : 0);
