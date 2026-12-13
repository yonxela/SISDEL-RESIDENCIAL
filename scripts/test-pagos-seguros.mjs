// Prueba en un navegador de verdad (Chrome sin ventana, contra los emuladores): NINGUN PAGO NI GASTO SE PIERDE EN SILENCIO.
// El 2026-12-09 se encontraron dos pagos perdidos (Delco II, recibo 187; La Perla, recibo 74): una cajera sin el privilegio
// de cambiar la fecha abrio el Ingreso antes de la medianoche y pulso Registrar despues. El pago salio con la fecha de ayer,
// la sincronizacion lo quito de la lista por falta de ese privilegio y solo aviso con un texto que se iba solo: el recibo ya
// tenia numero y el vecino su comprobante. Aqui una cajera igual (operadora sin "cambiar la fecha" ni "registrar egresos"):
//   1. registra con el formulario abierto desde ayer: el pago queda con la hora exacta y llega a la nube;
//   2. un pago que aun asi llegue con la fecha de ayer no se descarta: se guarda con la fecha de su registro;
//   3. un gasto que no puede registrar sale en una ventana roja que hay que cerrar a mano, con el privilegio que falta;
//   4. un pago que la nube rechaza no frena a los demas, sigue en el equipo y se avisa en la misma ventana;
//   5. cerrar el Ingreso con una boleta subida y sin registrar lo dice;
//   6. el comprobante y "Registrado" salen cuando la nube confirma; sin conexion dice PENDIENTE y queda el aviso fijo arriba;
//   7. cada pago deja anotado su intento en la nube y el Control de recibos avisa de un numero sin movimiento hasta revisarlo;
//   8. el Ingreso dice a que se aplicara el pago y avisa si el concepto nombra otro mes que el que cubre.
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
            // Un pago personalizado se marca a que se aplica (las cuentas no se cruzan, 2026-12-11)
            (() => { const ch = incMonths.chips.find((c) => !c.cargo && c.ids && c.ids.length); if (ch) incMonthPick(ch.upTo); })();
            document.getElementById('inc-concept-custom').value = 'Mantenimiento registrado pasada la medianoche';
            document.getElementById('inc-amount').value = '41'; document.getElementById('inc-receipt-num').value = 'MEDIANOCHE-1';
            // El formulario "se abrio ayer": el campo de la fecha (que ella no ve) quedo con el dia de ayer
            const y = new Date(); y.setDate(y.getDate() - 1);
            const el = document.getElementById('inc-date'); el.value = localDayKey(y); el.max = localDayKey(y); el.dataset.opened = localDayKey(y); el.dataset.touched = '';
            const shown = getComputedStyle(document.getElementById('inc-date-wrap')).display;
            handleTransactionSubmit({ preventDefault() {} }, 'income');
            for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
            // Recien registrado: se esta guardando en la nube y todavia NO hay comprobante ni "Registrado"
            const early = { saving: !document.getElementById('modal-saving').classList.contains('hidden-section') && !document.getElementById('saving-wait').classList.contains('hidden'), voucher: !document.getElementById('modal-voucher-options').classList.contains('hidden-section'), toast: document.getElementById('toast-msg').innerText };
            for (let i = 0; i < 600 && window.savingTx; i++) await new Promise((r) => setTimeout(r, 25));
            const toast = document.getElementById('toast-msg').innerText;
            await new Promise((r) => setTimeout(r, 400));
            const t = Store.get('transactions').find((x) => x.docNum === 'MEDIANOCHE-1');
            const appliedNow = t ? SisdelRecibo.applied(paymentPaid(t)) : [];
            return { shown, early, toast, applied: document.getElementById('voucher-opts-applied').textContent, appliedWant: 'Aplicado a: ' + appliedNow.map((a) => a.label + ' ' + formatMoney(a.amount)).join(' · '), appliedSum: Math.round(appliedNow.reduce((sum, a) => sum + a.amount * 100, 0)), savingClosed: document.getElementById('modal-saving').classList.contains('hidden-section'), tx: t ? { id: t.id, gap: Math.abs(Date.parse(t.date) - Date.parse(t.created_at)), day: localDayKey(new Date(t.date)), today: localDayKey(new Date()), ref: t.receiptNum, changed: txDateChanged(t) } : null, voucher: !document.getElementById('modal-voucher-options').classList.contains('hidden-section'), alerts: window.__alerts.slice() };
        })()`);
        if (midnight.tx) created.push(midnight.tx.id);
        equal('ella no ve la fecha del pago', midnight.shown, 'none');
        record('el pago queda con la hora exacta de HOY (no con la fecha de ayer) y su numero de recibo', !!midnight.tx && midnight.tx.gap < 60000 && midnight.tx.day === midnight.tx.today && /\d{4}$/.test(midnight.tx.ref || '') && midnight.tx.changed === false, JSON.stringify(midnight));
        record('mientras sube dice "Guardando en la nube" y todavia no hay comprobante ni "Registrado"', midnight.early.saving && !midnight.early.voucher && !/Registrado/.test(midnight.early.toast), JSON.stringify(midnight.early));
        record('con la nube confirmada dice "Registrado" con su recibo y abre el comprobante', /^Registrado - Ref: /.test(midnight.toast) && midnight.voucher === true && midnight.savingClosed === true, JSON.stringify([midnight.toast, midnight.voucher, midnight.savingClosed]));
        record('el comprobante dice a que se aplico el pago (la cuenta del motor: lo mas antiguo que debia o, si no debia, saldo a favor) y suma el pago', /^Aplicado a: .+ Q/.test(midnight.applied) && midnight.applied === midnight.appliedWant && midnight.appliedSum === 4100, JSON.stringify([midnight.applied, midnight.appliedWant, midnight.appliedSum]));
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

        console.log('\nY si lo intenta desde el formulario: no se registra y el numero de recibo NO se gasta (2026-12-10)');
        const formTry = await oikos(`(async () => {
            window.__alerts = [];
            const before = parseInt((Store.get('settings') || {}).receiptCounter, 10) || 0;
            const count = Store.getRaw('transactions').length;
            openModal('modal-expense'); await new Promise((r) => setTimeout(r, 100));
            document.getElementById('exp-amount').value = '91';
            document.getElementById('exp-concept-input').value = 'Pago de energía eléctrica';
            document.getElementById('exp-receipt-num').value = 'FAC-56';
            handleTransactionSubmit({ preventDefault() {} }, 'expense');
            await new Promise((r) => setTimeout(r, 400));
            const res = { alerts: window.__alerts.slice(), before, after: parseInt((Store.get('settings') || {}).receiptCounter, 10) || 0, added: Store.getRaw('transactions').length - count, open: !document.getElementById('modal-expense').classList.contains('hidden-section') };
            closeModal('modal-expense');
            return res;
        })()`);
        record('dice que el gasto NO se registro, el privilegio que falta y que no se uso ningun numero de recibo', formTry.alerts.length === 1 && /^Este gasto NO se registró: /.test(formTry.alerts[0]) && formTry.alerts[0].includes(P.itemOf('finanzas.egresos_registrar').label) && /No se usó ningún número de recibo/.test(formTry.alerts[0]) && formTry.open, JSON.stringify(formTry));
        equal('el contador de recibos no se movio y no quedo ningun movimiento', [formTry.after === formTry.before, formTry.added], [true, 0]);
        await sleep(800);
        equal('ni ventana roja ni intento anotado en la nube (no paso nada que corregir)', [(await lostBox()).open, (await condoRef.collection('finanzas_intentos').where('docNum', '==', 'FAC-56').get()).size], [false, 0]);

        console.log('\nSin conexion con la nube: PENDIENTE, sin comprobante, y el aviso fijo arriba');
        // La nube "no responde": se corta la red del navegador (el pago queda en el equipo) y despues vuelve
        await page.send('Network.enable');
        await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        const off = await oikos(`(async () => {
            openModal('modal-income');
            document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts(); renderIncomeBalance();
            document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange();
            (() => { const ch = incMonths.chips.find((c) => !c.cargo && c.ids && c.ids.length); if (ch) incMonthPick(ch.upTo); })();
            document.getElementById('inc-concept-custom').value = 'Pago sin conexion';
            document.getElementById('inc-amount').value = '45'; document.getElementById('inc-receipt-num').value = 'SINRED-9';
            handleTransactionSubmit({ preventDefault() {} }, 'income');
            for (let i = 0; i < 800 && (incDocCloudBusy || !Store.get('transactions').some((x) => x.docNum === 'SINRED-9')); i++) await new Promise((r) => setTimeout(r, 25));
            const t = Store.get('transactions').find((x) => x.docNum === 'SINRED-9');
            // la espera dura 12 s: despues, PENDIENTE
            for (let i = 0; i < 700 && document.getElementById('saving-pending').classList.contains('hidden'); i++) await new Promise((r) => setTimeout(r, 25));
            return { id: t && t.id, ref: t && t.receiptNum, pending: !document.getElementById('saving-pending').classList.contains('hidden') && !document.getElementById('modal-saving').classList.contains('hidden-section'), what: document.getElementById('saving-what').textContent, voucher: !document.getElementById('modal-voucher-options').classList.contains('hidden-section'), toast: document.getElementById('toast-msg').innerText };
        })()`);
        if (off.id) created.push(off.id);
        record('pasados unos segundos dice PENDIENTE (con el pago y su recibo), sin comprobante ni "Registrado"', off.pending && /Pago de Q45\.00 · Ref\. /.test(off.what) && !off.voucher && !!off.ref && !off.toast.includes(off.ref), JSON.stringify(off));
        await page.waitFor(`document.getElementById('unsyncedBanner').classList.contains('show')`, 'el aviso fijo de movimientos sin guardar', 20000);
        equal('arriba queda el aviso fijo: hay 1 movimiento sin guardar en la nube', await page.evaluate(`document.getElementById('unsyncedText').textContent`), 'HAY 1 MOVIMIENTO SIN GUARDAR EN LA NUBE · No cierre esta página ni la sesión.');
        await page.evaluate(`document.getElementById('btnUnsyncedView').click()`);
        const view = await lostBox();
        record('"Ver cuáles" lo lista con su monto y su recibo', view.open && /todavía NO está en la nube/.test(view.title) && view.items.length === 1 && /Pago de Q45\.00/.test(view.items[0]), JSON.stringify(view));
        await page.evaluate(`document.getElementById('finLostOk').click()`);
        await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        await oikos(`sisdelSavingRetry()`);
        const back = await oikos(`(async () => { for (let i = 0; i < 1200 && window.savingTx; i++) await new Promise((r) => setTimeout(r, 25)); const toast = document.getElementById('toast-msg').innerText; await new Promise((r) => setTimeout(r, 400)); return { toast, voucher: !document.getElementById('modal-voucher-options').classList.contains('hidden-section'), saving: !document.getElementById('modal-saving').classList.contains('hidden-section') }; })()`);
        record('al volver la conexion y seguir esperando: "Registrado" y el comprobante', /^Registrado - Ref: /.test(back.toast) && back.voucher && !back.saving, JSON.stringify(back));
        equal('la nube ya lo tiene y el aviso fijo se va', [off.id ? (await txRef(off.id).get()).exists : false, await idle()], [true, 'ok']);
        await page.waitFor(`!document.getElementById('unsyncedBanner').classList.contains('show')`, 'que se vaya el aviso fijo', 15000);
        await oikos(`closeModal('modal-voucher-options')`);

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

        console.log('\nEl registro de intentos y el Control de recibos');
        const triesRef = condoRef.collection('finanzas_intentos');
        const midTry = midnight.tx ? ((await triesRef.doc(String(midnight.tx.id)).get()).data() || null) : null;
        record('el pago registrado dejo anotado en la nube lo que se intento guardar (sin la foto), con quien y la hora del servidor', !!midTry && midTry.kind === 'intento' && midTry.type === 'income' && midTry.amount === 41 && midTry.resiId === 'u-ana' && midTry.docNum === 'MEDIANOCHE-1' && midTry.receiptNum === midnight.tx.ref && midTry.byName === 'Cajera Medianoche' && !!midTry.byId && !!midTry.serverAt && !('receiptImg' in midTry), JSON.stringify(midTry && { ...midTry, serverAt: !!midTry.serverAt }));
        // Lo que paso en Delco II y en La Perla: el recibo se numero y el pago nunca llego a la nube. Aqui se consume un numero
        // sin movimiento y queda en la nube su intento (de hace 10 minutos), como lo deja ahora el registro
        const lostRef = await oikos(`getNextReceiptNumber('Zeta Perdido')`);
        const lostN = parseInt((/(\d{4,})$/.exec(String(lostRef)) || [])[1], 10);
        await idle();
        const ago = new Date(Date.now() - 10 * 60000);
        await triesRef.doc('perdido-1').set({ id: 'perdido-1', kind: 'intento', type: 'income', amount: 77, resiId: 'u-ana', receiptNum: String(lostRef), docNum: 'PERDIDO-1', concept: 'Pago que no llego a la nube', date: ago.toISOString(), at: ago.toISOString(), byId: USER, byName: 'Cajera Medianoche', serverAt: ago });
        const alertBox = await oikos(`(async () => {
            navigate('dashboard'); await loadReceiptNotes(true); paintReceiptAlert();
            const box = document.getElementById('dash-recibos');
            const c = receiptControlNow();
            return { shown: !box.classList.contains('hidden') && getComputedStyle(box).display !== 'none', title: document.getElementById('dash-recibos-title').textContent, badge: document.getElementById('btn-recibos-badge').textContent, alert: c.alert, missing: c.missing.map((m) => m.n), jumps: c.jumps.length };
        })()`);
        // (otras pruebas de la cadena pueden haber dejado mas numeros sin movimiento: se mira el de esta)
        record('el tablero avisa en rojo del recibo con numero y sin movimiento', lostN > 0 && alertBox.shown && alertBox.missing.includes(lostN) && /con número y SIN movimiento guardado \(No\. /.test(alertBox.title) && (alertBox.missing.length > 6 || alertBox.title.includes(String(lostN))) && alertBox.badge === String(alertBox.alert), JSON.stringify([lostRef, alertBox]));
        const readControl = `(() => ({
            open: !document.getElementById('modal-recibos').classList.contains('hidden-section'),
            cards: [...document.querySelectorAll('#rc-missing > div')].map((c) => c.textContent),
            fine: (document.querySelector('#rc-missing > p') || {}).textContent || '',
            buttons: document.querySelectorAll('#rc-missing button').length,
            summary: [...document.querySelectorAll('#rc-summary > div')].map((c) => c.textContent),
            rows: [...document.querySelectorAll('#rc-all tr')].map((tr) => tr.textContent),
            status: document.getElementById('rc-status').textContent
        }))()`;
        const win = await oikos(`(async () => { document.querySelector('#dash-recibos button').click(); await loadReceiptNotes(true); paintReceiptControl(); return ${readControl}; })()`);
        const myCard = win.cards.find((c) => c.includes('Recibo No. ' + lostN + ' — SIN MOVIMIENTO')) || '';
        record('"Revisar ahora" abre el Control de recibos: dice que numero falta, que se intento registrar, quien y entre cuales', win.open && win.cards.length === alertBox.alert && /Se intentó registrar: Pago de Q77\.00/.test(myCard) && /Doc\. PERDIDO-1/.test(myCard) && /Cajera Medianoche/.test(myCard) && /Se perdió (entre el|después del) recibo /.test(myCard) && win.status === '', JSON.stringify(win.cards));
        record('la cajera (no anula pagos) no puede marcarlo como revisado: lo dice', win.buttons === 0 && /quien puede anular pagos/.test(myCard), JSON.stringify(win.buttons));
        record('las cifras y la lista: el que falta en rojo, y un salto de numeracion no cuenta como recibos perdidos', win.summary.some((t) => t === 'SIN MOVIMIENTO' + alertBox.alert) && win.rows.some((t) => t.includes(String(lostN)) && /SIN MOVIMIENTO/.test(t)) && (alertBox.jumps === 0 || win.rows.some((t) => /Salto de numeración/.test(t) && /no son recibos perdidos/.test(t))) && win.rows.some((t) => /Registrado/.test(t)), JSON.stringify([win.summary, alertBox.jumps, win.rows.slice(0, 4)]));
        // La administracion lo revisa (quien anula pagos): queda la nota y deja de avisar
        await triesRef.doc('rev_' + lostN).set({ id: 'rev_' + lostN, kind: 'revision', n: lostN, note: 'Se registro de nuevo con otro recibo', at: new Date().toISOString(), byId: 'u-admin', byName: 'Administradora de prueba', serverAt: new Date() });
        const reviewed = await oikos(`(async () => { receiptControlRefresh(); await loadReceiptNotes(true); paintReceiptControl(); paintReceiptAlert(); const c = ${readControl}; c.alertHidden = document.getElementById('dash-recibos').classList.contains('hidden'); c.alert = receiptControlNow().alert; closeModal('modal-recibos'); return c; })()`);
        record('ya revisado deja de avisar por ese recibo: queda la nota con quien lo reviso (y "Todo en orden" y el tablero sin aviso si era el unico)', reviewed.alert === alertBox.alert - 1 && reviewed.cards.length === reviewed.alert && !reviewed.cards.some((c) => c.includes('Recibo No. ' + lostN + ' ')) && reviewed.alertHidden === (reviewed.alert === 0) && (reviewed.alert > 0 || /Todo en orden/.test(reviewed.fine)) && reviewed.rows.some((t) => t.includes(String(lostN)) && /Revisado por Administradora de prueba: Se registro de nuevo con otro recibo/.test(t)), JSON.stringify([reviewed.alert, reviewed.fine, reviewed.alertHidden, reviewed.rows.filter((t) => t.includes(String(lostN)))]));

        console.log('\nSe corrige solo: el numero se gasto en un intento y el mismo pago entro con otro recibo (2026-12-10)');
        const fixRef = await oikos(`getNextReceiptNumber('Zeta Reintento')`);
        const fixN = parseInt((/(\d{4,})$/.exec(String(fixRef)) || [])[1], 10);
        await idle();
        const tenAgo = new Date(Date.now() - 10 * 60000);
        await triesRef.doc('reintento-1').set({ id: 'reintento-1', kind: 'intento', type: 'income', amount: 78, resiId: 'u-ana', receiptNum: String(fixRef), docNum: 'REINTENTO-1', concept: 'Pago que se volvio a registrar', date: tenAgo.toISOString(), at: tenAgo.toISOString(), byId: USER, byName: 'Cajera Medianoche', serverAt: tenAgo });
        const redoId = 'reintento-ok-' + Date.now();
        created.push(redoId);
        const redoRef = await oikos(`(() => { const now = new Date().toISOString(); const txs = Store.get('transactions'); const ref = getNextReceiptNumber('Ana'); txs.push({ id: ${JSON.stringify(redoId)}, type: 'income', amount: 78, concept: 'Pago que se volvio a registrar', resiId: 'u-ana', date: now, receiptNum: ref, docNum: 'REINTENTO-1', docKey: 'REINTENTO1' }); Store.set('transactions', txs); return ref; })()`);
        equal('el pago registrado de nuevo llega a la nube', await idle(), 'ok');
        const fixedOut = await oikos(`(async () => {
            await loadReceiptNotes(true); paintReceiptAlert();
            const c = receiptControlNow();
            openReceiptControl(); await loadReceiptNotes(true); paintReceiptControl();
            const out = { missing: c.missing.map((m) => m.n), fixed: c.fixed.map((f) => [f.n, f.fix.tx.ref, f.fix.how]), green: (document.getElementById('rc-fixed') || {}).textContent || '', cards: [...document.querySelectorAll('#rc-missing > div:not(#rc-fixed)')].map((x) => x.textContent), rows: [...document.querySelectorAll('#rc-all tr')].map((tr) => tr.textContent), summary: [...document.querySelectorAll('#rc-summary > div')].map((x) => x.textContent), title: document.getElementById('dash-recibos-title').textContent };
            closeModal('modal-recibos');
            return out;
        })()`);
        record('el numero gastado NO sale como recibo sin movimiento ni en el aviso del tablero', fixN > 0 && !fixedOut.missing.includes(fixN) && !fixedOut.cards.some((x) => x.includes('Recibo No. ' + fixN + ' ')) && !fixedOut.title.includes(String(fixN)), JSON.stringify([fixRef, fixedOut.missing, fixedOut.title]));
        record('sale en verde como corregido solo, con el recibo con que entro el mismo pago', fixedOut.fixed.some((f) => f[0] === fixN && f[1] === redoRef && f[2] === 'misma-boleta') && /Corregid/.test(fixedOut.green) && fixedOut.green.includes('No. ' + fixN + ' → registrado como ' + redoRef) && /No falta dinero/.test(fixedOut.green), JSON.stringify([fixedOut.fixed, fixedOut.green]));
        record('la fila del numero dice "Corregido solo" y con que recibo entro; la cifra suma revisados y corregidos', fixedOut.rows.some((t) => t.includes(String(fixN)) && /Corregido solo/.test(t) && t.includes('El mismo pago se registró como ' + redoRef)) && fixedOut.summary.some((t) => /^Revisados o corregidos\d+$/.test(t)), JSON.stringify([fixedOut.rows.filter((t) => t.includes(String(fixN))), fixedOut.summary]));

        console.log('\n"Aplicado a": el Ingreso dice a que se aplicara el pago y avisa si el concepto nombra otro mes');
        // Una residente que debe dos cuotas (los dos meses anteriores): la cuenta se hace con esas cuotas a la vista
        const appliedOut = await oikos(`(async () => {
            const realGet = Store.get;
            const d = new Date(); const per = (back) => { const x = new Date(d.getFullYear(), d.getMonth() - back, 1); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0'); };
            const older = per(2), newer = per(1);
            const fees = [older, newer].map((p) => ({ id: 'fee_prueba_' + p, type: 'charge', kind: 'fee', resiId: 'u-maria', period: p, amount: 350, date: p + '-01T12:00:00.000Z', concept: 'Cuota' }));
            // (sin lo que otras pruebas le hayan dejado a esa residente, y sin regla de mora)
            Store.get = function (k) { const v = realGet.call(Store, k); return k === 'transactions' ? v.filter((t) => String(t.resiId) !== 'u-maria').concat(fees) : k === 'settings' ? { ...v, moraRules: [] } : v; };
            const read = () => ({ applied: document.getElementById('inc-bal-applied').textContent, warn: document.getElementById('inc-apply-choice').textContent.replace(/\\s+/g, ' ').trim(), warnShown: !document.getElementById('inc-apply-choice').classList.contains('hidden') });
            const name = (p) => SisdelRecibo.monthsLabel([p]);
            const setConcept = (text, amount) => {
                const sel = document.getElementById('inc-concept-type');
                [...sel.options].filter((o) => o.dataset.prueba).forEach((o) => o.remove());
                const o = new Option(text, text); o.dataset.prueba = '1'; sel.add(o);
                sel.value = text; handleIncomeConceptChange();
                document.getElementById('inc-amount').value = amount; renderIncomeBalance();
            };
            try {
                openModal('modal-income');
                document.getElementById('inc-resident').value = 'u-maria'; updateIncomeConcepts();
                setConcept('Cuota de ' + name(newer), '350');
                const wrong = read();
                setConcept('Cuota de ' + name(older), '350');
                const right = read();
                setConcept('Cuota de ' + name(newer), '700');
                const both = read();
                return { older: name(older), newer: name(newer), wrong, right, both };
            } finally { Store.get = realGet; closeModal('modal-income'); }
        })()`);
        record('con una cuota anterior pendiente, un pago "del mes siguiente" no se registra sin elegir: el recuadro ambar dice a que se aplicaria y ofrece aplicarlo a ese mes', appliedOut.wrong.warnShown && appliedOut.wrong.warn.includes('El concepto dice «Cuota de ' + appliedOut.newer + '»') && appliedOut.wrong.warn.includes('Cuota de mantenimiento - ' + appliedOut.older) && appliedOut.wrong.warn.includes('Aplicar a ') && appliedOut.wrong.applied === 'Este pago se aplicará a: Cuota de mantenimiento - ' + appliedOut.older + ' Q350.00', JSON.stringify(appliedOut.wrong));
        record('si el concepto nombra el mes que cubre, o el pago alcanza para los dos, no hay aviso', !appliedOut.right.warnShown && appliedOut.right.warn === '' && /^Este pago se aplicará a: /.test(appliedOut.right.applied) && !appliedOut.both.warnShown && /\(x2\) Q700\.00$/.test(appliedOut.both.applied), JSON.stringify([appliedOut.right, appliedOut.both]));
        const detail = midnight.tx ? await oikos(`(async () => { openTxDetail(${JSON.stringify(midnight.tx.id)}); await new Promise((r) => setTimeout(r, 150)); const el = document.querySelector('.tx-applied'); if (!el) return null; const lines = [...el.querySelectorAll('p')].map((p) => [...p.children].map((c) => c.textContent.trim()).join(' ')); return lines.length ? 'Aplicado a: ' + lines.join(' · ') : el.textContent.trim(); })()`) : null;
        // (desde el 2026-12-13 la ventana del movimiento pone "Aplicado a" como titulo de la fila y una linea por cuota con su monto)
        record('el detalle del movimiento tambien dice a que se aplico', /^Aplicado a: .+ Q/.test(detail || '') && detail === midnight.appliedWant, JSON.stringify([detail, midnight.appliedWant]));
        await oikos(`(() => { document.querySelectorAll('.glass-overlay:not(.hidden-section)').forEach((m) => { if (m.id) closeModal(m.id); }); })()`);

        const unexpected = page.errors.filter((e) => !/permission|PERMISSION_DENIED|no se pudo guardar/i.test(e));
        record('sin errores de JavaScript en la pagina (salvo el rechazo esperado de las reglas)', unexpected.length === 0, JSON.stringify([...new Set(unexpected)].slice(0, 4)));
    } finally {
        await close();
        // Lo que dejo la prueba: los pagos de prueba se anulan como lo haria la oficina (nada se borra en produccion; aqui es el emulador)
        for (const id of created) { try { await txRef(id).delete(); } catch { /* no llego a existir */ } }
        for (const d of (await db.collection('_diag').where('page', '==', 'finanzas-no-guardado').get()).docs) await d.ref.delete();
        for (const d of (await condoRef.collection('finanzas_intentos').get()).docs) await d.ref.delete();
        await usersRef.doc(USER).delete();
        await db.doc(`codigos/${CODE}`).delete();
    }
}

try { await run(); } catch (error) { failures.push('la prueba se detuvo'); console.log(`  FALLA la prueba se detuvo: ${error.message}`); }
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
