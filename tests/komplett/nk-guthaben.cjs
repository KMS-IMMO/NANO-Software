// Nebenkostenabrechnung (Mietverwaltung): ein Guthaben aus Überzahlung (gebucht auf 1001) ist keine NK-Vorauszahlung.
// Die Summe „Vorauszahlungen der Mieter“ oben muss mit den Vorauszahlungen im Ergebnis je Mieter übereinstimmen.
// Fehler vorher: oben 9.030 €, in den Mieter-Ergebnissen zusammen 8.950 € (80 € Überzahlung doppelt gezählt). Nur Demodaten.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (x) => x.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n), fullPage: true }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const nk = await k('1001'), wasser = await k('1215');
    const o = await insert('objekte', { verwaltungsart: 'Miete', name: 'Guthaben Testhaus', strasse: 'Gasse 3', plz: '50667', ort: 'Köln' });
    for (const nr of ['EG', 'OG']) {
      const e = await insert('einheiten', { objekt_id: o, nummer: nr, flaeche: 60 });
      const mid = await insert('personen', { rolle: 'Mieter', vorname: 'Mieter', nachname: nr });
      const v = await insert('mietvertraege', { einheit_id: e, mieter_id: mid, beginn: '2024-01-01', kaltmiete: 500, nk_vorauszahlung: 100, personenzahl: 1, mietart: 'Standard' });
      for (let m = 1; m <= 12; m++) {
        const monat = `2025-${String(m).padStart(2, '0')}`;
        const s = await insert('sollstellungen', { vertrag_id: v, einheit_id: e, person_id: mid, monat, art: 'NK', betrag: 100, faellig: `${monat}-03` });
        await insert('buchungen', { datum: `${monat}-03`, betrag: 100, buchungskonto_id: nk, objekt_id: o, einheit_id: e, sollstellung_id: s, text: `NK ${monat}: Mieter ${nr}` });
      }
      if (nr === 'EG') await insert('buchungen', { datum: '2025-06-10', betrag: 80, buchungskonto_id: nk, objekt_id: o, einheit_id: e, text: 'Überzahlung / Guthaben: Mieter EG' });
    }
    await insert('buchungen', { datum: '2025-03-01', objekt_id: o, buchungskonto_id: wasser, betrag: -1000, text: 'Wasser Haus' });
  });
  await p.goto('http://localhost:5179/#/nebenkosten'); await p.waitForTimeout(1500);
  { const s = p.locator('select').filter({ has: p.locator('option', { hasText: 'Guthaben Testhaus' }) }).first(); const v = await s.locator('option', { hasText: 'Guthaben Testhaus' }).first().getAttribute('value'); await s.selectOption(v); }
  await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  await bild('nk-guthaben.png');
  const summe = (await p.locator('.abr-uebersicht tfoot tr:has-text("Summe Einnahmen")').first().innerText()).replace(/\s+/g, ' ');
  ok('Vorauszahlungen der Mieter oben: 2.400,00 (ohne 80 € Guthaben)', summe.includes('2.400,00'), summe);
  const zeilen = (await p.locator('section.card:has(h2:text-is("Ergebnis je Mieter")) tbody tr').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  ok('Ergebnis je Mieter: je 1.200,00 Vorauszahlung', zeilen.length === 2 && zeilen.every((z) => z.includes('1.200,00')), zeilen.join(' | '));
  const hinweis = (await p.locator('.abr-uebersicht p:has-text("Nicht als Vorauszahlung gezählt")').allInnerTexts()).join(' ');
  ok('Hinweis zum Guthaben 80,00 € sichtbar', hinweis.includes('80,00'), hinweis.slice(0, 200));
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
