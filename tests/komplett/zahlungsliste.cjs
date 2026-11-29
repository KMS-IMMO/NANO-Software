// Zahlungsliste je Einheit als PDF (29.11.2026, nur Demodaten): unter „Sollstellungen“ eine genaue Liste aller Hausgeld- und
// Vorauszahlungsposten mit Soll, Zahldatum, bezahlt und offen – für eine einzelne Einheit oder für alle Einheiten (Übersicht + je Einheit eine Seite).
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE', acceptDownloads: true });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Zahlungsliste', strasse: 'Probeweg 7', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: '1. OG', mea: 500 }); const e2 = await insert('einheiten', { objekt_id: o, nummer: '2. OG rechts', mea: 500 });
    const y = await insert('personen', { rolle: 'Eigentümer', nachname: 'Listmann', vorname: 'Petra' }); const z = await insert('personen', { rolle: 'Eigentümer', nachname: 'Zahlberg' });
    await insert('eigentum', { einheit_id: e1, person_id: y, anteil: 100 }); await insert('eigentum', { einheit_id: e2, person_id: z, anteil: 100 });
    await insert('hausgeld', { einheit_id: e1, gueltig_ab: '2026-01-01', betrag: 350, davon_ruecklage: 0 }); await insert('hausgeld', { einheit_id: e2, gueltig_ab: '2026-01-01', betrag: 420, davon_ruecklage: 0 });
    await soll.sollStellen('2026-03', { von: '2026-01', objektId: o });
    const op = async (eid, m) => (await db.select(`SELECT * FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND monat = $2`, [eid, m]))[0];
    await soll.zahlungBuchen(await op(e1, '2026-01'), '2026-01-04');
    await soll.zahlungBuchen(await op(e1, '2026-02'), '2026-02-03');
    const konto = (await db.select("SELECT id FROM buchungskonten WHERE nummer = '1010'"))[0].id;
    const s = await op(e1, '2026-03');   // März: Teilzahlung in zwei Raten, 50 € bleiben offen
    for (const [d, betr] of [['2026-03-05', 200], ['2026-03-20', 100]]) await insert('buchungen', { datum: d, betrag: betr, buchungskonto_id: konto, objekt_id: o, einheit_id: e1, sollstellung_id: s.id, text: 'Teilzahlung', jahr: 2026 });
    await soll.zahlungBuchen(await op(e2, '2026-01'), '2026-01-06');
  });
  await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(2500);
  await p.locator('select').first().selectOption({ label: 'WEG Zahlungsliste' }); await p.waitForTimeout(800);
  const mw = p.locator('label.inline select');   // von: Monat, Jahr; bis: Monat, Jahr
  await mw.nth(1).selectOption('2026'); await mw.nth(0).selectOption('1'); await mw.nth(3).selectOption('2026'); await mw.nth(2).selectOption('3'); await p.waitForTimeout(1500);
  const knopf = p.getByRole('button', { name: /Zahlungsliste PDF/ });
  ok('Knopf „Zahlungsliste PDF“ auf der Seite Sollstellungen', await knopf.count() === 1);
  await knopf.click(); await p.waitForTimeout(300);
  ok('Menü: Alle Einheiten und jede Einheit einzeln', await p.locator('.ol-pop button', { hasText: 'Alle Einheiten' }).count() === 1 && await p.locator('.ol-pop button', { hasText: '1. OG' }).count() === 1 && await p.locator('.ol-pop button', { hasText: '2. OG rechts' }).count() === 1);
  await p.screenshot({ path: `${AUS}/zahlungsliste-menue.png` });
  await knopf.click(); await p.waitForTimeout(200);
  const lesen = async (eintrag, tag) => {
    await knopf.click(); await p.waitForTimeout(200);
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.locator('.ol-pop button', { hasText: eintrag }).first().click()]);
    const bytes = require('fs').readFileSync(await dl.path());
    const r = await p.evaluate(async (b64) => {
      const { pdfjsLaden } = await import('/src/lib/pdfjs.ts'); const pdfjs = await pdfjsLaden();
      const d = await pdfjs.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise; const seiten = []; const bilder = [];
      for (let i = 1; i <= d.numPages; i++) {
        const s = await d.getPage(i); seiten.push((await s.getTextContent()).items.map((x) => x.str).join(' ').replace(/\s+/g, ' '));
        if (i <= 2) { const vp = s.getViewport({ scale: 1240 / s.getViewport({ scale: 1 }).width }); const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; await s.render({ canvasContext: c.getContext('2d'), viewport: vp, canvas: c }).promise; bilder.push(c.toDataURL('image/png')); }
      }
      return { seiten, bilder };
    }, bytes.toString('base64'));
    r.bilder.forEach((x, i) => require('fs').writeFileSync(`${AUS}/zahlungsliste-${tag}-${i + 1}.png`, Buffer.from(x.split(',')[1], 'base64')));
    require('fs').writeFileSync(`${AUS}/zahlungsliste-${tag}.pdf`, bytes);
    return { name: dl.suggestedFilename(), arial: bytes.includes('/BaseFont /Arial'), ...r, t: r.seiten.join(' ') };
  };
  const eins = await lesen('1. OG', 'einheit');
  ok('Einzelne Einheit: Dateiname', eins.name === 'Zahlungsliste WEG Zahlungsliste 1. OG 2026-01 bis 2026-03.pdf', eins.name);
  ok('Einzelne Einheit: Briefpapier-Schrift Arial', eins.arial);
  ok('Einzelne Einheit: Kopf mit Einheit, Zahler und Zeitraum', /Zahlungsliste Einheit 1\. OG/.test(eins.t) && /Zahler: Listmann, Petra/.test(eins.t) && /Zeitraum Januar 2026 bis März 2026/.test(eins.t), eins.t.slice(0, 220));
  ok('Einzelne Einheit: jeder Monat mit Zahldatum', /Januar 2026 Hausgeld 03\.01\.2026 04\.01\.2026 350,00 € 350,00 € 0,00 €/.test(eins.t) && /Februar 2026 Hausgeld 03\.02\.2026 03\.02\.2026/.test(eins.t), eins.t.slice(eins.t.indexOf('Januar 2026 Hausgeld'), eins.t.indexOf('Januar 2026 Hausgeld') + 160));
  ok('Einzelne Einheit: Teilzahlung mit beiden Daten, 50,00 € offen', /März 2026 Hausgeld 03\.03\.2026 05\.03\.2026 20\.03\.2026 350,00 € 300,00 € 50,00 €/.test(eins.t), eins.t.slice(eins.t.indexOf('März 2026 Hausgeld'), eins.t.indexOf('März 2026 Hausgeld') + 120));
  ok('Einzelne Einheit: Summe Soll 1.050,00 €, bezahlt 1.000,00 €, offen 50,00 €', /Summe 1\.050,00 € 1\.000,00 € 50,00 €/.test(eins.t));
  ok('Einzelne Einheit: keine andere Einheit im PDF', !eins.t.includes('Zahlberg') && !eins.t.includes('2. OG rechts'));
  const alle = await lesen('Alle Einheiten', 'alle');
  ok('Alle Einheiten: Dateiname', alle.name === 'Zahlungsliste WEG Zahlungsliste 2026-01 bis 2026-03.pdf', alle.name);
  ok('Alle Einheiten: Übersicht vorne mit Summe je Einheit', /Zahlungsliste aller Einheiten/.test(alle.seiten[0]) && /1\. OG Listmann, Petra 1\.050,00 € 1\.000,00 € 50,00 €/.test(alle.seiten[0]) && /2\. OG rechts Zahlberg 1\.260,00 € 420,00 € 840,00 €/.test(alle.seiten[0]) && /Summe 2\.310,00 € 1\.420,00 € 890,00 €/.test(alle.seiten[0]), alle.seiten[0].slice(0, 300));
  const s1 = alle.seiten.findIndex((x) => x.includes('Zahlungsliste Einheit 1. OG')), s2 = alle.seiten.findIndex((x) => x.includes('Zahlungsliste Einheit 2. OG rechts'));
  ok('Alle Einheiten: jede Einheit auf eigener Seite', s1 > 0 && s2 > s1 && !alle.seiten[s1].includes('Zahlberg'), `${s1}/${s2} von ${alle.seiten.length}`);
  ok('Alle Einheiten: offene Monate ohne Zahldatum', /Februar 2026 Hausgeld 03\.02\.2026 – 420,00 € 0,00 € 420,00 €/.test(alle.seiten[s2] ?? ''));
  ok('Abgelegt im Dateimanager', (await p.evaluate(async () => { const { db } = await import('/src/db/index.ts'); return db.select(`SELECT COUNT(*) AS n FROM dokumente WHERE dateiname LIKE 'Zahlungsliste WEG Zahlungsliste%'`); }))[0].n >= 2);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 2).join(' | '));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });
