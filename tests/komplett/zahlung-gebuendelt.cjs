// Eine Überweisung, die auf mehrere offene Posten verrechnet wurde (250 € November + 100 € Dezember), steht in
// Einnahmen & Ausgaben und im Einnahmen-PDF als eine Zahlung mit dem kompletten Betrag; die Verrechnung ist aufklappbar.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 950 }, locale: 'de-DE', acceptDownloads: true });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const { zuordnenPerson } = await import('/src/logic/bank.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Bündelhaus Test', strasse: 'Gasse 2', plz: '50667', ort: 'Köln' });
    const e = await insert('einheiten', { objekt_id: o, nummer: '1. OG' });
    const pe = await insert('personen', { rolle: 'Eigentümer', vorname: 'Mona', nachname: 'Bündel' });
    await insert('eigentum', { einheit_id: e, person_id: pe, von: '2020-01-01' });
    // November ist schon zum Teil bezahlt (nur noch 250 € offen), Dezember und Januar ganz offen
    const dez = await insert('sollstellungen', { einheit_id: e, person_id: pe, monat: '2025-11', art: 'Hausgeld', betrag: 350, faellig: '2025-11-03' });
    await insert('sollstellungen', { einheit_id: e, person_id: pe, monat: '2025-12', art: 'Hausgeld', betrag: 350, faellig: '2025-12-03' });
    const jan = await insert('sollstellungen', { einheit_id: e, person_id: pe, monat: '2026-01', art: 'Hausgeld', betrag: 350, faellig: '2026-01-03' });
    const kh = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1010'`))[0]?.id;
    await insert('buchungen', { datum: '2025-11-20', objekt_id: o, einheit_id: e, buchungskonto_id: kh, betrag: 100, sollstellung_id: dez, text: 'Hausgeld 2025-11: Teilzahlung bar' });
    const k = await insert('bankkonten', { objekt_id: o, name: 'Hausgeldkonto Bündel' });
    const u = await insert('bankumsaetze', { bankkonto_id: k, datum: '2025-12-01', betrag: 350, gegenpartei: 'Mona Bündel', verwendungszweck: 'Hausgeld' });
    await zuordnenPerson((await db.select('SELECT * FROM bankumsaetze WHERE id = $1', [u]))[0], pe);
    // Zahljahr: 350 € am 01.12.2025 für den Rest Dezember (250 €) – die übrigen 100 € gehen nicht auf Januar 2026, sondern bleiben als Mehrzahlung auf Dezember 2025 (Regel 12.12.2026)
    const u2 = await insert('bankumsaetze', { bankkonto_id: k, datum: '2025-12-01', betrag: 350, gegenpartei: 'Mona Bündel', verwendungszweck: 'Hausgeld' });
    await zuordnenPerson((await db.select('SELECT * FROM bankumsaetze WHERE id = $1', [u2]))[0], pe);
    const dez2 = await db.select('SELECT b.betrag, b.sollstellung_id, b.text FROM buchungen b WHERE b.bankumsatz_id = $1 ORDER BY b.id', [u2]);
    // Nennt der Verwendungszweck den Januar 2026 ausdrücklich, gilt das
    const u3 = await insert('bankumsaetze', { bankkonto_id: k, datum: '2025-12-28', betrag: 350, gegenpartei: 'Mona Bündel', verwendungszweck: 'Hausgeld Januar 2026' });
    await zuordnenPerson((await db.select('SELECT * FROM bankumsaetze WHERE id = $1', [u3]))[0], pe);
    const jan3 = await db.select('SELECT b.betrag, b.sollstellung_id FROM buchungen b WHERE b.bankumsatz_id = $1', [u3]);
    // Altbestand nach früherer Regel: 350 € vom 20.12.2025 lagen ganz auf Februar 2026 → per Knopf ins Zahljahr holen
    const feb = await insert('sollstellungen', { einheit_id: e, person_id: pe, monat: '2026-02', art: 'Hausgeld', betrag: 350, faellig: '2026-02-03' });
    const u4 = await insert('bankumsaetze', { bankkonto_id: k, datum: '2025-12-20', betrag: 350, gegenpartei: 'Mona Bündel', verwendungszweck: 'Hausgeld', status: 'zugeordnet' });
    await insert('buchungen', { datum: '2025-12-20', objekt_id: o, einheit_id: e, buchungskonto_id: kh, betrag: 350, sollstellung_id: feb, bankumsatz_id: u4, text: 'Hausgeld 2026-02: Mona Bündel' });
    const zp = await import('/src/logic/zahlungenOhnePosten.ts');
    const vorher = await zp.folgejahrZahlungen(o, 2025);
    const erg = await zp.insZahljahrHolen(o, 2025);
    const nachher = await zp.folgejahrZahlungen(o, 2025);
    const u4b = await db.select('SELECT betrag, sollstellung_id, text FROM buchungen WHERE bankumsatz_id = $1', [u4]);
    const jan3b = await db.select('SELECT sollstellung_id FROM buchungen WHERE bankumsatz_id = $1', [u3]);
    const holen = { vorher: vorher.map((z) => z.bankumsatzId), u4, erg, nachher: nachher.length, u4b, jan3b, jan };
    return { o, holen, jan, dez2, jan3, teile: await db.select('SELECT betrag, text FROM buchungen WHERE bankumsatz_id = $1 ORDER BY id', [u]) };
  });
  ok('Zahljahr: Rest 100 € vom 01.12.2025 bleibt als Mehrzahlung auf Dezember 2025, nicht auf Januar 2026', o.dez2.length === 1 && o.dez2[0].betrag === 350 && o.dez2[0].sollstellung_id !== null && o.dez2[0].sollstellung_id !== o.jan && o.dez2[0].text.startsWith('Hausgeld 2025-12'), JSON.stringify(o.dez2));
  ok('Verwendungszweck „Januar 2026“ geht auf den Januar-Posten', o.jan3.length === 1 && o.jan3[0].sollstellung_id === o.jan, JSON.stringify(o.jan3));
  const h = o.holen;
  ok('Knopf-Liste: nur die alte Verrechnung auf Februar 2026, nicht die mit „Januar 2026“ im Zweck', h.vorher.length === 1 && h.vorher[0] === h.u4, JSON.stringify(h.vorher));
  ok('Ins Zahljahr geholt: 350 € als Guthaben 2025, Februar-Posten wieder offen', h.erg.neu === 1 && h.nachher === 0 && h.u4b.length === 1 && h.u4b[0].sollstellung_id === null && h.u4b[0].text.startsWith('Überzahlung'), JSON.stringify(h.u4b));
  ok('Zahlung mit „Januar 2026“ im Zweck bleibt auf Januar', h.jan3b.length === 1 && h.jan3b[0].sollstellung_id === h.jan);
  ok('Zuordnung verteilt 350 € auf zwei Posten (250 € November, 100 € Dezember)', o.teile.length === 2 && o.teile[0].betrag === 250 && o.teile[1].betrag === 100, JSON.stringify(o.teile));
  await p.goto(`http://localhost:5179/#/objekte/${o.o}/buchungen`); await p.waitForTimeout(1500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(1200);
  const zeilen = p.locator('table.ea-tabelle tbody tr');
  const summe = p.locator('tr.zahlung-summe', { hasText: 'Hausgeld 11/2025' });
  ok('Eine Zeile mit dem kompletten Betrag 350,00 €', await summe.count() === 1 && (await summe.first().innerText()).includes('350,00'), await summe.count());
  const mitGuthaben = p.locator('tr.zahlung-summe', { hasText: 'Überzahlung' });
  ok('Dezember-Zahlung ohne Guthaben-Teil (Mehrzahlung hängt ganz am Dezember-Posten)', await mitGuthaben.count() === 0, await mitGuthaben.count());
  ok('Text nennt beide Monate', (await summe.first().locator('td.ea-text').innerText()).includes('Hausgeld 11/2025 + 12/2025: Mona Bündel'), await summe.first().locator('td.ea-text').innerText());
  ok('Teilbeträge 250 € und 100 € sind zugeklappt', await p.locator('tr.zahlung-teil').count() === 0, await zeilen.count());
  await p.screenshot({ path: `${AUS}/zahlung-gebuendelt-zu.png` });
  await summe.first().getByRole('button', { name: /2 Posten/ }).click(); await p.waitForTimeout(300);
  const teile = await p.locator('tr.zahlung-teil').allInnerTexts();
  ok('Aufgeklappt: die Verrechnung auf beide Posten', teile.length === 2 && teile.some((t) => t.includes('250,00')) && teile.some((t) => t.includes('100,00')), teile.length);
  await p.screenshot({ path: `${AUS}/zahlung-gebuendelt-auf.png` });
  // Klick irgendwo auf eine Buchungszeile öffnet die Bearbeitung (nicht nur der Stift); Häkchen öffnet sie nicht
  await p.locator('tr.zahlung-teil').first().locator('td.wahl input').click(); await p.waitForTimeout(200);
  ok('Klick aufs Häkchen öffnet keine Bearbeitung', await p.locator('h3:has-text("Buchung bearbeiten")').count() === 0);
  await p.locator('tr.zahlung-teil').first().locator('td.ea-text').click(); await p.waitForTimeout(400);
  ok('Klick auf die Zeile öffnet „Buchung bearbeiten“', await p.locator('h3:has-text("Buchung bearbeiten")').count() === 1);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  if (await p.locator('h3:has-text("Buchung bearbeiten")').count()) { await p.locator('.modal button:has-text("Abbrechen")').first().click(); await p.waitForTimeout(200); }
  await p.locator('tr.zahlung-teil').first().locator('td.wahl input').click(); await p.waitForTimeout(200);
  // Einnahmen-PDF: eine Zeile mit 350,00 € und der Verrechnung darunter
  await p.getByRole('button', { name: 'PDF ▾' }).click(); await p.waitForTimeout(200);
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.getByRole('button', { name: 'Nur Einnahmen', exact: true }).click()]);
  const bytes = require('fs').readFileSync(await dl.path());
  require('fs').writeFileSync(`${AUS}/zahlung-gebuendelt-einnahmen.pdf`, bytes);
  const t = await p.evaluate(async (b64) => {
    const { pdfjsLaden } = await import('/src/lib/pdfjs.ts'); const pdfjs = await pdfjsLaden();
    const d = await pdfjs.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise; let t = '';
    for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ') + '\n';
    return t.replace(/\s+/g, ' ');
  }, bytes.toString('base64'));
  ok('PDF: eine Zahlung über 350,00 € mit beiden Monaten', t.includes('Hausgeld 11/2025 + 12/2025: Mona Bündel') && t.includes('350,00'), t.slice(0, 300));
  ok('PDF: Verrechnung steht darunter', t.includes('verrechnet: 11/2025 250,00 € · 12/2025 100,00 €'));
  ok('PDF: Teilbeträge nicht als eigene Zeilen', !t.includes('Hausgeld 2025-11: Mona Bündel'));
  // Gelöste Bankzahlungen (Posten gelöscht und neu gestellt) mit einem Klick wieder zuordnen
  const l = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const { zuordnenPerson } = await import('/src/logic/bank.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Lösehaus Test', strasse: 'Weg 1', plz: '50667', ort: 'Köln' });
    const e = await insert('einheiten', { objekt_id: o, nummer: 'EG' });
    const pe = await insert('personen', { rolle: 'Eigentümer', vorname: 'Lea', nachname: 'Löser' });
    await insert('eigentum', { einheit_id: e, person_id: pe, von: '2020-01-01' });
    const k = await insert('bankkonten', { objekt_id: o, name: 'Konto Lösehaus' });
    const s = [];
    for (const m of ['03', '04']) s.push(await insert('sollstellungen', { einheit_id: e, person_id: pe, monat: `2025-${m}`, art: 'Hausgeld', betrag: 300, faellig: `2025-${m}-03` }));
    for (const m of ['03', '04']) { const u = await insert('bankumsaetze', { bankkonto_id: k, datum: `2025-${m}-02`, betrag: 300, gegenpartei: 'Lea Löser', verwendungszweck: 'Hausgeld' });
      await zuordnenPerson((await db.select('SELECT * FROM bankumsaetze WHERE id = $1', [u]))[0], pe); }
    await db.execute(`UPDATE buchungen SET sollstellung_id = NULL WHERE sollstellung_id IN (${s.join(',')})`);
    return { o, s };
  });
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(2500);
  await p.locator('select').first().selectOption({ label: 'Lösehaus Test' }); await p.locator('select.jahr-wahl').first().selectOption('2025'); await p.waitForTimeout(3500);
  const karte = p.locator('section:has(h2:has-text("Zahlungen ohne offenen Posten"))');
  ok('Karte zeigt beide gelösten Zahlungen', await karte.locator('tbody tr').count() === 2, await karte.locator('tbody tr').count());
  await karte.getByRole('button', { name: 'Alle mit Zahler neu zuordnen' }).click(); await p.waitForTimeout(3500);
  const nachher = await p.evaluate(async (s) => { const { db } = await import('/src/db/index.ts'); return db.select(`SELECT COUNT(*) AS n FROM buchungen WHERE sollstellung_id IN (${s.join(',')})`); }, l.s);
  ok('„Alle mit Zahler neu zuordnen“: beide Posten wieder bezahlt', Number(nachher[0].n) === 2 && await karte.count() === 0, JSON.stringify(nachher));
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 2).join(' | '));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });
