// Überleitung GuV → Abrechnung und Jahresabschluss-Checkliste.
// WEG und Mietverwaltung mit typischen Differenzen (Rücklage, Erstattung, Jahreszuordnung, Rechnung ohne Buchung, Anpassung,
// Rücklagenanteil, „Als bezahlt“ ohne Umsatz, Eingang ohne Zuordnung). Jeder Grund mit genauem Betrag, Rest 0, Ampeln und Abhaken.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  p.on('dialog', (d) => d.accept());
  let fehler = 0;
  const ok = (n, c, ist) => { if (!c) fehler++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${!c && ist !== undefined ? ' → ' + ist : ''}`); };
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);

  const ids = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    // ---------- WEG ----------
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Überleitung Testhaus', strasse: 'Weg 1', plz: '50667', ort: 'Köln', gesamt_mea: 1000, ruecklage_anfang: 10000, ruecklage_stichtag: '2024-12-31' });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Giro Überleitung', iban: 'DE02370501980000777001', anfangssaldo: 5000, saldo_datum: '2024-12-31' });
    let n = 0;
    const um = async (datum, betrag, status = 'zugeordnet') => insert('bankumsaetze', { bankkonto_id: bk, datum, betrag, gegenpartei: 'Test', verwendungszweck: `U${++n}`, status, import_hash: `ue-${n}` });
    const bu = async (datum, nr, betrag, text, bank = true, extra = {}) => insert('buchungen', { datum, objekt_id: o, buchungskonto_id: await k(nr), betrag, text, ...(bank ? { bankumsatz_id: await um(datum, betrag) } : {}), ...extra });
    for (const [nr, mea, hg, rl] of [['W1', 400, 450, 100], ['W2', 350, 395, 90], ['W3', 250, 285, 60]]) {
      const e = await insert('einheiten', { objekt_id: o, nummer: nr, flaeche: mea / 5, mea });
      const pid = await insert('personen', { rolle: 'Eigentümer', vorname: 'Eigner', nachname: 'Ue' + nr });
      await insert('eigentum', { einheit_id: e, person_id: pid, anteil: 100, von: '2020-01-01' });
      await insert('hausgeld', { einheit_id: e, gueltig_ab: '2025-01-01', betrag: hg, davon_ruecklage: rl });
      for (let m = 1; m <= 12; m++) {
        const monat = `2025-${String(m).padStart(2, '0')}`;
        const s = await insert('sollstellungen', { einheit_id: e, person_id: pid, monat, art: 'Hausgeld', betrag: hg, faellig: `${monat}-03` });
        if (m === 12 && nr === 'W3') continue;                       // Rückstand
        await bu(`${monat}-03`, '1010', hg, 'Hausgeld', !(m === 12 && nr === 'W1'), { einheit_id: e, sollstellung_id: s });   // W1 Dezember „als bezahlt“ ohne Umsatz
      }
    }
    await bu('2025-03-01', '1250', -1980, 'Gebäudeversicherung');
    await bu('2025-09-12', '1300', -3000, 'Handwerker, aus der Rücklage bezahlt');
    await bu('2025-09-10', '1261', 3000, 'Entnahme Rücklage', false);
    await bu('2025-12-31', '1262', 38.2, 'Zinsen');
    await bu('2025-05-02', '1500', -2000, 'Wasserschaden');
    await bu('2025-07-15', '1501', 1500, 'Erstattung Versicherung');
    await bu('2026-01-08', '1243', -840, 'Treppenhaus Dezember 2025', true, { jahr: 2025 });
    await bu('2025-02-01', '1400', -380, 'Verwalter Dezember 2024', true, { jahr: 2024 });
    await bu('2025-12-30', '1400', -2880, 'Verwalterhonorar 2025');
    await insert('rechnungen', { objekt_id: o, datum: '2025-05-20', bezahlt_am: '2025-06-01', betrag: 415.3, rechnungsnr: 'G-77', buchungskonto_id: await k('1240') });
    await db.execute('INSERT INTO abrechnung_betraege (objekt_id, jahr, buchungskonto_id, betrag, grund) VALUES ($1, 2025, $2, 2280, $3)', [o, await k('1400'), 'Gutschrift Verwalter']);
    await um('2025-08-08', -12.34, 'ignoriert');
    await um('2025-10-10', 250, 'offen');
    // ---------- Mietverwaltung ----------
    const m = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'Überleitung Mietshaus', strasse: 'Miete 2', plz: '50667', ort: 'Köln' });
    const mb = async (datum, nr, betrag, text, extra = {}) => insert('buchungen', { datum, objekt_id: m, buchungskonto_id: await k(nr), betrag, text, ...extra });
    for (let i = 1; i <= 12; i++) await mb(`2025-${String(i).padStart(2, '0')}-02`, '1000', 500, 'Miete');
    await mb('2026-01-04', '1000', 500, 'Miete Dezember 2025', { jahr: 2025 });
    await mb('2025-04-01', '1243', -100, 'Reinigung');
    await mb('2025-06-01', '1501', 200, 'Erstattung');
    await mb('2025-06-30', '1700', -1000, 'Auszahlung Eigentümer');
    await insert('rechnungen', { objekt_id: m, datum: '2025-11-20', betrag: 50, rechnungsnr: 'OFFEN-9', buchungskonto_id: await k('1243') });
    return { o, m };
  });

  const r = await p.evaluate(async ({ o, m }) => {
    const { guvUeberleitung } = await import('/src/logic/guvUeberleitung.ts');
    const { checkliste } = await import('/src/logic/jahresabschluss.ts');
    return { w: await guvUeberleitung(o, 2025), v: await guvUeberleitung(m, 2025), c: await checkliste(o, 2025) };
  }, ids);
  const g = (t, s) => t.gruende.find((x) => x.schluessel === s)?.betrag;
  const eq = (a, b) => a !== undefined && Math.abs(a - b) < 0.005;
  const { w, v, c } = r;
  ok('WEG Ausgaben: GuV 10.240,00 → Abrechnung 6.015,30, Rest 0', eq(w.ausgaben.von, 10240) && eq(w.ausgaben.nach, 6015.3) && eq(w.ausgaben.rest, 0), JSON.stringify(w.ausgaben));
  for (const [s, x] of [['entnahme', -3000], ['erstattung', -1500], ['jahrNachher', 840], ['jahrVorher', -380], ['rechnungen', 415.3], ['anpassung', -600]])
    ok(`WEG Ausgaben: Grund ${s} ${x}`, eq(g(w.ausgaben, s), x), g(w.ausgaben, s));
  ok('WEG Einnahmen: GuV 11.775,00 → Zahlungseingänge 14.613,20, Rest 0', eq(w.einnahmen.von, 11775) && eq(w.einnahmen.nach, 14613.2) && eq(w.einnahmen.rest, 0), JSON.stringify(w.einnahmen));
  for (const [s, x] of [['rlAnteil', 3000], ['ruecklage', 38.2], ['ohneBank', -450], ['offen', 250]])
    ok(`WEG Einnahmen: Grund ${s} ${x}`, eq(g(w.einnahmen, s), x), g(w.einnahmen, s));
  ok('WEG Hausgeld: Ist 10.275,00, Vorschüsse 10.560,00, Soll statt Ist 285,00', w.hausgeld && eq(w.hausgeld.ist, 10275) && eq(w.hausgeld.vorschuss, 10560) && eq(w.hausgeld.differenz, 285), JSON.stringify(w.hausgeld));
  ok('WEG: 3 Gründe „zu klären“', w.zuKlaeren === 3, w.zuKlaeren);
  ok('WEG: Posten der Jahreszuordnung aufgelistet', w.ausgaben.gruende.find((x) => x.schluessel === 'jahrNachher')?.posten.length === 1);
  ok('Mietverwaltung Ausgaben: 100,00 → −50,00 (Rechnung +50, Erstattung −200), Rest 0', eq(v.ausgaben.von, 100) && eq(v.ausgaben.nach, -50) && eq(g(v.ausgaben, 'rechnungen'), 50) && eq(g(v.ausgaben, 'erstattung'), -200) && eq(v.ausgaben.rest, 0), JSON.stringify(v.ausgaben));
  ok('Mietverwaltung Einnahmen: 6.200,00 → 6.500,00 (Jahreszuordnung +500, Erstattung −200), Rest 0', eq(v.einnahmen.von, 6200) && eq(v.einnahmen.nach, 6500) && eq(g(v.einnahmen, 'jahrEin'), 500) && eq(g(v.einnahmen, 'erstattung'), -200) && eq(v.einnahmen.rest, 0), JSON.stringify(v.einnahmen));
  ok('Mietverwaltung: Auszahlung an den Eigentümer weder in GuV noch in der Abrechnung', !v.ausgaben.gruende.some((x) => x.posten.some((y) => /1700/.test(y.konto))));

  const amp = Object.fromEntries(c.schritte.map((s) => [s.key, s.ampel]));
  ok('Checkliste: 9 Schritte bei der WEG', c.schritte.length === 9, c.schritte.length);
  ok('Ampel 1 Bankstände gelb (Auszug nicht eingetragen)', amp.bank === 'gelb', amp.bank);
  ok('Ampel 2 Kontoumsätze rot (1 offen, 1 ignoriert)', amp.umsaetze === 'rot', amp.umsaetze);
  ok('Ampel 3 Rechnungen rot (bezahlt ohne Buchung)', amp.rechnungen === 'rot' && c.schritte[2].zeilen[0].text.includes('415,30'), JSON.stringify(c.schritte[2].zeilen));
  ok('Ampel 4 Hausgeld grün', amp.hausgeld === 'gruen', amp.hausgeld);
  ok('Ampel 5 Verteilung gelb (von Hand)', amp.verteilung === 'gelb', amp.verteilung);
  ok('Ampel 6 Rücklage gelb (Entnahme ohne Beschluss)', amp.ruecklage === 'gelb' && c.schritte[5].zeilen.some((z) => z.text.includes('kein Beschluss')), JSON.stringify(c.schritte[5].zeilen));
  ok('Ampel 7 Erstattungen grün', amp.erstattungen === 'gruen', amp.erstattungen);
  ok('Ampel 8 GuV-Abstimmung gelb (3 zu klären, Rest 0)', amp.guv === 'gelb', amp.guv);
  ok('Ampel 9 Abschluss grau (noch nicht bereit)', amp.abschluss === 'grau' && !c.bereit, amp.abschluss);

  // Oberfläche: Karte in der WEG-Abrechnung, abhaken, Überleitung sichtbar
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Überleitung Testhaus' }) }).first().selectOption({ label: 'Überleitung Testhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(3500);
  const karte = p.locator('#jahresabschluss');
  ok('Checkliste steht in der WEG-Abrechnung', await karte.count() === 1 && /2 von 9/.test(await karte.innerText()), await karte.count() ? (await karte.innerText()).slice(0, 200) : 'fehlt');
  await karte.locator('tr[data-schritt="verteilung"] button:has-text("Abhaken")').click(); await p.waitForTimeout(1500);
  ok('Schritt 5 von Hand abgehakt: 3 von 9, Datum steht dabei', /3 von 9/.test(await karte.innerText()) && /von Hand abgehakt am/.test(await karte.locator('tr[data-schritt="verteilung"]').innerText()));
  await karte.screenshot({ path: require('path').join(AUS, 'jahresabschluss-checkliste.png') });
  const ue = p.locator('#guv-ueberleitung');
  await ue.scrollIntoViewIfNeeded(); await p.waitForTimeout(500);
  const ut = await ue.innerText();
  ok('Überleitung in der Abrechnung: Summen und Gründe sichtbar', /10\.240,00/.test(ut) && /6\.015,30/.test(ut) && /14\.613,20/.test(ut) && /zu klären/.test(ut) && /Soll statt Ist/.test(ut), ut.slice(0, 300));
  await ue.locator('tr.klick:has-text("Folgejahr")').click(); await p.waitForTimeout(300);
  ok('Grund aufklappen zeigt die Buchung', /Treppenhaus Dezember 2025/.test(await ue.innerText()));
  await p.addStyleTag({ content: 'header, .topbar, .kopfleiste { visibility: hidden !important; }' }).catch(() => {});
  await ue.screenshot({ path: require('path').join(AUS, 'guv-ueberleitung.png') });
  // GuV-Seite: Überleitung bei ganzem Jahr
  await p.goto(`http://localhost:5179/#/objekte/${ids.o}/auswertung`); await p.waitForTimeout(2000);
  await p.locator('button:has-text("Ganzes Jahr")').first().click().catch(() => {}); await p.waitForTimeout(500);
  const jw = p.locator('.guv-jahr select, select.guv-jahr').first();
  if (await jw.count()) { await jw.selectOption('2025'); await p.waitForTimeout(2500); }
  ok('GuV-Seite zeigt die Überleitung für das ganze Jahr 2025', await p.locator('#guv-ueberleitung').count() === 1 && /10\.240,00/.test(await p.locator('#guv-ueberleitung').innerText()));
  ok('Keine Fehler in der Konsole', !errs.length, errs.join(' | '));
  await b.close();
  process.exit(fehler ? 1 : 0);
})();
