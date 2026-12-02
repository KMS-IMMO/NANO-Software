// Jahresabrechnungen als Liste: abgeschlossene Jahre und Jahre „In Bearbeitung“, öffnen und löschen (nur die Abrechnung, Buchungen bleiben). Nur Demodaten.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql, a = []) => p.evaluate(async ([s, x]) => { const { db } = await import('/src/db/index.ts'); return db.select(s, x); }, [sql, a]);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n) }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const d = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Jahre Testhaus', strasse: 'Weg 1', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: 'J1', mea: 1000 });
    const k = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1215'`))[0].id;
    for (const j of [2023, 2024, 2025]) await insert('buchungen', { objekt_id: o, datum: `${j}-05-01`, betrag: -100, buchungskonto_id: k, text: `Wasser ${j}` });
    await db.execute(`INSERT INTO abrechnungen (objekt_id, art, jahr, status, abgeschlossen_am, ergebnis) VALUES ($1, 'WEG', 2023, 'Abgeschlossen', '2024-03-01', '{}')`, [o]);
    await insert('verbrauch', { einheit_id: e1, jahr: 2024, buchungskonto_id: k, menge: 55 });
    await insert('objekt_schluessel_jahr', { objekt_id: o, jahr: 2024, buchungskonto_id: k, schluessel: 'Verbrauch' });
    await insert('abrechnung_betraege', { objekt_id: o, jahr: 2024, buchungskonto_id: k, betrag: 120 });
    await insert('verbrauch', { einheit_id: e1, jahr: 2025, buchungskonto_id: k, menge: 60 });
    return { o, e1, k };
  });
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/hausgeldabrechnung`); await p.waitForTimeout(2500);
  const liste = p.locator('section.abschluss-liste');
  await liste.waitFor({ timeout: 15000 });
  const zj = (j) => liste.locator('tbody tr').filter({ has: p.locator('td:first-child', { hasText: j }) });
  const jahre = await liste.locator('tbody tr td:first-child').allInnerTexts();
  ok('Liste mit allen Abrechnungsjahren, neueste oben', jahre.join(',') === '2025,2024,2023', jahre.join(','));
  const t = await liste.innerText();
  ok('2025 und 2024 „In Bearbeitung“, 2023 „Abgeschlossen“', (await zj('2024').locator('.st-bearbeitung').count()) === 1
    && (await zj('2025').locator('.st-bearbeitung').count()) === 1 && (await zj('2023').innerText()).includes('Abgeschlossen'), t.replace(/\s+/g, ' ').slice(0, 200));
  await bild('abrechnung-jahre.png');
  await zj('2024').locator('button:has-text("Bearbeiten")').click(); await p.waitForTimeout(1500);
  ok('Bearbeiten öffnet das Jahr 2024', (await p.locator('label:has-text("Jahr") select').first().inputValue()) === '2024');
  await liste.locator('button[title="Abrechnung 2024 löschen"]').click();
  const dlg = p.locator('.modal').filter({ hasText: 'Hausgeldabrechnung 2024 löschen' }); await dlg.waitFor();
  ok('Löschen erst nach Eintippen von LÖSCHEN', await dlg.locator('button.danger-voll').isDisabled());
  await dlg.locator('input').fill('LÖSCHEN'); await dlg.locator('button.danger-voll').click(); await p.waitForTimeout(1500);
  const rest = await q(`SELECT (SELECT COUNT(*) FROM verbrauch WHERE jahr = 2024 AND einheit_id = $2) v, (SELECT COUNT(*) FROM objekt_schluessel_jahr WHERE jahr = 2024 AND objekt_id = $1) s,
    (SELECT COUNT(*) FROM abrechnung_betraege WHERE jahr = 2024 AND objekt_id = $1) a, (SELECT COUNT(*) FROM buchungen WHERE objekt_id = $1) b, (SELECT COUNT(*) FROM verbrauch WHERE jahr = 2025 AND einheit_id = $2) v25`, [d.o, d.e1]);
  ok('Eingaben 2024 gelöscht, Buchungen und 2025 bleiben', rest[0].v === 0 && rest[0].s === 0 && rest[0].a === 0 && rest[0].b === 3 && rest[0].v25 === 1, JSON.stringify(rest[0]));
  ok('2024 bleibt in der Liste (Buchungen vorhanden), Hinweis erscheint', (await liste.locator('tbody tr td:first-child').allInnerTexts()).includes('2024') && (await p.locator('p.info:has-text("Hausgeldabrechnung 2024 gelöscht")').count()) === 1);
  const fehler = await p.evaluate(async (o) => { const m = await import('/src/logic/abschluss.ts'); try { await m.abrechnungsjahrLoeschen(o, 2023, 'WEG'); return ''; } catch (e) { return e.message; } }, d.o);
  ok('Abgeschlossenes Jahr lässt sich so nicht löschen', fehler.includes('abgeschlossen'), fehler.slice(0, 80));
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
