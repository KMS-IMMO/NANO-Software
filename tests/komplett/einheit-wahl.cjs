// Zahler-Auswahl beim Buchen (13.12.2026, nur Demodaten): eine Zeile je Einheit (Einheit · Etage · Name · Offen), Eigentümer mit
// mehreren Einheiten zweimal, Vorschlag aus dem abgekürzten Verwendungszweck („3 OG. re“), Buchung nur auf die gewählte Einheit.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE', deviceScaleFactor: Number(process.env.SKALA || 1) });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const bank = await import('/src/logic/bank.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Einheitenwahl', strasse: 'E 4', plz: '50667', ort: 'Köln', gesamt_mea: 1000, ruecklage_anfang: 0, ruecklage_stichtag: '2024-12-31' });
    const e = []; for (const [n, m] of [['1. OG links', 300], ['2. OG links', 300], ['3. OG rechts', 400]]) e.push(await insert('einheiten', { objekt_id: o, nummer: n, mea: m, flaeche: 70 }));
    const lu = await insert('personen', { rolle: 'Eigentümer', nachname: 'Lutschak', vorname: 'Lea' });
    const ko = await insert('personen', { rolle: 'Eigentümer', nachname: 'Koke', vorname: 'Ralf', iban: 'DE0200000000000000000001' });
    for (const [i, pp] of [[0, lu], [1, ko], [2, ko]]) await insert('eigentum', { einheit_id: e[i], person_id: pp, anteil: 100, von: '2010-01-01' });
    for (const [i, bt] of [[0, 385], [1, 400], [2, 430]]) await insert('hausgeld', { einheit_id: e[i], gueltig_ab: '2025-01-01', betrag: bt, davon_ruecklage: 50 });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Hausgeldkonto Einheitenwahl', iban: 'DE0200000000000000000099', anfangssaldo: 0, saldo_datum: '2024-12-31' });
    await soll.sollStellen('2025-01', { objektId: o });
    await bank.importieren(bk, [
      { datum: '2025-01-02', betrag: 530, verwendungszweck: 'Wohngeld 3 OG. re + 100.- E Gas Sonderzahlung', gegenpartei: 'Ralf Jürgen Koke', gegen_iban: 'DE0200000000000000000001' },
      { datum: '2025-01-03', betrag: 400, verwendungszweck: 'Zahlung', gegenpartei: 'Ralf Jürgen Koke', gegen_iban: 'DE0200000000000000000001' }]);
    const [u1, u2] = await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 ORDER BY datum', [bk]);
    const ohne = await bank.hausgeldZiel(u1, ko); const mit = await bank.hausgeldZiel(u1, ko, e[2]);
    const t = bank.einheitAusText('Wohngeld 3 OG. re + 100', [{ nummer: '3. OG links' }, { nummer: '3. OG rechts' }, { nummer: '2. OG rechts' }])?.nummer;
    // Direkte Zuordnung mit Einheit: nur die Posten dieser Einheit
    await bank.zuordnenPerson(u2, ko, e[1]);
    const bu = await db.select('SELECT einheit_id, SUM(betrag) AS s FROM buchungen WHERE bankumsatz_id = $1 GROUP BY einheit_id', [u2.id]);
    await bank.zuordnungLoesen(u2);
    return { o, bk, e, ohne: ohne?.einheitId ?? null, mit: mit?.einheitId ?? null, t, bu, u1: u1.id };
  });
  ok('Abgekürzter Verwendungszweck „3 OG. re“ erkennt „3. OG rechts“', r.t === '3. OG rechts', r.t);
  ok('Ohne gewählte Einheit bleibt die Einheit bei zwei offenen Einheiten offen', r.ohne === null, r.ohne);
  ok('Mit gewählter Einheit gibt das Hausgeld-Ziel genau diese Einheit vor', r.mit === r.e[2], r.mit);
  ok('Zuordnung mit Einheit bucht nur auf diese Einheit', r.bu.length === 1 && r.bu[0].einheit_id === r.e[1] && Number(r.bu[0].s) === 400, JSON.stringify(r.bu));
  await p.goto('http://localhost:5179/#/bank'); await p.waitForTimeout(2000);
  await p.locator('select').first().selectOption(String(r.bk)); await p.waitForTimeout(2500);
  const zeile = p.locator('tr', { hasText: 'Wohngeld 3 OG. re' }).first();
  await zeile.locator('.ew-knopf').click(); await p.waitForTimeout(800);
  const pop = p.locator('.ew-pop');
  const zeilen = (await pop.locator('.ew-zeile').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
  ok('Auswahl zeigt eine Zeile je Einheit (Koke zweimal)', zeilen.length === 3 && zeilen.filter((x) => /Koke, Ralf/.test(x)).length === 2, zeilen.join(' | '));
  ok('Spalten Einheit, Etage, Name, Offen', /Einheit\s*Etage\s*Name\s*Offen/i.test(await pop.locator('.ew-th').innerText()));
  ok('Koke-Zeilen oben unter „Passt zum Zahler“', /Passt zum Zahler/i.test(await pop.innerText()) && /Koke/.test(zeilen[0]) && /Koke/.test(zeilen[1]));
  const vor = (await pop.locator('.ew-zeile.vor').innerText()).replace(/\s+/g, ' ');
  ok('Vorschlag ist WE 3 · 3. OG rechts mit offenem Hausgeld', /WE 3/.test(vor) && /3\. OG rechts/.test(vor) && /2 Einheiten/.test(vor) && /430,00/.test(vor), vor);
  await p.waitForTimeout(400); await p.screenshot({ path: (process.env.NEOSS_TEST_AUSGABE || '/tmp') + '/einheit-wahl-auswahl.png' });
  await p.locator('.ew-suche input').fill('2. OG'); await p.waitForTimeout(300);
  const gefiltert = (await pop.locator('.ew-zeile').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  ok('Suche nach Etage filtert', gefiltert.length === 1 && /2\. OG links/.test(gefiltert[0]), gefiltert.join(' | '));
  await p.locator('.ew-suche input').fill(''); await p.waitForTimeout(300);
  await p.keyboard.press('Enter'); await p.waitForTimeout(1500);
  const an = await p.locator('.modal .bf-zeile.an').allInnerTexts();
  ok('Enter öffnet das Buchen-Fenster mit genau dieser Einheit', an.length === 1 && /3\. OG rechts/.test(an[0]), an.join(' | ').replace(/\s+/g, ' '));
  await p.screenshot({ path: (process.env.NEOSS_TEST_AUSGABE || '/tmp') + '/einheit-wahl-buchen.png' });
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });
