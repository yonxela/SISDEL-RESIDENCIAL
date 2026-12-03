// Prueba de los pases de visita con sus datos y sus limites (pedido del usuario el 2026-12-02) en un navegador de verdad (Chrome sin
// ventana, contra los emuladores): el vecino anota el nombre del visitante, cuantas personas lo acompanan y la placa y el color (o "viene a
// pie"); con los limites del condominio (vecino_config/general: maxAcompanantes y maxPasesDia) el formulario dice cuantos pases le quedan,
// no deja pasar del maximo de acompanantes ni de los pases del dia y dice "Comuniquese con la administracion para autorizar sus visitas";
// cada pase sube su contador (visitas_cupo). La Configuracion de OIKOS muestra y guarda los limites sin tocar lo demas, y la garita dice
// cuantas personas acompanan y el color.
// No corre con `npm test` porque necesita Chrome:
//   cd scripts && npm run seed && node test-pases-limites.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';
import { localDate } from './lib.mjs';

const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const db = connect('emulator');
const condoRef = db.collection('condominios').doc(CONDO);
const cfgRef = condoRef.collection('vecino_config').doc('general');
const today = localDate(0), tomorrow = localDate(1);

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
const anaVisits = async () => (await condoRef.collection('visitas').where('userId', '==', 'u-ana').get()).docs.map((d) => d.data()).filter((v) => /^Prueba pase/.test(v.visitorName || ''));
const cupo = async (day) => { const s = await condoRef.collection('visitas_cupo').doc(`u-ana_${day}`).get(); return s.exists ? s.data().n : 0; };

async function cleanup() {
    for (const d of (await condoRef.collection('visitas').where('userId', '==', 'u-ana').get()).docs) if (/^Prueba pase/.test(d.data().visitorName || '')) await d.ref.delete();
    for (const day of [today, tomorrow]) await condoRef.collection('visitas_cupo').doc(`u-ana_${day}`).delete();
}

async function run() {
    await cleanup();
    const before = await cfgRef.get();
    await cfgRef.set({ marbete: true, visitas: true, temporal: true, marbeteNote: 'Nota que no se toca', visitasNote: '', maxAcompanantes: 2, maxPasesDia: 2, updatedAt: new Date().toISOString(), updatedBy: { id: 'prueba', name: 'Prueba' } });
    const { newPage, close } = await launch(args.chrome);
    try {
        console.log('\nEl vecino genera pases con los limites del condominio');
        const page = await newPage({ stepTimeoutMs: 60000 });
        await page.login(BASE, 'VA101');
        await page.goto(`${BASE}/vecino.html`);
        await page.waitFor(`typeof SisdelVecinoConfig === 'object' && document.getElementById('cardNewVisit') && getComputedStyle(document.getElementById('cardNewVisit')).display !== 'none'`, 'el portal del vecino', 30000);
        await sleep(1500);
        const open = async () => {
            await page.evaluate(`(() => { const m = document.getElementById('modalDatos'); if (m) m.style.display = 'none'; document.getElementById('cardNewVisit').click(); return true; })()`);
            await page.waitFor(`getComputedStyle(document.getElementById('modalNewVisit')).display !== 'none' && getComputedStyle(document.getElementById('vLimitNote')).display !== 'none'`, 'el formulario con su aviso', 15000);
            await sleep(300);
        };
        const form = () => page.evaluate(`({ note: document.getElementById('vLimitNote').textContent, full: document.getElementById('vLimitNote').classList.contains('full'), disabled: document.querySelector('#visitForm button[type="submit"]').disabled, help: document.getElementById('vCompanionsHelp').textContent, max: document.getElementById('vCompanions').max, vehicle: getComputedStyle(document.getElementById('vVehicleRow')).display !== 'none' })`);
        const fill = (v) => page.evaluate(`(() => { const v = ${JSON.stringify(v)}; for (const [id, val] of Object.entries(v)) { const el = document.getElementById(id); if (el.type === 'checkbox') { el.checked = !!val; el.dispatchEvent(new Event('change')); } else el.value = val; } document.getElementById('visitForm').dispatchEvent(new Event('submit', { cancelable: true })); return true; })()`);
        await open();
        let f = await form();
        record('al abrir el formulario dice cuantos pases le quedan hoy y el maximo de acompanantes', /Puede generar 2 pases más para hoy \(máximo 2 por día\)/.test(f.note) && !f.full && !f.disabled && /Máximo 2 por pase/.test(f.help) && f.max === '2', JSON.stringify(f));
        await fill({ vName: 'Prueba pase uno', vCompanions: '', vPlate: '', vColor: '' });
        await sleep(800);
        equal('sin decir cuantas personas acompanan no se genera', (await anaVisits()).length, 0);
        await fill({ vName: 'Prueba pase uno', vCompanions: '2', vPlate: 'P-111AAA', vColor: '' });
        await sleep(800);
        equal('sin el color del vehiculo tampoco', (await anaVisits()).length, 0);
        await fill({ vName: 'Prueba pase uno', vCompanions: '3', vPlate: 'P-111AAA', vColor: 'Gris' });
        await sleep(1200);
        f = await form();
        record('con mas acompanantes de los permitidos dice el maximo y que se comunique con la administracion', /como máximo 2 acompañantes\. Comuníquese con la administración para autorizar sus visitas\./.test(f.note) && f.full && (await anaVisits()).length === 0, JSON.stringify(f));
        await fill({ vName: 'Prueba pase uno', vCompanions: '2', vPlate: 'p-111aaa', vColor: 'Gris' });
        await page.waitFor(`getComputedStyle(document.getElementById('modalQR')).display !== 'none'`, 'el pase generado', 20000);
        let visits = await anaVisits();
        const one = visits.find((v) => v.visitorName === 'Prueba pase uno') || {};
        equal('el pase guarda la placa, el color y cuantas personas acompanan', [visits.length, one.vehiclePlate, one.vehicleColor, one.acompanantes, one.visitDate, one.aPie === undefined], [1, 'P-111AAA', 'Gris', 2, today, true]);
        record('el pase que ve el vecino dice la placa, el color y los acompanantes', /Placa P-111AAA Gris · 2 acompañantes/.test(await page.evaluate(`document.getElementById('qrDetail').textContent`)));
        equal('el contador de hoy queda en 1', await cupo(today), 1);
        await page.evaluate(`document.getElementById('btnCloseQR').click(); true`);
        await open();
        f = await form();
        record('ahora le queda 1 pase para hoy', /Puede generar 1 pase más para hoy/.test(f.note), f.note);
        await fill({ vName: 'Prueba pase dos', vCompanions: '0', vOnFoot: true });
        await page.waitFor(`getComputedStyle(document.getElementById('modalQR')).display !== 'none'`, 'el segundo pase', 20000);
        visits = await anaVisits();
        const two = visits.find((v) => v.visitorName === 'Prueba pase dos') || {};
        equal('a pie: sin placa ni color, con 0 acompanantes', [two.aPie, two.vehiclePlate, two.vehicleColor === undefined, two.acompanantes], [true, '', true, 0]);
        equal('el contador de hoy queda en 2', await cupo(today), 2);
        await page.evaluate(`document.getElementById('btnCloseQR').click(); true`);
        await open();
        f = await form();
        record('con los 2 pases del dia: "Comuniquese con la administracion para autorizar sus visitas" y no deja generar otro', /Ya generó los 2 pases permitidos para hoy\. Comuníquese con la administración para autorizar sus visitas\./.test(f.note) && f.full && f.disabled, JSON.stringify(f));
        await page.evaluate(`(() => { const b = document.querySelector('#visitForm button[type="submit"]'); b.disabled = false; return true; })()`);
        await fill({ vName: 'Prueba pase tres', vCompanions: '1', vPlate: 'P-333CCC', vColor: 'Rojo', vOnFoot: false });
        await sleep(1500);
        equal('aunque se fuerce el boton, el tercer pase de hoy no se genera', (await anaVisits()).length, 2);
        await page.evaluate(`(() => { const d = document.getElementById('vDate'); d.value = ${JSON.stringify(tomorrow)}; d.dispatchEvent(new Event('change')); return true; })()`);
        await page.waitFor(`/Puede generar 2 pases más para el/.test(document.getElementById('vLimitNote').textContent)`, 'el aviso de manana', 15000);
        record('para otro dia vuelve a tener sus 2 pases', !(await form()).disabled);
        await page.evaluate(`document.getElementById('btnCloseNewVisit').click(); true`);

        console.log('\nLa garita ve cuantas personas acompanan');
        const gpage = await newPage({ stepTimeoutMs: 60000 });
        await gpage.login(BASE, 'VP103');
        await gpage.goto(`${BASE}/garita.html`);
        await gpage.waitFor(`/Prueba pase uno/.test(document.body.innerText)`, 'la visita en Visitas del dia', 30000);
        const row = await gpage.evaluate(`[...document.querySelectorAll('.cg-row')].map((r) => r.innerText).filter((t) => /Prueba pase/.test(t)).join(' | ')`);
        record('Visitas del dia dice la placa con su color y los acompanantes, o "A pie"', /P-111AAA Gris · 2 acompañantes/.test(row) && /A pie · Viene solo/.test(row), row);

        console.log('\nOIKOS > Configuracion: los limites');
        // Las otras pestanas se cierran: Finanzas en una pestana de fondo con otras abiertas se atrasa (Chrome frena las de fondo)
        for (const p of [page, gpage]) { await p.goto('about:blank'); await p.close(); }
        const fpage = await newPage({ stepTimeoutMs: 60000 });
        await fpage.login(BASE, 'VF100');
        await fpage.goto(`${BASE}/finanzas.html`);
        await fpage.waitFor(`(() => { const f = document.querySelector('#frameBox iframe'); return !!f && getComputedStyle(f).visibility !== 'hidden'; })()`, 'Finanzas abierto', 60000);
        await sleep(2000);
        const oikos = (code) => fpage.evaluate(`document.querySelector('#frameBox iframe').contentWindow.eval(${JSON.stringify(code)})`);
        await oikos(`navigate('settings')`);
        await fpage.waitFor(`/Hoy: 2 acompañantes por pase y 2 pases por día/.test(document.querySelector('#frameBox iframe').contentDocument.getElementById('cfg-vl-status').textContent)`, 'la tarjeta de los limites', 20000);
        const card = await oikos(`({ shown: !document.getElementById('cfg-visit-limits').classList.contains('hidden'), a: document.getElementById('cfg-vl-companions').value, d: document.getElementById('cfg-vl-perday').value, saveDisabled: document.getElementById('cfg-vl-save').disabled })`);
        equal('la tarjeta sale para el administrador con los limites guardados (sin cambios, Guardar apagado)', card, { shown: true, a: '2', d: '2', saveDisabled: true });
        await oikos(`(() => { document.getElementById('cfg-vl-perday').value = '0'; visitLimitsChanged(); return true; })()`);
        await oikos(`(async () => { window.confirm = () => true; await saveVisitLimits(); })()`);
        equal('cero pases por dia no se guarda (para no dar pases se apagan en el Panel del vecino)', (await cfgRef.get()).data().maxPasesDia, 2);
        await oikos(`(async () => { document.getElementById('cfg-vl-companions').value = ''; document.getElementById('cfg-vl-perday').value = '5'; visitLimitsChanged(); window.confirm = () => true; await saveVisitLimits(); })()`);
        await sleep(800);
        const saved = (await cfgRef.get()).data();
        equal('guarda los limites nuevos (acompanantes sin limite, 5 pases por dia) sin tocar los interruptores ni los mensajes', [saved.maxAcompanantes, saved.maxPasesDia, saved.marbeteNote, saved.visitas, saved.updatedBy && saved.updatedBy.id !== 'prueba'], [null, 5, 'Nota que no se toca', true, true]);
        record('y la tarjeta dice como quedo', /Hoy: acompañantes sin límite por pase y 5 pases por día/.test(await oikos(`document.getElementById('cfg-vl-status').textContent`)));
    } finally {
        await close();
        await cleanup();
        if (before.exists) await cfgRef.set(before.data()); else await cfgRef.delete();
    }
}

run().then(() => {
    console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
    if (failures.length) failures.forEach((f) => console.log('  - ' + f));
    process.exit(failures.length ? 1 : 0);
}).catch((error) => { console.error(error); process.exit(1); });
