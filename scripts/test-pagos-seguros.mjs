// Prueba en un navegador de verdad (Chrome sin ventana, contra los emuladores): NINGUN PAGO NI GASTO SE PIERDE EN SILENCIO.
// El 2026-12-09 se encontraron dos pagos perdidos (Delco II, recibo 187; La Perla, recibo 74): una cajera sin el privilegio
// de cambiar la fecha abrio el Ingreso antes de la medianoche y pulso Registrar despues. El pago salio con la fecha de ayer,
// la sincronizacion lo quito de la lista por falta de ese privilegio y solo aviso con un texto que se iba solo: el recibo ya
// tenia numero y el vecino su comprobante. Aqui una cajera igual (operadora sin "cambiar la fecha" ni "registrar egresos"):
//   1. registra con el formulario abierto desde ayer: el pago queda con la hora exacta y llega a la nube;
//   2. un pago que aun asi llegue con la fecha de ayer no se descarta: se guarda con la fecha de su registro;
//   3. un gasto que no puede registrar sale en una ventana roja que hay que cerrar a mano, con el privilegio que falta;
//   4. un pago que la nube rechaza no frena a los demas, sigue en el equipo y se avisa en la misma ventana;
//   5. cerrar el Ingreso con una boleta subida y sin registrar lo dice.
//   cd scripts && npm run seed && node test-pagos-seguros.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
import { createRequire } from 'node:module';
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const require = createRequire(import.meta.url);
const P = require('../privilegios.js');
const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const db = connect('emulator');
const condoRef = db.collection('condominios').doc(CONDO);
const usersRef = condoRef.collection('usuarios');
const txRef = (id) => condoRef.collection('finanzas_movimientos').doc(String(id));
const CODE = 'CAJERA09';
const USER = 'u-cajera-medianoche';
// La cajera: usa Finanzas y registra pagos; no cambia la fecha de un pago (privilegio de gerente) ni registra egresos
const PRIVILEGES = { 'finanzas.usar': true, 'finanzas.ver': true, 'usuarios.ver': true, 'finanzas.egresos_registrar': false };

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
const IDLE = `(() => { const s = document.getElementById('syncPill').dataset.state; return s !== 'saving' && s !== 'loading' ? s : null; })()`;
const created = [];

async function run() {
    equal('la cajera de la prueba registra pagos y no cambia la fecha ni registra egresos', ['finanzas.pagos_registrar', 'finanzas.pagos_fecha', 'finanzas.egresos_registrar'].map((k) => P.has('operador', PRIVILEGES, k)), [true, false, false]);
    await usersRef.doc(USER).set({ id: USER, condominioId: CONDO, name: 'Cajera Medianoche', role: 'operador', phone: '55550009', casa: '', active: true, createdAt: new Date().toISOString(), privilegios: PRIVILEGES, cargo: 'Cajera' });
    await db.doc(`codigos/${CODE}`).set({ condominioId: CONDO, userId: USER, role: 'operador', createdAt: new Date().toISOString() });

    const { newPage, close } = await launch(args.chrome);
    try {
        const page = await newPage({ stepTimeoutMs: 120000 });
        await page.login(BASE, CODE);
        await page.waitFor(`location.pathname.endsWith('/finanzas.html')`, 'la pagina de Finanzas (su pagina de inicio)', 60000);
        await page.waitFor(`(() => { const f = document.querySelector('#frameBox iframe'); return !!f && !f.classList.contains('pendiente') && !!f.contentWindow.document.getElementById('residents-table-body'); })()`, 'OIKOS abierto', 60000);
        await sleep(2500);
        const oikos = (js) => page.evaluate(`(async () => { const w = document.querySelector('#frameBox iframe').contentWindow; return w.eval(${JSON.stringify(js)}); })()`);
        const idle = async () => { await sleep(700); return page.waitFor(IDLE, 'que termine de guardar', 30000); };
        const lostBox = () => page.evaluate(`(() => { const b = document.getElementById('finLost'); return { open: !b.hidden && getComputedStyle(b).display !== 'none', title: document.getElementById('finLostTitle').textContent, lead: document.getElementById('finLostLead').textContent, items: Array.from(document.querySelectorAll('#finLostList li')).map((li) => li.innerText.replace(/\\s+/g, ' ').trim()), what: document.getElementById('finLostWhat').textContent, x: !!document.querySelector('#finLost .modal-header .modal-close') }; })()`);
        const diag = async (cause) => (await db.collection('_diag').where('page', '==', 'finanzas-no-guardado').get()).docs.map((d) => d.data()).filter((d) => d.condominioId === CONDO && d.ms && d.ms.cause === cause);
        await oikos(`(() => { window.__alerts = []; window.alert = (m) => { window.__alerts.push(String(m)); }; window.confirm = () => true; })()`);

        console.log('\nLa cajera abre el Ingreso antes de la medianoche y registra despues');
        const midnight = await oikos(`(async () => {
            navigate('accounting'); openModal('modal-income');
            document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts();
            document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange();
            document.getElementById('inc-concept-custom').value = 'Mantenimiento registrado pasada la medianoche';
            document.getElementById('inc-amount').value = '41'; document.getElementById('inc-receipt-num').value = 'MEDIANOCHE-1';
            // El formulario "se abrio ayer": el campo de la fecha (que ella no ve) quedo con el dia de ayer
            const y = new Date(); y.setDate(y.getDate() - 1);
            const el = document.getElementById('inc-date'); el.value = localDayKey(y); el.max = localDayKey(y); el.dataset.opened = localDayKey(y); el.dataset.touched = '';
            const shown = getComputedStyle(document.getElementById('inc-date-wrap')).display;
            handleTransactionSubmit({ preventDefault() {} }, 'income');
            for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
            await new Promise((r) => setTimeout(r, 400));
            const t = Store.get('transactions').find((x) => x.docNum === 'MEDIANOCHE-1');
            return { shown, tx: t ? { id: t.id, gap: Math.abs(Date.parse(t.date) - Date.parse(t.created_at)), day: localDayKey(new Date(t.date)), today: localDayKey(new Date()), ref: t.receiptNum, changed: txDateChanged(t) } : null, voucher: !document.getElementById('modal-voucher-options').classList.contains('hidden-section'), alerts: window.__alerts.slice() };
        })()`);
        if (midnight.tx) created.push(midnight.tx.id);
        equal('ella no ve la fecha del pago', midnight.shown, 'none');
        record('el pago queda con la hora exacta de HOY (no con la fecha de ayer) y su numero de recibo', !!midnight.tx && midnight.tx.gap < 60000 && midnight.tx.day === midnight.tx.today && /\d{4}$/.test(midnight.tx.ref || '') && midnight.tx.changed === false, JSON.stringify(midnight));
        equal('se guarda en la nube', await idle(), 'ok');
        const cloudMid = midnight.tx ? ((await txRef(midnight.tx.id).get()).data() || null) : null;
        record('la nube tiene el pago, con su monto, su recibo y su documento', !!cloudMid && cloudMid.amount === 41 && cloudMid.receiptNum === midnight.tx.ref && cloudMid.docNum === 'MEDIANOCHE-1' && cloudMid.deleted !== true && !('dateAsked' in cloudMid), JSON.stringify(cloudMid && { amount: cloudMid.amount, date: cloudMid.date, created_at: cloudMid.created_at }));
        record('sin ninguna ventana de aviso: no hubo nada que avisar', (await lostBox()).open === false && midnight.alerts.length === 0, JSON.stringify(midnight.alerts));
        await oikos(`closeModal('modal-voucher-options')`);

        console.log('\nUn pago que aun asi llega con la fecha de ayer no se descarta: se guarda con la fecha de su registro');
        const rescueId = 'rescate-' + Date.now();
        created.push(rescueId);
        const asked = await oikos(`(() => { const y = new Date(); y.setDate(y.getDate() - 1); y.setHours(12, 0, 0, 0); const txs = Store.get('transactions'); txs.push({ id: ${JSON.stringify(rescueId)}, type: 'income', amount: 42, concept: 'Pago con la fecha de ayer', resiId: 'u-ana', date: y.toISOString(), receiptNum: 'ZZ9001', docNum: 'RESCATE-1' }); Store.set('transactions', txs); return y.toISOString(); })()`);
        equal('se guarda en la nube', await idle(), 'ok');
        const cloudRescue = (await txRef(rescueId).get()).data() || null;
        record('la nube lo tiene con la fecha de su registro y anota la que se habia pedido', !!cloudRescue && cloudRescue.amount === 42 && cloudRescue.date === cloudRescue.created_at && cloudRescue.dateAsked === asked, JSON.stringify(cloudRescue && { date: cloudRescue.date, created_at: cloudRescue.created_at, dateAsked: cloudRescue.dateAsked }));
        equal('sigue en la lista de la cajera, con la fecha corregida', await oikos(`(() => { const t = Store.get('transactions').find((x) => x.id === ${JSON.stringify(rescueId)}); return t ? [t.date === t.created_at, t.receiptNum] : null; })()`), [true, 'ZZ9001']);
        record('se le dice que quedo con la fecha de hoy (sin ventana de alarma: el pago SI se guardo)', (await page.evaluate(`document.body.innerText`)).includes('quedó registrado con la fecha y la hora de hoy') && (await lostBox()).open === false);
        await sleep(600);
        record('y queda el rastro en la nube para el programador (fecha corregida)', (await diag('fecha-corregida')).some((d) => d.net && d.net.id === rescueId && d.ms.amount === 42));

        console.log('\nUn gasto que la cajera no puede registrar: ventana roja que se cierra a mano');
        const expenseId = 'gasto-' + Date.now();
        await oikos(`(() => { const txs = Store.get('transactions'); txs.push({ id: ${JSON.stringify(expenseId)}, type: 'expense', amount: 90, concept: 'Pago de energía eléctrica', date: new Date().toISOString(), receiptNum: 'EG9002', docNum: 'FAC-55' }); Store.set('transactions', txs); })()`);
        await idle();
        const lost = await lostBox();
        record('la ventana dice que NO quedo registrado, que era, de cuanto y el privilegio que falta', lost.open && /NO quedó registrado/.test(lost.title) && lost.items.length === 1 && /Gasto de Q90\.00/.test(lost.items[0]) && /Ref\. EG9002/.test(lost.items[0]) && /Doc\. FAC-55/.test(lost.items[0]) && lost.items[0].includes(P.itemOf('finanzas.egresos_registrar').label) && /No entregue el comprobante/.test(lost.what) && lost.x, JSON.stringify(lost));
        equal('el gasto no esta en la nube ni en la lista (no quedan datos fantasma)', [(await txRef(expenseId).get()).exists, await oikos(`Store.getRaw('transactions').some((x) => x.id === ${JSON.stringify(expenseId)})`)], [false, false]);
        await sleep(3500);
        record('la ventana no se va sola', (await lostBox()).open === true);
        await page.evaluate(`document.getElementById('finLostOk').click()`);
        equal('se cierra con Entendido', (await lostBox()).open, false);
        const kept = await page.evaluate(`JSON.parse(localStorage.getItem('sisdel_fin_no_guardados_${CONDO}') || '[]')`);
        record('queda anotado en este equipo y en la nube, sin la foto', kept.some((k) => k.id === expenseId && k.cause === 'sin-privilegio' && k.amount === 90 && !('receiptImg' in k)) && (await diag('sin-privilegio')).some((d) => d.net && d.net.id === expenseId), JSON.stringify(kept.slice(-2)));

        console.log('\nUn pago que la nube rechaza no frena a los demas y se avisa');
        // Las reglas no aceptan un pago cuyo registro tiene mas de 7 dias (lo que un equipo tuvo sin subir); va junto con uno bueno
        const goodId = 'bueno-' + Date.now(), badId = 'viejo-' + Date.now();
        created.push(goodId, badId);
        await oikos(`(() => { const old = new Date(Date.now() - 9 * 86400000).toISOString(); const now = new Date().toISOString(); const txs = Store.get('transactions');
            txs.push({ id: ${JSON.stringify(goodId)}, type: 'income', amount: 43, concept: 'Pago bueno', resiId: 'u-ana', date: now, receiptNum: 'ZZ9003', docNum: 'BUENO-1' });
            txs.push({ id: ${JSON.stringify(badId)}, type: 'income', amount: 44, concept: 'Pago con registro viejo', resiId: 'u-ana', date: old, created_at: old, receiptNum: 'ZZ9004', docNum: 'VIEJO-1' });
            Store.set('transactions', txs); })()`);
        await sleep(2500);
        const state = await page.evaluate(IDLE);
        const denied = await lostBox();
        equal('el pago bueno llega a la nube aunque viajaba con el rechazado', [(await txRef(goodId).get()).exists, (await txRef(badId).get()).exists], [true, false]);
        record('el rechazado sigue en la lista del equipo y la ventana dice que NO se guardo en la nube', state === 'denied' && denied.open && /NO se guardó en la nube/.test(denied.title) && denied.items.length === 1 && /Pago de Q44\.00/.test(denied.items[0]) && /Ref\. ZZ9004/.test(denied.items[0]) && await oikos(`Store.get('transactions').some((x) => x.id === ${JSON.stringify(badId)})`), JSON.stringify({ state, denied }));
        record('y cerrar la pagina ya no pasa sin aviso (queda algo sin subir)', await page.evaluate(`(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`) === true);
        await page.evaluate(`document.getElementById('finLostClose').click()`);
        // Se quita el pago viejo de la lista (nunca llego a la nube): deja de estar pendiente
        await oikos(`(() => { Store.set('transactions', Store.getRaw('transactions').filter((x) => x.id !== ${JSON.stringify(badId)})); })()`);
        await sleep(1500);
        record('al quitarlo ya no queda nada sin subir', await page.evaluate(`(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`) === false);

        console.log('\nSubir la boleta no es registrar');
        const closed = await oikos(`(async () => {
            openModal('modal-income'); await new Promise((r) => setTimeout(r, 100));
            receiptSrc.inc = { img: new Image(), rot: 0 };   // una boleta subida
            closeModal('modal-income');
            const warned = document.getElementById('toast-msg').innerText;
            await new Promise((r) => setTimeout(r, 450));
            openModal('modal-income'); await new Promise((r) => setTimeout(r, 100));
            closeModal('modal-income');   // sin boleta: no hay nada que avisar
            return [warned, !!receiptSrc.inc];
        })()`);
        record('cerrar el Ingreso con una boleta subida y sin registrar avisa que el pago NO se registro', /el pago NO se registró/.test(closed[0]) && closed[1] === false, JSON.stringify(closed));

        const unexpected = page.errors.filter((e) => !/permission|PERMISSION_DENIED|no se pudo guardar/i.test(e));
        record('sin errores de JavaScript en la pagina (salvo el rechazo esperado de las reglas)', unexpected.length === 0, JSON.stringify([...new Set(unexpected)].slice(0, 4)));
    } finally {
        await close();
        // Lo que dejo la prueba: los pagos de prueba se anulan como lo haria la oficina (nada se borra en produccion; aqui es el emulador)
        for (const id of created) { try { await txRef(id).delete(); } catch { /* no llego a existir */ } }
        for (const d of (await db.collection('_diag').where('page', '==', 'finanzas-no-guardado').get()).docs) await d.ref.delete();
        await usersRef.doc(USER).delete();
        await db.doc(`codigos/${CODE}`).delete();
    }
}

try { await run(); } catch (error) { failures.push('la prueba se detuvo'); console.log(`  FALLA la prueba se detuvo: ${error.message}`); }
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
