// Mehr- oder Minderzahlung auf die Nebenkosten des Monats (Wunsch 12.12.2026, Beispiel Knevel, nur Demodaten):
// Soll 740 € Kaltmiete + 110 € NK. 900 € per Bank → Kaltmiete 01 voll, NK 01 160 € („50,00 € mehr gezahlt“), Februar bleibt offen.
// 820 € → Kaltmiete voll, NK 80 € („30,00 € zu wenig gezahlt“). Handbuchung auf 1001 ebenso. NK-Abrechnung zählt die Mehrzahlung.
// Alter Stand (50 € an „Kaltmiete 2025-02“, Konto 1001): Karte „Konto passt nicht zum Posten“ hängt auf NK 01 um.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  let dialoge = 0; p.on('dialog', (d) => { dialoge++; d.accept(); });
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n), fullPage: true }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const bank = await import('/src/logic/bank.ts');
    const hz = await import('/src/logic/handzahlung.ts'); const kp = await import('/src/logic/kontoPosten.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'Miete', name: 'Mehrzahlung Testhaus', strasse: 'Gasse 9', plz: '50667', ort: 'Köln' });
    const e = {}, m = {}, v = {};
    for (const n of ['DG', 'OG', 'EG', 'UG']) {
      e[n] = await insert('einheiten', { objekt_id: o, nummer: n, flaeche: 60 });
      m[n] = await insert('personen', { rolle: 'Mieter', vorname: 'Fabian', nachname: 'Knevel' + n, iban: `DE0200000000000000000${['DG', 'OG', 'EG', 'UG'].indexOf(n)}1` });
      v[n] = await insert('mietvertraege', { einheit_id: e[n], mieter_id: m[n], beginn: '2025-01-01', kaltmiete: 740, nk_vorauszahlung: 110, personenzahl: 1, mietart: 'Standard' });
    }
    await soll.sollStellen('2025-12', { objektId: o });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Mietkonto Mehrzahlung' });
    await bank.importieren(bk, [
      { datum: '2025-01-02', betrag: 900, verwendungszweck: 'Miete', gegenpartei: 'Fabian KnevelDG', gegen_iban: 'DE02000000000000000000001' },
      { datum: '2025-03-02', betrag: 820, verwendungszweck: 'Miete', gegenpartei: 'Fabian KnevelOG', gegen_iban: 'DE02000000000000000000011' },
    ]);
    const us = await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 ORDER BY datum', [bk]);
    await bank.zuordnenPerson(us[0], m.DG); await bank.zuordnenPerson(us[1], m.OG);
    const ops = async (eid) => db.select(`SELECT monat, art, betrag, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 ORDER BY monat, art`, [eid]);
    // Handbuchung 160 € auf 1001 (EG)
    const hid = await insert('buchungen', { datum: '2025-01-05', betrag: 160, buchungskonto_id: await k('1001'), objekt_id: o, einheit_id: e.EG, text: 'NK Januar', zahlweg: 'bar' });
    const hv = await hz.handzahlungAufPosten(hid, ['2025-01']);
    // Alter Stand wie bei Knevel (UG): 740 Kaltmiete 01, 110 NK 01, 50 an Kaltmiete 02 aber Konto 1001
    const s = async (art, monat) => (await db.select('SELECT id FROM sollstellungen WHERE einheit_id = $1 AND art = $2 AND monat = $3', [e.UG, art, monat]))[0].id;
    await insert('buchungen', { datum: '2025-01-02', betrag: 740, buchungskonto_id: await k('1000'), objekt_id: o, einheit_id: e.UG, sollstellung_id: await s('Kaltmiete', '2025-01'), text: 'Kaltmiete 2025-01: Fabian KnevelUG' });
    await insert('buchungen', { datum: '2025-01-02', betrag: 110, buchungskonto_id: await k('1001'), objekt_id: o, einheit_id: e.UG, sollstellung_id: await s('NK', '2025-01'), text: 'NK 2025-01: Fabian KnevelUG' });
    const alt = await insert('buchungen', { datum: '2025-01-02', betrag: 50, buchungskonto_id: await k('1001'), objekt_id: o, einheit_id: e.UG, sollstellung_id: await s('Kaltmiete', '2025-02'), text: 'Kaltmiete 2025-02: Fabian KnevelUG' });
    const konfl = await kp.kontoKonflikte(o, '2025-01', '2025-12');
    return { o, e, alt, konfl, hv, ht: hz.handzahlungText(hv), dg: await ops(e.DG), og: await ops(e.OG), eg: await ops(e.EG),
      dgB: await db.select('SELECT betrag, sollstellung_id, text FROM buchungen WHERE einheit_id = $1 ORDER BY id', [e.DG]) };
  });
  const x = (l, mon, art) => l.find((y) => y.monat === mon && y.art === art) ?? {};
  ok('Bank 900 €: Kaltmiete 01 740 €, NK 01 160 €', x(r.dg, '2025-01', 'Kaltmiete').bezahlt === 740 && x(r.dg, '2025-01', 'NK').bezahlt === 160, JSON.stringify(r.dgB));
  ok('Bank 900 €: nichts auf Februar, keine Überzahlung ohne Posten', x(r.dg, '2025-02', 'Kaltmiete').bezahlt === 0 && x(r.dg, '2025-02', 'NK').bezahlt === 0 && r.dgB.length === 2 && r.dgB.every((y) => y.sollstellung_id), JSON.stringify(r.dgB));
  ok('Bank 820 € (ältester offener Monat Januar): Kaltmiete voll, NK 80 €', x(r.og, '2025-01', 'Kaltmiete').bezahlt === 740 && x(r.og, '2025-01', 'NK').bezahlt === 80, JSON.stringify(r.og.slice(0, 4)));
  ok('Handbuchung 160 € auf 1001: NK 01 160 €, NK 02 offen, Meldung „50,00 € mehr gezahlt“', x(r.eg, '2025-01', 'NK').bezahlt === 160 && x(r.eg, '2025-02', 'NK').bezahlt === 0 && /50,00 € mehr gezahlt/.test(r.ht), r.ht);
  ok('Karte erkennt die alte Knevel-Buchung (Kaltmiete 02 auf 1001) mit Ziel NK 01/2025', r.konfl.length === 1 && r.konfl[0].id === r.alt && r.konfl[0].alt === 'Kaltmiete 02/2025' && r.konfl[0].ziel === 'NK 01/2025', JSON.stringify(r.konfl));

  // Sollstellungen: Hinweise und Umhängen
  await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(1500);
  await p.locator('select').first().selectOption({ label: 'Mehrzahlung Testhaus' }); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Jahr"]').nth(0).selectOption('2025'); await p.waitForTimeout(600);
  await p.locator('select[aria-label="Monat"]').nth(0).selectOption('1'); await p.waitForTimeout(600);
  await p.locator('select[aria-label="Jahr"]').nth(1).selectOption('2025'); await p.waitForTimeout(600);
  await p.locator('select[aria-label="Monat"]').nth(1).selectOption('2'); await p.waitForTimeout(2000);
  await bild('nk-mehrzahlung-sollstellungen.png');
  const t = (await p.locator('main').innerText()).replace(/[\s\u00a0\u202f]+/g, ' ');
  ok('Sollstellungen: „50,00 € mehr gezahlt“ und „30,00 € zu wenig gezahlt“', /50,00 € mehr gezahlt/.test(t) && /30,00 € zu wenig gezahlt/.test(t));
  ok('Karte „Konto passt nicht zum Posten“ sichtbar', /Konto passt nicht zum Posten/.test(t));
  await p.locator('.konto-konflikte').getByRole('button', { name: /Auf NK 01\/2025 umhängen/ }).click(); await p.waitForTimeout(2000);
  const t2 = (await p.locator('main').innerText()).replace(/[\s\u00a0\u202f]+/g, ' ');
  const ug = await p.evaluate(async (x) => { const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    return db.select(`SELECT monat, art, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND monat IN ('2025-01','2025-02') ORDER BY monat, art`, [x.e.UG]); }, r);
  ok('Nach Umhängen: NK 01 160 €, Kaltmiete 02 wieder offen, Karte weg', x(ug, '2025-01', 'NK').bezahlt === 160 && x(ug, '2025-02', 'Kaltmiete').bezahlt === 0
    && !/Konto passt nicht zum Posten/.test(t2) && /auf NK 01\/2025 umgehängt/.test(t2), JSON.stringify(ug));

  // B: Kontowechsel in der Transaktionsliste fragt nach (OK = umhängen)
  const vorher = dialoge;
  const id2 = await p.evaluate(async (x) => { const { db, insert } = await import('/src/db/index.ts');
    const k1 = (await db.select("SELECT id FROM buchungskonten WHERE nummer = '1000'"))[0].id;
    const s = (await db.select("SELECT id FROM sollstellungen WHERE einheit_id = $1 AND art = 'Kaltmiete' AND monat = '2025-03'", [x.e.UG]))[0].id;
    return insert('buchungen', { datum: '2025-03-02', betrag: 20, buchungskonto_id: k1, objekt_id: x.o, einheit_id: x.e.UG, sollstellung_id: s, text: 'Kaltmiete 2025-03: Test' }); }, r);
  const res = await p.evaluate(async (id) => { const kp = await import('/src/logic/kontoPosten.ts'); const { db } = await import('/src/db/index.ts');
    const k = (await db.select("SELECT id FROM buchungskonten WHERE nummer = '1001'"))[0].id;
    await db.execute('UPDATE buchungen SET buchungskonto_id = $1 WHERE id = $2', [k, id]);
    const msg = await kp.kontoWechselNachfragen(id);
    const b = (await db.select('SELECT b.text, s.art, s.monat FROM buchungen b JOIN sollstellungen s ON s.id = b.sollstellung_id WHERE b.id = $1', [id]))[0];
    return { msg, b }; }, id2);
  ok('Kontowechsel 1000 → 1001: Rückfrage, danach an NK 03/2025', dialoge === vorher + 1 && res.b.art === 'NK' && res.b.monat === '2025-03' && /^NK 2025-03: Test/.test(res.b.text), JSON.stringify(res));

  // NK-Abrechnung: Vorauszahlung mit Mehrzahlung
  await p.goto('http://localhost:5179/#/nebenkosten'); await p.waitForTimeout(1500);
  { const s = p.locator('select').filter({ has: p.locator('option', { hasText: 'Mehrzahlung Testhaus' }) }).first(); const v = await s.locator('option', { hasText: 'Mehrzahlung Testhaus' }).first().getAttribute('value'); await s.selectOption(v); }
  await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  await bild('nk-mehrzahlung-abrechnung.png');
  const zeilen = (await p.locator('section.card:has(h2:text-is("Ergebnis je Mieter")) tbody tr').allInnerTexts()).map((z) => z.replace(/\s+/g, ' '));
  const z = (n) => zeilen.find((y) => y.startsWith(n + ' ')) ?? '';
  ok('NK-Abrechnung: DG 160,00, OG 80,00, EG 160,00, UG 180,00 Vorauszahlung (160 + 20 umgehängt)', /160,00/.test(z('DG')) && /80,00/.test(z('OG')) && /160,00/.test(z('EG')) && /180,00/.test(z('UG')), zeilen.join(' | '));
  // Umgekehrt (17.12.2026, Tintenklecks): NK-Zahlung auf 1000 gebucht, Posten NK stimmt. Kaltmiete schon bezahlt → kein Umhängen
  // anbieten (wäre „420,00 € mehr gezahlt“ auf der Kaltmiete), sondern das Konto auf 1001 ändern
  const tk = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const kp = await import('/src/logic/kontoPosten.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'Miete', name: 'Laden Konto', strasse: 'Markt 1', plz: '50667', ort: 'Köln' });
    const e = await insert('einheiten', { objekt_id: o, nummer: 'Ladenlokal', flaeche: 80 });
    const m = await insert('personen', { rolle: 'Mieter', firma: 'Tintenfass' });
    await insert('mietvertraege', { einheit_id: e, mieter_id: m, beginn: '2025-01-01', kaltmiete: 1900.2, nk_vorauszahlung: 420, personenzahl: 1, mietart: 'Gewerbe' });
    await soll.sollStellen('2025-05', { objektId: o });
    const s = async (art) => (await db.select("SELECT id FROM sollstellungen WHERE einheit_id = $1 AND art = $2 AND monat = '2025-05'", [e, art]))[0].id;
    await insert('buchungen', { datum: '2025-05-03', betrag: 1900.2, buchungskonto_id: await k('1000'), objekt_id: o, einheit_id: e, sollstellung_id: await s('Kaltmiete'), text: 'Kaltmiete 2025-05: Tintenfass' });
    const id = await insert('buchungen', { datum: '2025-05-03', betrag: 420, buchungskonto_id: await k('1000'), objekt_id: o, einheit_id: e, sollstellung_id: await s('NK'), text: 'NK 2025-05: Tintenfass' });
    const vor = (await kp.kontoKonflikte(o, '2025-01', '2025-12'))[0];
    const msg = await kp.kontoAnPostenAnpassen(id);
    const b = (await db.select('SELECT k.nummer, s.art FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id JOIN sollstellungen s ON s.id = b.sollstellung_id WHERE b.id = $1', [id]))[0];
    const ops = await db.select(`SELECT art, betrag, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND monat = '2025-05'`, [e]);
    return { vor, msg, b, ops, nach: (await kp.kontoKonflikte(o, '2025-01', '2025-12')).length };
  });
  ok('NK-Zahlung auf 1000 erkannt: Ziel Kaltmiete 05 schon bezahlt (Umhängen wäre Mehrzahlung), Konto 1001 vorgeschlagen', tk.vor && tk.vor.zielOffen < 0.005 && /^1001/.test(tk.vor.altKonto ?? ''), JSON.stringify(tk.vor));
  ok('„Konto ändern“: Buchung auf 1001, bleibt an NK 05, Kaltmiete 1.900,20 ohne Mehrzahlung, Karte leer', tk.b.nummer === '1001' && tk.b.art === 'NK' && tk.nach === 0
    && tk.ops.every((x) => Math.abs(x.bezahlt - x.betrag) < 0.005), JSON.stringify(tk));
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' | '));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
