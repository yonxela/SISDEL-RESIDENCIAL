// Prueba en un navegador de verdad (Chrome sin ventana, contra los emuladores) del Presupuesto anual y mensual de OIKOS (pedido del usuario el
// 2026-11-30): el administrador define el presupuesto (total del año repartido en 12 meses y un mes cambiado a mano), registra gastos con el
// formulario de OIKOS (que avisa cuanto va del presupuesto), ve el mes y el año con su semaforo, la tarjeta del tablero y el reporte; y quien
// solo puede ver el presupuesto no lo cambia (ni forzando el guardado desde la consola).
//   cd scripts && npm run seed && node test-presupuesto-navegador.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
import { createRequire } from 'node:module';
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const require = createRequire(import.meta.url);
const P = require('../privilegios.js');
const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const CODE = 'VF100';
const VIEWER_CODE = 'PBVER01';
const db = connect('emulator');
const budgetsRef = db.collection(`condominios/${CONDO}/finanzas_presupuestos`);
const txRef = db.collection(`condominios/${CONDO}/finanzas_movimientos`);
const usersRef = db.collection(`condominios/${CONDO}/usuarios`);
const YEAR = new Date().getFullYear();
const NAMES = { energia: 'Presupuesto Prueba Energía', limpieza: 'Presupuesto Prueba Limpieza', reparaciones: 'Presupuesto Prueba Reparaciones', gasolina: 'Presupuesto Prueba Gasolina' };

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);

async function cleanup() {
    for (const d of (await budgetsRef.get()).docs) await d.ref.delete();
    const mine = await txRef.where('concept', '>=', 'Presupuesto Prueba').where('concept', '<', 'Presupuesto Pruebb').get();
    for (const d of mine.docs) await d.ref.delete();
    await usersRef.doc('u-pbver').delete();
    await db.doc(`codigos/${VIEWER_CODE}`).delete();
}

async function run() {
    await cleanup();
    // Quien solo ve el presupuesto: operador con "Ver el presupuesto" (y lo que pide: ver Finanzas)
    const wanted = new Set(['mensajes.recibir']);
    ['finanzas.presupuesto_ver', 'finanzas.reportes_presupuesto'].forEach((k) => P.toggle(wanted, k, true));
    const viewerOverrides = P.toOverrides('operador', wanted);
    await usersRef.doc('u-pbver').set({ id: 'u-pbver', condominioId: CONDO, name: 'Ve el presupuesto', role: 'operador', phone: '55550001', casa: '', active: true, createdAt: new Date().toISOString(), privilegios: viewerOverrides });
    await db.doc(`codigos/${VIEWER_CODE}`).set({ condominioId: CONDO, userId: 'u-pbver', role: 'operador', createdAt: new Date().toISOString() });

    const { newPage, close } = await launch(args.chrome);
    try {
        const page = await newPage({ stepTimeoutMs: 120000 });
        const VIS = `const vis = (e) => !!e && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';`;
        const READY = `(() => { const f = document.querySelector('#frameBox iframe'); return !!f && !f.classList.contains('pendiente') && !!f.contentWindow.document.getElementById('residents-table-body'); })()`;
        const oikosOf = (pg) => (js) => pg.evaluate(`(async () => { const w = document.querySelector('#frameBox iframe').contentWindow; return w.eval(${JSON.stringify(js)}); })()`);
        const oikos = oikosOf(page);
        // Escribe en un campo de OIKOS y avisa como si se hubiera tecleado
        const typeIn = (id, value) => oikos(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        const registerExpense = async (concept, amount) => {
            await oikos(`openModal('modal-expense')`);
            await typeIn('exp-concept-input', concept);
            await typeIn('exp-amount', String(amount));
            const hint = await oikos(`(() => { const h = document.getElementById('exp-budget-hint'); return { hidden: h.classList.contains('hidden'), text: h.textContent }; })()`);
            await oikos(`handleTransactionSubmit({ preventDefault() {} }, 'expense')`);
            await sleep(400);
            return hint;
        };

        console.log('\nAbrir Finanzas sin presupuesto');
        await page.login(BASE, CODE);
        await page.goto(`${BASE}/finanzas.html`);
        await page.waitFor(`location.pathname.endsWith('/finanzas.html')`, 'la pagina de Finanzas', 60000);
        await page.waitFor(READY, 'OIKOS', 60000);
        await sleep(2000);
        record('el menu Presupuesto se ofrece al administrador', await oikos(`(() => { ${VIS} return vis(document.getElementById('nav-budget')); })()`));
        record('sin presupuesto no hay tarjeta en el tablero', await oikos(`(() => { ${VIS} navigate('dashboard'); return !vis(document.getElementById('dash-budget')); })()`));
        await oikos(`navigate('budget')`);
        // La pantalla se pinta cuando llega la primera lectura del presupuesto: se espera (con la maquina cargada tarda mas)
        const emptyOk = `(() => { const w = document.querySelector('#frameBox iframe').contentWindow; const d = w.document; const vis = (e) => !!e && w.getComputedStyle(e).display !== 'none'; return /todavía no tiene presupuesto/.test(d.getElementById('bud-body').innerText) && vis(d.getElementById('btn-bud-edit')) && vis(d.getElementById('btn-bud-copy')); })()`;
        let emptyState = true;
        try { await page.waitFor(emptyOk, 'la pantalla sin presupuesto', 15000); } catch (e) { emptyState = false; }
        record('la pantalla dice que el año todavia no tiene presupuesto y ofrece editarlo y copiar', emptyState, await oikos(`document.getElementById('bud-body').innerText.slice(0, 200) + ' | ' + document.getElementById('bud-status').textContent`));
        equal('"Copiar otro año" avisa que no hay otro año con presupuesto', await oikos(`(() => { openBudgetCopy(); return !document.getElementById('modal-budget-copy').classList.contains('hidden-section'); })()`), false);

        console.log('\nGastos antes del presupuesto');
        const h1 = await registerExpense(NAMES.energia, 700);
        record('el formulario de Gasto no avisa nada mientras el año no tenga presupuesto', h1.hidden === true, JSON.stringify(h1));
        await registerExpense(NAMES.gasolina, 120);
        equal('los dos gastos quedan en OIKOS', await oikos(`Store.get('transactions').filter((t) => t.type === 'expense' && /^Presupuesto Prueba/.test(t.concept || '')).map((t) => t.amount).sort((a, b) => a - b)`), [120, 700]);

        console.log('\nEditar el presupuesto (anual y mensual)');
        await oikos(`navigate('budget'); openBudgetEditor()`);
        await page.waitFor(`!document.querySelector('#frameBox iframe').contentWindow.document.getElementById('modal-budget-edit').classList.contains('hidden-section')`, 'la ventana del presupuesto', 15000);
        await oikos(`budAddSpent()`);
        // Quedan solo las categorias de esta prueba (otras pruebas dejan gastos con otros nombres)
        await oikos(`(() => { for (let i = budEdit.lines.length - 1; i >= 0; i--) if (!/^Presupuesto Prueba/.test(budEdit.lines[i].name)) budRemoveLine(i); return budEdit.lines.length; })()`);
        equal('"Agregar las que ya tienen gasto" trae la energia y la gasolina', (await oikos(`budEdit.lines.map((l) => l.name).sort()`)), [NAMES.energia, NAMES.gasolina].sort());
        await typeIn('bud-add-name', NAMES.limpieza); await oikos(`budAddLine()`);
        await typeIn('bud-add-name', NAMES.reparaciones); await oikos(`budAddLine()`);
        await typeIn('bud-add-name', NAMES.limpieza); await oikos(`budAddLine()`);
        equal('una categoria repetida no se agrega y lo dice', await oikos(`[budEdit.lines.length, document.getElementById('bud-edit-msg').textContent]`), [4, `La categoría "${NAMES.limpieza}" ya está en la lista.`]);
        const idx = await oikos(`Object.fromEntries(budEdit.lines.map((l, i) => [l.name, i]))`);
        await typeIn(`bud-tot-${idx[NAMES.energia]}`, '12000');
        equal('el total del año se reparte parejo en los 12 meses (12000 = 1000 por mes)', await oikos(`budEdit.lines[${idx[NAMES.energia]}].months`), Array(12).fill(1000));
        const other = (new Date().getMonth() + 5) % 12;
        await typeIn(`bud-m-${idx[NAMES.energia]}-${other}`, '1500');
        equal('cambiar un mes a mano suma el total del año (12500)', await oikos(`[budEdit.lines[${idx[NAMES.energia]}].months[${other}], document.getElementById('bud-tot-${idx[NAMES.energia]}').value]`), [1500, '12500']);
        await typeIn(`bud-tot-${idx[NAMES.limpieza]}`, '4800');
        await typeIn(`bud-tot-${idx[NAMES.reparaciones]}`, '6000');
        equal('el total de la ventana es la suma de todas las lineas (23300)', await oikos(`document.getElementById('bud-edit-total').textContent`), 'Q23,300.00');
        await oikos(`saveBudget()`);
        await page.waitFor(`document.querySelector('#frameBox iframe').contentWindow.document.getElementById('modal-budget-edit').classList.contains('hidden-section')`, 'que se guarde y cierre la ventana', 20000);
        const docs = Object.fromEntries((await budgetsRef.get()).docs.map((d) => [d.id, d.data()]));
        equal('en la nube hay una linea por categoria y año, con su id AAAA_clave', Object.keys(docs).sort(), ['gasolina', 'energia', 'limpieza', 'reparaciones'].map((k) => `${YEAR}_presupuesto_prueba_${k === 'energia' ? 'energia' : k}`).sort());
        const energia = docs[`${YEAR}_presupuesto_prueba_energia`];
        equal('la linea de la energia guarda sus 12 meses y quien la creo', [energia.months.length, energia.months.reduce((a, v) => a + v, 0), energia.year, energia.active, !!energia.created_by], [12, 12500, YEAR, true, true]);
        equal('la gasolina queda con presupuesto en cero (tiene gasto pero no tope)', docs[`${YEAR}_presupuesto_prueba_gasolina`].months.reduce((a, v) => a + v, 0), 0);

        console.log('\nGastos con el presupuesto a la vista');
        const hLimpieza = await registerExpense(NAMES.limpieza, 400);
        record('al escribir la categoria y el monto, el Gasto dice cuanto va y cuanto queda (sin impedir guardarlo)', hLimpieza.hidden === false && /gastados de Q400\.00/.test(hLimpieza.text) && /llega a 100 %/.test(hLimpieza.text), JSON.stringify(hLimpieza));
        const hRep = await registerExpense(NAMES.reparaciones, 900);
        record('un gasto que se pasa del tope lo dice (se pasa Q400.00, 180 %) y se guarda igual', hRep.hidden === false && /se pasa Q400\.00 \(180 %\)/.test(hRep.text), JSON.stringify(hRep));
        const hSin = await oikos(`(async () => { openModal('modal-expense'); const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }; set('exp-concept-input', 'Presupuesto Prueba Sin Linea'); set('exp-amount', '50'); const h = document.getElementById('exp-budget-hint'); const r = { hidden: h.classList.contains('hidden'), text: h.textContent }; closeModal('modal-expense'); return r; })()`);
        record('una categoria sin presupuesto tambien lo avisa', hSin.hidden === false && /no tiene presupuesto/.test(hSin.text), JSON.stringify(hSin));
        await sleep(1500);
        equal('los cuatro gastos quedan en OIKOS', await oikos(`Store.get('transactions').filter((t) => t.type === 'expense' && /^Presupuesto Prueba/.test(t.concept || '')).map((t) => t.concept + ':' + t.amount).sort()`),
            [`${NAMES.energia}:700`, `${NAMES.gasolina}:120`, `${NAMES.limpieza}:400`, `${NAMES.reparaciones}:900`].sort());

        console.log('\nPantalla Presupuesto: mensual');
        await oikos(`navigate('budget'); budSetView('month')`);
        const month = await oikos(`(() => {
            const cards = Array.from(document.querySelectorAll('#bud-body .grid > div')).map((c) => ({ name: c.querySelector('h4').textContent.trim(), badge: c.querySelector('span').textContent.trim(), text: c.innerText }));
            const sum = Array.from(document.querySelectorAll('#bud-summary > div')).map((c) => c.innerText.replace(/\\s+/g, ' ').trim());
            return { cards, sum };
        })()`);
        const byName = Object.fromEntries(month.cards.map((c) => [c.name, c]));
        equal('la energia (700 de 1000, 70 %) esta bajo control', byName[NAMES.energia] && byName[NAMES.energia].badge, 'Bajo control');
        equal('la limpieza (400 de 400, 100 %) pide atencion', byName[NAMES.limpieza] && byName[NAMES.limpieza].badge, 'Atención');
        equal('las reparaciones (900 de 500) estan excedidas', byName[NAMES.reparaciones] && byName[NAMES.reparaciones].badge, 'Excedido');
        equal('la gasolina (120 sin tope) sale como gasto sin presupuesto', byName[NAMES.gasolina] && byName[NAMES.gasolina].badge, 'Sin presupuesto');
        record('lo presupuestado del mes es la suma de los topes de ese mes (1000 + 400 + 500 = Q1,900.00)', /Q1,900\.00/.test(month.sum[0]), JSON.stringify(month.sum));
        record('la limpieza dice que no queda nada y las reparaciones cuanto se pasaron', /Disponible: Q0\.00/.test(byName[NAMES.limpieza].text) && /Excedido en Q400\.00/.test(byName[NAMES.reparaciones].text), JSON.stringify([byName[NAMES.limpieza].text, byName[NAMES.reparaciones].text]));

        console.log('\nPantalla Presupuesto: anual');
        await oikos(`budSetView('year')`);
        const year = await oikos(`(() => {
            const sum = Array.from(document.querySelectorAll('#bud-summary > div')).map((c) => c.innerText.replace(/\\s+/g, ' ').trim());
            const tables = Array.from(document.querySelectorAll('#bud-body table')).map((t) => ({ head: Array.from(t.querySelectorAll('thead th')).map((h) => h.textContent.trim()), rows: Array.from(t.querySelectorAll('tbody tr')).map((r) => Array.from(r.children).map((c) => c.innerText.replace(/\\s+/g, ' ').trim())) }));
            return { sum, tables };
        })()`);
        record('el presupuesto del año es la suma de los 12 meses de todas las lineas (Q23,300.00)', /Q23,300\.00/.test(year.sum[0]), JSON.stringify(year.sum));
        equal('hay dos tablas: por categoria (con las columnas de los meses que ya pasaron, "Ene–Nov", y no "a la fecha") y mes a mes con los 12 meses', [year.tables.length, year.tables[0].head.some((h) => /^Presupuesto Ene/.test(h)) && year.tables[0].head.some((h) => /^Gastado Ene/.test(h)) && !year.tables[0].head.some((h) => /a la fecha/i.test(h)), year.tables[1].head.slice(1, 13)], [2, true, ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']]);
        const energiaRow = year.tables[0].rows.find((r) => r[0] === NAMES.energia);
        equal('la fila de la energia: presupuesto del año Q12,500.00 y gastado Q700.00', energiaRow && energiaRow.slice(1, 3), ['Q12,500.00', 'Q700.00']);
        const gridRow = year.tables[1].rows.find((r) => r[0] === NAMES.energia);
        record('mes a mes: el mes con tope de 1500 lo dice (de Q1,500.00)', gridRow && gridRow.some((c) => /de Q1,500\.00/.test(c)), JSON.stringify(gridRow));

        console.log('\nTablero');
        await oikos(`navigate('dashboard')`);
        const dash = await oikos(`(() => { ${VIS} const el = document.getElementById('dash-budget'); return { vis: vis(el), text: el.innerText.replace(/\\s+/g, ' ').trim() }; })()`);
        record('el tablero muestra el presupuesto del mes y el acumulado del año, con su semaforo en rojo (se paso)', dash.vis && /Presupuesto de gastos/i.test(dash.text) && /Excedido/.test(dash.text) && /Acumulado Ene/i.test(dash.text) && /categor[ií]as? excedidas? este mes/.test(dash.text), dash.text);

        console.log('\nReporte: Gastos contra el presupuesto');
        await oikos(`navigate('reports'); selectReport('budget')`);
        await page.waitFor(`document.querySelector('#frameBox iframe').contentWindow.eval("typeof currentReportData !== 'undefined' && !!currentReportData && /Gastos contra el presupuesto/.test(currentReportData.title)")`, 'el reporte', 15000);
        const rep = await oikos(`(() => { const d = currentReportData; const rows = d.rows.map((r, i) => ({ name: r[0], cells: r, st: d.cellStatus[i] })); return { title: d.title, headers: d.headers, rows, totals: d.totals, legend: d.legend.map((l) => l.tone), cells: document.querySelectorAll('#rep-tbody td.bg-amber-300').length }; })()`);
        const repBy = Object.fromEntries(rep.rows.map((r) => [r.name, r]));
        equal('el reporte del mes trae las columnas del presupuesto', rep.headers, ['Categoría', 'Presupuesto', 'Gastado', 'Disponible', '% usado', 'Estado']);
        equal('cada categoria sale con el color de su semaforo (verde, amarillo, rojo, rojo)', [NAMES.energia, NAMES.limpieza, NAMES.reparaciones, NAMES.gasolina].map((n) => repBy[n] && repBy[n].st[5]), ['paid', 'warn', 'owed', 'owed']);
        equal('la leyenda trae el verde, el amarillo y el rojo', rep.legend, ['paid', 'warn', 'owed']);
        record('el amarillo se pinta en la pantalla', rep.cells >= 1, String(rep.cells));
        // Excel, impresion, PDF y WhatsApp salen del mismo modelo: el amarillo lleva el estilo 6 del Excel y el nombre de la categoria no se pierde
        const model = await oikos(`(() => { const x = SisdelReportesOikos.exportModel(currentReportData, { excel: true }); const wa = SisdelReportesOikos.exportModel(currentReportData, { excel: false }); const flat = x.tables ? x.tables[0].rows : x.rows; return { styles: flat.map((r) => r.map((c) => (c && typeof c === 'object' ? c.s : null)).filter((s) => s != null)), wa: !!wa }; })()`);
        const excelStyles = new Set(model.styles.flat(2));
        record('el Excel pinta el amarillo (estilo 6), el verde (5) y el rojo (4)', [4, 5, 6].every((s) => excelStyles.has(s)), JSON.stringify(model.styles));
        for (const view of ['year', 'grid']) {
            await oikos(`(() => { document.getElementById('bud-rep-view').value = ${JSON.stringify(view)}; budRepFiltersChanged(); })()`);
            const v = await oikos(`({ title: currentReportData.title, headers: currentReportData.headers.length, rows: currentReportData.rows.length, status: currentReportData.cellStatus.length === currentReportData.rows.length })`);
            record(`la vista "${view === 'year' ? 'Todo el año' : 'Mes a mes'}" arma su tabla (${view === 'year' ? 8 : 16} columnas) con un estado por fila`, v.headers === (view === 'year' ? 8 : 16) && v.rows >= 4 && v.status, JSON.stringify(v));
        }

        console.log('\nQuien solo ve el presupuesto');
        const page2 = await newPage({ stepTimeoutMs: 120000 });
        const oikos2 = oikosOf(page2);
        await page2.login(BASE, VIEWER_CODE);
        if (!(await page2.evaluate(`location.pathname.endsWith('/finanzas.html')`))) await page2.goto(`${BASE}/finanzas.html`);
        await page2.waitFor(`location.pathname.endsWith('/finanzas.html')`, 'la pagina de Finanzas', 60000);
        await page2.waitFor(READY, 'OIKOS', 60000);
        await sleep(2500);
        const viewer = await oikos2(`(() => { ${VIS} navigate('budget'); return { nav: vis(document.getElementById('nav-budget')), edit: vis(document.getElementById('btn-bud-edit')), copy: vis(document.getElementById('btn-bud-copy')), cards: document.querySelectorAll('#bud-body .grid > div').length, canEdit: !!window.parent.sisdelPresupuesto.canEdit }; })()`);
        record('ve el menu y las tarjetas del presupuesto, pero no los botones de editar ni copiar', viewer.nav && viewer.cards >= 3 && !viewer.edit && !viewer.copy && viewer.canEdit === false, JSON.stringify(viewer));
        const forced = await oikos2(`(async () => { const b = window.parent.sisdelPresupuesto; try { await b.saveYear(${YEAR}, [{ name: 'Presupuesto Prueba Hack', months: Array(12).fill(1) }]); return 'guardo'; } catch (e) { return e.code || e.message; } })()`);
        record('si fuerza el guardado desde la consola, las reglas lo rechazan', /permission-denied/.test(String(forced)), String(forced));
        equal('y no se creo ninguna linea nueva', (await budgetsRef.get()).size, 4);
        await page2.close?.();

        // Los unicos errores esperados son el rechazo de las reglas al forzar el guardado a mano
        const unexpected = [...page.errors, ...(page2.errors || [])].filter((e) => !/PERMISSION_DENIED|permission-denied|Missing or insufficient permissions/.test(e));
        record('sin errores de JavaScript en las paginas (salvo el rechazo esperado de las reglas)', unexpected.length === 0, JSON.stringify([...new Set(unexpected)].slice(0, 5)));
    } finally {
        await close();
        await cleanup();
    }
}

try { await run(); } catch (error) { failures.push('la prueba se detuvo'); console.log(`  FALLA la prueba se detuvo: ${error.stack || error.message}`); }
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
