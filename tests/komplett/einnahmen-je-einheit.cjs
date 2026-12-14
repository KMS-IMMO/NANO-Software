// Hausgeldabrechnung, Einnahmen: das aufgeklappte Konto 1010 Hausgeld zeigt jede Einheit als eigene Liste
// (Buchungen nach Datum) mit Zwischensumme; Buchungen ohne Einheit stehen zuletzt unter „Ohne Einheit“.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  let fail = 0;
  const ok = (n, c, ist) => { if (!c) fail++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`); };
  const txt = (s) => s.replace(/\s+/g, ' ').trim();
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const k = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1010'`))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Einnahmen Testhaus', strasse: 'Weg 2', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const es = [];
    for (const [nr, lfd] of [['EG', 1], ['1. OG', 2], ['2. OG', 3]]) es.push(await insert('einheiten', { objekt_id: o, nummer: nr, lfd_nr: lfd, flaeche: 60, mea: 333 }));
    // bewusst gemischt nach Datum, wie aus dem Bankimport
    const z = [['2025-01-02', 1, 200], ['2025-01-02', 0, 300], ['2025-01-03', 2, 150], ['2025-02-02', 0, 300], ['2025-02-03', 1, 200], ['2025-03-01', 2, 150], ['2025-01-15', 0, 300]];
    for (const [datum, i, betrag] of z) await insert('buchungen', { datum, objekt_id: o, buchungskonto_id: k, einheit_id: es[i], betrag, text: 'Hausgeld' });
    await insert('buchungen', { datum: '2025-05-05', objekt_id: o, buchungskonto_id: k, betrag: 50, text: 'Hausgeld ohne Zuordnung' });
  });
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Einnahmen Testhaus' }) }).first().selectOption({ label: 'Einnahmen Testhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2000);
  const konto = p.locator('.abr-uebersicht tr:has(td:text-is("1010"))').first();
  await konto.locator('button.aufklapp').click(); await p.waitForTimeout(600);
  const tab = p.locator('.abr-uebersicht tr.belege-zeile table.belege').last();
  const koepfe = (await tab.locator('tr.ein-einheit-kopf').allInnerTexts()).map(txt);
  ok('Je Einheit eine Liste in der Reihenfolge der Einheiten, ohne Einheit zuletzt', koepfe.join(' | ') === 'EG · 3 Buchungen | 1. OG · 2 Buchungen | 2. OG · 2 Buchungen | Ohne Einheit · 1 Buchung', koepfe.join(' | '));
  const summen = (await tab.locator('tr.ein-einheit-summe').allInnerTexts()).map(txt);
  ok('Zwischensumme je Einheit', summen.join(' | ') === 'Summe EG +900,00 € | Summe 1. OG +400,00 € | Summe 2. OG +300,00 € | Summe Ohne Einheit +50,00 €', summen.join(' | '));
  const eg = (await tab.locator('tbody.ein-einheit-gruppe').first().locator('tr:not(.ein-einheit-kopf):not(.ein-einheit-summe) td:first-child').allInnerTexts()).map(txt);
  ok('Innerhalb der Einheit nach Datum', eg.join(',') === '2.1.2025,15.1.2025,2.2.2025', eg.join(','));
  const gesamt = txt(await konto.innerText());
  ok('Kontosumme unverändert 1.650,00 €', /1\.650,00/.test(gesamt), gesamt);
  if (process.env.BILDER) await p.screenshot({ path: require('path').join(process.env.BILDER, 'einnahmen-je-einheit.png'), fullPage: true });
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' / '));
  await b.close();
  process.exit(fail ? 1 : 0);
})();
