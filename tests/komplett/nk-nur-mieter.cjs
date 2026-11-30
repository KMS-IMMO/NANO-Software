// WEG: Kosten, die nur der Mieter einer Einheit trägt (z. B. Grundsteuer B laut Bescheid des Eigentümers), werden in der
// Nebenkostenabrechnung mit „Gilt für: nur Mieter von …“ erfasst. Sie sind keine Buchung: nur in der Nebenkostenabrechnung
// dieser Einheit, nicht in der Hausgeldabrechnung, nicht in Einnahmen & Ausgaben.
// Fehler vorher: „Kostenposition hinzufügen“ legte eine Buchung für die ganze WEG an, die Grundsteuer ging nach MEA an alle Eigentümer.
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
  const d = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const k = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1215'`))[0].id;
    const gst = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1226'`))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Grundsteuer Testhaus', strasse: 'Gasse 9', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const es = [];
    for (const [nr, mea, verm] of [['W1', 400, 1], ['W2', 300, 1], ['W3', 300, 0]]) {
      const e = await insert('einheiten', { objekt_id: o, nummer: nr, flaeche: 60, mea, vermietet: verm }); es.push(e);
      const pid = await insert('personen', { rolle: 'Eigentümer', vorname: 'Eigner', nachname: nr }); await insert('eigentum', { einheit_id: e, person_id: pid, anteil: 100, von: '2020-01-01' });
      if (verm) {
        const mid = await insert('personen', { rolle: 'Mieter', vorname: 'Mieter', nachname: nr });
        await insert('mietvertraege', { einheit_id: e, mieter_id: mid, beginn: '2024-01-01', kaltmiete: 500, nk_vorauszahlung: 100, personenzahl: 1, zahlung_an: 'Eigentümer', mietart: 'Standard' });
      }
    }
    await insert('buchungen', { datum: '2025-03-01', objekt_id: o, buchungskonto_id: k, betrag: -1000, text: 'Wasser Haus' });
    return { o, es, k, gst };
  });

  await p.goto('http://localhost:5179/#/nebenkosten'); await p.waitForTimeout(1500);
  { const s = p.locator('select').filter({ has: p.locator('option', { hasText: 'Grundsteuer Testhaus' }) }).first(); const v = await s.locator('option', { hasText: 'Grundsteuer Testhaus' }).first().getAttribute('value'); await s.selectOption(v); }
  await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2000);

  // Grundsteuer B 250 € nur für den Mieter von W1
  await p.locator('.abr-uebersicht button:has-text("Kostenposition hinzufügen")').click(); await p.waitForTimeout(300);
  const f = p.locator('.abr-uebersicht .abr-neu').first();
  ok('Auswahl „Gilt für“ in der WEG-Nebenkostenabrechnung', await f.locator('label:has-text("Gilt für") select').count() === 1);
  await f.locator('label:has-text("Buchungskonto") select').selectOption(String(d.gst));
  await f.locator('label:has-text("Text") input').fill('Grundsteuer B 2025 laut Bescheid');
  await f.locator('label:has-text("Betrag") input').fill('250');
  // ohne Wahl: Hinweis, nichts gespeichert
  await f.locator('button:has-text("Hinzufügen")').click(); await p.waitForTimeout(400);
  ok('Ohne „Gilt für“ kommt ein Hinweis', await p.locator('.abr-uebersicht .error').count() > 0);
  await f.locator('label:has-text("Gilt für") select').selectOption(String(d.es[0]));
  await f.locator('button:has-text("Hinzufügen")').click(); await p.waitForTimeout(2000);
  await bild('nk-nur-mieter.png');

  const z = (await p.locator('.abr-uebersicht tr:has(td:text-is("1226"))').first().innerText()).replace(/\s+/g, ' ');
  ok('Konto 1226 in der Nebenkostenabrechnung mit 250,00 (davon nur NK)', z.includes('250,00') && /nur NK/.test(z), z);
  const nkZeilen = (await p.locator('section.card:has(h2:text-is("Ergebnis je Mieter")) tbody tr').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  const w1 = nkZeilen.find((x) => /\bW1\b/.test(x)) ?? '', w2 = nkZeilen.find((x) => /\bW2\b/.test(x)) ?? '';
  ok('Mieter W1: 400 Wasser (MEA) + 250 Grundsteuer = 650,00', w1.includes('650,00'), w1);
  ok('Mieter W2: nur 300,00 Wasser, keine Grundsteuer', w2.includes('300,00') && !w2.includes('550,00'), w2);
  const abg = (await p.locator('.abr-abgleich').innerText()).replace(/\s+/g, ' ');
  ok('Abgleich: kein Fehler, Hinweis „nur für die Nebenkostenabrechnung“', !(await p.locator('.abr-abgleich.warn').count()) && abg.includes('nur für die Nebenkostenabrechnung'), abg.slice(0, 200));

  const r = await p.evaluate(async ([d]) => {
    const v = await import('/src/logic/verteilung.ts'); const nk = await import('/src/logic/nebenkosten.ts'); const { db } = await import('/src/db/index.ts');
    const buch = (await db.select('SELECT COUNT(*) AS n FROM buchungen WHERE objekt_id = $1 AND buchungskonto_id = $2', [d.o, d.gst]))[0].n;
    const nkRows = await db.select('SELECT * FROM nk_kosten WHERE objekt_id = $1', [d.o]);
    const hg = (await v.kostenErmitteln(d.o, 2025, false, { nurBezahlt: true })).map((x) => x.nummer).join(',');
    // Zweiter Betrag auf einem Konto, das schon gebucht ist: 50 € Wasser nur für W2 (geht vorab an W2, Rest nach MEA)
    await db.execute('INSERT INTO nk_kosten (objekt_id, einheit_id, jahr, buchungskonto_id, datum, betrag, text) VALUES ($1, $2, 2025, $3, $4, 50, $5)', [d.o, d.es[1], d.k, '2025-12-31', 'Zähler W2']);
    const n = await nk.nkBerechnen(d.o, 2025);
    const s = n.erg.filter((x) => x.nutzer.art === 'Mieter').map((x) => x.summe).join('/');
    const p1215 = n.positionen.find((x) => x.konto_id === d.k);
    return { buch, nk: nkRows.length, einheit: nkRows[0]?.einheit_id, hg, s, p1215: p1215?.betrag, nurNk: p1215?.nurNk };
  }, [d]);
  ok('Keine Buchung auf 1226 (nicht in Einnahmen & Ausgaben)', Number(r.buch) === 0, r.buch);
  ok('Ein Eintrag „nur Nebenkostenabrechnung“ für W1', r.nk === 1 && r.einheit === d.es[0], `${r.nk} / ${r.einheit}`);
  ok('Hausgeldabrechnung ohne Grundsteuer (nur 1215)', r.hg === '1215', r.hg);
  ok('Auf vorhandenem Konto: 50 € gehen ganz an W2 (650 / 350)', r.s === '650/350', r.s);
  ok('Konto 1215: 1.050 gesamt, davon 50 nur NK', r.p1215 === 1050 && r.nurNk === 50, `${r.p1215} / ${r.nurNk}`);

  // Hausgeldabrechnung: kein 1226, Eigentümer W1 nur 400,00
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Grundsteuer Testhaus' }) }).first().selectOption({ label: 'Grundsteuer Testhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2000);
  ok('Hausgeldabrechnung: keine Zeile 1226', await p.locator('.abr-uebersicht tr:has(td:text-is("1226"))').count() === 0);
  const zeilen = (await p.locator('section.card:has(h2:text-is("Einzelabrechnungen")) tbody tr').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  const e1 = zeilen.find((x) => x.startsWith('W1')) ?? '';
  ok('Hausgeldabrechnung: Eigentümer W1 trägt 400,00, keine Grundsteuer', /\b400,00/.test(e1) && !/650,00/.test(e1), e1);

  // Eintrag in der Nebenkostenabrechnung wieder löschen
  await p.goto('http://localhost:5179/#/nebenkosten'); await p.waitForTimeout(1500);
  { const s = p.locator('select').filter({ has: p.locator('option', { hasText: 'Grundsteuer Testhaus' }) }).first(); const v = await s.locator('option', { hasText: 'Grundsteuer Testhaus' }).first().getAttribute('value'); await s.selectOption(v); }
  await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2000);
  const z2 = p.locator('.abr-uebersicht tr:has(td:text-is("1226"))').first();
  await z2.locator('button.aufklapp').click(); await p.waitForTimeout(500);
  const beleg = p.locator('.abr-uebersicht table.belege tr:has-text("nur Nebenkostenabrechnung")').first();
  ok('Beleg zeigt Herkunft „nur Nebenkostenabrechnung“ und Einheit W1', (await beleg.innerText()).includes('W1'));
  await beleg.locator('button[title="Löschen"]').click(); await p.waitForTimeout(1500);
  const rest = await p.evaluate(async ([d]) => { const { db } = await import('/src/db/index.ts'); return (await db.select('SELECT COUNT(*) AS n FROM nk_kosten WHERE objekt_id = $1 AND buchungskonto_id = $2', [d.o, d.gst]))[0].n; }, [d]);
  ok('Löschen entfernt den Eintrag', Number(rest) === 0, rest);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 2).join(' | '));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message.split('\n').slice(0, 2).join(' ')); process.exit(1); });
