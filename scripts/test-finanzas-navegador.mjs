// Prueba del Sistema Financiero en un navegador de verdad (Chrome sin ventana, contra los emuladores): OIKOS con sus
// formularios, la memoria compartida, la copia en IndexedDB, deshacer, la cuota del mes, cambios sin conexion, la
// copia de la version anterior y el borrado al cerrar sesion. Completa a test-finanzas-nube.mjs (que prueba la
// sincronizacion sin navegador) y a test-finanzas-datos.mjs.
// No corre con `npm test` porque necesita Chrome instalado:
//   cd scripts && npm run seed && npm run test:navegador     (con los emuladores levantados)
import { connect, parseArgs, emulatorTriggersRespond } from './admin.mjs';
import { FieldValue } from 'firebase-admin/firestore';
import { launch, sleep } from './chrome.mjs';

const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const CODE = 'VF100';
const db = connect('emulator');
const condoRef = db.doc(`condominios/${CONDO}`);
// SISDEL (2026-12-11): un pago personalizado (u otro concepto que no es la cuota ni un cargo) no se registra sin marcar a que se
// aplica (las cuentas no se cruzan): las pruebas de pagos marcan el mes mas antiguo, o todo lo que debe para un adelanto
const MARK_OLDEST = "(() => { const ch = incMonths.chips.find((c) => !c.cargo && c.ids && c.ids.length); if (ch) incMonthPick(ch.upTo); })();";
const MARK_ALL = "(() => { incMonths.chips.forEach((c) => { if (c.cargo) { if (incMonths.picked.indexOf(c.pick) < 0) incCargoPick(c.pick); } else if (c.ids && c.ids.length && !c.ids.every((id) => incMonths.months.indexOf(id) >= 0)) incMonthPick(c.upTo); }); })();";
// Desde el 2026-12-11 "Enviar por WhatsApp" del estado de cuenta sale por el WhatsApp oficial de garita.app: un puente de mentira
// dice que el canal es Meta con la plantilla estado_cuenta y anota lo que se le manda (no sale nada a internet)
const FAKE_WA_STATUS = `{ ok: true, connected: true, confirming: true, channel: 'meta', templates: { estado: { name: 'estado_cuenta', language: 'es', header: 'document', params: ['nombre', 'condominio', 'casa', 'fecha', 'saldo'], body: 'Hola {{1}}, la administración de {{2}} le envía el estado de cuenta de su propiedad {{3}} al {{4}}, en el archivo adjunto. Saldo pendiente: {{5}}.' } } }`;
const txRef = (id) => condoRef.collection('finanzas_movimientos').doc(String(id));

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
function equal(name, actual, expected) {
    record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
}
async function waitFor(name, fn, timeoutMs = 20000) {
    const until = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < until) {
        try { last = await fn(); if (last) { record(name, true); return last; } } catch (e) { last = e.message; }
        await sleep(250);
    }
    record(name, false, `-> no se cumplio en ${timeoutMs / 1000}s (${JSON.stringify(last)})`);
    return null;
}

const OPENED = `(() => {
    const frame = document.querySelector('#frameBox iframe');
    if (document.querySelector('#frameMessage button')) return 'error';
    return frame && !frame.classList.contains('pendiente') ? 'ok' : null;
})()`;
const IDLE = `(() => { const s = document.getElementById('syncPill').dataset.state; return s !== 'saving' && s !== 'loading' ? s : null; })()`;
// Lo que hay en la copia de este equipo (IndexedDB)
const COPY = `(async () => {
    const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n.startsWith('sisdel-finanzas-'));
    const out = { bases: names, registro: localStorage.getItem('sisdel_fin_bases'), viejas: Object.keys(localStorage).filter((k) => k.startsWith('oikos_multisys-')), respaldo: Object.keys(localStorage).filter((k) => k.startsWith('sisdel_fin_sin_subir_')).flatMap((k) => Object.keys(JSON.parse(localStorage.getItem(k)))) };
    if (!names.length) return out;
    const open = await new Promise((res, rej) => { const r = indexedDB.open(names[0]); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = (store) => new Promise((res, rej) => { const r = open.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    out.pendientes = (await all('pending')).map((p) => p.kind + ':' + p.id);
    out.enBloques = (await all('base')).reduce((n, c) => n + c.length, 0);
    out.sueltos = (await all('delta')).length;
    out.info = (await all('meta'))[0];
    open.close();
    return out;
})()`;

async function run() {
    if (!(await emulatorTriggersRespond(db, 10000))) throw new Error('los disparadores de functions no responden: reinicie los emuladores');
    // Cuota configurada, para poder cobrar la cuota del mes
    await condoRef.collection('finanzas_config').doc('oikos_settings').set({ currency: 'GTQ', lang: 'es', name: 'Villa Ferrer', fee: 500, chargeDay: 1, graceDays: 5, feeMode: 'manual', updated_at: new Date(Date.now() - 60000).toISOString() });
    // Cuota del mes es optIn desde el 2026-12-08 (ni el administrador la trae): el Master se la marca al administrador de prueba
    await condoRef.collection('usuarios').doc('u-fernando').set({ privilegios: { 'finanzas.cuotas_mes': true } }, { merge: true });

    const { newPage, close } = await launch(args.chrome);
    try {
        const page = await newPage({ stepTimeoutMs: 120000 });
        const inside = (code) => page.evaluate(`(async () => { const w = document.querySelector('#frameBox iframe').contentWindow; ${code} })()`);
        const oikos = (js) => inside(`return w.eval(${JSON.stringify(js)});`);
        // Un clic de VERDAD sobre un elemento de OIKOS (el raton del navegador, no click() por programa). Hace falta donde se comprueba
        // a donde va el cursor: OIKOS vive en un iframe y Chrome (desde la version 158) no deja que una pagina incrustada tome el foco
        // por su cuenta, sin un toque de la persona; con click() el boton hace lo suyo pero el cursor se queda fuera, y a quien hace
        // clic de verdad no le pasa. Devuelve false si en ese punto hay otra cosa encima (asi la prueba dice por que fallo).
        const clickOikos = async (id) => {
            const at = await oikos(`(() => {
                const el = document.getElementById(${JSON.stringify(id)});
                if (!el) return null;
                el.scrollIntoView({ block: 'center' });
                const r = el.getBoundingClientRect(), fr = window.frameElement.getBoundingClientRect();
                const x = r.left + r.width / 2, y = r.top + r.height / 2;
                const hit = document.elementFromPoint(x, y);
                return { x: fr.left + x, y: fr.top + y, hit: !!hit && (hit === el || el.contains(hit)) };
            })()`);
            if (!at || !at.hit) return false;
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
            await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
            await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
            return true;
        };
        const openFinance = async () => {
            await page.goto(`${BASE}/finanzas.html`);
            const state = await page.waitFor(OPENED, 'el Sistema Financiero', 60000);
            if (state === 'ok') await page.waitFor(IDLE, 'que termine de sincronizar', 30000);
            // Desde el 2026-12-09 el comprobante de un pago sale cuando la nube lo confirma (medio segundo despues). Estas
            // pruebas registran y cierran el comprobante en el mismo paso, sin esperar: se les deja el comprobante inmediato de
            // antes (sin el puente). La espera de la nube se prueba aparte, en test-pagos-seguros.mjs.
            await page.evaluate(`(() => { window.sisdelSaved = null; })()`);
            return state;
        };
        const idle = async () => { await sleep(500); return page.waitFor(IDLE, 'que termine de guardar', 30000); };

        console.log('\nAbrir');
        await page.login(BASE, CODE);
        equal('el Sistema Financiero abre', await openFinance(), 'ok');
        equal('OIKOS usa la memoria de la pagina, no localStorage', await oikos(`[!!sisdelMem(), Object.keys(localStorage).filter(k => k.startsWith('oikos_multisys-')).length]`), [true, 0]);
        let copy = await page.evaluate(COPY);
        equal('la copia del equipo existe y esta completa', [copy.bases, copy.registro, copy.info && copy.info.complete], [['sisdel-finanzas-' + CONDO], JSON.stringify([CONDO]), true]);
        const residents = await oikos(`Store.get('residents').map(r => r.id)`);
        record('trae a los vecinos de SISDEL como residentes', residents.includes('u-ana') && residents.includes('u-maria'), JSON.stringify(residents));

        console.log('\nRegistrar un pago con el formulario de OIKOS');
        const before = await oikos(`Store.get('residents').find(r => r.id === 'u-ana').balance`);
        await inside(`w.eval("navigate('accounting'); openModal('modal-income')");
            w.document.getElementById('inc-resident').value = 'u-ana'; w.eval('updateIncomeConcepts()');
            w.document.getElementById('inc-concept-type').value = 'fee'; w.document.getElementById('inc-amount').value = '500';
            w.document.getElementById('inc-receipt-num').value = 'TRF-0001';
            w.eval("handleTransactionSubmit({ preventDefault() {} }, 'income')");
            for (let i = 0; i < 400 && w.eval('incDocCloudBusy'); i++) await new Promise((r) => setTimeout(r, 25));`);
        const payment = await oikos(`(() => { const t = Store.get('transactions').filter(x => x.type === 'income' && x.docNum === 'TRF-0001').pop(); return t ? { id: t.id, amount: t.amount, resiId: t.resiId, receiptNum: t.receiptNum, updated_at: t.updated_at, created_at: t.created_at } : null; })()`);
        record('el pago queda en OIKOS con su numero de recibo y sus fechas', !!payment && payment.amount === 500 && payment.resiId === 'u-ana' && /^[A-Z]{2}\d{4,}$/.test(payment.receiptNum) && !!payment.updated_at && !!payment.created_at, JSON.stringify(payment));
        equal('el saldo del residente sube en ese monto', await oikos(`Store.get('residents').find(r => r.id === 'u-ana').balance`), before + 500);
        equal('se guarda en la nube', await idle(), 'ok');
        const cloud = (await txRef(payment.id).get()).data();
        equal('con los mismos datos', [cloud.amount, cloud.resiId, cloud.receiptNum, cloud.docNum, cloud.updated_at], [500, 'u-ana', payment.receiptNum, 'TRF-0001', payment.updated_at]);
        await waitFor('el servidor le pone su sello', async () => !!(await txRef(payment.id).get()).get('server_at'));
        copy = await page.evaluate(COPY);
        equal('y no queda nada pendiente en el equipo', copy.pendientes, []);
        // Contabilidad muestra solo los ultimos 8 movimientos de dinero (2026-12-04): el pago recien registrado va primero y abre su detalle
        const lastMoves = await oikos(`(() => {
            navigate('accounting');
            const rows = [...document.querySelectorAll('#acc-last-list .acc-last-row')];
            const cash = Store.get('transactions').filter(isCashTx);
            const first = rows[0];
            const out = { count: rows.length, expected: Math.min(8, cash.length), firstId: first && first.dataset.id, firstText: first ? first.innerText.replace(/\\s+/g, ' ').trim() : '',
                onlyCash: rows.every((row) => cash.some((t) => String(t.id) === row.dataset.id)), button: document.querySelector('#acc-moves-note button[onclick="openMovementsReport()"]').innerText.trim() };
            const dates = rows.map((row) => new Date(cash.find((t) => String(t.id) === row.dataset.id).date) - 0);
            out.sorted = dates.every((d, i) => !i || dates[i - 1] >= d);
            first.click();
            const modal = document.getElementById('modal-tx-detail');
            out.detail = !!modal && !modal.classList.contains('hidden-section');
            if (out.detail) closeModal('modal-tx-detail');
            return out;
        })()`);
        equal('Contabilidad muestra los ultimos movimientos (8 como mucho), solo pagos y gastos, del mas reciente al mas antiguo', [lastMoves.count === lastMoves.expected, lastMoves.count <= 8, lastMoves.onlyCash, lastMoves.sorted], [true, true, true, true]);
        equal('el pago recien registrado va primero, con el residente y el monto', [lastMoves.firstId, /Ana/.test(lastMoves.firstText), /500\.00/.test(lastMoves.firstText)], [payment.id, true, true]);
        equal('la fila abre el detalle del movimiento y el boton dice "Ver todos los movimientos"', [lastMoves.detail, lastMoves.button], [true, 'Ver todos los movimientos']);
        // La lista completa esta en Reportes > Estado de cuenta general, con su boton de detalle
        equal('el Estado de cuenta general (Reportes) lo muestra y abre su detalle', await oikos(`(() => { navigate('accounting'); const noList = !document.getElementById('accounting-table-body'); openMovementsReport(); const btn = [...document.querySelectorAll('#view-reports button[onclick^="openTxDetail("]')].find((b) => b.getAttribute('onclick').includes(${JSON.stringify(payment.id)})); return [noList, currentView, !!btn]; })()`), [true, 'reports', true]);
        equal('y dice el lote o casa del residente de cada pago', await oikos(`(() => { const d = currentReportData; const row = d.rows.find((r) => String(r[2]).includes(${JSON.stringify(payment.id)})); const unit = (Store.get('residents') || []).find((r) => r.id === (Store.get('transactions') || []).find((t) => t.id === ${JSON.stringify(payment.id)}).resiId).unit; return [d.headers[3], !!unit && stripCellHtml(row[3]) === String(unit), d.numericCols.join(',')]; })()`), ['Lote / Casa', true, '5,6,7']);
        // El detalle del movimiento dice de que residente es (pedido del usuario el 2026-12-08: "no dice el nombre registrado de ese lote")
        equal('el detalle de un pago dice el lote o casa y el nombre del residente; el de un gasto no', await oikos(`(() => {
            const tx = Store.get('transactions').find((t) => t.id === ${JSON.stringify(payment.id)});
            const r = Store.get('residents').find((x) => x.id === tx.resiId);
            openTxDetail(tx.id);
            const el = document.querySelector('#tx-detail-body .tx-resident');
            const text = el ? el.textContent.replace(/\\s+/g, ' ') : '';
            const exp = Store.get('transactions').find((t) => t.type === 'expense');
            let expHas = null;
            if (exp) { openTxDetail(exp.id); expHas = !!document.querySelector('#tx-detail-body .tx-resident'); }
            closeModal('modal-tx-detail');
            return [text.includes(r.unit) && text.includes(r.name), expHas === null ? false : expHas];
        })()`), [true, false]);

        console.log('\nAnular, deshacer y rehacer');
        await oikos(`deleteTransaction(${JSON.stringify(payment.id)}, { reason: 'prueba' })`);
        equal('anulado en OIKOS (no borrado)', await oikos(`(() => { const t = Store.getRaw('transactions').find(x => x.id === ${JSON.stringify(payment.id)}); return [t.deleted, Store.get('transactions').some(x => x.id === t.id)]; })()`), [true, false]);
        await idle();
        equal('anulado en la nube, con su motivo', await (async () => { const d = (await txRef(payment.id).get()).data(); return [d.deleted, d.deleted_reason, d.amount]; })(), [true, 'prueba', 500]);
        equal('deshacer lo devuelve', await oikos(`(() => { History.undo(); return Store.get('transactions').some(x => x.id === ${JSON.stringify(payment.id)}); })()`), true);
        await idle();
        equal('y en la nube deja de estar anulado, con el rastro de la anulacion', await (async () => { const d = (await txRef(payment.id).get()).data(); return [d.deleted, d.deleted_reason, typeof d.restored_at]; })(), [false, 'prueba', 'string']);
        equal('rehacer lo anula otra vez', await oikos(`(() => { History.redo(); return Store.get('transactions').some(x => x.id === ${JSON.stringify(payment.id)}); })()`), false);
        await idle();
        equal('y la nube lo refleja, con el motivo original', await (async () => { const d = (await txRef(payment.id).get()).data(); return [d.deleted, d.deleted_reason]; })(), [true, 'prueba']);
        equal('las fotos para deshacer no copian la lista (son la lista guardada)', await oikos(`(() => { History.push(); return History.stack[History.stack.length - 1].transactions === window.parent.sisdelFinanzasStore.read('transactions'); })()`), true);

        console.log('\nCuota del mes');
        const active = await oikos(`(() => { navigate('residents'); openFeeRun(); return feeRunTargets().pending.length; })()`);
        const txBefore = await oikos(`Store.getRaw('transactions').length`);
        await oikos(`applyFeeRun()`);
        // Cobro manual: aplicar la cuota del mes pide la clave de quien la aplica (la verifica el servidor: confirmOwnCode)
        equal('en cobro manual pide la clave y todavia no crea nada', [await oikos(`!document.getElementById('modal-fee-confirm').classList.contains('hidden-section')`), (await oikos(`Store.getRaw('transactions').length`)) - txBefore], [true, 0]);
        await oikos(`(() => { document.getElementById('fc-code').value = 'CLAVE-MALA'; submitFeeConfirm(); })()`);
        await waitFor('una clave incorrecta se rechaza con aviso', async () => oikos(`document.getElementById('fc-error').classList.contains('hidden') ? '' : document.getElementById('fc-error').textContent`));
        equal('y no se aplica ninguna cuota ni se cierra la ventana', [(await oikos(`Store.getRaw('transactions').length`)) - txBefore, await oikos(`!document.getElementById('modal-fee-confirm').classList.contains('hidden-section')`)], [0, true]);
        await oikos(`(() => { document.getElementById('fc-code').value = ${JSON.stringify(CODE)}; submitFeeConfirm(); })()`);
        await waitFor('con la clave propia se aplica la cuota', async () => (await oikos(`Store.getRaw('transactions').length`)) - txBefore === active);
        equal('crea una cuota por residente activo', (await oikos(`Store.getRaw('transactions').length`)) - txBefore, active);
        equal('se guardan en la nube', await idle(), 'ok');
        const period = await oikos(`currentFeePeriod()`);
        const fee = (await txRef(`fee_u-ana_${period}`).get()).data();
        equal('con el id de siempre y su periodo', [fee && fee.kind, fee && fee.period, fee && fee.amount, fee && fee.manual], ['fee', period, 500, true]);
        equal('repetirla no duplica nada', await oikos(`(() => { openFeeRun(); return feeRunTargets().pending.length; })()`), 0);
        await oikos(`closeModal('modal-fee-run')`);

        console.log('\nEstado de cuenta: lo que debe el residente');
        // Un vecino con 227 cuotas sin pagar desde 2008 (como C070 de La Perla) y su mora (un cargo el dia 6 de cada mes): la pantalla, la impresion,
        // el PDF, el Excel y WhatsApp dicen lo mismo y las tres cifras suman. El estado de mora se arma con el modulo de verdad
        // (a un dia fijo) y se le entrega a la pantalla; lo demas es el codigo de OIKOS tal cual.
        const feesCount = await oikos(`(() => {
            const txs = [];
            for (let y = 2008; y <= 2026; y++) for (let m = 1; m <= 12; m++) { if (y === 2026 && m > 11) break; const p = y + '-' + String(m).padStart(2, '0'); txs.push({ id: 'fee_x_' + p, type: 'charge', kind: 'fee', period: p, amount: 300, resiId: 'u-ana', date: p + '-05T18:00:00.000Z' }); }
            const state = SisdelMora.stateOf('u-ana', txs, { fee: 300, moraRules: [{ from: '2000-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] }, '2026-11-16');
            const ledger = -300 * txs.length;
            window.__real = { ecMora, sisdelMoraRuleText, open: window.open, jsPdfSave: window.jspdf && window.jspdf.jsPDF.API.save };
            ecMora = () => Object.assign({}, state, { total: Math.round((ledger - state.moraDaily) * 100) / 100 });
            sisdelMoraRuleText = () => '3 % al mes de lo que falta de cada cuota vencida, cargado el día 6 de cada mes';
            openEstadoCuenta('u-ana');
            return txs.length;
        })()`);
        const money = (text) => Number(String(text).replace(/[^0-9.-]/g, ''));
        const cents = (n) => Math.round(n * 100) / 100;
        const [pending, overdue, upcoming, mora, due] = (await oikos(`['ec-pending', 'ec-overdue', 'ec-upcoming', 'ec-mora', 'ec-total-due'].map(id => document.getElementById(id).textContent)`)).map(money);
        equal('pantalla: cuotas y cargos pendientes + mora = total que debe', cents(pending + mora), due);
        equal('pantalla: lo pendiente es lo cargado (227 cuotas de Q300) y lo vencido + lo que no vence es lo pendiente', [feesCount, pending, cents(overdue + upcoming), upcoming], [227, 227 * 300, pending, 300]);
        equal('pantalla: la caja se ve y el saldo simple avisa que no incluye la mora', await oikos(`[!document.getElementById('ec-mora-box').classList.contains('hidden'), document.getElementById('ec-balance-label').textContent]`), [true, 'Saldo sin mora']);
        const listed = await oikos(`[...document.querySelectorAll('#ec-pending-body tr')].map(tr => tr.children[0].textContent)`);
        equal('pantalla: la tabla lista las 227 cuotas, de la mas antigua a la mas nueva', [listed.length, listed[0], listed[226]], [227, 'Ene 2008', 'Nov 2026']);
        const foot = (await oikos(`[...document.querySelectorAll('#ec-pending-foot td')].map(td => td.textContent)`)).map(money);
        equal('pantalla: el total de la tabla es el total que debe (pendiente, mora y total)', [foot[1], foot[3], foot[4]], [pending, mora, due]);
        equal('pantalla: las filas que aun no vencen se distinguen', await oikos(`[...document.querySelectorAll('#ec-pending-body tr')].pop().children[2].textContent.includes('aún no vence')`), true);

        // Lo de siempre (con el libro de movimientos) es la vista "Con movimientos"; al abrir se ve "Cuotas pendientes"
        equal('abre en la vista Cuotas pendientes', await oikos(`[ecView, document.getElementById('ec-pane-pending').classList.contains('hidden'), document.getElementById('ec-pane-movs').classList.contains('hidden')]`), ['pending', false, true]);
        await oikos(`ecSetView('movs')`);
        const printed = await oikos(`(() => { let html = ''; window.open = () => ({ document: { write(h) { html = h; }, close() {} }, print() {} }); printEstadoCuenta(); return html; })()`);
        record('impresion: trae primero el total que debe, la tabla de cuotas pendientes y su total', /= Total que debe/.test(printed) && printed.includes('Cuotas pendientes y su mora') && printed.includes(`Q${due.toLocaleString('en-US', { minimumFractionDigits: 2 })}`) && (printed.match(/<tbody>/g) || []).length === 2, printed.slice(0, 80));
        equal('impresion: una fila por cuota pendiente mas las del periodo', (printed.match(/<tr/g) || []).length >= 227 + 1, true);
        equal('impresion: ningun monto ni saldo puede partirse en dos lineas (todos con nowrap)', (printed.match(/<td style="[^"]*text-align:right[^"]*"/g) || []).filter((cell) => !cell.includes('white-space:nowrap')).length, 0);

        const waUrl = await oikos(`(() => { let url = ''; window.open = (u) => { url = u; return null; }; shareEstadoCuentaMine(); return url; })()`);
        const waText = decodeURIComponent(String(waUrl).split('text=')[1] || '');
        record('WhatsApp desde su WhatsApp (el respaldo): el total que debe, la mora, el conteo de cuotas y los pendientes', /TOTAL QUE DEBE: \*Q[\d,.]+\*/.test(waText) && /Mora a hoy: \*Q[\d,.]+\*/.test(waText) && /Cuotas pendientes: \*227 \(desde Ene 2008\)\*/.test(waText) && waText.length <= 3400, waText.slice(0, 200));

        const model = await oikos(`ecReportModel(false)`);
        const lastRow = model.tables[0].rows[model.tables[0].rows.length - 1];
        equal('Excel: la primera hoja son las cuotas pendientes y su ultima fila es el total, con numeros', [model.tables[0].title, model.tables[0].rows.length, lastRow[0], lastRow[1], lastRow[3], lastRow[4]], ['Cuotas pendientes y su mora', 228, 'TOTAL', pending, mora, due]);
        equal('Excel: las cifras de arriba son las mismas y van primero', model.kpis.slice(0, 5).map((k) => k.label).concat([model.kpis.find((k) => k.label === 'TOTAL QUE DEBE').value]), ['Cuotas y cargos pendientes', 'De ellas, vencidas', 'De ellas, por vencer', 'Mora a hoy', 'TOTAL QUE DEBE', due]);

        const pdf = await oikos(`(() => { const api = window.jspdf.jsPDF.API; let out = { pages: 0, name: '' }; api.save = function (n) { out = { pages: this.getNumberOfPages(), name: n }; return this; }; downloadEstadoCuentaPDF(); return out; })()`);
        record('PDF: se genera sin errores, con varias paginas por las 227 cuotas', pdf.pages >= 4 && /^Estado_Cuenta_/.test(pdf.name), JSON.stringify(pdf));

        console.log('\nEstado de cuenta: solo las cuotas pendientes, la mora si aplica y el total');
        await oikos(`ecSetView('pending')`);
        // Siempre en el tema claro (pedido del usuario el 2026-12-04), aunque OIKOS este en oscuro; el resto de OIKOS sigue oscuro
        const ecLight = await oikos(`(() => {
            const bg = (el) => el ? getComputedStyle(el).backgroundColor : null;
            const card = document.querySelector('#modal-estado-cuenta > div');
            const input = document.querySelector('#modal-estado-cuenta input[type="date"]');
            return { dark: document.documentElement.classList.contains('dark'), card: bg(card), title: getComputedStyle(document.querySelector('#modal-estado-cuenta h3')).color, input: bg(input), income: bg(document.querySelector('#modal-income > div')), incomeInput: bg(document.getElementById('inc-amount')), expense: bg(document.querySelector('#modal-expense > div')) };
        })()`);
        // El Ingreso tambien va siempre en claro desde el 2026-12-16 (pedido del usuario); el Gasto sigue el tema de OIKOS
        record('el Estado de cuenta y el Ingreso se ven en el tema claro (fondo blanco, letra oscura, campos blancos) con OIKOS en oscuro, y las demas ventanas (el Gasto) siguen oscuras', ecLight.dark && ecLight.card === 'rgb(255, 255, 255)' && ecLight.title === 'rgb(15, 23, 42)' && (!ecLight.input || ecLight.input === 'rgb(255, 255, 255)') && ecLight.income === 'rgb(255, 255, 255)' && ecLight.incomeInput === 'rgb(255, 255, 255)' && ecLight.expense === 'rgb(30, 41, 59)', JSON.stringify(ecLight));
        const dueScreen = await oikos(`(() => ({
            capital: document.getElementById('ec-due-capital').textContent, mora: document.getElementById('ec-due-mora').textContent, total: document.getElementById('ec-due-total').textContent,
            label: document.getElementById('ec-due-total-label').textContent, moraShown: !document.getElementById('ec-due-mora-card').classList.contains('hidden'),
            head: [...document.querySelectorAll('#ec-due-head th')].map(th => th.textContent), rows: [...document.querySelectorAll('#ec-due-body tr')].map(tr => tr.children[0].textContent),
            foot: [...document.querySelectorAll('#ec-due-foot td')].map(td => td.textContent), clickable: !!document.querySelector('#ec-due-body tr[data-tx][onclick="openTxDetail(this.dataset.tx)"]'),
            ledgerHidden: document.getElementById('ec-pane-movs').classList.contains('hidden') }))()`);
        equal('con mora: las cifras son las de siempre (pendiente + mora = total)', [money(dueScreen.capital), money(dueScreen.mora), money(dueScreen.total), dueScreen.label, dueScreen.moraShown], [pending, mora, due, '= Total que debe', true]);
        equal('con mora: la tabla trae Cuota, Pendiente, Mora y Total (sin Vence) y una fila por cuota que dice el mes que debe', [dueScreen.head, dueScreen.rows.length, dueScreen.rows[0], dueScreen.rows[226]], [['Cuota', 'Pendiente', 'Mora', 'Total'], 227, 'Pendiente de pago enero 2008', 'Pendiente de pago noviembre 2026']);
        equal('con mora: el total de la tabla es el total que debe y no se ve el libro de movimientos', [dueScreen.foot[0], money(dueScreen.foot[1]), money(dueScreen.foot[2]), money(dueScreen.foot[3]), dueScreen.ledgerHidden, dueScreen.clickable], ['Total (227 cuotas por pagar)', pending, mora, due, true, true]);
        // El detalle de cada cuota ("Pendiente de pago diciembre 2026") un 30 % mas grande que la tabla y en negrita (2026-12-13)
        const dueLabel = await oikos(`(() => { const sp = document.querySelector('#ec-due-body tr td .ec-due-label'); const td = sp && sp.closest('td'); const table = document.querySelector('#ec-due-wrap table'); return sp ? { size: parseFloat(getComputedStyle(sp).fontSize), table: parseFloat(getComputedStyle(table).fontSize), weight: getComputedStyle(sp).fontWeight, text: sp.textContent, foot: parseFloat(getComputedStyle(document.querySelector('#ec-due-foot td')).fontSize) } : null; })()`);
        record('el detalle de cada cuota va un 30 % mas grande que la tabla y en negrita', !!dueLabel && Math.abs(dueLabel.size - dueLabel.table * 1.3) < 0.3 && Number(dueLabel.weight) >= 700 && /^Pendiente de pago /.test(dueLabel.text), JSON.stringify(dueLabel));
        const duePrinted = await oikos(`(() => { let html = ''; window.open = () => ({ document: { write(h) { html = h; }, close() {} }, print() {} }); printEstadoCuenta(); return html; })()`);
        record('impresion: solo las cuotas pendientes con su mora y el total (sin pagos, cargos ni movimientos), con el mes que debe y sin Vence', duePrinted.includes('Pendiente de pago enero 2008') && !/>Vence</.test(duePrinted) && duePrinted.includes('Cuotas pendientes de pago al') && /TOTAL A PAGAR/.test(duePrinted) && !/Movimientos del per/.test(duePrinted) && !/>PAGOS</.test(duePrinted) && !/Saldo anterior/.test(duePrinted) && (duePrinted.match(/<tbody>/g) || []).length === 1 && (duePrinted.match(/<tr/g) || []).length === 227 + 2, duePrinted.slice(0, 120));
        equal('impresion: ningun monto puede partirse en dos lineas', (duePrinted.match(/<td style="[^"]*text-align:right[^"]*"/g) || []).filter((cell) => !cell.includes('white-space:nowrap')).length, 0);
        record('impresion con el diseno elegido (azul, con talon de pago): recuadro ESTADO DE CUENTA con referencia y pagar antes de, residente, resumen, estado de cada mes y el talon con el total', ['ESTADO DE CUENTA', 'Referencia', 'Pagar antes de', 'DATOS DEL RESIDENTE', 'RESUMEN DE SU CUENTA', 'Mes pendiente', '>Vencida<', 'TALÓN DE PAGO', 'No. de boleta'].every((t) => duePrinted.includes(t)) && duePrinted.includes('#1E4E8C') && (duePrinted.match(new RegExp(String(dueScreen.total).replace(/[$.]/g, '\\$&'), 'g')) || []).length >= 2, duePrinted.slice(0, 200));
        const dueWa = decodeURIComponent(String(await oikos(`(() => { let url = ''; window.open = (u) => { url = u; return null; }; shareEstadoCuentaMine(); return url; })()`)).split('text=')[1] || '');
        record('WhatsApp: el total que debe, la mora y las cuotas juntas por ano en a lo mas 12 lineas (sin movimientos)', /TOTAL QUE DEBE: \*Q[\d,.]+\*/.test(dueWa) && /Mora a hoy: \*Q[\d,.]+\*/.test(dueWa) && /Cuotas pendientes por año/.test(dueWa) && /Cuotas de 2008 a 2016 \(108\)/.test(dueWa) && !/movimientos/i.test(dueWa) && !/fila\(s\) más/.test(dueWa) && dueWa.length <= 3400, dueWa.slice(0, 300));
        const waOfficial = await oikos(`(async () => {
            const realWa = window.parent.sisdelWhatsApp, realConfirm = window.confirm, realConn = remConn, realOpen = window.open;
            const calls = [], asked = [], opened = [];
            window.parent.sisdelWhatsApp = Object.assign({}, realWa, { status: async () => (${FAKE_WA_STATUS}), one: async (p) => { calls.push(p); return { ok: true, sent: true, delivery: null }; } });
            window.confirm = (m) => { asked.push(String(m)); return true; };
            window.open = (u) => { opened.push(String(u)); return null; };
            remConn = null;
            try {
                await shareEstadoCuentaWhatsApp();
                ecSetView('movs'); await shareEstadoCuentaWhatsApp(); ecSetView('pending');
                // Si el servidor no puede enviarlo, se ofrece abrir su WhatsApp con el resumen (lo de antes)
                window.parent.sisdelWhatsApp.one = async () => ({ ok: false, error: 'Su usuario no tiene el privilegio de mensajes.' });
                await shareEstadoCuentaWhatsApp();
            } finally { window.parent.sisdelWhatsApp = realWa; window.confirm = realConfirm; remConn = realConn; window.open = realOpen; }
            const head = (c) => (c && c.pdf ? String(c.pdf).slice(0, 7) : '');
            return { n: calls.length, asked0: asked[0] || '', asked3: asked[3] || '', opened: opened.map((u) => u.slice(0, 40)), c0: calls[0] && { residentId: calls[0].residentId, mode: calls[0].mode, nombre: calls[0].vars && calls[0].vars.nombre, saldo: calls[0].vars && calls[0].vars.saldo, head: head(calls[0]), fileName: calls[0].fileName, text: calls[0].text }, c1: calls[1] && { head: head(calls[1]), other: calls[1].pdf !== calls[0].pdf } };
        })()`);
        record('Enviar por WhatsApp manda el PDF por el WhatsApp oficial de garita.app (plantilla estado_cuenta), y antes pregunta con el telefono y el mensaje', waOfficial.n === 2 && !!waOfficial.c0 && waOfficial.c0.residentId === 'u-ana' && waOfficial.c0.mode === 'estado' && waOfficial.c0.head === 'JVBERi0' && /^Estado de cuenta /.test(waOfficial.c0.fileName) && /Ana/.test(waOfficial.c0.nombre || '') && /^Q[\d,.]+$/.test(waOfficial.c0.saldo || '') && /por el WhatsApp oficial de garita\.app/.test(waOfficial.asked0) && /\*\*\*\*5678/.test(waOfficial.asked0) && /\(cuotas pendientes\)/.test(waOfficial.asked0) && /Saldo pendiente: Q/.test(waOfficial.c0.text) && waOfficial.opened.length === 1, JSON.stringify(waOfficial).slice(0, 700));
        record('la vista Con movimientos manda su propio PDF', !!waOfficial.c1 && waOfficial.c1.head === 'JVBERi0' && waOfficial.c1.other, JSON.stringify(waOfficial.c1));
        record('si el servidor no puede enviarlo, lo dice y ofrece abrir su WhatsApp con el resumen en texto', /No se envió por el WhatsApp oficial de garita\.app: Su usuario no tiene el privilegio/.test(waOfficial.asked3) && waOfficial.opened.length === 1 && /wa\.me/.test(waOfficial.opened[0]), JSON.stringify([waOfficial.asked3.slice(0, 160), waOfficial.opened]));
        const dueModel = await oikos(`ecDueModel(false)`);
        const dueLast = dueModel.tables[0].rows[dueModel.tables[0].rows.length - 1];
        equal('Excel: una sola hoja con las cuotas pendientes (sin Vence) y su total, con numeros', [dueModel.tables.length, dueModel.tables[0].title, dueModel.tables[0].headers, dueModel.tables[0].rows.length, dueModel.tables[0].rows[0][0], dueLast[0], dueLast[1], dueLast[2], dueLast[3]], [1, 'Cuotas pendientes de pago', ['Cuota', 'Pendiente', 'Mora', 'Total'], 228, 'Pendiente de pago enero 2008', 'TOTAL (227 cuotas por pagar)', pending, mora, due]);
        const duePdf = await oikos(`(() => { const api = window.jspdf.jsPDF.API; let out = { pages: 0, name: '' }; api.save = function (n) { out = { pages: this.getNumberOfPages(), name: n }; return this; }; downloadEstadoCuentaPDF(); return out; })()`);
        record('PDF: se genera sin errores, con las 227 cuotas', duePdf.pages >= 4 && /^Estado_Cuenta_/.test(duePdf.name), JSON.stringify(duePdf));
        // Un pago que cubre la cuota pero no la mora (primero la cuota, como en La Perla): esa cuota ya vencio y solo debe la mora
        const moraOnly = await oikos(`(() => {
            const txs = ['2026-01', '2026-02', '2026-03'].map(p => ({ id: 'fee_y_' + p, type: 'charge', kind: 'fee', period: p, amount: 300, resiId: 'u-ana', date: p + '-05T18:00:00.000Z' }));
            txs.push({ id: 'pay_y', type: 'income', amount: 600, resiId: 'u-ana', date: '2026-11-10T18:00:00.000Z' });
            const state = SisdelMora.stateOf('u-ana', txs, { fee: 300, moraRules: [{ from: '2000-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] }, '2026-11-16');
            ecMora = () => Object.assign({}, state, { total: Math.round((-300 - state.moraDaily) * 100) / 100 });
            renderEstadoCuenta();
            const rows = [...document.querySelectorAll('#ec-due-body tr')].map(tr => [...tr.children].map(td => td.textContent.trim()));
            return { foot: document.querySelectorAll('#ec-due-foot td')[0].textContent, rows };
        })()`);
        equal('una cuota pagada a la que solo le queda la mora dice eso y no cuenta como cuota por pagar', [moraOnly.foot, moraOnly.rows.length, moraOnly.rows[0][0], moraOnly.rows[0][1], moraOnly.rows[2][0]],
            ['Total (1 cuota por pagar · 2 solo con mora)', 3, 'Pendiente de pago enero 2026cuota pagada: solo debe la mora', 'Q0.00', 'Pendiente de pago marzo 2026']);
        // Devuelve todo como estaba
        await oikos(`(() => { ecMora = __real.ecMora; sisdelMoraRuleText = __real.sisdelMoraRuleText; window.open = __real.open; if (__real.jsPdfSave) window.jspdf.jsPDF.API.save = __real.jsPdfSave; closeModal('modal-estado-cuenta'); })()`);

        // Sin regla de mora (como Delco II): antes solo se veia el libro; ahora las cuotas que faltan, sin columna de mora
        const plainDue = await oikos(`(() => {
            openEstadoCuenta('u-ana');
            const r = Store.get('residents').find(x => x.id === 'u-ana');
            const rows = [...document.querySelectorAll('#ec-due-body tr')];
            return { noRule: !SisdelMora.enabled(Store.get('settings')), owed: sisdelOwedOf(r).total, total: document.getElementById('ec-due-total').textContent,
                moraShown: !document.getElementById('ec-due-mora-card').classList.contains('hidden'), head: [...document.querySelectorAll('#ec-due-head th')].map(th => th.textContent),
                lastInPlazo: rows.length ? rows[rows.length - 1].className.includes('bg-amber-50') : false, sum: Math.round(rows.reduce((s, tr) => s + Number(tr.children[1].textContent.replace(/[^0-9.-]/g, '')), 0) * 100) / 100,
                period: ecMonthOwedLabel(currentFeePeriod()), labels: rows.map(tr => tr.children[0].textContent) };
        })()`);
        equal('sin regla de mora: el total es lo que debe en Residentes y la tabla no trae mora', [plainDue.noRule, money(plainDue.total), plainDue.sum, plainDue.moraShown, plainDue.head], [true, plainDue.owed, plainDue.owed, false, ['Cuota', 'Pendiente']]);
        record('sin regla de mora: la cuota del mes sale "Pendiente de pago ..." y aun en su plazo (fondo ambar: vence el dia 5 del mes siguiente)', plainDue.labels.includes(plainDue.period) && plainDue.lastInPlazo, JSON.stringify(plainDue));
        await oikos(`closeModal('modal-estado-cuenta')`);

        console.log('\nRecordatorios: elegir a quienes se envia (por ejemplo 20 para una prueba)');
        // WhatsApp de mentira (no sale nada): se ve a quien le tocaria. A los residentes de prueba se les pone un telefono solo en pantalla.
        await page.evaluate(`(() => { window.__sent = []; window.__realWa = window.sisdelWhatsApp; window.sisdelWhatsApp = { start: async (d) => { window.__sent.push(d); return { ok: true, pending: d.items.length, estimatedMinutes: 1, skipped: 0 }; }, test: async () => ({ ok: true, sent: true }), control: async () => ({ ok: true }), one: async () => ({ ok: true, sent: true }), status: async () => window.__conn, reconcile: async (d) => { window.__calls.push(['reconcile', d]); return { ok: true, entregado: 3, rechazado: 7 }; }, resend: async (d) => { window.__calls.push(['resend', d]); return { ok: true, pending: 7, estimatedMinutes: 1 }; }, recipients: async (d) => { window.__calls.push(['recipients', d]); return { ok: true, items: window.__rec || [] }; }, watch: () => () => {} }; window.__calls = []; window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 } }; })()`);
        await oikos(`(() => {
            window.__origGet = Store.get; window.__realConfirm = window.confirm;
            // El condominio de prueba trae solo 2 vecinos: se agregan 6 de mentira (solo en pantalla) para poder elegir unos y dejar otros
            const names = ['Beatriz Lopez', 'Carlos Mejia', 'Diana Ortiz', 'Esteban Perez', 'Flor Quezada', 'Gabriel Rojas'];
            Store.get = function (k) {
                const v = window.__origGet.apply(Store, arguments);
                if (k !== 'residents') return v;
                const fakes = names.map((n, i) => Object.assign({}, v[0], { id: 'fake-' + i, name: n, unit: 'F-' + (i + 1), status: 'active', deleted: false, fase: i < 3 ? '2' : i < 5 ? '3' : '', waterUnits: i % 2 === 0 ? 1 : 0 }));
                return v.concat(fakes).map((r, i) => Object.assign({}, r, { contact: '5500' + String(1000 + i) }));
            };
            window.confirm = () => true;
            openReminders(); setReminderMode('varios');
            document.getElementById('rem-msg-general').value = 'Aviso de prueba para {nombre}';
        })()`);
        const rows = () => oikos(`[...document.querySelectorAll('#reminders-list .rem-pick')].length`);
        const shown = await oikos(`remShownList.length`);
        equal('con "Todos los residentes" no hay casillas: se envia a la lista que se ve', await rows(), 0);
        await oikos(`renderRemindersList('seleccion')`);
        record('en "Por seleccion" cada residente con telefono tiene su casilla', shown >= 3 && (await rows()) === shown, `lista ${shown}, casillas ${await rows()}`);
        equal('en Por seleccion sin marcar a nadie: el boton esta apagado y la barra dice que marque', await oikos(`[document.getElementById('rem-send-all-label').textContent, document.getElementById('rem-send-all').disabled, document.getElementById('rem-pick-count').textContent, document.getElementById('rem-clear-picks').classList.contains('hidden')]`), ['Enviar a los seleccionados', true, 'Marque a quienes recibirán el mensaje', true]);
        const chosen = await oikos(`(() => { const boxes = [...document.querySelectorAll('#reminders-list .rem-pick')]; boxes[0].click(); boxes[2].click(); return [boxes[0].dataset.id, boxes[2].dataset.id]; })()`);
        equal('con dos casillas el boton dice a los seleccionados y aparece Quitar seleccion', await oikos(`[document.getElementById('rem-send-all-label').textContent, document.getElementById('rem-pick-count').textContent, document.getElementById('rem-clear-picks').classList.contains('hidden'), document.querySelectorAll('#reminders-list .rem-row.ring-2').length]`), ['Enviar a los seleccionados (2)', '2 seleccionado(s)', false, 2]);
        // El buscador esta inmediatamente arriba de la lista, despues del editor del mensaje (pedido del usuario, 2026-11-17)
        equal('el buscador queda justo arriba de la lista de residentes, despues del editor del mensaje y del envio a todos', await oikos(`(() => { const d = (id) => document.getElementById(id); const after = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); const search = d('rem-search'); const box = search.parentElement; return [after(d('rem-bulk'), search), after(d('rem-msg-box'), search), box.nextElementSibling === d('rem-count'), d('rem-count').nextElementSibling === d('reminders-list'), search.getBoundingClientRect().top < d('reminders-list').getBoundingClientRect().top]; })()`), [true, true, true, true, true]);
        // Buscar y seguir eligiendo: lo elegido no se pierde al escribir en el buscador
        const lastName = await oikos(`String(remShownList[remShownList.length - 1].name || '').slice(0, 3)`);
        await oikos(`(() => { const s = document.getElementById('rem-search'); s.value = ${JSON.stringify(lastName)}; s.dispatchEvent(new Event('input')); })()`);
        equal('al buscar, la seleccion se conserva', await oikos(`[remSelected.size, document.getElementById('rem-send-all-label').textContent]`), [2, 'Enviar a los seleccionados (2)']);
        await oikos(`(() => { const s = document.getElementById('rem-search'); s.value = ''; s.dispatchEvent(new Event('input')); })()`);
        equal('al borrar la busqueda siguen marcados los mismos dos', await oikos(`[...document.querySelectorAll('#reminders-list .rem-pick:checked')].map(b => b.dataset.id)`), chosen);
        await oikos(`(() => { const c = document.getElementById('rem-only-selected'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
        equal('Ver solo los seleccionados deja unicamente esos dos', await oikos(`[...document.querySelectorAll('#reminders-list .rem-pick')].map(b => b.dataset.id).sort()`), [...chosen].sort());
        await oikos(`(() => { const c = document.getElementById('rem-only-selected'); c.checked = false; c.dispatchEvent(new Event('change')); })()`);
        await oikos(`sendRemindersToAll()`);
        const sent = await page.evaluate(`window.__sent`);
        equal('Enviar manda SOLO a los dos elegidos, con su id y su texto y nada mas (el telefono lo pone el servidor)', [sent.length, sent[0] && sent[0].items.map((i) => i.residentId).sort(), sent[0] && [...new Set(sent[0].items.flatMap((i) => Object.keys(i)))].sort(), sent[0] && sent[0].mode], [1, [...chosen].sort(), ['residentId', 'text'], 'varios']);
        record('el texto lleva el nombre de cada uno', !!sent[0] && sent[0].items.every((i) => i.text.startsWith('Aviso de prueba para ') && !i.text.includes('{nombre}')), JSON.stringify(sent[0] && sent[0].items[0]));
        equal('despues de enviar la seleccion queda vacia', await oikos(`[remSelected.size, document.getElementById('rem-send-all-label').textContent, document.querySelectorAll('#reminders-list .rem-pick:checked').length]`), [0, 'Enviar a los seleccionados', 0]);
        await oikos(`remPickAll()`);
        equal('Seleccionar los de la lista marca a todos y Quitar seleccion los desmarca', [await oikos(`[remSelected.size, document.querySelectorAll('#reminders-list .rem-pick:checked').length]`), await oikos(`(() => { remClearPicks(); return [remSelected.size, document.querySelectorAll('#reminders-list .rem-pick:checked').length]; })()`)], [[shown, shown], [0, 0]]);
        const noPick = await oikos(`(async () => { const seen = []; const real = window.alert; window.alert = (m) => seen.push(String(m)); try { await sendRemindersToAll(); } finally { window.alert = real; } return seen; })()`);
        record('en Por seleccion sin marcar a nadie NO se envia (avisa que marque), ya no es "a todos si no marco a nadie"', noPick.length === 1 && /Marque al menos/.test(noPick[0]) && (await page.evaluate(`window.__sent.length`)) === 1, JSON.stringify(noPick));
        await oikos(`renderRemindersList('all')`);
        await oikos(`sendRemindersToAll()`);
        equal('con "Todos los residentes" el envio es a todos los de la lista', (await page.evaluate(`window.__sent`)).map((d) => d.items.length), [2, shown]);
        await oikos(`(() => { remTogglePick(Store.get('residents')[0].id, true); setReminderMode('mora'); })()`);
        equal('cambiar de mensaje (morosidad <-> varios) empieza la seleccion de cero', await oikos(`remSelected.size`), 0);
        // La barra de opciones: por fase, solo casas, solo lotes (con casa = el lote paga agua; solo lote = sin agua)
        await oikos(`setReminderMode('varios'); openReminders(); document.getElementById('rem-msg-general').value = 'Aviso de prueba para {nombre}';`);
        const shownNow = () => oikos(`remShownList.length`);
        const barTexts = () => oikos(`[...document.querySelectorAll('#rem-tabs button:not(.hidden)')].map((b) => b.textContent)`);
        const sendLabel = () => oikos(`document.getElementById('rem-send-all-label').textContent`);
        const chipTexts = () => oikos(`[...document.querySelectorAll('#rem-fase-select option')].map((o) => o.textContent)`);
        const base = await shownNow();
        equal('todas las opciones estan en una sola barra y los selectores de abajo ya no existen', [await barTexts(), await oikos(`['rem-fase', 'rem-tipo'].map((id) => !!document.getElementById(id))`)], [['Todos los residentes', 'Solo Morosos', 'Todos los pendientes', 'Por fase', 'Solo casas (3)', `Solo lotes (${base - 3})`, 'Por selección'], [false, false]]);
        await oikos(`renderRemindersList('fase')`);
        equal('Por fase: las fases con cuantos hay, y queda elegida la primera', [await chipTexts(), await shownNow(), await sendLabel()], [['Fase 2 (3)', 'Fase 3 (2)', `Sin fase (${base - 5})`], 3, 'Enviar a la fase 2 (3)']);
        await oikos(`setRemFase('3')`);
        equal('elegir otra fase cambia la lista, el boton y la cuenta de la ventana', [await shownNow(), await sendLabel(), await oikos(`document.getElementById('rem-count').textContent`)], [2, 'Enviar a la fase 3 (2)', '2 residente(s) · fase 3']);
        const asked = await oikos(`(async () => { const seen = []; const real = window.confirm; window.confirm = (m) => { seen.push(String(m)); return false; }; try { await sendRemindersToAll(); } finally { window.confirm = real; } return seen; })()`);
        record('la confirmacion de enviar dice a quien: cuantos y de que fase', asked.length === 1 && /2 mensajes/.test(asked[0]) && /a los 2 residentes de la fase 3/.test(asked[0]), JSON.stringify(asked));
        await oikos(`setRemFase('__none__')`);
        equal('sin fase', [await shownNow(), await sendLabel()], [base - 5, `Enviar a los sin fase (${base - 5})`]);
        await oikos(`renderRemindersList('casas')`);
        equal('Solo casas: los lotes que pagan agua, y las fases se esconden', [await shownNow(), await sendLabel(), await oikos(`document.getElementById('rem-fase-bar').classList.contains('hidden')`)], [3, 'Enviar a las casas (3)', true]);
        await oikos(`renderRemindersList('lotes')`);
        equal('Solo lotes: los demas, sin casa', [await shownNow(), await sendLabel()], [base - 3, `Enviar a los lotes (${base - 3})`]);
        await oikos(`renderRemindersList('seleccion')`);
        equal('Por seleccion: se ve a todos para buscar y marcar, y aparece la barra de marcar', [await shownNow(), await oikos(`!document.getElementById('rem-pick-bar').classList.contains('hidden')`)], [base, true]);
        await oikos(`renderRemindersList('casas')`);
        equal('al salir de Por seleccion la barra de marcar se oculta', await oikos(`document.getElementById('rem-pick-bar').classList.contains('hidden')`), true);
        await oikos(`openReminders()`);
        equal('al abrir de nuevo la ventana vuelve a Todos los residentes (no se envia a un grupo por descuido)', [await oikos(`currentRemFilter`), await shownNow()], ['all', base]);
        await oikos(`setReminderMode('mora')`);
        const moraCounts = await oikos(`[remBaseList('mora').length, remBaseList('mora').filter(r => remInScope(r, 'casas')).length, remBaseList('mora').filter(r => remInScope(r, 'lotes')).length]`);
        equal('con el mensaje por morosidad la barra se limita a los morosos y las cuentas son de los morosos', [await barTexts(), moraCounts[1] + moraCounts[2] === moraCounts[0]], [['Todos los morosos', 'Por fase', `Solo casas (${moraCounts[1]})`, `Solo lotes (${moraCounts[2]})`, 'Por selección'], true]);
        // Botones del progreso segun el estado del envio: Pausar (en curso), Continuar (en pausa o detenido), Cancelar (definitivo)
        const panel = (status, extra = {}) => oikos(`(() => {
            remCampaign = Object.assign({ id: 'x', status: ${JSON.stringify(status)}, total: 10, sent: 3, failed: 0, skipped: 0, pending: 7, createdAt: new Date().toISOString() }, ${JSON.stringify(extra)});
            paintReminderProgress(); paintReminderBulk();
            const send = document.getElementById('rem-send-all');
            return [document.getElementById('rem-bulk-title').textContent, [...document.querySelectorAll('#rem-bulk-buttons button')].map(b => b.textContent.trim()), send.disabled];
        })()`);
        equal('en curso: Pausar y Cancelar envio, y no se puede empezar otro', await panel('running'), ['Enviando recordatorios...', ['Pausar', 'Cancelar envío'], true]);
        equal('en pausa: Continuar y Cancelar envio, y tampoco se empieza otro', await panel('paused', { pausedAt: new Date().toISOString() }), ['Envío en pausa', ['Continuar', 'Cancelar envío', 'Comprobar entregas'], true]);
        equal('detenido por un error: Continuar y Cancelar envio', await panel('error', { errorMessage: 'WhatsApp no responde' }), ['Envío detenido', ['Continuar', 'Cancelar envío', 'Comprobar entregas'], false]);
        // Desde el 2026-11-27 un envio cancelado sigue con "Continuar con los que faltan": un envio NUEVO solo con quienes quedaron
        // pendientes o fallaron (antes cancelar era definitivo y no ofrecia nada)
        equal('cancelado: ofrece Continuar con los que faltan (los pendientes) y comprobar que llego', (await panel('canceled'))[1], ['Continuar con los que faltan (7)', 'Comprobar entregas']);
        equal('cancelado con fallidos: faltan los pendientes mas los fallidos, y no ofrece reintentar', (await panel('canceled', { pending: 4, failed: 2 }))[1], ['Continuar con los que faltan (6)', 'Comprobar entregas']);
        equal('cancelado sin nadie pendiente: no hay con quien continuar', (await panel('canceled', { pending: 0, sent: 10 }))[1], ['Comprobar entregas']);
        equal('terminado: comprobar entregas', (await panel('done', { pending: 0, sent: 10 }))[1], ['Comprobar entregas']);
        // Continuar con los que faltan: el envio nuevo lleva SOLO a los pendientes y fallidos del anterior; a quien ya se le mando no
        // se le repite, y quien ya no esta en Residentes o no tenia telefono no entra
        const contIds = await oikos(`reminderSendable((Store.get('residents') || []).filter((r) => r.status !== 'closed' && !r.deleted)).map((r) => String(r.id)).slice(0, 3)`);
        const contSentBefore = await page.evaluate(`window.__sent.length`);
        await page.evaluate(`window.__rec = ${JSON.stringify([{ id: contIds[0], status: 'sent' }, { id: contIds[1], status: 'pending' }, { id: contIds[2], status: 'failed' }, { id: 'ya-no-esta', status: 'pending' }, { id: 'sin-telefono', status: 'skipped' }])}; window.__calls.length = 0;`);
        const contOut = await oikos(`(async () => {
            const real = { confirm: window.confirm, alert: window.alert };
            const seen = { confirm: [], alert: [] };
            window.confirm = (m) => { seen.confirm.push(String(m)); return true; };
            window.alert = (m) => { seen.alert.push(String(m)); };
            let wrong = null;
            try {
                remCampaign = { id: 'envio-c', status: 'canceled', mode: 'varios', total: 5, sent: 1, failed: 1, skipped: 1, pending: 2, createdAt: new Date().toISOString() };
                paintReminderBulk();
                await continueRemCampaign();   // el envio era del otro mensaje: avisa y no manda nada
                wrong = { alerts: seen.alert.slice(), confirms: seen.confirm.length };
                seen.alert.length = 0;
                remCampaign.mode = currentRemMode;
                await continueRemCampaign();
            } finally { window.confirm = real.confirm; window.alert = real.alert; }
            return { wrong, seen, mode: currentRemMode };
        })()`);
        const contSent = await page.evaluate(`window.__sent.splice(${contSentBefore})`);
        record('continuar un envio que era del otro mensaje avisa cual elegir y no manda nada', contIds.length === 3 && contOut.wrong.alerts.length === 1 && /Mensajes varios/.test(contOut.wrong.alerts[0]) && contOut.wrong.confirms === 0, JSON.stringify(contOut.wrong));
        record('la confirmacion dice a cuantos se manda y a cuantos NO se les repite', contOut.seen.alert.length === 0 && contOut.seen.confirm.length === 1 && /SOLO a los 2 residentes/.test(contOut.seen.confirm[0]) && /A los 1 a los que ya se les mandó NO se les repite/.test(contOut.seen.confirm[0]), JSON.stringify(contOut.seen));
        equal('y sale UN envio nuevo, enlazado al anterior, solo con el pendiente y el fallido', contSent.map((d) => [d.mode, d.continueOf, d.items.map((it) => it.residentId).sort()]), [[contOut.mode, 'envio-c', [contIds[1], contIds[2]].sort()]]);
        equal('para saber a quienes les falta lee los destinatarios del envio anterior', await page.evaluate(`window.__calls.map((c) => [c[0], c[1].campaignId])`), [['recipients', 'envio-c']]);
        // Lo que llego de verdad (UltraMsg) y reenviar solo a los que no recibieron
        const delivery = { entregado: 3, enviado: 0, pendiente: 0, en_cola: 0, rechazado: 5, desconocido: 2, sinEnviar: 0, resend: 7, reasons: { temporary_block: 5 }, checkedAt: new Date().toISOString() };
        const withDel = await panel('done', { pending: 0, sent: 10, delivery });
        equal('con las entregas comprobadas aparece Reenviar a los que no recibieron con su numero', withDel[1], ['Comprobar entregas', 'Reenviar a los que no recibieron (7)']);
        const deliveryText = await oikos(`document.getElementById('rem-bulk-delivery').textContent`);
        record('y dice lo que llego de verdad: entregados, rechazados con su motivo y a cuantos reenviar', /3 entregados/.test(deliveryText) && /5 rechazados/.test(deliveryText) && /bloqueo temporal de WhatsApp \(5\)/.test(deliveryText) && /2 sin rastro/.test(deliveryText) && /A reenviar: 7/.test(deliveryText), deliveryText);
        equal('con un envio en pausa no se ofrece reenviar', (await panel('paused', { pausedAt: new Date().toISOString(), delivery }))[1], ['Continuar', 'Cancelar envío', 'Comprobar entregas']);
        await oikos(`(() => { window.confirm = () => true; })()`);
        await page.evaluate(`window.__calls.length = 0`);
        await panel('done', { id: 'envio-1', pending: 0, sent: 10, delivery });
        await oikos(`(async () => { await reconcileRemCampaign(); await resendRemCampaign(); })()`);
        equal('los botones llaman al servidor con el envio: comprobar y reenviar', await page.evaluate(`window.__calls.map((c) => [c[0], c[1].campaignId])`), [['reconcile', 'envio-1'], ['resend', 'envio-1']]);
        // Quienes recibieron el ultimo mensaje: boton y listado por lo que WhatsApp confirmo
        const nowIso = new Date().toISOString();
        await page.evaluate(`window.__rec = [
            { id: 'u-ana', name: 'Ana', casa: 'A1', phoneTail: '1111', status: 'sent', delivery: 'entregado', sentAt: '${nowIso}' },
            { id: 'fake-0', name: 'Beatriz', casa: 'F-1', phoneTail: '2222', status: 'sent', delivery: 'enviado', sentAt: '${nowIso}' },
            { id: 'fake-1', name: 'Carlos', casa: 'F-2', phoneTail: '3333', status: 'sent', delivery: 'pendiente', sentAt: '${nowIso}' },
            { id: 'fake-2', name: 'Diana', casa: 'F-3', phoneTail: '4444', status: 'sent', delivery: 'rechazado', deliveryReason: 'temporary_block', sentAt: '${nowIso}' },
            { id: 'fake-3', name: 'Esteban', casa: 'F-4', phoneTail: '5555', status: 'sent', delivery: 'desconocido', sentAt: '${nowIso}' },
            { id: 'fake-4', name: 'Flor', casa: 'F-5', phoneTail: '6666', status: 'pending', delivery: 'sin_enviar' },
            { id: 'fake-5', name: 'Gabriel', casa: 'F-6', phoneTail: '', status: 'skipped', reason: 'sin teléfono válido' }
        ]; window.__calls.length = 0;`);
        await panel('done', { id: 'envio-2', pending: 0, sent: 10, delivery });
        equal('con un envio aparece el boton Ver quienes recibieron', await oikos(`!document.getElementById('rem-rec-btn').classList.contains('hidden')`), true);
        await oikos(`showRemRecipients()`);
        await sleep(300);
        const recTabs = await oikos(`[...document.querySelectorAll('#rem-rec-tabs button')].map((b) => b.textContent)`);
        equal('el listado se divide por lo que WhatsApp confirmo, con su cuenta', recTabs, ['Ya recibieron (2)', 'Sin confirmar (1)', 'No recibieron (3)', 'Sin teléfono (1)']);
        const received = await oikos(`[...document.querySelectorAll('#rem-rec-list > div')].map((d) => d.textContent.replace(/\\s+/g, ' ').trim())`);
        record('en Ya recibieron salen solo los que llegaron (entregado o recibido por WhatsApp), con su casa y su hora', received.length === 2 && /Ana/.test(received[0]) && /llegó al teléfono/.test(received[0]) && /Beatriz/.test(received[1]) && /WhatsApp lo recibió/.test(received[1]) && !received.some((t) => /Diana|Carlos|Esteban|Flor/.test(t)), JSON.stringify(received));
        equal('con el envio ya comprobado no se vuelve a preguntar a UltraMsg, solo se lee el listado', await page.evaluate(`window.__calls.map((c) => c[0])`), ['recipients']);
        await oikos(`setRemRecTab('no_recibieron')`);
        const notReceived = await oikos(`[...document.querySelectorAll('#rem-rec-list > div')].map((d) => d.textContent.replace(/\\s+/g, ' ').trim())`);
        record('en No recibieron cada uno dice por que: rechazado por WhatsApp, sin rastro, o sin enviar', notReceived.length === 3 && notReceived.some((t) => /Diana.*bloqueo temporal de WhatsApp/.test(t)) && notReceived.some((t) => /Esteban.*sin rastro en UltraMsg/.test(t)) && notReceived.some((t) => /Flor.*todavía no se envió/.test(t)), JSON.stringify(notReceived));
        await oikos(`(() => { const s = document.getElementById('rem-rec-search'); s.value = 'dian'; renderRemRecipients(); })()`);
        equal('el buscador filtra el listado', await oikos(`[...document.querySelectorAll('#rem-rec-list > div')].length`), 1);
        await oikos(`(() => { document.getElementById('rem-rec-search').value = ''; })()`);
        await oikos(`showRemRecipients()`);
        equal('el mismo boton cierra el listado', await oikos(`document.getElementById('rem-recipients').classList.contains('hidden')`), true);
        // Un numero sin WhatsApp no se reenvia: el resumen lo dice y el listado ofrece corregir su telefono
        await page.evaluate(`window.__rec = [
            { id: 'u-ana', name: 'Ana', casa: 'A1', phoneTail: '1111', status: 'sent', delivery: 'rechazado', deliveryReason: 'invalid', sentAt: '${nowIso}' },
            { id: 'fake-2', name: 'Diana', casa: 'F-3', phoneTail: '4444', status: 'sent', delivery: 'rechazado', deliveryReason: 'temporary_block', sentAt: '${nowIso}' }
        ]; window.__calls.length = 0;`);
        const noWaPanel = await panel('done', { id: 'envio-5', pending: 0, sent: 2, delivery: { entregado: 0, enviado: 0, pendiente: 0, en_cola: 0, rechazado: 2, desconocido: 0, sinEnviar: 0, noWhatsapp: 1, resend: 1, reasons: { invalid: 1, temporary_block: 1 }, checkedAt: nowIso } });
        const noWaText = await oikos(`document.getElementById('rem-bulk-delivery').textContent`);
        record('el resumen dice cuantos tienen numero sin WhatsApp y que reenviarles no sirve, y A reenviar no los cuenta', /A reenviar: 1\./.test(noWaText) && /1 con número sin WhatsApp/.test(noWaText) && /reenviarles no sirve/.test(noWaText), noWaText);
        equal('el boton Reenviar cuenta solo a los que si se puede (1)', noWaPanel[1], ['Comprobar entregas', 'Reenviar a los que no recibieron (1)']);
        await oikos(`showRemRecipients()`);
        await sleep(300);
        await oikos(`setRemRecTab('no_recibieron')`);
        const noWaRows = await oikos(`[...document.querySelectorAll('#rem-rec-list > div')].map((d) => ({ text: d.textContent.replace(/\\s+/g, ' ').trim(), fix: !!d.querySelector('button[onclick^="editResident("]'), id: (d.querySelector('button[data-id]') || {}).dataset ? d.querySelector('button[data-id]').dataset.id : null }))`);
        record('en No recibieron, quien tiene el numero sin WhatsApp trae Corregir telefono (con su id) y el de bloqueo temporal no', noWaRows.length === 2 && noWaRows.find((r) => /Ana/.test(r.text)).fix === true && noWaRows.find((r) => /Ana/.test(r.text)).id === 'u-ana' && /número sin WhatsApp/.test(noWaRows.find((r) => /Ana/.test(r.text)).text) && noWaRows.find((r) => /Diana/.test(r.text)).fix === false, JSON.stringify(noWaRows));
        await oikos(`hideRemRecipients()`);
        // Envio cuidadoso: un envio en espera dice por que y cuando sigue, y cuanto falta (en dias si pasa del tope)
        const tomorrow8 = (() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.toISOString(); })();
        await panel('running', { id: 'envio-6', total: 420, pending: 300, sent: 120, waitingUntil: tomorrow8, waitingReason: 'tope' });
        const waitTope = await oikos(`document.getElementById('rem-bulk-detail').textContent`);
        record('un envio con el tope del dia lleno dice que ya salieron los 120 de hoy, cuando sigue y que faltan unos dias', /en espera: ya salieron los 120 de hoy/.test(waitTope) && /sigue solo/.test(waitTope) && /08:00/.test(waitTope) && /faltan unos 3 días/.test(waitTope), waitTope);
        await panel('running', { id: 'envio-7', total: 50, pending: 50, sent: 0, waitingUntil: tomorrow8, waitingReason: 'horario' });
        const waitHour = await oikos(`document.getElementById('rem-bulk-detail').textContent`);
        record('fuera de horario dice el horario de envio (6:00 a 21:00 desde el 2026-11-30) y cuanto falta', /fuera del horario de envío \(6:00 a 21:00\)/.test(waitHour) && /faltan unos 34 minutos/.test(waitHour), waitHour);
        await panel('running', { id: 'envio-8', total: 50, pending: 50, sent: 0, waitingUntil: new Date(Date.now() - 60000).toISOString(), waitingReason: 'horario' });
        record('una espera que ya paso no se muestra', !/en espera/.test(await oikos(`document.getElementById('rem-bulk-detail').textContent`)), '');
        // Sin haber comprobado: pregunta a UltraMsg y luego lista
        await page.evaluate(`window.__calls.length = 0`);
        await panel('done', { id: 'envio-3', pending: 0, sent: 10 });
        await oikos(`showRemRecipients()`);
        await sleep(300);
        equal('si todavia no se comprobo, primero comprueba con UltraMsg y despues lee el listado', await page.evaluate(`window.__calls.map((c) => [c[0], c[1].campaignId])`), [['reconcile', 'envio-3'], ['recipients', 'envio-3']]);
        // Con Meta: solo se sabe a quienes acepto
        await page.evaluate(`window.__rec = [{ id: 'u-ana', name: 'Ana', casa: 'A1', phoneTail: '1111', status: 'sent', delivery: null, sentAt: '${nowIso}' }]; window.__conn = { ok: true, connected: true, state: 'connected', message: '', queue: null, channel: 'meta', templates: { mora: null, general: null }, meta: null };`);
        await oikos(`checkRemConnection()`);
        await sleep(300);
        await panel('done', { id: 'envio-4', pending: 0, sent: 1 });
        await oikos(`showRemRecipients()`);
        await sleep(300);
        const metaRec = await oikos(`({ tabs: [...document.querySelectorAll('#rem-rec-tabs button')].map((b) => b.textContent), note: document.getElementById('rem-rec-note').textContent })`);
        record('con Meta no se promete entrega: dice a quienes acepto Meta y que todavia no se sabe si llego', metaRec.tabs.includes('Aceptados por Meta (1)') && /Meta/.test(metaRec.note) && /todavía no se sabe/.test(metaRec.note), JSON.stringify(metaRec));
        await oikos(`hideRemRecipients()`);
        await page.evaluate(`window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 } }`);
        await oikos(`checkRemConnection()`);
        await sleep(300);
        // El aviso de UN residente cuenta lo que paso de verdad (no basta con que UltraMsg lo acepte)
        const outcomes = await oikos(`[{ sent: true, delivery: 'entregado' }, { sent: true, delivery: 'enviado' }, { sent: true, delivery: 'rechazado' }, { sent: true, delivery: 'en_cola' }, { sent: true, delivery: 'pendiente' }, { sent: true, delivery: null }, { sent: false }].map(remOutcome)`);
        equal('entregado y enviado son ok; rechazado es rechazado; en cola, pendiente y sin saber NO se dan por entregados', outcomes, ['ok', 'ok', 'rejected', 'unconfirmed', 'unconfirmed', 'unconfirmed', 'failed']);
        const seen = await oikos(`(async () => {
            const asked = []; const realConfirm = window.confirm; const realAlert = window.alert;
            window.confirm = (m) => { asked.push('confirm: ' + m); return /^¿Enviar este mensaje/.test(m); }; window.alert = (m) => { asked.push('alert: ' + m); };
            const r = { id: 'perla-A006', unit: 'A006', name: 'UNION', contact: '41001708' };
            const bridge = window.parent.sisdelWhatsApp; const realOne = bridge.one;
            bridge.one = async () => ({ ok: true, sent: true, delivery: 'rechazado', deliveryText: 'WhatsApp bloqueó temporalmente el número del condominio (temporary_block).' });
            await remSendOne(r, 'hola', 'varios');
            bridge.one = async () => ({ ok: true, sent: true, delivery: 'en_cola' });
            await remSendOne(r, 'hola', 'varios');
            bridge.one = realOne; window.confirm = realConfirm; window.alert = realAlert;
            return asked;
        })()`);
        record('si WhatsApp lo rechazo dice que NO llego y por que; si sigue en cola no lo da por entregado', seen.length === 4 && /NO llegó: WhatsApp bloqueó temporalmente/.test(seen[1]) && /todavía no se sabe si llegó \(sigue en la cola/.test(seen[3]), JSON.stringify(seen));
        // Numero del condominio bloqueado por WhatsApp (La Perla, 2026-11-18): Enviar de una fila ofrece Mi WhatsApp con una pregunta
        // corta (antes el cuadro mostraba el aviso largo del servidor y la pregunta quedaba cortada abajo)
        const blockedOne = await oikos(`(async () => {
            const asked = []; const opened = []; let serverCalls = 0;
            const real = { confirm: window.confirm, alert: window.alert, open: window.open, one: window.parent.sisdelWhatsApp.one, conn: remConn };
            window.confirm = (m) => { asked.push(String(m)); return true; }; window.alert = (m) => { asked.push('alert: ' + m); };
            window.open = (u) => { opened.push(String(u)); return {}; };
            window.parent.sisdelWhatsApp.one = async () => { serverCalls++; return { ok: false, error: 'WhatsApp no está dejando salir los mensajes del número del condominio: ' + 'detalle largo '.repeat(60) + 'Después use "Enviar prueba" a su propio teléfono.' }; };
            const r = { id: 'perla-A006', unit: 'A006', name: 'UNION EMPRESARIAL, S.A', contact: '4100-1708' };
            const grab = () => ({ asked: asked.splice(0), opened: opened.splice(0), serverCalls });
            const out = {};
            try {
                remConn = { connected: true, confirming: true, at: Date.now() };
                await remSendOne(r, 'hola A006', 'mora');
                out.sinSaber = grab();                                  // 1) se pregunta si se envia, el servidor lo rechaza, 2) la pregunta corta
                out.apunta = remKnownBlock();                           // el rechazo se apunta: la siguiente vez no se vuelve a preguntar al servidor
                await remSendOne(r, 'hola A006', 'mora');
                out.yaSabe = grab();
                const at = Date.now();
                out.estados = [null, { checking: true }, { connected: false, at }, { connected: true, confirming: false, at }, { connected: true, confirming: true, at }, { connected: true, confirming: null, at }, { connected: true, confirming: false, at: at - 11 * 60 * 1000 }, { connected: false }].map((c) => { remConn = c; return remKnownBlock(); });
                remConn = { connected: false, message: 'WhatsApp no está conectado (estado: standby).', at: Date.now() };
                await remSendOne(r, 'hola A006', 'mora');
                out.desconectado = grab();
                remConn = { connected: true, confirming: false, at: Date.now() };
                await remSendOne({ id: 'x', unit: 'B1', name: 'Sin telefono', contact: '123' }, 'hola', 'mora');
                out.sinTelefono = grab();
            } finally {
                window.confirm = real.confirm; window.alert = real.alert; window.open = real.open; window.parent.sisdelWhatsApp.one = real.one; remConn = real.conn;
                paintRemConnection(); paintReminderBulk();
            }
            return out;
        })()`);
        const shortAsk = (m) => typeof m === 'string' && m.length < 300 && m.startsWith('¿Abrir su WhatsApp con el mensaje para A006') && !/detalle largo/.test(m);
        record('sin saber el estado: pregunta si se envia, el servidor lo rechaza y la pregunta de Mi WhatsApp es corta (la pregunta va primero y no trae el aviso largo)',
            blockedOne.sinSaber.asked.length === 2 && /^¿Enviar este mensaje/.test(blockedOne.sinSaber.asked[0]) && shortAsk(blockedOne.sinSaber.asked[1]) && blockedOne.sinSaber.serverCalls === 1, JSON.stringify(blockedOne.sinSaber));
        record('al aceptar abre SU WhatsApp en el chat de ese residente con el mensaje ya escrito', blockedOne.sinSaber.opened.length === 1 && /^https:\/\/(web\.whatsapp\.com\/send\?phone=50241001708&text=hola%20A006|wa\.me\/50241001708\?text=hola%20A006)$/.test(blockedOne.sinSaber.opened[0]), JSON.stringify(blockedOne.sinSaber.opened));
        equal('el rechazo se apunta y el siguiente Enviar ya no le pregunta al servidor: solo la pregunta corta y se abre Mi WhatsApp', [blockedOne.apunta, blockedOne.yaSabe.asked.length, shortAsk(blockedOne.yaSabe.asked[0]), blockedOne.yaSabe.serverCalls, blockedOne.yaSabe.opened.length], ['restringido', 1, true, 1, 1]);
        equal('lo que se sabe del WhatsApp del condominio: restringido o desconectado solo si la comprobacion es de hace menos de 10 minutos', blockedOne.estados, ['', '', 'desconectado', 'restringido', '', '', '', '']);
        record('desconectado: tambien una pregunta corta, que dice que esta desconectado, sin llamar al servidor', blockedOne.desconectado.asked.length === 1 && /^¿Abrir su WhatsApp con el mensaje para A006/.test(blockedOne.desconectado.asked[0]) && /desconectado/.test(blockedOne.desconectado.asked[0]) && blockedOne.desconectado.asked[0].length < 300 && blockedOne.desconectado.serverCalls === 1 && blockedOne.desconectado.opened.length === 1, JSON.stringify(blockedOne.desconectado));
        record('un residente sin telefono que sirva: lo dice y no abre WhatsApp', blockedOne.sinTelefono.opened.length === 0 && blockedOne.sinTelefono.asked.length === 2 && /no tiene un teléfono que sirva para WhatsApp/.test(blockedOne.sinTelefono.asked[1]), JSON.stringify(blockedOne.sinTelefono));
        await oikos(`(() => { remCampaign = Object.assign({}, remCampaign, { status: 'paused', pausedAt: new Date().toISOString() }); paintReminderProgress(); })()`);
        equal('el texto del avance en pausa dice que se pulse Continuar', await oikos(`/en pausa desde .*pulse Continuar/.test(document.getElementById('rem-bulk-detail').textContent)`), true);
        await oikos(`(() => { remCampaign = null; paintReminderProgress(); paintReminderBulk(); })()`);
        // Estado del WhatsApp del condominio: UltraMsg acepta los mensajes aunque este desconectado y los deja en cola (2026-11-16)
        await oikos(`openReminders()`);
        await sleep(300);
        const wa = () => oikos(`(() => ({ texto: document.getElementById('rem-wa-status').textContent.replace(/\\s+/g, ' ').trim(), enviar: document.getElementById('rem-send-all').disabled, prueba: document.getElementById('rem-send-test').disabled }))()`);
        const connected = await wa();
        record('conectado: dice WhatsApp conectado y deja enviar', connected.texto.includes('WhatsApp conectado') && !connected.enviar && !connected.prueba, JSON.stringify(connected));
        await page.evaluate(`window.__conn = { ok: true, connected: false, state: 'standby', message: 'WhatsApp no est\u00e1 conectado (estado: standby). Abra WhatsApp en el tel\u00e9fono vinculado.', queue: { queued: 709 } }`);
        await oikos(`checkRemConnection()`);
        await sleep(300);
        const down = await wa();
        record('desconectado: avisa, dice cuantos hay en la cola de UltraMsg y no deja enviar ni mandar la prueba', down.texto.includes('WhatsApp desconectado') && down.texto.includes('estado: standby') && down.texto.includes('709 en la cola de UltraMsg') && down.enviar && down.prueba, JSON.stringify(down));
        const alerts = await oikos(`(async () => { const seen = []; const real = window.alert; window.alert = (m) => seen.push(String(m)); try { await sendReminderTest(); await sendRemindersToAll(); } finally { window.alert = real; } return seen; })()`);
        record('y aunque se fuerce el clic, el envio se detiene con el aviso (no sale nada)', alerts.length === 2 && alerts.every((m) => m.includes('no est\u00e1 conectado')) && (await page.evaluate(`window.__sent.length`)) === 2, JSON.stringify(alerts));
        await page.evaluate(`window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 } }`);
        await oikos(`checkRemConnection()`);
        await sleep(300);
        const back = await wa();
        record('al volver la conexion y revisar de nuevo, se puede enviar otra vez', back.texto.includes('WhatsApp conectado') && !back.enviar && !back.prueba, JSON.stringify(back));
        await page.evaluate(`window.__conn = { ok: true, connected: null, state: 'sin-respuesta', message: '', queue: null }`);
        await oikos(`checkRemConnection()`);
        await sleep(300);
        const unknown = await wa();
        record('si no se pudo comprobar, lo dice y deja seguir (el servidor vuelve a comprobar)', unknown.texto.includes('No se pudo comprobar') && !unknown.enviar, JSON.stringify(unknown));
        // Conectado pero con el numero restringido por WhatsApp (La Perla, 16 y 17/11/2026: los mensajes salian sin palomita)
        await page.evaluate(`window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 }, confirming: false, healthMessage: 'WhatsApp no está dejando salir los mensajes del número del condominio: los últimos 16 mensajes siguen sin una sola palomita. Después use "Enviar prueba" a su propio teléfono.' }`);
        await oikos(`checkRemConnection()`);
        await sleep(300);
        const restricted = await wa();
        record('numero restringido: lo avisa en rojo, no deja enviar a todos y SI deja la prueba (es como se sabe que ya paso)', restricted.texto.includes('no está dejando salir los mensajes: no se puede enviar') && restricted.texto.includes('16 mensajes') && restricted.enviar && !restricted.prueba, JSON.stringify(restricted));
        const sentBeforeRestricted = await page.evaluate(`window.__sent.length`);
        const restrictedAlerts = await oikos(`(async () => { const seen = []; const real = window.alert; window.alert = (m) => seen.push(String(m)); try { await sendRemindersToAll(); } finally { window.alert = real; } return seen; })()`);
        record('y aunque se fuerce el clic en Enviar a todos, se detiene con el aviso (no sale nada)', restrictedAlerts.length === 1 && restrictedAlerts[0].includes('no está dejando salir') && (await page.evaluate(`window.__sent.length`)) === sentBeforeRestricted, JSON.stringify(restrictedAlerts));
        // La prueba sale y, si llega, el aviso se quita solo
        await page.evaluate(`window.sisdelWhatsApp.test = async (d) => { window.__calls.push(['test', d]); window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 }, confirming: true, healthMessage: '' }; return { ok: true, sent: true, delivery: 'entregado', phoneTail: '1111' }; }`);
        await oikos(`(async () => { const realPrompt = window.prompt; const realAlert = window.alert; window.prompt = () => '5555-1111'; window.alert = () => {}; try { await sendReminderTest(); } finally { window.prompt = realPrompt; window.alert = realAlert; } })()`);
        await sleep(400);
        const afterTest = await wa();
        record('con el numero restringido la prueba sale y, cuando llega, el aviso se quita y se puede enviar otra vez', (await page.evaluate(`window.__calls.filter((c) => c[0] === 'test').length`)) === 1 && afterTest.texto.includes('WhatsApp conectado') && !afterTest.enviar, JSON.stringify(afterTest));
        await page.evaluate(`window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 } }`);
        await oikos(`checkRemConnection()`);
        // WhatsApp OFICIAL de Meta: el texto lo fija la plantilla aprobada y a cada residente se le mandan sus datos
        const metaConn = (templates) => `window.__conn = { ok: true, connected: true, state: 'connected', message: '', queue: null, channel: 'meta', meta: { quality: 'GREEN', number: '+502 1111 2222', name: 'La Perla' }, templates: ${JSON.stringify(templates)} }`;
        await page.evaluate(metaConn({ mora: null, general: { name: 'aviso_general', language: 'es', params: ['nombre', 'casa', 'saldo'], body: 'Hola {{1}}, casa {{2}}: debe {{3}}.' } }));
        await oikos(`setReminderMode('varios'); checkRemConnection();`);
        await sleep(300);
        const metaUi = await oikos(`(() => ({ estado: document.getElementById('rem-wa-status').textContent.replace(/\\s+/g, ' ').trim(), caja: !document.getElementById('rem-template-box').classList.contains('hidden'), editableOculto: document.getElementById('rem-msg-box').classList.contains('hidden'), info: document.getElementById('rem-template-info').textContent, vista: document.getElementById('rem-template-preview').textContent }))()`);
        record('con Meta: dice WhatsApp oficial conectado, con el numero y la calidad', /WhatsApp oficial de Meta conectado/.test(metaUi.estado) && /\+502 1111 2222/.test(metaUi.estado) && /calidad GREEN/.test(metaUi.estado), metaUi.estado);
        record('con Meta: el texto fijo de la plantilla se muestra (no editable) y dice cual es y que datos lleva', metaUi.caja && metaUi.editableOculto && /aviso_general/.test(metaUi.info) && /nombre, casa, saldo/.test(metaUi.info), JSON.stringify(metaUi));
        record('con Meta: la vista previa es la plantilla con los datos reales del primer residente', /^Hola .+, casa .+: debe Q/.test(metaUi.vista), metaUi.vista);
        const sentBefore = await page.evaluate(`window.__sent.length`);
        await oikos(`sendRemindersToAll()`);
        const metaSent = await page.evaluate(`window.__sent.slice(${sentBefore})`);
        record('con Meta cada residente va con sus datos (vars) para llenar la plantilla, y sin telefonos', metaSent.length === 1 && metaSent[0].items.length > 0 && metaSent[0].items.every((i) => i.vars && ['nombre', 'casa', 'saldo', 'cuotas', 'mora', 'condominio'].every((k) => typeof i.vars[k] === 'string') && /^Hola /.test(i.text) && !('phone' in i) && !('contact' in i)), JSON.stringify(metaSent[0] && metaSent[0].items[0]));
        await oikos(`setReminderMode('mora')`);
        const noTpl = await oikos(`document.getElementById('rem-template-info').textContent`);
        const noTplAlerts = await oikos(`(() => { const seen = []; const real = window.alert; window.alert = (m) => seen.push(String(m)); let ready; try { ready = reminderTemplateReady({ id: 'x' }); } finally { window.alert = real; } return [ready, seen]; })()`);
        record('si falta la plantilla de ese tipo de aviso (mora) lo dice y no deja enviar', /Falta la plantilla/.test(noTpl) && noTplAlerts[0] === false && noTplAlerts[1].length === 1 && /Falta la plantilla de Meta/.test(noTplAlerts[1][0]), JSON.stringify([noTpl, noTplAlerts]));
        await page.evaluate(`window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 } }`);
        await oikos(`setReminderMode('mora'); checkRemConnection();`);
        await sleep(300);
        equal('al volver a UltraMsg se ve el texto editable otra vez', await oikos(`[document.getElementById('rem-template-box').classList.contains('hidden'), document.getElementById('rem-msg-box').classList.contains('hidden')]`), [true, false]);

        // Enviar desde MI WhatsApp (pedido del usuario el 2026-11-18): se abre el chat de cada residente con el texto ya escrito y la
        // persona pulsa Enviar en su WhatsApp. Aqui window.open es de mentira: se ve que se abriria, no sale nada.
        console.log('\nRecordatorios: enviar desde mi WhatsApp (WhatsApp Web o la app del celular)');
        await oikos(`(() => {
            window.__opened = []; window.__openResult = {}; window.__realOpen = window.open;
            window.open = (u, t) => { window.__opened.push([String(u), t]); return window.__openResult; };
            window.__asked = []; window.confirm = (m) => { window.__asked.push(String(m)); return true; };
            remManual = null; openReminders(); setReminderMode('varios'); remManualSetDest('web');
            document.getElementById('rem-msg-general').value = 'Aviso de prueba para {nombre}';
            renderRemindersList('fase'); setRemFase('3');
        })()`);
        const manualUi = () => oikos(`(() => { const d = (id) => document.getElementById(id); return { label: d('rem-manual-label').textContent, start: d('rem-manual-start').disabled, run: !d('rem-manual-run').classList.contains('hidden'), title: d('rem-manual-title') ? d('rem-manual-title').textContent : '', buttons: [...d('rem-manual-run').querySelectorAll('button')].map((b) => b.textContent.trim()) }; })()`);
        const opened = () => oikos(`window.__opened.map(([u, t]) => { const q = new URL(u); return [q.origin + q.pathname, q.searchParams.get('phone'), q.searchParams.get('text'), t]; })`);
        equal('el recuadro se ve junto al envio del servidor y cuenta a los de la lista (fase 3: 2)', await manualUi(), { label: 'Enviar desde mi WhatsApp (2)', start: false, run: false, title: '', buttons: [] });
        const fase3 = await oikos(`remShownList.map((r) => [String(r.id), r.name, '502' + String(r.contact).replace(/\\D/g, ''), r.unit])`);
        await oikos(`remManualStart()`);
        const startAsk = await oikos(`window.__asked.slice(-1)[0] || ''`);
        record('al empezar pide confirmar: a quienes (fase 3), en WhatsApp Web y que sale de SU numero', /a los 2 residentes de la fase 3/.test(startAsk) && /en WhatsApp Web/.test(startAsk) && /sale desde SU WhatsApp, no desde el número del condominio/.test(startAsk) && !/restringir/.test(startAsk), startAsk);
        equal('al empezar todavia no abre nada (el navegador pide un clic para abrir otra ventana) y muestra el primero', [await opened(), await manualUi()], [[], { label: 'Enviar desde mi WhatsApp (2)', start: true, run: true, title: 'Mensaje 1 de 2', buttons: ['Abrir el chat', 'Saltar', 'Terminar'] }]);
        await oikos(`remManualOpen()`);
        const first = await opened();
        equal('Abrir el chat: WhatsApp Web con el telefono (con el 502) y el texto de ese residente, en una pestana nueva', first, [['https://web.whatsapp.com/send', fase3[0][2], `Aviso de prueba para ${fase3[0][1]}`, '_blank']]);
        equal('ya abierto ofrece Ya lo envie: siguiente y Abrir el chat de nuevo', (await manualUi()).buttons, ['Ya lo envié: siguiente', 'Abrir el chat de nuevo', 'Saltar', 'Terminar']);
        await oikos(`remManualNext()`);
        const second = await opened();
        equal('Ya lo envie: siguiente abre el chat del segundo con el mismo clic', second.slice(1), [['https://web.whatsapp.com/send', fase3[1][2], `Aviso de prueba para ${fase3[1][1]}`, '_blank']]);
        equal('el primero queda marcado en la lista y el ultimo dice terminar', [await oikos(`[...document.querySelectorAll('#reminders-list .rem-row')].map((row) => row.querySelector('.rem-manual-tag') ? row.querySelector('.rem-manual-tag').textContent : '')`), (await manualUi()).title, (await manualUi()).buttons[0]], [['Enviado desde su WhatsApp', ''], 'Mensaje 2 de 2', 'Ya lo envié: terminar']);
        await oikos(`remManualNext()`);
        const finished = await manualUi();
        equal('al terminar no abre nada mas y dice cuantos salieron de su WhatsApp', [(await opened()).length, finished.title, finished.buttons, finished.start, await oikos(`document.getElementById('rem-manual-summary').textContent.replace(/\\s+/g, ' ')`)], [2, 'Tanda terminada', ['Cerrar'], false, '2 enviados desde su WhatsApp · 0 saltados. Revise en su WhatsApp que cada mensaje tenga sus palomitas.']);
        await oikos(`remManualClose()`);
        equal('Cerrar quita el recuadro de la tanda y las marcas de la lista', [(await manualUi()).run, await oikos(`document.querySelectorAll('#reminders-list .rem-manual-tag').length`)], [false, 0]);
        // En el celular: la app de WhatsApp (wa.me). Saltar no abre el siguiente; Terminar deja dicho a quienes no se abrio
        await oikos(`(() => { window.__opened.length = 0; remManualSetDest('app'); remManualStart(); remManualOpen(); })()`);
        equal('con "App de WhatsApp" abre wa.me con el telefono y el texto', await oikos(`window.__opened.map(([u]) => u.startsWith('https://wa.me/${fase3[0][2]}?text=') && decodeURIComponent(u.split('text=')[1]) === 'Aviso de prueba para ${fase3[0][1]}')`), [true]);
        await oikos(`remManualSkip()`);
        equal('Saltar pasa al siguiente sin abrirlo', [(await opened()).length, (await manualUi()).title, (await manualUi()).buttons[0]], [1, 'Mensaje 2 de 2', 'Abrir el chat']);
        await oikos(`remManualStop()`);
        const stopped = await oikos(`document.getElementById('rem-manual-run').textContent.replace(/\\s+/g, ' ')`);
        record('Terminar antes de tiempo dice cuantos se saltaron y a quien no se le abrio el chat', /Tanda terminada antes de tiempo/.test(stopped) && /0 enviados desde su WhatsApp · 1 saltados · 1 sin abrir/.test(stopped) && stopped.includes(`Sin abrir: ${fase3[1][3]} · ${fase3[1][1]}`), stopped);
        await oikos(`remManualClose()`);
        // El navegador no deja abrir la ventana: lo dice
        const blockedOpen = await oikos(`(() => { const seen = []; const real = window.alert; window.alert = (m) => seen.push(String(m)); window.__openResult = null; try { remManualStart(); remManualOpen(); } finally { window.alert = real; window.__openResult = {}; } remManualClose(); return seen; })()`);
        record('si el navegador bloquea la ventana avisa que permita las ventanas emergentes', blockedOpen.length === 1 && /Permita las ventanas emergentes/.test(blockedOpen[0]), JSON.stringify(blockedOpen));
        // Con muchos avisa que WhatsApp puede restringir SU numero
        await oikos(`(() => { REM_MANUAL_WARN = 1; remManualStart(); REM_MANUAL_WARN = 30; remManualClose(); })()`);
        record('con muchos residentes avisa que WhatsApp puede restringir SU numero', /WhatsApp puede restringir SU número/.test(await oikos(`window.__asked.slice(-1)[0] || ''`)), '');
        // El aviso sin escribir no se manda; en Por seleccion, solo los marcados
        const withPlaceholder = await oikos(`(() => { const seen = []; const real = window.alert; window.alert = (m) => seen.push(String(m)); document.getElementById('rem-msg-general').value = 'Hola {nombre}: ' + SISDEL_REMINDER_PLACEHOLDER; try { remManualStart(); } finally { window.alert = real; } document.getElementById('rem-msg-general').value = 'Aviso de prueba para {nombre}'; return [seen.length, remManual]; })()`);
        equal('con el aviso sin escribir ([Escriba aqui el aviso]) no empieza', [withPlaceholder[0], withPlaceholder[1]], [1, null]);
        await oikos(`(() => { remSelected.clear(); renderRemindersList('seleccion'); })()`);
        equal('en Por seleccion sin marcar a nadie el boton esta apagado', [(await manualUi()).label, (await manualUi()).start], ['Enviar desde mi WhatsApp', true]);
        await oikos(`(() => { remTogglePick(${JSON.stringify(fase3[1][0])}, true); })()`);
        equal('al marcar a uno, el boton cuenta solo a ese', (await manualUi()).label, 'Enviar desde mi WhatsApp (1)');
        // Mi WhatsApp tambien en cada fila de Recordatorios, en el menu de cada residente y en el chat (pedido del usuario el 2026-11-18)
        await oikos(`(() => { remSelected.clear(); window.__opened.length = 0; remManualSetDest('web'); renderRemindersList('fase'); setRemFase('3'); })()`);
        equal('el recuadro va arriba del envio desde el servidor', await oikos(`!!(document.getElementById('rem-manual').compareDocumentPosition(document.getElementById('rem-bulk')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true);
        equal('cada fila con telefono trae Mi WhatsApp junto a Enviar', await oikos(`[...document.querySelectorAll('#reminders-list .rem-row')].map((row) => [...row.querySelectorAll('button')].map((b) => b.textContent.trim()))`), [['Mi WhatsApp', 'Enviar'], ['Mi WhatsApp', 'Enviar']]);
        await oikos(`document.querySelector('#reminders-list .rem-row button[onclick^="sendReminderMine("]').click()`);
        equal('Mi WhatsApp de la fila abre su WhatsApp Web con el mensaje de ese residente', await opened(), [['https://web.whatsapp.com/send', fase3[0][2], `Aviso de prueba para ${fase3[0][1]}`, '_blank']]);
        const menuMine = await oikos(`(() => {
            window.__opened.length = 0; const realSaved = reminderMessagesSaved;
            reminderMessagesSaved = () => ({ mora: 'Mora de {nombre}', general: 'General para {nombre}' });
            const r = Store.get('residents').find((x) => String(x.id) === ${JSON.stringify(fase3[1][0])});
            const mora = checkIsMoroso(r);
            try { contactMyWhatsApp(r.id); contactSetKind(mora ? 'mora' : 'general'); document.getElementById('ct-send-mine').click(); } finally { reminderMessagesSaved = realSaved; }
            return [(mora ? 'Mora de ' : 'General para ') + r.name, window.__opened.map(([u]) => [new URL(u).searchParams.get('phone'), new URL(u).searchParams.get('text')])];
        })()`);
        equal('Enviar desde mi WhatsApp del menu abre la ventana de contactar y, al elegir el aviso y enviar, abre su WhatsApp con ese texto (mora o aviso general)', menuMine[1], [[fase3[1][2], menuMine[0]]]);
        // Ventana "Contactar al residente" (pedido del usuario el 2026-11-20): elegir que enviar, escribir o cambiar el texto y elegir desde donde sale
        console.log('\nContactar al residente: ventana con aviso, estado de cuenta o mensaje propio');
        const ct = (js) => oikos(js);
        const ctRes = await ct(`(() => { const ok = Store.get('residents').filter((x) => String(x.contact || '').replace(/\\D/g, '').length >= 8); const r = ok.find((x) => checkIsMoroso(x)) || ok[0]; return { id: String(r.id), name: r.name, moroso: checkIsMoroso(r), owes: sisdelOwedOf(r).total > 0.004 }; })()`);
        const ctOpen = await ct(`(() => {
            window.__alerts2 = []; const realAlert = window.alert; window.alert = (m) => window.__alerts2.push(String(m)); window.__realAlert2 = realAlert;
            window.__opened.length = 0;
            contactWhatsApp(${JSON.stringify(ctRes.id)});
            const modal = document.getElementById('modal-contact');
            return { visible: !modal.classList.contains('hidden-section'), kinds: [...document.querySelectorAll('#ct-kinds button')].map((b) => [b.dataset.kind, b.disabled]), kind: contactState.kind, text: document.getElementById('ct-text').value, alerts: window.__alerts2.length, who: document.getElementById('ct-who').textContent, chip: document.getElementById('ct-chip').textContent };
        })()`);
        record('Contactar abre la ventana (sin cuadros de aviso) con las cuatro clases de mensaje y el texto ya armado', ctOpen.visible && ctOpen.alerts === 0 && JSON.stringify(ctOpen.kinds.map((k) => k[0])) === JSON.stringify(['mora', 'general', 'estado', 'propio']) && ctOpen.text.length > 20 && ctOpen.who.includes(ctRes.name), JSON.stringify(ctOpen).slice(0, 300));
        record('lo primero que ofrece: el aviso de morosidad a quien esta en mora; el estado de cuenta a quien debe; el aviso general a quien esta al dia', ctOpen.kind === (ctRes.moroso ? 'mora' : ctRes.owes ? 'estado' : 'general') && /debe|Al día/.test(ctOpen.chip), `${ctOpen.kind} / ${ctOpen.chip}`);
        const ctEstado = await ct(`(() => { contactSetKind('estado'); const t = document.getElementById('ct-text').value; return { text: t, len: t.length, kind: contactState.kind }; })()`);
        record('el estado de cuenta en texto trae el nombre, lo que debe o que esta al dia, el ultimo pago y cabe en 1000 caracteres', ctEstado.kind === 'estado' && /\*Estado de cuenta\*/.test(ctEstado.text) && (/\*Total que debe: Q/.test(ctEstado.text) || /Está al día/.test(ctEstado.text)) && ctEstado.len < 1000 && ctEstado.text.includes(ctRes.name), ctEstado.text.slice(0, 260));
        const ctDraft = await ct(`(() => {
            const area = document.getElementById('ct-text');
            area.value = 'Estado editado a mano'; contactTextChanged();
            const resetShown = !document.getElementById('ct-reset').classList.contains('invisible');
            contactSetKind('propio'); const propio = area.value;
            contactSetKind('estado'); const back = area.value;
            contactResetText(); const reset = area.value;
            return { resetShown, propio, back, resetDiffers: reset !== 'Estado editado a mano', resetHidden: document.getElementById('ct-reset').classList.contains('invisible') };
        })()`);
        record('lo que se edita queda por clase al cambiar de una a otra, y "Volver al texto original" lo restaura', ctDraft.resetShown && /^Estimado\(a\) /.test(ctDraft.propio) && ctDraft.back === 'Estado editado a mano' && ctDraft.resetDiffers && ctDraft.resetHidden, JSON.stringify(ctDraft));
        const ctPlaceholder = await ct(`(() => {
            const real = reminderMessagesSaved; reminderMessagesSaved = () => ({ mora: 'Mora de {nombre}', general: 'General para {nombre}: ' + SISDEL_REMINDER_PLACEHOLDER });
            let out = {};
            try {
                contactWhatsApp(${JSON.stringify(ctRes.id)}); contactSetKind('general');
                window.__opened.length = 0;
                document.getElementById('ct-send-mine').click();
                out.errorShown = !document.getElementById('ct-error').classList.contains('hidden'); out.error = document.getElementById('ct-error').textContent; out.opened = window.__opened.length;
                const area = document.getElementById('ct-text');
                area.value = area.value.replace(SISDEL_REMINDER_PLACEHOLDER, 'Reunión el sábado a las 10:00'); contactTextChanged();
                document.getElementById('ct-send-mine').click();
                out.openedAfter = window.__opened.map(([u]) => new URL(u).searchParams.get('text'));
                out.closed = document.getElementById('modal-contact').classList.contains('hidden-section') || document.getElementById('modal-contact').classList.contains('opacity-0');
            } finally { reminderMessagesSaved = real; }
            return out;
        })()`);
        record('el aviso general sin escribir se escribe ahi mismo: no se envia con el hueco, avisa en la ventana y despues sale con lo escrito', ctPlaceholder.errorShown && /Escriba el aviso donde dice/.test(ctPlaceholder.error) && ctPlaceholder.opened === 0 && ctPlaceholder.openedAfter.length === 1 && /Reunión el sábado a las 10:00/.test(ctPlaceholder.openedAfter[0]), JSON.stringify(ctPlaceholder).slice(0, 300));
        const ctPropio = await ct(`(() => {
            window.__opened.length = 0; contactWhatsApp(${JSON.stringify(ctRes.id)}); contactSetKind('propio');
            document.getElementById('ct-text').value = 'Hola, buen día'; contactTextChanged();
            document.getElementById('ct-send-mine').click();
            return window.__opened.map(([u]) => { const q = new URL(u); return [q.searchParams.get('phone'), q.searchParams.get('text')]; });
        })()`);
        record('un mensaje propio sale desde mi WhatsApp al telefono del residente', ctPropio.length === 1 && ctPropio[0][1] === 'Hola, buen día' && /^502\d{8}$/.test(ctPropio[0][0]), JSON.stringify(ctPropio));
        const ctServer = await ct(`(async () => {
            const bridge = window.parent.sisdelWhatsApp; const real = { one: bridge.one, conn: remConn, confirm: window.confirm };
            const calls = []; const asked = [];
            bridge.one = async (a) => { calls.push(a); return { ok: true, sent: true, delivery: 'entregado' }; };
            window.confirm = (m) => { asked.push(String(m)); return true; };
            remConn = { connected: true, confirming: true, at: Date.now() };
            const out = {};
            try {
                contactWhatsApp(${JSON.stringify(ctRes.id)}); contactSetKind('propio');
                document.getElementById('ct-text').value = 'Mensaje por el servidor'; contactTextChanged();
                out.enabled = !document.getElementById('ct-send-server').disabled;
                await contactSendServer();
                out.calls = calls.map((c) => [c.residentId, c.text, c.mode]); out.asked = asked.length;
                out.closed = document.getElementById('modal-contact').classList.contains('hidden-section') || document.getElementById('modal-contact').classList.contains('opacity-0');
                // El numero del condominio desconectado: el boton queda apagado y dice por que
                remConn = { connected: false, message: 'desconectado', at: Date.now() };
                contactWhatsApp(${JSON.stringify(ctRes.id)});
                out.offDisabled = document.getElementById('ct-send-server').disabled; out.offNote = document.getElementById('ct-note').textContent; out.mineEnabled = !document.getElementById('ct-send-mine').disabled;
                // Un mensaje de mas de 1000 caracteres no sale por el servidor (si por mi WhatsApp)
                remConn = { connected: true, confirming: true, at: Date.now() };
                contactWhatsApp(${JSON.stringify(ctRes.id)}); contactSetKind('propio');
                document.getElementById('ct-text').value = 'x'.repeat(1001); contactTextChanged();
                out.longDisabled = document.getElementById('ct-send-server').disabled; out.longNote = document.getElementById('ct-note').textContent;
            } finally { bridge.one = real.one; remConn = real.conn; window.confirm = real.confirm; closeModal('modal-contact'); }
            return out;
        })()`);
        record('desde el WhatsApp del condominio: el aviso va al servidor con el texto de la ventana, sin volver a preguntar, y la ventana se cierra', ctServer.enabled && JSON.stringify(ctServer.calls) === JSON.stringify([[ctRes.id, 'Mensaje por el servidor', 'varios']]) && ctServer.asked === 0 && ctServer.closed, JSON.stringify(ctServer).slice(0, 300));
        record('con el numero del condominio desconectado o con un texto de mas de 1000 caracteres, ese boton se apaga y lo explica; Mi WhatsApp sigue', ctServer.offDisabled && /desconectado/.test(ctServer.offNote) && ctServer.mineEnabled && ctServer.longDisabled && /1000 caracteres/.test(ctServer.longNote), JSON.stringify([ctServer.offNote, ctServer.longNote]));
        const ctMora = await ct(`(() => {
            const r = Store.get('residents').find((x) => String(x.contact || '').replace(/\\D/g, '').length >= 8 && !checkIsMoroso(x));
            if (!r) return null;
            contactWhatsApp(r.id);
            const card = document.querySelector('#ct-kinds button[data-kind="mora"]');
            const before = contactState.kind; contactSetKind('mora');
            return { disabled: card.disabled, kind: contactState.kind, before };
        })()`);
        record('quien no esta en mora no puede recibir el aviso de morosidad (la tarjeta esta apagada)', ctMora === null || (ctMora.disabled && ctMora.kind === ctMora.before && ctMora.kind !== 'mora'), JSON.stringify(ctMora));
        const ctStatement = await ct(`(() => { window.__realAlert2 && (window.alert = window.__realAlert2); contactWhatsApp(${JSON.stringify(ctRes.id)}); contactOpenStatement(); return { contactClosed: document.getElementById('modal-contact').classList.contains('hidden-section') || document.getElementById('modal-contact').classList.contains('opacity-0'), statementOpen: !document.getElementById('modal-estado-cuenta').classList.contains('hidden-section') }; })()`);
        record('"Ver el estado de cuenta completo" cierra la ventana y abre el estado de cuenta del residente', ctStatement.contactClosed && ctStatement.statementOpen, JSON.stringify(ctStatement));
        await ct(`(() => { closeModal('modal-estado-cuenta'); window.__opened.length = 0; })()`);
        const chatMine = await oikos(`(() => {
            window.__opened.length = 0;
            chatNewResident = Store.get('residents').find((x) => String(x.id) === ${JSON.stringify(fase3[0][0])}); chatCurrentId = null; renderChatPane();
            const input = document.getElementById('chat-input'); input.value = 'Hola desde mi WhatsApp';
            const btn = document.getElementById('chat-send-mine');
            btn.click();
            const out = [btn.textContent.trim(), window.__opened.map(([u]) => [new URL(u).searchParams.get('phone'), new URL(u).searchParams.get('text')]), input.value, input.disabled];
            chatNewResident = null; renderChatPane();
            return out;
        })()`);
        equal('el chat trae Mi WhatsApp: abre su WhatsApp con lo escrito y vacia la caja', chatMine, ['Mi WhatsApp', [[fase3[0][2], 'Hola desde mi WhatsApp']], '', false]);
        await oikos(`(() => { remSelected.clear(); remManualSetDest('web'); window.open = window.__realOpen; window.confirm = () => true; try { localStorage.removeItem('sisdel_rem_wa_destino'); } catch (e) {} })()`);
        // Con poca pantalla (o la pagina muy ampliada) la ventana se desplaza: se llega al progreso, a la lista y al boton Cerrar
        await oikos(`openReminders()`);
        const scrolling = await oikos(`(() => {
            const card = document.querySelector('#modal-reminders > div');
            const list = document.getElementById('reminders-list');
            const prev = card.style.maxHeight; card.style.maxHeight = '320px';
            const out = { overflow: getComputedStyle(card).overflowY, listShrink: getComputedStyle(list).flexShrink, scrolls: card.scrollHeight > card.clientHeight + 10 };
            card.scrollTop = card.scrollHeight;
            const box = card.getBoundingClientRect(), close = document.getElementById('btn-rem-close').getBoundingClientRect();
            out.closeReachable = close.bottom <= box.bottom + 1 && close.top >= box.top;
            card.scrollTop = 0;
            out.titleReachable = document.getElementById('title-modal-rem').getBoundingClientRect().top >= box.top;
            card.style.maxHeight = prev;
            return out;
        })()`);
        equal('con poca pantalla la ventana de Recordatorios se desplaza y se llega al boton Cerrar y de vuelta al titulo', scrolling, { overflow: 'auto', listShrink: '0', scrolls: true, closeReachable: true, titleReachable: true });

        // ───────── El estado de cuenta en PDF por WhatsApp (pedido del usuario el 2026-11-30) ─────────
        console.log('\nMensajes: el estado de cuenta en PDF a cada residente');
        {
        await page.evaluate(`(() => {
            window.__staged = []; window.__started = []; window.__ones = []; window.__tests = [];
            const wa = window.sisdelWhatsApp;
            wa.stage = async (d) => { window.__staged.push(d); return { ok: true, stored: d.files.length }; };
            wa.start = async (d) => { window.__started.push(d); return { ok: true, pending: d.items.length, skipped: 0, estimatedMinutes: 1 }; };
            wa.one = async (d) => { window.__ones.push(d); return { ok: true, sent: true, delivery: 'entregado', phoneTail: '1000' }; };
            wa.test = async (d) => { window.__tests.push(d); return { ok: true, sent: true, delivery: 'entregado', phoneTail: '1111' }; };
            window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 }, confirming: true };
        })()`);
        const estadoView = await oikos(`(async () => {
            remCampaign = null; paintReminderProgress(); await checkRemConnection(); setReminderMode('estado'); renderRemindersList('all');
            const d = (id) => document.getElementById(id); const hid = (id) => d(id).classList.contains('hidden');
            let saved = ''; try { saved = localStorage.getItem('sisdel_rem_modo') || ''; } catch (e) {}
            return { selected: d('rem-mode-estado').getAttribute('aria-checked'), box: !hid('rem-estado-box'), msgHidden: hid('rem-msg-box'), tplHidden: hid('rem-template-box'),
                manualHidden: hid('rem-manual'), garitaHidden: hid('rem-garita'), label: d('rem-send-all-label').textContent, preview: d('rem-estado-preview').textContent,
                rowButtons: [...document.querySelectorAll('#reminders-list button[onclick^="sendReminder("]')].slice(0, 1).map(b => b.textContent.trim()), mine: document.querySelectorAll('#reminders-list button[onclick^="sendReminderMine("]').length,
                n: reminderSendable(remShownList).length, first: remShownList[0] ? remShownList[0].name : '', saved, tabs: [!hid('tab-rem-all'), !hid('tab-rem-todos')] };
        })()`);
        equal('Estado de cuenta en PDF: se elige, tiene su recuadro y no ofrece Mi WhatsApp ni garita.app (no llevan archivos)', [estadoView.selected, estadoView.box, estadoView.msgHidden, estadoView.tplHidden, estadoView.manualHidden, estadoView.garitaHidden, estadoView.mine, estadoView.tabs], ['true', true, true, true, true, true, 0, [true, true]]);
        equal('el boton dice que se envia el PDF a todos y cada fila trae "Enviar PDF"', [estadoView.label, estadoView.rowButtons], [`Enviar el PDF a todos (${estadoView.n})`, ['Enviar PDF']]);
        record('el mensaje que acompana al PDF lleva el nombre del primero y la fecha de hoy', estadoView.preview.startsWith('Hola ' + estadoView.first + ', la administración de ') && /al \d\d\/\d\d\/\d{4}, en el archivo adjunto/.test(estadoView.preview), estadoView.preview);
        record('el estado de cuenta no se recuerda como tipo de mensaje (la ventana vuelve a abrir con texto)', estadoView.saved !== 'estado', estadoView.saved);
        await oikos(`(async () => { ecResidentId = 'u-ana'; window.confirm = () => true; await sendRemindersToAll(); })()`);
        const sentPdf = await page.evaluate(`({ staged: window.__staged, started: window.__started })`);
        const staged = sentPdf.staged.flatMap((c) => c.files);
        const started = sentPdf.started[0] || { items: [] };
        equal('arma el PDF de cada residente de la lista, los sube y crea UN envio de estado de cuenta con su tanda', [sentPdf.started.length, started.mode, sentPdf.staged.every((c) => c.batchId === started.filesBatch), staged.length, started.items.length], [1, 'estado', true, estadoView.n, estadoView.n]);
        equal('los archivos y los mensajes son de los mismos residentes, en el mismo orden', staged.map((f) => f.residentId), started.items.map((i) => i.residentId));
        const pdfs = staged.map((f) => Buffer.from(f.pdf, 'base64'));
        record('cada archivo es un PDF de verdad y con el nombre "Estado de cuenta <lote> <fecha>.pdf"', pdfs.every((b) => b.subarray(0, 5).toString('latin1') === '%PDF-' && b.length < 900 * 1024) && staged.every((f) => /^Estado de cuenta .+ \d\d-\d\d-\d{4}\.pdf$/.test(f.fileName)), JSON.stringify(staged.map((f) => f.fileName)));
        // Desde el diseno del 2026-12-02 el lote y el nombre van por separado (datos del residente y talon de pago)
        const names = await oikos(`remShownList.map(r => [String(r.id), [String(r.unit || ''), String(r.name || '')]])`);
        const nameOf = new Map(names);
        record('cada PDF es el estado de cuenta DE ese residente (lleva su lote y su nombre)', staged.every((f, i) => nameOf.get(f.residentId).filter(Boolean).every((t) => pdfs[i].toString('latin1').includes(t))), JSON.stringify(staged.map((f) => f.residentId)));
        equal('cada mensaje lleva solo el residente y su texto (sin la plantilla de Meta); el telefono lo pone el servidor', [...new Set(started.items.flatMap((i) => Object.keys(i)))].sort(), ['residentId', 'text']);
        equal('armar los PDF deja la ventana Estado de cuenta como estaba', await oikos(`ecResidentId`), 'u-ana');
        equal('al terminar se apaga el avance', await oikos(`[document.getElementById('rem-estado-prep').classList.contains('hidden'), remEstadoBusy]`), [true, false]);
        // Uno solo (boton Enviar PDF de su fila) y la prueba
        await oikos(`(async () => { const b = document.querySelector('#reminders-list button[onclick^="sendReminder("]'); await sendReminder(b.dataset.id); })()`);
        const ones = await page.evaluate(`window.__ones`);
        record('Enviar PDF de una fila manda a ese residente su PDF, como estado de cuenta', ones.length === 1 && ones[0].mode === 'estado' && Buffer.from(ones[0].pdf, 'base64').subarray(0, 5).toString('latin1') === '%PDF-' && /^Estado de cuenta /.test(ones[0].fileName) && ones[0].residentId === staged[0].residentId, JSON.stringify(ones.map((o) => [o.residentId, o.mode, o.fileName])));
        await oikos(`(async () => { const real = window.prompt; window.prompt = () => '55551111'; try { await sendReminderTest(); } finally { window.prompt = real; } })()`);
        const tests = await page.evaluate(`window.__tests`);
        record('la prueba lleva el PDF de ejemplo', tests.length === 1 && tests[0].mode === 'estado' && Buffer.from(tests[0].pdf, 'base64').subarray(0, 5).toString('latin1') === '%PDF-', JSON.stringify(tests.map((t) => [t.mode, t.fileName])));
        // Con el WhatsApp oficial de Meta: sin la plantilla estado_cuenta no se envia; con ella, el texto es el de la plantilla y van los datos
        await page.evaluate(`(() => { window.__staged.length = 0; window.__started.length = 0; window.__conn = { ok: true, connected: true, state: 'connected', message: '', queue: null, confirming: null, channel: 'meta', templates: { mora: null, general: null, estado: null }, meta: { cap: 220, used: 0, limit: 250, reserve: 30 } }; })()`);
        const noTpl = await oikos(`(async () => { await checkRemConnection(); const seen = []; const real = window.alert; window.alert = (m) => seen.push(String(m)); try { await sendRemindersToAll(); } finally { window.alert = real; } return { seen, info: document.getElementById('rem-estado-info').textContent }; })()`);
        record('con Meta y sin la plantilla del estado de cuenta: lo dice y no sube nada', /estado_cuenta/.test(noTpl.info) && noTpl.seen.length === 1 && /Falta la plantilla/.test(noTpl.seen[0]) && (await page.evaluate(`window.__staged.length + window.__started.length`)) === 0, JSON.stringify(noTpl));
        await page.evaluate(`(() => { window.__conn.templates.estado = { name: 'estado_cuenta', language: 'es', header: 'document', params: ['nombre', 'condominio', 'casa', 'fecha', 'saldo'], body: 'Hola {{1}}, la administración de {{2}} le envía el estado de cuenta de su propiedad {{3}} al {{4}}, en el archivo adjunto. Saldo pendiente: {{5}}. Si ya realizó su pago, se lo agradecemos y puede ignorar este mensaje.' }; })()`);
        await oikos(`(async () => { await checkRemConnection(); await sendRemindersToAll(); })()`);
        const metaSent = await page.evaluate(`window.__started[0] || null`);
        record('con la plantilla, cada residente va con sus datos (nombre, condominio, lote, fecha y saldo) para llenarla', !!metaSent && metaSent.mode === 'estado' && metaSent.items.every((i) => i.vars && i.vars.nombre && i.vars.casa !== undefined && /^\d\d\/\d\d\/\d{4}$/.test(i.vars.fecha) && /^Q/.test(i.vars.saldo)), JSON.stringify(metaSent && metaSent.items[0]));
        await oikos(`setReminderMode('mora')`);
        }

        // ───────── El marbete general del propietario (pedido del usuario el 2026-12-31) ─────────
        console.log('\nMensajes masivos y el menu del residente: el marbete general del propietario (sin placas)');
        {
        const R = (await import('../finanzas/sisdel-reportes.js')).default;
        const mbDocs = async () => (await db.collection('condominios').doc(CONDO).collection('marbetes_generales').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
        for (const d of await mbDocs()) await db.collection('condominios').doc(CONDO).collection('marbetes_generales').doc(d.id).delete();
        await page.evaluate(`(() => { window.__staged.length = 0; window.__started.length = 0; window.__ones.length = 0; window.__tests.length = 0; window.__conn = { ok: true, connected: true, state: 'authenticated', message: '', queue: { queued: 0 }, confirming: true }; })()`);
        // El PDF de ejemplo no crea nada (todavia no hay marbetes)
        const mbView = await oikos(`(async () => {
            remCampaign = null; paintReminderProgress(); await checkRemConnection(); setReminderMode('marbete'); renderRemindersList('all');
            const d = (id) => document.getElementById(id); const hid = (id) => d(id).classList.contains('hidden');
            const grid = d('rem-mode-grid').className;
            return { visible: !hid('rem-mode-marbete'), selected: d('rem-mode-marbete').getAttribute('aria-checked'), title: d('rem-estado-title').textContent.trim(), print: !hid('rem-marbete-print'),
                manualHidden: hid('rem-manual'), garitaHidden: hid('rem-garita'), box: !hid('rem-estado-box'), label: d('rem-send-all-label').textContent, preview: d('rem-estado-preview').textContent,
                rowButtons: [...document.querySelectorAll('#reminders-list button[onclick^="sendReminder("]')].slice(0, 1).map(b => b.textContent.trim()), mine: document.querySelectorAll('#reminders-list button[onclick^="sendReminderMine("]').length,
                n: reminderSendable(remShownList).length, first: remShownList[0] ? remShownList[0].name : '', four: /lg:grid-cols-4/.test(grid) };
        })()`);
        equal('Marbete general en PDF: el cuarto tipo sale (cuatro columnas), se elige, usa el recuadro del PDF con su titulo y "Descargar los de la lista", sin Mi WhatsApp ni garita.app',
            [mbView.visible, mbView.four, mbView.selected, mbView.box, mbView.title, mbView.print, mbView.manualHidden, mbView.garitaHidden, mbView.mine], [true, true, 'true', true, 'Marbete general en PDF', true, true, true, 0]);
        equal('el boton dice que se envia el marbete a todos y cada fila trae "Enviar PDF"', [mbView.label, mbView.rowButtons], [`Enviar el marbete a todos (${mbView.n})`, ['Enviar PDF']]);
        record('el mensaje que acompana al PDF es el del marbete general, con el nombre del primero', mbView.preview.startsWith('Hola ' + mbView.first + ', la administración de ') && /le envía el marbete general de su propiedad .* en el archivo adjunto\. Preséntelo en la garita/.test(mbView.preview), mbView.preview);
        await oikos(`(async () => { remEstadoSample(); await new Promise((r) => setTimeout(r, 400)); })()`);
        equal('el PDF de ejemplo no crea ningun marbete', (await mbDocs()).length, 0);
        // Enviar a todos: crea los codigos que faltan, arma el PDF de cada uno y crea UN envio del marbete general con su tanda
        await oikos(`(async () => { window.confirm = () => true; await sendRemindersToAll(); })()`);
        const sentMb = await page.evaluate(`({ staged: window.__staged, started: window.__started })`);
        const stagedMb = sentMb.staged.flatMap((c) => c.files);
        const startedMb = sentMb.started[0] || { items: [] };
        equal('crea UN envio del marbete general con su tanda y un PDF por residente', [sentMb.started.length, startedMb.mode, sentMb.staged.every((c) => c.batchId === startedMb.filesBatch), stagedMb.length, startedMb.items.length], [1, 'marbete', true, mbView.n, mbView.n]);
        const created = await mbDocs();
        const ids = stagedMb.map((f) => f.residentId);
        const residents = new Map((await oikos(`Store.get('residents').map(r => [String(r.id), { name: String(r.name || ''), propietario: String(r.propietario || ''), unit: String(r.unit || '') }])`)));
        record('cada residente de la lista queda con UN marbete general vigente: codigo PRO + 9, su lote y un nombre y un apellido (del propietario o del residente)',
            ids.every((id) => { const own = created.filter((x) => x.userId === id && x.active); const r = residents.get(id); return own.length === 1 && R.OWNER_CODE_RE.test(own[0].code) && own[0].id === own[0].code && own[0].unit === r.unit && own[0].label === (R.ownerShortName(r.propietario.trim() || r.name) || 'Propietario') && own[0].condominioId === CONDO; }),
            JSON.stringify(created.slice(0, 3)));
        const pdfsMb = stagedMb.map((f) => Buffer.from(f.pdf, 'base64').toString('latin1'));
        record('cada PDF es un PDF de verdad, "Marbete general <lote>.pdf", sin placas: lleva MARBETE GENERAL, LOTE y su nombre corto',
            pdfsMb.every((b) => b.startsWith('%PDF-')) && stagedMb.every((f) => /^Marbete general .+\.pdf$/.test(f.fileName)) && pdfsMb.every((b, i) => b.includes('MARBETE GENERAL') && !b.includes('MARBETE VEHICULAR') && b.includes(created.find((x) => x.userId === ids[i] && x.active).label.split(' ')[0])),
            JSON.stringify(stagedMb.map((f) => f.fileName).slice(0, 3)));
        // Otra vez: no se crean codigos nuevos (cada uno conserva el suyo)
        await page.evaluate(`(() => { window.__staged.length = 0; window.__started.length = 0; })()`);
        await oikos(`(async () => { await sendRemindersToAll(); })()`);
        equal('al volver a enviar cada residente conserva su codigo (no se crean otros)', (await mbDocs()).length, created.length);
        // Uno solo (boton Enviar PDF de su fila) y la prueba
        await oikos(`(async () => { const b = document.querySelector('#reminders-list button[onclick^="sendReminder("]'); await sendReminder(b.dataset.id); })()`);
        const onesMb = await page.evaluate(`window.__ones.filter((o) => o.mode === 'marbete')`);
        record('Enviar PDF de una fila manda a ese residente su marbete general', onesMb.length === 1 && Buffer.from(onesMb[0].pdf, 'base64').subarray(0, 5).toString('latin1') === '%PDF-' && /^Marbete general /.test(onesMb[0].fileName), JSON.stringify(onesMb.map((o) => o.fileName)));
        await oikos(`(async () => { const real = window.prompt; window.prompt = () => '55551111'; try { await sendReminderTest(); } finally { window.prompt = real; } })()`);
        const testsMb = await page.evaluate(`window.__tests.filter((t) => t.mode === 'marbete')`);
        record('la prueba lleva el marbete general de ejemplo', testsMb.length === 1 && Buffer.from(testsMb[0].pdf, 'base64').subarray(0, 5).toString('latin1') === '%PDF-', JSON.stringify(testsMb.map((t) => t.fileName)));
        // Descargar los de la lista para imprimir: un solo PDF de hojas de oficio
        const printAll = await oikos(`(async () => {
            const real = marbetePdf; let got = null;
            marbetePdf = async (d, m) => { const doc = await real(d, m); if (doc) { got = { mode: m, pages: doc.internal.getNumberOfPages(), items: d.cards[0].items.length, text: doc.output() }; doc.save = () => {}; } return doc; };
            try { window.confirm = () => true; await remMarbetePrintAll(); } finally { marbetePdf = real; }
            return got && { mode: got.mode, pages: got.pages, items: got.items, general: got.text.includes('MARBETE GENERAL'), footer: got.text.includes('Marbetes generales') };
        })()`);
        equal('Descargar los de la lista: un PDF de hojas (9 por hoja) con todos los marbetes generales de la lista', printAll && [printAll.mode, printAll.items, printAll.pages, printAll.general, printAll.footer], ['sheet', mbView.n, Math.ceil(mbView.n / 9), true, true]);
        await oikos(`setReminderMode('mora')`);
        // El menu del residente: su ventana, corregir el nombre y otro codigo
        const someone = ids[0];
        const win = await oikos(`(async () => {
            closeModal('modal-reminders'); openOwnerMarbete(${JSON.stringify(someone)}); await new Promise((r) => setTimeout(r, 600));
            const body = document.getElementById('omm-body');
            return { open: !document.getElementById('modal-owner-marbete').classList.contains('hidden-section'), card: !!body.querySelector('.mbc.owner'), band: (body.querySelector('.mbc-band') || {}).textContent || '', name: (body.querySelector('.mbc-name') || {}).textContent || '', qr: !!body.querySelector('.mbc-qr svg'), actions: !document.getElementById('omm-actions').classList.contains('hidden'), label: (document.getElementById('omm-label') || {}).value };
        })()`);
        const mine = created.find((x) => x.userId === someone && x.active);
        equal('la ventana "Marbete general" del residente: su tarjeta sin placas (LOTE en la franja), el QR, el nombre corto y las salidas', [win.open, win.card, win.band, win.name, win.qr, win.actions, win.label], [true, true, !mine.unit ? 'SIN LOTE' : /^(casa|lote)\b/i.test(mine.unit) ? mine.unit.toUpperCase() : 'LOTE ' + mine.unit, mine.label, true, true, mine.label]);
        await oikos(`(async () => { document.getElementById('omm-label').value = 'Ana Ejemplo'; await ownerMarbeteSaveName(); })()`);
        const renamed = (await mbDocs()).find((x) => x.id === mine.id);
        equal('corregir el nombre lo guarda a mano (labelManual) en el mismo codigo, con quien lo cambio', [renamed.label, renamed.labelManual, renamed.active, typeof renamed.updatedById === 'string' && renamed.updatedById.length > 0], ['Ana Ejemplo', true, true, true]);
        await oikos(`(async () => { window.confirm = () => true; await ownerMarbeteReplace(); })()`);
        const after = (await mbDocs()).filter((x) => x.userId === someone);
        const old = after.find((x) => x.id === mine.id), fresh = after.find((x) => x.active);
        equal('Generar otro codigo: el anterior queda anulado (apunta al nuevo) y el nuevo conserva el nombre corregido; nada se borra',
            [after.length, old.active, old.replacedBy === (fresh && fresh.id), fresh && fresh.label, fresh && fresh.labelManual, fresh && R.OWNER_CODE_RE.test(fresh.id)], [2, false, true, 'Ana Ejemplo', true, true]);
        await oikos(`closeModal('modal-owner-marbete')`);
        // Si el lote del residente cambia, la ventana lo dice y "Poner al dia" lo corrige en el mismo codigo (abrirla no escribe nada)
        await db.collection('condominios').doc(CONDO).collection('marbetes_generales').doc(fresh.id).update({ unit: 'X-9' });
        const stale = await oikos(`(async () => {
            for (let i = 0; i < 50 && (ownerMarbeteMap.get(${JSON.stringify(someone)}) || {}).unit !== 'X-9'; i++) await new Promise((r) => setTimeout(r, 100));
            await new Promise((r) => setTimeout(r, 400));   // closeModal esconde la ventana 300 ms despues: abrirla antes la dejaria escondida
            openOwnerMarbete(${JSON.stringify(someone)}); await new Promise((r) => setTimeout(r, 300));
            const shown = !!document.getElementById('omm-stale');
            await ownerMarbeteRefresh(); await new Promise((r) => setTimeout(r, 300));
            const gone = !document.getElementById('omm-stale');
            closeModal('modal-owner-marbete');
            return { shown, gone };
        })()`);
        const refreshed = (await mbDocs()).find((x) => x.id === fresh.id);
        equal('si cambia el lote del residente, la ventana lo avisa y "Poner al dia" lo corrige en el mismo codigo', [stale.shown, stale.gone, refreshed.unit, refreshed.active, refreshed.label], [true, true, residents.get(someone).unit, true, 'Ana Ejemplo']);
        // Un residente que no esta en la lista de envio: su ventana ofrece generarlo
        const none = await oikos(`(async () => {
            const r = Store.get('residents').find((x) => !ownerMarbeteOf(x));
            if (!r) return null;
            openOwnerMarbete(r.id); await new Promise((res) => setTimeout(res, 300));
            const gen = !!document.getElementById('omm-generate');
            await ownerMarbeteGenerate(); await new Promise((res) => setTimeout(res, 300));
            const card = !!document.querySelector('#omm-body .mbc.owner');
            closeModal('modal-owner-marbete');
            return { id: String(r.id), gen, card };
        })()`);
        record('sin marbete, la ventana ofrece "Generar marbete general" y al generarlo sale la tarjeta', none === null || (none.gen && none.card && (await mbDocs()).some((x) => x.userId === none.id && x.active)), JSON.stringify(none));
        }

        // Lo deja como estaba
        await oikos(`(() => { Store.get = window.__origGet; window.confirm = window.__realConfirm; closeModal('modal-reminders'); try { localStorage.removeItem('sisdel_rem_modo'); } catch (e) {} })()`);
        await page.evaluate(`(() => { window.sisdelWhatsApp = window.__realWa; })()`);

        console.log('\nPagos: una boleta no se repite y se ve el saldo del residente');
        await oikos(`(() => { window.__real = { alert: window.alert, confirm: window.confirm }; window.__alerts = []; window.__confirms = []; window.__confirmAnswer = true; window.alert = (m) => { window.__alerts.push(String(m)); }; window.confirm = (m) => { window.__confirms.push(String(m)); return window.__confirmAnswer; }; navigate('accounting'); openModal('modal-income'); })()`);
        equal('al abrir el ingreso no hay saldo ni aviso de boleta y Registrar esta encendido', await oikos(`[document.getElementById('inc-balance-box').classList.contains('hidden'), document.getElementById('inc-doc-msg').classList.contains('hidden'), document.getElementById('btn-inc-reg').disabled]`), [true, true, false]);
        const bal = await oikos(`(() => { document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts(); const r = Store.get('residents').find((x) => x.id === 'u-ana'); const o = sisdelOwedOf(r); return [!document.getElementById('inc-balance-box').classList.contains('hidden'), document.getElementById('inc-bal-label').textContent, document.getElementById('inc-bal-total').textContent === formatMoney(o.total), o.total > 0]; })()`);
        equal('al elegir al residente se ve lo que debe (el mismo total que en Residentes y los reportes)', bal, [true, 'Debe', true, true]);
        equal('al escribir el monto dice como quedaria', await oikos(`(() => { document.getElementById('inc-amount').value = '100'; renderIncomeBalance(); const r = Store.get('residents').find((x) => x.id === 'u-ana'); const left = Math.round((residentShownBalance(r).shown + 100) * 100) / 100; const t = document.getElementById('inc-bal-after'); return [!t.classList.contains('hidden'), t.textContent === (left < -0.004 ? 'Con este pago quedaría debiendo ' + formatMoney(-left) : left > 0.004 ? 'Con este pago queda un saldo a favor de ' + formatMoney(left) : 'Con este pago queda al día')]; })()`), [true, true]);
        equal('Poner el total llena el monto con todo lo que debe y la nota dice que queda al dia', await oikos(`(() => { document.getElementById('inc-bal-fill').click(); const r = Store.get('residents').find((x) => x.id === 'u-ana'); return [document.getElementById('inc-amount').value === sisdelOwedOf(r).total.toFixed(2), document.getElementById('inc-bal-after').textContent]; })()`), [true, 'Con este pago queda al día']);
        equal('la boleta se compara sin importar mayusculas, espacios, guiones ni ceros a la izquierda', await oikos(`[normDocNum('B-123'), normDocNum('b 123'), normDocNum('0123'), normDocNum('00'), normDocNum('')]`), ['B123', 'B123', '123', '0', '']);
        // Un pago con su boleta
        // Desde el 2026-12-02 el pago pregunta a la nube por su documento antes de guardarse: se espera esa respuesta
        const waitDocCheck = () => oikos(`(async () => { for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25)); return incDocCloudBusy; })()`);
        const payWith = (resident, doc, amount) => `(async () => { openModal('modal-income'); document.getElementById('inc-resident').value = '${resident}'; updateIncomeConcepts(); document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Pago de prueba'; document.getElementById('inc-amount').value = '${amount}'; document.getElementById('inc-receipt-num').value = '${doc}'; checkIncomeDoc(); handleTransactionSubmit({ preventDefault() {} }, 'income'); for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25)); })()`;
        const paymentsNow = () => oikos(`Store.get('transactions').filter((t) => t.type === 'income').length`);
        const p0 = await paymentsNow();
        await oikos(payWith('u-maria', 'BOL-77', 40));
        equal('una boleta nueva se registra', [await paymentsNow(), await oikos(`Store.get('transactions').some((t) => t.type === 'income' && t.docNum === 'BOL-77' && t.amount === 40)`)], [p0 + 1, true]);
        const dupShown = await oikos(`(() => { openModal('modal-income'); document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts(); document.getElementById('inc-receipt-num').value = ' bol 77 '; checkIncomeDoc(); const m = document.getElementById('inc-doc-msg'); return [!m.classList.contains('hidden'), m.textContent, document.getElementById('btn-inc-reg').disabled]; })()`);
        record('la misma boleta (escrita distinto) avisa quien la tiene y apaga Registrar', dupShown[0] && dupShown[1].includes('Esta boleta ya está registrada') && dupShown[1].includes('Q40.00') && dupShown[2] === true, JSON.stringify(dupShown));
        await oikos(`(() => { window.__alerts.length = 0; document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Otro pago'; document.getElementById('inc-amount').value = '15'; handleTransactionSubmit({ preventDefault() {} }, 'income'); })()`);
        equal('al guardar con una boleta repetida no se crea nada y avisa', [await paymentsNow(), (await oikos(`window.__alerts`)).some((m) => m.includes('Esta boleta ya está registrada'))], [p0 + 1, true]);
        equal('la boleta de un pago anulado se puede registrar otra vez', await oikos(`findDuplicateDoc('TRF-0001') === null`), true);
        await oikos(payWith('u-ana', 'BOL-78', 25));
        equal('otra boleta del mismo residente se registra y el boton Registrar queda apagado hasta abrir el formulario', [await paymentsNow(), await oikos(`document.getElementById('btn-inc-reg').disabled`)], [p0 + 2, true]);
        // Un pago igual (mismo residente y monto) con otra boleta, hace un momento, pide confirmar
        await oikos(`(() => { window.__confirms.length = 0; window.__confirmAnswer = false; document.getElementById('inc-receipt-num').value = 'BOL-79'; handleTransactionSubmit({ preventDefault() {} }, 'income'); })()`);
        equal('un pago igual de hace un momento pide confirmar y, si se dice que no, no se registra', [await paymentsNow(), (await oikos(`window.__confirms`)).length === 1 && (await oikos(`window.__confirms[0]`)).includes('Ya se registró un pago de Q25.00')], [p0 + 2, true]);
        await oikos(`(() => { window.__confirmAnswer = true; handleTransactionSubmit({ preventDefault() {} }, 'income'); })()`);
        await waitDocCheck();
        equal('si se confirma, se registra (y despues de comprobar en la nube no se vuelve a preguntar)', [await paymentsNow(), await oikos(`window.__confirms.length`)], [p0 + 3, 2]);
        // El No. de documento es OBLIGATORIO y tiene que ser un numero de verdad (pedido del usuario el 2026-12-02)
        const tryDoc = (doc) => oikos(`(async () => {
            openModal('modal-income'); document.getElementById('inc-resident').value = 'u-maria'; updateIncomeConcepts();
            document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Pago sin documento';
            document.getElementById('inc-amount').value = '11'; setIncTab('detalle'); document.getElementById('inc-receipt-num').value = ${JSON.stringify(doc)};
            const before = Store.get('transactions').length; window.__alerts.length = 0;
            handleTransactionSubmit({ preventDefault() {} }, 'income');
            for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
            const m = document.getElementById('inc-doc-msg');
            return [Store.get('transactions').length - before, m.classList.contains('hidden') ? '' : m.textContent, !document.getElementById('inc-pane-pago').classList.contains('hidden'), document.getElementById('inc-doc-help').classList.contains('hidden'), document.getElementById('btn-inc-reg').disabled];
        })()`);
        equal('sin documento no se registra: lo dice bajo el campo y vuelve a la pestana Pago (Registrar sigue encendido)', await tryDoc(''), [0, 'Escriba el número de la boleta o del documento del pago: es obligatorio.', true, true, false]);
        const sn = await tryDoc('S/N');
        record('"S/N" no sirve: el documento debe llevar cifras', sn[0] === 0 && sn[1].includes('debe llevar cifras'), JSON.stringify(sn));
        const zero = await tryDoc('0');
        record('"0" (como en Delco II) no sirve: no parece un documento', zero[0] === 0 && zero[1].includes('no parece un documento'), JSON.stringify(zero));
        equal('al corregirlo el aviso se quita al escribir', await oikos(`(() => { document.getElementById('inc-receipt-num').value = 'REC-4455'; checkIncomeDoc(); return [document.getElementById('inc-doc-msg').classList.contains('hidden'), document.getElementById('inc-doc-help').classList.contains('hidden')]; })()`), [true, false]);
        equal('al abrir el formulario el campo dice que es obligatorio y no avisa nada hasta salir de el con algo escrito o intentar registrar', await oikos(`(() => { openModal('modal-income'); const el = document.getElementById('inc-receipt-num'); el.value = '1'; checkIncomeDoc(); const typing = document.getElementById('inc-doc-msg').classList.contains('hidden'); checkIncomeDoc(true); return [el.placeholder, typing, document.getElementById('inc-doc-msg').classList.contains('hidden')]; })()`), ['No. de boleta o documento (obligatorio)', true, false]);
        // La nube: un documento que otro equipo acaba de registrar (el puente se simula) no se registra otra vez
        const cloudDup = await oikos(`(async () => {
            const real = window.parent.sisdelDocCheck;
            window.parent.sisdelDocCheck = { find: async () => [{ id: 'otro-equipo', type: 'income', deleted: false, docNum: 'NUBE-555', resiId: 'u-ana', amount: 10, date: new Date().toISOString(), receiptNum: 'AN0999' }] };
            try {
                openModal('modal-income'); document.getElementById('inc-resident').value = 'u-maria'; updateIncomeConcepts();
                document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Pago con boleta de otro equipo';
                document.getElementById('inc-amount').value = '12'; document.getElementById('inc-receipt-num').value = 'nube 555';
                const before = Store.get('transactions').length; window.__alerts.length = 0;
                handleTransactionSubmit({ preventDefault() {} }, 'income');
                const asked = incDocCloudBusy;
                for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
                const m = document.getElementById('inc-doc-msg');
                return [asked, Store.get('transactions').length - before, window.__alerts.some((a) => a.includes('Esta boleta ya está registrada')), m.textContent.includes('Q10.00'), document.getElementById('btn-inc-reg').disabled];
            } finally { window.parent.sisdelDocCheck = real; }
        })()`);
        equal('antes de guardar pregunta a la nube; si otro equipo ya registro ese documento, no se registra, avisa quien lo tiene y apaga Registrar', cloudDup, [true, 0, true, true, true]);
        // Sin conexion no se sabe: se pregunta si se registra igual
        const offline = await oikos(`(async () => {
            const real = window.parent.sisdelDocCheck;
            window.parent.sisdelDocCheck = { find: async () => { throw new Error('sin red'); } };
            const count = () => Store.get('transactions').filter((t) => t.type === 'income').length;
            const wait = async () => { for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25)); };
            try {
                openModal('modal-income'); document.getElementById('inc-resident').value = 'u-maria'; updateIncomeConcepts();
                document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Pago sin conexion';
                document.getElementById('inc-amount').value = '13'; document.getElementById('inc-receipt-num').value = 'SINRED-001';
                const before = count(); window.__confirms.length = 0; window.__confirmAnswer = false;
                handleTransactionSubmit({ preventDefault() {} }, 'income'); await wait();
                const no = [count() - before, window.__confirms.some((c) => c.includes('No se pudo comprobar en la nube'))];
                window.__confirmAnswer = true;
                handleTransactionSubmit({ preventDefault() {} }, 'income'); await wait();
                const t = Store.get('transactions').filter((x) => x.type === 'income' && x.docNum === 'SINRED-001').pop();
                return no.concat([count() - before, t ? t.docKey : null]);
            } finally { window.parent.sisdelDocCheck = real; window.__confirmAnswer = true; }
        })()`);
        equal('sin conexion pregunta si se registra igual: si no, nada; si si, se registra con la clave de su documento', offline, [0, true, 1, 'SINRED001']);
        equal('al abrir el formulario otra vez el boton Registrar vuelve a estar encendido y no hay saldo ni aviso', await oikos(`(() => { openModal('modal-income'); return [document.getElementById('btn-inc-reg').disabled, document.getElementById('inc-balance-box').classList.contains('hidden'), document.getElementById('inc-doc-msg').classList.contains('hidden')]; })()`), [false, true, true]);
        await oikos(`(() => { closeModal('modal-income'); closeModal('modal-voucher-options'); window.alert = window.__real.alert; window.confirm = window.__real.confirm; })()`);
        await idle();
        equal('la nube (el puente de verdad) encuentra el pago por la clave de su documento, escrita como se escriba', await oikos(`(async () => (await window.parent.sisdelDocCheck.find(normDocNum(' b.o.l 77 '))).filter((t) => t.type === 'income' && !t.deleted).map((t) => t.docNum))()`), ['BOL-77']);
        equal('en la nube el pago guarda la clave de su documento (docKey)', ((await txRef((await oikos(`Store.get('transactions').find((t) => t.docNum === 'BOL-77').id`))).get()).data() || {}).docKey, 'BOL77');

        console.log('\nEstado de cuenta desde el pago (boton del Ingreso y bloque del comprobante)');
        await oikos(`(() => { window.__real = { alert: window.alert, open: window.open, jsPdfSave: window.jspdf && window.jspdf.jsPDF.API.save }; window.__alerts = []; window.__opened = []; window.alert = (m) => { window.__alerts.push(String(m)); }; window.open = (u) => { window.__opened.push(String(u)); return { document: { write(h) { window.__printed = h; }, close() {} }, focus() {}, print() {} }; }; navigate('accounting'); openModal('modal-income'); document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts(); })()`);
        await oikos(`(() => { window.__waCalls = []; window.__realWa = window.parent.sisdelWhatsApp; window.__realConfirm = window.confirm; window.__realConn = remConn; window.confirm = () => true; window.parent.sisdelWhatsApp = Object.assign({}, window.__realWa, { status: async () => (${FAKE_WA_STATUS}), one: async (p) => { window.__waCalls.push(p); return { ok: true, sent: true, delivery: null }; } }); remConn = null; })()`);
        const ecShown = (id) => `(() => { const el = document.getElementById('${id}'); return !!el && !el.closest('.hidden') && !el.closest('.hidden-section') && getComputedStyle(el).display !== 'none'; })()`;
        equal('al elegir al residente se ve el boton Estado de cuenta junto al saldo, con su menu cerrado', [await oikos(ecShown('inc-ec-btn')), await oikos(ecShown('inc-ec-menu'))], [true, false]);
        equal('el boton abre el menu con Mostrar, Enviar por WhatsApp, Imprimir y Descargar PDF', await oikos(`(() => { document.getElementById('inc-ec-btn').click(); const m = document.getElementById('inc-ec-menu'); return [!m.classList.contains('hidden'), document.getElementById('inc-ec-btn').getAttribute('aria-expanded'), [...m.querySelectorAll('button')].map((b) => b.textContent.trim())]; })()`), [true, 'true', ['Mostrar estado de cuenta', 'Enviar por WhatsApp', 'Imprimir', 'Descargar PDF']]);
        equal('el menu queda dentro de la pantalla (no se corta a la derecha ni abajo)', await oikos(`(() => { const r = document.getElementById('inc-ec-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), true);
        equal('un clic fuera del menu lo cierra, y Escape tambien', await oikos(`(() => { document.getElementById('inc-bal-total').click(); const a = document.getElementById('inc-ec-menu').classList.contains('hidden'); document.getElementById('inc-ec-btn').click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return [a, document.getElementById('inc-ec-menu').classList.contains('hidden'), document.getElementById('inc-ec-btn').getAttribute('aria-expanded'), !document.getElementById('modal-income').classList.contains('hidden-section')]; })()`), [true, true, 'false', true]);
        const waQuick = await oikos(`(async () => { window.__opened.length = 0; window.__waCalls.length = 0; document.getElementById('inc-ec-btn').click(); document.querySelector('#inc-ec-menu button[onclick="ecQuickWhatsApp(\\'inc\\')"]').click(); for (let i = 0; i < 150 && !window.__waCalls.length; i++) await new Promise((r) => setTimeout(r, 20)); const c = window.__waCalls[0] || {}; return [c.residentId || '', c.mode || '', String(c.pdf || '').slice(0, 7), document.getElementById('inc-ec-menu').classList.contains('hidden'), document.getElementById('modal-estado-cuenta').classList.contains('hidden-section'), !document.getElementById('modal-income').classList.contains('hidden-section'), ecResidentId, window.__opened.length]; })()`);
        record('Enviar por WhatsApp manda el PDF del estado de cuenta del residente elegido por el WhatsApp oficial de garita.app, sin salir del pago', waQuick[0] === 'u-ana' && waQuick[1] === 'estado' && waQuick[2] === 'JVBERi0' && waQuick[3] && waQuick[4] && waQuick[5] && waQuick[6] === 'u-ana' && waQuick[7] === 0, JSON.stringify(waQuick));
        const printedQuick = await oikos(`(() => { window.__printed = ''; ecQuickPrint('inc'); return [window.__printed, document.getElementById('ec-date-from').value === new Date().getFullYear() + '-01-01']; })()`);
        record('Imprimir abre la impresion del estado de cuenta: solo las cuotas pendientes y lo que debe hoy', /ESTADO DE CUENTA/.test(printedQuick[0]) && printedQuick[0].includes('Ana') && printedQuick[0].includes('Cuotas pendientes de pago al') && !/Movimientos del per/.test(printedQuick[0]) && printedQuick[1], String(printedQuick[0]).slice(0, 120));
        const pdfQuick = await oikos(`(() => { const api = window.jspdf.jsPDF.API; let out = { pages: 0, name: '' }; api.save = function (n) { out = { pages: this.getNumberOfPages(), name: n }; return this; }; ecQuickPDF('inc'); return out; })()`);
        record('Descargar PDF genera el PDF del estado de cuenta del residente', pdfQuick.pages >= 1 && /^Estado_Cuenta_/.test(pdfQuick.name), JSON.stringify(pdfQuick));
        const viewQuick = await oikos(`(() => { ecQuickView('inc'); const ec = document.getElementById('modal-estado-cuenta'); return [!ec.classList.contains('hidden-section'), document.getElementById('ec-resident-info').textContent.includes('Ana'), !document.getElementById('modal-income').classList.contains('hidden-section')]; })()`);
        equal('Mostrar abre la ventana Estado de cuenta encima del pago, sin cerrarlo', viewQuick, [true, true, true]);
        await sleep(350);
        equal('la ventana Estado de cuenta queda encima del pago (es la que recibe los clics)', await oikos(`(() => { const box = document.querySelector('#modal-estado-cuenta > div').getBoundingClientRect(); const at = document.elementFromPoint(box.left + box.width / 2, box.top + 40); return !!at && !!at.closest('#modal-estado-cuenta'); })()`), true);
        equal('al cerrar el estado de cuenta el pago sigue como estaba (el mismo residente elegido)', await oikos(`(() => { closeModal('modal-estado-cuenta'); return [document.getElementById('inc-resident').value, !document.getElementById('modal-income').classList.contains('hidden-section')]; })()`), ['u-ana', true]);
        equal('sin residente elegido no se envia nada y pide elegirlo', await oikos(`(() => { openModal('modal-income'); window.__alerts.length = 0; window.__opened.length = 0; ecQuickWhatsApp('inc'); return [window.__opened.length, window.__alerts[0] || '']; })()`), [0, 'Elija primero al residente.']);
        // El comprobante que sale al registrar el pago ofrece el estado de cuenta ya con ese pago
        await oikos(`(async () => { document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts(); document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Pago con estado de cuenta'; document.getElementById('inc-amount').value = '12.34'; document.getElementById('inc-receipt-num').value = 'EC-QUICK-1'; checkIncomeDoc(); handleTransactionSubmit({ preventDefault() {} }, 'income'); for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25)); })()`);
        await sleep(500);
        equal('el comprobante del pago muestra el bloque del estado de cuenta con el residente', [await oikos(ecShown('voucher-ec')), await oikos(`document.getElementById('voucher-ec-who').textContent.includes('Ana')`)], [true, true]);
        // Sale la vista Cuotas pendientes: lo que debe DESPUES de este pago (el total de Residentes, que ya lo descuenta)
        const waVoucher = await oikos(`(async () => { window.__opened.length = 0; window.__waCalls.length = 0; ecQuickWhatsApp('voucher'); for (let i = 0; i < 150 && !window.__waCalls.length; i++) await new Promise((r) => setTimeout(r, 20)); const c = window.__waCalls[0] || {}; const owed = sisdelOwedOf(Store.get('residents').find((r) => r.id === 'u-ana')).total; return [(c.vars && c.vars.saldo) || '', ecResidentId, !document.getElementById('modal-voucher-options').classList.contains('hidden-section'), formatMoney(owed), ecView, c.residentId || '', window.__opened.length, String(c.pdf || '').slice(0, 7)]; })()`);
        record('desde el comprobante, WhatsApp manda por el WhatsApp oficial lo que debe ya con ese pago (cuotas pendientes), y el comprobante sigue abierto', waVoucher[0] === waVoucher[3] && waVoucher[1] === 'u-ana' && waVoucher[2] && waVoucher[4] === 'pending' && waVoucher[5] === 'u-ana' && waVoucher[6] === 0 && waVoucher[7] === 'JVBERi0', JSON.stringify(waVoucher));
        equal('desde el comprobante, Mostrar cierra el comprobante y abre el estado de cuenta', await oikos(`(() => { ecQuickView('voucher'); return [document.getElementById('modal-voucher-options').classList.contains('hidden-section') || document.getElementById('modal-voucher-options').classList.contains('opacity-0'), !document.getElementById('modal-estado-cuenta').classList.contains('hidden-section')]; })()`), [true, true]);
        await oikos(`closeModal('modal-estado-cuenta')`);
        equal('el comprobante de un egreso no ofrece estado de cuenta', await oikos(`(() => { const realGet = Store.get; Store.get = (k) => (k === 'transactions' ? realGet(k).concat([{ id: 'egreso-de-prueba', type: 'expense', concept: 'Reparaciones', amount: 10, date: new Date().toISOString() }]) : realGet(k)); try { openVoucherOptions('egreso-de-prueba'); return [!document.getElementById('modal-voucher-options').classList.contains('hidden-section'), document.getElementById('voucher-ec').classList.contains('hidden')]; } finally { Store.get = realGet; } })()`), [true, true]);
        await oikos(`(() => { closeModal('modal-voucher-options'); closeModal('modal-income'); window.parent.sisdelWhatsApp = window.__realWa; window.confirm = window.__realConfirm; remConn = window.__realConn; window.alert = window.__real.alert; window.open = window.__real.open; if (window.__real.jsPdfSave) window.jspdf.jsPDF.API.save = window.__real.jsPdfSave; })()`);
        await idle();

        console.log('\nPrivilegios de gerente: la fecha del pago');
        await oikos(`(() => { window.__real = { alert: window.alert }; window.__alerts = []; window.alert = (m) => { window.__alerts.push(String(m)); }; navigate('accounting'); openModal('modal-income'); })()`);
        const todayKey = await oikos(`localDayKey(new Date())`);
        equal('el administrador ve la fecha del pago, en hoy y sin poder pasar de hoy', await oikos(`(() => { const el = document.getElementById('inc-date'); return [getComputedStyle(document.getElementById('inc-date-wrap')).display !== 'none', el.value, el.max]; })()`), [true, todayKey, todayKey]);
        const threeDaysAgo = await oikos(`localDayKey(new Date(Date.now() - 3 * 86400000))`);
        const dateHint = await oikos(`(() => { document.getElementById('inc-resident').value = 'u-maria'; updateIncomeConcepts(); document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Pago con fecha cambiada'; document.getElementById('inc-amount').value = '33'; document.getElementById('inc-receipt-num').value = 'FECHA-1'; document.getElementById('inc-date').value = '${threeDaysAgo}'; checkIncomeDate(); const m = document.getElementById('inc-date-msg'); return [!m.classList.contains('hidden'), m.textContent]; })()`);
        record('al elegir otro dia avisa que la mora se calcula hasta ese dia', dateHint[0] && /quedará con fecha/.test(dateHint[1]) && /mora/.test(dateHint[1]), JSON.stringify(dateHint));
        await oikos(`handleTransactionSubmit({ preventDefault() {} }, 'income')`);
        await waitDocCheck();
        const backTx = await oikos(`(() => { const t = Store.get('transactions').find((x) => x.docNum === 'FECHA-1'); return t ? { id: t.id, date: t.date, day: localDayKey(t.date), hour: new Date(t.date).getHours(), created: localDayKey(t.created_at), changed: txDateChanged(t) } : null; })()`);
        equal('el pago queda con esa fecha (a mediodia), registrado hoy', backTx && [backTx.day, backTx.hour, backTx.created, backTx.changed], [threeDaysAgo, 12, todayKey, true]);
        equal('se guarda en la nube (el administrador puede cambiar la fecha)', await idle(), 'ok');
        equal('la nube tiene la fecha elegida', backTx && ((await txRef(backTx.id).get()).data() || {}).date, backTx && backTx.date);
        equal('el detalle del movimiento dice que la fecha se cambio al registrarlo', await oikos(`(() => { closeModal('modal-voucher-options'); openTxDetail(${JSON.stringify(backTx && backTx.id)}); return document.getElementById('tx-detail-body').textContent.includes('Fecha del pago cambiada al registrarlo'); })()`), true);
        const paysBefore = await oikos(`Store.get('transactions').filter((t) => t.type === 'income').length`);
        const future = await oikos(`(() => { closeModal('modal-tx-detail'); window.__alerts.length = 0; openModal('modal-income'); document.getElementById('inc-resident').value = 'u-maria'; updateIncomeConcepts(); document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_OLDEST} document.getElementById('inc-concept-custom').value = 'Pago a futuro'; document.getElementById('inc-amount').value = '7'; document.getElementById('inc-receipt-num').value = 'FUTURO-1'; document.getElementById('inc-date').value = localDayKey(new Date(Date.now() + 2 * 86400000)); handleTransactionSubmit({ preventDefault() {} }, 'income'); return [Store.get('transactions').filter((t) => t.type === 'income').length, window.__alerts[0] || '']; })()`);
        equal('una fecha posterior a hoy no se registra y avisa', future, [paysBefore, 'La fecha del pago no puede ser posterior a hoy.']);
        const todayTx = await oikos(`(async () => { document.getElementById('inc-date').value = localDayKey(new Date()); document.getElementById('inc-receipt-num').value = 'FECHA-HOY-1'; handleTransactionSubmit({ preventDefault() {} }, 'income'); for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25)); const t = Store.get('transactions').find((x) => x.docNum === 'FECHA-HOY-1'); return t ? [txDateChanged(t), Math.abs(Date.parse(t.date) - Date.parse(t.created_at)) < 60000] : null; })()`);
        equal('con la fecha de hoy queda la hora exacta del registro (no se marca como cambiada)', todayTx, [false, true]);
        await oikos(`(() => { closeModal('modal-income'); closeModal('modal-voucher-options'); window.alert = window.__real.alert; })()`);
        await idle();

        // ───────── Saldo a favor (pedido del usuario el 2026-11-18) ─────────
        console.log('\nPagos: un pago de mas queda a favor y se aplica solo a las proximas cuotas');
        await oikos(`(() => { window.__real = { alert: window.alert, confirm: window.confirm }; window.alert = () => {}; window.confirm = () => true; navigate('accounting'); openModal('modal-income'); document.getElementById('inc-resident').value = 'u-maria'; updateIncomeConcepts(); })()`);
        // Maria paga lo que debe mas dos cuotas y Q 50: le quedan dos cuotas y Q 50 a favor
        const over = await oikos(`(() => {
            const r = Store.get('residents').find((x) => x.id === 'u-maria');
            const fee = SisdelCuotas.residentFee(Store.get('settings'), r);
            const shown = residentShownBalance(r).shown;
            const target = 2 * fee + 50;
            const amount = Math.round((target - shown) * 100) / 100;
            document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange(); ${MARK_ALL} document.getElementById('inc-concept-custom').value = 'Pago adelantado';
            document.getElementById('inc-amount').value = amount.toFixed(2); renderIncomeBalance();
            document.getElementById('inc-receipt-num').value = 'ADEL-0001';
            const first = creditFirstPeriod(r);
            const cover = document.getElementById('inc-bal-cover');
            const R = SisdelReportesOikos;
            return { fee, target, amount, first, cur: currentFeePeriod(), after: document.getElementById('inc-bal-after').textContent, afterOk: document.getElementById('inc-bal-after').textContent === 'Con este pago queda un saldo a favor de ' + formatMoney(target),
                cover: cover.textContent, hidden: cover.classList.contains('hidden'),
                expected: 'Se aplica solo a las próximas cuotas: cubre las cuotas de ' + R.monthLong(first) + ' y ' + R.monthLong(R.addMonths(first, 1)) + ', y ' + formatMoney(50) + ' de la de ' + R.monthLong(R.addMonths(first, 2)) + '.',
                until: 'a favor · hasta ' + R.periodLabel(R.addMonths(first, 1)) };
        })()`);
        record('la cuota del lote de la prueba es mayor que cero (si no, no hay meses que cubrir)', over.fee > 0, JSON.stringify(over));
        record('al escribir un monto mayor que lo que debe, dice el saldo a favor que queda y a que meses llega', over.afterOk && !over.hidden && over.cover === over.expected, JSON.stringify(over));
        record('el primer mes es el que sigue a la ultima cuota cargada, nunca antes del mes en curso', over.first >= over.cur, JSON.stringify([over.first, over.cur]));
        const incBefore = await paymentsNow();
        await oikos(`handleTransactionSubmit({ preventDefault() {} }, 'income')`);
        await waitDocCheck();
        await sleep(500);
        const saved = await oikos(`(() => { const tx = Store.get('transactions').filter((t) => t.type === 'income' && t.resiId === 'u-maria').pop(); return { creditAfter: tx.creditAfter, creditNote: tx.creditNote, id: tx.id, subtitle: document.getElementById('voucher-opts-subtitle').textContent }; })()`);
        equal('el pago se registra y anota el saldo a favor que dejo y a que meses llega (lo que dice el comprobante)', [await paymentsNow(), saved.creditAfter, saved.creditNote], [incBefore + 1, over.target, over.expected]);
        record('las opciones del comprobante dicen que deja saldo a favor', saved.subtitle.includes('deja un saldo a favor de'), saved.subtitle);
        const voucher = await oikos(`(() => { const b = _buildVoucherPdf(${JSON.stringify(saved.id)}); const raw = b.doc.output(); return { text: raw.includes('Saldo a favor despu'), cover: raw.includes('Se aplica solo a las pr'), h: Math.round(b.doc.internal.pageSize.getHeight()), w: Math.round(b.doc.internal.pageSize.getWidth()) }; })()`);
        record('el comprobante en PDF dice el saldo a favor y a que meses llega, con la hoja de 148 de ancho y mas alta', voucher.text && voucher.cover && voucher.w === 148 && voucher.h > 115, JSON.stringify(voucher));
        const tall = await oikos(`(() => { const id = ${JSON.stringify(saved.id)}; const realGet = Store.get; Store.get = (k) => { const v = realGet(k); if (k === 'transactions') { const t = v.find((x) => x.id === id); if (t) t.alloc = { maintenance: 1, water: 1, garbage: 1, electricity: 1, other: 1, fee: 1, extra: 1, mora: 1 }; } return v; }; let b; try { b = _buildVoucherPdf(id); } finally { Store.get = realGet; } return [Math.round(b.doc.internal.pageSize.getWidth()), Math.round(b.doc.internal.pageSize.getHeight()) > 148, b.doc.output().includes('Aplicado a:')]; })()`);
        equal('con muchas lineas (Aplicado a y saldo a favor) la hoja pasa a vertical y sigue midiendo 148 de ancho (no se corta abajo)', tall, [148, true, true]);
        await oikos(`closeModal('modal-voucher-options')`);
        const creditDetail = await oikos(`(() => { openTxDetail(${JSON.stringify(saved.id)}); const el = document.querySelector('#tx-detail-body .tx-credit-note'); const t = el ? el.textContent : ''; closeModal('modal-tx-detail'); return t; })()`);
        record('el detalle del movimiento dice el saldo a favor que dejo', creditDetail.includes('Dejó un saldo a favor de') && creditDetail.includes(over.expected), creditDetail);
        await idle();
        const listLine = await oikos(`(() => { navigate('residents'); const s = document.getElementById('res-search'); if (s) { s.value = ''; resSearchChanged(); } resTypeChanged(''); renderResidents(); const row = [...document.querySelectorAll('#residents-table-body tr')].find((tr) => tr.innerHTML.includes("openEstadoCuenta('u-maria')")); const el = row && row.querySelector('.resident-credit'); return el ? [el.textContent, el.title] : null; })()`);
        equal('la lista de Residentes dice hasta que mes cubre el saldo a favor (y el detalle al pasar el mouse)', listLine, [over.until, over.expected]);
        const ec = await oikos(`(() => { openEstadoCuenta('u-maria'); const box = document.getElementById('ec-credit-cover'); const out = [!box.classList.contains('hidden'), document.getElementById('ec-credit-amount').textContent === formatMoney(${over.target}), document.getElementById('ec-credit-text').textContent]; const model = ecReportModel(true); out.push((model.kpis || []).some((k) => k.label === 'Aplicación del saldo a favor' && k.value === document.getElementById('ec-credit-text').textContent)); return out; })()`);
        equal('el estado de cuenta muestra el saldo a favor y a que meses llega, y lo lleva a Excel y WhatsApp', ec, [true, true, over.expected, true]);
        const alDia = await oikos(`(() => { openEstadoCuenta('u-maria'); const m = ecDueModel(true); return [document.getElementById('ec-due-total-label').textContent, !document.getElementById('ec-due-empty').classList.contains('hidden'), document.getElementById('ec-due-wrap').classList.contains('hidden'), m.kpis.some((k) => k.label === 'Aplicación del saldo a favor')]; })()`);
        equal('con saldo a favor: Cuotas pendientes dice Al dia, que no tiene cuotas pendientes y a que meses llega lo que pago de mas', alDia, ['Al día', true, true, true]);
        const noCredit = await oikos(`(() => { openEstadoCuenta('u-ana'); const hidden = document.getElementById('ec-credit-cover').classList.contains('hidden'); const r = Store.get('residents').find((x) => x.id === 'u-ana'); return [hidden, residentShownBalance(r).shown > 0.004]; })()`);
        equal('quien no tiene saldo a favor no ve el recuadro', noCredit[0], !noCredit[1]);
        await oikos(`(() => { closeModal('modal-estado-cuenta'); window.alert = window.__real.alert; window.confirm = window.__real.confirm; })()`);
        await idle();

        console.log('\nReporte: vecinos con pagos adelantados (nombre, telefono, lote y saldo a favor)');
        {
            // Maria acaba de quedar con saldo a favor (seccion anterior): sale en el reporte con lo mismo que dicen Residentes y su pago
            const adv = await oikos(`(() => {
                navigate('reports'); selectReport('adelantados');
                const d = currentReportData;
                const maria = Store.get('residents').find((x) => x.id === 'u-maria');
                const i = d.rowsMeta.findIndex((m) => m.residentId === 'u-maria');
                const row = i >= 0 ? d.rows[i].map(stripCellHtml) : null;
                const owing = Store.get('residents').filter((r) => residentShownBalance(r).shown < -0.004).map((r) => r.id);
                const pay = Store.get('transactions').filter((t) => t && !t.deleted && t.type === 'income' && t.resiId === 'u-maria' && isCashTx(t)).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
                const cov = creditCoverageOf(maria, residentShownBalance(maria).shown);
                return { title: document.getElementById('rep-current').textContent, headers: d.headers, row, status: i >= 0 ? d.cellStatus[i] : null,
                    lastPay: pay ? formatMoney(pay.amount) + ' el ' + contactDayText(localDayKey(pay.date)) : 'Sin pagos registrados', cover: (cov.fullMonths ? cov.fullMonths + (cov.fullMonths === 1 ? ' cuota · ' : ' cuotas · ') : '') + cov.until,
                    name: maria.name, unit: maria.unit, phone: maria.contact || '—', credit: formatMoney(residentShownBalance(maria).shown),
                    owingListed: d.rowsMeta.some((m) => owing.includes(m.residentId)), allCredit: d.rowsMeta.every((m) => residentShownBalance(Store.get('residents').find((x) => x.id === m.residentId)).shown > 0.004),
                    filters: document.getElementById('rep-adelantados-filters').style.display !== 'none', type: document.getElementById('rep-type-wrap').style.display !== 'none',
                    period: document.getElementById('rep-period-wrap').style.display === 'none', high: d.highlights[0].value, n: d.rows.length, tab: document.querySelector('#rep-tab-adelantados span').textContent.trim() };
            })()`);
            equal('se abre con su nombre, sus filtros (sin fechas) y las columnas pedidas mas Alcanza para y Ultimo pago',
                [adv.title, adv.headers, adv.filters, adv.type, adv.period, adv.tab], ['Vecinos con pagos adelantados', ['Nombre', 'Teléfono', 'Lote / Casa', 'Saldo a favor', 'Alcanza para', 'Último pago'], true, true, true, 'Vecinos con pagos adelantados']);
            equal('la vecina que pago de mas sale con su telefono, su lote, el saldo a favor de Residentes, hasta donde le alcanza y su ultimo pago',
                adv.row, [adv.name, adv.phone, adv.unit, adv.credit, adv.cover, adv.lastPay]);
            record('le alcanza para dos cuotas (las que pago de mas en la seccion anterior)', adv.cover === over.until.replace('a favor · ', '2 cuotas · '), adv.cover);
            equal('solo los que tienen saldo a favor (nadie que deba), en verde, y la cifra grande cuenta las filas', [adv.owingListed, adv.allCredit, adv.status, adv.high], [false, true, [null, null, null, 'paid', null, null], String(adv.n)]);
            const outs = await oikos(`(() => {
                const wa = SisdelReportExport.whatsappText(currentReportModel(false));
                const x = currentReportModel(true);
                return { wa: wa.includes('Vecinos con pagos adelantados') && wa.includes('Saldo a favor') && wa.includes(${JSON.stringify(adv.name)}), file: x.fileName, rows: x.tables[0].rows.length };
            })()`);
            record('WhatsApp y Excel llevan el reporte', outs.wa && /pagos-adelantados/i.test(outs.file) && outs.rows >= adv.n, JSON.stringify(outs));
            const filt = await oikos(`(async () => {
                const set = (id, v) => { const el = document.getElementById(id); el.value = v; };
                const first = (${JSON.stringify(adv.name)}).split(' ')[0];
                set('ad-search', first.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase()); advancedSearchChanged(); await new Promise((r) => setTimeout(r, 300));
                const found = currentReportData.rowsMeta.map((m) => m.residentId).includes('u-maria') && /<mark/.test(currentReportData.rows[0][0]);
                set('ad-search', 'zzzz-nadie'); advancedSearchChanged(); await new Promise((r) => setTimeout(r, 300));
                const none = [currentReportData.rows.length, currentReportData.emptyText];
                set('ad-search', ''); advancedSearchChanged(); await new Promise((r) => setTimeout(r, 300));
                set('ad-show', 'closed'); advancedFiltersChanged();
                const closedOnly = currentReportData.rowsMeta.every((m) => !isResidentActive(Store.get('residents').find((x) => x.id === m.residentId)));
                set('ad-show', 'all'); set('ad-order', 'name'); advancedFiltersChanged();
                const names = currentReportData.rowsMeta.map((m) => Store.get('residents').find((x) => x.id === m.residentId).name);
                const sorted = names.slice().sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base', numeric: true }));
                const saved = localStorage.getItem('sisdel_adelantados_orden');
                set('ad-order', 'credit'); advancedFiltersChanged();
                return { found, none, closedOnly, alpha: JSON.stringify(names) === JSON.stringify(sorted), saved };
            })()`);
            equal('la busqueda (sin acentos) la encuentra y la resalta; sin coincidencias lo dice; Mostrar finiquitados; orden alfabetico que se recuerda',
                [filt.found, filt.none, filt.closedOnly, filt.alpha, filt.saved], [true, [0, 'Ningún vecino con saldo a favor coincide con los filtros.'], true, true, 'name']);
            const meta = await oikos(`(() => { const i = currentReportData.rowsMeta.findIndex((m) => m.residentId === 'u-maria'); return currentReportData.rowsMeta[i]; })()`);
            equal('tocar una fila abre el estado de cuenta del vecino', meta, { kind: 'resident', residentId: 'u-maria' });
            await oikos(`showReportCatalog()`);
        }

        // ───────── Reimprimir el ultimo pago y el Historial de pagos por residente (pedido del usuario el 2026-12-04) ─────────
        console.log('\nResidentes: reimprimir el ultimo pago (Imprimir, PDF y WhatsApp)');
        {
            const re = await oikos(`(() => {
                window.__kx = { alerts: [], opened: [], real: { alert: window.alert, open: window.open } };
                window.alert = (m) => window.__kx.alerts.push(String(m));
                window.open = (u) => { window.__kx.opened.push(String(u)); return null; };
                navigate('residents');
                const btns = [...document.querySelectorAll('#menu-fav-u-maria button')].map((b) => b.textContent.trim());
                const last = lastCashPaymentOf('u-maria');
                reprintLastPayment('u-maria');
                const modal = document.getElementById('modal-voucher-options');
                return { btns, lastId: last && last.id, current: currentVoucherTxId, open: !modal.classList.contains('hidden-section'),
                    title: document.getElementById('voucher-opts-title').textContent, close: document.getElementById('btn-voucher-close').textContent.trim(),
                    wa: !document.getElementById('btn-voucher-whatsapp').classList.contains('hidden'),
                    newest: Store.get('transactions').filter((t) => t && !t.deleted && t.type === 'income' && t.resiId === 'u-maria' && isCashTx(t)).map((t) => t.date).sort().pop() };
            })()`);
            record('el menu de estado de cuenta trae Reimprimir ultimo pago e Historial de pagos', re.btns.includes('Reimprimir último pago') && re.btns.includes('Historial de pagos'), JSON.stringify(re.btns));
            record('reimprimir abre la ventana del comprobante con su ultimo pago en dinero (el mas reciente) y el boton de WhatsApp', re.open && re.current === re.lastId && /^Último pago · Comprobante No\. /.test(re.title) && re.close === 'Cerrar' && re.wa, JSON.stringify(re));
            const pdf = await oikos(`(() => { const b = _buildVoucherPdf(currentVoucherTxId); return b ? { name: b.fileName, size: b.doc.output('arraybuffer').byteLength } : null; })()`);
            record('el PDF del comprobante se arma', !!pdf && /\.pdf$/.test(pdf.name) && pdf.size > 1000, JSON.stringify(pdf));
            // WhatsApp en la computadora: descarga el PDF y abre el chat del residente con el texto
            const wa = await oikos(`(async () => {
                const realShare = navigator.share; try { navigator.share = undefined; } catch (e) {}
                const downloads = []; const realClick = HTMLAnchorElement.prototype.click;
                HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
                try { await shareVoucherWhatsApp(); } finally { HTMLAnchorElement.prototype.click = realClick; try { navigator.share = realShare; } catch (e) {} }
                const url = window.__kx.opened[window.__kx.opened.length - 1] || '';
                const text = decodeURIComponent((url.split('text=')[1] || '').split('+').join(' '));
                const tx = Store.get('transactions').find((t) => t.id === currentVoucherTxId);
                return { downloads, url: /wa\.me|whatsapp\.com/.test(url), hasRef: text.includes(tx.receiptNum || '---'), hasAmount: text.includes(formatMoney(tx.amount)), hello: /^Hola /.test(text) };
            })()`);
            record('WhatsApp en la computadora: descarga el PDF y abre el chat con el texto (referencia y monto)', wa.downloads.length === 1 && /\.pdf$/.test(wa.downloads[0]) && wa.url && wa.hasRef && wa.hasAmount && wa.hello, JSON.stringify(wa));
            const none = await oikos(`(() => {
                closeModal('modal-voucher-options');
                const r = Store.get('residents').find((x) => !Store.get('transactions').some((t) => t && !t.deleted && t.type === 'income' && String(t.resiId) === String(x.id) && isCashTx(t)));
                if (!r) return null;
                window.__kx.alerts.length = 0;
                reprintLastPayment(r.id);
                return { alert: window.__kx.alerts[0] || '', open: !document.getElementById('modal-voucher-options').classList.contains('hidden-section') };
            })()`);
            record('un residente sin pagos: lo dice y no abre nada', none === null || (/todavía no tiene pagos registrados/.test(none.alert) && !none.open), JSON.stringify(none));
            await oikos(`(() => { closeModal('modal-voucher-options'); window.alert = window.__kx.real.alert; window.open = window.__kx.real.open; })()`);
        }

        console.log('\nReporte: historial de pagos por residente (kardex)');
        {
            const kx = await oikos(`(() => {
                openPaymentHistory('u-maria');
                const d = currentReportData;
                return { title: document.getElementById('rep-current').textContent, headers: d.headers, period: document.getElementById('rep-period-wrap').style.display !== 'none',
                    filters: document.getElementById('rep-historial-filters').style.display !== 'none', type: document.getElementById('rep-type-wrap').style.display === 'none',
                    chosen: document.getElementById('kx-resident').value, field: (document.getElementById('kx-resident-search') || {}).value || '', n: d.rows.length };
            })()`);
            equal('desde el menu del residente abre el reporte con ese residente elegido, sus filtros y el periodo',
                [kx.title, kx.headers, kx.period, kx.filters, kx.type, kx.chosen], ['Historial de pagos por residente', ['Fecha', 'Documento', 'Concepto', 'Tipo', 'Cargo', 'Abono', 'Saldo'], true, true, true, 'u-maria']);
            record('el campo del residente lo muestra', /Mar/i.test(kx.field), kx.field);
            // Todo: el saldo al cierre es el saldo del libro de su estado de cuenta (con signo contrario: aqui positivo = debe)
            const all = await oikos(`(() => {
                historyPeriod('all');
                const d = currentReportData;
                const maria = Store.get('residents').find((x) => x.id === 'u-maria');
                const live = Store.get('transactions').filter((t) => t && !t.deleted && String(t.resiId) === 'u-maria' && (t.type === 'income' || t.type === 'charge' || t.type === 'expense'));
                const book = live.reduce((acc, t) => acc + (t.type === 'income' ? 1 : -1) * (parseFloat(t.amount) || 0), 0);
                const last = d.rows[d.rows.length - 1].map(stripCellHtml);
                return { n: d.rows.length, live: live.length, closing: stripCellHtml(d.totals[6]), expected: formatMoney(Math.round(-book * 100) / 100), lastBal: last[6],
                    meta: d.rowsMeta[0], from: document.getElementById('rep-from').value, presetOn: document.querySelector('#kx-presets [data-kx="all"]').getAttribute('aria-pressed') };
            })()`);
            equal('Todo: un renglon por movimiento vivo y el saldo al cierre es el del libro (positivo = debe)', [all.n, all.closing, all.lastBal, all.from], [all.live, all.expected, all.expected, '']);
            equal('cada movimiento abre su detalle', [all.meta.kind, typeof all.meta.txId], ['tx', 'string']);
            await new Promise((r) => setTimeout(r, 50));
            equal('el atajo elegido queda marcado', await oikos(`document.querySelector('#kx-presets [data-kx="all"]').getAttribute('aria-pressed')`), 'true');
            const year = await oikos(`(() => {
                historyPeriod('year');
                const d = currentReportData;
                const first = d.rows[0].map(stripCellHtml);
                return { first, meta0: d.rowsMeta[0], from: document.getElementById('rep-from').value, closing: stripCellHtml(d.totals[6]) };
            })()`);
            record('con periodo, la primera fila es el saldo anterior y el cierre no cambia si el periodo llega a hoy', /^Saldo anterior al /.test(year.first[2]) && year.meta0.kind === 'subtotal' && year.closing === all.expected && year.from.endsWith('-01-01'), JSON.stringify(year));
            const outs = await oikos(`(() => {
                const wa = SisdelReportExport.whatsappText(currentReportModel(false));
                const x = currentReportModel(true);
                return { wa: wa.includes('Historial de pagos'), file: x.fileName, rows: x.tables[0].rows.length };
            })()`);
            record('WhatsApp y Excel llevan el historial', outs.wa && /historial-de-pagos/i.test(outs.file) && outs.rows >= 1, JSON.stringify(outs));
            const empty = await oikos(`(() => {
                const sel = document.getElementById('kx-resident'); sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true }));
                return [currentReportData.rows.length, /Elija arriba un residente/.test(currentReportData.emptyText)];
            })()`);
            equal('sin residente: vacio y pide elegirlo', empty, [0, true]);
            await oikos(`showReportCatalog()`);
        }

        // ───────── Anular un ingreso o un egreso (pedido del usuario el 2026-12-04) ─────────
        console.log('\nAnular un ingreso o un egreso (Contabilidad > Anular, con Bancos y el reporte de anulados)');
        {
            // Un pago y un gasto de hoy, y una cuenta de Bancos de prueba (favorita desde 2020) para ver lo que pasa en el banco
            const prep = await oikos(`(() => {
                const now = new Date().toISOString();
                const txs = Store.get('transactions');
                txs.push({ id: 'an-pay-1', type: 'income', amount: 275, resiId: 'u-maria', date: now, concept: 'Pago de cuota', receiptNum: 'AN7001', docNum: 'BOL-99881', created_at: now, updated_at: now });
                txs.push({ id: 'an-exp-1', type: 'expense', amount: 140.5, resiId: null, date: now, concept: 'Jardinería', notes: 'Corte de grama', receiptNum: 'EG7001', docNum: 'F-5521', created_at: now, updated_at: now });
                Store.set('transactions', txs);
                window.__anReal = { banks: window.parent.sisdelBancos };
                window.parent.sisdelBancos = { available: true, subscribe: () => () => {}, state: { ready: true, error: null, movements: [], favorites: [], accounts: [{ id: 'bk-prueba', bankName: 'Banco de Prueba', accountNumber: '300-1234', accountType: 'monetaria', currency: 'GTQ', openingBalance: 1000, openedAt: '2020-01-01T00:00:00.000Z', active: true }] } };
                navigate('accounting');
                const btn = document.getElementById('btn-annul-open');
                return { bank: SisdelBancos.balances(bankData().accounts, [], Store.get('transactions'), []).get('bk-prueba'), btn: !!btn && getComputedStyle(btn).display !== 'none' };
            })()`);
            equal('el pago y el gasto de prueba se guardan', await idle(), 'ok');
            record('Contabilidad trae el boton Anular', prep.btn, JSON.stringify(prep));
            const bankNow = () => oikos(`SisdelBancos.balances(bankData().accounts, [], Store.get('transactions'), []).get('bk-prueba')`);
            const search = await oikos(`(() => {
                openAnnulSearch();
                const ids = () => [...document.querySelectorAll('#annul-results .annul-row')].map((b) => b.dataset.id);
                const first = ids();
                const q = document.getElementById('annul-q');
                q.value = 'BOL-99881'; annulSearch();
                const byDoc = ids();
                q.value = '99881'; annulSearch();
                const byPart = ids();
                q.value = 'maria 275'; annulSearch();
                const byName = ids();
                return { open: !document.getElementById('modal-annul').classList.contains('hidden-section'), search: !document.getElementById('annul-search-pane').classList.contains('hidden'),
                    pressed: document.getElementById('annul-type-income').getAttribute('aria-pressed'), first: first[0], onlyIncome: first.every((id) => Store.get('transactions').find((t) => t.id === id).type === 'income'),
                    byDoc, byPart: byPart.includes('an-pay-1'), byName: byName.includes('an-pay-1'), count: document.getElementById('annul-count').textContent };
            })()`);
            equal('la ventana abre en la busqueda de pagos, con el mas reciente primero', [search.open, search.search, search.pressed, search.first, search.onlyIncome], [true, true, 'true', 'an-pay-1', true]);
            equal('busca por el No. de documento', search.byDoc, ['an-pay-1']);
            record('tambien por parte del documento y por residente y monto', search.byPart && search.byName, JSON.stringify(search));
            const conf = await oikos(`(() => {
                document.querySelector('#annul-results .annul-row[data-id="an-pay-1"]').click();
                return { confirm: !document.getElementById('annul-confirm-pane').classList.contains('hidden'), title: document.getElementById('annul-title').textContent,
                    card: document.getElementById('annul-tx').textContent, effects: document.getElementById('annul-effects').textContent,
                    disabled: document.getElementById('annul-confirm').disabled, back: document.getElementById('annul-back-label').textContent };
            })()`);
            equal('tocar el pago abre su confirmacion', [conf.confirm, conf.title, conf.disabled, conf.back], [true, 'Anular pago (ingreso)', true, 'Volver a la búsqueda']);
            record('la confirmacion trae el pago (residente, comprobante y documento)', /AN7001/.test(conf.card) && /BOL-99881/.test(conf.card) && /Mar/.test(conf.card) && /275/.test(conf.card), conf.card);
            const money = (v) => oikos(`formatMoney(${v})`);
            const expected = 'Su saldo pasa de ' + (await money(prep.bank)) + ' a ' + (await money(Math.round((prep.bank - 275) * 100) / 100));
            record('dice lo que cambia: el saldo del residente, el comprobante y la cuenta de Bancos con su saldo antes y despues',
                /hoy .*; al anularlo /.test(conf.effects) && /AN7001 queda ANULADO/.test(conf.effects) && conf.effects.includes('Banco de Prueba · 300-1234') && conf.effects.includes(expected), conf.effects);
            const chip = await oikos(`(() => { [...document.querySelectorAll('#annul-chips .annul-chip')].find((b) => b.textContent.trim() === 'Pago duplicado').click(); return [document.getElementById('annul-reason').value, document.getElementById('annul-confirm').disabled]; })()`);
            equal('elegir un motivo rapido lo escribe y deja anular', chip, ['Pago duplicado', false]);
            const done = await oikos(`(() => {
                annulConfirm();
                const t = Store.getRaw('transactions').find((x) => x.id === 'an-pay-1');
                return { deleted: t.deleted, reason: t.deleted_reason, by: t.deleted_by, byName: t.deleted_by_name, search: !document.getElementById('annul-search-pane').classList.contains('hidden'),
                    msg: document.getElementById('annul-done').textContent, q: document.getElementById('annul-q').value, listed: [...document.querySelectorAll('#annul-results .annul-row')].some((b) => b.dataset.id === 'an-pay-1') };
            })()`);
            record('anula el pago con su motivo y quien lo hizo, y vuelve a la busqueda diciendo que se quito del banco',
                done.deleted === true && done.reason === 'Pago duplicado' && !!done.by && !!done.byName && done.search && /^El pago No\. AN7001 por .* quedó anulado\. Se quitó de la cuenta Banco de Prueba · 300-1234\.$/.test(done.msg.trim()) && done.q === '' && !done.listed, JSON.stringify(done));
            equal('la cuenta de Bancos ya no lo cuenta', await bankNow(), Math.round((prep.bank - 275) * 100) / 100);
            equal('la anulacion llega a la nube', await idle(), 'ok');
            const cloudPay = (await txRef('an-pay-1').get()).data();
            equal('en la nube: anulado, con el motivo y quien lo anulo (nada se borra)', [cloudPay.deleted, cloudPay.deleted_reason, cloudPay.deleted_by, cloudPay.deleted_by_name, cloudPay.amount], [true, 'Pago duplicado', done.by, done.byName, 275]);
            // El egreso: el motivo corto no deja anular; se devuelve a la cuenta
            const exp = await oikos(`(() => {
                annulSetType('expense');
                const rows = [...document.querySelectorAll('#annul-results .annul-row')];
                const onlyExp = rows.every((b) => b.dataset.type === 'expense');
                rows.find((b) => b.dataset.id === 'an-exp-1').click();
                const effects = document.getElementById('annul-effects').textContent;
                const r = document.getElementById('annul-reason');
                r.value = 'abc'; annulReasonInput();
                const shortOff = document.getElementById('annul-confirm').disabled;
                r.value = 'Se registró dos veces'; annulReasonInput();
                annulConfirm();
                const t = Store.getRaw('transactions').find((x) => x.id === 'an-exp-1');
                return { onlyExp, pressed: document.getElementById('annul-type-expense').getAttribute('aria-pressed'), effects, shortOff, deleted: t.deleted, reason: t.deleted_reason, msg: document.getElementById('annul-done').textContent };
            })()`);
            record('el egreso: solo gastos en la lista, se devuelve a la cuenta, el motivo corto no deja anular', exp.onlyExp && exp.pressed === 'true' && /se devuelve a la cuenta/.test(exp.effects) && exp.shortOff && exp.deleted && exp.reason === 'Se registró dos veces' && /Se devolvió a la cuenta Banco de Prueba/.test(exp.msg), JSON.stringify(exp));
            equal('la cuenta de Bancos recupera el gasto', await bankNow(), Math.round((prep.bank - 275 + 140.5) * 100) / 100);
            // Desde el detalle de un movimiento: abre la misma confirmacion y Cancelar no anula nada
            const fromDetail = await oikos(`(async () => {
                closeModal('modal-annul');
                await new Promise((r) => setTimeout(r, 350));
                const t = Store.get('transactions').filter((x) => x.type === 'income' && isCashTx(x)).pop();
                openTxDetail(t.id);
                document.querySelector('#tx-detail-footer button[onclick*="deleteTransaction("]').click();
                await new Promise((r) => setTimeout(r, 450));
                const shown = { open: !document.getElementById('modal-annul').classList.contains('hidden-section'), confirm: !document.getElementById('annul-confirm-pane').classList.contains('hidden'), back: document.getElementById('annul-back-label').textContent };
                annulBack();
                await new Promise((r) => setTimeout(r, 350));
                return Object.assign(shown, { closed: document.getElementById('modal-annul').classList.contains('hidden-section'), alive: !Store.getRaw('transactions').find((x) => x.id === t.id).deleted });
            })()`);
            equal('desde el detalle del movimiento abre la confirmacion; Cancelar la cierra sin anular', [fromDetail.open, fromDetail.confirm, fromDetail.back, fromDetail.closed, fromDetail.alive], [true, true, 'Cancelar', true, true]);
            const detail = await oikos(`(() => { openTxDetail('an-pay-1'); const t = document.getElementById('tx-detail-body').textContent; closeModal('modal-tx-detail'); return t; })()`);
            record('el detalle del pago anulado dice quien lo anulo y por que', /ANULADO/.test(detail) && detail.includes(' por ' + done.byName) && /Pago duplicado/.test(detail), detail.slice(0, 240));
            // El reporte de anulados
            const rep = await oikos(`(() => {
                navigate('reports');
                const today = localDayKey(new Date());
                document.getElementById('rep-from').value = today; document.getElementById('rep-to').value = today;
                selectReport('anulados');
                const d = currentReportData;
                const rows = d.rows.map((r) => r.map(stripCellHtml));
                const pay = rows[d.rowsMeta.findIndex((m) => m.txId === 'an-pay-1')];
                const exp = rows[d.rowsMeta.findIndex((m) => m.txId === 'an-exp-1')];
                const wa = SisdelReportExport.whatsappText(currentReportModel(false));
                const x = currentReportModel(true);
                return { title: document.getElementById('rep-current').textContent, headers: d.headers, pay, exp, hl: d.highlights.map((h) => h.label), wa: /anulados/i.test(wa), file: x.fileName };
            })()`);
            equal('el reporte de anulados (Reportes > Ingresos y gastos) con sus columnas', [rep.title, rep.headers], ['Ingresos y egresos anulados', ['Anulado el', 'Anuló', 'Tipo', 'Fecha del movimiento', 'Comprobante', 'Documento', 'Residente o categoría', 'Monto', 'Motivo', 'Anulado después de']]);
            record('trae el pago y el gasto con quien, el motivo y que se anularon el mismo dia', !!rep.pay && !!rep.exp && rep.pay[1] === done.byName && rep.pay[2] === 'Pago' && rep.pay[4] === 'AN7001' && rep.pay[5] === 'BOL-99881' && rep.pay[8] === 'Pago duplicado' && rep.pay[9] === 'el mismo día'
                && rep.exp[2] === 'Egreso' && rep.exp[6] === 'Jardinería' && rep.exp[8] === 'Se registró dos veces', JSON.stringify({ pay: rep.pay, exp: rep.exp }));
            record('cifras grandes, WhatsApp y Excel', rep.hl.some((l) => /pagos? anulados?/.test(l)) && rep.wa && /anulados/i.test(rep.file), JSON.stringify({ hl: rep.hl, file: rep.file }));
            await oikos(`(() => { showReportCatalog(); window.parent.sisdelBancos = window.__anReal.banks; navigate('accounting'); })()`);
            equal('todo queda guardado', await idle(), 'ok');
        }

        console.log('\nBancos: buscador inteligente del libro (2026-12-16)');
        {
            const bk = await oikos(`(() => {
                const realGet = Store.get;
                const res = (realGet.call(Store, 'residents') || []).find((r) => r.unit && r.name && !r.deleted) || {};
                const at = '2026-12-01T15:00:00.000Z';
                const extra = [
                    { id: 'bk-t1', type: 'income', amount: 777.77, resiId: res.id, date: at, created_at: at, concept: 'Cuota de prueba del buscador', receiptNum: 'BU0001', docNum: '55443322' },
                    { id: 'bk-t2', type: 'income', amount: 1234, resiId: null, date: '2026-12-02T15:00:00.000Z', created_at: '2026-12-02T15:00:00.000Z', concept: 'Otro ingreso', receiptNum: 'BU0002', docNum: '99887766' },
                    { id: 'bk-t3', type: 'expense', amount: 55.5, date: '2026-12-03T15:00:00.000Z', created_at: '2026-12-03T15:00:00.000Z', concept: 'Ferretería del buscador', receiptNum: 'EG9001', docNum: 'F-9090' }
                ];
                window.__bkReal = { get: realGet, banks: window.parent.sisdelBancos };
                Store.get = function (k) { const v = realGet.apply(Store, arguments); return k === 'transactions' ? (v || []).concat(extra) : v; };
                window.parent.sisdelBancos = { available: true, subscribe: () => () => {}, state: { ready: true, error: null, movements: [], favorites: [], accounts: [{ id: 'bk-busca', bankName: 'Banco del Buscador', accountNumber: '400-9', accountType: 'monetaria', currency: 'GTQ', openingBalance: 0, openedAt: '2020-01-01T00:00:00.000Z', active: true }] } };
                navigate('banks');
                openBankAccount('bk-busca');
                document.getElementById('bank-from').value = ''; document.getElementById('bank-to').value = '';
                renderBankDetail();
                return { unit: String(res.unit || ''), first: String(res.name || '').split(/\s+/)[0] || '', total: document.querySelectorAll('#bank-rows tr').length };
            })()`);
            const type = async (text) => {
                await oikos(`(() => { const el = document.getElementById('bank-search'); el.value = ${JSON.stringify('X')}.replace('X', ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
                await sleep(400);
                return oikos(`(() => ({
                    ids: [...document.querySelectorAll('#bank-rows tr')].map((tr) => { const b = tr.querySelector('[data-id]'); return b ? b.dataset.id : ''; }).filter(Boolean),
                    info: document.getElementById('bank-search-info').textContent, infoShown: !document.getElementById('bank-search-info').classList.contains('hidden'),
                    marks: document.querySelectorAll('#bank-rows mark').length, hits: document.querySelectorAll('#bank-rows .bank-amount-hit').length,
                    clearShown: !document.getElementById('bank-search-clear').classList.contains('hidden'), empty: document.getElementById('bank-rows').textContent
                }))()`);
            };
            const byAmount = await type('Q777.77');
            record('un monto (Q777.77): solo ese movimiento, con el monto marcado y lo depositado en la linea de arriba', JSON.stringify(byAmount.ids) === '["bk-t1"]' && byAmount.hits === 1 && byAmount.infoShown && /1 de/.test(byAmount.info) && /Q777\.77/.test(byAmount.info) && byAmount.clearShown, JSON.stringify(byAmount));
            const byRange = await type('1000-2000');
            record('un rango de montos (1000-2000)', byRange.ids.includes('bk-t2') && !byRange.ids.includes('bk-t1'), JSON.stringify(byRange.ids));
            const byDoc = await type('99887766');
            record('la boleta completa', JSON.stringify(byDoc.ids) === '["bk-t2"]', JSON.stringify(byDoc.ids));
            const byLote = await type(bk.unit);
            record('el lote del residente', byLote.ids.includes('bk-t1'), JSON.stringify({ unit: bk.unit, ids: byLote.ids }));
            const byName = await type(bk.first.toLowerCase());
            record('el nombre (en minusculas), resaltado en el detalle', byName.ids.includes('bk-t1') && byName.marks > 0, JSON.stringify({ name: bk.first, ids: byName.ids, marks: byName.marks }));
            const byWord = await type('ferreteria');
            record('el concepto de un gasto sin el acento', JSON.stringify(byWord.ids) === '["bk-t3"]', JSON.stringify(byWord.ids));
            const exp = await oikos(`(() => { const d = bankReportData(); return [d.totals[0], d.totals[6], /búsqueda «ferreteria»/.test(d.summary)]; })()`);
            record('al exportar con una busqueda, el total es de lo encontrado y el resumen lo dice', exp[0] === 'TOTAL ENCONTRADO' && /55\.50/.test(exp[1]) && exp[2], JSON.stringify(exp));
            await oikos(`(() => { document.getElementById('bank-from').value = '2000-01-01'; document.getElementById('bank-to').value = '2000-01-31'; })()`);
            const outside = await type('Q777.77');
            record('fuera de las fechas elegidas lo dice y ofrece buscar en todas las fechas', !outside.ids.length && /otras fechas/.test(outside.info) && /otras fechas/.test(outside.empty), JSON.stringify(outside));
            const all = await oikos(`(() => { bankSearchAllDates(); return [...document.querySelectorAll('#bank-rows [data-id]')].map((b) => b.dataset.id); })()`);
            record('"buscar en todas las fechas" quita Desde y Hasta y lo encuentra', JSON.stringify(all) === '["bk-t1"]', JSON.stringify(all));
            const esc = await oikos(`(() => { const el = document.getElementById('bank-search'); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return null; })()`);
            await sleep(400);
            const cleared = await oikos(`[document.getElementById('bank-search').value, document.getElementById('bank-search-info').classList.contains('hidden'), document.querySelectorAll('#bank-rows tr').length]`);
            record('Escape borra la busqueda y vuelve todo el libro', cleared[0] === '' && cleared[1] === true && cleared[2] === bk.total, JSON.stringify({ cleared, total: bk.total }));
            await oikos(`(() => { Store.get = window.__bkReal.get; window.parent.sisdelBancos = window.__bkReal.banks; navigate('accounting'); })()`);
        }

        console.log('\nClave del residente bajo el nombre (solo con el privilegio de ver codigos)');
        const anaCode = (await db.collection('codigos').where('userId', '==', 'u-ana').get()).docs[0].id;
        await oikos(`(() => { navigate('residents'); const s = document.getElementById('res-search'); if (s) { s.value = ''; resSearchChanged(); } resTypeChanged(''); renderResidents(); })()`);
        await idle();
        const clave = await oikos(`(() => { const row = [...document.querySelectorAll('#residents-table-body tr')].find((tr) => tr.innerHTML.includes("openEstadoCuenta('u-ana')")); const line = row && row.querySelector('.resident-code'); const name = row && row.querySelector('td:nth-child(2) button'); if (!line || !name) return null; const cs = getComputedStyle(line), ns = getComputedStyle(name); return { text: line.textContent.replace(/\\s+/g, ' ').trim(), code: line.querySelector('.select-all').textContent, size: parseFloat(cs.fontSize), nameSize: parseFloat(ns.fontSize), color: cs.color, weight: getComputedStyle(line.querySelector('.select-all')).fontWeight, below: line.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1 }; })()`);
        record('el administrador ve la clave de Ana bajo su nombre', !!clave && clave.text === 'Clave: ' + clave.code && clave.below, JSON.stringify(clave));
        record('la clave que se ve es la de la base de datos', !!clave && clave.code === anaCode, JSON.stringify([clave && clave.code, anaCode]));
        record('su letra es un 25 % mas pequena que la del nombre', !!clave && Math.abs(clave.size - clave.nameSize * 0.75) < 0.6, JSON.stringify(clave));
        const celeste = (clave && clave.color.match(/\d+/g) || []).map(Number);
        record('y es de color azul intenso (mas azul que rojo) y en negrita (2026-11-30)', celeste.length >= 3 && celeste[2] > celeste[0] + 40 && celeste[2] >= 200 && Number(clave.weight) >= 700, JSON.stringify(clave && [clave.color, clave.weight]));
        equal('todos los residentes con codigo muestran su clave', await oikos(`(() => { const rows = [...document.querySelectorAll('#residents-table-body tr')]; return rows.length > 0 && rows.every((tr) => tr.querySelector('.resident-code')); })()`), true);
        // Sin el puente (quien no puede ver codigos) no se pinta nada
        await oikos(`(() => { window.__codes = window.sisdelResidentCodes; window.sisdelResidentCodes = null; renderResidents(); })()`);
        equal('sin la clave disponible no sale la linea ni queda un hueco', await oikos(`document.querySelectorAll('#residents-table-body .resident-code').length`), 0);
        await oikos(`(() => { window.sisdelResidentCodes = window.__codes; renderResidents(); })()`);
        equal('al volver la clave, vuelve a salir', await oikos(`document.querySelectorAll('#residents-table-body .resident-code').length > 0`), true);
        console.log('\nPagos: detalle por concepto (de lo que debe, cuanto es de cada concepto, y el pago dirigido)');
        await oikos(`(() => { window.__real = { alert: window.alert, confirm: window.confirm }; window.__alerts = []; window.alert = (m) => { window.__alerts.push(String(m)); }; window.confirm = () => true; navigate('accounting'); openModal('modal-income'); })()`);
        const tabsState = () => oikos(`[document.getElementById('inc-pane-pago').classList.contains('hidden'), document.getElementById('inc-pane-detalle').classList.contains('hidden'), document.getElementById('inc-tab-pago').getAttribute('aria-selected'), document.getElementById('inc-tab-detalle').getAttribute('aria-selected')]`);
        equal('el ingreso abre en la pestana Pago y el Detalle esta oculto', await tabsState(), [false, true, 'true', 'false']);
        await oikos(`setIncTab('detalle')`);
        equal('sin residente, el Detalle pide elegir uno', [await tabsState(), await oikos(`document.getElementById('inc-alloc-empty').textContent`)], [[true, false, 'false', 'true'], 'Elija un residente para ver lo que debe, por concepto.']);
        // Con un residente: la tabla suma lo mismo que la caja "Debe"
        await oikos(`(() => { setIncTab('pago'); document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts(); setIncTab('detalle'); })()`);
        const detail = await oikos(`(() => {
            const r = Store.get('residents').find((x) => x.id === 'u-ana'); const o = sisdelOwedOf(r);
            const rows = [...document.querySelectorAll('#inc-alloc-rows tr')].map((tr) => ({ label: tr.cells[0].textContent.trim(), owed: tr.cells[1].textContent.trim(), input: !!tr.querySelector('input') }));
            return { rows, total: document.getElementById('inc-alloc-owed').textContent, box: formatMoney(o.total), sum: document.getElementById('inc-alloc-sum').textContent, mode: document.getElementById('inc-alloc-mode').textContent, hasMora: o.mora > 0 };
        })()`);
        record('el Detalle trae una fila por concepto que se debe, y su total es el de la caja Debe', detail.rows.length >= 1 && detail.total === detail.box, JSON.stringify(detail));
        record('cada concepto se puede pagar (hay casilla) salvo el ajuste de cuotas por venir', detail.rows.every((row) => row.input || row.label === 'Cuotas de meses por venir y otros'), JSON.stringify(detail.rows));
        equal('sin monto, la columna Pagar esta en cero y el reparto es automatico', [detail.sum, detail.mode], ['Q0.00', 'Reparto automático']);
        // El monto escrito en la pestana Pago se reparte solo y la columna Pagar lo muestra
        const auto = await oikos(`(() => {
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            const amt = Math.max(1, Math.min(100, Math.floor(sisdelOwedOf(r).total / 2)));
            document.getElementById('inc-amount').value = String(amt); renderIncomeBalance();
            const pv = SisdelMora.previewPayment(r.id, Store.get('transactions').filter((t) => String(t.resiId) === 'u-ana'), Store.get('settings'), amt, localDayKey(new Date()));
            const sorted = (o) => Object.fromEntries(Object.entries(o).sort());
            const shown = sorted(Object.fromEntries([...document.querySelectorAll('#inc-alloc-rows input')].filter((i) => i.value).map((i) => [i.dataset.key, parseFloat(i.value)])));
            const expected = sorted(Object.assign({}, pv.parts, pv.mora > 0 ? { mora: pv.mora } : {}));
            return { shown, expected, sum: document.getElementById('inc-alloc-sum').textContent, want: formatMoney(amt), mode: document.getElementById('inc-alloc-mode').textContent, manual: incAlloc.manual };
        })()`);
        equal('con un monto escrito, la columna Pagar muestra como lo aplica el motor y suma ese monto', [auto.shown, auto.sum, auto.mode, auto.manual], [auto.expected, auto.want, 'Reparto automático', false]);
        // Anotar a mano: la primera casilla (hasta lo que debe) y la segunda
        const manual = await oikos(`(() => {
            const inputs = [...document.querySelectorAll('#inc-alloc-rows input')];
            const first = inputs[0], owed = parseFloat(first.max);
            first.value = String(Math.min(30, owed)); incAllocInput(first);
            const afterFirst = [document.getElementById('inc-amount').value, incAlloc.manual, document.getElementById('inc-alloc-mode').textContent];
            let afterSecond = null;
            if (inputs[1]) { inputs[1].value = String(Math.min(10, parseFloat(inputs[1].max))); incAllocInput(inputs[1]); afterSecond = document.getElementById('inc-amount').value; }
            return { afterFirst, afterSecond, firstKey: first.dataset.key, secondKey: inputs[1] ? inputs[1].dataset.key : null, firstVal: first.value, hint: !document.getElementById('inc-amount-hint').classList.contains('hidden') };
        })()`);
        equal('anotar una casilla pasa al reparto manual y el monto del pago es la suma', [manual.afterFirst, manual.hint], [[Number(manual.firstVal).toFixed(2), true, 'Reparto anotado por usted'], true]);
        if (manual.secondKey) equal('con dos casillas el monto es la suma de las dos', manual.afterSecond, (Number(manual.firstVal) + Math.min(10, Number(await oikos(`document.querySelector('#inc-alloc-rows input[data-key="${manual.secondKey}"]').max`)))).toFixed(2));
        // Una casilla no pasa de lo que se debe de ese concepto
        const clamp = await oikos(`(() => { const el = document.querySelector('#inc-alloc-rows input'); const max = parseFloat(el.max); el.value = String(max + 999); incAllocInput(el); return [parseFloat(el.value) === max, document.getElementById('inc-amount').value === (max + (parseFloat((document.querySelectorAll('#inc-alloc-rows input')[1] || {}).value) || 0)).toFixed(2)]; })()`);
        equal('una casilla no pasa de lo que se debe de ese concepto', clamp, [true, true]);
        // Cambiar el monto en la pestana Pago vuelve al reparto automatico
        const backAuto = await oikos(`(() => { document.getElementById('inc-amount').value = '1'; renderIncomeBalance(); return [incAlloc.manual, document.getElementById('inc-alloc-mode').textContent, document.getElementById('inc-alloc-sum').textContent]; })()`);
        equal('escribir el monto otra vez vuelve al reparto automatico', backAuto, [false, 'Reparto automático', 'Q1.00']);
        // Limpiar y Pagar todo
        await oikos(`incAllocClear()`);
        equal('Limpiar deja el monto y las casillas vacios', await oikos(`[document.getElementById('inc-amount').value, [...document.querySelectorAll('#inc-alloc-rows input')].every((i) => !i.value)]`), ['', true]);
        await oikos(`document.getElementById('inc-alloc-all').click()`);
        equal('Pagar todo es lo mismo que Poner el total: el monto es lo que debe', await oikos(`(() => { const r = Store.get('residents').find((x) => x.id === 'u-ana'); return document.getElementById('inc-amount').value === sisdelOwedOf(r).total.toFixed(2); })()`), true);
        // Registrar un pago dirigido (a mano) y ver que queda con su alloc, su concepto y lo que baja de cada concepto
        const regs = await oikos(`(async () => {
            incAllocClear();
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            const own = () => Store.get('transactions').filter((t) => String(t.resiId) === 'u-ana');
            const before = SisdelMora.stateOf('u-ana', own(), Store.get('settings'), localDayKey(new Date()));
            const first = document.querySelector('#inc-alloc-rows input');
            const key = first.dataset.key, amount = Math.min(20, parseFloat(first.max));
            first.value = String(amount); incAllocInput(first);
            document.getElementById('inc-concept-type').value = '';
            document.getElementById('inc-receipt-num').value = 'DIRIGIDO-0001';
            window.__alerts.length = 0;
            handleTransactionSubmit({ preventDefault() {} }, 'income');
            for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
            const tx = Store.get('transactions').filter((t) => t.type === 'income' && t.resiId === 'u-ana' && t.alloc).pop();
            const after = SisdelMora.stateOf('u-ana', own(), Store.get('settings'), localDayKey(new Date()));
            window.__allocTx = tx && tx.id;
            return { key, amount, tx: tx && { amount: tx.amount, alloc: tx.alloc, concept: tx.concept }, beforeVal: key === 'mora' ? before.mora : before.parts[key], afterVal: key === 'mora' ? after.mora : after.parts[key], alerts: window.__alerts };
        })()`);
        record('registrar con el detalle a mano deja el pago con su alloc y un concepto que dice a que se aplico', !!regs.tx && regs.tx.amount === regs.amount && JSON.stringify(regs.tx.alloc) === JSON.stringify({ [regs.key]: regs.amount }) && /^Pago de /.test(regs.tx.concept) && regs.alerts.length === 0, JSON.stringify(regs));
        record('el concepto pagado baja exactamente lo anotado (y el motor lo aplica a ese concepto)', regs.tx && Math.abs((regs.beforeVal - (regs.afterVal || 0)) - regs.amount) < 0.011, JSON.stringify(regs));
        await oikos(`(() => { closeModal('modal-voucher-options'); })()`);
        // El pago dirigido en el detalle del movimiento y en el comprobante
        const txShows = await oikos(`(() => { openTxDetail(window.__allocTx); return document.getElementById('tx-detail-body').textContent.includes('Aplicado a'); })()`);
        equal('el detalle del movimiento dice a que conceptos se aplico', txShows, true);
        await oikos(`closeModal('modal-tx-detail')`);
        const pdfHeights = await oikos(`(() => {
            // Desde el 2026-12-11 los pagos de las pruebas quedan dirigidos (se marca a que se aplican): otro pago cualquiera
            const plain = Store.get('transactions').filter((t) => t.type === 'income' && !t.creditAfter && String(t.id) !== String(window.__allocTx) && !t.openingCredit && !t.saldoAjuste).pop();
            const withAlloc = _buildVoucherPdf(window.__allocTx);
            const without = plain ? _buildVoucherPdf(plain.id) : null;
            // Desde el 2026-12-09 un pago sin reparto dirigido tambien dice a que se aplico (lo mas antiguo primero): crece 7 mm y 5 por linea
            const applied = plain ? paymentAppliedLines(plain).length : 0;
            return [withAlloc && Math.round(withAlloc.doc.internal.pageSize.getHeight()), without && Math.round(without.doc.internal.pageSize.getHeight()), without && Math.round(without.doc.internal.pageSize.getWidth()), withAlloc && Math.round(withAlloc.doc.internal.pageSize.getWidth()), applied];
        })()`);
        equal('el comprobante es horizontal (148 de ancho y 115 de alto mas sus lineas de "Aplicado a:"; antes jsPDF lo giraba y se cortaba a la derecha) y el de un pago dirigido tambien las lleva', [pdfHeights[0] > 115, pdfHeights[1] === 115 + (pdfHeights[4] ? 7 + 5 * pdfHeights[4] : 0), pdfHeights[2], pdfHeights[3]], [true, true, 148, 148]);
        // Un residente sin deuda: el Detalle dice que no debe nada
        const none = await oikos(`(() => { openModal('modal-income'); setIncTab('detalle'); syncIncAlloc({ id: '__sin_deuda__', name: 'Nadie' }); return [document.getElementById('inc-alloc-empty').textContent, document.getElementById('inc-alloc-empty').classList.contains('hidden'), document.getElementById('inc-alloc-wrap').classList.contains('hidden')]; })()`);
        equal('sin deuda, el Detalle dice que no debe nada y que lo que pague queda a favor', none, ['No debe nada: lo que pague quedará como saldo a favor y se aplicará solo a sus próximas cuotas.', false, true]);
        // Un detalle que no suma el monto no se registra
        const mismatch = await oikos(`(() => {
            openModal('modal-income'); document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts();
            const first = document.querySelector('#inc-alloc-rows input'); first.value = '5'; incAllocInput(first);
            document.getElementById('inc-amount').value = '9';
            document.getElementById('inc-receipt-num').value = 'DIRIGIDO-0002';
            incAlloc.manual = true;
            const before = Store.get('transactions').length; window.__alerts.length = 0;
            handleTransactionSubmit({ preventDefault() {} }, 'income');
            return [Store.get('transactions').length === before, window.__alerts.some((m) => m.includes('no suma el monto'))];
        })()`);
        equal('si lo anotado no suma el monto, no se registra y avisa', mismatch, [true, true]);
        await oikos(`(() => { closeModal('modal-income'); closeModal('modal-voucher-options'); window.alert = window.__real.alert; window.confirm = window.__real.confirm; })()`);
        await idle();

        console.log('\nChats: las palomitas suben aunque no llegue el aviso de UltraMsg');
        await page.evaluate(`(() => { window.__realChats = window.sisdelChats; window.__hist = []; window.sisdelChats = { available: true, state: { chats: [{ id: '50255550001', channel: 'ultramsg' }, { id: '50255550002', channel: 'meta' }] }, loadHistory: async (id) => { window.__hist.push(id); return { ok: true, saved: 0 }; } }; })()`);
        const refresh = (id, messages, extra) => oikos(`(() => { clearTimeout(chatAckTimer); CHAT_ACK_REFRESH_MS = 120; CHAT_ACK_MAX_TRIES = 2; chatAckTries = {}; window.parent.__hist.length = 0; currentView = 'chats'; chatCurrentId = ${JSON.stringify(id)}; chatMessages = ${JSON.stringify(messages)}; ${extra || ''} scheduleChatAckRefresh(${JSON.stringify(id)}); return document.visibilityState; })()`);
        const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const histCalls = () => page.evaluate(`window.__hist.length`);
        const justNow = new Date().toISOString();
        const vis = await refresh('50255550001', [{ fromMe: true, ack: 'pending', at: justNow }]);
        await pause(900);
        record('un enviado en cola se vuelve a preguntar a UltraMsg, con tope de intentos (2)', (await histCalls()) === 2, `pagina ${vis}, llamadas ${await histCalls()}`);
        await refresh('50255550001', [{ fromMe: true, ack: 'server', at: justNow }]);
        await pause(500);
        record('con una palomita gris (enviado) tambien se sigue preguntando', (await histCalls()) >= 1, String(await histCalls()));
        await refresh('50255550001', [{ fromMe: true, ack: 'device', at: justNow }, { fromMe: true, ack: 'read', at: justNow }]);
        await pause(500);
        equal('lo ya entregado o leido no se vuelve a preguntar', await histCalls(), 0);
        await refresh('50255550001', [{ fromMe: false, ack: 'pending', at: justNow }]);
        await pause(500);
        equal('lo que escribio el residente no cuenta', await histCalls(), 0);
        await refresh('50255550001', [{ fromMe: true, ack: 'pending', at: new Date(Date.now() - 30 * 60 * 1000).toISOString() }]);
        await pause(500);
        equal('un enviado de hace mas de 20 minutos tampoco', await histCalls(), 0);
        await refresh('50255550002', [{ fromMe: true, ack: 'pending', at: justNow }]);
        await pause(500);
        equal('con el WhatsApp oficial de Meta no (no guarda mensajes de antes)', await histCalls(), 0);
        await refresh('50255550001', [{ fromMe: true, ack: 'pending', at: justNow }], `chatCurrentId = 'otro';`);
        await pause(500);
        equal('si ya no es el chat abierto no se pregunta', await histCalls(), 0);
        await refresh('50255550001', [{ fromMe: true, ack: 'pending', at: justNow }]);
        await oikos(`(() => { try { openChat('otro-chat'); } catch (e) { /* el chat falso no pinta todo: lo que importa es que ya cancelo el repaso */ } })()`);
        await pause(500);
        equal('al abrir otro chat se cancela el repaso del anterior', await histCalls(), 0);
        await page.evaluate(`(() => { window.sisdelChats = window.__realChats; })()`);
        await oikos(`(() => { clearTimeout(chatAckTimer); chatAckTimer = null; CHAT_ACK_REFRESH_MS = 30000; CHAT_ACK_MAX_TRIES = 10; chatMessages = []; chatCurrentId = null; })()`);

        // ───────── Adjuntar una imagen o un archivo al chat (pedido del usuario el 2026-12-03) ─────────
        console.log('\nChats: adjuntar una imagen o un archivo');
        const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
        await page.evaluate(`(() => {
            window.__realChats2 = window.sisdelChats; window.__sentFiles = []; window.__mediaAsked = [];
            const state = { ready: true, unread: 0, chats: [
                { id: '50255550001', phone: '50255550001', channel: 'meta', names: ['Vecino de Prueba'], units: ['X1'], lastInboundAt: new Date().toISOString(), lastAt: new Date().toISOString() },
                { id: '50255550002', phone: '50255550002', channel: 'meta', names: ['Vecina Oficial'], units: ['X2'], lastInboundAt: new Date(Date.now() - 30 * 3600 * 1000).toISOString(), lastAt: new Date().toISOString() }
            ] };
            window.sisdelChats = { available: true, state,
                subscribe: (cb) => { cb(state); return () => {}; },
                watchMessages: (id, cb) => { window.__msgCb = cb; cb([], null); return () => {}; },
                send: async (target, text, file) => { window.__sentFiles.push({ target, text, file }); return { ok: true, id: 'enviado-' + window.__sentFiles.length, chatId: target.chatId }; },
                loadMedia: async (chatId, id) => { window.__mediaAsked.push(id); return { ok: true, mime: 'image/png', fileName: 'boleta.png', data: '${PNG_B64}' }; },
                markRead: async () => ({ ok: true }), loadHistory: async () => ({ ok: true, saved: 0 })
            };
        })()`);
        await oikos(`(() => { window.__realAlert3 = window.alert; window.__alerts3 = []; window.alert = (m) => { window.__alerts3.push(String(m)); }; navigate('chats'); openChat('50255550001'); })()`);
        equal('el chat trae el clip para adjuntar, encendido en un chat donde el vecino escribio hace poco', await oikos(`(() => { const b = document.getElementById('chat-attach'); return [!!b, b && b.disabled, !!document.getElementById('chat-file')]; })()`), [true, false, true]);
        const picked = await oikos(`(async () => {
            const bin = atob('${PNG_B64}'); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            await chatPrepareFile(new File([bytes], 'Boleta junio.png', { type: 'image/png' }));
            const box = document.getElementById('chat-file-preview');
            return [!box.classList.contains('hidden'), box.textContent.includes('Boleta junio.png'), !!box.querySelector('img'), !!document.getElementById('chat-file-remove'), /acompañar la imagen/.test(document.getElementById('chat-input').placeholder)];
        })()`);
        equal('al elegir una imagen se ve antes de enviarla (nombre, miniatura y la X) y la caja pide un texto para acompañarla', picked, [true, true, true, true, true]);
        const sentFile = await oikos(`(async () => {
            document.getElementById('chat-input').value = 'Mi boleta de junio';
            sendChatFromInput();
            await new Promise((r) => setTimeout(r, 300));
            const s = window.parent.__sentFiles[0];
            return [s.target.chatId, s.text, s.file.name, s.file.mime, s.file.data === '${PNG_B64}', document.getElementById('chat-file-preview').classList.contains('hidden'), document.getElementById('chat-input').value, !!(chatMediaStore().get('enviado-1') || {}).url];
        })()`);
        equal('se envia con su texto y el archivo tal cual (una PNG chica no se toca); la vista y la caja quedan vacias y la imagen enviada ya se puede ver', sentFile, ['50255550001', 'Mi boleta de junio', 'Boleta junio.png', 'image/png', true, true, '', true]);
        const bigPhoto = await oikos(`(async () => {
            const c = document.createElement('canvas'); c.width = 2600; c.height = 1800;
            const ctx = c.getContext('2d'); const img = ctx.createImageData(c.width, c.height);
            // Un degradado con ruido (como una foto): no se comprime bien en PNG
            for (let i = 0; i < img.data.length; i += 4) { const x = (i / 4) % c.width; const v = Math.round(x * 200 / c.width + Math.random() * 40); img.data[i] = v; img.data[i + 1] = 255 - v; img.data[i + 2] = (v * 3) % 256; img.data[i + 3] = 255; }
            ctx.putImageData(img, 0, 0);
            const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
            await chatPrepareFile(new File([blob], 'foto grande.png', { type: 'image/png' }));
            const f = chatFileNow();
            const out = [blob.size > 900 * 1024, f && f.mime, f && f.name, f && f.size <= 900 * 1024];
            const dims = await new Promise((res) => { const i = new Image(); i.onload = () => res([i.naturalWidth, i.naturalHeight]); i.src = f.preview; });
            chatClearFile();
            return out.concat([Math.max(dims[0], dims[1]) <= 1600]);
        })()`);
        equal('una foto grande se achica a JPEG de 1600 px como mucho y menos de 900 KB', bigPhoto, [true, 'image/jpeg', 'foto grande.jpg', true, true]);
        const chatRefused = await oikos(`(async () => {
            window.__alerts3.length = 0;
            await chatPrepareFile(new File([new Uint8Array([77, 90, 0, 0])], 'programa.exe', { type: 'application/x-msdownload' }));
            await chatPrepareFile(new File([new Uint8Array(5 * 1024 * 1024 + 10)], 'enorme.pdf', { type: 'application/pdf' }));
            return [chatFileNow(), window.__alerts3.length, /no se puede mandar/.test(window.__alerts3[0] || ''), /hasta 5 MB/.test(window.__alerts3[1] || '')];
        })()`);
        equal('un programa o un archivo de mas de 5 MB no se adjuntan y se dice por que', chatRefused, [null, 2, true, true]);
        const pdfPicked = await oikos(`(async () => {
            await chatPrepareFile(new File([new TextEncoder().encode('%PDF-1.4 prueba')], 'Reglamento.pdf', { type: 'application/pdf' }));
            const f = chatFileNow();
            const out = [f.kind, f.mime, atob(f.data).startsWith('%PDF-'), !!document.querySelector('#chat-file-preview .fa-file-pdf')];
            openChat('50255550002');
            return out.concat([chatFileNow()]);
        })()`);
        equal('un PDF se adjunta como documento (con su icono); al cambiar de chat el archivo no pasa al otro', pdfPicked, ['document', 'application/pdf', true, true, null]);
        const metaOld = await oikos(`(() => { const b = document.getElementById('chat-attach'); window.__alerts3.length = 0; chatPickFile(); return [b.disabled, /24 horas/.test(b.title), /24 horas/.test(window.__alerts3[0] || '')]; })()`);
        equal('en un chat del WhatsApp oficial fuera de las 24 horas el clip se apaga y dice por que', metaOld, [true, true, true]);
        const chatShown = await oikos(`(async () => {
            openChat('50255550001');
            const now = new Date().toISOString();
            window.parent.__msgCb([
                { id: 'img-vecino', fromMe: false, type: 'image', mediaId: 'M-1', body: 'mi boleta', at: now },
                { id: 'doc-enviado', fromMe: true, type: 'document', fileStored: true, fileName: 'Acta <b>junta</b>.pdf', mime: 'application/pdf', size: 2048, ack: 'device', at: now }
            ], null);
            await new Promise((r) => setTimeout(r, 400));
            const box = document.getElementById('chat-messages');
            const img = box.querySelector('img');
            const docBtn = box.querySelector('button[data-msg="doc-enviado"]');
            return [window.parent.__mediaAsked.slice(), !!img && /^blob:/.test(img.src), !!docBtn && docBtn.textContent.includes('Acta <b>junta</b>.pdf'), !box.querySelector('b'), !!(docBtn && docBtn.querySelector('.fa-file-pdf'))];
        })()`);
        equal('la imagen que mando el vecino se pide sola y se ve; un documento espera el clic (con su nombre escapado e icono)', chatShown, [['img-vecino'], true, true, true, true]);
        await page.evaluate(`(() => { window.sisdelChats = window.__realChats2; })()`);
        await oikos(`(() => { window.alert = window.__realAlert3; window.__chatFile = null; chatMessages = []; chatCurrentId = null; navigate('dashboard'); })()`);

        // ───────── Buscar en los chats: palabra o frase en cualquier mensaje, nombres y telefonos (pedido del usuario el 2026-12-03) ─────────
        console.log('\nChats: buscar en los mensajes, nombres y telefonos');
        // Chats y mensajes inventados; la busqueda es la de verdad (SisdelFinanzasChats.searchMessages y snippet de finanzas.html)
        await page.evaluate(`(() => {
            window.__realChats3 = window.sisdelChats; window.__loads = 0;
            const now = Date.now();
            const at = (min) => new Date(now - min * 60000).toISOString();
            const state = { ready: true, unread: 1, chats: [
                { id: '50255550011', phone: '50255550011', channel: 'meta', names: ['Rosa Pineda'], units: ['C118'], lastAt: at(5), unread: 1, lastMessage: { text: 'Pero no he recibido nada', at: at(5) } },
                { id: '50255550012', phone: '50255550012', channel: 'meta', names: ['Tomás Girón'], units: ['F002'], lastAt: at(10), unread: 0, lastMessage: { text: 'gracias', at: at(10) } },
                { id: '50244440013', phone: '50244440013', channel: 'meta', names: ['Lidia Cabrera'], units: ['D261'], lastAt: at(20), unread: 0, lastMessage: { text: 'ok', at: at(20) } }
            ] };
            const many = [];
            for (let i = 0; i < 45; i++) many.push({ id: 'cuota-' + i, fromMe: true, body: 'Recordatorio de la cuota número ' + i, at: at(300 + i) });
            const msgs = {
                '50255550011': [
                    { id: 'r1', fromMe: false, body: 'Pero no he recibido nada de la boleta', at: at(5) },
                    { id: 'r2', fromMe: true, template: 'mensaje_chat', aviso: 'Ya recibimos su pago, gracias', body: 'Mensaje de la administración: Ya recibimos su pago, gracias.', at: at(30) },
                    { id: 'r3', fromMe: false, body: 'Hola <b>vecino</b> & amigos', at: at(40) }
                ].concat(Array.from({ length: 30 }, (_, i) => ({ id: 'relleno-' + i, fromMe: i % 2 === 0, body: 'Mensaje de relleno ' + i, at: at(60 + i) }))),
                '50255550012': [{ id: 't1', fromMe: false, body: 'Todavía no lo he recibido, no he podido ir', at: at(10) }].concat(many),
                '50244440013': [{ id: 'l1', fromMe: false, body: 'ok', at: at(20) }]
            };
            let loaded = false;
            window.__chatIndex = { msgs };
            window.sisdelChats = { available: true, state,
                subscribe: (cb) => { cb(state); return () => {}; },
                watchMessages: (id, cb) => { cb((msgs[id] || []).slice().sort((a, b) => (a.at < b.at ? -1 : 1)), null); return () => {}; },
                send: async () => ({ ok: true }), markRead: async () => ({ ok: true }), loadHistory: async () => ({ ok: true, saved: 0 }), loadMedia: async () => ({ ok: false }),
                messageIndex: () => ({ entries: loaded ? state.chats.map((c) => ({ chat: c, messages: msgs[c.id] })) : [], complete: loaded, loading: !loaded && window.__loads > 0, done: loaded ? 3 : 1, total: 3, error: null }),
                loadMessageIndex: () => { window.__loads++; return new Promise((ok) => setTimeout(() => { loaded = true; ok({ changed: 3 }); }, 700)); },
                searchMessages: SisdelFinanzasChats.searchMessages, snippet: SisdelFinanzasChats.snippet, messageText: SisdelFinanzasChats.messageText
            };
        })()`);
        await oikos(`(() => { chatUnreadAuto = true; chatFilter = 'all'; navigate('chats'); })()`);
        const chatType = async (text, wait) => { await oikos(`(() => { const el = document.getElementById('chat-search'); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input')); })()`); await sleep(wait || 350); };
        const CHATLIST = `(() => {
            const list = document.getElementById('chat-list');
            const hits = [...list.querySelectorAll('button.chat-msg-hit')];
            return { heads: [...list.querySelectorAll('p.uppercase')].map((p) => p.textContent.trim()), hits: hits.map((b) => b.dataset.msg), labels: hits.map((b) => (b.textContent.match(/^.*?(Enviado|Recibido):/) || [])[1] || ''), marks: list.querySelectorAll('button.chat-msg-hit mark').length, status: (document.getElementById('chat-search-status') || {}).textContent || '', note: document.getElementById('chat-list-note').textContent, chats: [...list.querySelectorAll('button[onclick^="openChat(this.dataset.id)"]')].map((b) => b.dataset.id), more: (list.querySelector('button[onclick="chatMoreResults()"]') || {}).textContent || '', bold: !!list.querySelector('button.chat-msg-hit b') };
        })()`;
        await chatType('recibido', 300);
        const loading = await oikos(CHATLIST);
        record('la primera busqueda lee los mensajes una vez y mientras tanto dice que esta buscando', /Buscando en los mensajes/.test(loading.status) && (await page.evaluate('window.__loads')) === 1, JSON.stringify(loading));
        await sleep(800);
        const rec = await oikos(CHATLIST);
        record('al terminar salen los mensajes que traen la palabra (enviados y recibidos), del mas nuevo al mas viejo, con lo buscado marcado', JSON.stringify(rec.hits) === JSON.stringify(['r1', 't1']) && rec.marks >= 2 && JSON.stringify(rec.labels) === JSON.stringify(['Recibido', 'Recibido']) && rec.heads.some((h) => /^Mensajes · 2$/.test(h)) && /2 mensaje\(s\) coinciden/.test(rec.note), JSON.stringify(rec));
        await chatType('no he recibido');
        const phrase = await oikos(CHATLIST);
        record('una frase: primero el mensaje que la trae tal cual, despues el que trae las palabras separadas', JSON.stringify(phrase.hits) === JSON.stringify(['r1', 't1']), JSON.stringify(phrase.hits));
        await chatType('YA RECIBIMOS SU PAGO');
        const sentHit = await oikos(CHATLIST);
        record('lo escrito en un mensaje enviado con plantilla se encuentra (sin importar mayusculas) y dice Enviado', JSON.stringify(sentHit.hits) === JSON.stringify(['r2']) && sentHit.labels[0] === 'Enviado', JSON.stringify(sentHit));
        await chatType('5555 0012');
        const byPhone = await oikos(CHATLIST);
        record('un telefono (con espacios) encuentra su chat', JSON.stringify(byPhone.chats) === JSON.stringify(['50255550012']), JSON.stringify(byPhone));
        await chatType('lidia cab');
        const byName = await oikos(CHATLIST);
        record('el nombre del vecino (el principio de sus palabras) encuentra su chat', JSON.stringify(byName.chats) === JSON.stringify(['50244440013']) && byName.heads.some((h) => /^Chats · 1$/.test(h)), JSON.stringify(byName));
        await chatType('vecino');
        const escaped = await oikos(CHATLIST);
        record('lo que escribio un vecino con etiquetas se ve como texto (escapado)', escaped.hits.includes('r3') && !escaped.bold, JSON.stringify(escaped));
        await chatType('cuota');
        const manyHits = await oikos(CHATLIST);
        record('con muchos resultados se ven 40 y "Ver más mensajes"', manyHits.hits.length === 40 && /Ver más mensajes \(5 más\)/.test(manyHits.more), JSON.stringify([manyHits.hits.length, manyHits.more]));
        await oikos(`chatMoreResults()`);
        record('"Ver más mensajes" muestra los demas', (await oikos(CHATLIST)).hits.length === 45);
        record('ninguna busqueda volvio a leer los mensajes (quedan en la memoria)', (await page.evaluate('window.__loads')) === 1, String(await page.evaluate('window.__loads')));
        // Tocar un resultado: abre el chat en ESE mensaje, centrado y resaltado
        await chatType('boleta');
        const jumped = await oikos(`(async () => {
            const hit = document.querySelector('#chat-list button.chat-msg-hit[data-msg="r1"]');
            hit.click();
            await new Promise((r) => setTimeout(r, 300));
            const box = document.getElementById('chat-messages');
            const el = box.querySelector('[data-msg-id="r1"]');
            const b = el.getBoundingClientRect(), r = box.getBoundingClientRect();
            return { current: chatCurrentId, ring: !!el.querySelector('.ring-amber-400'), mark: (el.querySelector('mark') || {}).textContent || '', visible: b.top >= r.top && b.bottom <= r.bottom, notBottom: box.scrollHeight - box.scrollTop - box.clientHeight > 40, active: !!document.querySelector('#chat-list button.chat-msg-hit[data-msg="r1"].bg-amber-50') };
        })()`);
        record('tocar un resultado abre ese chat en ESE mensaje: centrado, resaltado y con lo buscado marcado', jumped.current === '50255550011' && jumped.ring && /boleta/i.test(jumped.mark) && jumped.visible && jumped.active, JSON.stringify(jumped));
        const plain = await oikos(`(async () => { openChat('50255550012'); await new Promise((r) => setTimeout(r, 200)); const box = document.getElementById('chat-messages'); return { ring: !!box.querySelector('.ring-amber-400'), bottom: box.scrollHeight - box.scrollTop - box.clientHeight < 40 }; })()`);
        record('abrir otro chat de la lista es como siempre (al final, sin resaltar nada)', !plain.ring && plain.bottom, JSON.stringify(plain));
        await chatType('a');
        record('con una sola letra no busca en los mensajes', (await oikos(CHATLIST)).hits.length === 0 && !(await oikos(CHATLIST)).heads.some((h) => /^Mensajes/.test(h)));
        await chatType('');
        await page.evaluate(`(() => { window.sisdelChats = window.__realChats3; })()`);
        await oikos(`(() => { chatMessages = []; chatCurrentId = null; chatJump = null; navigate('dashboard'); })()`);

        // ───────── Por que no llego un mensaje y borrar los enviados, solo para mi o para todos (pedido del usuario el 2026-12-10) ─────────
        console.log('\nChats: por que no llego un mensaje y borrar los enviados');
        {   // en su propio bloque: los nombres de aqui (bubbles, modal, before...) no chocan con los del resto de la prueba
        // Chat y mensajes inventados; el motivo en claro y "borrado para quien mira" son los de verdad (SisdelFinanzasChats de finanzas.html)
        await page.evaluate(`(() => {
            window.__realChats4 = window.sisdelChats; window.__dels = []; window.__canAll = true;
            const at = (min) => new Date(Date.now() - min * 60000).toISOString();
            window.__chatMsgs = [
                { id: 'in-1', fromMe: false, type: 'chat', body: 'Buenas, una consulta', at: at(60) },
                { id: 'ok-1', fromMe: true, type: 'chat', channel: 'meta', waId: 'wamid.OK1', source: 'sisdel', sentByName: 'Oficina Demo', body: 'Con gusto <b>le atendemos</b>', ack: 'device', at: at(50) },
                { id: 're-1', fromMe: true, type: 'chat', channel: 'meta', waId: 'wamid.RE1', source: 'sisdel', sentByName: 'Oficina Demo', template: 'aviso_general', aviso: 'Mañana hay asamblea', body: 'Hola Vecino Demo, la administración le informa: Mañana hay asamblea.', ack: 'device', retry: { status: 'reenviado', from: 'mensaje_chat', to: 'aviso_general' }, at: at(40) },
                { id: 'ko-1', fromMe: true, type: 'chat', channel: 'meta', waId: 'wamid.KO1', source: 'sisdel', sentByName: 'Oficina Demo', template: 'mensaje_chat', aviso: 'BUENOS DIAS', body: 'Mensaje de la administración: BUENOS DIAS. Puede responder a este chat.', ack: 'failed', error: 'This message was not delivered to maintain healthy ecosystem engagement.', errorCode: 131049, at: at(30) },
                { id: 'um-1', fromMe: true, type: 'chat', channel: 'ultramsg', waId: 'true_502@c.us_ABC', source: 'sisdel', sentByName: 'Oficina Demo', body: 'Por el numero anterior', ack: 'read', at: at(20) }
            ];
            const state = { ready: true, unread: 0, chats: [{ id: '15085550100', phone: '15085550100', channel: 'meta', names: ['Vecino Demo'], units: ['Z9'], lastAt: at(20) }] };
            const push = () => { if (window.__msgCb4) window.__msgCb4(window.__chatMsgs.map((m) => ({ ...m })), null); };
            window.sisdelChats = { available: true, state, uid: 'yo-uid',
                get canDeleteAll() { return window.__canAll; },
                hiddenBy: (m) => SisdelFinanzasChats.hiddenBy(m, 'yo-uid'), errorInfo: SisdelFinanzasChats.errorInfo,
                subscribe: (cb) => { cb(state); return () => {}; },
                watchMessages: (id, cb) => { window.__msgCb4 = cb; push(); return () => {}; },
                deleteMessage: async (chatId, id, scope, restore) => {
                    window.__dels.push({ chatId, id, scope, restore });
                    const m = window.__chatMsgs.find((x) => x.id === id);
                    const phone = m.ack === 'failed' ? 'no-llego' : (m.channel === 'meta' ? 'queda' : 'retirado');
                    if (scope === 'yo') { m.hiddenFor = restore ? {} : { 'yo-uid': { at: new Date().toISOString(), name: 'Yo' } }; }
                    else m.deleted = restore ? null : { at: new Date().toISOString(), byId: 'yo-uid', byName: 'Oficina <i>Demo</i>', phone };
                    push();
                    return { ok: true, scope, restored: !!restore, changed: true, ...(scope === 'todos' && !restore ? { phone } : {}) };
                },
                send: async () => ({ ok: true }), loadMedia: async () => ({ ok: false }), markRead: async () => ({ ok: true }), loadHistory: async () => ({ ok: true, saved: 0 }),
                messageIndex: () => ({ entries: [], complete: true }), loadMessageIndex: async () => ({ changed: 0 }), searchMessages: () => ({ results: [], tokens: [] }), snippet: (t) => t
            };
        })()`);
        await oikos(`(() => { window.__realAlert4 = window.alert; window.__alerts4 = []; window.alert = (m) => { window.__alerts4.push(String(m)); }; navigate('chats'); openChat('15085550100'); })()`);
        const BUBBLES = `(() => { const box = document.getElementById('chat-messages'); return Array.from(box.querySelectorAll('[data-msg-id]')).map((el) => ({ id: el.dataset.msgId, del: !!el.querySelector('button.chat-del'), err: (el.querySelector('.chat-err') || {}).textContent || '', errTitle: el.querySelector('.chat-err') ? el.querySelector('.chat-err').title : '', gone: (el.querySelector('.chat-gone') || {}).textContent || '', restore: !!el.querySelector('.chat-gone button'), text: el.textContent, hasTag: !!el.querySelector('b, i:not(.fas):not(.far):not(.fab)') })); })()`;
        let bubbles = await oikos(BUBBLES);
        const byId = (list, id) => list.find((b) => b.id === id) || {};
        record('un mensaje que Meta no entrego dice el motivo en español (y lo que respondio WhatsApp queda al pasar el raton)', /^No se envió: Meta no lo entregó/.test(byId(bubbles, 'ko-1').err) && /Estados Unidos \(\+1\)/.test(byId(bubbles, 'ko-1').err) && /healthy ecosystem engagement/.test(byId(bubbles, 'ko-1').errTitle) && /131049/.test(byId(bubbles, 'ko-1').errTitle), JSON.stringify(byId(bubbles, 'ko-1')));
        record('el que el servidor reenvio solo lo dice', /Reenviado como aviso general: Meta no entregó el mensaje corto/.test(byId(bubbles, 're-1').text) && !byId(bubbles, 're-1').err);
        equal('cada mensaje ENVIADO tiene su boton de borrar; el recibido no; lo escrito va escapado', [bubbles.map((b) => [b.id, b.del]), byId(bubbles, 'ok-1').hasTag, /<b>le atendemos<\/b>/.test(byId(bubbles, 'ok-1').text)], [[['in-1', false], ['ok-1', true], ['re-1', true], ['ko-1', true], ['um-1', true]], false, true]);
        const MODAL = `(() => { const m = document.getElementById('modal-chat-delete'); return { open: !m.classList.contains('hidden-section'), preview: document.getElementById('chat-del-preview').textContent, phone: document.getElementById('chat-del-phone').textContent, note: document.getElementById('chat-del-all-note').textContent, allOff: document.getElementById('chat-del-all').disabled, meOff: document.getElementById('chat-del-me').disabled }; })()`;
        await oikos(`chatAskDelete('ko-1')`);
        let modal = await oikos(MODAL);
        record('la ventana de un mensaje que no se envio: lo escrito, que el vecino no lo recibio y las dos opciones encendidas', modal.open && modal.preview === 'BUENOS DIAS' && /no se envió: el vecino no lo recibió/.test(modal.phone) && /para todos los usuarios de la oficina/.test(modal.note) && !modal.allOff && !modal.meOff, JSON.stringify(modal));
        await oikos(`(async () => { chatDeleteRun('todos'); await new Promise((r) => setTimeout(r, 500)); })()`);
        bubbles = await oikos(BUBBLES);
        const bar = () => oikos(`(() => { const b = document.getElementById('chat-deleted-bar'); return [!b.classList.contains('hidden'), b.textContent]; })()`);
        equal('borrado para todos: lo hace el servidor con el chat, el mensaje y el alcance; deja de verse y la barra dice cuantos hay borrados', [await page.evaluate('window.__dels'), bubbles.map((b) => b.id), (await bar())[0], /1 mensaje borrado/.test((await bar())[1]), /Ver borrados/.test((await bar())[1]), (await oikos(MODAL)).open], [[{ chatId: '15085550100', id: 'ko-1', scope: 'todos', restore: false }], ['in-1', 'ok-1', 're-1', 'um-1'], true, true, true, false]);
        await oikos(`chatToggleDeleted()`);
        bubbles = await oikos(BUBBLES);
        record('«Ver borrados» lo muestra con quien lo borro (escapado), que el vecino no lo recibio y Restaurar', bubbles.length === 5 && /Borrado para todos por Oficina <i>Demo<\/i>/.test(byId(bubbles, 'ko-1').gone) && /el vecino no lo recibió/.test(byId(bubbles, 'ko-1').gone) && byId(bubbles, 'ko-1').restore && !byId(bubbles, 'ko-1').del && !byId(bubbles, 'ko-1').hasTag && /Ocultar borrados/.test((await bar())[1]), JSON.stringify(byId(bubbles, 'ko-1')));
        await oikos(`(async () => { chatRestore('ko-1', 'todos'); await new Promise((r) => setTimeout(r, 400)); })()`);
        equal('restaurarlo lo pide al servidor y vuelve a verse como antes (sin la barra)', [(await page.evaluate('window.__dels[1]')), byId(await oikos(BUBBLES), 'ko-1').del, (await bar())[0]], [{ chatId: '15085550100', id: 'ko-1', scope: 'todos', restore: true }, true, false]);
        // Uno que ya salio por el WhatsApp oficial: la ventana dice ANTES que en el telefono del vecino se queda
        await oikos(`chatAskDelete('ok-1')`);
        modal = await oikos(MODAL);
        record('uno que ya salio por el WhatsApp oficial: avisa que Meta no deja retirarlo del telefono del vecino (y lo escrito va como texto)', modal.open && modal.preview === 'Con gusto <b>le atendemos</b>' && /Meta no permite retirar un mensaje enviado/.test(modal.phone) && /En el teléfono del vecino NO se borra/.test(modal.note), JSON.stringify(modal));
        await oikos(`(async () => { chatDeleteRun('yo'); await new Promise((r) => setTimeout(r, 500)); })()`);
        bubbles = await oikos(BUBBLES);
        equal('borrado solo para mi: deja de verlo quien lo borro', [(await page.evaluate('window.__dels[2]')), bubbles.map((b) => b.id), /1 mensaje borrado/.test((await bar())[1])], [{ chatId: '15085550100', id: 'ok-1', scope: 'yo', restore: false }, ['in-1', 're-1', 'ko-1', 'um-1'], true]);
        await oikos(`(() => { chatShowDeleted = true; renderChatMessages(); })()`);
        record('y en «Ver borrados» dice que es solo para usted, con Restaurar', /^Borrado solo para usted/.test(byId(await oikos(BUBBLES), 'ok-1').gone.trim()) && byId(await oikos(BUBBLES), 'ok-1').restore);
        await oikos(`(async () => { chatRestore('ok-1', 'yo'); await new Promise((r) => setTimeout(r, 400)); chatShowDeleted = false; renderChatMessages(); })()`);
        // Uno que salio por el numero anterior (UltraMsg): se intenta retirar del WhatsApp del vecino
        await oikos(`chatAskDelete('um-1')`);
        modal = await oikos(MODAL);
        record('uno que salio por UltraMsg: dice que se intenta retirar del WhatsApp del vecino', modal.open && /se intenta retirar del WhatsApp del vecino/.test(modal.note), JSON.stringify(modal));
        await oikos(`closeModal('modal-chat-delete')`);
        // Sin el privilegio de borrar para todos: la opcion sale apagada y dice por que; solo para mi sigue
        await page.evaluate('window.__canAll = false');
        await oikos(`chatAskDelete('um-1')`);
        modal = await oikos(MODAL);
        const before = await page.evaluate('window.__dels.length');
        await oikos(`(async () => { chatDeleteRun('todos'); await new Promise((r) => setTimeout(r, 300)); })()`);
        equal('sin el privilegio, «para todos» sale apagada, dice cual privilegio falta y no llama al servidor', [modal.allOff, modal.meOff, /Borrar mensajes del chat para todos/.test(modal.note), (await page.evaluate('window.__dels.length')) - before], [true, false, true, 0]);
        await oikos(`closeModal('modal-chat-delete')`);
        // Con todo borrado para todos (y sin poder restaurar lo de todos), el chat lo dice en vez de quedar en blanco
        await page.evaluate(`(() => { window.__chatMsgs.forEach((m) => { m.deleted = { at: new Date().toISOString(), byId: 'otro', byName: 'Otra', phone: 'queda' }; }); window.__msgCb4(window.__chatMsgs.map((m) => ({ ...m })), null); })()`);
        record('si todos los mensajes estan borrados, el chat lo dice y ofrece verlos', /están borrados/.test(await oikos(`document.getElementById('chat-messages').textContent`)) && /5 mensajes borrados/.test((await bar())[1]));
        await oikos(`chatToggleDeleted()`);
        record('sin el privilegio no hay Restaurar en lo borrado para todos', (await oikos(BUBBLES)).every((b) => b.gone && !b.restore));
        equal('nada de esto abrio un cuadro de error', await oikos('window.__alerts4'), []);
        await page.evaluate(`(() => { window.sisdelChats = window.__realChats4; })()`);
        await oikos(`(() => { window.alert = window.__realAlert4; chatMessages = []; chatCurrentId = null; chatShowDeleted = false; navigate('dashboard'); })()`);
        }

        console.log('\nLote o casa');
        const finRef = (id) => condoRef.collection('finanzas_residentes').doc(id);
        // El formulario de un residente nuevo pide el tipo; el de uno que ya existia sin tipo se puede editar sin elegirlo
        // Dos botones: Solo lote y Casa con lote. Un residente nuevo no se guarda sin elegir uno
        const pressed = `[document.getElementById('res-unit-type').value, document.getElementById('res-type-lote').getAttribute('aria-checked'), document.getElementById('res-type-casa').getAttribute('aria-checked')]`;
        equal('residente nuevo: ningun boton elegido', await oikos(`(() => { navigate('residents'); openModal('modal-resident'); return ${pressed}; })()`), ['', 'false', 'false']);
        const residentsBefore = await oikos(`Store.getRaw('residents').length`);
        const refused = await oikos(`(() => { let msg = ''; const real = window.alert; window.alert = (m) => { msg = m; }; document.getElementById('res-name').value = 'Prueba Sin Tipo'; handleResidentSubmit({ preventDefault() {} }); window.alert = real; return msg; })()`);
        equal('sin elegir el tipo no se guarda y avisa', [refused.includes('Solo lote') && refused.includes('Casa con lote'), await oikos(`Store.getRaw('residents').length`)], [true, residentsBefore]);
        equal('al pulsar Casa con lote queda elegido y Solo lote deja de estarlo', await oikos(`(() => { document.getElementById('res-type-casa').click(); return ${pressed}; })()`), ['casa', 'false', 'true']);
        equal('al pulsar Solo lote cambia', await oikos(`(() => { document.getElementById('res-type-lote').click(); const out = ${pressed}; closeModal('modal-resident'); return out; })()`), ['lote', 'true', 'false']);
        equal('residente que ya existia: sin tipo y con los dos botones sin elegir', await oikos(`(() => { editResident('u-ana'); return [...${pressed}, Store.get('residents').find(r => r.id === 'u-ana').unitType === undefined]; })()`), ['', 'false', 'false', true]);
        // Marcar a Ana como casa con lote desde su formulario
        await oikos(`(() => { document.getElementById('res-type-casa').click(); handleResidentSubmit({ preventDefault() {} }); })()`);
        equal('guardar con la flecha en Casa deja el tipo en el residente', await oikos(`Store.get('residents').find(r => r.id === 'u-ana').unitType`), 'casa');
        equal('se guarda en la nube con los datos financieros', await idle(), 'ok');
        equal('en finanzas_residentes (no en el vecino de SISDEL)', [(await finRef('u-ana').get()).get('unitType'), (await condoRef.collection('usuarios').doc('u-ana').get()).get('unitType')], ['casa', undefined]);
        // La lista
        equal('la lista solo con casa con lote muestra a Ana y los conteos de cada tipo salen en el filtro', await oikos(`(() => { resTypeChanged('casa'); const ids = visibleResidents().map(r => r.id); const opts = [...document.querySelectorAll('#res-type-filter option')].map(o => o.textContent); resTypeChanged(''); return [ids, opts[2], opts[1]]; })()`), [['u-ana'], 'Casa con lote (1)', 'Solo lote (1)']);
        equal('el tipo se ve bajo la referencia y "casa" lo encuentra en la busqueda', await oikos(`(() => { const s = document.getElementById('res-search'); s.value = 'casa'; resSearchChanged(); const ids = visibleResidents().map(r => r.id); const chip = document.querySelector('#residents-table-body tr .uppercase.block') ? document.querySelector('#residents-table-body tr .uppercase.block').textContent : ''; s.value = ''; resSearchChanged(); return [ids.includes('u-ana'), chip]; })()`), [true, 'Casa con lote']);
        // Sin marcar, el tipo lo dice el agua (el agua se cobra solo a los lotes con casa): los Recordatorios usan el mismo tipo
        equal('sin marcar, quien paga agua cuenta como casa con lote y quien no, como solo lote (tambien en Recordatorios)', await oikos(`(() => {
            const res = Store.get('residents'); res.find(r => r.id === 'u-maria').waterUnits = 1; Store.set('residents', res);
            const m = Store.get('residents').find(r => r.id === 'u-maria');
            const out = [unitTypeOf(m), unitTypeLabel(m), remPassFilters(m, '', 'casa'), remPassFilters(m, '', 'lote')];
            const back = Store.get('residents'); back.find(r => r.id === 'u-maria').waterUnits = 0; Store.set('residents', back);
            return out;
        })()`), ['casa', 'Casa con lote', true, false]);
        await idle();
        // Marcar tipo en bloque: solo a los que no se han marcado
        const withoutType = await oikos(`(() => { openBulkType(); return [Store.get('residents').filter(r => !r.unitType).length, document.getElementById('bt-summary').textContent]; })()`);
        record('Marcar tipo avisa cuantos faltan', withoutType[0] >= 1 && withoutType[1].includes(String(withoutType[0])), JSON.stringify(withoutType));
        // El agua de Maria sube a 1 antes de marcar segun el agua: ella pasa a casa con lote, los demas a solo lote
        await oikos(`(() => { const res = Store.get('residents'); res.find(r => r.id === 'u-maria').waterUnits = 1; Store.set('residents', res); })()`);
        const countsLine = await oikos(`(() => { openBulkType(); return document.getElementById('bt-agua-counts').textContent; })()`);
        record('Marcar tipo dice cuantos serian casa con lote y cuantos solo lote segun el agua', /^1 casa\(s\) con lote y \d+ solo lote$/.test(countsLine), countsLine);
        await oikos(`applyBulkType('agua')`);
        equal('Marcar segun el agua deja a Maria como casa con lote, a los demas como solo lote, y no toca a Ana (casa con lote)', await oikos(`Store.get('residents').map(r => [r.id, r.unitType]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))`).then((rows) => [rows.every((r) => r[0] === 'u-ana' || r[0] === 'u-maria' ? r[1] === 'casa' : r[1] === 'lote'), rows.length > 1]), [true, true]);
        equal('se guarda en la nube', await idle(), 'ok');
        equal('en la nube, Maria quedo como casa (por el agua) y Ana sigue como casa', [(await finRef('u-maria').get()).get('unitType'), (await finRef('u-ana').get()).get('unitType')], ['casa', 'casa']);
        // Maria vuelve a no pagar agua para que lo que sigue sea el mismo escenario de siempre (solo Ana es casa con lote)
        await oikos(`(() => { const res = Store.get('residents'); const m = res.find(r => r.id === 'u-maria'); m.waterUnits = 0; m.unitType = 'lote'; Store.set('residents', res); })()`);
        await idle();
        equal('ya no queda ninguno sin indicar y el boton Marcar tipo se oculta', await oikos(`(() => { renderResidents(); return [Store.get('residents').filter(r => !r.unitType).length, document.getElementById('res-bulk-type-btn').classList.contains('hidden')]; })()`), [0, true]);
        // Los reportes por residente
        equal('Tabla general de casa con lote trae solo a Ana; de solo lote, a los demas', await oikos(`(() => { repTypeFilter = 'casa'; const a = sisdelPayMap().map.rows.map(x => x.resident.id); repTypeFilter = 'lote'; const l = sisdelPayMap().map.rows.map(x => x.resident.id); repTypeFilter = ''; const all = sisdelPayMap().map.rows.length; return [a, l.includes('u-ana'), l.length + a.length === all]; })()`), [['u-ana'], false, true]);
        equal('el texto de Morosos, Tabla general y Listado de propietarios dice casa con lote', await oikos(`(() => { repTypeFilter = 'casa'; const out = [buildMorososReport().summary, buildPayMapReport().summary, buildOwnersReport().summary].map(t => t.includes('casa con lote')); repTypeFilter = ''; return out; })()`), [true, true, true]);
        equal('el Listado de propietarios de casa con lote trae una fila', await oikos(`(() => { repTypeFilter = 'casa'; const n = buildOwnersReport().rows.length; repTypeFilter = ''; return n; })()`), 1);
        equal('el filtro de los reportes aparece en los reportes por residente y no en los de dinero', await oikos(`(() => { const out = []; ['morosos', 'pay-map', 'owners', 'income', 'month-balance'].forEach(k => { selectReport(k); out.push(document.getElementById('rep-type-wrap').style.display !== 'none'); }); return out; })()`), [true, true, true, false, false]);

        console.log('\nCasa en Airbnb: la casilla del formulario, la lista, el filtro, la busqueda y los reportes');
        const airbnbVis = `const vis = (id) => !document.getElementById(id).classList.contains('hidden');`;
        const airbnbOpen = await oikos(`(() => { ${airbnbVis} editResident('u-ana'); return [vis('res-airbnb-wrap'), vis('res-airbnb-more'), document.getElementById('res-airbnb').checked]; })()`);
        equal('casa con lote: sale la casilla de Airbnb, sin marcar y sin los datos del encargado', airbnbOpen, [true, false, false]);
        const airbnbSaved = await oikos(`(async () => {
            ${airbnbVis}
            document.getElementById('res-airbnb').click();
            const more = vis('res-airbnb-more');
            document.getElementById('res-airbnb-host').value = '  Lucía   <b>Prueba</b> ';
            document.getElementById('res-airbnb-phone').value = '5555-1234 ext';
            handleResidentSubmit({ preventDefault() {} });
            await new Promise((r) => setTimeout(r, 400));
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            return [more, r.airbnb, r.airbnbHost, r.airbnbPhone, Store.get('residents').filter((x) => x.airbnb !== undefined).map((x) => x.id)];
        })()`);
        equal('al marcarla pide el encargado y su telefono (opcionales); se guarda limpio y solo en ese residente', airbnbSaved, [true, true, 'Lucía <b>Prueba</b>', '5555-1234', ['u-ana']]);
        equal('se guarda en la nube', await idle(), 'ok');
        equal('en finanzas_residentes (no en el vecino de SISDEL)', [(await finRef('u-ana').get()).get('airbnb'), (await finRef('u-ana').get()).get('airbnbHost'), (await condoRef.collection('usuarios').doc('u-ana').get()).get('airbnb')], [true, 'Lucía <b>Prueba</b>', undefined]);
        const airbnbList = await oikos(`(() => {
            resTypeChanged('airbnb'); const ids = visibleResidents().map((r) => r.id);
            const opt = [...document.querySelectorAll('#res-type-filter option')].map((o) => o.textContent).find((t) => /Airbnb/.test(t));
            const badge = document.querySelector('#residents-table-body .resident-airbnb');
            const out = { ids, opt, badge: badge ? badge.textContent.trim() : null, title: badge ? badge.getAttribute('title') : null, html: badge ? !!badge.querySelector('b') : null };
            resTypeChanged('');
            const s = document.getElementById('res-search'); s.value = 'airbnb'; resSearchChanged(); out.search = visibleResidents().map((r) => r.id);
            s.value = 'lucia prueba'; resSearchChanged(); out.host = visibleResidents().map((r) => r.id);
            s.value = ''; resSearchChanged();
            return out;
        })()`);
        equal('el filtro "Casa en Airbnb" trae solo a Ana, con su cuenta', [airbnbList.ids, airbnbList.opt], [['u-ana'], 'Casa en Airbnb (1)']);
        equal('bajo la referencia dice Airbnb, con el encargado al pasar el raton (el nombre escapado: no se vuelve HTML)', [airbnbList.badge, airbnbList.title, airbnbList.html], ['Airbnb', 'Casa en Airbnb (se renta por días) · Encargado: Lucía <b>Prueba</b>, 5555-1234', false]);
        equal('la busqueda la encuentra por "airbnb" y por el nombre del encargado', [airbnbList.search, airbnbList.host], [['u-ana'], ['u-ana']]);
        equal('los reportes por residente se filtran por casas en Airbnb y lo dicen', await oikos(`(() => { repTypeFilter = 'airbnb'; const out = [buildOwnersReport().rows.length, buildOwnersReport().summary.includes('casas en Airbnb')]; repTypeFilter = ''; return out; })()`), [1, true]);
        const airbnbLot = await oikos(`(async () => {
            ${airbnbVis}
            editResident('u-ana'); const on = document.getElementById('res-airbnb').checked && vis('res-airbnb-more');
            document.getElementById('res-type-lote').click(); const hidden = !vis('res-airbnb-wrap');
            document.getElementById('res-type-casa').click(); const back = vis('res-airbnb-wrap') && vis('res-airbnb-more');
            closeModal('modal-resident'); await new Promise((r) => setTimeout(r, 400));
            editResident('u-maria'); const lot = !vis('res-airbnb-wrap');
            closeModal('modal-resident'); await new Promise((r) => setTimeout(r, 400));
            return [on, hidden, back, lot];
        })()`);
        equal('al abrirla de nuevo sigue marcada; con Solo lote la casilla no sale (y vuelve con Casa con lote); un lote no la tiene', airbnbLot, [true, true, true, true]);
        const airbnbOff = await oikos(`(async () => {
            editResident('u-ana'); document.getElementById('res-airbnb').click(); handleResidentSubmit({ preventDefault() {} });
            await new Promise((r) => setTimeout(r, 400));
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            return [r.airbnb, r.airbnbHost, r.airbnbPhone, isAirbnb(r)];
        })()`);
        equal('al desmarcarla deja de ser casa en Airbnb y se quitan el encargado y su telefono', airbnbOff, [false, '', '', false]);
        equal('y se guarda en la nube', [await idle(), (await finRef('u-ana').get()).get('airbnb')], ['ok', false]);

        console.log('\nHistorial de nombres del residente (2026-12-16)');
        {
            const before = await oikos(`(() => { const r = Store.get('residents').find((x) => x.id === 'u-maria'); editResident('u-maria');
                const btn = document.getElementById('res-name-history-btn');
                const shown = !!btn && !btn.classList.contains('hidden');
                const el = document.getElementById('res-name'); el.value = 'Maria Nueva Duena'; el.dispatchEvent(new Event('input', { bubbles: true }));
                const note = document.getElementById('res-name-change-note');
                return { name: r.name, shown, note: note.classList.contains('hidden') ? '' : note.textContent }; })()`);
            record('Editar residente trae el boton Historial de nombres', before.shown, JSON.stringify(before));
            record('al escribir otro nombre avisa que el de antes pasara al historial', before.note.includes(before.name) && /historial de nombres anteriores/.test(before.note), JSON.stringify(before.note));
            await oikos(`(() => { handleResidentSubmit({ preventDefault() {} }); })()`);
            equal('el nombre nuevo se guarda en la nube', await idle(), 'ok');
            const arrived = await oikos(`(async () => { for (let i = 0; i < 120; i++) { const m = window.sisdelNameHistories; const l = m && m.get('u-maria'); if (l && l.some((x) => x.field === 'name' && x.name === ${JSON.stringify(before.name)})) return true; await new Promise((r) => setTimeout(r, 250)); } return false; })()`);
            record('el servidor guarda el nombre anterior y llega solo a OIKOS', arrived);
            const shown = await oikos(`(() => { editResident('u-maria'); const count = document.getElementById('res-name-history-count').textContent; openNameHistory('name');
                const sec = document.querySelector('#nh-body section[data-nh="name"]');
                const out = { count, first: document.querySelector('#nh-body section').dataset.nh, names: [...sec.querySelectorAll('.nh-name')].map((x) => x.textContent), current: sec.querySelector('.nh-current').textContent, text: sec.textContent.replace(/\\s+/g, ' ') };
                closeModal('modal-name-history'); closeModal('modal-resident'); return out; })()`);
            record('la ventana muestra el nombre anterior, el actual, quien lo cambio y por cual', shown.count === '1' && shown.first === 'name' && shown.names[0] === before.name && shown.current === 'Maria Nueva Duena' && /Lo reemplazó: Maria Nueva Duena/.test(shown.text) && /Hasta el/.test(shown.text), JSON.stringify(shown));
            const found = await oikos(`(async () => { const q = document.getElementById('res-search'); navigate('residents'); q.value = ${JSON.stringify(before.name.split(' ')[0].toLowerCase())}; resSearchChanged(); await new Promise((r) => setTimeout(r, 500));
                const ids = visibleResidents().map((r) => r.id); q.value = ''; resSearchChanged(); return ids; })()`);
            record('la busqueda de residentes encuentra al vecino por su nombre anterior', found.includes('u-maria'), JSON.stringify(found));
            // Se devuelve el nombre de siempre (las pruebas que siguen lo usan): queda tambien en el historial
            await oikos(`(() => { editResident('u-maria'); document.getElementById('res-name').value = ${JSON.stringify(before.name)}; handleResidentSubmit({ preventDefault() {} }); })()`);
            equal('el nombre de siempre vuelve y se guarda', await idle(), 'ok');
            const nobody = await oikos(`(() => { openModal('modal-resident'); const hidden = document.getElementById('res-name-history-btn').classList.contains('hidden'); closeModal('modal-resident'); return hidden; })()`);
            record('un residente nuevo no tiene el boton', nobody === true);
        }

        console.log('\nFases: la flecha de Por fase y asignarlas por sector');
        equal('la fase se nombra una sola vez y el sector sale de las letras de la referencia', await oikos(`[faseLabel('2'), faseLabel('Fase 3'), faseLabel('2A'), sectorOfUnit({ unit: 'A001' }), sectorOfUnit({ unit: 'ba12' }), sectorOfUnit({ unit: '024' })]`), ['Fase 2', 'Fase 3', 'Fase 2A', 'A', 'BA', '']);
        await oikos(`(() => { setReminderMode('varios'); openReminders(); renderRemindersList('fase'); })()`);
        equal('sin fases anotadas: la flecha esta apagada y avisa, con el boton para asignarlas por sector', await oikos(`(() => { const s = document.getElementById('rem-fase-select'); return [s.disabled, s.textContent.trim(), !document.getElementById('rem-fase-empty').classList.contains('hidden'), !document.getElementById('rem-fase-assign').classList.contains('hidden')]; })()`), [true, 'Sin fases anotadas', true, true]);
        const sectorsShown = await oikos(`(() => { openAssignFases(); return [...document.querySelectorAll('#af-body tr')].map((tr) => [tr.children[0].textContent, tr.children[1].textContent, tr.children[2].textContent]); })()`);
        equal('Fases por sector: cada sector con cuantos lotes tiene y su fase de ahora', sectorsShown, [['CASA', '2', 'sin fase']]);
        await oikos(`(() => { document.querySelector('#af-body input[data-sector="CASA"]').value = '4'; applyAssignFases(); })()`);
        equal('Aplicar pone la fase a todos los lotes del sector', await oikos(`Store.get('residents').map((r) => r.fase)`), ['4', '4']);
        equal('se guarda en la nube (en el vecino de SISDEL)', await idle(), 'ok');
        equal('en la nube Ana tiene la fase 4', (await condoRef.collection('usuarios').doc('u-ana').get()).get('fase'), '4');
        equal('Por fase muestra ahora la flecha con la fase y cuantos hay', await oikos(`(() => { renderRemindersList('fase'); const s = document.getElementById('rem-fase-select'); return [s.disabled, [...s.options].map((o) => o.textContent), s.value, document.getElementById('rem-fase-empty').classList.contains('hidden')]; })()`), [false, ['Fase 4 (2)'], '4', true]);
        equal('con "No cambiar a los que ya tienen fase" marcado no se pisa la fase que ya existe', await oikos(`(() => { openAssignFases(); document.querySelector('#af-body input[data-sector="CASA"]').value = '5'; document.getElementById('af-keep').checked = true; applyAssignFases(); const out = [...new Set(Store.get('residents').map((r) => r.fase))]; closeModal('modal-assign-fases'); return out; })()`), ['4']);
        equal('sin esa marca si se cambia', await oikos(`(() => { openAssignFases(); document.querySelector('#af-body input[data-sector="CASA"]').value = '5'; document.getElementById('af-keep').checked = false; applyAssignFases(); return [...new Set(Store.get('residents').map((r) => r.fase))]; })()`), ['5']);
        await oikos(`closeModal('modal-reminders')`);

        // ───────── Descontar mora (pedido del dueno el 2026-11-18) ─────────
        console.log('\nDescontar mora: pestana del Ingreso, reporte y nube');
        equal('sin regla de mora la pestana Descontar mora no se ve', await oikos(`(() => { navigate('accounting'); openModal('modal-income'); document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts(); const t = document.getElementById('inc-tab-descuento'); const out = t.classList.contains('hidden'); closeModal('modal-income'); return out; })()`), true);
        await sleep(350);
        // La regla de mora de La Perla solo en la pantalla (no se guarda) y dos cuotas viejas de Ana, de verdad (van a la nube)
        await oikos(`(() => {
            window.__real = { alert: window.alert, confirm: window.confirm, prompt: window.prompt, get: Store.get };
            window.__alerts = []; window.__confirms = [];
            window.alert = (m) => { window.__alerts.push(String(m)); }; window.confirm = (m) => { window.__confirms.push(String(m)); return true; }; window.prompt = () => 'prueba';
            Store.get = (k) => (k === 'settings' ? Object.assign({}, window.__real.get(k), { moraRules: [{ from: '2000-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] }) : window.__real.get(k));
            const txs = Store.get('transactions');
            ['07', '08'].forEach((m) => txs.push({ id: 'disc-test-' + m, date: '2026-' + m + '-05T12:00:00.000Z', type: 'charge', kind: 'fee', period: '2026-' + m, amount: 300, manual: true, concept: 'Cuota de prueba ' + m, resiId: 'u-ana' }));
            Store.set('transactions', txs);
        })()`);
        equal('las cuotas de prueba se guardan', await idle(), 'ok');
        const discStart = await oikos(`(() => {
            navigate('accounting'); openModal('modal-income'); document.getElementById('inc-resident').value = 'u-ana'; updateIncomeConcepts();
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            const st = SisdelMora.stateOf('u-ana', Store.get('transactions'), Store.get('settings'), localDayKey(new Date()));
            const mora = (id) => (st.items.find((i) => i.id === id) || {}).mora || 0;
            const tab = document.getElementById('inc-tab-descuento');
            return { tab: !tab.classList.contains('hidden') && getComputedStyle(tab).display !== 'none', owed: sisdelOwedOf(r), m07: mora('disc-test-07'), m08: mora('disc-test-08'), all: st.mora };
        })()`);
        record('con regla de mora la pestana Descontar mora se ve y Ana debe mora de julio y agosto', discStart.tab && discStart.m07 > discStart.m08 && discStart.m08 > 0 && discStart.owed.mora >= discStart.m07 + discStart.m08 - 0.01, JSON.stringify(discStart));
        // La mora se carga el dia 6 de cada mes (pedido del usuario el 2026-11-19): cada cuota lleva 3 % (Q 9 de Q 300) por cada
        // dia 6 que paso desde que vencio, y la ventana del ingreso dice cuando es el proximo cargo si no paga antes
        const steps = await oikos(`(() => {
            const settings = Store.get('settings');
            const today = localDayKey(new Date());
            const when = SisdelMora.chargeDates(settings, today);
            const count = (period) => { let n = 0; const p = SisdelMora.periodDays(period); for (let d = p.last + 6; d <= SisdelMora.dayOfKey(today); d++) if (SisdelMora.keyOfDay(d).slice(8) === '06') n++; return n; };
            const st = SisdelMora.stateOf('u-ana', Store.get('transactions'), settings, today);
            const nextCapital = st.items.filter((i) => i.kind === 'fee' && i.capital > 0 && i.dueDate < when.next).reduce((a, i) => a + i.capital, 0);
            const el = document.getElementById('inc-bal-next');
            return { m07: count('2026-07') * 9, m08: count('2026-08') * 9, day: when.dayOfMonth, text: el.textContent, shown: !el.classList.contains('hidden'),
                expected: [sisdelDayText(when.next), formatMoney(Math.round(nextCapital * 3) / 100)], rule: sisdelMoraRuleText() };
        })()`);
        equal('la mora de cada cuota son los cargos de Q 9.00 de cada dia 6 desde que vencio (julio y agosto)', [discStart.m07, discStart.m08, steps.day], [steps.m07, steps.m08, 6]);
        record('la ventana del ingreso dice cuando se carga la proxima mora y cuanto, si no paga antes', steps.shown && steps.text.includes('el ' + steps.expected[0]) && steps.text.includes(steps.expected[1]) && /Hasta entonces su saldo no cambia/.test(steps.text), JSON.stringify(steps));
        record('el texto de la regla dice que se carga el dia 6', /cargado el día 6 de cada mes/.test(steps.rule), steps.rule);
        equal('la pestana se abre mas ancha, sin el boton Registrar, con la tabla de cuotas (casilla solo en los meses con mora)', await oikos(`(() => { setIncTab('descuento'); const rows = [...document.querySelectorAll('#disc-rows tr')]; return [!document.getElementById('inc-pane-descuento').classList.contains('hidden'), document.getElementById('inc-pane-pago').classList.contains('hidden'), document.getElementById('inc-modal-box').classList.contains('max-w-3xl'), document.getElementById('btn-inc-reg').classList.contains('hidden'), rows.length >= 2, document.querySelectorAll('#disc-rows input[data-id="disc-test-07"]').length, document.querySelectorAll('#disc-rows input[data-id="disc-test-08"]').length, document.getElementById('inc-tab-descuento').getAttribute('aria-selected')]; })()`), [true, true, true, true, true, 1, 1, 'true']);
        const markJul = await oikos(`(() => { document.querySelector('#disc-rows input[data-id="disc-test-07"]').click(); return [document.getElementById('disc-total').textContent, document.getElementById('disc-count').textContent, document.getElementById('disc-after').textContent, document.getElementById('disc-owed').textContent]; })()`);
        equal('marcar julio suma su mora y dice cuanto deberia con el descuento', markJul, await oikos(`[formatMoney(${discStart.m07}), '1 mes marcado', formatMoney(Math.round((${discStart.owed.total} - ${discStart.m07}) * 100) / 100), formatMoney(${discStart.owed.total})]`));
        equal('Marcar todos suma toda la mora', await oikos(`(() => { document.getElementById('disc-all').click(); return document.getElementById('disc-total').textContent === formatMoney(${discStart.owed.mora}); })()`), true);
        const byAmount = Math.round((discStart.m08 + 1) * 100) / 100;
        const amountRows = await oikos(`(() => { const el = document.getElementById('disc-amount'); el.value = '${byAmount.toFixed(2)}'; el.dispatchEvent(new Event('input', { bubbles: true })); const cell = (id) => { const row = document.querySelector('#disc-rows input[data-id="' + id + '"]').closest('tr'); return row.children[5].textContent; }; return [document.getElementById('disc-total').textContent, cell('disc-test-08'), cell('disc-test-07'), document.getElementById('disc-amount-note').textContent.startsWith('Se descuenta de:')]; })()`);
        equal('un total se descuenta primero del mes mas reciente con mora (agosto entero) y lo que falta del anterior (julio Q1.00)', amountRows, await oikos(`[formatMoney(${byAmount}), '-' + formatMoney(${discStart.m08}), '-' + formatMoney(1), true]`));
        const txCount = () => oikos(`Store.get('transactions').filter((t) => t.type === 'mora_discount').length`);
        const d0 = await txCount();
        equal('sin motivo el boton esta apagado y no se registra nada', await oikos(`(() => { window.__alerts.length = 0; const off = document.getElementById('disc-apply').disabled; applyMoraDiscount(); return [off, window.__alerts.some((m) => m.includes('motivo'))]; })()`), [true, true]);
        equal('(nada se guardo)', await txCount(), d0);
        const applied = await oikos(`(() => {
            const reason = document.getElementById('disc-reason'); reason.value = 'Acuerdo de pago de prueba'; reason.dispatchEvent(new Event('input', { bubbles: true }));
            const on = !document.getElementById('disc-apply').disabled;
            window.__confirms.length = 0;
            document.getElementById('disc-apply').click();
            const tx = Store.get('transactions').filter((t) => t.type === 'mora_discount').pop();
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            return { on, confirm: window.__confirms[0] || '', tx, owed: sisdelOwedOf(r), who: window.parent.sisdelWho, done: document.getElementById('disc-done').textContent, cash: isCashTx(tx) };
        })()`);
        record('con el motivo se enciende, pide confirmar (monto, meses y motivo) y lo registra', applied.on && applied.confirm.includes('Descontar') && applied.confirm.includes('Acuerdo de pago de prueba') && applied.tx && applied.tx.type === 'mora_discount', JSON.stringify([applied.on, applied.confirm.slice(0, 160)]));
        equal('el descuento guarda sus cuotas (agosto entero y Q1.00 de julio), el motivo, quien lo hizo y lo que debia antes y despues', [applied.tx.amount, applied.tx.moraItems.map((x) => [x.id, x.amount]), applied.tx.reason, applied.tx.byId === applied.who.id && !!applied.who.id, applied.tx.before.total, applied.tx.after.total, applied.tx.mode],
            [byAmount, [['disc-test-08', discStart.m08], ['disc-test-07', 1]], 'Acuerdo de pago de prueba', true, discStart.owed.total, Math.round((discStart.owed.total - byAmount) * 100) / 100, 'monto']);
        equal('lo que debe Ana baja exactamente lo descontado (y solo la mora: lo pendiente no cambia)', [applied.owed.total, applied.owed.pending], [Math.round((discStart.owed.total - byAmount) * 100) / 100, discStart.owed.pending]);
        record('la pestana dice que quedo registrado y cuanto debe ahora; no es un movimiento de caja', applied.done.startsWith('Descuento registrado') && !applied.cash, applied.done);
        equal('el descuento llega a la nube (las reglas lo aceptan con la cuenta de quien lo hizo)', await idle(), 'ok');
        const cloudDisc = await txRef(applied.tx.id).get();
        equal('en la nube: tipo, cuotas, motivo y autor', [cloudDisc.exists, cloudDisc.get('type'), (cloudDisc.get('moraItems') || []).length, cloudDisc.get('reason'), cloudDisc.get('byId') === applied.who.id], [true, 'mora_discount', 2, 'Acuerdo de pago de prueba', true]);
        const ecDisc = await oikos(`(() => { closeModal('modal-income'); openEstadoCuenta('u-ana'); const out = [getEcData().rows.some((x) => x.id === ${JSON.stringify(applied.tx.id)}), document.getElementById('ec-mora-note').textContent.includes('Mora descontada: ' + formatMoney(${byAmount})), (ecReportModel(true).kpis || []).some((k) => k.label === 'Mora descontada')]; closeModal('modal-estado-cuenta'); return out; })()`);
        equal('el estado de cuenta no lo lista como movimiento del libro y dice la mora descontada (tambien en Excel, PDF y WhatsApp)', ecDisc, [false, true, true]);
        equal('no aparece en el Estado de cuenta general (no es dinero)', await oikos(`(() => { openMovementsReport(); return document.getElementById('view-reports').innerHTML.includes(${JSON.stringify(applied.tx.id)}); })()`), false);
        const discRep = await oikos(`(() => { navigate('reports'); selectReport('mora-discounts'); const d = currentReportData; const row = d.rows[d.rows.length - 1]; return { title: document.getElementById('rep-current').textContent, n: d.rows.length, row: row.map(stripCellHtml), meta: d.rowsMeta[d.rows.length - 1], high: d.highlights[0].value, wa: SisdelReportExport.whatsappText(currentReportModel(false)).slice(0, 200), xlsx: currentReportModel(true).fileName }; })()`);
        record('el reporte Descuentos de mora lo lista con residente, meses, monto, motivo y quien lo hizo', discRep.title === 'Descuentos de mora' && discRep.n >= 1 && discRep.row[1].includes('Ana') && discRep.row[6] === 'Acuerdo de pago de prueba' && discRep.row[8] === 'Vigente' && discRep.meta.kind === 'tx', JSON.stringify(discRep));
        equal('con la mora descontada arriba y su salida a WhatsApp y Excel', [discRep.high === await oikos(`formatMoney(${byAmount})`), /Descuentos de mora/i.test(discRep.wa), !!discRep.xlsx], [true, true, true]);
        // Anularlo: la mora vuelve y el reporte lo muestra anulado
        const annulDisc = await oikos(`(() => { deleteTransaction(${JSON.stringify(applied.tx.id)}, { reason: 'prueba' }); const r = Store.get('residents').find((x) => x.id === 'u-ana'); selectReport('mora-discounts'); const d = currentReportData; return [sisdelOwedOf(r).total, stripCellHtml(d.rows[d.rows.length - 1][8]).startsWith('Anulado'), d.highlights[3].value]; })()`);
        equal('anular el descuento devuelve la mora y el reporte lo muestra anulado', annulDisc, [discStart.owed.total, true, '1']);
        // Limpieza: se anulan las cuotas de prueba y se quita la regla de mora de la pantalla
        await oikos(`(() => { deleteTransaction('disc-test-07', { reason: 'prueba' }); deleteTransaction('disc-test-08', { reason: 'prueba' }); Store.get = window.__real.get; window.alert = window.__real.alert; window.confirm = window.__real.confirm; window.prompt = window.__real.prompt; navigate('accounting'); })()`);
        equal('todo queda guardado en la nube', await idle(), 'ok');

        // ───────── Actualizar saldo (pedido del usuario el 2026-11-27) ─────────
        console.log('\nActualización de saldo: menu del residente, motivo, imagen de respaldo y nube');
        await oikos(`(() => {
            window.__sajReal = { alert: window.alert, confirm: window.confirm, prompt: window.prompt };
            window.__sajConfirms = [];
            window.alert = () => {}; window.confirm = (m) => { window.__sajConfirms.push(String(m)); return true; }; window.prompt = () => 'prueba de anulacion';
        })()`);
        const sajStart = await oikos(`(() => {
            navigate('residents'); renderResidents();
            const btn = document.querySelector('#residents-table-body button[onclick^="openSaldoAjuste("][data-id="u-ana"]');
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            const o = sisdelOwedOf(r);
            return { btn: !!btn, inFavMenu: !!(btn && btn.closest('[id^="menu-fav-"]')), owed: o.total, net: Math.round(residentShownBalance(r).shown * 100) / 100 };
        })()`);
        equal('la opcion "Actualización de saldo" esta en el menu de estado de cuenta y mensajes de cada residente', [sajStart.btn, sajStart.inFavMenu], [true, true]);
        const sajOpen = await oikos(`(() => {
            document.querySelector('#residents-table-body button[onclick^="openSaldoAjuste("][data-id="u-ana"]').click();
            const m = document.getElementById('modal-saldo-ajuste');
            return { open: !m.classList.contains('hidden-section'), info: document.getElementById('saj-info').textContent, now: document.getElementById('saj-now').textContent, off: document.getElementById('saj-submit').disabled };
        })()`);
        record('se abre la ventana con el residente, su saldo de hoy y el boton apagado', sajOpen.open && /Ana/.test(sajOpen.info) && /Debe hoy|Al día|Saldo a favor/.test(sajOpen.now) && sajOpen.off, JSON.stringify(sajOpen));
        // Subir lo que debe con "el saldo correcto": que deba Q150 mas
        const sajTarget = Math.round((sajStart.owed + 150) * 100) / 100;
        const sajUp = await oikos(`(() => {
            document.getElementById('saj-target-kind').value = 'debe';
            const a = document.getElementById('saj-target-amount'); a.value = '${sajTarget.toFixed(2)}'; a.dispatchEvent(new Event('input', { bubbles: true }));
            const res = document.getElementById('saj-result').textContent;
            const short = document.getElementById('saj-reason'); short.value = 'Corregir'; short.dispatchEvent(new Event('input', { bubbles: true }));
            const offShort = document.getElementById('saj-submit').disabled;
            short.value = 'Saldo segun la hoja de cobros de la administracion anterior'; short.dispatchEvent(new Event('input', { bubbles: true }));
            const offNoImage = document.getElementById('saj-submit').disabled;
            return { res, offShort, offNoImage, title: document.getElementById('saj-submit').title };
        })()`);
        record('el saldo correcto dice cuanto SUBE lo que debe; sin motivo de 10 letras ni imagen no se puede guardar', /SUBE/.test(sajUp.res) && sajUp.res.includes('Q150.00') && sajUp.offShort && sajUp.offNoImage && /imagen/.test(sajUp.title), JSON.stringify(sajUp));
        // Una imagen de respaldo (un PNG dibujado en la pagina, como una foto del telefono)
        const sajImg = await oikos(`(async () => {
            const c = document.createElement('canvas'); c.width = 320; c.height = 200;
            const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 200); g.fillStyle = '#000'; g.font = '20px sans-serif'; g.fillText('Hoja de saldos', 20, 40);
            const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
            await sajAddImages({ files: [new File([blob], 'hoja.png', { type: 'image/png' })], value: '' });
            await sajAddImages({ files: [new File([new Blob(['hola'], { type: 'text/plain' })], 'nota.txt', { type: 'text/plain' })], value: '' });
            return { n: saj.images.length, jpeg: String(saj.images[0] && saj.images[0].dataUrl).startsWith('data:image/jpeg;base64,'), thumbs: document.querySelectorAll('#saj-imgs img').length, err: document.getElementById('saj-error').textContent, on: !document.getElementById('saj-submit').disabled };
        })()`);
        record('la imagen se agrega (achicada a JPEG), un archivo que no es imagen se rechaza y el boton se enciende', sajImg.n === 1 && sajImg.jpeg && sajImg.thumbs === 1 && /no es una imagen/.test(sajImg.err) && sajImg.on, JSON.stringify(sajImg));
        const sajSaved = await oikos(`(async () => {
            window.__sajConfirms.length = 0;
            await submitSaldoAjuste();
            const tx = Store.get('transactions').filter((t) => t.saldoAjuste === true).pop();
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            return { confirm: window.__sajConfirms[0] || '', tx, owed: sisdelOwedOf(r).total, closed: document.getElementById('modal-saldo-ajuste').classList.contains('opacity-0'), cash: isCashTx(tx), who: window.parent.sisdelWho };
        })()`);
        record('pide confirmar (antes, despues, motivo y respaldo) y registra un cargo especial de ajuste', /SUBE/.test(sajSaved.confirm) && /Motivo: Saldo segun/.test(sajSaved.confirm) && /1 imagen/.test(sajSaved.confirm) && sajSaved.tx && sajSaved.tx.type === 'charge' && sajSaved.tx.kind === 'extra' && sajSaved.closed, sajSaved.confirm);
        equal('el ajuste guarda el monto, el motivo, quien lo hizo, el respaldo y el saldo antes y despues; no es dinero', [sajSaved.tx.amount, sajSaved.tx.reason, sajSaved.tx.byId === sajSaved.who.id, (sajSaved.tx.respaldoIds || []).length, sajSaved.tx.before.net, sajSaved.tx.after.net, sajSaved.cash],
            [150, 'Saldo segun la hoja de cobros de la administracion anterior', true, 1, sajStart.net, -sajTarget, false]);
        equal('lo que debe Ana es ahora el saldo correcto que se escribio', sajSaved.owed, sajTarget);
        equal('el ajuste llega a la nube (las reglas lo aceptan con su respaldo)', await idle(), 'ok');
        const cloudAdj = await txRef(sajSaved.tx.id).get();
        const cloudResp = await condoRef.collection('finanzas_respaldos').doc(String(sajSaved.tx.respaldoIds[0])).get();
        equal('en la nube: el ajuste y su imagen de respaldo (aparte, del mismo residente)', [cloudAdj.exists, cloudAdj.get('saldoAjuste'), cloudResp.exists, cloudResp.get('resiId'), /^data:image\/jpeg;base64,/.test(cloudResp.get('image') || '')], [true, true, true, 'u-ana', true]);
        // Bajar lo que debe con "subir o bajar una cantidad": vuelve a lo de antes
        const sajDown = await oikos(`(async () => {
            openSaldoAjuste('u-ana'); sajSetMode('delta'); sajSetDir('down');
            const a = document.getElementById('saj-delta-amount'); a.value = '150'; a.dispatchEvent(new Event('input', { bubbles: true }));
            const res = document.getElementById('saj-result').textContent;
            const why = document.getElementById('saj-reason'); why.value = 'Se devuelve: la hoja tenia un error de suma'; why.dispatchEvent(new Event('input', { bubbles: true }));
            const c = document.createElement('canvas'); c.width = 100; c.height = 100;
            const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
            await sajAddImages({ files: [new File([blob], 'acta.png', { type: 'image/png' })], value: '' });
            await submitSaldoAjuste();
            const tx = Store.get('transactions').filter((t) => t.saldoAjuste === true).pop();
            const r = Store.get('residents').find((x) => x.id === 'u-ana');
            navigate('accounting');
            return { res, tx, owed: sisdelOwedOf(r).total, cash: isCashTx(tx), lastPay: (Store.get('transactions').filter((t) => t.type === 'income' && !isNonCashCredit(t) && t.resiId === 'u-ana').length) };
        })()`);
        record('bajar una cantidad dice que BAJA lo que debe y registra un pago que no es dinero (no entra en caja)', /BAJA/.test(sajDown.res) && sajDown.tx.type === 'income' && sajDown.tx.saldoAjuste === true && !sajDown.cash, sajDown.res);
        equal('Ana vuelve a deber lo de antes', sajDown.owed, sajStart.owed);
        equal('tambien llega a la nube', await idle(), 'ok');
        // El detalle del movimiento: motivo, quien y el respaldo (que se lee aparte de la nube)
        await oikos(`openTxDetail(${JSON.stringify(sajSaved.tx.id)})`);
        await waitFor('el detalle del ajuste muestra la imagen de respaldo', () => oikos(`document.querySelectorAll('#tx-adjust-imgs img').length === 1`), 20000);
        const sajDetail = await oikos(`(() => { const t = document.getElementById('tx-detail-body').textContent; closeModal('modal-tx-detail'); return t; })()`);
        record('el detalle dice que es una actualización de saldo, su motivo y quien lo hizo', /Actualización de saldo/.test(sajDetail) && /Saldo segun la hoja/.test(sajDetail) && /Lo hizo/.test(sajDetail), sajDetail.slice(0, 200));
        // Anular los dos (quien ajusta saldos): todo queda como al principio
        await sleep(400);
        const sajAnnul = await oikos(`(() => { deleteTransaction(${JSON.stringify(sajSaved.tx.id)}, { reason: 'prueba de anulacion' }); deleteTransaction(${JSON.stringify(sajDown.tx.id)}, { reason: 'prueba de anulacion' }); const r = Store.get('residents').find((x) => x.id === 'u-ana'); return sisdelOwedOf(r).total; })()`);
        equal('anular los dos ajustes deja a Ana como estaba', sajAnnul, sajStart.owed);
        await oikos(`(() => { window.alert = window.__sajReal.alert; window.confirm = window.__sajReal.confirm; window.prompt = window.__sajReal.prompt; })()`);
        equal('las anulaciones llegan a la nube', await idle(), 'ok');
        equal('en la nube quedan anulados, con su motivo (nada se borra)', [(await txRef(sajSaved.tx.id).get()).get('deleted'), (await txRef(sajDown.tx.id).get()).get('deleted')], [true, true]);

        // Reporte gerencial: correccion de saldos (pedido del usuario el 2026-12-22): las dos actualizaciones de saldo de Ana de arriba
        console.log('\nReporte gerencial: correccion de saldos (fecha, usuario, lote, monto anterior y monto ajustado)');
        {
            const cs = await oikos(`(() => {
                navigate('reports'); showReportCatalog();
                const tab = document.getElementById('rep-tab-correcciones');
                const cat = tab ? tab.closest('.rep-cat') : null;
                const inCatalog = !!tab && getComputedStyle(tab).display !== 'none' && !!cat && cat.dataset.cat === 'gerencial' && getComputedStyle(cat).display !== 'none';
                const today = localDayKey(new Date());
                document.getElementById('rep-from').value = today; document.getElementById('rep-to').value = today;
                selectReport('correcciones');
                const filters = document.getElementById('rep-correcciones-filters').style.display !== 'none' && document.getElementById('rep-period-wrap').style.display !== 'none';
                const d = currentReportData;
                const rows = d.rows.map((r) => r.map(stripCellHtml));
                const at = (id) => rows[d.rowsMeta.findIndex((m) => m.txId === id)] || null;
                const up = at(${JSON.stringify(sajSaved.tx.id)}), down = at(${JSON.stringify(sajDown.tx.id)});
                const ana = Store.get('residents').find((x) => x.id === 'u-ana');
                const x = currentReportModel(true);
                const xRow = x.tables[0].rows[d.rowsMeta.findIndex((m) => m.txId === ${JSON.stringify(sajSaved.tx.id)})];
                const wa = SisdelReportExport.whatsappText(currentReportModel(false));
                // Sin las anuladas (las dos de Ana se anularon arriba)
                const box = document.getElementById('cs-annulled'); box.checked = false; correctionsFiltersChanged();
                const withoutAnnulled = currentReportData.rowsMeta.some((m) => m.txId === ${JSON.stringify(sajSaved.tx.id)});
                box.checked = true; correctionsFiltersChanged();
                // Por usuario: la lista trae a quien las hizo
                const users = Array.from(document.getElementById('cs-user').options).map((o) => o.value);
                return { inCatalog, filters, title: document.getElementById('rep-current').textContent, headers: d.headers, up, down, unit: ana.unit, name: ana.name,
                    who: window.parent.sisdelWho.name, annulled: d.totals[d.totals.length - 1], xNum: [typeof xRow[4], typeof xRow[5], typeof xRow[6]], xVals: [xRow[4], xRow[5], xRow[6]],
                    wa: /Corrección de saldos/.test(wa), file: x.fileName, withoutAnnulled, users, presetOn: document.querySelector('#cs-presets [aria-pressed="true"]') ? document.querySelector('#cs-presets [aria-pressed="true"]').dataset.cs : '' };
            })()`);
            equal('Reportes > Gerencial trae la Correccion de saldos, con el periodo y sus filtros', [cs.inCatalog, cs.filters, cs.title], [true, true, 'Corrección de saldos']);
            equal('las columnas pedidas y las que se agregaron', cs.headers, ['Fecha', 'Usuario', 'Lote / Casa', 'Residente', 'Monto anterior', 'Monto ajustado', 'Diferencia', 'Motivo', 'Respaldo', 'Estado']);
            const money = (v) => (v < -0.004 ? '-' : '') + 'Q' + Math.abs(v).toFixed(2).replace(/\d(?=(\d{3})+\.)/g, '$&,');
            const before = -sajStart.net;
            record('la que subio: usuario, lote, residente, monto anterior (lo que debia), ajustado (el saldo correcto que se escribio) y +Q150',
                !!cs.up && cs.up[1] === cs.who && cs.up[2] === cs.unit && cs.up[3] === cs.name && cs.up[4] === money(before) && cs.up[5] === money(sajTarget) && cs.up[6] === '+Q150.00'
                && /Saldo segun la hoja/.test(cs.up[7]) && cs.up[8] === '1 imagen' && /^Anulada el .* por .*: prueba de anulacion$/.test(cs.up[9]), JSON.stringify({ up: cs.up, before, sajTarget }));
            record('la que bajo: parte de lo ajustado y baja Q150', !!cs.down && cs.down[4] === money(sajTarget) && cs.down[6] === '-Q150.00' && /^Anulada/.test(cs.down[9]), JSON.stringify(cs.down));
            equal('las anuladas no suman (total) y se pueden quitar de la lista; el usuario sale en su lista; el atajo del periodo no se marca con un solo dia',
                [/anulada/.test(cs.annulled), cs.withoutAnnulled, cs.users.includes(cs.who), cs.presetOn], [true, false, true, '']);
            equal('Excel: los montos van como numeros', [cs.xNum, cs.xVals], [['number', 'number', 'number'], [Math.round(before * 100) / 100, sajTarget, 150]]);
            record('WhatsApp y el nombre del archivo', cs.wa && /Correcci/i.test(cs.file), cs.file);
            // Imprimir y PDF: el PDF sale (se cuenta lo dibujado) y la impresion abre su ventana con la tabla
            const out = await oikos(`(() => {
                const Orig = window.jspdf.jsPDF; let pages = 0; const texts = [];
                window.jspdf.jsPDF = function () {
                    const d = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))();
                    const t = d.text.bind(d);
                    d.text = function (x) { texts.push(Array.isArray(x) ? x.join(' ') : String(x)); return t.apply(d, arguments); };
                    d.save = function () { pages = d.getNumberOfPages(); return d; };
                    return d;
                };
                let err = '';
                try { downloadCurrentReportPDF(); } catch (e) { err = String(e && e.message || e); }
                window.jspdf.jsPDF = Orig;
                const realOpen = window.open; let html = '';
                window.open = () => ({ document: { open() {}, write(h) { html += h; }, close() {} }, focus() {}, print() {}, addEventListener() {}, onload: null, close() {} });
                try { printCurrentReport(); } catch (e) { err = err || String(e && e.message || e); }
                window.open = realOpen;
                return { err, pages, pdfHas: texts.some((s) => /Monto anterior/.test(s)) && texts.some((s) => /Monto ajustado/.test(s)), printHas: /Monto anterior/.test(html) && /Monto ajustado/.test(html) && /Corrección de saldos/.test(html) };
            })()`);
            record('Descargar PDF e Imprimir salen con las columnas', !out.err && out.pages >= 1 && out.pdfHas && out.printHas, JSON.stringify(out));
            await oikos(`(() => { showReportCatalog(); navigate('accounting'); })()`);
        }

        console.log('\nTablero: una grafica por mes (Ingresos, Egresos y Saldo), con flechas');
        // Un gasto de hace 4 meses registrado "en otro equipo" (directo en la nube): asi hay meses atras a donde ir
        const gtNow = new Date(Date.now() - 6 * 3600000);
        const monthKeyAgo = (n) => new Date(Date.UTC(gtNow.getUTCFullYear(), gtNow.getUTCMonth() - n, 1)).toISOString().slice(0, 7);
        const oldKey = monthKeyAgo(4);
        const dashStamp = new Date().toISOString();
        await txRef('dash-test-old').set({ id: 'dash-test-old', type: 'expense', amount: 75, date: `${oldKey}-15T18:00:00.000Z`, concept: 'Gasto de prueba del tablero', category: 'Mantenimiento', created_at: dashStamp, updated_at: dashStamp });
        await waitFor('un gasto de hace 4 meses registrado en otro equipo llega a OIKOS', () => oikos(`Store.get('transactions').some((t) => t.id === 'dash-test-old')`), 60000);
        // Lo que muestran las tres graficas (una por mes: [ingresos, egresos, saldo]) y, aparte, lo que suman a mano los pagos y
        // gastos vivos de esos meses
        const DASH = `(() => {
            navigate('dashboard');
            const chartOf = (i) => Chart.getChart(document.getElementById('dash-chart-m' + i));
            const charts = [0, 1, 2].map(chartOf);
            // La barra j (0 ingresos, 1 egresos, 2 saldo) de cada uno de los tres meses
            const bars = (j) => (charts.every(Boolean) ? charts.map((c) => Number(c.data.datasets[0].data[j])) : null);
            const shown = (id) => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); };
            const end = dashMonthsEndKey();
            const keys = [2, 1, 0].map((i) => SisdelReportesOikos.addMonths(end, -i));
            const txs = Store.get('transactions');
            const sum = (type, key) => Math.round(txs.filter((t) => t.type === type && localDayKey(t.date).slice(0, 7) === key).reduce((s, t) => s + (parseFloat(t.amount) || 0), 0) * 100) / 100;
            const noteEl = document.getElementById('dash-months-note');
            return {
                keys, labels: charts.every(Boolean) ? charts.map((c) => c.data.labels) : null,
                titles: [0, 1, 2].map((i) => document.getElementById('dash-month-title-' + i).textContent),
                titlesWanted: keys.map((k) => { const t = SisdelReportesOikos.monthLong(k); return t.charAt(0).toUpperCase() + t.slice(1); }),
                nowBadge: [0, 1, 2].map((i) => shown('dash-month-now-' + i)),
                income: bars(0), expense: bars(1), balance: bars(2),
                colors: charts.every(Boolean) ? charts.map((c) => c.data.datasets[0].backgroundColor) : null,
                yAxis: charts.every(Boolean) ? charts.map((c) => [c.scales.y.min, c.scales.y.max]) : null,
                sectionTitle: document.getElementById('lbl-chart-title').textContent,
                byHand: keys.map((k) => [sum('income', k), sum('expense', k), Math.round((sum('income', k) - sum('expense', k)) * 100) / 100]),
                range: document.getElementById('dash-months-range').textContent,
                prev: document.getElementById('dash-months-prev').disabled, next: document.getElementById('dash-months-next').disabled, today: document.getElementById('dash-months-today').disabled,
                note: noteEl.classList.contains('hidden') ? '' : noteEl.textContent,
                totals: ['income', 'expense', 'balance'].map((k) => document.getElementById('dash-months-total-' + k).textContent),
                totalsByHand: [0, 1, 2].map((j) => dashMoney(Math.round(keys.reduce((s, k, i) => s + [sum('income', k), sum('expense', k), sum('income', k) - sum('expense', k)][j], 0) * 100) / 100)),
                yTicks: charts[0] ? charts[0].options.scales.y.ticks.display : null,
                old: !!document.getElementById('trendChart') || !!document.getElementById('dash-chart-income')
            };
        })()`;
        const sameAsHand = (d) => d.income.every((v, i) => v === d.byHand[i][0]) && d.expense.every((v, i) => v === d.byHand[i][1]) && d.balance.every((v, i) => v === d.byHand[i][2]);
        let dash = await oikos(DASH);
        equal('tres graficas, una por cada uno de los ultimos 3 meses (del mas antiguo al mes en curso); las de un concepto por grafica y la de Tendencia ya no estan',
            [dash.keys, dash.labels && dash.labels.length, [dash.income, dash.expense, dash.balance].every((b) => b && b.length === 3), dash.old, dash.sectionTitle],
            [[monthKeyAgo(2), monthKeyAgo(1), monthKeyAgo(0)], 3, true, false, 'Ingresos, egresos y saldo por mes']);
        equal('cada grafica trae tres barras verticales, en este orden: Ingresos, Egresos y Saldo', dash.labels, [0, 1, 2].map(() => ['Ingresos', 'Egresos', 'Saldo']));
        equal('el titulo de cada grafica dice su mes y su ano (Septiembre de 2026)', [dash.titles, dash.titles.every((t) => /^[A-ZÁÉÍÓÚ][a-záéíóú]+ de \d{4}$/.test(t))], [dash.titlesWanted, true]);
        equal('la ultima grafica es el mes en curso y lo dice ("Mes actual"); las otras dos no', dash.nowBadge, [false, false, true]);
        record('cada barra es la suma de los pagos (o gastos) vivos de su mes; el saldo, ingresos menos gastos', sameAsHand(dash), JSON.stringify(dash));
        record('los ingresos van en verde, los egresos en rosa y el saldo en azul (en rojo si es negativo)',
            dash.colors.every((c, i) => c[0] === '#10b981' && c[1] === '#f43f5e' && c[2] === (dash.balance[i] < 0 ? '#f43f5e' : '#3b82f6')), JSON.stringify(dash.colors));
        record('las tres graficas van en la misma escala (se puede comparar un mes con otro) y cubren todas sus barras',
            dash.yAxis.every((a) => a[0] === dash.yAxis[0][0] && a[1] === dash.yAxis[0][1])
            && dash.yAxis[0][1] >= Math.max(0, ...dash.income, ...dash.expense, ...dash.balance) && dash.yAxis[0][0] <= Math.min(0, ...dash.balance), JSON.stringify(dash.yAxis));
        equal('los totales de los 3 meses debajo de las graficas', dash.totals, dash.totalsByHand);
        equal('en el mes en curso: no se puede ir adelante ni a "Mes actual", si hacia atras (hay un gasto de hace 4 meses)', [dash.prev, dash.next, dash.today, dash.range.endsWith('(el mes en curso va hasta hoy)')], [false, true, true, true]);
        dash = await oikos(`(() => { document.getElementById('dash-months-prev').click(); return ${DASH}; })()`);
        equal('"Mes anterior" corre las tres graficas un mes hacia atras (ninguna es ya el mes actual) y siguen en la misma escala',
            [dash.keys, dash.next, dash.today, sameAsHand(dash), dash.titles, dash.nowBadge, dash.yAxis.every((a) => a[0] === dash.yAxis[0][0] && a[1] === dash.yAxis[0][1])],
            [[monthKeyAgo(3), monthKeyAgo(2), monthKeyAgo(1)], false, false, true, dash.titlesWanted, [false, false, false], true]);
        const windowZero = dash.byHand.every((m) => m[0] === 0 && m[1] === 0);
        record('sin pagos ni gastos en la ventana un aviso dice por que (y el eje no muestra 0.1, 0.2...); con pagos no hay aviso',
            windowZero ? (dash.note.startsWith('No hay pagos ni gastos registrados en estos meses') && dash.yTicks === false) : (dash.note === '' && dash.yTicks === true), JSON.stringify([windowZero, dash.note, dash.yTicks]));
        for (let i = 0; i < 8 && !(await oikos(`document.getElementById('dash-months-prev').disabled`)); i++) await oikos(`document.getElementById('dash-months-prev').click()`);
        dash = await oikos(DASH);
        equal('hacia atras llega hasta el primer mes con pagos o gastos y ahi se detiene, con el gasto en su mes', [dash.keys[0], dash.prev, dash.expense[0] === dash.byHand[0][1] && dash.expense[0] >= 75, dash.range.includes('mes en curso')], [oldKey, true, true, false]);
        dash = await oikos(`(() => { document.getElementById('dash-months-next').click(); return ${DASH}; })()`);
        equal('"Mes siguiente" la corre un mes hacia adelante', [dash.keys[0], dash.prev, sameAsHand(dash)], [monthKeyAgo(3), false, true]);
        dash = await oikos(`(() => { document.getElementById('dash-months-today').click(); return ${DASH}; })()`);
        equal('"Mes actual" vuelve a los ultimos 3 meses', [dash.keys[2], dash.next, dash.today, dash.nowBadge], [monthKeyAgo(0), true, true, [false, false, true]]);
        const dashRep = await oikos(`(() => { document.getElementById('dash-months-prev').click(); document.getElementById('dash-months-report').click(); const out = { view: currentView, key: currentReportKey, title: document.getElementById('rep-current').textContent, from: document.getElementById('rep-from').value, to: document.getElementById('rep-to').value }; dashMonthsGo(0); return out; })()`);
        const lastDayAgo1 = new Date(Date.UTC(gtNow.getUTCFullYear(), gtNow.getUTCMonth(), 0)).toISOString().slice(0, 10);
        equal('"Ver el reporte" abre Ingresos, egresos y saldo por mes de esos mismos meses', dashRep, { view: 'reports', key: 'month-balance', title: 'Ingresos, egresos y saldo por mes', from: `${monthKeyAgo(3)}-01`, to: lastDayAgo1 });
        // Limpieza: el gasto de prueba se anula (nada se borra)
        await oikos(`deleteTransaction('dash-test-old', { reason: 'prueba' })`);
        equal('el gasto de prueba se anula y queda guardado en la nube', [await idle(), (await txRef('dash-test-old').get()).get('deleted')], ['ok', true]);

        console.log('\nTablero: cobranza del mes, gastos por categoria y morosidad por antiguedad (2026-12-14)');
        {
            // Un gasto de este mes con un nombre que parece HTML (llega como de otro equipo): sale como texto en la lista de categorias
            const insStamp = new Date().toISOString();
            await txRef('dash-ins-html').set({ id: 'dash-ins-html', type: 'expense', amount: 33.5, date: insStamp, concept: '<img src=x onerror=alert(1)>Seguridad', created_at: insStamp, updated_at: insStamp });
            await waitFor('el gasto de prueba de este mes llega a OIKOS', () => oikos(`Store.get('transactions').some((t) => t.id === 'dash-ins-html')`), 60000);
            // Se vacian antes: asi se espera a que se pinten de nuevo con lo de ahora (no lo que quedo de la seccion anterior)
            await oikos(`(() => { dashExpRangeSet('month'); ['dash-collection-pct', 'dash-collected', 'dash-owed'].forEach((id) => { document.getElementById(id).textContent = ''; }); navigate('dashboard'); })()`);
            await waitFor('las graficas nuevas se pintan con el tablero a la vista', () => oikos(`document.getElementById('dash-collection-pct').textContent !== '' && !!Chart.getChart(document.getElementById('dash-chart-status'))`), 20000);
            const INS = `(() => {
                const R = SisdelReportesOikos;
                const now = dashMonthNow();
                const txs = Store.get('transactions');
                const residents = Store.get('residents');
                const { map } = sisdelPayMap({ only: residents });
                const col = R.monthCollection(map, now);
                const list = R.moraList(map, { order: 'debt', dir: 'desc' });
                const owed = sisdelOwedTotals(residents);
                const cashIn = Math.round(txs.filter((t) => isCashTx(t) && t.type === 'income' && localDayKey(t.date).slice(0, 7) === now).reduce((a, t) => a + (parseFloat(t.amount) || 0), 0) * 100) / 100;
                const expIn = Math.round(txs.filter((t) => t.type === 'expense' && localDayKey(t.date).slice(0, 7) === now && localDayKey(t.date) <= localDayKey(new Date())).reduce((a, t) => a + (parseFloat(t.amount) || 0), 0) * 100) / 100;
                const legendCounts = [...document.querySelectorAll('#dash-status-legend li')].map((li) => Number(li.querySelector('.whitespace-nowrap').textContent.trim().split(' ')[0]));
                const top = [...document.querySelectorAll('#dash-aging-top-list button')];
                const expNames = [...document.querySelectorAll('#dash-expcat-legend li')].map((li) => li.querySelector('.truncate').textContent);
                return {
                    collected: [document.getElementById('dash-collected').textContent, formatMoney(cashIn)],
                    owed: [document.getElementById('dash-owed').textContent, formatMoney(owed.total)],
                    pct: [document.getElementById('dash-collection-pct').textContent, col.charged > 0 ? col.pct + ' %' : '-'],
                    amounts: [document.getElementById('dash-collection-amounts').textContent, col.charged > 0 ? formatMoney(col.paid) + ' de ' + formatMoney(col.charged) : ''],
                    statusSum: [legendCounts.reduce((a, n) => a + n, 0), residents.length, document.getElementById('dash-status-total').textContent],
                    topIds: top.map((b) => b.dataset.id), topWanted: list.rows.slice().sort((a, b) => b.total - a.total || b.months - a.months).slice(0, 10).map((x) => String(x.row.resident.id)),
                    topOnclick: top.every((b) => b.getAttribute('onclick') === 'openEstadoCuenta(this.dataset.id)'),
                    agingCount: document.getElementById('dash-aging-sub').textContent, agingWanted: list.rows.length,
                    expTotal: [document.getElementById('dash-expcat-total').textContent, formatMoney(expIn)],
                    expNames, htmlInjected: !!document.querySelector('#dash-expcat-legend img'),
                    expSub: document.getElementById('dash-expcat-sub').textContent,
                    monthPressed: document.getElementById('dash-expcat-month').getAttribute('aria-pressed')
                };
            })()`;
            let ins = await oikos(INS);
            equal('"Cobrado este mes" son los pagos del mes en curso y "Por cobrar hoy" lo que deben todos (la cifra de Residentes y Morosos)', [ins.collected[0], ins.owed[0]], [ins.collected[1], ins.owed[1]]);
            equal('Cobranza del mes: el % y lo cubierto de lo cargado este mes, con el reparto de la Tabla general', [ins.pct[0], ins.amounts[0]], [ins.pct[1], ins.amounts[1]]);
            equal('la dona de estados suma a todos los residentes', [ins.statusSum[0], String(ins.statusSum[0]) === ins.statusSum[2]], [ins.statusSum[1], true]);
            equal('los que mas deben: los del Listado de vecinos con morosidad, de mayor a menor (hasta 10), y cada uno abre su estado de cuenta', [ins.topIds, ins.topOnclick], [ins.topWanted, true]);
            equal('el resumen de la antiguedad dice cuantos deben', ins.agingWanted === 0 ? /Ningún residente/.test(ins.agingCount) : ins.agingCount.startsWith(ins.agingWanted + ' '), true);
            equal('Gastos por categoria de este mes: el total es la suma de los gastos del mes y un nombre con HTML sale como texto', [ins.expTotal[0] === ins.expTotal[1], ins.expNames.some((n) => n.includes('<img')), ins.htmlInjected, ins.monthPressed], [true, true, false, 'true']);
            await oikos(`dashExpRangeSet('year')`);
            ins = await oikos(INS);
            equal('"Este año" cambia el periodo de los gastos (y se recuerda en el equipo)', [/en el año|de enero al/.test(ins.expSub), await oikos(`localStorage.getItem('sisdel_tablero_gastos')`), ins.monthPressed], [true, 'year', 'false']);
            const rep = await oikos(`(() => { document.getElementById('dash-expcat-report').click(); return { view: currentView, key: currentReportKey, from: document.getElementById('rep-from').value }; })()`);
            equal('"Reporte" abre Gastos por categoria del mismo periodo', rep, { view: 'reports', key: 'expense-cat', from: (await oikos(`dashMonthNow()`)).slice(0, 4) + '-01-01' });
            const rep2 = await oikos(`(() => { navigate('dashboard'); document.getElementById('dash-aging-report').click(); return { view: currentView, key: currentReportKey }; })()`);
            equal('"Ver el listado" abre el Listado de vecinos con morosidad', rep2, { view: 'reports', key: 'mora-list' });
            await oikos(`(() => { dashExpRangeSet('month'); navigate('dashboard'); })()`);
            await oikos(`deleteTransaction('dash-ins-html', { reason: 'prueba' })`);
            equal('el gasto de prueba se anula y queda guardado en la nube', [await idle(), (await txRef('dash-ins-html').get()).get('deleted')], ['ok', true]);
        }

        console.log('\nPlazo de pago de 35 dias: el mes y hasta el dia 5 del siguiente (en pantalla)');
        // Con fechas FIJAS (se sustituye la fecha de hoy) y movimientos de mentira, para que no dependa del dia en que corra la prueba
        const windowCases = await oikos(`(() => {
            const RealDate = Date;
            const realGet = Store.get;
            const realMem = window.sisdelMem;
            const at = (iso) => { window.Date = class extends RealDate { constructor(...a) { if (a.length === 0) super(iso); else super(...a); } static now() { return new RealDate(iso).getTime(); } }; };
            const fee = (period) => ({ id: 'w-' + period, type: 'charge', kind: 'fee', period, amount: 100, resiId: 'w1', date: period + '-01T18:00:00.000Z' });
            const out = {};
            try {
                window.sisdelMem = () => null;
                const moroso = (iso, periods, balance) => { at(iso); const txs = periods.map(fee); Store.get = (k) => (k === 'transactions' ? txs : realGet(k)); return checkIsMoroso({ id: 'w1', balance }); };
                out.nov19SoloNov = moroso('2026-11-19T18:00:00.000Z', ['2026-11'], -100);
                out.dic5SoloNov = moroso('2026-12-05T18:00:00.000Z', ['2026-11'], -100);
                out.dic6SoloNov = moroso('2026-12-06T18:00:00.000Z', ['2026-11'], -100);
                out.nov4OctYNov = moroso('2026-11-04T18:00:00.000Z', ['2026-10', '2026-11'], -200);
                out.nov5OctYNov = moroso('2026-11-05T18:00:00.000Z', ['2026-10', '2026-11'], -200);
                out.nov6OctYNov = moroso('2026-11-06T18:00:00.000Z', ['2026-10', '2026-11'], -200);
                out.nov19OctYNov = moroso('2026-11-19T18:00:00.000Z', ['2026-10', '2026-11'], -200);
                out.alDia = moroso('2026-11-19T18:00:00.000Z', ['2026-10', '2026-11'], 0);
                out.aFavor = moroso('2026-11-19T18:00:00.000Z', ['2026-10'], 50);
                out.multa = (() => { at('2026-11-19T18:00:00.000Z'); const txs = [{ id: 'w-m', type: 'charge', kind: 'fine', amount: 100, resiId: 'w1', date: '2026-11-10T18:00:00.000Z', concept: 'Multa' }]; Store.get = (k) => (k === 'transactions' ? txs : realGet(k)); return checkIsMoroso({ id: 'w1', balance: -100 }); })();
                // La Tabla general: la cuota en su plazo es 'pending' (en blanco) y la vencida 'owed'
                const status = (today, periods) => { const txs = periods.map(fee); return SisdelReportesOikos.paymentMap([{ id: 'w1', name: 'W', unit: '1' }], txs, { today, dayKey: localDayKey, feePeriodOf: txFeePeriod, dueOf: sisdelPeriodDue }).rows[0].cells; };
                window.Date = RealDate;
                const c19 = status('2026-11-19', ['2026-10', '2026-11']);
                out.tablaNov19 = [c19['2026-10'].status, c19['2026-11'].status];
                out.tablaDic5 = status('2026-12-05', ['2026-11'])['2026-11'].status;
                out.tablaDic6 = status('2026-12-06', ['2026-11'])['2026-11'].status;
                out.due = [sisdelPeriodDue('2026-11'), sisdelPeriodDue('2026-12')];
                // Con regla de mora por dia (La Perla: fin de mes + 5 dias) da lo mismo
                Store.get = (k) => (k === 'settings' ? Object.assign({}, realGet(k), { moraRules: [{ from: '2000-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] }) : realGet(k));
                out.dueConRegla = [sisdelPeriodDue('2026-11'), sisdelPeriodDue('2026-12')];
            } finally { window.Date = RealDate; Store.get = realGet; window.sisdelMem = realMem; }
            return out;
        })()`);
        equal('una cuota del mes en su plazo no es mora: noviembre se paga hasta el 5 de diciembre (el 19 de noviembre y el mismo 5 de diciembre no es moroso; el 6 si)', [windowCases.nov19SoloNov, windowCases.dic5SoloNov, windowCases.dic6SoloNov], [false, false, true]);
        equal('quien debe octubre y noviembre: hasta el 5 de noviembre octubre aun esta en su plazo; desde el 6 es moroso por octubre (noviembre sigue en su plazo)', [windowCases.nov4OctYNov, windowCases.nov5OctYNov, windowCases.nov6OctYNov, windowCases.nov19OctYNov], [false, false, true, true]);
        equal('quien esta al dia o tiene saldo a favor no es moroso; una multa (no es cuota mensual) cuenta como vencida', [windowCases.alDia, windowCases.aFavor, windowCases.multa], [false, false, true]);
        equal('en la Tabla general el mes en su plazo va como "pending" (en blanco) y el vencido como "owed": el 19 de noviembre octubre vencio y noviembre no; noviembre vence despues del 5 de diciembre', [windowCases.tablaNov19, windowCases.tablaDic5, windowCases.tablaDic6], [['owed', 'pending'], 'pending', 'owed']);
        equal('el ultimo dia para pagar noviembre es el 5 de diciembre y diciembre el 5 de enero; con regla de mora por dia (La Perla) es el mismo', [windowCases.due, windowCases.dueConRegla], [['2026-12-05', '2027-01-05'], ['2026-12-05', '2027-01-05']]);
        equal('Configuracion muestra el plazo fijo de 5 dias y no se puede cambiar', await oikos(`(() => { navigate('settings'); const g = document.getElementById('cfg-grace'); return [g.value, g.readOnly]; })()`), ['5', true]);

        console.log('\nTabla general: buscador inteligente (ver solo a un residente)');
        await oikos(`(() => { navigate('reports'); selectReport('pay-map'); })()`);
        await sleep(700);
        const pmAll = await oikos(`currentReportData.rows.length`);
        const pmSearch = async (text) => {
            await oikos(`(() => { const el = document.getElementById('pm-search'); el.value = ${JSON.stringify(text)}; payMapSearchChanged(); })()`);
            await sleep(450);
            return oikos(`({ n: currentReportData.rows.length, names: currentReportData.rows.map((r) => stripCellHtml(r[0])), summary: currentReportData.summary, marks: (document.getElementById('rep-tbody').innerHTML.match(/<mark/g) || []).length, empty: document.getElementById('rep-empty-text').textContent, cards: document.getElementById('rep-highlights').innerText.replace(/\\s+/g, ' ').slice(0, 120) })`);
        };
        record('el buscador esta en la Tabla general y sin escribir nada muestra a todos', pmAll >= 2 && (await oikos(`!!document.getElementById('pm-search') && getComputedStyle(document.getElementById('rep-paymap-filters')).display !== 'none'`)), String(pmAll));
        const pmMaria = await pmSearch('maria');
        record('"maria" (sin acento ni mayuscula) deja solo a Maria, con lo que coincide resaltado y la busqueda dicha arriba', pmMaria.n >= 1 && pmMaria.n < pmAll && pmMaria.names.every((n) => /mar[ií]a/i.test(n)) && pmMaria.marks >= 1 && /búsqueda: «maria»/.test(pmMaria.summary), JSON.stringify(pmMaria));
        const pmWords = await pmSearch('rod MARÍA');
        equal('las palabras van en cualquier orden y cada una es el principio de otra ("rod MARÍA" encuentra a Maria Rodriguez)', pmWords.names.some((n) => /Mar[ií]a Rodr[ií]guez/.test(n)), true);
        const pmCasa = await pmSearch('casa 12');
        record('buscar por casa: "casa 12" encuentra a quien vive en la 12', pmCasa.n >= 1 && pmCasa.names.some((n) => /12/.test(n)), JSON.stringify(pmCasa.names));
        const pmNone = await pmSearch('zzzz');
        record('sin coincidencias no muestra filas y lo dice', pmNone.n === 0 && /Ningún residente coincide con «zzzz»/.test(pmNone.empty), JSON.stringify(pmNone));
        const pmClear = await pmSearch('');
        equal('al borrar el texto vuelven todos', pmClear.n, pmAll);
        await pmSearch('maria');
        const pmExport = await oikos(`(() => { const m = currentReportModel(true); return { filas: m.tables[0].rows.length, texto: m.tables[0].rows.map((r) => r[0]).join('|'), marcas: /<mark|&lt;mark/.test(JSON.stringify(m)) }; })()`);
        record('el Excel (y la impresion y el PDF) salen solo de quien se busco, sin etiquetas de resaltado: una fila por residente mas la de totales', pmExport.filas >= 2 && pmExport.filas < pmAll + 1 && /Mar[ií]a/.test(pmExport.texto) && !pmExport.marcas, JSON.stringify(pmExport));
        await pmSearch('');

        console.log('\nListado de vecinos con morosidad');
        // Con vecinos de mentira (solo en pantalla, nada se guarda): el seed no tiene cuotas ya vencidas. Los meses son relativos a
        // hoy (de hace 5 a hace 2 meses, siempre vencidos, y uno de hace 14 meses: de otro ano), asi no depende del dia de la prueba.
        await oikos(`(() => {
            const pk = (back) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - back); return localDayKey(d).slice(0, 7); };
            const fee = (id, back) => ({ id: 'ml-' + id + '-' + back, type: 'charge', kind: 'fee', period: pk(back), amount: 300, resiId: id, date: pk(back) + '-01T18:00:00.000Z' });
            const pay = (id, amount) => ({ id: 'ml-p-' + id, type: 'income', amount: amount, resiId: id, date: pk(2) + '-20T18:00:00.000Z' });
            const txs = [];
            [14, 5, 4, 3, 2].forEach((b) => txs.push(fee('ml1', b)));
            [5, 4, 3, 2].forEach((b) => txs.push(fee('ml2', b)));
            txs.push(pay('ml2', 600));
            [5, 4, 3, 2].forEach((b) => txs.push(fee('ml3', b)));
            txs.push(pay('ml3', 1200));
            const mk = (id, name, unit, balance, contact) => ({ id: id, name: name, unit: unit, balance: balance, status: 'active', waterUnits: 0, contact: contact || '' });
            const residents = [mk('ml1', 'Ana Prueba', 'A002', -1500, '55551111'), mk('ml2', 'Beto Prueba', 'A010', -600), mk('ml3', 'Carla Alida', 'A001', 0, '55553333')];
            window.__mlRealGet = Store.get;
            Store.get = function (k) { return k === 'transactions' ? txs : k === 'residents' ? residents : window.__mlRealGet.call(Store, k); };
        })()`);
        await oikos(`(() => { navigate('reports'); selectReport('mora-list'); })()`);
        await sleep(700);
        // Al final, cuantos vecinos deben cada mes (pedido del usuario el 2026-12-22): Ana debe 5 meses (uno de hace 14), Beto los 2 ultimos
        {
            const sm = await oikos(`(() => {
                const pk = (back) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - back); return localDayKey(d).slice(0, 7); };
                const d = currentReportData;
                const t = (d.extraTables || [])[0];
                if (!t) return { none: true };
                const rows = t.rows.map((r) => r.map(stripCellHtml));
                const row = (back) => rows.find((r) => r[0] === SisdelReportesOikos.periodLabel(pk(back)));
                const box = document.getElementById('rep-extra');
                const Orig = window.jspdf.jsPDF; const texts = [];
                window.jspdf.jsPDF = function () {
                    const doc = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))();
                    const tx = doc.text.bind(doc);
                    doc.text = function (x) { texts.push(Array.isArray(x) ? x.join(' ') : String(x)); return tx.apply(doc, arguments); };
                    doc.save = function () { return doc; };
                    return doc;
                };
                let err = '';
                try { downloadCurrentReportPDF(); } catch (e) { err = String(e && e.message || e); }
                window.jspdf.jsPDF = Orig;
                const realOpen = window.open; let html = '';
                window.open = () => ({ document: { open() {}, write(h) { html += h; }, close() {} }, focus() {}, print() {}, close() {} });
                try { printCurrentReport(); } catch (e) { err = err || String(e && e.message || e); }
                window.open = realOpen;
                const x = currentReportModel(true);
                // El ultimo mes ya vencido (el mes en curso, y el anterior hasta el dia 5, siguen en su plazo)
                const today = localDayKey(new Date());
                let lastDue = pk(0); for (let i = 0; i < 3 && !(today > sisdelPeriodDue(lastDue)); i++) lastDue = SisdelReportesOikos.addMonths(lastDue, -1);
                const chartBox = box.querySelector('.rep-bar-chart');
                return { title: t.title, headers: t.headers, months: rows.filter((r) => /^[A-Z][a-z]{2} \\d{4}$/.test(r[0])).length, last: rows[rows.length - 1][0], thisMonth: SisdelReportesOikos.periodLabel(lastDue),
                    chart: t.chart && t.chart.bars.map((b) => [b.label, b.top, b.sub]), chartScreen: !!chartBox && /Vecinos que deben en los últimos 6 meses/.test(chartBox.textContent),
                    chartPdf: texts.some((x) => /Vecinos que deben en los .ltimos 6 meses/.test(x)), chartPrint: /class="rep-bar-chart"/.test(html),
                    b5: row(5), b3: row(3), b2: row(2), total: t.totals.map(stripCellHtml), older: rows[0][0],
                    screen: !box.classList.contains('hidden') && !!box.querySelector('table') && /Resumen: vecinos que deben por mes/.test(box.textContent) && box.querySelectorAll('tbody tr').length === rows.length,
                    pdf: texts.includes('Resumen: vecinos que deben por mes'), print: /Resumen: vecinos que deben por mes/.test(html), err,
                    excel: x.tables.length === 2 && x.tables[1].title === 'Resumen: vecinos que deben por mes' && typeof x.tables[1].rows[0][2] === 'number' };
            })()`);
            equal('al final del listado: la tabla de cuantos vecinos deben cada mes, con sus columnas (el % es de los 3 vecinos)', [sm.title, sm.headers], ['Resumen: vecinos que deben por mes', ['Mes', 'Vecinos que deben', 'Vecinos que no deben', '% que debe (de 3)', 'Cuotas adeudadas']]);
            equal('los 12 meses mas recientes ya vencidos, uno por uno (el que sigue en su plazo no sale); lo de hace 14 meses va antes, por año', [sm.months, sm.last === sm.thisMonth, /^(Año \d{4}|[A-Z][a-z]{2}( a [A-Z][a-z]{2})? \d{4})$/.test(sm.older)], [12, true, true]);
            equal('cada mes: cuantos deben, cuantos no, el % de todos y lo que deben (Ana el de hace 5; Ana y Beto los de hace 3 y 2)', [sm.b5, sm.b3, sm.b2].map((r) => r && r.slice(1)),
                [['1', '2', '33.3 %', 'Q300.00'], ['2', '1', '66.7 %', 'Q600.00'], ['2', '1', '66.7 %', 'Q600.00']]);
            equal('el total cuenta a cada vecino una vez', [sm.total[1], sm.total[3], sm.total[4]], ['2 vecinos', '66.7 %', 'Q2,100.00']);
            record('la grafica de barras de los ultimos 6 meses: cuantos deben, su % y lo que deben; en pantalla, impresion y PDF',
                !!sm.chart && sm.chart.length === 6 && sm.chart.every((b) => /^\d+ vecinos?$/.test(b[1]) && /^[\d.]+ % · Q[\d,]+\.\d{2}$/.test(b[2])) && sm.chart[sm.chart.length - 1][0] === sm.thisMonth && sm.chartScreen && sm.chartPrint && sm.chartPdf,
                JSON.stringify({ chart: sm.chart, screen: sm.chartScreen, print: sm.chartPrint, pdf: sm.chartPdf }));
            record('en pantalla, en la impresion, en el PDF y en el Excel (otra hoja, con numeros)', sm.screen && sm.print && sm.pdf && sm.excel && !sm.err, JSON.stringify({ screen: sm.screen, print: sm.print, pdf: sm.pdf, excel: sm.excel, err: sm.err }));
        }
        const MLJS = `(() => {
            const d = currentReportData;
            const txt = (c) => stripCellHtml(c);
            const money = (t) => { const m = /[\\d,]+\\.\\d{2}/.exec(String(t)); return m ? parseFloat(m[0].replace(/,/g, '')) : 0; };
            const iMeses = d.headers.indexOf('Meses');
            const iMora = d.headers.indexOf('Mora');
            const iCuotas = d.headers.indexOf('Cuotas adeudadas');
            const iTotal = d.headers.length - 1;
            const out = { headers: d.headers, n: d.rows.length, iMeses, iMora, iTotal };
            out.redOk = d.rows.every((row, r) => { for (let c = 3; c < iMeses; c++) { if ((d.cellStatus[r][c] === 'owed') !== (txt(row[c]) !== '')) return false; } return true; });
            out.rowTotalOk = d.rows.every((row) => { let sum = 0; for (let c = 3; c < iMeses; c++) sum += money(txt(row[c])); const cuotasOk = Math.abs(sum - money(txt(row[iCuotas]))) < 0.006; if (iMora >= 0) sum += money(txt(row[iMora])); return cuotasOk && Math.abs(sum - money(txt(row[iTotal]))) < 0.006; });
            out.phones = d.rows.map((row) => txt(row[2]));
            out.months = d.headers.slice(3, iMeses);
            const owedIds = d.rowsMeta.map((m) => m.residentId);
            out.onlyMorosos = owedIds.every((id) => { const r = Store.get('residents').find((x) => String(x.id) === String(id)); const o = r && sisdelOwedOf(r); return !!o && o.total > 0; });
            out.footerOk = (() => { const t = d.totals.map(txt); let ok = Math.abs(money(t[iTotal]) - d.rows.reduce((a, row) => a + money(txt(row[iTotal])), 0)) < 0.006; for (let c = 3; c < iMeses; c++) ok = ok && Math.abs(money(t[c]) - d.rows.reduce((a, row) => a + money(txt(row[c])), 0)) < 0.006; return ok; })();
            out.owedCells = d.cellStatus.reduce((a, row) => a + row.filter((x) => x === 'owed').length, 0);
            out.domRed = document.querySelectorAll('#rep-tbody td.bg-rose-600').length;
            const tds = document.querySelectorAll('#rep-tbody tr:first-child td');
            out.pinned = tds.length > 1 && getComputedStyle(tds[0]).position === 'sticky' && getComputedStyle(tds[1]).position === 'sticky';
            out.filtersShown = getComputedStyle(document.getElementById('rep-moralist-filters')).display !== 'none';
            out.units = d.rows.map((row) => txt(row[0]));
            out.totals = d.rows.map((row) => money(txt(row[iTotal])));
            out.meses = d.rows.map((row) => parseInt(txt(row[iMeses]), 10) || 0);
            out.names = d.rows.map((row) => txt(row[1]));
            out.kpis = d.highlights.map((h) => h.label);
            return out;
        })()`;
        const ml0 = await oikos(MLJS);
        record('el reporte abre con sus filtros: lote, nombre y telefono primero, los meses, y al final meses, cuotas adeudadas, mora y total', ml0.n >= 1 && ml0.filtersShown && JSON.stringify(ml0.headers.slice(0, 3)) === JSON.stringify(['Lote / Casa', 'Nombre', 'Teléfono']) && JSON.stringify(ml0.headers.slice(-4)) === JSON.stringify(['Meses', 'Cuotas adeudadas', 'Mora', 'Total adeudado']) && ml0.iMeses > 3, JSON.stringify(ml0.headers));
        record('cada vecino trae su telefono (o una raya si no tiene)', JSON.stringify(ml0.phones) === JSON.stringify(['55551111', '—']), JSON.stringify(ml0.phones));
        const mlFont = await oikos(`(() => { const tds = document.querySelectorAll('#rep-tbody tr:first-child td'); const a = getComputedStyle(tds[0]); const b = getComputedStyle(tds[1]); return { weight: b.fontWeight, loteWeight: a.fontWeight, ratio: parseFloat(b.fontSize) / parseFloat(a.fontSize) }; })()`);
        record('el nombre del vecino va en negrita y un 20 % mas grande que el lote', Number(mlFont.weight) >= 700 && Number(mlFont.loteWeight) < 700 && Math.abs(mlFont.ratio - 1.2) < 0.02, JSON.stringify(mlFont));
        record('solo salen los dos vecinos con morosidad (quien esta al dia no), con su total y sus meses', ml0.onlyMorosos && ml0.n === 2 && JSON.stringify(ml0.units) === JSON.stringify(['A002', 'A010']) && JSON.stringify(ml0.totals) === JSON.stringify([1500, 600]) && JSON.stringify(ml0.meses) === JSON.stringify([5, 2]), JSON.stringify([ml0.units, ml0.totals, ml0.meses]));
        record('cada mes que debe va en rojo con su monto y los demas en blanco', ml0.redOk && ml0.owedCells >= ml0.n, `${ml0.owedCells} celdas rojas`);
        record('la pantalla pinta de rojo esas celdas', ml0.domRed === ml0.owedCells, `${ml0.domRed} de ${ml0.owedCells}`);
        record('las cuotas adeudadas son la suma de sus meses, el total es cuotas mas mora y la fila de totales suma las columnas', ml0.rowTotalOk && ml0.footerOk);
        record('el lote y el nombre quedan fijos al desplazarse a la derecha', ml0.pinned);
        // Orden, minimo de meses y buscador
        const mlSet = async (id, value) => { await oikos(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event(${JSON.stringify(id === 'ml-search' ? 'input' : 'change')})); })()`); await sleep(id === 'ml-search' ? 450 : 250); return oikos(MLJS); };
        // Ordenar por + sentido: al cambiar "Ordenar por" el sentido pasa al natural (morosidad y dinero: el mayor primero; lote y nombre: de menor a mayor)
        const mlDirValue = () => oikos(`document.getElementById('ml-dir').value`);
        const mlMonths = await mlSet('ml-order', 'months');
        record('por morosidad (meses adeudados): el que mas meses debe primero y el sentido pasa a descendente', JSON.stringify(mlMonths.units) === JSON.stringify(['A002', 'A010']) && mlMonths.meses.every((m, i) => i === 0 || mlMonths.meses[i - 1] >= m) && (await mlDirValue()) === 'desc', JSON.stringify([mlMonths.units, mlMonths.meses]));
        const mlMonthsAsc = await mlSet('ml-dir', 'asc');
        record('con sentido ascendente, el que menos meses debe primero', JSON.stringify(mlMonthsAsc.units) === JSON.stringify(['A010', 'A002']), JSON.stringify(mlMonthsAsc.units));
        const mlDebt = await mlSet('ml-order', 'debt');
        record('por total adeudado: de mayor a menor (los totales no suben) y el sentido pasa a descendente', mlDebt.totals.every((t, i) => i === 0 || mlDebt.totals[i - 1] >= t - 0.006) && (await mlDirValue()) === 'desc', JSON.stringify(mlDebt.totals));
        const mlName = await mlSet('ml-order', 'name');
        record('alfabetico de A a Z: los nombres van en orden y el sentido pasa a ascendente', mlName.names.every((n, i) => i === 0 || mlName.names[i - 1].localeCompare(n, 'es', { sensitivity: 'base', numeric: true }) <= 0) && (await mlDirValue()) === 'asc', JSON.stringify(mlName.names));
        const mlNameDesc = await mlSet('ml-dir', 'desc');
        record('alfabetico de Z a A: los nombres van al reves', mlNameDesc.names.every((n, i) => i === 0 || mlNameDesc.names[i - 1].localeCompare(n, 'es', { sensitivity: 'base', numeric: true }) >= 0) && JSON.stringify(mlNameDesc.names) === JSON.stringify([...mlName.names].reverse()), JSON.stringify(mlNameDesc.names));
        const mlUnit = await mlSet('ml-order', 'unit');
        record('por lote: los lotes van en orden natural (A2 antes que A10)', mlUnit.units.every((u, i) => i === 0 || mlUnit.units[i - 1].localeCompare(u, 'es', { sensitivity: 'base', numeric: true }) <= 0) && (await mlDirValue()) === 'asc', JSON.stringify(mlUnit.units));
        const mlUnitDesc = await mlSet('ml-dir', 'desc');
        record('por lote de mayor a menor', JSON.stringify(mlUnitDesc.units) === JSON.stringify([...mlUnit.units].reverse()), JSON.stringify(mlUnitDesc.units));
        record('el orden y el sentido quedan dichos arriba, en el resumen del reporte', /de mayor a menor/.test(await oikos(`currentReportData.summary`)));
        await mlSet('ml-dir', 'asc');
        const mlMin = await mlSet('ml-min', '3');
        record('"3 meses o mas" deja solo a quien debe tantos', mlMin.n === 1 && mlMin.meses.every((m) => m >= 3), JSON.stringify(mlMin.meses));
        await mlSet('ml-min', '1');
        const mlFirst = ml0.names[0].split(' ')[0];
        const mlFound = await mlSet('ml-search', mlFirst.toLowerCase());
        record('el buscador deja solo a quien coincide, con lo encontrado resaltado y lo dice arriba', mlFound.n >= 1 && mlFound.names.every((n) => n.toLowerCase().includes(mlFirst.toLowerCase())) && (await oikos(`(document.getElementById('rep-tbody').innerHTML.match(/<mark/g) || []).length`)) >= 1 && (await oikos(`currentReportData.summary`)).includes('búsqueda'), JSON.stringify(mlFound.names));
        const mlNone = await mlSet('ml-search', 'zzzz');
        record('sin coincidencias no hay filas y lo dice', mlNone.n === 0 && /Ningún vecino con morosidad coincide/.test(await oikos(`document.getElementById('rep-empty-text').textContent`)));
        await mlSet('ml-search', '');
        // Las cuatro salidas
        const mlOut = await oikos(`(() => {
            const out = {};
            const m = currentReportModel(true);
            out.excelHeaders = m.tables[0].headers.slice(0, 2).concat(m.tables[0].headers.slice(-1));
            const rows = m.tables[0].rows;
            out.excelTotalRow = String(rows[rows.length - 1][0].v !== undefined ? rows[rows.length - 1][0].v : rows[rows.length - 1][0]);
            out.excelRed = rows.reduce((a, r) => a + r.filter((c) => c && typeof c === 'object' && c.s === 4).length, 0);
            out.excelNameBold = rows.slice(0, -1).every((r) => r[1] && typeof r[1] === 'object' && r[1].s === 1);
            out.excelNumbers = rows.slice(0, -1).every((r) => { const last = r[r.length - 1]; const v = last && typeof last === 'object' ? last.v : last; return typeof v === 'number'; });
            const w = currentReportModel(false);
            out.waHeaders = w.tables[0].headers;
            out.waText = SisdelReportExport.whatsappText(w);
            out.fileName = m.fileName;
            // Imprimir y PDF con ventana y archivo de mentira
            const savedOpen = window.open;
            let html = '';
            window.open = () => ({ document: { write: (h) => { html += h; }, close() {} }, print() {} });
            printCurrentReport();
            window.open = savedOpen;
            out.printHasTitle = html.includes('Listado de vecinos con morosidad');
            out.printLegend = html.includes('Rojo: mes adeudado');
            out.printRed = (html.match(/background:#dc2626/g) || []).length;
            out.printNameBold = html.includes('font-weight:700;font-size:14.4px');
            const Orig = window.jspdf.jsPDF;
            const texts = [];
            let saved = '';
            window.jspdf.jsPDF = function () { const d = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))(); const t = d.text.bind(d); d.text = function (x) { texts.push(Array.isArray(x) ? x.join(' ') : String(x)); return t.apply(null, arguments); }; d.save = function (n) { saved = n; }; return d; };
            let pdfError = '';
            try { downloadCurrentReportPDF(); } catch (e) { pdfError = String(e && e.message || e); }
            window.jspdf.jsPDF = Orig;
            out.pdfError = pdfError;
            out.pdfSaved = saved;
            out.pdfFooter = texts.some((x) => /^Página 1 de \\d+$/.test(x));
            out.pdfLegend = texts.some((x) => x.includes('Rojo: mes adeudado'));
            out.pdfTitle = texts.some((x) => x === 'Listado de vecinos con morosidad');
            return out;
        })()`);
        record('Excel: titulos, una fila de totales al final, montos como numero y los meses adeudados con relleno rojo', mlOut.excelHeaders[0] === 'Lote / Casa' && mlOut.excelHeaders[1] === 'Nombre' && mlOut.excelHeaders[2] === 'Total adeudado' && mlOut.excelTotalRow === 'TOTAL' && mlOut.excelNumbers && mlOut.excelRed === ml0.owedCells, JSON.stringify([mlOut.excelHeaders, mlOut.excelTotalRow, mlOut.excelRed]));
        record('el nombre del vecino va en negrita en el Excel y en la impresion (14.4 px = 12 px mas un 20 %)', mlOut.excelNameBold && mlOut.printNameBold, JSON.stringify([mlOut.excelNameBold, mlOut.printNameBold]));
        record('WhatsApp: resumen con lote, nombre, meses y total adeudado', JSON.stringify(mlOut.waHeaders) === JSON.stringify(['Lote', 'Nombre', 'Meses', 'Total adeudado']) && /Listado de vecinos con morosidad/.test(mlOut.waText) && /Total adeudado/.test(mlOut.waText), mlOut.waText.slice(0, 120));

        console.log('\nPDF de los reportes: cada hoja con su total y el total del reporte solo en la ultima (2026-12-13)');
        {
            const pt = await oikos(`(() => {
                // Lo que estaba abierto se deja como estaba al final (las pruebas que siguen usan el listado de morosidad)
                window.__ptPrev = { key: currentReportKey, from: document.getElementById('rep-from').value, to: document.getElementById('rep-to').value };
                navigate('reports'); selectReport('account-statement');
                // Un Estado de cuenta general de 150 movimientos (varias hojas): Ingresos, Egresos y el Saldo que se acumula
                const rows = []; let bal = 0, tin = 0, tout = 0;
                for (let i = 0; i < 150; i++) {
                    const inc = i % 3 !== 2; const amt = inc ? 350 + (i % 7) : 25.5;
                    if (inc) { bal += amt; tin += amt; } else { bal -= amt; tout += amt; }
                    rows.push(['01/12/2026', '12:00', 'P' + i, String(i), 'Movimiento ' + i, inc ? formatMoney(amt) : '', inc ? '' : formatMoney(amt), formatMoney(bal)]);
                }
                const real = currentReportData;
                currentReportData = { title: 'Estado de cuenta general', summary: 'prueba', headers: ['Fecha', 'Hora', 'No. Documento', 'Lote / Casa', 'Concepto', 'Ingresos', 'Egresos', 'Saldo'], rows, totals: ['TOTAL', '', '', '', '', formatMoney(tin), formatMoney(tout), formatMoney(bal)], numericCols: [5, 6, 7] };
                const Orig = window.jspdf.jsPDF;
                const texts = [];
                let pages = 0;
                window.jspdf.jsPDF = function () {
                    const d = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))();
                    const t = d.text.bind(d);
                    d.text = function (x) { texts.push({ p: d.internal.getCurrentPageInfo().pageNumber, s: Array.isArray(x) ? x.join(' ') : String(x) }); return t.apply(d, arguments); };
                    d.save = function () { pages = d.getNumberOfPages(); return d; };
                    return d;
                };
                let err = '';
                try { downloadCurrentReportPDF(); } catch (e) { err = String(e && e.message || e); }
                window.jspdf.jsPDF = Orig;
                const data = currentReportData;
                currentReportData = real;
                // Que filas quedaron en cada hoja: por el No. de documento de cada fila
                const rowPage = {};
                texts.forEach((x) => { const m = /^P(\\d+)$/.exec(x.s); if (m) rowPage[m[1]] = x.p; });
                const out = { err, pages, perPage: [] };
                for (let p = 1; p <= pages; p++) {
                    const on = texts.filter((x) => x.p === p).map((x) => x.s);
                    const mine = data.rows.filter((r, i) => rowPage[i] === p);
                    const sum = (k) => mine.reduce((a, r) => a + (parseFloat(String(r[k]).replace(/[^\\d.-]/g, '')) || 0), 0);
                    out.perPage.push({ p, rows: mine.length, pageTotal: on.filter((s) => s === 'Total de esta hoja').length, grand: on.filter((s) => s === 'TOTAL DEL REPORTE' || s === 'TOTAL').length,
                        inWant: formatMoney(sum(5)), outWant: formatMoney(sum(6)), balWant: mine.length ? mine[mine.length - 1][7] : '',
                        hasIn: on.includes(formatMoney(sum(5))), hasOut: on.includes(formatMoney(sum(6))), hasBal: mine.length ? on.filter((s) => s === mine[mine.length - 1][7]).length >= 2 : true });
                }
                out.lastHasGrand = texts.some((x) => x.p === pages && x.s === data.totals[5]) && texts.some((x) => x.p === pages && x.s === data.totals[6]);
                return out;
            })()`);
            record('el PDF de 150 movimientos sale en varias hojas sin error', !pt.err && pt.pages >= 3 && pt.perPage.every((x) => x.rows > 0), JSON.stringify({ err: pt.err, pages: pt.pages, rows: pt.perPage.map((x) => x.rows) }));
            record('cada hoja lleva UNA fila "Total de esta hoja" y solo la ultima lleva el TOTAL DEL REPORTE', pt.perPage.every((x) => x.pageTotal === 1) && pt.perPage.every((x) => x.grand === (x.p === pt.pages ? 1 : 0)), JSON.stringify(pt.perPage.map((x) => [x.p, x.pageTotal, x.grand])));
            record('el total de cada hoja es la suma de sus ingresos y egresos y el saldo al final de esa hoja', pt.perPage.every((x) => x.hasIn && x.hasOut && x.hasBal), JSON.stringify(pt.perPage.map((x) => [x.p, x.inWant, x.hasIn, x.outWant, x.hasOut, x.balWant, x.hasBal])));
            record('la ultima hoja trae el total de todo el reporte', pt.lastHasGrand, JSON.stringify(pt.lastHasGrand));
            const op = await oikos(`(() => {
                const realGet = Store.get;
                const run = (flag) => {
                    Store.get = function (k) { const v = realGet.apply(Store, arguments); return k === 'settings' && flag !== undefined ? Object.assign({}, v, { statementOpeningBalance: flag }) : v; };
                    try { document.getElementById('rep-from').value = '2030-01-01'; document.getElementById('rep-to').value = '2030-12-31'; const d = buildAccountStatementReport(); return { saldo: d.headers[7], opening: d.rows.some((r) => r[4] === 'Saldo inicial del período'), summary: d.summary }; }
                    finally { Store.get = realGet; }
                };
                const cash = (realGet.call(Store, 'transactions') || []).filter((t) => isCashTx(t)).length;
                const out = { cash, with: run(undefined), without: run(false) };
                const prev = window.__ptPrev || {};
                document.getElementById('rep-from').value = prev.from || ''; document.getElementById('rep-to').value = prev.to || '';
                if (prev.key) selectReport(prev.key);
                return out;
            })()`);
            record('con statementOpeningBalance = false (Delco II) el Estado de cuenta general no lleva el saldo inicial y el saldo es el del periodo', (op.cash === 0 || op.with.opening) && !op.without.opening && op.without.saldo === 'Saldo del período' && /sin saldo inicial/.test(op.without.summary) && op.with.saldo === 'Saldo', JSON.stringify(op));
        }
        console.log('\nCarga inicial fuera de los reportes de dinero (2026-12-15)');
        {
            const ci = await oikos(`(() => {
                const prev = { key: currentReportKey, from: document.getElementById('rep-from').value, to: document.getElementById('rep-to').value };
                const realGet = Store.get;
                const res = (realGet.call(Store, 'residents') || [])[0] || {};
                // Un mes aparte (marzo de 2031): un pago y un gasto de la carga inicial, y un pago y un gasto registrados en el sistema
                const extra = [
                    { id: 'ci-lp', type: 'income', amount: 350, date: '2031-03-10T18:00:00.000Z', created_at: '2026-11-19T12:00:00.000Z', resiId: res.id, concept: 'Pago de marzo', loadedFrom: 'hoja de cobros (prueba)' },
                    { id: 'ci-lg', type: 'expense', amount: 15200, date: '2031-03-03T18:00:00.000Z', created_at: '2026-11-20T12:00:00.000Z', concept: 'Seguridad', loadedFrom: 'libro de gastos (prueba)' },
                    { id: 'ci-mp', type: 'income', amount: 125, date: '2031-03-20T18:00:00.000Z', created_at: '2031-03-20T18:00:00.000Z', resiId: res.id, concept: 'Pago registrado', docNum: '9911' },
                    { id: 'ci-mg', type: 'expense', amount: 40, date: '2031-03-21T18:00:00.000Z', created_at: '2031-03-21T18:00:00.000Z', concept: 'Seguridad' }
                ];
                Store.get = function (k) { const v = realGet.apply(Store, arguments); return k === 'transactions' ? (v || []).concat(extra) : v; };
                try {
                    document.getElementById('rep-from').value = '2031-03-01'; document.getElementById('rep-to').value = '2031-03-31';
                    const inc = buildIncomeReport();
                    const exp = buildExpenseByCategoryReport();
                    const mb = SisdelReportesOikos.monthBalance(Store.get('transactions'), { from: '2031-03-01', to: '2031-03-31', dayKey: localDayKey });
                    const last = lastCashMovements().map((t) => t.id);
                    return { inc: inc.rows, exp: exp.rows, mb: [mb.total.income, mb.total.expense], last,
                        resident: [isCashTx(extra[0]), isCajaTx(extra[0]), isLoadedTx(extra[0])], loadedExpense: [isCajaTx(extra[1]), isLoadedTx(extra[1])] };
                } finally {
                    Store.get = realGet;
                    document.getElementById('rep-from').value = prev.from || ''; document.getElementById('rep-to').value = prev.to || '';
                    if (prev.key) selectReport(prev.key);
                }
            })()`);
            record('Ingresos por periodo: solo el pago registrado en el sistema (no el de la carga)', ci.inc.length === 1 && ci.inc[0][1] === '1' && /125\.00/.test(ci.inc[0][2]), JSON.stringify(ci.inc));
            record('Gastos por categoria: solo el gasto registrado en el sistema', ci.exp.length === 1 && ci.exp[0][1] === '1' && /40\.00/.test(ci.exp[ci.exp.length - 1][3]), JSON.stringify(ci.exp));
            record('Ingresos, egresos y saldo por mes: solo lo registrado', JSON.stringify(ci.mb) === JSON.stringify([125, 40]), JSON.stringify(ci.mb));
            record('Ultimos movimientos de Contabilidad no traen lo de la carga', !ci.last.includes('ci-lp') && !ci.last.includes('ci-lg'), JSON.stringify(ci.last));
            record('el pago de la carga sigue siendo un pago del residente (cuenta para su saldo), pero no dinero de la caja', JSON.stringify(ci.resident) === '[true,false,true]' && JSON.stringify(ci.loadedExpense) === '[false,true]', JSON.stringify([ci.resident, ci.loadedExpense]));
        }
        record('Imprimir: titulo, leyenda de colores y las celdas adeudadas en rojo', mlOut.printHasTitle && mlOut.printLegend && mlOut.printRed >= ml0.owedCells, JSON.stringify([mlOut.printHasTitle, mlOut.printLegend, mlOut.printRed, ml0.owedCells]));
        record('PDF: se genera sin errores, con el nombre del reporte, la leyenda y "Pagina 1 de N" en el pie', !mlOut.pdfError && /listado-de-vecinos-con-morosidad/.test(mlOut.pdfSaved) && mlOut.pdfFooter && mlOut.pdfLegend && mlOut.pdfTitle, JSON.stringify([mlOut.pdfError, mlOut.pdfSaved, mlOut.pdfFooter, mlOut.pdfLegend, mlOut.pdfTitle]));
        // Por periodo (pedido del usuario el 2026-12-03): solo los meses del rango, uno por columna, y las cifras de esos meses
        const mlPk = (back) => oikos(`(() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - ${back}); return localDayKey(d).slice(0, 7); })()`);
        const old14 = await mlPk(14);
        // Como la persona: el mes y el año en sus listas (desde y hasta el mismo mes)
        await oikos(`(() => { const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change')); }; set('ml-from-m', ${JSON.stringify(old14.slice(5))}); set('ml-from-y', ${JSON.stringify(old14.slice(0, 4))}); set('ml-to-m', ${JSON.stringify(old14.slice(5))}); set('ml-to-y', ${JSON.stringify(old14.slice(0, 4))}); })()`);
        await sleep(300);
        const mlP1 = await oikos(MLJS);
        record('un solo mes de otro ano: solo quien lo debe, con esa columna (un mes, no "Año ...") y sus cifras', mlP1.n === 1 && JSON.stringify(mlP1.units) === JSON.stringify(['A002']) && mlP1.months.length === 1 && /^[A-Z][a-z]{2} \d{4}$/.test(mlP1.months[0]) && JSON.stringify(mlP1.totals) === JSON.stringify([300]) && JSON.stringify(mlP1.meses) === JSON.stringify([1]) && mlP1.rowTotalOk, JSON.stringify([mlP1.units, mlP1.months, mlP1.totals]));
        record('el periodo queda dicho arriba y en las cifras grandes', /período: solo /.test(await oikos(`currentReportData.summary`)) && /período: solo /.test(await oikos(`currentReportData.highlightsNote`)), '');
        await oikos(`moraListPeriodPreset('6')`);
        await sleep(300);
        const mlP6 = await oikos(MLJS);
        const preset6 = await oikos(`({ from: moraListFrom, to: moraListTo, lists: ['ml-from-m', 'ml-from-y', 'ml-to-m', 'ml-to-y'].map((id) => document.getElementById(id).value).join('|'), on: [...document.querySelectorAll('#rep-moralist-filters .ml-preset[aria-pressed="true"]')].map((b) => b.dataset.mlPreset) })`);
        record('"Últimos 6 meses": de hace 5 meses a este, el atajo queda resaltado y el mes de hace 14 ya no cuenta', preset6.from === (await mlPk(5)) && preset6.to === (await mlPk(0)) && preset6.lists === [(await mlPk(5)).slice(5), (await mlPk(5)).slice(0, 4), (await mlPk(0)).slice(5), (await mlPk(0)).slice(0, 4)].join('|') && JSON.stringify(preset6.on) === JSON.stringify(['6']) && JSON.stringify(mlP6.units) === JSON.stringify(['A002', 'A010']) && JSON.stringify(mlP6.totals) === JSON.stringify([1200, 600]) && JSON.stringify(mlP6.meses) === JSON.stringify([4, 2]), JSON.stringify([preset6, mlP6.units, mlP6.totals]));
        const cur = await mlPk(0);
        await oikos(`moraListSetPeriod(${JSON.stringify(cur)}, ${JSON.stringify(cur)})`);
        await sleep(300);
        record('este mes (aun en su plazo) nadie lo debe: el listado queda vacio y lo dice', (await oikos(`currentReportData.rows.length`)) === 0 && /Ningún vecino debe cuotas vencidas solo /.test(await oikos(`document.getElementById('rep-empty-text').textContent`)), await oikos(`document.getElementById('rep-empty-text').textContent`));
        const yearOnly = await oikos(`(() => { moraListSetPeriod('', ''); const y = document.getElementById('ml-from-y'); y.value = ${JSON.stringify(old14.slice(0, 4))}; y.dispatchEvent(new Event('change')); const t = document.getElementById('ml-to-y'); t.value = ${JSON.stringify(old14.slice(0, 4))}; t.dispatchEvent(new Event('change')); return moraListFrom + '|' + moraListTo; })()`);
        record('solo el año en desde y hasta: el año completo, de enero a diciembre', yearOnly === `${old14.slice(0, 4)}-01|${old14.slice(0, 4)}-12`, yearOnly);
        const swapped = await oikos(`(() => { moraListSetPeriod('', ''); const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change')); }; set('ml-from-y', ${JSON.stringify(cur.slice(0, 4))}); set('ml-from-m', '06'); set('ml-to-y', ${JSON.stringify(old14.slice(0, 4))}); set('ml-to-m', '02'); return moraListFrom + '|' + moraListTo + '|' + document.getElementById('ml-from-y').value + '|' + document.getElementById('ml-to-y').value; })()`);
        record('elegir "desde" despues de "hasta" no mueve las listas mientras se elige (la siguiente eleccion queda donde se hizo) y el reporte usa el periodo en orden', swapped === `${old14.slice(0, 4)}-02|${cur.slice(0, 4)}-06|${cur.slice(0, 4)}|${old14.slice(0, 4)}` && /período: de febrero de /.test(await oikos(`currentReportData.summary`)), swapped);
        record('los años de la lista van del actual hacia atras hasta el primero con cuotas', await oikos(`(() => { const ys = [...document.getElementById('ml-from-y').options].map((o) => o.value).filter(Boolean); return ys[0] === localDayKey(new Date()).slice(0, 4) && ys.includes(${JSON.stringify(old14.slice(0, 4))}) && ys.every((y, i) => i === 0 || ys[i - 1] > y); })()`), '');
        await oikos(`moraListPeriodPreset('all')`);
        await sleep(300);
        record('"Todo" vuelve a todo lo que deben', JSON.stringify((await oikos(MLJS)).totals) === JSON.stringify([1500, 600]) && (await oikos(`moraListFrom + '|' + moraListTo + '|' + ['ml-from-m', 'ml-from-y', 'ml-to-m', 'ml-to-y'].map((id) => document.getElementById(id).value).join('')`)) === '||', '');
        // Avisar a los vecinos del listado: el recuadro dice cuantos y cuantos sin telefono
        const mlSendBox = await oikos(`({ info: document.getElementById('ml-send-info').textContent, off: document.getElementById('ml-send-official').textContent.trim(), mine: document.getElementById('ml-send-mine').textContent.trim(), hidden: document.getElementById('ml-send-official').classList.contains('hidden') })`);
        record('el recuadro de avisar dice cuantos vecinos hay, cuantos sin telefono, y cada boton a cuantos va', /2 vecinos en el listado, 1 sin teléfono/.test(mlSendBox.info) && mlSendBox.off === 'Por el WhatsApp oficial (1)' && mlSendBox.mine === 'Desde mi WhatsApp (1)' && !mlSendBox.hidden, JSON.stringify(mlSendBox));
        // Por el WhatsApp oficial: abre Mensajes masivos con el mensaje por morosidad y SOLO esos vecinos, espera a saber el canal (Meta,
        // que tarda en responder) y el envio lleva los datos de la plantilla
        const mlOfficial = await oikos(`(async () => {
            const realWa = window.parent.sisdelWhatsApp; const realConfirm = window.confirm; const realAlert = window.alert;
            const started = []; const asked = [];
            const tpl = { name: 'aviso_mora', language: 'es', params: ['nombre', 'condominio', 'casa', 'saldo'], body: 'Hola {{1}}, le saluda la administración de {{2}}. Su lote {{3}} tiene un saldo pendiente de {{4}}.' };
            window.parent.sisdelWhatsApp = Object.assign({}, realWa, {
                status: () => new Promise((ok) => setTimeout(() => ok({ ok: true, connected: true, state: 'connected', message: '', queue: null, confirming: null, channel: 'meta', templates: { mora: tpl, general: null, estado: null }, meta: { cap: 220, used: 0, limit: 250, reserve: 30 } }), 500)),
                start: async (d) => { started.push(d); return { ok: true, pending: d.items.length, estimatedMinutes: 1, skipped: 0 }; },
                watch: () => () => {}
            });
            window.confirm = (m) => { asked.push(m); return true; }; window.alert = (m) => { asked.push('alert: ' + m); };
            try { await moraListSend('oficial'); } finally { window.parent.sisdelWhatsApp = realWa; window.confirm = realConfirm; window.alert = realAlert; }
            const modalOpen = !document.getElementById('modal-reminders').classList.contains('hidden');
            closeModal('modal-reminders');
            return { started, asked, modalOpen, mode: currentRemMode };
        })()`);
        const offStart = mlOfficial.started[0] || { items: [] };
        record('por el WhatsApp oficial: abre Mensajes masivos con el mensaje por morosidad y confirma que va SOLO a los del listado con telefono', mlOfficial.modalOpen && mlOfficial.mode === 'mora' && mlOfficial.asked.length === 1 && /SOLO a los 1 residentes que seleccionó/.test(mlOfficial.asked[0]) && /WhatsApp oficial de Meta/.test(mlOfficial.asked[0]), JSON.stringify(mlOfficial.asked));
        record('el envio sale con el mensaje por morosidad, al vecino del listado, y espera a saber el canal: lleva los datos de la plantilla de Meta', mlOfficial.started.length === 1 && offStart.mode === 'mora' && JSON.stringify(offStart.items.map((i) => i.residentId)) === JSON.stringify(['ml1']) && !!(offStart.items[0] && offStart.items[0].vars && offStart.items[0].vars.casa === 'A002' && offStart.items[0].vars.nombre === 'Ana Prueba'), JSON.stringify(offStart));
        // Desde mi WhatsApp: la misma ventana, con la tanda uno por uno (aqui se cancela en la confirmacion)
        const mlMine = await oikos(`(async () => {
            const realConfirm = window.confirm; const asked = [];
            window.confirm = (m) => { asked.push(m); return false; };
            try { await moraListSend('mine'); } finally { window.confirm = realConfirm; }
            const out = { asked, filter: currentRemFilter, selected: [...remSelected], onlySel: remOnlySelected, shown: remShownList.map((r) => r.id), modalOpen: !document.getElementById('modal-reminders').classList.contains('hidden') };
            closeModal('modal-reminders');
            return out;
        })()`);
        record('desde mi WhatsApp: la ventana queda en Por seleccion viendo solo al vecino del listado con telefono y pregunta antes de abrir los chats uno por uno', mlMine.modalOpen && mlMine.filter === 'seleccion' && mlMine.onlySel && JSON.stringify(mlMine.selected) === JSON.stringify(['ml1']) && JSON.stringify(mlMine.shown) === JSON.stringify(['ml1']) && mlMine.asked.length === 1 && /uno por uno/.test(mlMine.asked[0]) && /SU WhatsApp/.test(mlMine.asked[0]), JSON.stringify(mlMine));
        await oikos(`(() => { Store.get = window.__mlRealGet; renderCurrentReport(); })()`);

        console.log('\nImpresion de marbetes por fase');
        // Los vehiculos son los del seed (Ana con dos y Maria con uno) y llegan de verdad por el puente de finanzas.html
        // (window.sisdelVehicles); los residentes son de mentira (solo en pantalla, nada se guarda), con fases, uno sin vehiculo
        // con HTML en el nombre, uno sin fase y uno finiquitado (no sale).
        await oikos(`(() => {
            const mk = (id, name, unit, fase, status) => ({ id: id, name: name, unit: unit, fase: fase, status: status || 'active', waterUnits: 0, balance: 0 });
            const residents = [mk('u-ana', 'Ana García', 'Casa 12', 'B'), mk('u-maria', 'María Rodríguez', 'Casa 23', 'A'), mk('mb-x', 'Sin <b>Carro</b>', 'Casa 5', 'A'), mk('mb-y', 'Sin Fase', 'Casa 9', ''), mk('mb-z', 'Ya Finiquitado', 'Casa 1', 'A', 'closed')];
            residents[1].balance = -100000;   // Maria debe (en mora): su marbete sale en rojo; Ana esta al dia: en verde
            window.__mbRealGet = Store.get;
            Store.get = function (k) { return k === 'residents' ? residents : window.__mbRealGet.call(Store, k); };
            navigate('reports');
            selectReport('marbetes');
        })()`);
        await waitFor('los vehiculos de los vecinos llegan de SISDEL por el puente de finanzas.html', async () => oikos(`Array.isArray(window.sisdelVehicleList) && window.sisdelVehicleList.length >= 3 && currentReportData && /marbete/i.test(currentReportData.title) && !/Cargando/.test(currentReportData.notice || '') && currentReportData.rows.some((r) => /P-987XYZ/.test(r[4]))`));
        const MBJS = `(() => {
            const d = currentReportData;
            const txt = (c) => stripCellHtml(c);
            return {
                headers: d.headers,
                screenHeaders: Array.from(document.querySelectorAll('#rep-thead th')).map((th) => th.textContent.trim()),
                rows: d.rows.map((r) => r.map(txt)),
                subtotals: d.rowsMeta.map((m, i) => (m && m.kind === 'subtotal' ? i : -1)).filter((i) => i >= 0),
                totals: d.totals.map(txt),
                notice: d.notice || '',
                kpis: d.highlights.map((h) => h.value + ' ' + h.label),
                filtersShown: getComputedStyle(document.getElementById('rep-marbetes-filters')).display !== 'none',
                faseOptions: Array.from(document.getElementById('mb-fase').options).map((o) => o.textContent),
                domRows: document.querySelectorAll('#rep-tbody tr').length,
                domCells: document.querySelectorAll('#rep-tbody tr:first-child td').length,
                tbodyHtml: document.getElementById('rep-tbody').innerHTML
            };
        })()`;
        const mb0 = await oikos(MBJS);
        const mbRow = (no, fase, unit, name, plate, veh, color, code, estado) => [no, fase, unit, name, plate, veh, color, code, estado, ''];
        equal('una fila por vehiculo, agrupadas por fase (A, B y Sin fase al final), por lote en cada fase, con su estado de pago y un subtotal por fase; el finiquitado no sale', mb0.rows, [
            mbRow('1', 'Fase A', 'Casa 5', 'Sin <b>Carro</b>', 'Sin vehículo registrado', '', '', '', 'Al día'),
            mbRow('2', 'Fase A', 'Casa 23', 'María Rodríguez', 'P-111MOR', 'Honda Fit', 'Gris', 'MARTEST3', 'En mora'),
            mbRow('', 'Fase A', 'Subtotal', '2 residentes (1 sin vehículo)', '1 vehículo', '', '', '1 con código', '1 en mora'),
            mbRow('1', 'Fase B', 'Casa 12', 'Ana García', 'P-222BBB', 'Mazda 3', 'Rojo', 'MARTEST2', 'Al día'),
            mbRow('2', 'Fase B', 'Casa 12', 'Ana García', 'P-987XYZ', 'Toyota Corolla', 'Blanco', 'MARTEST1', 'Al día'),
            mbRow('', 'Fase B', 'Subtotal', '1 residente', '2 vehículos', '', '', '2 con código', '0 en mora'),
            mbRow('1', 'Sin fase', 'Casa 9', 'Sin Fase', 'Sin vehículo registrado', '', '', '', 'Al día'),
            mbRow('', 'Sin fase', 'Subtotal', '1 residente (1 sin vehículo)', '0 vehículos', '', '', '', '0 en mora')
        ]);
        equal('las filas de subtotal van marcadas y la fila de totales suma todo', [mb0.subtotals, mb0.totals], [[2, 5, 7], ['TOTAL', '3 fases', '', '4 residentes (2 sin vehículo)', '3 vehículos', '', '', '3 con código', '1 en mora', '']]);
        equal('arriba, en grande: marbetes, residentes con y sin vehiculo y fases', mb0.kpis, ['3 marbetes (vehículos registrados)', '2 residentes con vehículo', '2 residentes sin vehículo registrado', '3 fases']);
        record('en pantalla no sale la columna de la firma (solo al imprimir, en el PDF y en Excel), y los filtros se ven', mb0.filtersShown && mb0.screenHeaders.length === 9 && !mb0.screenHeaders.includes('Recibido (firma)') && mb0.headers[9] === 'Recibido (firma)' && mb0.headers[8] === 'Estado de pago' && mb0.domCells === 9 && mb0.domRows === 8, JSON.stringify(mb0.screenHeaders));
        record('el nombre con HTML se escapa al pintarlo (no se vuelve HTML)', mb0.tbodyHtml.includes('Sin &lt;b&gt;Carro&lt;/b&gt;') && !mb0.tbodyHtml.includes('<b>Carro'));
        equal('la flecha de fase ofrece las que existen y "Sin fase"', mb0.faseOptions, ['Todas las fases', 'Fase A', 'Fase B', 'Sin fase']);
        record('con vehiculos registrados no hay aviso', mb0.notice === '', mb0.notice);
        const mbSet = async (id, value) => { await oikos(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event(${JSON.stringify(id === 'mb-search' ? 'input' : 'change')})); })()`); await sleep(id === 'mb-search' ? 450 : 250); return oikos(MBJS); };
        const mbA = await mbSet('mb-fase', 'A');
        equal('una fase: solo sus filas y su subtotal', mbA.rows.map((r) => r[1] + ' ' + r[2]), ['Fase A Casa 5', 'Fase A Casa 23', 'Fase A Subtotal']);
        const mbNoFase = await mbSet('mb-fase', '__none__');
        equal('"Sin fase": solo los que no tienen fase', mbNoFase.rows.map((r) => r[2]), ['Casa 9', 'Subtotal']);
        await mbSet('mb-fase', '');
        const mbWith = await mbSet('mb-show', 'with');
        equal('solo los que tienen vehiculo', mbWith.rows.filter((r) => r[0]).map((r) => r[4]), ['P-111MOR', 'P-222BBB', 'P-987XYZ']);
        const mbWithout = await mbSet('mb-show', 'without');
        equal('solo los que no tienen vehiculo', mbWithout.rows.filter((r) => r[0]).map((r) => r[2]), ['Casa 5', 'Casa 9']);
        await mbSet('mb-show', 'all');
        const mbPlate = await mbSet('mb-search', 'p-987');
        record('el buscador encuentra por placa (sin importar mayusculas), con lo encontrado resaltado', mbPlate.rows.filter((r) => r[0]).every((r) => r[3] === 'Ana García') && mbPlate.rows.some((r) => r[4] === 'P-987XYZ') && /<mark/.test(mbPlate.tbodyHtml), JSON.stringify(mbPlate.rows.map((r) => r[3])));
        const mbBrand = await mbSet('mb-search', 'honda');
        equal('y por marca', mbBrand.rows.filter((r) => r[0]).map((r) => r[3]), ['María Rodríguez']);
        const mbNone = await mbSet('mb-search', 'zzzz');
        record('sin coincidencias no hay filas y lo dice', mbNone.rows.length === 0 && /Ningún residente coincide/.test(await oikos(`document.getElementById('rep-empty-text').textContent`)));
        await mbSet('mb-search', '');
        const mbName = await mbSet('mb-order', 'name');
        equal('en orden alfabetico dentro de cada fase', mbName.rows.filter((r) => r[1] === 'Fase A' && r[0]).map((r) => r[3]), ['María Rodríguez', 'Sin <b>Carro</b>']);
        await mbSet('mb-order', 'unit');
        // Vista "Los marbetes" (la de siempre): las tarjetas como "Mi Marbete" del vecino, solo de los vehiculos, con su QR
        await mbSet('mb-view', 'cards');
        await waitFor('la vista de marbetes dibuja el QR de cada vehiculo con la libreria de vendor/', async () => oikos(`document.querySelectorAll('#rep-mb-cards .mbc .mbc-qr svg').length === 3`));
        const mbCards = await oikos(`(() => {
            const box = document.getElementById('rep-mb-cards');
            const cards = Array.from(box.querySelectorAll('.mbc'));
            const first = cards[0];
            const name = first.querySelector('.mbc-name');
            const detail = first.querySelector('.mbc-detail');
            const esc = marbeteCardHtml({ plate: '<i>X</i>', name: '<b>Nombre</b>', unit: 'A1', fase: 'Fase A', code: 'C1', brand: '<s>', model: '', color: '' }, '');
            const bands = cards.map((c) => { const b = c.querySelector('.mbc-band'); const p = c.querySelector('.mbc-plate'); const cr = c.getBoundingClientRect(); const br = b.getBoundingClientRect(); return { bg: getComputedStyle(b).backgroundColor, full: Math.abs(br.width - c.clientWidth) < 1.5 && Math.abs(br.left - cr.left) < 1.5 && Math.abs(br.top - cr.top) < 1.5, ratio: br.height / parseFloat(getComputedStyle(p).fontSize), plate: p.textContent }; });
            return {
                shown: !box.classList.contains('hidden') && document.getElementById('rep-table-wrap').classList.contains('hidden'),
                plates: cards.map((c) => c.querySelector('.mbc-plate').textContent),
                kinds: cards.map((c) => c.querySelector('.mbc-kind').textContent.toUpperCase()),
                where: cards.map((c) => c.querySelector('.mbc-where').textContent),
                details: cards.map((c) => c.querySelector('.mbc-detail').textContent),
                bands: bands,
                status: cards.map((c) => !!c.querySelector('.mbc-status')),
                nameBlock: getComputedStyle(name).display === 'block' && getComputedStyle(name).textAlign === 'center' && name.getBoundingClientRect().top > detail.getBoundingClientRect().top + 2,
                legend: (box.querySelector('.mb-legend') || {}).textContent || '',
                asOf: currentReportData.cardsAsOf,
                headers: Array.from(box.querySelectorAll('h4')).map((h) => h.textContent.replace(/\\s+/g, ' ').trim()),
                nameWeight: getComputedStyle(name).fontWeight,
                nameRatio: parseFloat(getComputedStyle(name).fontSize) / parseFloat(getComputedStyle(detail).fontSize),
                bg: getComputedStyle(first).backgroundColor,
                escaped: esc.includes('&lt;b&gt;Nombre') && !esc.includes('<b>Nombre') && esc.includes('&lt;i&gt;X') && !esc.includes('<s>')
            };
        })()`);
        record('en pantalla se ven los marbetes (y no la tabla): uno por vehiculo, agrupados por fase', mbCards.shown && JSON.stringify(mbCards.plates) === JSON.stringify(['P-111MOR', 'P-222BBB', 'P-987XYZ']) && /^Fase A · 1 marbete · 1 residente sin vehículo registrado$/.test(mbCards.headers[0]) && /^Fase B · 2 marbetes$/.test(mbCards.headers[1]), JSON.stringify([mbCards.plates, mbCards.headers]));
        record('cada marbete como el del vecino: placa, MARBETE VEHICULAR, lote y fase, y "Vehiculo: ... Residente: ..." en fondo oscuro', mbCards.kinds.every((k) => k === 'MARBETE VEHICULAR') && JSON.stringify(mbCards.where) === JSON.stringify(['Casa 23 · Fase A', 'Casa 12 · Fase B', 'Casa 12 · Fase B']) && mbCards.details[0] === 'Vehículo: Honda Fit Gris. Residente: María Rodríguez' && mbCards.bg === 'rgb(30, 41, 59)', JSON.stringify(mbCards));
        record('el nombre del residente va en negrita y un 25 % mas grande, en su propia linea y centrado', Number(mbCards.nameWeight) >= 700 && Math.abs(mbCards.nameRatio - 1.25) < 0.02 && mbCards.nameBlock, JSON.stringify([mbCards.nameWeight, mbCards.nameRatio, mbCards.nameBlock]));
        record('la placa va en una franja celeste (tambien la de quien esta en mora) que cubre TODO el ancho del marbete arriba y mide el doble de la letra de la placa', mbCards.bands.every((b) => b.bg === 'rgb(56, 189, 248)' && b.full && Math.abs(b.ratio - 2) < 0.05), JSON.stringify(mbCards.bands));
        record('el marbete no dice si el vecino esta en mora (lo muestra la garita al leer el QR) y la nota de arriba lo explica', mbCards.status.every((x) => x === false) && /lo muestra la garita al leer su código QR/.test(mbCards.legend), JSON.stringify([mbCards.status, mbCards.legend]));
        record('los textos del marbete se escapan', mbCards.escaped);
        const mbCardOut = await oikos(`(async () => {
            const out = {};
            const savedOpen = window.open;
            let html = '';
            window.open = () => ({ document: { write: (h) => { html += h; }, open() { html = ''; }, close() {} }, print() {} });
            await printCurrentReport();
            window.open = savedOpen;
            out.print = { cards: (html.match(/<div class="mbc">/g) || []).length, pages: (html.match(/<section class="fase-page">/g) || []).length, qr: (html.match(/aria-label="Código QR del marbete"/g) || []).length, oficio: html.includes('@page{size:8.5in 13in'), grid: html.includes('repeat(3,62mm)'), name: html.includes('Residente: <b class="mbc-name">Ana García</b>'), big: html.includes('.mbc-name{font-weight:700;font-size:1.25em'), noTable: !html.includes('Recibido (firma)'), celeste: (html.match(/<div class="mbc-band">/g) || []).length === 3 && html.includes('.mbc-band{background:#38bdf8;color:#0f172a;width:100%;height:2em;'), noState: !/mbc-band-late|mbc-band-ok|En mora al|Al día al/.test(html) };
            const Orig = window.jspdf.jsPDF;
            const texts = [];
            const sizes = {};
            let saved = '';
            let rects = 0;
            window.jspdf.jsPDF = function () { const d = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))(); const t = d.text.bind(d); d.text = function (x) { const v = Array.isArray(x) ? x.join(' ') : String(x); texts.push(v); sizes[v] = d.getFontSize() + (d.getFont().fontStyle === 'bold' ? 'b' : ''); return t.apply(null, arguments); }; const r = d.rect.bind(d); d.rect = function () { rects++; return r.apply(null, arguments); }; d.save = function (n) { saved = n; }; return d; };
            let pdfError = '';
            try { await downloadCurrentReportPDF(); } catch (e) { pdfError = String(e && e.message || e); }
            window.jspdf.jsPDF = Orig;
            out.pdf = { error: pdfError, saved: saved, plates: ['P-111MOR', 'P-222BBB', 'P-987XYZ'].every((p) => texts.includes(p)), kind: texts.filter((x) => x === 'MARBETE VEHICULAR').length, name: sizes['Ana García'], label: Object.keys(sizes).filter((k) => /Residente:$/.test(k)).map((k) => sizes[k])[0], pages: texts.some((x) => /^Página 1 de 2$/.test(x)), qrRects: rects, noState: !texts.some((x) => /^(EN MORA|AL DÍA) AL /.test(x)) };
            out.excelHeaders = currentReportModel(true).tables[0].headers;
            return out;
        })()`);
        record('Imprimir con la vista de marbetes saca los marbetes (no la tabla): 3, con su QR, una fase por hoja de oficio, 3 x 3', mbCardOut.print.cards === 3 && mbCardOut.print.pages === 2 && mbCardOut.print.qr === 3 && mbCardOut.print.oficio && mbCardOut.print.grid && mbCardOut.print.name && mbCardOut.print.big && mbCardOut.print.noTable && mbCardOut.print.celeste && mbCardOut.print.noState, JSON.stringify(mbCardOut.print));
        record('PDF con la vista de marbetes: los 3 marbetes con su QR dibujado, el nombre en negrita de 10 pt (8 pt el texto: un 25 % mas) y "Pagina 1 de 2"', !mbCardOut.pdf.error && /^marbetes-villa-ferrer-/.test(mbCardOut.pdf.saved) && mbCardOut.pdf.plates && mbCardOut.pdf.kind === 3 && mbCardOut.pdf.name === '10b' && mbCardOut.pdf.label === '8' && mbCardOut.pdf.pages && mbCardOut.pdf.qrRects > 100 && mbCardOut.pdf.noState, JSON.stringify(mbCardOut.pdf));
        equal('Excel sigue siendo el listado de control', mbCardOut.excelHeaders, mb0.headers);
        // Vista "Listado de control": la tabla, con el nombre en negrita y un 25 % mas grande, y sus salidas
        await mbSet('mb-view', 'list');
        const mbList = await oikos(`(() => {
            const tds = document.querySelectorAll('#rep-tbody tr:nth-child(2) td');
            return { tableShown: !document.getElementById('rep-table-wrap').classList.contains('hidden') && document.getElementById('rep-mb-cards').classList.contains('hidden'), weight: getComputedStyle(tds[3]).fontWeight, ratio: parseFloat(getComputedStyle(tds[3]).fontSize) / parseFloat(getComputedStyle(tds[0]).fontSize) };
        })()`);
        record('con el listado se ve la tabla y el nombre del residente va en negrita y un 25 % mas grande', mbList.tableShown && Number(mbList.weight) >= 700 && Math.abs(mbList.ratio - 1.25) < 0.02, JSON.stringify(mbList));
        // Las salidas del listado: Excel, imprimir y PDF
        const mbOut = await oikos(`(() => {
            const out = {};
            const m = currentReportModel(true);
            const rows = m.tables[0].rows;
            const v = (c) => (c && typeof c === 'object' ? c.v : c);
            out.excelHeaders = m.tables[0].headers;
            out.excelNo = v(rows[0][0]);
            out.excelPlateBold = rows[1][4] && typeof rows[1][4] === 'object' && rows[1][4].s === 1 && rows[1][3] && typeof rows[1][3] === 'object' && rows[1][3].s === 1;
            out.excelSubtotalBold = rows[2].every((c) => c && typeof c === 'object' && c.s === 1);
            out.excelTotal = v(rows[rows.length - 1][0]);
            out.fileName = m.fileName;
            const savedOpen = window.open;
            let html = '';
            window.open = () => ({ document: { write: (h) => { html += h; }, close() {} }, print() {} });
            printCurrentReport();
            out.print = { title: html.includes('Impresión de marbetes por fase'), firma: html.includes('Recibido (firma)'), subtotal: html.includes('Subtotal'), escaped: html.includes('Sin &lt;b&gt;Carro') && !html.includes('<b>Carro'), oficio: html.includes('@page{size:13in 8.5in') };
            window.open = savedOpen;
            const Orig = window.jspdf.jsPDF;
            const texts = [];
            let saved = '';
            window.jspdf.jsPDF = function () { const d = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))(); const t = d.text.bind(d); d.text = function (x) { texts.push(Array.isArray(x) ? x.join(' ') : String(x)); return t.apply(null, arguments); }; d.save = function (n) { saved = n; }; return d; };
            let pdfError = '';
            try { downloadCurrentReportPDF(); } catch (e) { pdfError = String(e && e.message || e); }
            window.jspdf.jsPDF = Orig;
            out.pdf = { error: pdfError, saved: saved, title: texts.some((x) => x === 'Impresión de marbetes por fase'), footer: texts.some((x) => /^Página 1 de \\d+$/.test(x)) };
            const w = currentReportModel(false);
            out.waHeaders = w.tables[0].headers;
            return out;
        })()`);
        record('Excel: las diez columnas (con el estado de pago y la firma), el No. como numero, el nombre, la placa y los subtotales en negrita y la fila TOTAL', JSON.stringify(mbOut.excelHeaders) === JSON.stringify(mb0.headers) && mbOut.excelNo === 1 && mbOut.excelPlateBold && mbOut.excelSubtotalBold && mbOut.excelTotal === 'TOTAL' && /^impresion-de-marbetes-por-fase/.test(mbOut.fileName), JSON.stringify(mbOut));
        record('Imprimir: oficio horizontal con el titulo, la columna de la firma, los subtotales y los nombres escapados', Object.values(mbOut.print).every(Boolean), JSON.stringify(mbOut.print));
        record('PDF: se genera sin errores, con el titulo y "Pagina 1 de N"', !mbOut.pdf.error && /^impresion-de-marbetes-por-fase/.test(mbOut.pdf.saved) && mbOut.pdf.title && mbOut.pdf.footer, JSON.stringify(mbOut.pdf));
        equal('WhatsApp: resumen con fase, lote, residente y placa (sin el codigo del marbete)', mbOut.waHeaders, ['Fase', 'Lote', 'Residente', 'Placa']);
        await oikos(`(() => { Store.get = window.__mbRealGet; renderCurrentReport(); })()`);
        equal('en los demas reportes vuelve la tabla (los marbetes solo se ven en este)', await oikos(`(() => { selectReport('income'); return [document.getElementById('rep-table-wrap').classList.contains('hidden'), document.getElementById('rep-mb-cards').classList.contains('hidden')]; })()`), [false, true]);

        console.log('\nGenerar marbete (menu de cada residente)');
        // Ana tiene dos vehiculos en el seed (llegan por el puente de verdad); se prueban la ventana, Imprimir, el PDF y WhatsApp
        // (en la computadora: descarga y chat del residente; en el celular: compartir el PDF), y un residente sin vehiculo
        await oikos(`navigate('residents')`);
        record('el menu de cada residente trae "Generar marbete"', await oikos(`document.querySelectorAll('#residents-table-body button[onclick="openMarbete(this.dataset.id)"]').length > 0 && !!document.querySelector('#residents-table-body button[onclick="openMarbete(this.dataset.id)"][data-id="u-ana"]')`));
        await oikos(`openMarbete('u-ana')`);
        await waitFor('la ventana muestra los dos marbetes de Ana, cada uno con su QR', async () => oikos(`document.querySelectorAll('#mbm-body .mbc .mbc-qr svg').length === 2`));
        const mbm = await oikos(`(() => ({
            open: marbeteModalOpen(),
            info: document.getElementById('mbm-info').textContent,
            plates: Array.from(document.querySelectorAll('#mbm-body .mbc-plate')).map((p) => p.textContent),
            names: Array.from(document.querySelectorAll('#mbm-body .mbc-name')).map((n) => n.textContent),
            bands: Array.from(document.querySelectorAll('#mbm-body .mbc')).every((c) => { const b = c.querySelector('.mbc-band'); return !!b && getComputedStyle(b).backgroundColor === 'rgb(56, 189, 248)' && Math.abs(b.getBoundingClientRect().width - c.clientWidth) < 1.5; }),
            actions: !document.getElementById('mbm-actions').classList.contains('hidden') && ['mbm-print', 'mbm-pdf', 'mbm-wa'].every((id) => !!document.getElementById(id))
        }))()`);
        record('con su placa en su franja, su nombre y los tres botones (Imprimir, Descargar PDF y Enviar por WhatsApp)', mbm.open && /Ana García/.test(mbm.info) && JSON.stringify(mbm.plates) === JSON.stringify(['P-222BBB', 'P-987XYZ']) && mbm.names.every((n) => n === 'Ana García') && mbm.bands && mbm.actions, JSON.stringify(mbm));
        const mbmOut = await oikos(`(async () => {
            const out = {};
            const savedOpen = window.open;
            let html = '';
            window.open = () => ({ document: { write: (h) => { html += h; }, open() { html = ''; }, close() {} }, print() {} });
            await printResidentMarbete();
            out.print = { cards: (html.match(/<div class="mbc">/g) || []).length, qr: (html.match(/aria-label="Código QR del marbete"/g) || []).length, oficio: html.includes('@page{size:8.5in 13in') };
            // PDF: un marbete por pagina, del tamano del marbete
            const Orig = window.jspdf.jsPDF;
            const pdf = { saved: '', pages: 0, size: null, texts: [] };
            window.jspdf.jsPDF = function () { const d = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))(); const t = d.text.bind(d); d.text = function (x) { pdf.texts.push(Array.isArray(x) ? x.join(' ') : String(x)); return t.apply(null, arguments); }; d.save = function (n) { pdf.saved = n; pdf.pages = d.internal.getNumberOfPages(); pdf.size = [Math.round(d.internal.pageSize.getWidth()), Math.round(d.internal.pageSize.getHeight())]; }; return d; };
            await downloadResidentMarbetePDF();
            window.jspdf.jsPDF = Orig;
            out.pdf = { saved: pdf.saved, pages: pdf.pages, size: pdf.size, plates: ['P-222BBB', 'P-987XYZ'].every((p) => pdf.texts.includes(p)) };
            // WhatsApp en la computadora (no se pueden compartir archivos): se descarga el PDF y se abre el chat de Ana con el texto
            const savedCan = Object.getOwnPropertyDescriptor(navigator, 'canShare');
            const savedShare = Object.getOwnPropertyDescriptor(navigator, 'share');
            Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true });
            const savedClick = HTMLAnchorElement.prototype.click;
            const downloads = [];
            HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
            let url = '';
            window.open = (u) => { url = String(u); return {}; };
            await sendResidentMarbeteWhatsApp();
            out.desk = { downloads: downloads.slice(), url: url, text: decodeURIComponent((url.split('text=')[1] || '').replace(/\\+/g, ' ')) };
            // WhatsApp en el celular: se comparte el PDF (el telefono lo adjunta en WhatsApp)
            let shared = null;
            Object.defineProperty(navigator, 'canShare', { value: (d) => !!(d && d.files && d.files.length), configurable: true });
            Object.defineProperty(navigator, 'share', { value: async (d) => { shared = d; }, configurable: true });
            url = '';
            downloads.length = 0;
            await sendResidentMarbeteWhatsApp();
            out.phone = shared ? { name: shared.files[0].name, type: shared.files[0].type, size: shared.files[0].size, text: shared.text, opened: url, downloads: downloads.length } : null;
            HTMLAnchorElement.prototype.click = savedClick;
            window.open = savedOpen;
            if (savedCan) Object.defineProperty(navigator, 'canShare', savedCan); else delete navigator.canShare;
            if (savedShare) Object.defineProperty(navigator, 'share', savedShare); else delete navigator.share;
            return out;
        })()`);
        record('Imprimir saca los dos marbetes con su QR en la hoja de oficio', mbmOut.print.cards === 2 && mbmOut.print.qr === 2 && mbmOut.print.oficio, JSON.stringify(mbmOut.print));
        record('Descargar PDF: un marbete por pagina, del tamano del marbete (72 x 106 mm), con el nombre del residente en el archivo', /^marbete-casa-12-ana-garcia\.pdf$/.test(mbmOut.pdf.saved) && mbmOut.pdf.pages === 2 && JSON.stringify(mbmOut.pdf.size) === JSON.stringify([72, 106]) && mbmOut.pdf.plates, JSON.stringify(mbmOut.pdf));
        record('WhatsApp en la computadora: descarga el PDF y abre el chat de Ana con sus placas y el codigo de cada marbete', mbmOut.desk.downloads.length === 1 && /\.pdf$/.test(mbmOut.desk.downloads[0]) && /50255555678/.test(mbmOut.desk.url) && /Hola Ana García/.test(mbmOut.desk.text) && /P-222BBB/.test(mbmOut.desk.text) && /MARTEST2/.test(mbmOut.desk.text) && /MARTEST1/.test(mbmOut.desk.text), JSON.stringify(mbmOut.desk).slice(0, 300));
        record('WhatsApp en el celular: comparte el PDF (WhatsApp lo adjunta) con el texto, sin descargar ni abrir otra ventana', !!mbmOut.phone && /\.pdf$/.test(mbmOut.phone.name) && mbmOut.phone.type === 'application/pdf' && mbmOut.phone.size > 2000 && /P-987XYZ/.test(mbmOut.phone.text) && mbmOut.phone.opened === '' && mbmOut.phone.downloads === 0, JSON.stringify(mbmOut.phone));
        // Un residente sin vehiculo: lo dice y ofrece agregar la placa (aqui mismo, con "Registrar vehiculos"; si no, en su ficha)
        const mbmNone = await oikos(`(() => {
            closeModal('modal-marbete');
            const realGet = Store.get;
            Store.get = function (k) { return k === 'residents' ? realGet.call(Store, k).concat([{ id: 'mb-sin-vehiculo', name: 'Sin <b>Vehiculo</b>', unit: 'Casa 99', status: 'active', balance: 0 }]) : realGet.call(Store, k); };
            const bridge = window.parent.sisdelResidentVehicles;
            const out = {};
            // Con el privilegio de registrar vehiculos (el administrador lo tiene): el formulario de la ventana, no el atajo a la ficha
            openMarbete('mb-sin-vehiculo');
            out.text = document.getElementById('mbm-body').textContent; out.add = !!document.getElementById('mbm-add-plate'); out.form = !document.getElementById('mbm-add').classList.contains('hidden');
            out.actionsHidden = document.getElementById('mbm-actions').classList.contains('hidden'); out.info = document.getElementById('mbm-info').innerHTML;
            closeModal('modal-marbete');
            // Sin el privilegio: el atajo a la ficha y sin formulario
            const saved = bridge.can.create; bridge.can.create = false;
            openMarbete('mb-sin-vehiculo');
            out.sinPrivilegio = { text: document.getElementById('mbm-body').textContent, add: !!document.getElementById('mbm-add-plate'), form: !document.getElementById('mbm-add').classList.contains('hidden') };
            closeModal('modal-marbete');
            bridge.can.create = saved;
            Store.get = realGet;
            return out;
        })()`);
        record('sin vehiculo: lo dice, ofrece agregar la placa aqui mismo (formulario) con el privilegio de registrar vehiculos, no muestra los botones y el nombre se escapa', /no tiene vehículos registrados/.test(mbmNone.text) && /Agregue su placa aquí abajo/.test(mbmNone.text) && mbmNone.form && !mbmNone.add && mbmNone.actionsHidden && mbmNone.info.includes('&lt;b&gt;Vehiculo') && !mbmNone.info.includes('<b>'), JSON.stringify(mbmNone));
        record('sin ese privilegio ofrece agregarla en su ficha y no muestra el formulario', /no tiene vehículos registrados/.test(mbmNone.sinPrivilegio.text) && mbmNone.sinPrivilegio.add && !mbmNone.sinPrivilegio.form, JSON.stringify(mbmNone.sinPrivilegio));

        console.log('\nGasto: boton "Crear nueva categoria"');
        const catBefore = await oikos(`(() => {
            navigate('accounting'); openModal('modal-expense');
            const d = (id) => document.getElementById(id);
            return { boton: d('exp-cat-new-btn').offsetParent !== null, abierto: !d('exp-cat-new').classList.contains('hidden') };
        })()`);
        await sleep(350);   // la ventana termina de aparecer
        const catClicked = await clickOikos('exp-cat-new-btn');
        await sleep(150);
        const catOut = await oikos(`(() => {
            const d = (id) => document.getElementById(id);
            const list = () => (Store.get('settings').customExpenseConcepts || []).filter((c) => c === 'Fumigación de Áreas Verdes').length;
            const opened = [!d('exp-cat-new').classList.contains('hidden'), document.activeElement === d('exp-cat-new-name')];
            d('exp-cat-new-name').value = '  Fumigación de   Áreas Verdes ';
            const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
            d('exp-cat-new-name').dispatchEvent(enter);
            const created = { enterNoEnvia: enter.defaultPrevented, abierto: !d('exp-cat-new').classList.contains('hidden'), categoria: d('exp-concept-input').value, veces: list() };
            d('exp-cat-new-btn').click(); d('exp-cat-new-name').value = 'FUMIGACION DE AREAS VERDES'; checkNewExpCategory();
            const aviso = d('exp-cat-new-msg').textContent;
            d('exp-concept-input').value = ''; saveNewExpCategory();
            const again = { categoria: d('exp-concept-input').value, veces: list() };
            d('exp-concept-input').value = 'fumi'; filterExpCategories();
            const sugerida = [...document.querySelectorAll('#exp-categ-dropdown > div')].map((x) => x.textContent.trim())[0];
            closeModal('modal-expense');
            return { opened, created, aviso, again, sugerida };
        })()`);
        equal('el Gasto trae el boton y el recuadro empieza cerrado; el boton (con un clic de verdad) lo abre con el foco en el nombre', [catBefore, catClicked, catOut.opened], [{ boton: true, abierto: false }, true, [true, true]]);
        equal('Enter guarda la categoria (sin enviar el gasto) con los espacios limpios y la deja elegida', catOut.created, { enterNoEnvia: true, abierto: false, categoria: 'Fumigación de Áreas Verdes', veces: 1 });
        equal('la misma sin acentos ni mayusculas avisa, se elige la que ya existe y no se repite', [catOut.aviso, catOut.again], ['Ya existe «Fumigación de Áreas Verdes»: al guardar se elige esa.', { categoria: 'Fumigación de Áreas Verdes', veces: 1 }]);
        equal('y sale en las sugerencias de Categoria', catOut.sugerida, 'Fumigación de Áreas Verdes');
        equal('se guarda en la nube', await idle(), 'ok');
        equal('la categoria queda en la configuracion del condominio (la ven todos los equipos)', ((await condoRef.collection('finanzas_config').doc('oikos_settings').get()).data().customExpenseConcepts || []).filter((c) => c === 'Fumigación de Áreas Verdes').length, 1);

        console.log('\nResidente: la X de cerrar fija');
        await oikos(`(() => { window.confirm = () => true; navigate('residents'); return true; })()`);
        // La X fija: con el formulario desplazado hasta Guardar la X sigue arriba, a la vista
        const xOut = await oikos(`(async () => {
            closeModal('modal-resident'); await new Promise((r) => setTimeout(r, 400));
            editResident('u-ana'); await new Promise((r) => setTimeout(r, 400));
            const card = document.querySelector('#modal-resident > div'); card.scrollTop = card.scrollHeight; await new Promise((r) => setTimeout(r, 200));
            const x = document.getElementById('res-modal-close').getBoundingClientRect(), c = card.getBoundingClientRect(), h = document.getElementById('res-modal-head').getBoundingClientRect();
            return { scrolled: card.scrollTop > 50, flush: Math.abs(h.top - c.top) <= 1, inside: x.top >= c.top - 1 && x.bottom <= c.top + h.height + 1 && x.right <= c.right + 1, title: document.getElementById('title-modal-res').textContent };
        })()`);
        equal('al bajar hasta Guardar la X queda fija arriba a la derecha de la ventana', xOut, { scrolled: true, flush: true, inside: true, title: 'Editar Residente' });
        await oikos(`closeModal('modal-resident')`);

        console.log('\nGestionar visita (menu de cada residente)');
        // El pase de visita de un vecino desde OIKOS: el mismo que valida la garita (qrCode VIS..., una sola vez y su dia). Se prueba la ventana,
        // el pase con su QR, Imprimir, el PDF, WhatsApp, la lista del vecino y cancelar una pendiente
        await oikos(`(() => { window.confirm = () => true; navigate('residents'); return true; })()`);
        record('el menu "Más opciones" trae "Gestionar visita" (solo con el puente de visitas)', await oikos(`!!document.querySelector('#residents-table-body button[onclick="openVisitModal(this.dataset.id)"][data-id="u-ana"]') && !!visitBridge()`));
        await oikos(`openVisitModal('u-ana')`);
        await waitFor('la lista de visitas de Ana', async () => oikos(`!/Cargando/.test(document.getElementById('vsm-list').textContent) && document.getElementById('vsm-list').textContent.length > 0`));
        const vs0 = await oikos(`({ open: !document.getElementById('modal-visita').classList.contains('hidden-section'), info: document.getElementById('vsm-info').textContent, date: document.getElementById('vsm-date').value, min: document.getElementById('vsm-date').min, today: vsmToday(), pass: document.getElementById('vsm-pass').classList.contains('hidden'), actions: document.getElementById('vsm-actions').classList.contains('hidden') })`);
        record('la ventana abre con el vecino, la fecha de hoy (no se puede elegir una pasada) y sin pase todavia', vs0.open && /Ana García/.test(vs0.info) && vs0.date === vs0.today && vs0.min === vs0.today && vs0.pass && vs0.actions, JSON.stringify(vs0));
        await oikos(`(() => { document.getElementById('vsm-name').value = ''; return vsmCreate(); })()`);
        equal('sin nombre no se crea nada', (await db.collection(`condominios/${CONDO}/visitas`).where('visitorName', '==', 'Carlos Prueba').get()).size, 0);
        await oikos(`(() => { document.getElementById('vsm-name').value = 'Carlos Prueba'; document.getElementById('vsm-plate').value = 'p-555zzz'; document.getElementById('vsm-note').value = 'Entrega de <b>muebles</b>'; document.getElementById('vsm-time').value = '14:30'; return vsmCreate(); })()`);
        await waitFor('el pase con su QR', async () => oikos(`!!document.querySelector('#vsm-pass .vsp .vsp-qr svg') && !document.getElementById('vsm-actions').classList.contains('hidden')`));
        const created = (await db.collection(`condominios/${CONDO}/visitas`).where('visitorName', '==', 'Carlos Prueba').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
        const cv = created[0] || {};
        record('la visita queda a nombre de Ana, con el codigo del pase (el que lee la garita), su fecha, hora y placa, pendiente', created.length === 1 && cv.userId === 'u-ana' && /^VIS[A-Z0-9]+$/.test(cv.qrCode || '') && cv.status === 'pending' && cv.vehiclePlate === 'P-555ZZZ' && cv.visitTime === '14:30:00' && cv.visitDate === (await oikos(`vsmToday()`)) && cv.condominioId === CONDO && /\S/.test(cv.casa || ''), JSON.stringify(cv));
        const pass = await oikos(`({ name: document.querySelector('#vsm-pass .vsp-name').textContent, code: document.querySelector('#vsm-pass .vsp-code').textContent, escaped: document.querySelector('#vsm-pass').innerHTML.includes('Entrega de &lt;b&gt;muebles&lt;/b&gt;'), raw: Array.from(document.querySelectorAll('#vsm-pass b')).some((b) => b.textContent === 'muebles') })`);
        record('el pase muestra el visitante, su codigo y el QR, y lo que se escribe se escapa (no entra HTML)', pass.name === 'Carlos Prueba' && pass.code === cv.qrCode && pass.escaped === true && pass.raw === false, JSON.stringify(pass));
        const list1 = await oikos(`document.getElementById('vsm-list').innerText`);
        record('la lista del vecino ya trae la visita, por llegar, con "Ver pase" y "Cancelar"', /Carlos Prueba/.test(list1) && /POR LLEGAR/.test(list1) && /Ver pase/.test(list1) && /Cancelar/.test(list1), list1);
        const vsOut = await oikos(`(async () => {
            const out = {};
            const savedOpen = window.open;
            let html = '';
            window.open = () => ({ document: { write: (h) => { html += h; }, open() { html = ''; }, close() {} }, print() {} });
            await vsmPrint();
            out.print = { name: html.includes('Carlos Prueba'), qr: (html.match(/<svg/g) || []).length >= 1, code: html.includes(${JSON.stringify(cv.qrCode)}), page: html.includes('@page{size:100mm 150mm') };
            const Orig = window.jspdf.jsPDF;
            const pdf = { saved: '', size: null, texts: [] };
            window.jspdf.jsPDF = function () { const d = new (Function.prototype.bind.apply(Orig, [null].concat(Array.from(arguments))))(); const t = d.text.bind(d); d.text = function (x) { pdf.texts.push(Array.isArray(x) ? x.join(' ') : String(x)); return t.apply(null, arguments); }; d.save = function (n) { pdf.saved = n; pdf.size = [d.internal.pageSize.getWidth(), d.internal.pageSize.getHeight()]; }; return d; };
            await vsmDownloadPdf();
            window.jspdf.jsPDF = Orig;
            out.pdf = { saved: pdf.saved, size: pdf.size, name: pdf.texts.includes('Carlos Prueba'), code: pdf.texts.includes(${JSON.stringify(cv.qrCode)}) };
            const savedCan = Object.getOwnPropertyDescriptor(navigator, 'canShare');
            Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true });
            const savedClick = HTMLAnchorElement.prototype.click;
            const downloads = [];
            HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
            let url = '';
            window.open = (u) => { url = String(u); return {}; };
            await vsmWhatsApp();
            out.wa = { downloads: downloads.slice(), url: url.slice(0, 40), text: decodeURIComponent((url.split('text=')[1] || '').replace(/\\+/g, ' ')) };
            HTMLAnchorElement.prototype.click = savedClick;
            if (savedCan) Object.defineProperty(navigator, 'canShare', savedCan); else delete navigator.canShare;
            window.open = savedOpen;
            return out;
        })()`);
        record('Imprimir abre el pase (100 x 150 mm) con el visitante, el QR y el codigo', vsOut.print.name && vsOut.print.qr && vsOut.print.code && vsOut.print.page, JSON.stringify(vsOut.print));
        record('Descargar PDF genera una hoja de 100 x 150 mm con el visitante y el codigo', /Pase.*Carlos/i.test(vsOut.pdf.saved) && Math.round(vsOut.pdf.size[0]) === 100 && Math.round(vsOut.pdf.size[1]) === 150 && vsOut.pdf.name && vsOut.pdf.code, JSON.stringify(vsOut.pdf));
        record('WhatsApp en la computadora descarga el PDF y abre el chat de Ana con el codigo y las indicaciones para su visitante', vsOut.wa.downloads.length === 1 && /wa\.me|whatsapp/.test(vsOut.wa.url) && vsOut.wa.text.includes(cv.qrCode) && /Carlos Prueba/.test(vsOut.wa.text) && /garita/.test(vsOut.wa.text), JSON.stringify(vsOut.wa));
        // El pase que crea OIKOS lo valida la garita como cualquier otro (el mismo getVisitByQR): codigo y fecha de hoy
        const byQr = await db.collection(`condominios/${CONDO}/visitas`).where('qrCode', '==', cv.qrCode).get();
        record('y la garita lo encuentra por su codigo (mismo pase que el del portal del vecino)', byQr.size === 1 && byQr.docs[0].data().visitorName === 'Carlos Prueba');
        await oikos(`vsmCancel(${JSON.stringify(cv.id)})`);
        await waitFor('que se cancele la visita', async () => (await db.collection(`condominios/${CONDO}/visitas`).where('visitorName', '==', 'Carlos Prueba').get()).size === 0);
        record('"Cancelar" borra la visita pendiente y la quita de la lista y del pase', await oikos(`!/Carlos Prueba/.test(document.getElementById('vsm-list').innerText) && document.getElementById('vsm-pass').classList.contains('hidden')`));
        // Sin el privilegio de crear visitas no hay puente (ni la opcion del menu); con el, Cancelar pide ademas visitas.eliminar
        const noBridge = await oikos(`(() => { const saved = window.parent.sisdelResidentVisits; window.parent.sisdelResidentVisits = null; renderResidents(); const hidden = !document.querySelector('#residents-table-body button[onclick^="openVisitModal("]'); window.parent.sisdelResidentVisits = saved; renderResidents(); return hidden && !!document.querySelector('#residents-table-body button[onclick^="openVisitModal("]'); })()`);
        record('sin el puente (sin visitas.crear) la opcion no sale en el menu, y vuelve a salir con el', noBridge === true);
        await oikos(`closeModal('modal-visita')`);

        console.log('\nResidentes: dos menus por residente y el codigo del boton de panico');
        const pmOut = await oikos(`(async () => {
            navigate('residents'); renderResidents();
            const tr = [...document.querySelectorAll('#residents-table-body tr')].find((r) => r.innerHTML.includes("menu-fav-u-ana"));
            const cell = tr.lastElementChild;
            const items = (id) => [...document.getElementById(id).querySelectorAll('button')].map((b) => b.textContent.trim().replace(/\\s+/g, ' '));
            const shape = { botones: [...cell.querySelectorAll(':scope > button')].map((b) => b.title), izq: items('menu-fav-u-ana'), der: items('menu-u-ana') };
            cell.querySelector('.drop-btn').click();
            shape.soloIzq = [getComputedStyle(document.getElementById('menu-fav-u-ana')).display !== 'none', getComputedStyle(document.getElementById('menu-u-ana')).display !== 'none'];
            document.body.click();
            openPanicQr('u-ana');
            for (let i = 0; i < 40 && !document.querySelector('#pqm-card .pq-qr svg'); i++) await new Promise((r) => setTimeout(r, 150));
            const d = (id) => document.getElementById(id);
            shape.modal = { abierta: !d('modal-panico-qr').classList.contains('hidden-section'), url: d('pqm-url').value, tarjeta: d('pqm-card').innerText.replace(/\\s+/g, ' ').trim(), qr: d('pqm-card').querySelectorAll('.pq-qr svg').length, botones: ['pqm-copy', 'pqm-print', 'pqm-pdf', 'pqm-wa'].map((i) => d(i).disabled) };
            closeModal('modal-panico-qr');
            return shape;
        })()`);
        equal('cada residente trae tres puntos, el lapiz y tres puntos', pmOut.botones, ['Estado de cuenta y mensajes', 'Editar', 'Más opciones']);
        equal('izquierda: estado de cuenta y mensajes (con Enviar clave de acceso: el administrador ve las claves); derecha: lo demas, con Generar codigo boton de panico', [pmOut.izq, pmOut.der],
            [['Estado de Cuenta', 'Reimprimir último pago', 'Historial de pagos', 'Actualización de saldo', 'Contactar', 'Enviar desde mi WhatsApp', 'Enviar clave de acceso', 'Chat de WhatsApp'], ['Cargar cuotas por mes', 'Generar marbete', 'Marbete general', 'Gestionar visita', 'Generar código botón de pánico', 'Finiquitar relación', 'Eliminar']]);
        equal('el boton de la izquierda abre solo su menu', pmOut.soloIzq, [true, false]);
        equal('el codigo del boton de panico: la tarjeta del vecino con su QR y el enlace con su condominio y su id (sin codigo de acceso)',
            [pmOut.modal.abierta, pmOut.modal.url, pmOut.modal.qr, /BOTÓN DE PÁNICO/.test(pmOut.modal.tarjeta), /Ana García/.test(pmOut.modal.tarjeta), pmOut.modal.botones], [true, `${BASE}/panico.html?c=${CONDO}&v=u-ana`, 1, true, true, [false, false, false, false]]);
        // Entregar la clave con el QR (pedido del usuario el 2026-11-22): la ventana consulta y activa la entrega por el puente real
        // (panicCodeDelivery en el emulador); el vecino la ve una sola vez al escanear (eso lo prueba test-panico-guardado.mjs)
        await condoRef.collection('panico_entregas').doc('u-maria').delete().catch(() => {});
        const dlv = await oikos(`(async () => {
            const d = (id) => document.getElementById(id);
            const wait = async (fn) => { for (let i = 0; i < 80 && !fn(); i++) await new Promise((r) => setTimeout(r, 150)); };
            const realConfirm = window.confirm;
            window.confirm = () => true;
            openPanicQr('u-maria');
            await wait(() => d('pqm-dlv-status') && d('pqm-dlv-status').dataset.status !== 'loading');
            const out = { bridge: !!window.parent.sisdelPanicDelivery, before: d('pqm-dlv-status').dataset.status, beforeText: d('pqm-dlv-status').textContent, armLabel: d('pqm-dlv-arm').textContent.trim() };
            d('pqm-dlv-arm').click();
            await wait(() => d('pqm-dlv-status').dataset.status === 'armed');
            out.after = d('pqm-dlv-status').dataset.status;
            out.afterText = d('pqm-dlv-status').textContent;
            out.cancel = !!d('pqm-dlv-cancel');
            out.again = d('pqm-dlv-arm').textContent.trim();
            openPanicQr('u-ana');
            out.otherWhileLoading = d('pqm-dlv-status').dataset.status;
            await wait(() => d('pqm-dlv-status').dataset.status !== 'loading');
            openPanicQr('u-maria');
            await wait(() => d('pqm-dlv-status').dataset.status !== 'loading');
            d('pqm-dlv-cancel').click();
            await wait(() => d('pqm-dlv-status').dataset.status === 'cancelled');
            out.cancelled = d('pqm-dlv-status').dataset.status;
            closeModal('modal-panico-qr');
            window.confirm = realConfirm;
            return out;
        })()`);
        equal('la ventana del QR trae "Entregar la clave con este QR" (el administrador ve las claves) y dice que esta pendiente', [dlv.bridge, dlv.before, /^Pendiente/.test(dlv.beforeText), dlv.armLabel], [true, 'none', true, 'Activar la entrega (24 horas)']);
        const dlvDoc = (await condoRef.collection('panico_entregas').doc('u-maria').get()).data();
        equal('activarla la deja ACTIVA 24 horas (en la ventana, con Cancelar, y en la base con quien la activo)', [dlv.after, /^Entrega ACTIVA hasta el .+ \(la activó .+\)/.test(dlv.afterText), dlv.cancel, dlv.again, !!dlvDoc && !!dlvDoc.armedByName], ['armed', true, true, 'Activar de nuevo (24 horas desde ahora)', true]);
        equal('al abrir otro residente no se ve el estado del anterior mientras consulta', dlv.otherWhileLoading, 'loading');
        equal('y se puede cancelar', [dlv.cancelled, (await condoRef.collection('panico_entregas').doc('u-maria').get()).get('status')], ['cancelled', 'cancelled']);

        // Reportes > Seguridad: el QR de panico por vecino tambien desde Finanzas (un operador de oficina no entra a Administracion)
        // Reportes en acordeon por categoria (pedido del usuario el 2026-11-22: "ordena los reportes segun su categoria en forma de concertina")
        console.log('\nReportes: acordeón por categoría');
        const acc = await oikos(`(async () => {
            try { localStorage.removeItem('sisdel_rep_cat'); } catch (e) { /* sin almacenamiento */ }
            repOpenCat = null; repReturnKey = null;
            navigate('reports'); showReportCatalog();
            await new Promise((r) => setTimeout(r, 150));
            const cats = () => [...document.querySelectorAll('#rep-catalog .rep-cat')].filter((c) => !c.classList.contains('hidden'));
            const openOnes = () => cats().filter((c) => !c.querySelector('.rep-cat-items').classList.contains('hidden')).map((c) => c.dataset.cat);
            const head = (id) => document.querySelector('.rep-cat[data-cat="' + id + '"] .rep-cat-head');
            const out = {
                visibles: cats().map((c) => c.dataset.cat),
                cuentas: cats().map((c) => Number(c.querySelector('.rep-cat-count').textContent) === [...c.querySelectorAll('.rep-cat-items button')].filter((b) => getComputedStyle(b).display !== 'none').length),
                alEntrar: openOnes()
            };
            head('cobranza').click(); out.cobranza = [openOnes(), head('cobranza').getAttribute('aria-expanded')];
            head('dinero').click(); out.dinero = [openOnes(), localStorage.getItem('sisdel_rep_cat')];
            head('dinero').click(); out.cerrada = [openOnes(), localStorage.getItem('sisdel_rep_cat')];
            // Lo que el bloqueo oculta no cuenta: sin marbetes, propietarios ni visitas, Residentes y vehiculos no sale
            const st = document.createElement('style'); st.id = 'prueba-oculta'; st.textContent = '#rep-tab-owners, #rep-tab-marbetes, #rep-tab-visitas { display: none !important; }';
            document.head.appendChild(st); paintReportCategories();
            out.sinResidentes = cats().map((c) => c.dataset.cat);
            st.remove(); paintReportCategories();
            // Abrir un reporte y volver: queda abierta su categoria
            selectReport('mora-list'); await new Promise((r) => setTimeout(r, 400)); showReportCatalog();
            out.alVolver = openOnes();
            return out;
        })()`);
        equal('cinco categorías (Gerencial y Seguridad porque el administrador trae la corrección de saldos y el QR), cada una con cuántos reportes puede abrir, todas cerradas al entrar',
            [acc.visibles, acc.cuentas, acc.alEntrar], [['dinero', 'cobranza', 'residentes', 'gerencial', 'seguridad'], [true, true, true, true, true], []]);
        equal('una abierta a la vez: abrir otra cierra la anterior, se recuerda la abierta y tocarla de nuevo la cierra',
            [acc.cobranza, acc.dinero, acc.cerrada], [[['cobranza'], 'true'], [['dinero'], 'dinero'], [[], null]]);
        equal('una categoría sin reportes que este usuario pueda abrir no sale', acc.sinResidentes, ['dinero', 'cobranza', 'gerencial', 'seguridad']);
        equal('al volver de un reporte queda abierta su categoría', acc.alVolver, ['cobranza']);

        console.log('\nReportes > Seguridad: el QR de pánico por vecino desde Finanzas');
        const seg = await oikos(`(async () => {
            navigate('reports'); showReportCatalog();
            repOpenCat = 'seguridad'; paintReportCategories();
            await new Promise((r) => setTimeout(r, 200));
            const box = document.getElementById('rep-security');
            const out = { visible: !!box && !box.classList.contains('hidden'), texto: box ? box.innerText.replace(/\\s+/g, ' ').trim() : '' };
            document.getElementById('rep-seg-panico-qr').click();
            return out;
        })()`);
        equal('Reportes de OIKOS trae la seccion Seguridad con "QR de pánico por vecino" (el administrador tiene el privilegio)', [seg.visible, /Seguridad/.test(seg.texto) && /QR de pánico por vecino/.test(seg.texto)], [true, true]);
        await page.waitFor(`(() => { const p = document.getElementById('pqReport'); return !!p && !p.hidden && document.querySelectorAll('#pqPreview > *').length > 0; })()`, 'el reporte del QR encima de OIKOS', 40000);
        const qrRep = await page.evaluate(`(() => ({ titulo: (document.querySelector('#pqReportMount h3') || {}).textContent, tarjetas: document.querySelectorAll('#pqPreview > *').length, volver: getComputedStyle(document.querySelector('#pqReportMount .rp-back')).display, entrega: !!document.getElementById('pqDelivery'), imprimir: !!document.getElementById('pqPrint') && !!document.getElementById('pqPdf') }))()`);
        equal('al tocarlo se abre encima de OIKOS el mismo reporte de Administración: una tarjeta por vecino, Imprimir, PDF y la entrega de claves, sin "Volver al catálogo"',
            [qrRep.titulo, qrRep.tarjetas, qrRep.imprimir, qrRep.entrega, qrRep.volver], ['QR de pánico por vecino', 2, true, true, 'none']);
        await page.evaluate(`document.getElementById('pqReportClose').click()`);
        equal('la X lo cierra y queda OIKOS donde estaba', [await page.evaluate(`document.getElementById('pqReport').hidden`), await oikos(`!document.getElementById('rep-catalog').classList.contains('hidden')`)], [true, true]);

        console.log('\nResidentes: enviar la clave de acceso del vecino y el enlace de garita.app');
        const anaAccessCode = (await db.collection('codigos').where('userId', '==', 'u-ana').get()).docs.map((d) => d.id).find(Boolean);
        const ck = await oikos(`(async () => {
            for (let i = 0; i < 60 && !residentCodeOf('u-ana'); i++) await new Promise((r) => setTimeout(r, 150));
            navigate('residents'); renderResidents();
            const item = !!document.querySelector('#menu-fav-u-ana button[onclick^="openSendCode("]');
            const realOpen = window.open, realConfirm = window.confirm, realAlert = window.alert;
            window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return {}; };
            window.confirm = () => true; window.__alerts = []; window.alert = (m) => { window.__alerts.push(String(m)); };
            openSendCode('u-ana');
            const d = (id) => document.getElementById(id);
            const out = { item, code: d('clv-code').textContent, phone: d('clv-phone').textContent, text: d('clv-text').value, server: d('clv-server').disabled, mine: d('clv-mine').disabled, hidden: d('clv-server').classList.contains('hidden') };
            sendCodeMine();
            out.wa = window.__opened.slice();
            await new Promise((r) => setTimeout(r, 450));   // la ventana se cierra con su animacion (0.3 s)
            out.closedMine = d('modal-clave').classList.contains('hidden-section');
            openSendCode('u-ana');
            await sendCodeServer();
            out.alerts = window.__alerts.slice();
            window.open = realOpen; window.confirm = realConfirm; window.alert = realAlert;
            closeModal('modal-clave');
            return out;
        })()`);
        equal('con el privilegio de ver claves, el menu de mensajes trae "Enviar clave de acceso" y la ventana muestra SU clave y su telefono',
            [ck.item, !!anaAccessCode && ck.code === anaAccessCode, /^\+502\d{8}$/.test(ck.phone)], [true, true, true]);
        equal('el mensaje lleva la clave, el enlace de garita.app y el aviso; los dos envios encendidos', [ck.text.includes(anaAccessCode), ck.text.includes('https://garita.app/'), /Favor guarde y no comparta su clave\. .*BOTÓN DE PÁNICO .*A 5 FAMILIARES PREVIAMENTE CONFIGURADOS\.$/.test(ck.text), ck.server, ck.mine, ck.hidden], [true, true, true, false, false, false]);
        const codeWaUrl = new URL(ck.wa[0] || 'http://x');
        equal('"Enviar desde mi WhatsApp" abre su WhatsApp en el chat del vecino con el mensaje (y cierra la ventana)', [/whatsapp\.com|wa\.me/.test(codeWaUrl.hostname), decodeURIComponent(ck.wa[0] || '').includes(anaAccessCode), ck.closedMine], [true, true, true]);
        const clavesLog = (await condoRef.collection('recordatorios_individuales').where('mode', '==', 'clave').get()).docs.map((x) => x.data());
        equal('"Desde el WhatsApp del condominio": lo manda el servidor (simulado) y queda anotado sin la clave', [clavesLog.length >= 1, clavesLog.some((x) => x.residentId === 'u-ana' && x.status === 'sent'), JSON.stringify(clavesLog).includes(anaAccessCode), ck.alerts.filter((a) => /no tiene|no puede|inválid/i.test(a))], [true, true, false, []]);

        console.log('\nPrivilegios de gerente: sin cambiar nombres ni fechas (bloqueo de pantalla)');
        // Se vuelve a instalar el bloqueo como un usuario sin "cambiar el nombre" ni "cambiar la fecha"; Actualizar (abajo) monta
        // OIKOS de nuevo con los privilegios reales del administrador
        await inside(`window.SisdelFinanzasBloqueo.install(w, (k) => k !== 'usuarios.vecinos_nombre' && k !== 'finanzas.pagos_fecha' && SISDEL.can(k), { notify() {} }); return true;`);
        equal('al editar a un residente el nombre queda de solo lectura', await oikos(`(() => { navigate('residents'); editResident('u-ana'); const f = document.getElementById('res-name'); return [f.readOnly, f.value.length > 0, f.title.includes('privilegio')]; })()`), [true, true, true]);
        equal('pasar al siguiente residente lo deja igual', await oikos(`(() => { const nx = resNeighbors('u-ana').next; if (nx) editResident(nx.id); return document.getElementById('res-name').readOnly; })()`), true);
        equal('al registrar un residente nuevo el nombre si se escribe', await oikos(`(() => { closeModal('modal-resident'); openModal('modal-resident'); return document.getElementById('res-name').readOnly; })()`), false);
        equal('sin "cambiar la fecha" el Ingreso no muestra la fecha del pago', await oikos(`(() => { closeModal('modal-resident'); navigate('accounting'); openModal('modal-income'); return getComputedStyle(document.getElementById('inc-date-wrap')).display; })()`), 'none');
        await oikos(`closeModal('modal-income')`);

        console.log('\nCelular: el menu se esconde y cada pantalla usa todo el ancho');
        await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await sleep(400);
        const phone = await oikos(`(async () => {
            const wait = () => new Promise((r) => setTimeout(r, 350));   // el menu entra deslizandose (0.2 s)
            const side = () => document.getElementById('oikos-sidebar').getBoundingClientRect();
            const main = () => document.querySelector('main .section-container');
            navigate('dashboard');
            const out = { hidden: side().right <= 0, btn: getComputedStyle(document.getElementById('oikos-menu-btn')).display !== 'none', date: getComputedStyle(document.getElementById('current-date')).display };
            document.getElementById('oikos-menu-btn').click();
            await wait();
            out.opened = side().left >= 0 && document.body.classList.contains('oikos-menu-open');
            document.getElementById('nav-residents').click();
            out.closed = !document.body.classList.contains('oikos-menu-open') && currentView === 'residents';
            out.residentsFit = main().scrollWidth <= main().clientWidth + 1;
            oikosMenu(true); document.getElementById('oikos-menu-backdrop').click();
            out.backdrop = !document.body.classList.contains('oikos-menu-open');
            navigate('accounting');
            out.accountingFit = main().scrollWidth <= main().clientWidth + 1;
            return out;
        })()`);
        equal('en el celular el menu no se ve hasta tocar su boton, y la fecha no ocupa el encabezado', [phone.hidden, phone.btn, phone.date], [true, true, 'none']);
        equal('el boton abre el menu; elegir Residentes lo cierra y muestra solo Residentes; tocar fuera tambien lo cierra', [phone.opened, phone.closed, phone.backdrop], [true, true, true]);
        equal('Residentes y Contabilidad caben en el ancho del celular (sin moverse de lado)', [phone.residentsFit, phone.accountingFit], [true, true]);
        // Chats WhatsApp (pedido del usuario el 2026-12-08: "no me deja abrir el chat"): la conversacion quedaba debajo de la lista
        const chatPhone = await oikos(`(async () => {
            const pause = (ms) => new Promise((r) => setTimeout(r, ms));
            const shown = (id) => getComputedStyle(document.getElementById(id)).display !== 'none';
            navigate('chats');
            await pause(150);
            const r = Store.get('residents').find((x) => x.contact) || Store.get('residents')[0];
            const out = { listOnly: shown('chat-list-pane') && !shown('chat-pane') };
            openResidentChat(r.id);
            await pause(150);
            out.chatOnly = !shown('chat-list-pane') && shown('chat-pane') && shown('chat-back');
            const box = document.getElementById('chat-pane').getBoundingClientRect();
            const send = document.getElementById('chat-send').getBoundingClientRect();
            out.fits = box.top >= 0 && box.bottom <= innerHeight && send.bottom <= innerHeight && send.right <= innerWidth;
            out.shortHint = document.getElementById('chat-input').placeholder.length <= 30;
            history.back();
            await pause(400);
            out.phoneBack = shown('chat-list-pane') && !shown('chat-pane') && chatNewResident === null;
            openResidentChat(r.id);
            await pause(150);
            document.getElementById('chat-back').click();
            await pause(400);
            out.arrow = shown('chat-list-pane') && !shown('chat-pane') && chatNewResident === null && currentView === 'chats';
            navigate('dashboard');
            return out;
        })()`);
        equal('Chats en el celular: o la lista o la conversacion, a toda la pantalla y con la caja de escribir a la vista', [chatPhone.listOnly, chatPhone.chatOnly, chatPhone.fits, chatPhone.shortHint], [true, true, true, true]);
        equal('la flecha del chat y el "atras" del telefono vuelven a la lista (sin salir de Finanzas)', [chatPhone.phoneBack, chatPhone.arrow, await page.evaluate('location.pathname')], [true, true, '/finanzas.html']);
        equal('la barra de SISDEL va en una sola linea', await page.evaluate(`(() => { const bar = document.querySelector('.fin-bar'); return bar.getBoundingClientRect().height < 60; })()`), true);
        // El telefono acostado (pedido del usuario el 2026-12-12, con una captura a 844 px de ancho: el menu seguia fijo). El menu
        // abatible vale hasta 1023 px solo en una pantalla tactil: una computadora con la ventana angosta lo conserva fijo
        const FIXED = `(async () => { const side = () => document.getElementById('oikos-sidebar').getBoundingClientRect(); const end = Date.now() + 2000;
            while (side().left < 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));   // vuelve deslizandose
            return [side().left >= 0, getComputedStyle(document.getElementById('oikos-menu-btn')).display]; })()`;
        await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await sleep(400);
        const landscape = await oikos(`(async () => {
            const side = () => document.getElementById('oikos-sidebar').getBoundingClientRect();
            const until = async (check) => { const end = Date.now() + 2000; while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return check(); };
            const before = currentView;
            oikosMenu(false); navigate('accounting');
            const out = { touch: matchMedia('(pointer: coarse)').matches, hidden: await until(() => side().right <= 0), btn: getComputedStyle(document.getElementById('oikos-menu-btn')).display !== 'none', date: getComputedStyle(document.getElementById('current-date')).display !== 'none',
                wide: document.querySelector('#main-app > main').getBoundingClientRect().width === window.innerWidth };
            document.getElementById('oikos-menu-btn').click();
            out.opened = await until(() => side().left >= 0) && document.body.classList.contains('oikos-menu-open');   // entra deslizandose
            out.scrolls = getComputedStyle(document.getElementById('oikos-sidebar')).overflowY === 'auto';
            document.getElementById('nav-dashboard').click();
            out.closed = !document.body.classList.contains('oikos-menu-open') && currentView === 'dashboard';
            navigate(before);
            return out;
        })()`);
        equal('con el telefono acostado (pantalla tactil) el menu tampoco se ve hasta tocar su boton, la pantalla usa todo el ancho y la fecha si cabe', [landscape.touch, landscape.hidden, landscape.btn, landscape.wide, landscape.date], [true, true, true, true, true]);
        equal('acostado: el boton abre el menu (se desplaza si no cabe a lo alto) y elegir una opcion lo cierra', [landscape.opened, landscape.scrolls, landscape.closed], [true, true, true]);
        await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: true });
        await sleep(400);
        equal('desde 1024 px de ancho (la tableta acostada) el menu se ve siempre', await oikos(FIXED), [true, 'none']);
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 600, deviceScaleFactor: 1, mobile: false });
        await sleep(400);
        equal('en una computadora con la ventana angosta (844 px, con raton) el menu sigue fijo, como antes', [await oikos(`matchMedia('(pointer: coarse)').matches`), ...(await oikos(FIXED))], [false, true, 'none']);
        await page.send('Emulation.clearDeviceMetricsOverride');
        await sleep(400);
        equal('en una pantalla ancha el menu se ve siempre y el boton no', await oikos(`[document.getElementById('oikos-sidebar').getBoundingClientRect().left >= 0, getComputedStyle(document.getElementById('oikos-menu-btn')).display]`), [true, 'none']);

        console.log('\nActualizar (OIKOS se vuelve a montar sin recargar la pagina)');
        const beforeRemount = await oikos(`[Store.getRaw('transactions').length, Store.get('residents').length]`);
        await page.evaluate(`document.getElementById('btnReload').click()`);
        await sleep(800);
        await page.waitFor(OPENED, 'OIKOS montado de nuevo', 30000);
        await page.waitFor(`(() => { try { return document.querySelector('#frameBox iframe').contentWindow.eval('typeof Store !== "undefined" && typeof currentFeePeriod === "function"'); } catch (e) { return false; } })()`, 'OIKOS listo', 30000);
        equal('conserva las mismas listas', await oikos(`[Store.getRaw('transactions').length, Store.get('residents').length]`), beforeRemount);
        // Un registro creado por el OIKOS anterior (su iframe ya no existe) se sigue pudiendo leer, anular y subir
        const feeId = `fee_u-maria_${period}`;
        await oikos(`deleteTransaction(${JSON.stringify(feeId)}, { reason: 'prueba' })`);
        await idle();
        equal('anular una cuota creada antes de actualizar funciona y llega a la nube', await (async () => { const d = (await txRef(feeId).get()).data(); return [d.deleted, d.deleted_reason, d.amount, d.period]; })(), [true, 'prueba', 500, period]);
        equal('y deshacer la devuelve, tambien en la nube', [await oikos(`(() => { History.undo(); return Store.get('transactions').some(x => x.id === ${JSON.stringify(feeId)}); })()`), await (async () => { await idle(); return (await txRef(feeId).get()).data().deleted; })()], [true, false]);

        console.log('\nVolver a abrir (usa la copia del equipo)');
        // Mismo contenido (el orden de la lista al abrir es por fecha de alta; durante la sesion, por orden de llegada)
        const SNAPSHOT = `(() => {
            // El rastro de una anulacion devuelta (restored_at y, en un registro vivo, el motivo y la fecha de la
            // anulacion) lo conserva la nube y llega al volver a abrir: no es un cambio del movimiento
            const trace = (o, k) => k === 'restored_at' || (o.deleted !== true && ['deleted', 'deleted_at', 'deleted_reason', 'deleted_by', 'deleted_by_name'].includes(k));
            // Las claves de los mapas de adentro (antes y despues de un descuento de mora, sus cuotas, alloc, breakdown) tambien
            // en orden: la nube no guarda el orden en que se escribieron
            const deep = (v) => (Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.keys(v).sort().reduce((out, k) => { out[k] = deep(v[k]); return out; }, {}) : v);
            const sorted = (o) => Object.keys(o).filter((k) => !trace(o, k)).sort().reduce((out, k) => { out[k] = deep(o[k]); return out; }, {});
            const byId = (list) => list.map(sorted).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
            const s = Store.get('settings');
            return JSON.stringify([byId(Store.getRaw('transactions')), byId(Store.get('residents')).map(r => [r.id, r.name, r.unit, r.contact, r.dpi, r.balance]), [s.fee, s.receiptCounter, s.chargeDay]]);
        })()`;
        const listBefore = await oikos(SNAPSHOT);
        equal('abre de nuevo', await openFinance(), 'ok');
        const listAfter = await oikos(SNAPSHOT);
        // Si difiere, el detalle dice el primer movimiento (o la parte) que cambio
        const firstDiff = (() => {
            if (listAfter === listBefore) return '';
            const [a, b] = [JSON.parse(listBefore), JSON.parse(listAfter)];
            const ids = new Set([...a[0], ...b[0]].map((t) => String(t.id)));
            for (const id of ids) {
                const x = JSON.stringify(a[0].find((t) => String(t.id) === id) || null);
                const y = JSON.stringify(b[0].find((t) => String(t.id) === id) || null);
                if (x !== y) return `movimiento ${id}: antes ${x} / despues ${y}`;
            }
            return JSON.stringify(a[1]) !== JSON.stringify(b[1]) ? `residentes: ${JSON.stringify(a[1])} / ${JSON.stringify(b[1])}` : `configuracion: ${JSON.stringify(a[2])} / ${JSON.stringify(b[2])}`;
        })();
        record('con los mismos movimientos (campo por campo), saldos y contador de recibos', listAfter === listBefore, firstDiff.slice(0, 900));
        equal('la cuota que se anulo y se devolvio sigue viva y trae el rastro de su anulacion', await oikos(`(() => { const t = Store.getRaw('transactions').find(x => x.id === ${JSON.stringify(feeId)}); return [Store.get('transactions').some(x => x.id === t.id), t.deleted, t.deleted_reason, typeof t.restored_at]; })()`), [true, false, 'prueba', 'string']);
        equal('y el pago que se devolvio y se volvio a anular trae su rastro desde la nube', await oikos(`(() => { const t = Store.getRaw('transactions').find(x => x.id === ${JSON.stringify(payment.id)}); return [t.deleted, t.deleted_reason, typeof t.restored_at]; })()`), [true, 'prueba', 'string']);
        copy = await page.evaluate(COPY);
        record('la copia guarda los movimientos (en bloques y cambios sueltos)', copy.enBloques + copy.sueltos >= txBefore + active && copy.info.complete === true, JSON.stringify([copy.enBloques, copy.sueltos]));

        console.log('\nSin conexion con la nube');
        await page.send('Network.setBlockedURLs', { urls: ['*127.0.0.1:8080*', '*localhost:8080*'] });
        await inside(`w.eval("navigate('accounting'); openModal('modal-expense')");
            w.document.getElementById('exp-concept-input').value = 'Reparaciones'; w.document.getElementById('exp-amount').value = '75.5';
            w.eval("handleTransactionSubmit({ preventDefault() {} }, 'expense')");`);
        const expense = await oikos(`(() => { const t = Store.get('transactions').filter(x => x.type === 'expense' && x.amount === 75.5).pop(); return t ? t.id : null; })()`);
        await sleep(1200);
        copy = await page.evaluate(COPY);
        // Tambien queda pendiente la configuracion: registrar un movimiento avanza el contador de recibos
        equal('el egreso queda anotado como pendiente en el equipo', [copy.pendientes.sort(), (await txRef(expense).get()).exists, (await page.evaluate(`localStorage.getItem('sisdel_fin_pendiente_${CONDO}')`)) === '1'], [['settings:settings', 'transactions:' + expense], false, true]);
        equal('y tambien, al instante, en el respaldo de localStorage', copy.respaldo.sort(), ['settings:settings', 'transactions:' + expense]);
        await page.send('Network.setBlockedURLs', { urls: [] });
        equal('al volver la conexion y abrir de nuevo', await openFinance(), 'ok');
        await waitFor('el egreso se sube solo', async () => (await txRef(expense).get()).exists);
        await idle();
        copy = await page.evaluate(COPY);
        equal('y deja de estar pendiente (en la copia y en el respaldo)', [copy.pendientes, copy.respaldo, await oikos(`Store.get('transactions').some(x => x.id === ${JSON.stringify(expense)})`)], [[], [], true]);

        console.log('\nCopia de la version anterior (localStorage)');
        const prefix = `oikos_multisys-${CONDO}_`;
        const stamp = new Date().toISOString();
        await page.evaluate(`(() => {
            const w = document.querySelector('#frameBox iframe').contentWindow;
            const txs = w.eval("Store.getRaw('transactions')").slice(0, 2);
            txs.push({ id: 'pago-version-anterior', date: ${JSON.stringify(stamp)}, type: 'income', amount: 123, concept: 'Abono', receiptNum: 'ZZ9001', resiId: 'u-maria', created_at: ${JSON.stringify(stamp)}, updated_at: ${JSON.stringify(stamp)} });
            localStorage.setItem(${JSON.stringify(prefix)} + 'transactions', JSON.stringify(txs));
            localStorage.setItem(${JSON.stringify(prefix)} + 'residents', JSON.stringify(w.eval("Store.getRaw('residents')")));
            localStorage.setItem('sisdel_fin_pendiente_${CONDO}', '1');
        })()`);
        equal('con una copia vieja en el equipo tambien abre', await openFinance(), 'ok');
        await waitFor('lo que la copia vieja tenia sin subir llega a la nube', async () => (await txRef('pago-version-anterior').get()).exists);
        await idle();
        copy = await page.evaluate(COPY);
        equal('y la copia vieja se borra de localStorage', copy.viejas, []);
        equal('OIKOS lo muestra', await oikos(`Store.get('transactions').some(x => x.id === 'pago-version-anterior')`), true);

        console.log('\nGarita: el marbete leido con su franja verde (al dia) o roja (en mora)');
        // El guardia del seed lee el marbete escribiendo su codigo (lo mismo que hace el lector). El estado de pago lo escribe el
        // servidor; aqui se fija para la prueba (Ana al dia, Maria morosa) y despues se devuelve como estaba
        const usersRef = condoRef.collection('usuarios');
        const statusBefore = { ana: (await usersRef.doc('u-ana').get()).get('paymentStatus'), maria: (await usersRef.doc('u-maria').get()).get('paymentStatus') };
        await usersRef.doc('u-ana').update({ paymentStatus: 'al_dia' });
        await usersRef.doc('u-maria').update({ paymentStatus: 'moroso' });
        const guard = await newPage({ stepTimeoutMs: 120000 });
        await guard.login(BASE, 'VP103');
        await guard.waitFor(`location.pathname.endsWith('/garita.html') && !!document.getElementById('formManual') && typeof SISDEL !== 'undefined'`, 'la garita', 60000);
        await sleep(1500);
        const readMarbete = async (code) => {
            await guard.evaluate(`(() => { document.getElementById('modalResult').style.display = 'none'; const old = document.getElementById('marbeteLeido'); if (old) old.remove(); document.getElementById('manualCode').value = ${JSON.stringify(code)}; document.getElementById('formManual').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); return true; })()`);
            await guard.waitFor(`document.getElementById('modalResult').style.display !== 'none' && !!document.getElementById('marbeteLeido')`, 'el marbete leido', 30000);
            return guard.evaluate(`(() => {
                const c = document.getElementById('marbeteLeido');
                const band = c.querySelector('.mbg-band');
                const plate = c.querySelector('.mbg-plate');
                const name = c.querySelector('.mbg-name');
                return {
                    cls: c.className, bg: getComputedStyle(band).backgroundColor,
                    ratio: band.getBoundingClientRect().height / parseFloat(getComputedStyle(plate).fontSize),
                    full: Math.abs(band.getBoundingClientRect().width - c.clientWidth) < 2 && band.getBoundingClientRect().top - c.getBoundingClientRect().top < 2,
                    plate: plate.textContent, status: c.querySelector('.mbg-status').textContent, name: name.textContent,
                    nameBold: Number(getComputedStyle(name).fontWeight) >= 700 && getComputedStyle(name).display === 'block'
                };
            })()`);
        };
        const gOk = await readMarbete('MARTEST1');
        record('al dia: el marbete de Ana con una franja verde a todo el ancho arriba, de alto el doble de la letra de la placa', gOk.cls.includes('mbg-ok') && gOk.bg === 'rgb(22, 163, 74)' && Math.abs(gOk.ratio - 2) < 0.05 && gOk.full && gOk.plate === 'P-987XYZ' && gOk.status === 'Al día' && gOk.name === 'Ana García' && gOk.nameBold, JSON.stringify(gOk));
        const gLate = await readMarbete('MARTEST3');
        record('en mora: el de Maria con una franja roja a todo el ancho arriba, de alto el doble de la letra de la placa', gLate.cls.includes('mbg-late') && gLate.bg === 'rgb(220, 38, 38)' && Math.abs(gLate.ratio - 2) < 0.05 && gLate.full && gLate.plate === 'P-111MOR' && gLate.status === 'En mora' && gLate.name === 'María Rodríguez', JSON.stringify(gLate));
        await guard.evaluate(`SISDEL.logout()`).catch(() => {});
        await guard.close();
        const restore = (v) => (v === undefined ? FieldValue.delete() : v);
        await usersRef.doc('u-ana').update({ paymentStatus: restore(statusBefore.ana) });
        await usersRef.doc('u-maria').update({ paymentStatus: restore(statusBefore.maria) });

        // ───────── Vehiculos del residente (pedido del usuario el 2026-11-20): pestana Vehiculos del formulario ─────────
        // Va al final a proposito: crea un residente nuevo (un vecino de SISDEL) y las pruebas de antes cuentan residentes
        console.log('\nVehiculos: pestana Vehiculos del formulario del residente');
        const vehDocs = async (userId) => (await condoRef.collection('vehiculos').where('userId', '==', userId).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
        const vehByPlate = async (norm) => (await condoRef.collection('vehiculos').where('plateNorm', '==', norm).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
        const vehWait = async () => { for (let i = 0; i < 80; i++) { if (await oikos(`!resVehBusy && !resVehLoading`)) return true; await sleep(250); } return false; };
        const vehToast = () => oikos(`document.getElementById('toast-msg').innerText`);
        const vehSet = (fields) => oikos(`(() => { const f = ${JSON.stringify(fields)}; Object.keys(f).forEach((k) => { document.getElementById('res-veh-' + k).value = f[k]; }); })()`);
        await oikos(`(() => { window.__realConfirm3 = window.confirm; window.__confirms = []; window.__confirmAnswer = true; window.confirm = (m) => { window.__confirms.push(String(m)); return window.__confirmAnswer; }; navigate('residents'); })()`);
        equal('con "Ver vehiculos" el puente existe y dice que mas puede hacer el usuario (registrar, editar y quitar)', await oikos(`(() => { const b = resVehBridge(); return b ? b.can : null; })()`), { create: true, edit: true, remove: true });
        const anaBefore = await vehDocs('u-ana');
        await oikos(`editResident('u-ana')`);
        equal('al editar un residente sale la pestana Vehiculos junto a las otras tres', await oikos(`[...document.querySelectorAll('#res-tabs [data-res-tab]')].map((b) => [b.getAttribute('data-res-tab'), b.classList.contains('hidden')])`), [['datos', false], ['owner', false], ['fee', false], ['veh', false]]);
        equal('la pestana trae los vehiculos que el vecino ya tenia en SISDEL', [await vehWait(), (await oikos(`resVehicles.map((v) => v.plate)`)).sort()], [true, anaBefore.map((v) => v.plate).sort()]);
        equal('la pestana muestra solo su contenido, con una fila por vehiculo, y Datos ya no pide placas', await oikos(`(() => { resTab('veh'); const shown = [...document.querySelectorAll('#form-resident [data-res-pane]')].filter((p) => !p.classList.contains('hidden')).map((p) => p.getAttribute('data-res-pane')); return [shown, !!document.getElementById('res-plates'), document.querySelectorAll('#res-veh-list [data-veh-row]').length]; })()`), [['veh'], false, anaBefore.length]);
        // Agregar
        await vehSet({ plate: 'p-777 vh', brand: 'Toyota', model: 'Corolla 2018', color: 'Blanco' });
        await oikos(`resVehSave()`); await vehWait();
        const added = await vehByPlate('P777VH');
        equal('Agregar guarda el vehiculo del vecino con la placa limpia, su marca, modelo, color y su marbete', [added.length, added[0] && [added[0].userId, added[0].plate, added[0].plateNorm, added[0].brand, added[0].model, added[0].color, /^MAR/.test(added[0].marbeteCode || ''), added[0].condominioId]], [1, ['u-ana', 'P777VH', 'P777VH', 'Toyota', 'Corolla 2018', 'Blanco', true, CONDO]]);
        equal('queda en la lista, el formulario se limpia y el aviso lo confirma', await oikos(`[resVehicles.some((v) => v.plateNorm === 'P777VH'), document.getElementById('res-veh-plate').value, document.getElementById('toast-msg').innerText, document.querySelectorAll('#res-veh-list [data-veh-row]').length]`), [true, '', 'Vehículo P777VH agregado', anaBefore.length + 1]);
        await vehSet({ plate: 'P-777VH' });
        await oikos(`resVehSave()`); await vehWait();
        equal('la misma placa dos veces en el vecino no se deja', [(await vehByPlate('P777VH')).length, (await vehToast()).includes('ya tiene la placa P777VH')], [1, true]);
        await oikos(`document.getElementById('toast-msg').innerText = ''`);
        await vehSet({ plate: 'ab' });
        await oikos(`resVehSave()`);
        equal('una placa de menos de 3 caracteres no se guarda', [(await vehToast()).includes('Escriba la placa'), (await vehDocs('u-ana')).length], [true, anaBefore.length + 1]);
        await oikos(`document.getElementById('toast-msg').innerText = ''`);
        equal('Enter en un campo agrega el vehiculo (aqui avisa que falta la placa) y no deja que el formulario se envie', await oikos(`(() => { const input = document.getElementById('res-veh-plate'); input.value = ''; const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); input.dispatchEvent(ev); return [ev.defaultPrevented, document.getElementById('toast-msg').innerText.includes('Escriba la placa')]; })()`), [true, true]);
        // Editar
        const addedId = added[0].id;
        await oikos(`resVehStartEdit(${JSON.stringify(addedId)})`);
        equal('Editar carga el vehiculo en el formulario, cambia el boton y muestra Cancelar', await oikos(`['plate', 'brand', 'model', 'color'].map((k) => document.getElementById('res-veh-' + k).value).concat([document.getElementById('res-veh-save-text').textContent, !document.getElementById('res-veh-cancel').classList.contains('hidden')])`), ['P777VH', 'Toyota', 'Corolla 2018', 'Blanco', 'Guardar cambios', true]);
        await vehSet({ color: 'Negro', model: '<b>Yaris</b>' });
        await oikos(`resVehSave()`); await vehWait();
        const edited = (await vehDocs('u-ana')).find((v) => v.id === addedId);
        equal('Guardar cambios actualiza color y modelo, deja el mismo marbete y anota la fecha del cambio', [edited.color, edited.model, edited.marbeteCode === added[0].marbeteCode, typeof edited.updatedAt, edited.plate, edited.plateNorm], ['Negro', '<b>Yaris</b>', true, 'string', 'P777VH', 'P777VH']);
        equal('lo escrito se muestra como texto (nunca como HTML) y el formulario vuelve a Agregar', await oikos(`[!!document.querySelector('#res-veh-list b'), document.getElementById('res-veh-list').textContent.includes('<b>Yaris</b>'), document.getElementById('res-veh-save-text').textContent]`), [false, true, 'Agregar vehículo']);
        equal('Cancelar deja de editar y limpia el formulario', await oikos(`(() => { resVehStartEdit(${JSON.stringify(addedId)}); resVehCancelEdit(); return [document.getElementById('res-veh-plate').value, resVehEditing, document.getElementById('res-veh-cancel').classList.contains('hidden')]; })()`), ['', null, true]);
        // La misma placa en otro vecino: se pregunta antes
        const anaName = await oikos(`Store.get('residents').find((r) => r.id === 'u-ana').name`);
        await oikos(`(() => { window.__confirms.length = 0; window.__confirmAnswer = false; editResident('u-maria'); resTab('veh'); })()`); await vehWait();
        await vehSet({ plate: 'P777VH' });
        await oikos(`resVehSave()`); await vehWait();
        const askedOther = await oikos(`window.__confirms.slice()`);
        equal('una placa que ya es de otro vecino pregunta antes (con su nombre) y, si se dice que no, no se registra', [askedOther.length, /P777VH/.test(askedOther[0] || ''), (askedOther[0] || '').includes(anaName), (await vehByPlate('P777VH')).length], [1, true, true, 1]);
        await oikos(`(() => { window.__confirms.length = 0; window.__confirmAnswer = true; })()`);
        await oikos(`resVehSave()`); await vehWait();
        const dupes = await vehByPlate('P777VH');
        const mariaVeh = dupes.find((v) => v.userId === 'u-maria');
        equal('si se dice que si, se registra tambien en el otro vecino', [dupes.length, !!mariaVeh], [2, true]);
        await oikos(`resVehRemove(${JSON.stringify(mariaVeh.id)})`); await vehWait();
        equal('Quitar pregunta antes y borra el vehiculo de ese vecino', [(await oikos(`window.__confirms.slice(-1)[0]`)).includes('P777VH'), (await vehByPlate('P777VH')).map((v) => v.userId)], [true, ['u-ana']]);
        // Los privilegios de la pestana
        await oikos(`(() => { editResident('u-ana'); resTab('veh'); })()`); await vehWait();
        const nVeh = anaBefore.length + 1;
        const gate = async (can) => { await page.evaluate(`(() => { window.sisdelResidentVehicles.can = ${JSON.stringify(can)}; })()`); return oikos(`(() => { resVehPaint(); return [document.getElementById('res-veh-form').classList.contains('hidden'), document.querySelectorAll('#res-veh-list [data-veh-act="edit"]').length, document.querySelectorAll('#res-veh-list [data-veh-act="del"]').length, document.querySelectorAll('#res-veh-list [data-veh-row]').length]; })()`); };
        equal('sin editar ni quitar solo se ve la lista y el formulario de agregar', await gate({ create: true, edit: false, remove: false }), [false, 0, 0, nVeh]);
        equal('sin registrar vehiculos no hay formulario, pero si editar y quitar', await gate({ create: false, edit: true, remove: true }), [true, nVeh, nVeh, nVeh]);
        await oikos(`document.getElementById('toast-msg').innerText = ''`);
        await vehSet({ plate: 'P000NO' });
        await oikos(`resVehSave()`);
        equal('sin el privilegio de registrar, guardar se rechaza aunque se fuerce desde la consola', [(await vehToast()).includes('no puede registrar'), (await vehByPlate('P000NO')).length], [true, 0]);
        await gate({ create: true, edit: true, remove: true });
        // Si no se pueden bajar los vehiculos se dice (no se muestra una lista vacia como si no hubiera) y cambiar rapido de vecino no mezcla listas
        await page.evaluate(`(() => { window.__realVehList = window.sisdelResidentVehicles.list; window.sisdelResidentVehicles.list = async () => { throw new Error('sin red'); }; })()`);
        await oikos(`editResident('u-ana')`); await vehWait();
        equal('si fallan al bajar, la pestana lo avisa', await oikos(`[resVehFailed, document.getElementById('res-veh-list').textContent.includes('No se pudieron cargar')]`), [true, true]);
        await page.evaluate(`(() => { const real = window.__realVehList; window.sisdelResidentVehicles.list = (id) => new Promise((ok) => setTimeout(() => ok(real(id)), id === 'u-ana' ? 600 : 10)); })()`);
        await oikos(`(() => { editResident('u-ana'); editResident('u-maria'); })()`);
        await sleep(1200); await vehWait();
        equal('al pasar rapido de un vecino a otro, la lista es la del ultimo (la respuesta tardia del anterior se descarta)', await oikos(`[resVehicles.every((v) => v.userId === 'u-maria'), resVehLoading, residentBeingEditedId]`), [true, false, 'u-maria']);
        await page.evaluate(`(() => { window.sisdelResidentVehicles.list = window.__realVehList; })()`);
        // Sin el puente (sin "Ver vehiculos" u OIKOS fuera de SISDEL) no hay pestana
        await page.evaluate(`(() => { window.__realVeh = window.sisdelResidentVehicles; window.sisdelResidentVehicles = null; })()`);
        equal('sin el puente de vehiculos la pestana no sale', await oikos(`(() => { editResident('u-ana'); resVehReset(); return document.getElementById('res-tab-veh').classList.contains('hidden'); })()`), true);
        await page.evaluate(`(() => { window.sisdelResidentVehicles = window.__realVeh; })()`);
        // Quitar el que se agrego a Ana: queda como estaba
        await oikos(`editResident('u-ana')`); await vehWait();
        await oikos(`resVehRemove(${JSON.stringify(addedId)})`); await vehWait();
        equal('Quitar deja a Ana como estaba', (await vehDocs('u-ana')).map((v) => v.plate).sort(), anaBefore.map((v) => v.plate).sort());
        // Un residente nuevo: los vehiculos esperan y se registran cuando el vecino existe
        await oikos(`openModal('modal-resident')`);
        equal('un residente nuevo tambien tiene la pestana, sin vehiculos y avisando que se registran al guardar', await oikos(`(() => { resTab('veh'); return [!document.getElementById('res-tab-veh').classList.contains('hidden'), resVehPending.length, document.getElementById('res-veh-note').textContent.includes('cuando se guarda el residente'), document.querySelectorAll('#res-veh-list [data-veh-row]').length]; })()`), [true, 0, true, 0]);
        await vehSet({ plate: 'p 555 nw', brand: 'Honda', model: 'Civic', color: 'Gris' });
        await oikos(`resVehSave()`); await vehWait();
        equal('agregar en un residente nuevo lo deja en la lista (y cuenta como cambio sin guardar) sin escribir nada en SISDEL todavia', [await oikos(`[resVehPending.map((v) => v.plate), resIsDirty()]`), (await vehByPlate('P555NW')).length], [[['P555NW'], true], 0]);
        await oikos(`(() => { const set = (i, v) => { document.getElementById(i).value = v; }; set('res-name', 'Vecino Vehiculos'); set('res-unit', 'VEH-1'); document.getElementById('res-type-lote').click(); handleResidentSubmit({ preventDefault() {} }); })()`);
        equal('el residente se guarda', await idle(), 'ok');
        const newVecino = await waitFor('el residente nuevo queda registrado como vecino de SISDEL', async () => { const s = await condoRef.collection('usuarios').where('name', '==', 'Vecino Vehiculos').get(); return s.empty ? null : s.docs[0].id; }, 40000);
        const newVeh = newVecino ? await waitFor('y sus vehiculos se registran', async () => { const d = await vehDocs(newVecino); return d.length ? d : null; }, 30000) : null;
        equal('con placa, marca, modelo, color y marbete', newVeh && [newVeh.length, newVeh[0].plate, newVeh[0].brand, newVeh[0].model, newVeh[0].color, /^MAR/.test(newVeh[0].marbeteCode || '')], [1, 'P555NW', 'Honda', 'Civic', 'Gris', true]);
        await oikos(`(() => { window.confirm = window.__realConfirm3; })()`);

        console.log('\nCargo Especial e Ingreso: el concepto "Pago de marbetes"');
        {
            const mb = await oikos(`(() => {
                const real = { alert: window.alert, confirm: window.confirm }; window.alert = () => {}; window.confirm = () => true;
                try {
                    navigate('accounting'); openModal('modal-bulk-charge');
                    const opts = [...document.getElementById('bulk-concept-type').options].map((o) => o.value);
                    document.getElementById('bulk-concept-type').value = 'Pago de marbetes'; handleBulkConceptChange();
                    setBulkTarget('one'); document.getElementById('bulk-resident').value = 'u-ana';
                    document.getElementById('bulk-amount').value = '75';
                    const before = Store.get('transactions').length;
                    applyBulkCharge();
                    const tx = Store.get('transactions').filter((t) => t.resiId === 'u-ana' && t.type === 'charge').sort((a, b) => String(a.date).localeCompare(String(b.date))).pop();
                    const saved = (Store.get('settings').customIncomeConcepts || []).filter((c) => /marbete/i.test(c)).length;
                    openModal('modal-income');
                    const incOpts = [...document.getElementById('inc-concept-type').options].map((o) => o.value);
                    closeModal('modal-income');
                    return { opts, concept: tx && tx.concept, kind: tx && tx.kind, amount: tx && tx.amount, added: Store.get('transactions').length - before, saved, incOpts };
                } finally { window.alert = real.alert; window.confirm = real.confirm; }
            })()`);
            equal('el Cargo Especial ofrece "Pago de marbetes" despues de la cuota del mes (y Personalizar al final)', [mb.opts[1], mb.opts[2], mb.opts[mb.opts.length - 1], mb.opts.filter((o) => o === 'Pago de marbetes').length], ['fee', 'Pago de marbetes', 'custom', 1]);
            equal('elegido, queda como cargo especial con ese concepto y no se guarda otra vez en la lista de conceptos', [mb.added, mb.concept, mb.kind, mb.amount, mb.saved], [1, 'Pago de marbetes', 'extra', 75, 0]);
            record('el Ingreso tambien lo ofrece (para registrar el pago con el mismo concepto)', mb.incOpts.includes('Pago de marbetes') && mb.incOpts[mb.incOpts.length - 1] === 'custom', JSON.stringify(mb.incOpts));
            await idle();
        }

        console.log('\nIngreso: meses pendientes (cada mes se marca solo; el pago va a lo marcado aunque deba algo mas antiguo)');
        {
            // La regla de mora solo en la pantalla y tres cuotas viejas de Maria, de verdad (van a la nube)
            await oikos(`(() => {
                window.__mp = { alert: window.alert, confirm: window.confirm, get: Store.get };
                window.alert = () => {}; window.confirm = () => true;
                Store.get = (k) => (k === 'settings' ? Object.assign({}, window.__mp.get(k), { moraRules: [{ from: '2000-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] }) : window.__mp.get(k));
                const now = new Date();
                const pk = (back) => { const d = new Date(now.getFullYear(), now.getMonth() - back, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
                const txs = Store.get('transactions');
                // Si Maria tiene saldo a favor, un cargo de prueba lo consume: asi las tres cuotas quedan completas por pagar
                const credit = SisdelMora.stateOf('u-maria', txs.filter((t) => t.resiId === 'u-maria'), Store.get('settings'), localDayKey(new Date())).credit;
                if (credit > 0) txs.push({ id: 'mp-ajuste', date: pk(5) + '-01T18:00:00.000Z', type: 'charge', kind: 'extra', amount: credit, manual: true, concept: 'Ajuste de prueba', resiId: 'u-maria' });
                [4, 3, 2].forEach((back) => txs.push({ id: 'mp-' + pk(back), date: pk(back) + '-01T18:00:00.000Z', type: 'charge', kind: 'fee', period: pk(back), amount: 380, breakdown: { maintenance: 300, water: 80 }, manual: true, concept: 'Cuota de prueba', resiId: 'u-maria' }));
                Store.set('transactions', txs);
                window.__mp.ids = [4, 3, 2].map((back) => 'mp-' + pk(back));
            })()`);
            equal('las cuotas de prueba se guardan', await idle(), 'ok');
            const mp = await oikos(`(() => {
                navigate('accounting'); openModal('modal-income'); pickResident('inc-resident', 'u-maria');
                const ids = window.__mp.ids;
                const amt = () => Math.round((parseFloat(document.getElementById('inc-amount').value) || 0) * 100);
                const snap = () => ({
                    shown: !document.getElementById('inc-months').classList.contains('hidden'), chips: document.querySelectorAll('.inc-month').length,
                    on: document.querySelectorAll('.inc-month[aria-pressed=true]').length, amount: document.getElementById('inc-amount').value,
                    type: document.getElementById('inc-concept-type').value, concept: document.getElementById('inc-concept-custom').value,
                    months: incMonths.months.slice(), to: (incPayDirect(amt()) || {}).allocTo || null, alloc: (incPayDirect(amt()) || {}).alloc || null,
                    note: document.getElementById('inc-months-note').textContent.replace(/\\s+/g, ' ').trim(), choice: document.getElementById('inc-apply-choice').textContent
                });
                const out = { start: snap(), order: incMonths.items.map((x) => x.id), tag: document.getElementById('inc-concept-custom').tagName };
                const st0 = SisdelMora.stateOf('u-maria', Store.get('transactions').filter((t) => t.resiId === 'u-maria'), Store.get('settings'), localDayKey(new Date()));
                out.before = ids.map((id) => { const i = st0.items.find((x) => x.id === id) || {}; return [i.capital, i.mora]; });
                // La segunda cuota de prueba SOLA (la primera, mas antigua, sigue sin marcar)
                const chip = incMonths.chips.find((c) => c.ids && c.ids.length === 1 && c.ids[0] === ids[1]);
                out.upTo = chip ? chip.upTo : null;
                incMonthPick(out.upTo);
                out.picked = snap();
                out.chipTexts = [...document.querySelectorAll('.inc-month')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
                out.sel = (() => { const s = SisdelPago.select(incMonths.items, 0, { months: [ids[1]] }); return { amount: s.amount, mora: s.mora, periods: s.periods }; })();
                // Sin la mora: solo la cuota, igual dirigida a ese mes
                document.getElementById('inc-months-mora').checked = false; incMonthsMora();
                out.noMora = snap();
                document.getElementById('inc-months-mora').checked = true; incMonthsMora();
                out.back = snap();
                // Otro monto: lo marcado se queda (es un abono a ese mes) y la descripcion lo dice
                document.getElementById('inc-amount').value = '50'; renderIncomeBalance();
                out.typed = snap();
                // Tocar la marcada la quita: el monto escrito se queda y la descripcion que se lleno sola se quita
                incMonthPick(out.upTo);
                out.untoggled = snap();
                document.getElementById('inc-amount').value = ''; renderIncomeBalance();
                incMonthPick(out.upTo); incMonthsClear();
                out.cleared = snap();
                return out;
            })()`);
            record('con residente elegido salen sus meses pendientes, sin nada marcado y con el aviso de como se usan', mp.start.shown && mp.start.chips >= 3 && mp.start.on === 0 && mp.start.amount === '' && /Toque los meses que paga \(uno o varios\)/.test(mp.start.note), JSON.stringify(mp.start));
            record('las tres cuotas de prueba salen en orden, de la mas antigua a la mas nueva', mp.order.filter((x) => /^mp-\d/.test(x)).length === 3 && mp.order.filter((x) => /^mp-\d/.test(x)).join() === [...mp.order.filter((x) => /^mp-\d/.test(x))].sort().join(), JSON.stringify(mp.order));
            record('marcar un mes marca SOLO ese (no los anteriores) y pone su monto (cuota y su mora)', mp.picked.on === 1 && JSON.stringify(mp.picked.months) === JSON.stringify([mp.order.filter((x) => /^mp-\d/.test(x))[1]]) && mp.picked.amount === mp.sel.amount.toFixed(2) && mp.sel.mora > 0, JSON.stringify([mp.picked, mp.sel]));
            record('llena la descripcion con ese mes y la mora, en el campo de dos renglones', mp.tag === 'TEXTAREA' && mp.picked.type === 'custom' && /^Pago de cuota de mantenimiento y servicio de agua correspondiente a .+ de \d{4} y mora$/.test(mp.picked.concept) && mp.chipTexts.some((x) => /Q[\d,.]+ \+ mora Q[\d,.]+ = Q[\d,.]+$/.test(x)), mp.picked.concept);
            record('el pago queda dirigido a ese mes (allocTo), aunque deba uno mas antiguo, y no hay nada que elegir', JSON.stringify(mp.picked.to) === JSON.stringify(mp.picked.months) && mp.picked.alloc && mp.picked.alloc.mora > 0 && mp.picked.choice === '' && /^Marcado: 1 cuota/.test(mp.picked.note), JSON.stringify(mp.picked));
            record('sin "Con su mora" el monto es solo la cuota, la descripcion no nombra la mora y sigue dirigido a ese mes', Number(mp.noMora.amount) === Math.round((mp.sel.amount - mp.sel.mora) * 100) / 100 && !/mora/.test(mp.noMora.concept) && JSON.stringify(mp.noMora.to) === JSON.stringify(mp.picked.months) && !(mp.noMora.alloc && mp.noMora.alloc.mora) && mp.back.amount === mp.picked.amount, JSON.stringify([mp.noMora, mp.back]));
            record('escribir otro monto deja lo marcado: es un abono a ese mes y la descripcion dice "Abono a"', JSON.stringify(mp.typed.months) === JSON.stringify(mp.picked.months) && mp.typed.amount === '50' && /^Abono a cuota de mantenimiento/.test(mp.typed.concept) && JSON.stringify(mp.typed.to) === JSON.stringify(mp.picked.months) && /no alcanza para todo lo marcado/.test(mp.typed.note), JSON.stringify(mp.typed));
            record('quitar la marca deja el monto escrito y quita la descripcion que se lleno sola; "Quitar marcas" limpia todo', mp.untoggled.on === 0 && mp.untoggled.amount === '50' && mp.untoggled.concept === '' && mp.cleared.on === 0 && mp.cleared.amount === '' && mp.cleared.concept === '', JSON.stringify([mp.untoggled, mp.cleared]));
            // El pago de verdad: solo la segunda cuota de prueba; el motor la paga aunque la primera sea mas antigua
            await oikos(`(async () => {
                incMonthPick(${mp.upTo});
                document.getElementById('inc-receipt-num').value = '99118822'; checkIncomeDoc();
                handleTransactionSubmit({ preventDefault() {} }, 'income');
                for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
            })()`);
            const paid = await oikos(`(() => {
                const txs = Store.get('transactions');
                const tx = txs.find((t) => t.type === 'income' && t.docNum === '99118822');
                const st = SisdelMora.stateOf('u-maria', txs.filter((t) => t.resiId === 'u-maria'), Store.get('settings'), localDayKey(new Date()));
                const of = (id) => { const i = st.items.find((x) => x.id === id) || {}; return [i.capital, i.mora]; };
                const out = { tx: tx && { amount: tx.amount, concept: tx.concept, alloc: tx.alloc, allocTo: tx.allocTo }, items: window.__mp.ids.map(of) };
                try { closeModal('modal-voucher-options'); } catch (e) { /* sin comprobante abierto */ }
                Store.get = window.__mp.get; window.alert = window.__mp.alert; window.confirm = window.__mp.confirm;
                return out;
            })()`);
            record('el pago se guarda con la descripcion, el reparto y a que mes va (allocTo)', !!paid.tx && paid.tx.amount === mp.sel.amount && paid.tx.concept === mp.picked.concept && JSON.stringify(paid.tx.allocTo) === JSON.stringify(mp.picked.months) && Math.round(Object.values(paid.tx.alloc || {}).reduce((a, v) => a + v, 0) * 100) === Math.round(mp.sel.amount * 100), JSON.stringify(paid.tx));
            record('la cuota marcada queda pagada con su mora; la mas antigua y la mas nueva quedan como estaban', JSON.stringify(paid.items[1]) === '[0,0]' && JSON.stringify(paid.items[0]) === JSON.stringify(mp.before[0]) && JSON.stringify(paid.items[2]) === JSON.stringify(mp.before[2]) && mp.before[2][0] === 380, JSON.stringify([mp.before, paid.items]));
            equal('el pago sube a la nube', await idle(), 'ok');
        }

        console.log('\nIngreso: el concepto dice un mes y el pago iria a otro (casa 25 de Delco II): no se registra hasta elegir');
        {
            // Sin regla de mora (como Delco II): Ana debe dos cuotas de prueba; un pago "Cuota de <la nueva>" iria a la vieja
            await oikos(`(() => {
                window.__md = { alert: window.alert, confirm: window.confirm, alerts: [] };
                window.alert = (m) => { window.__md.alerts.push(String(m)); }; window.confirm = () => true;
                const now = new Date();
                const pk = (back) => { const d = new Date(now.getFullYear(), now.getMonth() - back, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
                const txs = Store.get('transactions');
                [8, 7].forEach((back) => txs.push({ id: 'md-' + pk(back), date: pk(back) + '-01T18:00:00.000Z', type: 'charge', kind: 'fee', period: pk(back), amount: 350, manual: true, concept: 'Cuota de prueba', resiId: 'u-ana' }));
                // Las dos cuotas mas antiguas que debe quedan pendientes; todo lo demas se paga con un pago dirigido (allocTo)
                const today = localDayKey(new Date());
                const own = txs.filter((t) => t.resiId === 'u-ana');
                const items = SisdelPago.pendingItems(SisdelMora.stateOf('u-ana', own, Store.get('settings'), today), own, SisdelMora);
                const fees = items.filter((x) => x.kind === 'fee' && x.period && x.capital > 0);
                const keep = fees.slice(0, 2).map((x) => x.id);
                const rest = items.filter((x) => !keep.includes(x.id));
                const restCents = rest.reduce((a, x) => a + x.capital + x.mora, 0);
                if (restCents > 0) {
                    const d = SisdelPago.direct(items, rest.map((x) => x.id), restCents, {});
                    txs.push({ id: 'md-saldo', date: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).toISOString(), created_at: new Date().toISOString(), type: 'income', amount: restCents / 100, alloc: d.alloc, allocTo: d.allocTo, concept: 'Pago de prueba', resiId: 'u-ana', docNum: 'MD-SALDO' });
                }
                Store.set('transactions', txs);
                window.__md.ids = keep;
                window.__md.newer = SisdelRecibo.monthsLabel([fees[1].period]);
                const st = SisdelMora.stateOf('u-ana', Store.get('transactions').filter((t) => t.resiId === 'u-ana'), Store.get('settings'), today);
                window.__md.before = keep.map((id) => Math.round(((st.items.find((x) => x.id === id) || {}).capital || 0) * 100));
            })()`);
            equal('las cuotas de prueba se guardan', await idle(), 'ok');
            const md = await oikos(`(async () => {
                navigate('accounting'); openModal('modal-income'); pickResident('inc-resident', 'u-ana');
                document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange();
                document.getElementById('inc-concept-custom').value = 'Cuota de ' + window.__md.newer;
                document.getElementById('inc-amount').value = (window.__md.before[1] / 100).toFixed(2); renderIncomeBalance();
                const box = document.getElementById('inc-apply-choice');
                const out = { choice: box.classList.contains('hidden') ? '' : box.textContent.replace(/\\s+/g, ' ').trim(), named: !!document.getElementById('inc-apply-named'), oldest: !!document.getElementById('inc-apply-oldest') };
                // Registrar sin elegir: no se registra
                const before = Store.get('transactions').length;
                document.getElementById('inc-receipt-num').value = '99118844'; checkIncomeDoc();
                handleTransactionSubmit({ preventDefault() {} }, 'income');
                for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
                out.blocked = Store.get('transactions').length === before;
                out.alert = window.__md.alerts.slice(-1)[0] || '';
                // "Aplicar a <el mes nuevo>": se marca ese mes y el recuadro se va; el concepto sigue siendo el que se escribio
                document.getElementById('inc-apply-named').click();
                out.after = { months: incMonths.months.slice(), choice: document.getElementById('inc-apply-choice').classList.contains('hidden'), concept: document.getElementById('inc-concept-custom').value, amount: document.getElementById('inc-amount').value, applied: document.getElementById('inc-bal-applied').textContent };
                handleTransactionSubmit({ preventDefault() {} }, 'income');
                for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
                const txs = Store.get('transactions');
                const tx = txs.find((t) => t.type === 'income' && t.docNum === '99118844');
                const st = SisdelMora.stateOf('u-ana', txs.filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date()));
                out.tx = tx && { id: tx.id, concept: tx.concept, alloc: tx.alloc, allocTo: tx.allocTo };
                out.items = window.__md.ids.map((id) => Math.round(((st.items.find((x) => x.id === id) || {}).capital || 0) * 100));
                out.before = window.__md.before.slice();
                try { closeModal('modal-voucher-options'); } catch (e) { /* sin comprobante */ }
                return out;
            })()`);
            record('un pago personalizado sin marcar: el recuadro ambar pide marcar a que se aplica y ofrece lo que nombra el concepto', /^Pago personalizado: marque arriba, en Meses pendientes, a qué se aplica este pago/.test(md.choice) && md.named && !md.oldest, JSON.stringify(md));
            record('sin marcar, Registrar no guarda nada y lo explica', md.blocked && /Este pago todavía no se registró: es un pago personalizado y no se marcó a qué se aplica/.test(md.alert), md.alert);
            record('"Aplicar a <el mes>" marca ese mes, quita el recuadro y deja el concepto escrito', md.after.months.length === 1 && md.after.choice && md.after.concept.startsWith('Cuota de ') && Math.round(Number(md.after.amount) * 100) === md.before[1], JSON.stringify(md.after));
            record('el pago se guarda dirigido a ese mes y la cuota mas antigua sigue debiendose', !!md.tx && JSON.stringify(md.tx.allocTo) === JSON.stringify(md.after.months) && md.items[0] === md.before[0] && md.items[0] > 0 && md.items[1] === 0, JSON.stringify([md.tx, md.before, md.items]));
            equal('el pago sube a la nube', await idle(), 'ok');
            // Corregir a que se aplico (privilegio de gerente): el pago de la cuota nueva pasa a la vieja, con motivo y rastro
            const fx = await oikos(`(async () => {
                const id = ${JSON.stringify(md.tx ? md.tx.id : '')};
                openTxDetail(id);
                const btn = document.querySelector('#tx-detail-footer .tx-apply-fix');
                const out = { button: !!btn };
                if (btn) btn.click();
                out.open = !document.getElementById('modal-apply-fix').classList.contains('hidden-section');
                out.now = document.getElementById('afx-head').textContent.replace(/\\s+/g, ' ');
                out.marked = afx.marked.slice();
                // Marcar la vieja y quitar la nueva
                const idx = (pid) => afx.chips.findIndex((c) => c.ids && c.ids.length === 1 && c.ids[0] === pid);
                // Solo abril: lo que sobra se cruzaria a mayo y no deja guardar; con abril y mayo marcados, si
                afxPick(idx(window.__md.ids[1])); afxPick(idx(window.__md.ids[0]));
                document.getElementById('afx-reason').value = 'Prueba: era la cuota anterior'; paintApplyFix();
                out.crossOnly = { save: document.getElementById('afx-save').disabled, preview: document.getElementById('afx-preview').textContent, cross: afx.cross };
                document.getElementById('afx-reason').value = '';
                afxPick(idx(window.__md.ids[1]));
                out.saveOff = document.getElementById('afx-save').disabled;
                document.getElementById('afx-reason').value = 'Prueba: era la cuota anterior'; paintApplyFix();
                out.preview = document.getElementById('afx-preview').textContent;
                out.saveOn = !document.getElementById('afx-save').disabled;
                afxConfirm();
                const txs = Store.get('transactions');
                const tx = txs.find((t) => String(t.id) === id);
                const st = SisdelMora.stateOf('u-ana', txs.filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date()));
                out.tx = tx && { allocTo: tx.allocTo, fix: (tx.allocFix || []).map((f) => [f.byName, f.reason, f.before && f.before.allocTo]) };
                out.items = window.__md.ids.map((pid) => Math.round(((st.items.find((x) => x.id === pid) || {}).capital || 0) * 100));
                openTxDetail(id);
                out.detail = (document.querySelector('.tx-alloc-fix') || {}).textContent || '';
                closeModal('modal-tx-detail');
                window.alert = window.__md.alert; window.confirm = window.__md.confirm;
                return out;
            })()`);
            record('el detalle del pago trae "Corregir a que se aplico" y abre la ventana con lo que hoy cubre y lo marcado', fx.button && fx.open && /Hoy está aplicado a: Cuota de mantenimiento/.test(fx.now) && fx.marked.length === 1, JSON.stringify(fx));
            record('marcar solo abril, si lo que sobra iria a mayo, no deja guardar y lo dice', fx.crossOnly.cross === 0 || (fx.crossOnly.save && / SOBRAN Q[\d.,]+ que se aplicarían a otra cosa/.test(fx.crossOnly.preview)), JSON.stringify(fx.crossOnly));
            record('sin motivo no se guarda; con motivo se ve como quedaria', fx.saveOff && fx.saveOn && /^Con la corrección se aplicará a: .+/.test(fx.preview) && !/SOBRAN/.test(fx.preview), JSON.stringify(fx));
            record('al guardar: el pago va a la cuota vieja, la nueva vuelve a deberse y queda el rastro con el motivo', !!fx.tx && fx.tx.allocTo.length === 2 && fx.tx.allocTo[0] !== (md.tx && md.tx.allocTo && md.tx.allocTo[0]) && fx.items[0] === Math.max(0, md.before[0] - md.before[1]) && fx.items[1] > 0 && fx.items[1] < md.before[1] && fx.tx.fix.length === 1 && fx.tx.fix[0][1] === 'Prueba: era la cuota anterior' && /Aplicación corregida el .+: Prueba: era la cuota anterior/.test(fx.detail), JSON.stringify(fx));
            equal('la correccion sube a la nube', await idle(), 'ok');
            const cloudFix = md.tx ? await waitFor('la correccion esta en la nube', async () => { const d = await txRef(md.tx.id).get(); return d.exists && Array.isArray(d.data().allocFix) ? d.data() : null; }, 20000) : null;
            record('en la nube: el reparto se reemplazo entero (sin mezclar con el anterior) y el rastro dice quien', !!cloudFix && JSON.stringify(cloudFix.allocTo) === JSON.stringify(fx.tx && fx.tx.allocTo) && Math.round(Object.values(cloudFix.alloc || {}).reduce((a, v) => a + v, 0) * 100) === md.before[1] && cloudFix.allocFix.length === 1 && typeof cloudFix.allocFix[0].by === 'string' && cloudFix.allocFix[0].by.length > 0, JSON.stringify(cloudFix && { alloc: cloudFix.alloc, allocTo: cloudFix.allocTo }));
            // El aviso del tablero: un pago "viejo" (registrado sin dirigir) cuyo concepto dice un mes que no cubrio
            const al = await oikos(`(async () => {
                window.alert = () => {}; window.confirm = () => true;
                const txs = Store.get('transactions');
                const now = new Date();
                const old = new Date(now.getFullYear(), now.getMonth() - 10, 1);
                const oldPeriod = old.getFullYear() + '-' + String(old.getMonth() + 1).padStart(2, '0');
                txs.push({ id: 'md-cuota-vieja', date: oldPeriod + '-01T18:00:00.000Z', type: 'charge', kind: 'fee', period: oldPeriod, amount: 100, manual: true, concept: 'Cuota de prueba', resiId: 'u-ana' });
                const fees = SisdelPago.pendingItems(SisdelMora.stateOf('u-ana', txs.filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(now)), txs.filter((t) => t.resiId === 'u-ana'), SisdelMora).filter((x) => x.kind === 'fee' && x.period && x.capital > 0);
                const out = { fees: fees.length };
                if (fees.length < 2) return out;
                const id = 'md-viejo-' + Date.now();
                txs.push({ id, date: new Date(now.getTime() - 3600000).toISOString(), created_at: new Date().toISOString(), type: 'income', amount: fees[0].capital / 100, concept: 'Cuota de ' + SisdelRecibo.monthsLabel([fees[1].period]), resiId: 'u-ana', docNum: 'MD-VIEJO', receiptNum: 'MV0001' });
                Store.set('transactions', txs);
                navigate('dashboard'); renderDashboard();
                const box = document.getElementById('dash-aplicados');
                out.shown = !box.classList.contains('hidden');
                out.title = document.getElementById('dash-aplicados-title').textContent;
                openAppliedAudit();
                out.rows = [...document.querySelectorAll('#apl-rows tr')].map((tr) => tr.textContent.replace(/\\s+/g, ' ').trim()).filter((t) => t.includes('MV0001'));
                out.fix = !!document.querySelector('#apl-rows button.apl-fix[data-id="' + id + '"]');
                closeModal('modal-aplicados');
                deleteTransaction(id, { reason: 'Prueba del aviso', quiet: true });
                renderDashboard();
                out.after = appliedAuditNow().some((x) => x.id === id);
                window.alert = window.__md.alert; window.confirm = window.__md.confirm;
                return out;
            })()`);
            record('el tablero avisa de un pago aplicado a otra cosa que su concepto y la lista lo trae con Corregir; anulado, deja de salir', al.fees >= 2 && al.shown && /se aplic(ó|aron) a otra cosa que la que dice su concepto/.test(al.title) && al.rows.length === 1 && al.fix && !al.after, JSON.stringify(al));
            equal('el pago de prueba y su anulacion suben a la nube', await idle(), 'ok');

            // SISDEL (2026-12-13): "Corregir todos con la regla" (marbete al marbete; lo demas a las cuotas mas antiguas). Un "Pago de
            // marbetes" sin dirigir que cayo en la cuota mas antigua (como los de Delco II) se corrige con el boton, con el rastro
            const ra = await oikos(`(async () => {
                window.__ra = { alert: window.alert, confirm: window.confirm, asked: [] };
                window.alert = () => {}; window.confirm = (m) => { window.__ra.asked.push(String(m)); return true; };
                const txs = Store.get('transactions');
                const now = Date.now();
                const marb = 'ra-marb-' + now, pid = 'ra-pago-' + now;
                txs.push({ id: marb, date: new Date(now - 7200000).toISOString(), created_at: new Date(now - 7200000).toISOString(), type: 'charge', kind: 'extra', amount: 20, manual: true, concept: 'Pago de marbetes', resiId: 'u-ana' });
                txs.push({ id: pid, date: new Date(now - 3600000).toISOString(), created_at: new Date(now - 3600000).toISOString(), type: 'income', amount: 20, concept: 'Pago de marbetes', resiId: 'u-ana', docNum: 'RA-' + now, receiptNum: 'RA0001' });
                Store.set('transactions', txs);
                navigate('dashboard'); renderDashboard();
                const out = { marb, pid, flagged: appliedAuditNow().some((x) => x.id === pid) };
                openAppliedAudit();
                const rule = document.getElementById('apl-rule');
                out.ruleShown = !rule.classList.contains('hidden');
                out.counts = document.getElementById('apl-rule-counts').textContent;
                out.label = document.getElementById('apl-fix-all-label').textContent;
                const tr = [...document.querySelectorAll('#apl-rows tr')].find((r) => r.textContent.includes('RA0001'));
                out.row = tr ? tr.textContent.replace(/\\s+/g, ' ').trim() : '';
                out.before = Object.fromEntries(SisdelMora.stateOf('u-ana', Store.get('transactions').filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date())).items.map((x) => [x.id, x.capital]));
                aplFixAll();
                const t = Store.get('transactions').find((x) => x.id === pid);
                out.tx = t && { alloc: t.alloc, allocTo: t.allocTo, fix: (t.allocFix || []).map((f) => ({ by: f.by, byName: f.byName, reason: f.reason, before: f.before })) };
                out.kinds = t && (t.allocTo || []).map((id) => { const c = Store.get('transactions').find((x) => x.id === id) || {}; return [c.kind, c.concept]; });
                out.after = Object.fromEntries(SisdelMora.stateOf('u-ana', Store.get('transactions').filter((x) => x.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date())).items.map((x) => [x.id, x.capital]));
                out.stillFlagged = appliedAuditNow().some((x) => x.id === pid);
                out.rowAfter = [...document.querySelectorAll('#apl-rows tr')].some((r) => r.textContent.includes('RA0001'));
                out.asked = window.__ra.asked.slice();
                out.who = (window.parent.sisdelWho || {}).id || '';
                closeModal('modal-aplicados');
                window.alert = window.__ra.alert; window.confirm = window.__ra.confirm;
                return out;
            })()`);
            record('"Corregir todos con la regla": el pago de marbetes que cayo en una cuota sale con lo que haria la regla y el boton', ra.flagged && ra.ruleShown && /se aplica al marbete/.test(ra.counts) && /con la regla/.test(ra.label) && /Con la regla: Pago de marbetes Q20\.00/.test(ra.row), JSON.stringify(ra));
            record('antes de corregir pregunta cuantos van al marbete y que el monto y el comprobante no cambian', ra.asked.length === 1 && /«Pago de marbetes» se aplica/.test(ra.asked[0]) && /El monto, la fecha y el comprobante no cambian/.test(ra.asked[0]), JSON.stringify(ra.asked));
            record('al corregir: el pago va a un marbete, con el rastro de quien lo hizo y como estaba, y deja de salir en el aviso', !!ra.tx && ra.tx.alloc && ra.tx.alloc.extra === 20 && ra.kinds.length >= 1 && ra.kinds.every(([k, c]) => k === 'extra' && c === 'Pago de marbetes') && ra.tx.fix.length === 1 && ra.tx.fix[0].by === ra.who && ra.who.length > 0 && /Se aplica al pago de marbetes/.test(ra.tx.fix[0].reason) && /Estaba aplicado a: /.test(ra.tx.fix[0].reason) && !ra.stillFlagged && !ra.rowAfter, JSON.stringify(ra));
            record('lo que debe Ana en total no cambia: solo pasa de la cuota al marbete', Math.round(Object.values(ra.before).reduce((a, v) => a + v, 0)) === Math.round(Object.values(ra.after).reduce((a, v) => a + v, 0)) && ra.kinds.some(([k]) => k === 'extra'), JSON.stringify([ra.before, ra.after]));
            equal('la correccion de todos sube a la nube', await idle(), 'ok');
            const raCloud = await waitFor('la correccion de todos esta en la nube', async () => { const d = await txRef(ra.pid).get(); return d.exists && Array.isArray(d.data().allocFix) ? d.data() : null; }, 20000);
            record('en la nube: el reparto dirigido al marbete y una entrada de allocFix con quien', !!raCloud && raCloud.alloc && raCloud.alloc.extra === 20 && raCloud.allocFix.length === 1 && raCloud.allocFix[0].by === ra.who, JSON.stringify(raCloud && { alloc: raCloud.alloc, allocTo: raCloud.allocTo, fix: raCloud.allocFix }));
            // Se anulan el pago y el cargo de prueba (lo que sigue arma su propio saldo)
            await oikos(`(() => { window.__rb = window.confirm; window.confirm = () => true; deleteTransaction(${JSON.stringify(ra.pid)}, { reason: 'Prueba de Corregir todos', quiet: true }); deleteTransaction(${JSON.stringify(ra.marb)}, { reason: 'Prueba de Corregir todos', quiet: true }); window.confirm = window.__rb; })()`);
            equal('las anulaciones de prueba suben a la nube', await idle(), 'ok');
        }

        console.log('\nIngreso: un cargo (marbete) se marca solo y el pago se aplica a ese cargo, no a la cuota mas antigua');
        {
            // Pedido del 2026-12-09 (Delco II): "se selecciono pago de marbete pero lo desconto de la cuota del mes". Ana queda sin
            // deuda ni saldo a favor y despues se le cargan la cuota del mes, una multa y un marbete (de prueba, van a la nube)
            await oikos(`(() => {
                window.__cg = { alert: window.alert, confirm: window.confirm }; window.alert = () => {}; window.confirm = () => true;
                const now = new Date();
                const pk = (back) => { const d = new Date(now.getFullYear(), now.getMonth() - back, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
                const txs = Store.get('transactions');
                const st = SisdelMora.stateOf('u-ana', txs.filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date()));
                if (st.credit > 0) txs.push({ id: 'cg-ajuste', date: pk(6) + '-01T18:00:00.000Z', type: 'charge', kind: 'extra', amount: st.credit, manual: true, concept: 'Ajuste de prueba', resiId: 'u-ana' });
                const owed = Math.round((st.capital + st.mora) * 100) / 100;
                const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0).toISOString();
                if (owed > 0) txs.push({ id: 'cg-saldo', date: yesterday, type: 'income', amount: owed, concept: 'Pago de prueba', resiId: 'u-ana', docNum: 'CG-SALDO' });
                const iso = new Date().toISOString();
                txs.push({ id: 'cg-fee', date: pk(0) + '-01T18:00:00.000Z', type: 'charge', kind: 'fee', period: pk(0), amount: 350, manual: true, concept: 'Cuota de prueba', resiId: 'u-ana' });
                txs.push({ id: 'cg-multa', date: iso, type: 'charge', kind: 'extra', amount: 40, manual: true, concept: 'Multa de prueba', resiId: 'u-ana' });
                txs.push({ id: 'cg-marb', date: iso, type: 'charge', kind: 'extra', amount: 61, manual: true, concept: 'Pago de marbetes', resiId: 'u-ana' });
                Store.set('transactions', txs);
            })()`);
            equal('los cargos de prueba se guardan', await idle(), 'ok');
            const cg = await oikos(`(() => {
                navigate('accounting'); openModal('modal-income'); pickResident('inc-resident', 'u-ana');
                const snap = () => ({
                    amount: document.getElementById('inc-amount').value, type: document.getElementById('inc-concept-type').value,
                    picked: incMonths.picked.slice(), count: incMonths.months.length, to: (incPayDirect(Math.round((parseFloat(document.getElementById('inc-amount').value) || 0) * 100)) || {}).allocTo || null, alloc: incAllocValues(),
                    note: document.getElementById('inc-months-note').textContent.replace(/\s+/g, ' ').trim(),
                    applied: document.getElementById('inc-bal-applied').textContent, warn: document.getElementById('inc-apply-choice').textContent.replace(/\\s+/g, ' ').trim()
                });
                const out = {
                    cargoChips: [...document.querySelectorAll('.inc-month.inc-cargo')].map((el) => el.dataset.pick),
                    label: /Cargos · se marcan uno por uno/.test(document.getElementById('inc-months-list').textContent),
                    noteStart: document.getElementById('inc-months-note').textContent
                };
                // Elegir el concepto "Pago de marbetes" marca el marbete que debe (el mas antiguo con ese concepto)
                document.getElementById('inc-concept-type').value = 'Pago de marbetes'; handleIncomeConceptChange();
                out.auto = snap();
                const first = incMonths.items.find((x) => x.id === out.auto.picked[0]) || {};
                out.autoItem = { concept: first.concept, capital: first.capital, kind: first.kind };
                incMonthsClear();
                out.cleared = snap();
                // El concepto dice marbete y el monto se escribe a mano: sin marcar nada, el pago va a los marbetes (no a la cuota)
                document.getElementById('inc-concept-type').value = 'Pago de marbetes';
                document.getElementById('inc-amount').value = '20'; renderIncomeBalance();
                out.warned = snap();
                document.getElementById('inc-amount').value = ''; document.getElementById('inc-concept-type').selectedIndex = 0; renderIncomeBalance();
                // Marcar el marbete de prueba (hay cargos mas antiguos: la multa y quiza otro marbete)
                incCargoPick('cg-marb');
                out.marb = snap();
                out.chipOn = (document.querySelector('.inc-month.inc-cargo[data-pick="cg-marb"]') || {}).getAttribute && document.querySelector('.inc-month.inc-cargo[data-pick="cg-marb"]').getAttribute('aria-pressed');
                out.before = Object.fromEntries(SisdelMora.stateOf('u-ana', Store.get('transactions').filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date())).items.map((x) => [x.id, x.capital]));
                return out;
            })()`);
            record('el marbete y la multa salen como cargos que se marcan uno por uno', cg.label && cg.cargoChips.includes('cg-marb') && cg.cargoChips.includes('cg-multa') && /Un cargo \(marbete, multa\.\.\.\) se marca solo/.test(cg.noteStart), JSON.stringify([cg.cargoChips, cg.noteStart]));
            record('elegir el concepto "Pago de marbetes" marca un marbete que debe, con su monto, y el concepto queda elegido', cg.auto.picked.length === 1 && cg.auto.count === 0 && cg.autoItem.concept === 'Pago de marbetes' && Math.round(Number(cg.auto.amount) * 100) === cg.autoItem.capital && cg.auto.type === 'Pago de marbetes' && /^Marcado: 1 cargo/.test(cg.auto.note), JSON.stringify([cg.auto, cg.autoItem]));
            record('y la vista previa dice que se aplica al marbete, sin aviso', /Pago de marbetes/.test(cg.auto.applied) && !/cuota/i.test(cg.auto.applied) && cg.auto.warn === '', JSON.stringify([cg.auto.applied, cg.auto.warn]));
            record('"Quitar marcas" deja el monto vacio y quita el concepto puesto', cg.cleared.picked.length === 0 && cg.cleared.amount === '' && cg.cleared.type !== 'Pago de marbetes', JSON.stringify(cg.cleared));
            record('con el concepto "Pago de marbetes" y un monto escrito a mano, sin marcar nada, el pago va a los marbetes que debe (abono), sin aviso', cg.warned.warn === '' && Array.isArray(cg.warned.to) && cg.warned.to.includes('cg-marb') && /marbetes/i.test(cg.warned.applied) && !/cuota|Multa/i.test(cg.warned.applied), JSON.stringify(cg.warned));
            record('marcar el marbete de prueba: Q61 dirigidos al concepto extra, sin meses', cg.chipOn === 'true' && cg.marb.amount === '61.00' && JSON.stringify(cg.marb.picked) === '["cg-marb"]' && cg.marb.count === 0 && JSON.stringify(cg.marb.to) === '["cg-marb"]' && cg.marb.alloc.extra === 61 && cg.marb.type === 'Pago de marbetes', JSON.stringify(cg.marb));
            // El pago de verdad
            await oikos(`(async () => {
                document.getElementById('inc-receipt-num').value = '99118833'; checkIncomeDoc();
                handleTransactionSubmit({ preventDefault() {} }, 'income');
                for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
            })()`);
            const cgPaid = await oikos(`(() => {
                const txs = Store.get('transactions');
                const tx = txs.find((t) => t.type === 'income' && t.docNum === '99118833');
                const st = SisdelMora.stateOf('u-ana', txs.filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date()));
                const after = Object.fromEntries(st.items.map((x) => [x.id, x.capital]));
                const out = { tx: tx && { id: tx.id, amount: tx.amount, concept: tx.concept, alloc: tx.alloc, allocTo: tx.allocTo }, after, applied: tx ? paymentAppliedLines(tx).map((x) => x[0]) : [] };
                try { closeModal('modal-voucher-options'); } catch (e) { /* sin comprobante abierto */ }
                window.alert = window.__cg.alert; window.confirm = window.__cg.confirm;
                return out;
            })()`);
            record('el pago se guarda con el concepto, el reparto y a que cargo va (allocTo)', !!cgPaid.tx && cgPaid.tx.amount === 61 && cgPaid.tx.concept === 'Pago de marbetes' && JSON.stringify(cgPaid.tx.alloc) === '{"extra":61}' && JSON.stringify(cgPaid.tx.allocTo) === '["cg-marb"]', JSON.stringify(cgPaid.tx));
            record('el marbete queda pagado y la cuota, la multa y los demas cargos quedan como estaban', cgPaid.after['cg-marb'] === 0 && cgPaid.after['cg-fee'] === cg.before['cg-fee'] && cgPaid.after['cg-multa'] === 40 && Object.keys(cg.before).filter((id) => id !== 'cg-marb').every((id) => cgPaid.after[id] === cg.before[id]), JSON.stringify([cg.before, cgPaid.after]));
            record('"Aplicado a" dice el marbete (no "Cargos especiales" ni la cuota)', JSON.stringify(cgPaid.applied) === '["Pago de marbetes"]', JSON.stringify(cgPaid.applied));
            equal('el pago sube a la nube', await idle(), 'ok');
            const cloud = cgPaid.tx ? await waitFor('el pago esta en la nube con allocTo', async () => { const d = await txRef(cgPaid.tx.id).get(); return d.exists && Array.isArray(d.data().allocTo) ? d.data() : null; }, 20000) : null;
            equal('en la nube: alloc y allocTo', cloud && [cloud.alloc, cloud.allocTo], [{ extra: 61 }, ['cg-marb']]);

            // SISDEL (2026-12-11, segunda vez, casa 25 de Delco II): Q350 marcados a noviembre, que debia Q310; los Q40 del marbete
            // fueron a la cuota de diciembre. Las cuentas no se cruzan: lo que sobra de lo marcado no se registra en otra cosa.
            const cr = await oikos(`(async () => {
                window.__cr = { alert: window.alert, confirm: window.confirm, alerts: [] };
                window.alert = (m) => { window.__cr.alerts.push(String(m)); }; window.confirm = () => true;
                openModal('modal-income'); pickResident('inc-resident', 'u-ana');
                const box = () => { const b = document.getElementById('inc-apply-choice'); return b.classList.contains('hidden') ? '' : b.textContent.replace(/\\s+/g, ' ').trim(); };
                const out = {};
                // Personalizar sin marcar: pide marcar
                document.getElementById('inc-concept-type').value = 'custom'; handleIncomeConceptChange();
                document.getElementById('inc-concept-custom').value = 'Pago de la casa';
                document.getElementById('inc-amount').value = '10'; renderIncomeBalance();
                out.select = box();
                // La cuota del mes marcada y Q390 (la cuota y la multa): sobran Q40 que irian a la multa
                document.getElementById('inc-amount').value = ''; renderIncomeBalance();
                const feeChip = incMonths.chips.find((c) => !c.cargo && c.ids && c.ids.indexOf('cg-fee') >= 0);
                incMonthPick(feeChip.upTo);
                out.sel = Math.round(incMonthsSel().amount * 100);
                const multa = incMonths.items.find((x) => x.id === 'cg-multa');
                out.multa = multa ? multa.capital : 0;
                out.amount = ((out.sel + out.multa) / 100).toFixed(2);
                document.getElementById('inc-amount').value = out.amount; renderIncomeBalance();
                out.over = box();
                out.note = document.getElementById('inc-months-note').textContent.replace(/\\s+/g, ' ').trim();
                out.fit = (document.getElementById('inc-apply-fit') || {}).dataset ? document.getElementById('inc-apply-fit').dataset.amount : null;
                const before = Store.get('transactions').length;
                document.getElementById('inc-receipt-num').value = '99118866'; checkIncomeDoc();
                handleTransactionSubmit({ preventDefault() {} }, 'income');
                for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
                out.blocked = Store.get('transactions').length === before;
                out.alert = window.__cr.alerts.slice(-1)[0] || '';
                // Se marca tambien la multa: ya no sobra nada y se registra
                incCargoPick('cg-multa');
                out.after = { box: box(), amount: document.getElementById('inc-amount').value, applied: document.getElementById('inc-bal-applied').textContent };
                handleTransactionSubmit({ preventDefault() {} }, 'income');
                for (let i = 0; i < 400 && incDocCloudBusy; i++) await new Promise((r) => setTimeout(r, 25));
                const txs = Store.get('transactions');
                const tx = txs.find((t) => t.type === 'income' && t.docNum === '99118866');
                out.tx = tx && { amount: tx.amount, alloc: tx.alloc, allocTo: tx.allocTo };
                const st = SisdelMora.stateOf('u-ana', txs.filter((t) => t.resiId === 'u-ana'), Store.get('settings'), localDayKey(new Date()));
                out.items = Object.fromEntries(st.items.filter((x) => ['cg-fee', 'cg-multa'].indexOf(x.id) >= 0).map((x) => [x.id, x.capital]));
                try { closeModal('modal-voucher-options'); } catch (e) { /* sin comprobante */ }
                window.alert = window.__cr.alert; window.confirm = window.__cr.confirm;
                return out;
            })()`);
            record('Personalizar sin marcar: el recuadro pide marcar a que se aplica', /^Pago personalizado: marque arriba, en Meses pendientes, a qué se aplica este pago/.test(cr.select), cr.select);
            record('la cuota marcada y Q40 de mas (la multa): el recuadro dice que sobran Q40 y a donde irian, y ofrece cambiar el monto al de lo marcado', cr.multa === 4000 && /^Sobran Q40\.00: el pago es de lo marcado y ese dinero se aplicaría a .+Las cuentas no se cruzan/.test(cr.over) && cr.fit === (cr.sel / 100).toFixed(2) && /sobran Q40\.00: marque también a qué se aplican/.test(cr.note), JSON.stringify(cr));
            record('asi no se registra y lo explica', cr.blocked && /sobran Q40\.00 que se aplicarían a otra cosa \(las cuentas no se cruzan\)/.test(cr.alert), cr.alert);
            record('con la multa tambien marcada ya no sobra nada', cr.after.box === '' && cr.after.amount === cr.amount && /Multa de prueba/.test(cr.after.applied), JSON.stringify(cr.after));
            record('se registra dirigido a la cuota y a la multa, y las dos quedan pagadas', !!cr.tx && Math.round(cr.tx.amount * 100) === cr.sel + cr.multa && cr.tx.allocTo.indexOf('cg-fee') >= 0 && cr.tx.allocTo.indexOf('cg-multa') >= 0 && cr.items['cg-fee'] === 0 && cr.items['cg-multa'] === 0, JSON.stringify([cr.tx, cr.items]));
            equal('el pago sube a la nube', await idle(), 'ok');
        }

        console.log('\nVerificar comprobante: solo los bancos dados de alta en Bancos');
        {
            // La cuenta se abre de verdad (va a la nube) y al final se desactiva: no se borra y no estorba a las demas pruebas
            const banks = await inside(`
                const b = window.sisdelBancos;
                const options = () => { const o = w.incDocBankOptions(''); return { registered: o.registered, otro: /__otro/.test(o.html), values: (o.html.match(/<option value="[^"]+"( selected)?/g) || []).map((x) => x.replace('<option value="', '').replace('"', '')) }; };
                const waitFor = async (test) => { for (let i = 0; i < 80 && !test(); i++) await new Promise((r) => setTimeout(r, 100)); };
                const out = { bridge: !!b, none: options() };
                const account = await b.createAccount({ bankName: 'Banco Industrial', accountName: 'Villa Ferrer', accountNumber: '1234567890', accountType: 'monetaria', currency: 'GTQ', openingBalance: 0 });
                await waitFor(() => b.state.accounts.some((a) => a.id === account.id));
                out.one = options();
                await b.updateAccount(account.id, { active: false });
                await waitFor(() => b.state.accounts.some((a) => a.id === account.id && a.active === false));
                out.off = options();
                return out;
            `);
            record('sin cuentas en Bancos sale la lista general de bancos con "Otro..."', banks.bridge && !banks.none.registered && banks.none.otro && banks.none.values.length > 10, JSON.stringify(banks.none));
            record('con una cuenta registrada solo sale esa, ya elegida, sin la lista general ni "Otro..."', banks.one.registered && !banks.one.otro && JSON.stringify(banks.one.values) === JSON.stringify(['Banco Industrial · 1234567890 selected']), JSON.stringify(banks.one));
            record('una cuenta desactivada ya no sale', !banks.off.registered && banks.off.otro, JSON.stringify(banks.off));
        }

        console.log('\nBancos: movimientos anteriores a la cuenta, con boleta y factura (2026-12-15, Delco II)');
        {
            // Una cuenta de verdad (va a la nube): se abre hoy, asi lo registrado antes no esta en ninguna cuenta hasta incluirlo
            const opened = await inside(`
                const b = window.sisdelBancos;
                const waitFor = async (test) => { for (let i = 0; i < 80 && !test(); i++) await new Promise((r) => setTimeout(r, 100)); };
                const account = await b.createAccount({ bankName: 'Banco Historial', accountName: 'Prueba', accountNumber: '777', accountType: 'monetaria', currency: 'GTQ', openingBalance: 0 });
                await waitFor(() => b.state.accounts.some((a) => a.id === account.id));
                return account.id;
            `);
            const hb = await oikos(`(async () => {
                const id = ${JSON.stringify(opened)};
                const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
                const acc = () => bankData().accounts.find((a) => a.id === id);
                navigate('banks'); await sleep(200);
                document.getElementById('bank-from').value = '2000-01-01';
                openBankAccount(id);
                const out = { heads: [...document.querySelectorAll('#bank-detail-pane thead th')].map((t) => t.textContent.trim()).filter(Boolean) };
                out.note = document.getElementById('bank-detail-history').textContent;
                out.loose = SisdelBancos.unassigned(bankData().accounts, bankData().favorites, bankData().txs, { dayKey: localDayKey });
                out.before = bankLedgerNow().book.balance;
                openBankHistory();
                out.modal = !document.getElementById('modal-bank-history').classList.contains('hidden-section');
                out.defaultFrom = document.getElementById('bank-hist-from').value;
                out.removeHidden = document.getElementById('bank-hist-remove').classList.contains('hidden');
                document.getElementById('bank-hist-from').value = '2000-01-01';
                bankHistoryPreview();
                out.preview = document.getElementById('bank-hist-preview').textContent;
                out.ruleDefault = ['bank-hist-in', 'bank-hist-out', 'bank-hist-manual', 'bank-hist-photo'].map((x) => document.getElementById(x).checked);
                document.getElementById('bank-hist-out').checked = false; bankHistoryPreview();
                out.previewNoExp = document.getElementById('bank-hist-preview').textContent;
                document.getElementById('bank-hist-in').checked = false; bankHistoryPreview();
                out.previewNone = document.getElementById('bank-hist-preview').textContent;
                document.getElementById('bank-hist-in').checked = true; document.getElementById('bank-hist-out').checked = true; bankHistoryPreview();
                const asked = [], alerts = [];
                const real = { confirm: window.confirm, alert: window.alert };
                window.confirm = (m) => { asked.push(String(m)); return true; };
                window.alert = (m) => { alerts.push(String(m)); };
                try {
                    await saveBankHistory({ preventDefault() {} });
                    out.noReason = [alerts.slice(), asked.length, SisdelBancos.historyFromOf(acc())];
                    document.getElementById('bank-hist-reason').value = 'Pagos y gastos registrados antes de abrir la cuenta';
                    await saveBankHistory({ preventDefault() {} });
                    for (let i = 0; i < 80 && !SisdelBancos.historyFromOf(acc()); i++) await sleep(100);
                    out.asked = asked.slice();
                    const a = acc();
                    out.saved = [a.historyFrom, a.historyReason, !!a.historyChangedBy, !!a.historyChangedAt];
                    renderBankDetail();
                    const now = bankLedgerNow();
                    out.after = now.book.balance;
                    out.prevRows = now.book.rows.filter((r) => r.previous).length;
                    out.withDoc = { in: now.book.rows.filter((r) => r.in && r.doc).length, out: now.book.rows.filter((r) => r.out && r.doc).length };
                    const rowIn = [...document.querySelectorAll('#bank-rows tr')].find((tr) => tr.querySelector('.bank-doc-in') && tr.querySelector('.bank-doc-in').textContent.trim());
                    out.cellIn = rowIn ? rowIn.querySelector('.bank-doc-in').textContent.trim() : '';
                    const rep = bankReportData();
                    out.report = { headers: rep.headers, numeric: rep.numericCols, totals: rep.totals.length };
                    out.noteAfter = document.getElementById('bank-detail-history').textContent;
                    out.openingLine = document.getElementById('bank-detail-opening').textContent;
                    showBankList();
                    out.card = !!document.querySelector('#bank-cards [data-id="' + id + '"] .bank-history-on');
                    // Una cuenta igual se pregunta antes de abrirla
                    openBankAccountForm();
                    document.getElementById('bank-acc-bank').value = 'Banco Historial';
                    document.getElementById('bank-acc-name').value = 'Prueba';
                    document.getElementById('bank-acc-number').value = '777';
                    const count = bankData().accounts.length;
                    const twinAsked = [];
                    window.confirm = (m) => { twinAsked.push(String(m)); return false; };
                    await saveBankAccount({ preventDefault() {} });
                    out.twin = [twinAsked.some((m) => /Ya hay una cuenta igual/.test(m)), bankData().accounts.length === count];
                    closeModal('modal-bank-account');
                    // Dejar de incluirlos
                    window.confirm = (m) => { asked.push(String(m)); return true; };
                    bankCurrentId = id;
                    openBankHistory();
                    out.removeShown = !document.getElementById('bank-hist-remove').classList.contains('hidden');
                    document.getElementById('bank-hist-reason').value = 'Prueba terminada';
                    await saveBankHistory({ preventDefault() {} }, true);
                    for (let i = 0; i < 80 && SisdelBancos.historyFromOf(acc()); i++) await sleep(100);
                    out.removed = [acc().historyFrom, SisdelBancos.ledger(acc(), { accounts: bankData().accounts, favorites: bankData().favorites, txs: bankData().txs, manual: bankData().manual }, { dayKey: localDayKey }).balance];
                } finally { window.confirm = real.confirm; window.alert = real.alert; }
                return out;
            })()`);
            equal('el libro tiene las columnas pedidas', hb.heads, ['Fecha', 'Recibo', 'Detalle', 'No. de boleta', 'Depositado', 'No. de factura', 'Gastado', 'Saldo']);
            record('la cuenta recien abierta avisa de los pagos y gastos que no estan en ningun banco', hb.loose.incomes + hb.loose.expenses > 0 && /No están en ningún banco .* pagos? por .*Movimientos anteriores/.test(hb.note), hb.note);
            record('la ventana propone el 1 de enero del primer ano sin cuenta y no ofrece "Ya no incluirlos"', hb.modal && hb.defaultFrom === hb.loose.first.slice(0, 4) + '-01-01' && hb.removeHidden, JSON.stringify([hb.defaultFrom, hb.loose.first]));
            record('la vista previa dice cuanto entraria y el saldo de hoy', /Entrarían a esta cuenta .* pagos? por/.test(hb.preview) && /Saldo de hoy de la cuenta/.test(hb.preview), hb.preview);
            record('que entra: de entrada pagos y gastos; sin gastos la vista previa ya no los cuenta; sin nada lo pide', JSON.stringify(hb.ruleDefault) === '[true,true,false,false]' && !/gastos? por/.test(hb.previewNoExp.split('Saldo de hoy')[0]) && /Marque si entran/.test(hb.previewNone), JSON.stringify([hb.ruleDefault, hb.previewNoExp, hb.previewNone]));
            record('sin motivo no se guarda (ni pregunta)', hb.noReason[0].length === 1 && /motivo/.test(hb.noReason[0][0]) && hb.noReason[1] === 0 && hb.noReason[2] === '', JSON.stringify(hb.noReason));
            record('pregunta antes y queda en la nube con la fecha, el motivo, quien y cuando', hb.asked.length === 1 && /desde el .*Su saldo de hoy quedará en/s.test(hb.asked[0]) && JSON.stringify(hb.saved) === JSON.stringify(['2000-01-01', 'Pagos y gastos registrados antes de abrir la cuenta', true, true]), JSON.stringify([hb.asked, hb.saved]));
            record('entran los movimientos anteriores y el saldo cambia (con la boleta de cada pago que la tiene)', hb.prevRows === hb.loose.incomes + hb.loose.expenses && Math.round((hb.after - hb.before) * 100) === Math.round((hb.loose.totalIn - hb.loose.totalOut) * 100) && hb.withDoc.in > 0 && !!hb.cellIn, JSON.stringify([hb.prevRows, hb.loose, hb.before, hb.after, hb.withDoc, hb.cellIn]));
            equal('Imprimir, PDF, Excel y WhatsApp salen con las mismas columnas', [hb.report.headers, hb.report.numeric, hb.report.totals], [['Fecha', 'Recibo', 'Detalle', 'No. de boleta', 'Depositado', 'No. de factura', 'Gastado', 'Saldo'], [4, 6, 7], 8]);
            record('la cuenta y su tarjeta dicen desde cuando incluye, y el saldo de inicio cuenta desde ese dia', /De lo registrado antes de abrir la cuenta incluye los pagos y gastos, con fecha desde el 1\/1\/2000/.test(hb.noteAfter) && /al 1\/1\/2000/.test(hb.openingLine) && hb.card, JSON.stringify([hb.noteAfter, hb.openingLine, hb.card]));
            record('abrir una cuenta igual pregunta antes y, si no se acepta, no se abre', hb.twin[0] && hb.twin[1], JSON.stringify(hb.twin));
            record('"Ya no incluirlos" los quita (con su motivo) y el saldo vuelve', hb.removeShown && hb.removed[0] === '' && Math.round(hb.removed[1] * 100) === Math.round(hb.before * 100), JSON.stringify([hb.removeShown, hb.removed, hb.before]));
            await inside(`const b = window.sisdelBancos; await b.updateAccount(${JSON.stringify(opened)}, { active: false }); return true;`);
            await oikos(`(() => { showBankList(); navigate('dashboard'); })()`);
        }

        console.log('\nAvisos de SISDEL: flotan y no le quitan lugar a OIKOS');
        {
            // Antes no tenian estilo: el aviso iba al final de la pagina con el icono a todo el ancho y OIKOS se quedaba sin alto
            const toast = await page.evaluate(`(async () => {
                const frame = () => Math.round(document.querySelector('#frameBox iframe').getBoundingClientRect().height);
                const before = frame();
                SISDEL.showToast('Aviso de prueba', 'success');
                await new Promise((r) => setTimeout(r, 400));
                const box = document.querySelector('.toast-container'), one = box.querySelector('.toast'), icon = one.querySelector('svg').getBoundingClientRect();
                const style = getComputedStyle(box), r = one.getBoundingClientRect();
                return { before, during: frame(), position: style.position, clicks: style.pointerEvents, icon: [Math.round(icon.width), Math.round(icon.height)], inside: r.top >= 0 && r.bottom < 200 && r.left >= 0 && r.right <= innerWidth, height: Math.round(r.height) };
            })()`);
            record('un aviso flota arriba (no ocupa lugar ni recibe clics) y OIKOS conserva su alto', toast.before > 300 && toast.during === toast.before && toast.position === 'fixed' && toast.clicks === 'none' && toast.inside && toast.height < 80 && JSON.stringify(toast.icon) === '[20,20]', JSON.stringify(toast));
        }

        console.log('\nVerificar comprobante: recortar la boleta');
        {
            // Una "foto" de 1200 x 1600 gris con la boleta blanca en medio (del 25 % al 75 % de ancho y del 15 % al 70 % de alto).
            // El recorte se hace con eventos de puntero, como el raton o el dedo, en una pantalla de tamano fijo (las medidas cuentan)
            await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await sleep(400);
            const crop = await oikos(`(async () => {
                const wait = (ms) => new Promise((r) => setTimeout(r, ms));
                const el = (id) => document.getElementById(id);
                openModal('modal-income');
                const c = document.createElement('canvas'); c.width = 1200; c.height = 1600;
                const x = c.getContext('2d'); x.fillStyle = '#6b7280'; x.fillRect(0, 0, 1200, 1600); x.fillStyle = '#ffffff'; x.fillRect(300, 240, 600, 880);
                const photo = new Image(); await new Promise((r) => { photo.onload = r; photo.src = c.toDataURL('image/png'); });
                receiptSrc.inc = { img: photo, rot: 0 }; renderReceipt('inc'); openIncDocVerify();
                await wait(500);
                const hidden = (id) => el(id).classList.contains('hidden');
                const rect = (id) => { const r = el(id).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10); };
                const sizes = () => { const s = receiptSrc.inc; return { src: [s.img.width, s.img.height], rot: s.rot, orig: s.orig ? [s.orig.width, s.orig.height] : null, big: [el('idv-img').naturalWidth, el('idv-img').naturalHeight], thumb: [el('inc-receipt-thumb').naturalWidth, el('inc-receipt-thumb').naturalHeight] }; };
                const box = () => Object.values(incDocCrop).map((v) => Math.round(v * 1000) / 1000);
                const out = { before: { button: !!document.querySelector('#idv-tools button[onclick="incDocCropStart()"]'), layer: hidden('idv-crop'), tools: !hidden('idv-tools'), cropTools: hidden('idv-crop-tools') } };
                incDocZoom(1);
                document.querySelector('#idv-tools button[onclick="incDocCropStart()"]').click();
                await wait(100);
                out.started = { layer: !hidden('idv-crop'), tools: hidden('idv-tools'), cropTools: !hidden('idv-crop-tools'), zoom: incDocZoomLevel, over: JSON.stringify(rect('idv-crop')) === JSON.stringify(rect('idv-img')) && rect('idv-crop')[3] > 100, box: box() };
                const layer = el('idv-crop');
                const drag = (target, from, to) => {
                    const r = layer.getBoundingClientRect();
                    const ev = (type, at, node) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: r.left + at[0] * r.width, clientY: r.top + at[1] * r.height }));
                    ev('pointerdown', from, target); if (to) ev('pointermove', to, layer); ev('pointerup', to || from, layer);
                };
                const handle = (name) => document.querySelector('.idv-h[data-h="' + name + '"]');
                // Mover el recuadro: no se sale de la boleta
                drag(el('idv-crop-box'), [0.5, 0.5], [0.9, 0.9]); out.moved = box();
                // Un punto no deja el recuadro mas pequeno que el minimo, y un toque fuera sin arrastrar no cambia nada
                drag(handle('w'), [0.12, 0.5], [2, 0.5]); out.min = box();
                drag(layer, [0.02, 0.02]); out.tap = box();
                incDocZoom(1); incDocRotate(1); out.lockedWhileCropping = [incDocZoomLevel, receiptSrc.inc.rot];
                // Dibujar el recuadro sobre la boleta, arrastrando desde fuera del que habia, y afinar una esquina
                drag(layer, [0.2, 0.1], [0.75, 0.7]); out.drawn = box();
                drag(handle('nw'), [0.2, 0.1], [0.25, 0.15]); out.resized = box();
                // Cancelar no toca la foto
                el('idv-crop-tools').querySelector('button[onclick="incDocCropCancel()"]').click();
                out.canceled = { crop: incDocCrop, layer: hidden('idv-crop'), tools: !hidden('idv-tools'), sizes: sizes() };
                // Recortar de verdad
                incDocCropStart(); drag(layer, [0.2, 0.1], [0.75, 0.7]); drag(handle('nw'), [0.2, 0.1], [0.25, 0.15]);
                el('idv-crop-tools').querySelector('button[onclick="incDocCropApply()"]').click();
                await wait(400);
                out.applied = { crop: incDocCrop, layer: hidden('idv-crop'), tools: !hidden('idv-tools'), sizes: sizes() };
                // La boleta recortada es blanca hasta sus orillas (ya no trae el fondo gris)
                const probe = document.createElement('canvas'); probe.width = el('idv-img').naturalWidth; probe.height = el('idv-img').naturalHeight;
                const px = probe.getContext('2d'); px.drawImage(el('idv-img'), 0, 0);
                out.corners = [[4, 4], [probe.width - 5, 4], [4, probe.height - 5], [probe.width - 5, probe.height - 5]].map((p) => px.getImageData(p[0], p[1], 1, 1).data[0] > 235);
                // Girar la recortada y recortar otra vez; Restablecer vuelve a la foto que se subio
                incDocRotate(1); await wait(300); out.rotated = sizes();
                incDocCropStart(); drag(layer, [0.1, 0.1], [0.6, 0.6]); incDocCropApply(); await wait(300); out.again = sizes();
                incDocReset(); await wait(300); out.reset = sizes();
                // Cerrar la ventana a medio recorte lo descarta
                incDocCropStart(); closeModal('modal-inc-doc'); out.closed = [incDocCrop, hidden('idv-crop')];
                await wait(350);
                clearReceiptImg('inc'); closeModal('modal-income');
                await wait(350);
                return out;
            })()`);
            record('la barra de la boleta trae el boton Recortar y, sin recortar, no hay recuadro', crop.before.button && crop.before.layer && crop.before.tools && crop.before.cropTools, JSON.stringify(crop.before));
            record('Recortar pone el recuadro justo sobre la boleta (entera a la vista) y cambia los botones por Cancelar y Recortar', crop.started.layer && crop.started.tools && crop.started.cropTools && crop.started.zoom === 1 && crop.started.over && JSON.stringify(crop.started.box) === '[0.06,0.06,0.88,0.88]', JSON.stringify(crop.started));
            record('el recuadro se mueve sin salirse de la boleta', JSON.stringify(crop.moved) === '[0.12,0.12,0.88,0.88]', JSON.stringify(crop.moved));
            record('un punto no lo deja mas pequeno que el minimo y un toque sin arrastrar no cambia nada', crop.min[2] === 0.1 && crop.min[0] === 0.9 && JSON.stringify(crop.tap) === JSON.stringify(crop.min), JSON.stringify([crop.min, crop.tap]));
            record('recortando no se acerca ni se gira la boleta', JSON.stringify(crop.lockedWhileCropping) === '[1,0]', JSON.stringify(crop.lockedWhileCropping));
            record('arrastrando fuera del recuadro se dibuja otro, y una esquina lo afina', JSON.stringify(crop.drawn) === '[0.2,0.1,0.55,0.6]' && JSON.stringify(crop.resized) === '[0.25,0.15,0.5,0.55]', JSON.stringify([crop.drawn, crop.resized]));
            record('Cancelar deja la foto como estaba', crop.canceled.crop === null && crop.canceled.layer && crop.canceled.tools && JSON.stringify(crop.canceled.sizes.src) === '[1200,1600]' && crop.canceled.sizes.orig === null, JSON.stringify(crop.canceled));
            record('Recortar deja solo lo elegido en la boleta de la ventana y en la miniatura que se guarda con el pago (800 px como mucho)', crop.applied.crop === null && crop.applied.layer && crop.applied.tools && JSON.stringify(crop.applied.sizes.src) === '[600,880]' && JSON.stringify(crop.applied.sizes.big) === '[600,880]' && JSON.stringify(crop.applied.sizes.thumb) === '[545,800]' && JSON.stringify(crop.applied.sizes.orig) === '[1200,1600]', JSON.stringify(crop.applied));
            record('la boleta recortada ya no trae el fondo de la foto', crop.corners.every(Boolean), JSON.stringify(crop.corners));
            record('la recortada se gira y se vuelve a recortar', JSON.stringify(crop.rotated.big) === '[880,600]' && crop.rotated.rot === 1 && JSON.stringify(crop.again.src) === '[440,300]' && crop.again.rot === 0 && JSON.stringify(crop.again.orig) === '[1200,1600]', JSON.stringify([crop.rotated, crop.again]));
            record('Restablecer vuelve a la foto que se subio, sin giros ni recorte', JSON.stringify(crop.reset.src) === '[1200,1600]' && crop.reset.rot === 0 && crop.reset.orig === null && JSON.stringify(crop.reset.big) === '[1200,1600]' && JSON.stringify(crop.reset.thumb) === '[600,800]', JSON.stringify(crop.reset));
            record('cerrar la ventana a medio recorte lo descarta', crop.closed[0] === null && crop.closed[1] === true, JSON.stringify(crop.closed));
            await page.send('Emulation.clearDeviceMetricsOverride');
        }

        console.log('\nCerrar sesion');
        record('sin errores en la consola durante la prueba', page.errors.length === 0, JSON.stringify([...new Set(page.errors)].slice(0, 4)));
        await page.goto(`${BASE}/admin.html`);
        await page.waitFor(`typeof SISDEL !== 'undefined' && document.readyState === 'complete'`, 'el panel admin');
        await page.evaluate(`SISDEL.logout()`);
        await page.waitFor(`location.pathname.endsWith('/index.html') && document.readyState === 'complete'`, 'el login');
        copy = await page.evaluate(COPY);
        equal('al salir se borra la copia del equipo', [copy.bases, copy.registro, copy.viejas, copy.respaldo], [[], null, [], []]);
    } finally {
        await close();
    }
}
run().catch((error) => { console.error(error); failures.push('error inesperado: ' + error.message); }).finally(() => {
    console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
    if (failures.length) failures.forEach((f) => console.log('  - ' + f));
    process.exit(failures.length ? 1 : 0);
});
