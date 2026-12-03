// Einnahmen & Ausgaben: Kontostand laut Bank von Hand, wenn ein Jahr ohne Kontoauszüge gebucht wird (nur Demodaten).
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const leiste = async () => (await p.locator('.ks-leiste').innerText()).replace(/[  ]/g, ' ').replace(/\s+/g, ' ');
  const AUS = process.env.NEOSS_TEST_AUSGABE;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const ids = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const bank = await import('/src/logic/bank.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Handjahr', gesamt_mea: 1000 });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Hausgeldkonto' });
    await insert('buchungen', { datum: '2025-02-01', betrag: 1200, buchungskonto_id: await k('1010'), objekt_id: o, text: 'Hausgeld Februar' });
    await insert('buchungen', { datum: '2025-06-15', betrag: -300, buchungskonto_id: await k('1215'), objekt_id: o, text: 'Wasser' });
    await insert('buchungen', { datum: '2025-09-01', betrag: -100, buchungskonto_id: await k('1215'), objekt_id: o, text: 'Wasser Herbst' });
    // Zweites Objekt: Konto mit Kontoumsätzen, dort gibt es die Eingabe von Hand nicht
    const o2 = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG mit Umsätzen', gesamt_mea: 1000 });
    const bk2 = await insert('bankkonten', { objekt_id: o2, name: 'Hausgeldkonto' });
    await bank.importieren(bk2, [{ datum: '2025-03-02', betrag: 500, verwendungszweck: 'Hausgeld', gegenpartei: 'Maria Wagner', gegen_iban: 'DE11' }]);
    return { o, bk, o2 };
  });
  await p.goto(`http://localhost:5179/#/objekte/${ids.o}/buchungen`); await p.waitForTimeout(3000);
  await p.locator('select.jahr-wahl').first().selectOption('2025').catch(() => {}); await p.waitForTimeout(2000);
  let t = await leiste();
  ok('Vorher: Bank 0,00 €, Buchungen 800,00 €, Differenz −800,00 €', /Kontostand laut Bank 0,00 €/.test(t) && /Stand laut Buchungen 800,00 €/.test(t) && /Differenz -?−?800,00 €/.test(t), t.slice(0, 260));
  ok('Knopf „Kontostand eintragen“ beim Kontostand laut Bank', await p.locator('.ks-hand-knopf').count() === 1);
  await p.locator('.ks-hand-knopf').click(); await p.waitForTimeout(600);
  ok('Fenster „Kontostand laut Bank von Hand“ geht auf', await p.getByText('Kontostand laut Bank von Hand').isVisible());
  const tag = p.getByLabel('Stichtag'); await tag.fill('30.06.2025'); await tag.press('Tab'); await p.waitForTimeout(300);
  await p.getByLabel('Kontostand Hausgeldkonto').fill('900');
  if (AUS) await p.screenshot({ path: `${AUS}/kontostand-hand-fenster.png` });
  await p.locator('.ks-hand').getByRole('button', { name: 'Speichern' }).click(); await p.waitForTimeout(1800);
  t = await leiste();
  ok('Nachher: Bank 900,00 €, laut Auszug am 30.06.2025 eingetragen', /Kontostand laut Bank 900,00 €/.test(t) && /laut Auszug am 30\.0?6\.2025 eingetragen/.test(t), t.slice(0, 260));
  ok('Buchungen nur bis zum Stichtag: 900,00 €, Differenz stimmt', /Stand laut Buchungen 900,00 €/.test(t) && /bis 30\.0?6\.2025/.test(t) && /Differenz stimmt/.test(t), t.slice(0, 300));
  if (AUS) await p.locator('.ks-leiste').screenshot({ path: `${AUS}/kontostand-hand-leiste.png` });
  const gespeichert = await p.evaluate(async (bk) => { const { db } = await import('/src/db/index.ts'); return db.select('SELECT datum, betrag FROM kontostand_hand WHERE bankkonto_id = $1', [bk]); }, ids.bk);
  ok('In der Datenbank gespeichert', gespeichert.length === 1 && gespeichert[0].datum === '2025-06-30' && gespeichert[0].betrag === 900, JSON.stringify(gespeichert));
  // Falscher Betrag: Differenz zeigt sich
  await p.locator('.ks-hand-knopf').click(); await p.waitForTimeout(600);
  { const v = await p.getByLabel('Kontostand Hausgeldkonto').inputValue(), n = await p.locator('.ks-hand-liste tr').count(); ok('Fenster zeigt die bisherige Eingabe', v === '900,00' && n === 1, v + ' / ' + n); }
  await p.getByLabel('Kontostand Hausgeldkonto').fill('850');
  await p.locator('.ks-hand').getByRole('button', { name: 'Speichern' }).click(); await p.waitForTimeout(1800);
  t = await leiste();
  ok('Abweichung vom Kontoauszug wird als Differenz gezeigt (−50,00 €)', /Differenz -?−?50,00 €/.test(t), t.slice(0, 300));
  // Entfernen: wieder wie vorher
  await p.locator('.ks-hand-knopf').click(); await p.waitForTimeout(600);
  await p.locator('.ks-hand-liste button[title^="Eingabe vom"]').click(); await p.waitForTimeout(600);
  await p.locator('.ks-hand button[title="Schließen"]').click(); await p.waitForTimeout(300);
  await p.goto(`http://localhost:5179/#/objekte/${ids.o}/buchungen`); await p.waitForTimeout(2500);
  await p.locator('select.jahr-wahl').first().selectOption('2025').catch(() => {}); await p.waitForTimeout(2000);
  t = await leiste();
  ok('Eingabe entfernt: wieder Bank 0,00 €, Buchungen 800,00 €', /Kontostand laut Bank 0,00 €/.test(t) && /Stand laut Buchungen 800,00 €/.test(t), t.slice(0, 260));
  // Konto mit Kontoumsätzen: kein Knopf
  await p.goto(`http://localhost:5179/#/objekte/${ids.o2}/buchungen`); await p.waitForTimeout(2500);
  await p.locator('select.jahr-wahl').first().selectOption('2025').catch(() => {}); await p.waitForTimeout(2000);
  ok('Konto mit eingelesenen Kontoumsätzen: kein „Kontostand eintragen“', await p.locator('.ks-hand-knopf').count() === 0);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
