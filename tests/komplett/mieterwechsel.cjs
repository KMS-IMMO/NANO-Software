// Mieterwechsel mitten im Monat (Wunsch 17.12.2026, nur Demodaten): Wechselmonat taggenau für alten und neuen Mieter,
// Posten des alten Mieters danach entfallen, neuer Mieter bekommt seine Posten, bezahlte Posten bleiben (Hinweis),
// Zahlung nur auf die Posten des Zahlers (Wahl oder IBAN), Schaltjahr, vorhandenen Vertrag aktiv schalten, Ablauf in der Oberfläche.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const bild = (n, opt = {}) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n), ...opt }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const hz = await import('/src/logic/handzahlung.ts');
    const mw = await import('/src/logic/mieterwechsel.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const k1000 = await k('1000');
    const posten = (vid) => db.select(`SELECT monat, art, betrag, faellig, bezahlt FROM (${soll.OP_SQL}) WHERE vertrag_id = $1 ORDER BY monat, art`, [vid]);
    const x = (l, mon, art) => l.find((y) => y.monat === mon && y.art === art);
    const o = await insert('objekte', { verwaltungsart: 'Miete', name: 'Wechselhaus', strasse: 'Hauptweg 9', plz: '50667', ort: 'Köln' });
    // A) Neuer Mieter ab 16.10.2025, alter zahlte bis September
    const e = await insert('einheiten', { objekt_id: o, nummer: 'Laden', flaeche: 120 });
    const alt = await insert('personen', { rolle: 'Mieter', firma: 'Altladen GmbH', iban: 'DE02100100100006820111' });
    const va = await insert('mietvertraege', { einheit_id: e, mieter_id: alt, beginn: '2025-01-01', kaltmiete: 2000, nk_vorauszahlung: 320, personenzahl: 1, mietart: 'Standard' });
    await soll.sollStellen('2025-12', { objektId: o });
    for (const m of ['2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09']) {
      const id = await insert('buchungen', { datum: `${m}-03`, betrag: 2320, buchungskonto_id: k1000, objekt_id: o, einheit_id: e, text: 'Miete', zahlweg: 'bar' });
      await hz.handzahlungAufPosten(id, [m]);
    }
    const neuer = { firma: 'Neuladen KG', iban: 'DE02100100100006820222', kaltmiete: 2500, nk_vorauszahlung: 420 };
    const plan = await mw.wechselPlanen(va, '2025-10-16', neuer);
    const aus = await mw.wechselAusfuehren(va, '2025-10-16', neuer);
    const vAlt = (await db.select('SELECT * FROM mietvertraege WHERE id = $1', [va]))[0];
    const vNeu = (await db.select('SELECT * FROM mietvertraege WHERE id = $1', [aus.vertragId]))[0];
    const pAlt = await posten(va), pNeu = await posten(aus.vertragId);
    const stamm = await soll.stammdatenPosten([e], ['2025-10'], soll.ALLE_ARTEN);
    // Zahlung im Wechselmonat: zwei mögliche Zahler; gewählt wird der neue
    const zahler = await hz.zahlerDerEinheit(e, '1000');
    const z1 = await insert('buchungen', { datum: '2025-10-20', betrag: 1507.09, buchungskonto_id: k1000, objekt_id: o, einheit_id: e, text: 'Miete Oktober', zahlweg: 'bar' });
    const v1 = await hz.handzahlungAufPosten(z1, ['2025-10'], vNeu.mieter_id);
    const nachZ1Alt = await posten(va), nachZ1Neu = await posten(aus.vertragId);
    const monateNeu = await hz.offeneMonate(e, '1000', vNeu.mieter_id), monateAlt = await hz.offeneMonate(e, '1000', alt);
    // Bankzahlung des alten Mieters ohne Wahl: an der IBAN erkannt
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Wechselkonto' });
    const u = await insert('bankumsaetze', { bankkonto_id: bk, datum: '2025-10-05', betrag: 1122.58, verwendungszweck: 'Miete', gegenpartei: 'Altladen GmbH', gegen_iban: 'DE02 1001 0010 0006 8201 11' });
    const z2 = await insert('buchungen', { datum: '2025-10-05', betrag: 1122.58, buchungskonto_id: k1000, objekt_id: o, einheit_id: e, text: 'Miete', bankumsatz_id: u });
    const v2 = await hz.handzahlungAufPosten(z2, ['2025-10']);
    const nachZ2Alt = await posten(va);

    // B) Oktober vom alten Mieter schon voll bezahlt: bleibt stehen, Hinweis
    const e2 = await insert('einheiten', { objekt_id: o, nummer: 'Büro', flaeche: 80 });
    const alt2 = await insert('personen', { rolle: 'Mieter', vorname: 'Otto', nachname: 'Vorzahler' });
    const vb = await insert('mietvertraege', { einheit_id: e2, mieter_id: alt2, beginn: '2025-01-01', kaltmiete: 900, nk_vorauszahlung: 100, personenzahl: 1, mietart: 'Standard' });
    await soll.sollStellen('2025-12', { objektId: o });
    const zb = await insert('buchungen', { datum: '2025-10-03', betrag: 1000, buchungskonto_id: k1000, objekt_id: o, einheit_id: e2, text: 'Miete', zahlweg: 'bar' });
    await hz.handzahlungAufPosten(zb, ['2025-10']);
    const planB = await mw.wechselPlanen(vb, '2025-10-11', { vorname: 'Nina', nachname: 'Neu', kaltmiete: 950, nk_vorauszahlung: 110 });
    const ausB = await mw.wechselAusfuehren(vb, '2025-10-11', { vorname: 'Nina', nachname: 'Neu', kaltmiete: 950, nk_vorauszahlung: 110 });
    const pB = await posten(vb), pBneu = await posten(ausB.vertragId);

    // C) Vorhandenen Vertrag aktiv schalten (wie Tintenklecks): beide hatten Oktober voll
    const e3 = await insert('einheiten', { objekt_id: o, nummer: 'Lager', flaeche: 50 });
    const m3a = await insert('personen', { rolle: 'Mieter', firma: 'Lager Alt' }), m3b = await insert('personen', { rolle: 'Mieter', firma: 'Lager Neu' });
    const vc1 = await insert('mietvertraege', { einheit_id: e3, mieter_id: m3a, beginn: '2025-01-01', ende: '2025-10-15', kaltmiete: 600, nk_vorauszahlung: 0, mietart: 'Standard' });
    const vc2 = await insert('mietvertraege', { einheit_id: e3, mieter_id: m3b, beginn: '2025-10-16', kaltmiete: 744, nk_vorauszahlung: 0, mietart: 'Standard' });
    for (const [vid, pid, bet] of [[vc1, m3a, 600], [vc2, m3b, 744]])
      await db.execute(`INSERT INTO sollstellungen (vertrag_id, einheit_id, person_id, monat, art, betrag, faellig) VALUES ($1, $2, $3, '2025-10', 'Kaltmiete', $4, '2025-10-03')`, [vid, e3, pid, bet]);
    await db.execute(`INSERT INTO sollstellungen (vertrag_id, einheit_id, person_id, monat, art, betrag, faellig) VALUES ($1, $2, $3, '2025-11', 'Kaltmiete', 744, '2025-11-03')`, [vc2, e3, m3b]);
    const ausC = await mw.wechselAusfuehren(vc1, '2025-10-16', { vertragId: vc2 });
    const pC1 = await posten(vc1), pC2 = await posten(vc2);

    // D) Schaltjahr: Einzug 15.02.2028 → 15 von 29 Tagen
    const e4 = await insert('einheiten', { objekt_id: o, nummer: 'DG', flaeche: 60 });
    const m4 = await insert('personen', { rolle: 'Mieter', vorname: 'Lea', nachname: 'Schalt' });
    const vd = await insert('mietvertraege', { einheit_id: e4, mieter_id: m4, beginn: '2028-02-15', kaltmiete: 580, nk_vorauszahlung: 0, mietart: 'Standard' });
    await soll.sollStellen('2028-03', { vertragId: vd });
    const pD = await posten(vd);
    // E) Ohne Wechsel bleibt alles beim Alten: Einzug am 1. → voller Monat
    const tFeb = soll.tageImMonat('2027-02'), tFeb28 = soll.tageImMonat('2028-02');
    return { o, e, va, plan, aus, vAlt, vNeu, pAlt, pNeu, stamm, zahler, v1, nachZ1Alt, nachZ1Neu, monateNeu, monateAlt, v2, nachZ2Alt, alt,
      planB, ausB, pB, pBneu, ausC, pC1, pC2, pD, tFeb, tFeb28 };
  });
  const x = (l, mon, art) => l.find((y) => y.monat === mon && y.art === art);
  // A
  ok('Alter Vertrag endet am Vortag (15.10.2025)', r.vAlt.ende === '2025-10-15', r.vAlt.ende);
  ok('Neuer Vertrag ab 16.10.2025 mit 2.500 € + 420 €', r.vNeu.beginn === '2025-10-16' && r.vNeu.kaltmiete === 2500 && r.vNeu.nk_vorauszahlung === 420, JSON.stringify(r.vNeu));
  ok('Wechselmonat alter Mieter: 15 von 31 Tagen (Kaltmiete 967,74 €, NK 154,84 €)', x(r.pAlt, '2025-10', 'Kaltmiete')?.betrag === 967.74 && x(r.pAlt, '2025-10', 'NK')?.betrag === 154.84, JSON.stringify(r.pAlt.slice(-3)));
  ok('Wechselmonat neuer Mieter: 16 von 31 Tagen (Kaltmiete 1.290,32 €, NK 216,77 €), fällig am 16.10.', x(r.pNeu, '2025-10', 'Kaltmiete')?.betrag === 1290.32 && x(r.pNeu, '2025-10', 'NK')?.betrag === 216.77
    && x(r.pNeu, '2025-10', 'Kaltmiete')?.faellig === '2025-10-16', JSON.stringify(r.pNeu.slice(0, 2)));
  ok('Alter Mieter: November und Dezember entfallen, Januar–September bleiben bezahlt', !r.pAlt.some((y) => y.monat > '2025-10') && r.pAlt.filter((y) => y.monat <= '2025-09' && y.bezahlt === y.betrag).length === 18, r.pAlt.length);
  ok('Neuer Mieter: November und Dezember voll (2.500 € + 420 €)', x(r.pNeu, '2025-11', 'Kaltmiete')?.betrag === 2500 && x(r.pNeu, '2025-12', 'NK')?.betrag === 420 && r.pNeu.length === 6, r.pNeu.length);
  ok('Vorschau rechnet wie das Ausführen', r.plan.zeilen.find((z) => z.monat === '2025-10' && z.art === 'Kaltmiete')?.altNachher === 967.74 && r.plan.zeilen.find((z) => z.monat === '2025-11' && z.art === 'Kaltmiete')?.altNachher === 0
    && r.plan.zeilen.find((z) => z.monat === '2025-10' && z.art === 'Kaltmiete')?.neuTage === '16 von 31 Tagen' && !r.plan.hinweise.length, JSON.stringify(r.plan.zeilen.slice(0, 2)));
  ok('Meldung nennt Wechsel, entfallene und neue Posten', /bis 15\.10\.2025.*ab 16\.10\.2025/.test(r.aus.text) && /4 Posten des bisherigen Mieters entfallen, 6 Posten/.test(r.aus.text) && /taggenau/.test(r.aus.text), r.aus.text);
  ok('Sollstellung von Hand (Stammdaten) im Wechselmonat: beide Mieter anteilig', r.stamm.filter((y) => y.art === 'Kaltmiete').map((y) => y.betrag).sort().join('|') === '1290.32|967.74', JSON.stringify(r.stamm));
  ok('Buchen: zwei mögliche Zahler in der Einheit', r.zahler.length === 2, JSON.stringify(r.zahler));
  ok('Zahlung des neuen Mieters geht nur auf seine Oktober-Posten', x(r.nachZ1Neu, '2025-10', 'Kaltmiete')?.bezahlt === 1290.32 && x(r.nachZ1Neu, '2025-10', 'NK')?.bezahlt === 216.77
    && x(r.nachZ1Alt, '2025-10', 'Kaltmiete')?.bezahlt === 0 && r.v1.ueber === 0, JSON.stringify(r.v1));
  ok('Monatsauswahl je Zahler: Oktober beim alten noch offen (1.122,58 €), beim neuen nicht mehr', r.monateAlt.some((m) => m.monat === '2025-10' && m.offen === 1122.58) && !r.monateNeu.some((m) => m.monat === '2025-10'), JSON.stringify([r.monateAlt, r.monateNeu]));
  ok('Bankzahlung ohne Wahl: Zahler an der IBAN erkannt, geht auf den alten Mieter', x(r.nachZ2Alt, '2025-10', 'Kaltmiete')?.bezahlt === 967.74 && x(r.nachZ2Alt, '2025-10', 'NK')?.bezahlt === 154.84 && r.v2.ueber === 0, JSON.stringify(r.v2));
  // B
  ok('Bezahlter Oktober des alten Mieters bleibt unverändert (900 + 100 €)', x(r.pB, '2025-10', 'Kaltmiete')?.betrag === 900 && x(r.pB, '2025-10', 'Kaltmiete')?.bezahlt === 900, JSON.stringify(r.pB.slice(-2)));
  ok('Hinweis auf den bezahlten Posten in Vorschau und Meldung', r.planB.hinweise.length === 2 && /schon 900,00 € bezahlt/.test(r.planB.hinweise[0]) && /anteilig wären es 290,32 €/.test(r.planB.hinweise[0]) && /2 bezahlte Posten bleiben unverändert/.test(r.ausB.text),
    JSON.stringify(r.planB.hinweise) + r.ausB.text);
  ok('Neuer Mieter bekommt trotzdem seinen Anteil ab 11.10. (21 von 31 Tagen: 643,55 €)', x(r.pBneu, '2025-10', 'Kaltmiete')?.betrag === 643.55, JSON.stringify(r.pBneu.slice(0, 2)));
  // C
  ok('Vorhandenen Vertrag aktiv schalten: Oktober beider Mieter taggenau (290,32 € und 384,00 €), November bleibt', x(r.pC1, '2025-10', 'Kaltmiete')?.betrag === 290.32 && x(r.pC2, '2025-10', 'Kaltmiete')?.betrag === 384
    && x(r.pC2, '2025-11', 'Kaltmiete')?.betrag === 744 && r.pC2.length === 2, JSON.stringify([r.pC1.slice(-1), r.pC2]));
  // D
  ok('Schaltjahr: Februar 2028 hat 29 Tage, Einzug 15.02. → 15/29 von 580 € = 300,00 €', r.tFeb28 === 29 && r.tFeb === 28 && x(r.pD, '2028-02', 'Kaltmiete')?.betrag === 300 && x(r.pD, '2028-03', 'Kaltmiete')?.betrag === 580, JSON.stringify(r.pD));

  // Oberfläche: Ablauf in „Mieter und Mietverträge“
  const e5 = await p.evaluate(async (o) => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    const e = await insert('einheiten', { objekt_id: o, nummer: '1.OG', flaeche: 90 });
    const m = await insert('personen', { rolle: 'Mieter', vorname: 'Karl', nachname: 'Bisher' });
    await insert('mietvertraege', { einheit_id: e, mieter_id: m, beginn: '2025-01-01', kaltmiete: 1800, nk_vorauszahlung: 350, personenzahl: 2, mietart: 'Standard' });
    await soll.sollStellen('2026-02', { objektId: o });
    void db; return e;
  }, r.o);
  await p.goto(`http://localhost:5179/#/objekte/${r.o}/mieter`); await p.waitForTimeout(1500);
  await p.locator('tbody tr', { hasText: 'Bisher' }).first().waitFor({ timeout: 20000 }).catch(() => null); await p.waitForTimeout(800);
  await bild('1-Liste-mit-Mieterwechsel.png');
  const kopfKnopf = p.getByRole('button', { name: 'Mieterwechsel' }).first();
  ok('Liste: Knopf „Mieterwechsel“ im Kopf', await kopfKnopf.count() === 1, await kopfKnopf.count());
  // Aus der Zeile des bisherigen Mieters öffnen
  const zeile = p.locator('tbody tr', { hasText: 'Bisher' }).first();
  await zeile.hover(); await zeile.locator('.wechsel-zeile').click(); await p.waitForTimeout(1200);
  const fenster = p.locator('.wechsel-modal');
  ok('Ablauf öffnet mit dem Vertrag aus der Zeile', /1\.OG – Bisher, Karl/.test(await fenster.locator('select').first().locator('option:checked').innerText()), await fenster.locator('select').first().locator('option:checked').innerText());
  const datum = fenster.locator('.wechsel-datum input').first();
  await datum.fill('16.11.2025'); await datum.press('Tab');
  await fenster.getByLabel('Vorname').fill('Klara'); await fenster.getByLabel('Nachname').fill('Neumann');
  await p.waitForTimeout(1500);
  const t = (await fenster.innerText()).replace(/[\s\u00a0\u202f]+/g, ' ');
  ok('Vorschau: alter Vertrag endet am 15.11.2025', /endet am 15\.11\.2025/.test(t), t.slice(0, 300));
  ok('Vorschau: Wechselmonat anteilig 15 bzw. 15 von 30 Tagen, danach entfällt', /anteilig/.test(t) && /15 von 30 Tagen/.test(t) && /entfällt/.test(t), t.slice(0, 600));
  await fenster.locator('.mieter-inhalt').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await p.waitForTimeout(400);
  await bild('2-Mieterwechsel-Vorschau.png');
  await fenster.locator('.mieter-inhalt').evaluate((el) => { el.scrollTop = 0; });
  await bild('2a-Mieterwechsel-oben.png');
  await fenster.getByRole('button', { name: 'Mieterwechsel ausführen' }).click(); await p.waitForTimeout(2000);
  const meldung = (await p.locator('.wechsel-meldung').innerText().catch(() => '')).replace(/\s+/g, ' ');
  ok('Ausführen: Meldung und neuer Mieter in der Liste', /Bisher, Karl bis 15\.11\.2025, Neumann, Klara ab 16\.11\.2025/.test(meldung) && await p.locator('tbody tr', { hasText: 'Neumann' }).count() === 1, meldung);
  await bild('3-Nach-dem-Wechsel.png');
  const pUi = await p.evaluate(async (e) => { const { db } = await import('/src/db/index.ts');
    return db.select(`SELECT s.monat, s.art, s.betrag, p.nachname FROM sollstellungen s JOIN personen p ON p.id = s.person_id WHERE s.einheit_id = $1 AND s.monat >= '2025-11' ORDER BY s.monat, p.nachname, s.art`, [e]); }, e5);
  ok('Sollstellungen nach dem Ablauf: November geteilt (900 € / 900 €), Dezember–Februar nur neue Mieterin', pUi.filter((y) => y.monat === '2025-11' && y.art === 'Kaltmiete').map((y) => `${y.nachname}:${y.betrag}`).join('|') === 'Bisher:900|Neumann:900'
    && pUi.filter((y) => y.monat > '2025-11').every((y) => y.nachname === 'Neumann') && pUi.filter((y) => y.monat > '2025-11').length === 6, JSON.stringify(pUi));
  // „Aktiv schalten“ aus der Zeile eines vorhandenen Folgevertrags: Vorgänger und Datum vorbelegt
  await p.locator('tbody tr', { hasText: 'Neumann' }).first().hover();
  await p.locator('tbody tr', { hasText: 'Neumann' }).first().locator('.wechsel-zeile').click(); await p.waitForTimeout(1500);
  const t2 = (await p.locator('.wechsel-modal').innerText()).replace(/[\s\u00a0\u202f]+/g, ' ');
  ok('Aus der Zeile des neuen Mieters: „Vorhandenen Vertrag aktiv schalten“ mit Vorgänger vorbelegt', await p.locator('.wechsel-modal .seg button.on').innerText() === 'Vorhandenen Vertrag aktiv schalten' && /endet am 15\.11\.2025/.test(t2), t2.slice(0, 300));
  await p.locator('.wechsel-modal').getByRole('button', { name: 'Abbrechen' }).click(); await p.waitForTimeout(500);

  // Bereits bezahlter Monat: Hinweis statt stiller Änderung
  await p.evaluate(async (o) => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const hz = await import('/src/logic/handzahlung.ts');
    const e = await insert('einheiten', { objekt_id: o, nummer: 'EG', flaeche: 70 });
    const m = await insert('personen', { rolle: 'Mieter', vorname: 'Paula', nachname: 'Vorkasse' });
    await insert('mietvertraege', { einheit_id: e, mieter_id: m, beginn: '2025-01-01', kaltmiete: 700, nk_vorauszahlung: 150, personenzahl: 1, mietart: 'Standard' });
    await soll.sollStellen('2025-12', { objektId: o });
    const k = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1000'`))[0].id;
    const id = await insert('buchungen', { datum: '2025-11-03', betrag: 850, buchungskonto_id: k, objekt_id: o, einheit_id: e, text: 'Miete', zahlweg: 'bar' });
    await hz.handzahlungAufPosten(id, ['2025-11']);
  }, r.o);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(800);
  await p.goto(`http://localhost:5179/#/objekte/${r.o}/mieter`); await p.waitForTimeout(1500);
  await p.locator('tbody tr', { hasText: 'Vorkasse' }).first().waitFor({ timeout: 20000 }).catch(() => null);
  await p.locator('tbody tr', { hasText: 'Vorkasse' }).first().hover();
  await p.locator('tbody tr', { hasText: 'Vorkasse' }).first().locator('.wechsel-zeile').click(); await p.waitForTimeout(1200);
  const fh = p.locator('.wechsel-modal');
  const dh = fh.locator('.wechsel-datum input').first(); await dh.fill('21.11.2025'); await dh.press('Tab');
  await fh.getByLabel('Vorname').fill('Ben'); await fh.getByLabel('Nachname').fill('Nachfolger'); await p.waitForTimeout(1500);
  const th = (await fh.innerText()).replace(/[\s\u00a0\u202f]+/g, ' ');
  ok('Bezahlter November: Hinweis „Bereits bezahlt, wird nicht geändert“ mit Anteil', /Bereits bezahlt, wird nicht geändert/.test(th) && /schon 700,00 € bezahlt/.test(th) && /anteilig wären es 466,67 €/.test(th), th.slice(-700));
  await fh.locator('.mieter-inhalt').evaluate((el) => { el.scrollTop = el.scrollHeight; }); await p.waitForTimeout(400);
  await bild('2b-Hinweis-bereits-bezahlt.png');
  await fh.locator('.erin-fuss button').first().click(); await p.waitForTimeout(500);

  // Buchen-Fenster: „Wer zahlt?“ beim Mieterwechsel (Bank, Mieterin an der IBAN erkannt)
  const bk = await p.evaluate(async (x) => { const { db, insert } = await import('/src/db/index.ts'); const bank = await import('/src/logic/bank.ts');
    await db.execute(`UPDATE personen SET iban = 'DE02100100100006820999' WHERE nachname = 'Neumann' AND vorname = 'Klara'`);
    const bk = await insert('bankkonten', { objekt_id: x.o, name: 'Konto Wechselhaus' });
    await bank.importieren(bk, [{ datum: '2025-11-20', betrag: 1075, verwendungszweck: 'Miete November', gegenpartei: 'Klara Neumann', gegen_iban: 'DE02100100100006820999' }]);
    return bk; }, r);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(800);
  await p.goto('http://localhost:5179/#/bank'); await p.waitForTimeout(2000);
  await p.locator('select').first().selectOption(String(bk)); await p.waitForTimeout(2500);
  await p.locator('tbody tr', { hasText: 'Miete November' }).first().click().catch(() => null); await p.waitForTimeout(800);
  const knopf = p.getByRole('button', { name: 'Miete buchen …' }).first();
  ok('Bank: „Miete buchen …“ bei der neuen Mieterin', await knopf.count() === 1, await knopf.count());
  if (await knopf.count()) {
    await knopf.click(); await p.waitForTimeout(2000);
    const fenster2 = p.locator('.modal').last();
    const t3 = (await fenster2.innerText().catch(() => '')).replace(/[\s\u00a0\u202f]+/g, ' ');
    ok('Buchen-Fenster fragt „Wer zahlt?“ mit beiden Mietern', /Wer zahlt\?/.test(t3) && /Bisher, Karl/.test(t3) && /Neumann, Klara/.test(t3), t3.slice(0, 400));
    ok('Zahlerin an der IBAN vorgewählt, nur ihre Monate (11/2025 1.075,00 € offen)', await fenster2.locator('.zahler-knopf.an', { hasText: 'Neumann' }).count() === 1 && /11\/2025 1\.075,00 € offen/.test(t3), t3.slice(0, 600));
    await fenster2.locator('.monat-knopf:not(.zahler-knopf)', { hasText: '11/2025' }).first().click(); await p.waitForTimeout(500);
    await fenster2.locator('.bf-monate').scrollIntoViewIfNeeded().catch(() => null);
    await bild('4-Buchen-Wer-zahlt.png');
  }
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });
