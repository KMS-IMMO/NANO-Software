// Transaktionsliste: Bestandsabgleich – Anfangsbestand + Einnahmen − Ausgaben = Endbestand, Abgleich mit dem Kontoauszug (nur Demodaten).
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const karte = async () => (await p.locator('.tl-bestand').innerText()).replace(/[  ]/g, ' ').replace(/\s+/g, ' ');
  const q = (sql, a = []) => p.evaluate(async ([s, x]) => { const { db } = await import('/src/db/index.ts'); return db.select(s, x); }, [sql, a]);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const d = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Bestand Testhaus' });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Hausgeldkonto' });
    await insert('buchungen', { objekt_id: o, datum: '2025-01-03', betrag: 1850, buchungskonto_id: await k('1010'), text: 'Hausgeld' });
    await insert('buchungen', { objekt_id: o, datum: '2025-02-14', betrag: -96.5, buchungskonto_id: await k('1215'), text: 'Wasser' });
    await insert('buchungen', { objekt_id: o, datum: '2025-03-01', betrag: -50, buchungskonto_id: await k('1214'), text: 'Barkasse', zahlweg: 'bar' });
    return { o, bk };
  });
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/transaktionen`); await p.waitForTimeout(2000);
  await p.locator('.tl-filter .jahr-wahl').selectOption('2025'); await p.waitForTimeout(1200);
  let t = await karte();
  ok('Karte zeigt Einnahmen 1.850,00 € und Ausgaben 146,50 € (von Hand erfasste Barzahlung zählt mit)', t.includes('1.850,00 €') && t.includes('146,50 €') && !/zählen nicht mit/.test(t), t);
  ok('Ohne Endbestand: Differenz offen', t.includes('Endbestand eintragen'), t);
  const anf = p.getByLabel('Anfangsbestand Hausgeldkonto'); await anf.fill('10000'); await anf.press('Enter'); await p.waitForTimeout(1000);
  t = await karte();
  ok('Endbestand laut Buchungen 11.703,50 €', t.includes('11.703,50 €'), t);
  ok('Anfangsbestand als Stand 01.01. gespeichert', (await q('SELECT betrag FROM kontostart WHERE bankkonto_id = $1 AND jahr = 2025', [d.bk]))[0]?.betrag === 10000);
  const end = p.getByLabel('Endbestand Hausgeldkonto'); await end.fill('11703,50'); await end.press('Enter'); await p.waitForTimeout(1000);
  t = await karte();
  ok('Endbestand passt: „stimmt“', /✓ stimmt/.test(t) && await p.locator('.tl-bestand-diff.ok').count() === 1, t);
  ok('Endbestand als Kontoauszug 31.12. gespeichert', (await q('SELECT saldo_auszug s FROM kontoabgleich WHERE bankkonto_id = $1 AND jahr = 2025', [d.bk]))[0]?.s === 11703.5);
  await end.fill('11603,50'); await end.press('Enter'); await p.waitForTimeout(1000);
  t = await karte();
  ok('Abweichung: Differenz −100,00 € rot', /-?−?100,00 €/.test(t) && await p.locator('.tl-bestand-diff.nein').count() === 1, t);
  // Mit eingelesenen Kontoauszügen im Jahr zählt „bar / ohne Bank“ nicht (bar, Umbuchung, Verrechnung), wie vor dem 05.12.
  await p.evaluate(async (bk) => { const { insert } = await import('/src/db/index.ts');
    await insert('bankumsaetze', { bankkonto_id: bk, datum: '2025-01-03', betrag: 1850, verwendungszweck: 'Hausgeld', status: 'offen' }); }, d.bk);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(1500);
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/transaktionen`); await p.waitForTimeout(2000);
  await p.locator('.tl-filter .jahr-wahl').selectOption('2025'); await p.waitForTimeout(1500);
  t = await karte();
  ok('Mit Kontoauszügen: Ausgaben 96,50 € (bar zählt nicht)', t.includes('96,50 €') && !t.includes('146,50 €') && /1 Buchungen „bar \/ ohne Bank“ zählen nicht mit/.test(t), t);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
