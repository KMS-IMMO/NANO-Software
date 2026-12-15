// Rücklagen als eigener Bereich, getrennt von der Buchhaltung (Wunsch Serkan 07.12.2026):
// Anfangsbestand, Sonderzuführungen, Entnahmen, Endbestand von Hand oder per Kontoauszug-Scan; Zuführungen = gezahlter Rücklagen-Anteil
// der Hausgeld-Buchungen (je Einheit: wer zahlt, wer nicht); Zinserträge = Rest. Buchungen auf 1260/1261/1262 zählen nicht. Nur Demodaten.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const AUS = process.env.NEOSS_TEST_AUSGABE || path.join(__dirname, 'ausgabe'); fs.mkdirSync(AUS, { recursive: true });
const KOPF = '"Auftragskonto";"Buchungstag";"Valutadatum";"Buchungstext";"Verwendungszweck";"Glaeubiger ID";"Mandatsreferenz";"Kundenreferenz (End-to-End)";"Sammlerreferenz";"Lastschrift Ursprungsbetrag";"Auslagenersatz Ruecklastschrift";"Beguenstigter/Zahlungspflichtiger";"Kontonummer/IBAN";"BIC (SWIFT-Code)";"Betrag";"Waehrung";"Info"';
const z = (tag, text, zweck, name, betrag) => `"DE00370502990000000009";"${tag}";"${tag}";"${text}";"${zweck}";"";"";"";"";"";"";"${name}";"DE11370501980000000011";"COLSDE33XXX";"${betrag}";"EUR";"Umsatz gebucht"`;
const ZEILEN = [
  z('31.12.25', 'ABSCHLUSS', 'Abrechnung 31.12.2025 Kontostand am 31.12.2025 11.150,00 + Kontostand/Rechnungsabschluss am 31.12.2025 11.150,00 +', '', '0,00'),
  z('31.12.25', 'ZINSEN', 'Zinsen 2025', 'Sparkasse', '50,00'),
  z('15.06.25', 'UEBERWEISUNG', 'Dachrinne Rechnung 4711', 'Dachdecker Müller', '-800,00'),
  z('10.05.25', 'GUTSCHR. UEBERWEISUNG', 'Sonderzuführung Antennenmiete', 'WEG Hausgeldkonto', '250,00'),
  z('31.03.25', 'GUTSCHR. UEBERWEISUNG', 'Rücklage Q1', 'WEG Hausgeldkonto', '1.650,00'),
];
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1100 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  let fehler = 0;
  const ok = (n, c, ist) => { if (!c) fehler++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-')); const datei = path.join(dir, 'Ruecklagenkonto-2025.csv');
  fs.writeFileSync(datei, Buffer.from([KOPF, ...ZEILEN].join('\r\n'), 'latin1'));
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Rücklage Getrennthaus', strasse: 'Ring 9', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    await insert('bankkonten', { objekt_id: o, name: 'Rücklagenkonto', iban: 'DE00370502990000000009' });
    // W1 Anna zahlt alle 12 Monate, W2 Bernd nur Januar bis September
    for (const [nr, vn, mea, hg, rl, bezahlt] of [['W1', 'Anna', 600, 300, 100, 12], ['W2', 'Bernd', 400, 200, 50, 9]]) {
      const e = await insert('einheiten', { objekt_id: o, nummer: nr, mea });
      const pid = await insert('personen', { rolle: 'Eigentümer', vorname: vn, nachname: 'Muster' });
      await insert('eigentum', { einheit_id: e, person_id: pid, anteil: 100, von: '2020-01-01' });
      await insert('hausgeld', { einheit_id: e, gueltig_ab: '2025-01-01', betrag: hg, davon_ruecklage: rl });
      for (let m = 1; m <= 12; m++) {
        const monat = `2025-${String(m).padStart(2, '0')}`;
        const s = await insert('sollstellungen', { einheit_id: e, person_id: pid, monat, art: 'Hausgeld', betrag: hg, faellig: `${monat}-03` });
        if (m <= bezahlt) await insert('buchungen', { datum: `${monat}-03`, objekt_id: o, einheit_id: e, sollstellung_id: s, betrag: hg, text: 'Hausgeld', buchungskonto_id: await k('1010') });
      }
    }
    // Buchungen auf den Rücklagenkonten der Buchhaltung: zählen in der Rücklage nicht mehr
    for (const [nr, betrag] of [['1260', -999], ['1261', 777], ['1262', 33]]) await insert('buchungen', { datum: '2025-07-01', objekt_id: o, buchungskonto_id: await k(nr), betrag, text: 'Buchung ' + nr });
    return o;
  });
  const rl = async (j) => p.evaluate(async ([o, j]) => (await import('/src/logic/ruecklage.ts')).ruecklageJahr(o, j), [o, j]);
  let r = await rl(2025);
  ok('Ohne Eingaben: Zuführung Soll 1.800, gezahlt 1.650, offen 150; 1260/1261/1262 zählen nicht; Endbestand fehlt → rechnerisch 1.650, keine Zinsen',
    r.zufuehrung === 1800 && r.zufuehrungIst === 1650 && r.offen === 150 && r.sonder === 0 && r.entnahme === 0 && r.zinsen === 0 && r.endeHand === null && r.bestand === 1650, JSON.stringify(r));

  await p.goto(`http://localhost:5179/#/objekte/${o}/ruecklagen`); await p.waitForTimeout(2000);
  await p.locator('.rl-kopf select').first().selectOption('2025').catch(() => {}); await p.waitForTimeout(1800);
  const main = p.locator('main');
  const txt = async () => (await main.innerText()).replace(/[  ]/g, ' ');
  const feld = (l) => p.locator(`input[aria-label="${l}"]`);
  const td = async (l) => (await p.locator(`td[aria-label="${l}"]`).first().innerText()).replace(/[  ]/g, ' ');
  const setzen = async (l, w) => { await feld(l).click(); await feld(l).fill(w); await feld(l).press('Enter'); await p.waitForTimeout(1300); };
  ok('Seite: alle Werte von Hand eintragbar (Anfang, Zuführungen, Sonder, Entnahmen, Zinsen, Soli, KapESt, Ende); Zuführung zeigt 1.650,00 laut Hausgeld, Zinsen leer',
    await feld('Anfangsbestand 01.01.2025').count() === 1 && await feld('Sonderzuführungen 2025').count() === 1 && await feld('Entnahmen 2025').count() === 1
    && await feld('Endbestand 31.12.2025').count() === 1 && await feld('Zuführungen 2025').count() === 1 && await feld('Zinserträge 2025').count() === 1
    && await feld('Solidaritätszuschlag 2025').count() === 1 && await feld('Kapitalertragsteuer 2025').count() === 1
    && (await feld('Zuführungen 2025').inputValue()) === '1.650,00' && (await feld('Zinserträge 2025').inputValue()) === '');
  const t0 = await txt();
  ok('Je Einheit: W2 Bernd offen 150,00 „zahlt nicht voll“, W1 Anna gezahlt', /W1\s+Muster, Anna\s+1\.200,00 €\s+1\.200,00 €\s+0,00 €\s+gezahlt/.test(t0)
    && /W2\s+Muster, Bernd\s+600,00 €\s+450,00 €\s+150,00 €\s+zahlt nicht voll/.test(t0), t0.slice(t0.indexOf('je Einheit'), t0.indexOf('je Einheit') + 400));

  // Kontoauszug scannen (CSV): Anfang 10.000, Ende 11.150, Sonder 250, Entnahme 800 übernehmen
  await p.getByRole('button', { name: 'Kontoauszug scannen' }).click(); await p.waitForTimeout(500);
  await p.locator('input[aria-label="Kontoauszug Rücklagenkonto wählen"]').setInputFiles(datei); await p.waitForTimeout(2000);
  const dlg = p.locator('.rl-scan'); const dt = (await dlg.innerText()).replace(/[  ]/g, ' ');
  ok('Scan: Anfangs- und Endbestand erkannt (10.000,00 / 11.150,00)', /Anfangsbestand:\s*10\.000,00 €/.test(dt) && /Endbestand 31\.12\.:\s*11\.150,00 €/.test(dt), dt.slice(0, 600));
  const arten = await dlg.locator('select').evaluateAll((s) => s.map((x) => x.value));
  ok('Scan: Zuordnung vorgeschlagen (Zinsen, Entnahme, Sonder, Zuführung)', arten.join(',') === 'zinsen,entnahme,sonder,zufuehrung', arten.join(','));
  await dlg.screenshot({ path: path.join(AUS, 'ruecklage-scan.png') });
  await dlg.getByRole('button', { name: 'Übernehmen' }).click(); await p.waitForTimeout(2000);
  r = await rl(2025);
  ok('Nach dem Scan: 10.000 + 1.650 + 250 − 800 = 11.100 rechnerisch, Endbestand 11.150 → Zinsen 50,00', r.anfangsbestand === 10000 && r.sonder === 250 && r.entnahme === 800
    && r.endeHand === 11150 && r.rechnerisch === 11100 && r.zinsen === 50 && r.bestand === 11150, JSON.stringify(r));
  ok('Seite zeigt Zinserträge 50,00 und Hinweis', (await feld('Zinserträge 2025').inputValue()) === '50,00' && /Vom Kontoauszug übernommen/.test(await txt()), await feld('Zinserträge 2025').inputValue());

  // Von Hand ändern: Entnahme 900 → Zinsen 150
  await setzen('Entnahmen 2025', '900');
  r = await rl(2025);
  ok('Entnahme von Hand 900 → Zinsen 150,00', r.entnahme === 900 && r.zinsen === 150 && (await feld('Zinserträge 2025').inputValue()) === '150,00', JSON.stringify(r));
  // Steuern auf die Zinsen von Hand: Zinsen als Rest werden brutto (150 + 8,25 + 37,50 = 195,75), Endbestand bleibt 11.150
  await setzen('Solidaritätszuschlag 2025', '8,25'); await setzen('Kapitalertragsteuer 2025', '37,50');
  r = await rl(2025);
  ok('Soli 8,25 und KapESt 37,50 von Hand → Zinsen als Rest brutto 195,75, Endbestand 11.150', r.soli === 8.25 && r.kapest === 37.5 && r.zinsen === 195.75 && r.bestand === 11150 && r.differenz === null,
    JSON.stringify(r));
  // Zuführungen von Hand 1.700 (statt 1.650 laut Hausgeld) → Zinsen als Rest 145,75; offen bleibt laut Hausgeld 150
  await setzen('Zuführungen 2025', '1.700');
  r = await rl(2025);
  ok('Zuführungen von Hand 1.700 → zählen statt 1.650, Zinsen Rest 145,75, offen laut Hausgeld 150', r.zufuehrungIst === 1700 && r.zufuehrungAuto === 1650 && r.zinsen === 145.75 && r.offen === 150
    && /laut Hausgeld-Zahlungen 1\.650,00/.test(await txt()), JSON.stringify(r));
  // Zinsen von Hand 100 → passt nicht: rechnerisch 11.104,25, Differenz 45,75; Endbestand bleibt laut Kontoauszug
  await setzen('Zinserträge 2025', '100');
  r = await rl(2025);
  const t1 = await txt();
  ok('Zinsen von Hand 100 → Hinweis: Differenz 45,75 zum Kontoauszug, Endbestand bleibt 11.150', r.zinsen === 100 && r.rechnerisch === 11104.25 && r.differenz === 45.75 && r.bestand === 11150
    && /passen nicht zum Kontoauszug/.test(t1) && /Differenz 45,75/.test(t1), JSON.stringify(r) + ' ' + t1.slice(t1.indexOf('Rücklage je MEA'), t1.indexOf('Rücklage je MEA') + 300));
  await p.locator('.grid2.rl-grid').screenshot({ path: path.join(AUS, 'ruecklage-alles-von-hand.png') });
  // Zinsen von Hand auf 145,75 korrigiert → Summe passt genau
  await setzen('Zinserträge 2025', '145,75');
  r = await rl(2025);
  ok('Alles von Hand, Summe passt: Zinsen 145,75, Differenz 0, Hinweis „passt genau“', r.zinsenHand && r.zinsen === 145.75 && r.differenz === 0 && r.rechnerisch === 11150
    && /Summe passt genau/.test(await txt()), JSON.stringify(r));
  // ↺ bei Zinsen und Zuführungen: wieder Rest bzw. laut Hausgeld; Steuern löschen
  for (const l of ['Zinserträge 2025', 'Zuführungen 2025', 'Solidaritätszuschlag 2025', 'Kapitalertragsteuer 2025']) {
    await p.locator(`button[aria-label="${l} wieder laut Buchungen"]`).click(); await p.waitForTimeout(1300);
  }
  r = await rl(2025);
  ok('Nach ↺: Zuführung wieder 1.650 laut Hausgeld, Zinsen wieder Rest 150, keine Steuern', !r.zinsenHand && r.zufuehrungIst === 1650 && r.zinsen === 150 && r.soli === 0 && r.kapest === 0
    && r.hand.zufuehrung === null && r.hand.zinsen === null, JSON.stringify(r));
  await p.locator('.grid2.rl-grid').screenshot({ path: path.join(AUS, 'ruecklage-seite.png') });
  await p.locator('.rl-einheiten').screenshot({ path: path.join(AUS, 'ruecklage-einheiten.png') });
  const r26 = await rl(2026);
  ok('Folgejahr beginnt mit dem Endbestand 11.150,00', r26.anfangsbestand === 11150, JSON.stringify(r26));

  // Jahresabrechnung: gleiche Werte
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Rücklage Getrennthaus' }) }).first().selectOption({ label: 'Rücklage Getrennthaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  const sec = p.locator('section:has(h2:has-text("Vermögensbericht"))').first();
  ok('Jahresabrechnung: Anfang 10.000, Zuführung gezahlt 1.650 (Soll 1.800), Entnahme 900, Zinsen 150, Ende 11.150',
    (await feld('Rücklage Anfangsbestand 01.01.2025').inputValue()) === '10.000,00' && (await feld('Rücklage Zuführungen 2025').inputValue()) === '1.650,00'
    && (await feld('Rücklage Entnahmen 2025').inputValue()) === '900,00' && (await feld('Rücklage Zinserträge 2025').inputValue()) === '150,00'
    && (await feld('Rücklage Endbestand laut Kontoauszug 31.12.2025').inputValue()) === '11.150,00');
  ok('Vermögensbericht: Soll 11.300 (11.150 + 150 offen), Ist 11.150, offen 150', (await feld('Vermögensbericht Rücklage Soll').inputValue()) === '11.300,00'
    && (await feld('Vermögensbericht Rücklage Ist').inputValue()) === '11.150,00' && (await feld('Vermögensbericht Rücklage noch nicht gezahlt').inputValue()) === '150,00',
    await feld('Vermögensbericht Rücklage Soll').inputValue());
  await sec.locator('table.rl-kontrolle').screenshot({ path: path.join(AUS, 'ruecklage-abrechnung.png') });
  // Steuern in der Jahresabrechnung von Hand: gleiche Werte wie unter Rücklagen, Zinsen als Rest brutto, im Vermögensbericht als Abzug
  for (const [l, w] of [['Rücklage Solidaritätszuschlag 2025', '8,25'], ['Rücklage Kapitalertragsteuer 2025', '37,50']]) {
    await feld(l).click(); await feld(l).fill(w); await feld(l).press('Enter'); await p.waitForTimeout(1800);
  }
  r = await rl(2025);
  const vt = (await sec.innerText()).replace(/[  ]/g, ' ');
  ok('Jahresabrechnung: Soli 8,25 und KapESt 37,50 von Hand → gleiche Werte unter Rücklagen, Zinsen 195,75, Zeilen im Vermögensbericht',
    r.soli === 8.25 && r.kapest === 37.5 && (await feld('Rücklage Zinserträge 2025').inputValue()) === '195,75'
    && /Solidaritätszuschlag auf Zinsen 2025\s+-8,25/.test(vt) && /Kapitalertragsteuer auf Zinsen 2025\s+-37,50/.test(vt), vt.slice(vt.indexOf('Zinserträge'), vt.indexOf('Zinserträge') + 600));
  await sec.locator('table.rl-kontrolle').screenshot({ path: path.join(AUS, 'ruecklage-abrechnung-steuern.png') });
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' | '));
  await b.close();
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
