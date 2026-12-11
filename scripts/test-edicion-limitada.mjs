// Prueba en un navegador de verdad (Chrome sin ventana, contra los emuladores) de la EDICION LIMITADA de residentes (pedido del usuario el
// 2026-12-11: "edicion solo NIT y telefono: el usuario solo podra editar si es Airbnb, lote o casa, NIT y numero de telefono, no podra cambiar
// ninguno de los demas datos por seguridad"): una operadora con "Editar residentes: solo NIT, telefono, lote o casa y Airbnb"
// (finanzas.residentes_editar_limitado) y SIN la edicion total abre un residente, ve los demas campos cerrados, cambia lo que si puede y eso
// llega a la nube; lo demas no cambia aunque lo fuerce desde la consola.
//   cd scripts && npm run seed && node test-edicion-limitada.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
import { createRequire } from 'node:module';
import { FieldValue } from 'firebase-admin/firestore';
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const require = createRequire(import.meta.url);
const P = require('../privilegios.js');
const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const db = connect('emulator');
const usersRef = db.collection(`condominios/${CONDO}/usuarios`);
const extrasRef = db.collection(`condominios/${CONDO}/finanzas_residentes`);
const CODE = 'LIMITA01';
const IDLE = `(() => { const s = document.getElementById('syncPill').dataset.state; return s !== 'saving' && s !== 'loading' ? s : null; })()`;

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);

async function waitDoc(ref, test, ms = 30000) {
    const end = Date.now() + ms;
    let data = null;
    while (Date.now() < end) {
        data = (await ref.get()).data() || {};
        if (test(data)) return data;
        await sleep(400);
    }
    return data;
}

async function run() {
    // La operadora: Usar el Sistema Financiero, ver residentes y la edicion limitada; NO la edicion total ni editar usuarios
    const wanted = new Set(['mensajes.recibir']);
    P.toggle(wanted, 'finanzas.residentes_editar_limitado', true);
    const overrides = P.toOverrides('operador', wanted);
    await usersRef.doc('u-limitada').set({ id: 'u-limitada', condominioId: CONDO, name: 'Operadora Limitada', role: 'operador', phone: '55550001', casa: '', active: true, createdAt: new Date().toISOString(), privilegios: overrides });
    await db.doc(`codigos/${CODE}`).set({ condominioId: CONDO, userId: 'u-limitada', role: 'operador', createdAt: new Date().toISOString() });
    record('la operadora tiene la edicion limitada y no la total ni editar usuarios', P.has('operador', overrides, 'finanzas.residentes_editar_limitado') && !P.has('operador', overrides, 'finanzas.residentes_editar') && !P.has('operador', overrides, 'usuarios.editar'));
    const userBefore = (await usersRef.doc('u-ana').get()).data() || {};
    let extraBefore = null;

    const { newPage, close } = await launch(args.chrome);
    try {
        const page = await newPage({ stepTimeoutMs: 120000 });
        await page.login(BASE, CODE);
        await page.waitFor(`location.pathname.endsWith('/finanzas.html')`, 'la pagina de Finanzas', 60000);
        await page.waitFor(`(() => { const f = document.querySelector('#frameBox iframe'); return !!f && !f.classList.contains('pendiente') && !!f.contentWindow.document.getElementById('residents-table-body'); })()`, 'OIKOS', 60000);
        await sleep(2500);
        // La ficha financiera de Ana: OIKOS la crea al abrir (el registro minimo) si todavia no existe
        extraBefore = await waitDoc(extrasRef.doc('u-ana'), (d) => Object.keys(d).length > 0);
        record('Ana tiene su ficha financiera (OIKOS la crea al abrir a todo vecino que no la tiene)', Object.keys(extraBefore || {}).length > 0, JSON.stringify(extraBefore));
        const oikos = (js) => page.evaluate(`(async () => { const w = document.querySelector('#frameBox iframe').contentWindow; return w.eval(${JSON.stringify(js)}); })()`);
        const VIS = `const vis = (e) => !!e && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.hidden');`;

        console.log('\nEdicion limitada: el formulario');
        await oikos(`navigate('residents')`);
        await page.waitFor(`document.querySelector('#frameBox iframe').contentWindow.document.querySelectorAll('#residents-table-body tr').length > 0`, 'la lista de residentes', 30000);
        equal('en la lista se ve el lapiz de editar', await oikos(`(() => { ${VIS} return vis(document.querySelector('#residents-table-body button[onclick^="editResident(\\'u-ana\\')"]')); })()`), true);
        await oikos(`editResident('u-ana')`);
        const form = await oikos(`(() => { ${VIS}
            const ro = (id) => { const el = document.getElementById(id); return !!el && (el.tagName === 'SELECT' ? el.disabled : el.readOnly); };
            return {
                note: vis(document.getElementById('res-limited-note')) ? document.getElementById('res-limited-note').textContent : '',
                locked: ['res-name', 'res-unit', 'res-fase', 'res-email', 'res-owner', 'res-direccion', 'res-water'].filter(ro),
                open: ['res-contact', 'res-nit', 'res-airbnb-host', 'res-airbnb-phone'].filter((id) => !ro(id)),
                ownerTab: vis(document.getElementById('res-tab-owner')), dpi: vis(document.getElementById('res-dpi')),
                typeBtn: !!document.getElementById('res-type-casa') && !document.getElementById('res-type-casa').disabled,
                limitedFlag: window.sisdelResEditLimited === true
            };
        })()`);
        record('arriba del formulario un aviso dice que es una edicion limitada y que puede cambiar', /Edición limitada: solo puede cambiar el teléfono, si es solo lote o casa con lote, si la casa está en Airbnb y el NIT/.test(form.note), form.note);
        equal('el nombre, el lote, la fase, el correo, el propietario, la direccion y el agua quedan cerrados', form.locked, ['res-name', 'res-unit', 'res-fase', 'res-email', 'res-owner', 'res-direccion', 'res-water']);
        equal('el telefono, el NIT y el Airbnb con su encargado quedan abiertos, y el tipo de propiedad se elige', [form.open, form.typeBtn], [['res-contact', 'res-nit', 'res-airbnb-host', 'res-airbnb-phone'], true]);
        equal('se ve la pestana Propietario (por el NIT) pero no el DPI (pide ver datos personales)', [form.ownerTab, form.dpi, form.limitedFlag], [true, false, true]);

        console.log('\nEdicion limitada: guardar');
        // Cambia lo que si puede y, a la fuerza (desde la consola), lo que no: el nombre, el lote y el agua no deben cambiar
        await oikos(`(() => {
            document.getElementById('res-contact').value = '44443333';
            document.getElementById('res-nit').value = '1234567-k';
            setResUnitType('casa');
            const a = document.getElementById('res-airbnb'); a.checked = true; a.dispatchEvent(new Event('change', { bubbles: true })); if (typeof paintResAirbnb === 'function') paintResAirbnb();
            document.getElementById('res-airbnb-host').value = 'Encargado de prueba';
            document.getElementById('res-airbnb-phone').value = '5555 1212';
            document.getElementById('res-name').value = 'NOMBRE FORZADO';
            document.getElementById('res-unit').value = 'Casa 999';
            document.getElementById('res-water').value = '1';
            document.getElementById('form-resident').requestSubmit();
        })()`);
        await sleep(500);
        await page.waitFor(IDLE, 'que termine de guardar', 30000);
        const user = await waitDoc(usersRef.doc('u-ana'), (d) => String(d.phone || '').replace(/\D/g, '').endsWith('44443333'));
        const extra = await waitDoc(extrasRef.doc('u-ana'), (d) => d.nit === '1234567-K');
        equal('en la nube: el telefono del vecino cambio y su nombre y su lote no', [String(user.phone || '').replace(/\D/g, '').endsWith('44443333'), user.name === userBefore.name, user.casa === userBefore.casa], [true, true, true]);
        equal('en la nube: el NIT (con su dueno), el tipo y el Airbnb con su encargado cambiaron', [extra.nit, extra.ownerGroup, extra.unitType, extra.airbnb, extra.airbnbHost, extra.airbnbPhone], ['1234567-K', 'nit:1234567K', 'casa', true, 'Encargado de prueba', '5555 1212']);
        equal('en la nube: el agua del lote no cambio', extra.waterUnits === undefined ? null : extra.waterUnits, extraBefore.waterUnits === undefined ? null : extraBefore.waterUnits);
        equal('en OIKOS el residente quedo con su nombre y su lote de siempre', await oikos(`(() => { const r = Store.get('residents').find((x) => x.id === 'u-ana'); return [r.name, r.unit]; })()`), [userBefore.name, userBefore.casa]);

        console.log('\nEdicion limitada: lo que no puede, aunque lo fuerce');
        // Saltandose el formulario: la subida (finanzas-sync.js) no sube el DPI ni el nombre, y la nube queda igual
        await oikos(`(() => { const list = Store.get('residents'); const i = list.findIndex((x) => x.id === 'u-ana'); list[i] = { ...list[i], dpi: '9999999999999', name: 'NOMBRE FORZADO 2' }; Store.set('residents', list); })()`);
        await sleep(3000);
        await page.waitFor(IDLE, 'que termine de subir', 30000);
        const userAfter = (await usersRef.doc('u-ana').get()).data() || {};
        const extraAfter = (await extrasRef.doc('u-ana').get()).data() || {};
        equal('forzar el DPI y el nombre desde la consola no llega a la nube', [extraAfter.dpi === extraBefore.dpi, userAfter.name === userBefore.name], [true, true]);
        await oikos(`closeModal('modal-resident')`);
        const unexpected = page.errors.filter((e) => !/PERMISSION_DENIED|permission-denied/i.test(e));
        record('sin errores de JavaScript en la pagina', unexpected.length === 0, JSON.stringify([...new Set(unexpected)].slice(0, 4)));
    } finally {
        await close();
        // Ana como estaba
        const restoreUser = {};
        ['phone', 'name', 'casa'].forEach((k) => { restoreUser[k] = userBefore[k] === undefined ? FieldValue.delete() : userBefore[k]; });
        await usersRef.doc('u-ana').update(restoreUser);
        if (extraBefore) {
            const restore = {};
            ['nit', 'ownerGroup', 'unitType', 'airbnb', 'airbnbHost', 'airbnbPhone', 'dpi', 'waterUnits'].forEach((k) => { restore[k] = extraBefore[k] === undefined ? FieldValue.delete() : extraBefore[k]; });
            await extrasRef.doc('u-ana').update(restore);
        }
        await usersRef.doc('u-limitada').delete();
        await db.doc(`codigos/${CODE}`).delete();
    }
}

try { await run(); } catch (error) { failures.push('la prueba se detuvo'); console.log(`  FALLA la prueba se detuvo: ${error.message}`); }
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
