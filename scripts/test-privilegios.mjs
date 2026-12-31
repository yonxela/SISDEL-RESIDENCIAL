// Pruebas del catalogo de privilegios (privilegios.js) y de que todo el sistema lo respete: sin emuladores.
// Verifica el catalogo, que la copia de las functions sea identica, que las reglas de Firestore usen las
// mismas claves y los mismos roles por defecto, que cada pagina pida su privilegio de entrada y que un
// usuario sin privilegios asignados conserve exactamente el acceso que su rol tenia antes.
// Uso: node test-privilegios.mjs (tambien corre con npm test).
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = (file) => new URL(`../${file}`, import.meta.url);
const read = (file) => fs.readFileSync(root(file), 'utf8');
const P = require('../privilegios.js');
const server = require('../functions/src/privilegios.js');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);
const sorted = (list) => [...list].sort();
const keysOn = (role, overrides) => P.KEYS.filter((k) => P.effective(role, overrides)[k]);

// ───────── Catalogo ─────────
console.log('\nCatalogo');
// Los 26 privilegios de antes de las acciones: su acceso por rol no puede cambiar
const LEGACY = ['usuarios.panel', 'usuarios.ver', 'usuarios.crear', 'guardias.crear', 'usuarios.editar', 'usuarios.eliminar', 'usuarios.codigos', 'usuarios.privilegios',
    'mensajes.enviar', 'mensajes.historial', 'visitas.ver', 'visitas.gestionar', 'garita.operar', 'garita.camara', 'panico.activar', 'panico.ver', 'panico.atender',
    'finanzas.ver', 'finanzas.usar', 'rondas.ver', 'rondas.gestionar', 'rondas.patrullar', 'vecino.visitas', 'vecino.vehiculos', 'auditoria.ver', 'auditoria.exportar'];
const roots = P.ITEMS.filter((i) => !i.parent);
const kids = P.ITEMS.filter((i) => i.parent);
equal('las claves no se repiten', new Set(P.KEYS).size, P.KEYS.length);
yes('cada clave tiene la forma modulo.accion', P.KEYS.every((k) => /^[a-z]+\.[a-z_]+$/.test(k)));
yes('cada clave tiene etiqueta y descripcion', P.ITEMS.every((i) => i.label && i.description));
yes('cada clave dice si la garantizan las reglas o solo la pantalla', P.ITEMS.every((i) => ['reglas', 'pantalla'].includes(i.enforce)));
yes('cada clave tiene subgrupo', P.ITEMS.every((i) => i.sub));
yes('los roles por defecto existen', P.ITEMS.every((i) => i.defaultRoles.every((r) => P.ROLES.includes(r))));
yes('los 26 privilegios de siempre siguen existiendo', LEGACY.every((k) => P.KEYS.includes(k)));
yes('hay un privilegio para cada opcion: ya son mas de 130', P.KEYS.length >= 130);
{
    // Actualizar saldo de un residente (pedido del usuario el 2026-11-27): menu, ventana, motivo, imagen de respaldo y su privilegio
    const def = P.ITEMS.find((i) => i.key === 'finanzas.saldos_ajustar');
    const oikos = fs.readFileSync(new URL('../finanzas/index.html', import.meta.url), 'utf8');
    const fin = fs.readFileSync(new URL('../finanzas.html', import.meta.url), 'utf8');
    const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    yes('actualizar saldo: privilegio de gerente propio, sensible, en las reglas, solo lo trae el administrador', !!def && def.parent === 'finanzas.usar' && def.sub === 'Saldos' && def.sensitive === true && def.enforce === 'reglas' && JSON.stringify(def.autoRoles) === '["admin"]' && P.has('admin', {}, 'finanzas.saldos_ajustar') && !P.has('operador', { 'finanzas.usar': true, 'finanzas.ver': true }, 'finanzas.saldos_ajustar') && P.has('operador', { 'finanzas.usar': true, 'finanzas.ver': true, 'finanzas.saldos_ajustar': true }, 'finanzas.saldos_ajustar'));
    yes('actualizar saldo: la opcion esta en el menu de cada residente (con su id en data-id) y en el estado de cuenta', /onclick="openSaldoAjuste\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"[^>]*><i class="fas fa-scale-balanced w-5"><\/i> Actualización de saldo<\/button>/.test(oikos) && /id="ec-saldo-ajuste-btn" onclick="openSaldoAjuste\(ecResidentId\)"/.test(oikos));
    yes('actualizar saldo: se llama "Actualización de saldo" en el menu, el estado de cuenta, la ventana, el detalle y el privilegio', (oikos.match(/Actualización de saldo<\/button>/g) || []).length === 2 && oikos.includes('<h3 class="text-xl font-bold dark:text-white">Actualización de saldo</h3>') && /'Actualización de saldo: sube lo que debe' : 'Actualización de saldo: baja lo que debe'/.test(oikos) && def.label === 'Actualización de saldo de un residente' && !/>\s*Actualizar saldo\s*</.test(oikos));
    yes('actualizar saldo: la ventana pide el saldo correcto o la cantidad, el motivo y la imagen de respaldo', ['id="modal-saldo-ajuste"', 'id="saj-target-kind"', 'id="saj-target-amount"', 'id="saj-delta-amount"', 'id="saj-reason"', 'id="saj-file" accept="image/*" multiple', 'id="saj-submit"'].every((s) => oikos.includes(s)));
    yes('actualizar saldo: no se guarda sin motivo de 10 letras ni sin imagen, y el respaldo se guarda ANTES que el ajuste', /if \(reason\.length < 10\) \{ fail\(/.test(oikos) && /if \(!saj\.images\.length\) \{ fail\(/.test(oikos) && oikos.indexOf('ids = await bridge.save(') < oikos.indexOf("saldoAjuste: true, reason, respaldoIds: ids"));
    yes('actualizar saldo: baja = pago que no es dinero; sube = cargo especial (no genera mora); ninguno entra en caja', /type: plan\.up \? 'charge' : 'income'/.test(oikos) && /if \(plan\.up\) tx\.kind = 'extra';/.test(oikos) && /function isNonCashCredit\(t\) \{ return isOpeningCredit\(t\) \|\| \(!!t && t\.type === 'income' && isBalanceAdjust\(t\)\); \}/.test(oikos) && /if \(!t \|\| t\.type !== 'charge' \|\| t\.period \|\| t\.saldoAjuste === true\) return;/.test(oikos));
    yes('actualizar saldo: el detalle del movimiento muestra motivo, quien y el respaldo, que se lee aparte y solo se pinta si es una imagen', /if \(isBalanceAdjust\(tx\)\) sajLoadDetailImages\(tx\);/.test(oikos) && /\^data:image\\\/\(jpeg\|png\|webp\);base64,/.test(oikos) && /im\.src = d\.image;/.test(oikos));
    yes('actualizar saldo: finanzas.html guarda las imagenes aparte (finanzas_respaldos) con quien y la hora del servidor', /collection\('finanzas_respaldos'\)/.test(fin) && /canSave: SISDEL\.can\('finanzas\.saldos_ajustar'\)/.test(fin) && /createdAt: firebase\.firestore\.FieldValue\.serverTimestamp\(\)/.test(fin));
    yes('actualizar saldo: las reglas exigen privilegio, motivo, respaldo de ese residente, quien y la fecha de hoy; anularlo tambien pide el privilegio', /saldoAjuste', false\) == true \? balanceAdjustOk\(\) :/.test(rules) && /function balanceAdjustOk\(\) \{/.test(rules) && /d\.reason\.size\(\) >= 10/.test(rules) && /finanzas_respaldos\/\$\(d\.respaldoIds\[0\]\)\)\.data\.get\('resiId', ''\) == d\.resiId/.test(rules) && /resource\.data\.get\('saldoAjuste', false\) == true \? pFinanzasSaldosAjustar\(condoId\) :/.test(rules) && /match \/finanzas_respaldos\/\{docId\} \{/.test(rules) && /allow create: if pFinanzasSaldosAjustar\(condoId\) && respaldoOk\(\);/.test(rules));
}
equal('hay 177 privilegios: 35 paraguas y 142 acciones', [P.KEYS.length, roots.length, kids.length], [177, 35, 142]);
yes('el boton "Limpiar Base de Datos" de OIKOS, su funcion y su privilegio ya no existen', !P.KEYS.some((k) => (k.key || k) === 'finanzas.limpiar') && !/clearDB|btn-clear/.test(fs.readFileSync(new URL('../finanzas/index.html', import.meta.url), 'utf8')) && !/clearDB|btn-clear|'limpiar'/.test(fs.readFileSync(new URL('../finanzas-bloqueo.js', import.meta.url), 'utf8')));
yes('solo los paraguas traen roles por defecto', roots.every((i) => Array.isArray(i.roles)) && kids.every((i) => i.roles === undefined));
yes('cada accion cuelga de un paraguas que existe y aparece antes', kids.every((i) => P.KEYS.includes(i.parent) && P.KEYS.indexOf(i.parent) < P.KEYS.indexOf(i.key)));
yes('el arbol tiene como maximo cuatro niveles (paraguas, pantalla, reporte, impresion)', P.ITEMS.every((i) => i.depth <= 3));
yes('una accion es del modulo de su paraguas, salvo vehiculos, plantillas y borrar el historial de la garita', kids.every((i) => i.key.split('.')[0] === i.parent.split('.')[0] || ['vehiculos.ver', 'vehiculos.crear', 'vehiculos.editar', 'vehiculos.eliminar', 'plantillas.gestionar', 'garita.historial_borrar'].includes(i.key)));
equal('asignar privilegios necesita editar usuarios (las reglas piden ambos)', P.itemOf('usuarios.privilegios').requires, ['usuarios.ver', 'usuarios.editar']);
yes('las claves de rondas necesitan ver usuarios (RONDIN lista al personal)', ['rondas.ver', 'rondas.patrullar'].every((k) => P.itemOf(k).requires.includes('usuarios.ver')));
yes('eliminar usuarios necesita ver codigos (el borrado limpia el codigo)', P.itemOf('usuarios.eliminar').requires.includes('usuarios.codigos'));
yes('las dependencias (requires) existen', P.ITEMS.every((i) => (i.requires || []).every((r) => P.KEYS.includes(r))));
yes('ninguna clave se requiere a si misma', P.ITEMS.every((i) => !(i.requires || []).includes(i.key)));
yes('las paginas piden claves que existen', P.PAGES.every((p) => p.role || p.any.every((k) => P.KEYS.includes(k))));
equal('el operador solo trae por defecto recibir mensajes (lo que ya leia) y ninguna pagina', [Object.keys(P.defaultsOf('operador')), P.landing('operador', {})], [['mensajes.recibir'], null]);
yes('las dependencias por defecto se cumplen en cada rol (si tiene X tiene lo que X necesita)',
    P.ROLES.every((role) => keysOn(role).every((k) => (P.itemOf(k).requires || []).every((r) => keysOn(role).includes(r)))));
yes('cada rol que tiene un paraguas recibe todas sus acciones (menos las que empiezan apagadas para ese rol: optIn o solo del administrador)', P.ROLES.every((role) => roots.filter((r) => P.has(role, {}, r.key)).every((r) => P.descendantsOf(r.key).every((c) => P.has(role, {}, c) === !P.explicitFor(c, role)))));
equal('las claves delicadas estan marcadas como sensibles', ['usuarios.privilegios', 'usuarios.codigos', 'finanzas.usar', 'finanzas.residentes_crear', 'finanzas.deshacer', 'rondas.monitoreo_ver', 'rondas.alertas_eliminar', 'auditoria.exportar'].map((k) => !!P.itemOf(k).sensitive), Array(8).fill(true));
yes('sensitiveKeys devuelve solo claves del catalogo', P.sensitiveKeys().length > 20 && P.sensitiveKeys().every((k) => P.KEYS.includes(k)));
yes('los grupos cubren todas las claves una sola vez', (() => { const seen = P.GROUPS.flatMap((g) => g.items.map((i) => i.key)); return seen.length === P.KEYS.length && new Set(seen).size === P.KEYS.length; })());

// Motor de paraguas
console.log('\nParaguas y acciones');
equal('apagar una accion no toca al paraguas ni a las demas', [P.has('admin', { 'usuarios.estadisticas': false }, 'usuarios.estadisticas'), P.has('admin', { 'usuarios.estadisticas': false }, 'usuarios.panel'), P.has('admin', { 'usuarios.estadisticas': false }, 'usuarios.contacto')], [false, true, true]);
equal('sin el paraguas no hay acciones, aunque se las pongan', [P.has('policia', { 'finanzas.pagos_registrar': true }, 'finanzas.pagos_registrar'), P.has('operador', { 'finanzas.pagos_registrar': true }, 'finanzas.pagos_registrar')], [false, false]);
equal('quitar el paraguas apaga todas sus acciones', P.descendantsOf('finanzas.usar').filter((k) => P.has('admin', { 'finanzas.usar': false }, k)), []);
equal('un operador con el paraguas recibe todas sus acciones', P.descendantsOf('rondas.ver').every((k) => P.has('operador', { 'rondas.ver': true }, k)), true);
equal('el operador con el paraguas y una accion apagada la pierde', P.has('operador', { 'rondas.ver': true, 'rondas.panel_ver': false }, 'rondas.panel_ver'), false);
equal('una accion apagada tambien apaga sus hijas', P.has('operador', { 'rondas.ver': true, 'rondas.monitoreo_ver': false }, 'rondas.monitoreo_historial'), false);
equal('childrenOf / descendantsOf / ancestorsOf', [P.childrenOf('rondas.monitoreo_ver'), P.descendantsOf('rondas.panel_ver'), P.ancestorsOf('rondas.reportes_imprimir')], [['rondas.monitoreo_historial'], ['rondas.reportes_ver', 'rondas.reportes_imprimir'], ['rondas.ver', 'rondas.panel_ver', 'rondas.reportes_ver']]);
yes('las acciones de usuarios.privilegios siguen siendo solo de administradores y operadores', P.descendantsOf('usuarios.privilegios').every((k) => !P.has('policia', { [k]: true, 'usuarios.privilegios': true }, k)));
equal('las acciones heredan el rol por defecto de su paraguas (las optIn y las de solo el administrador, para otro rol, no: empiezan apagadas)', roots.every((r) => P.ROLES.every((role) => P.descendantsOf(r.key).every((k) => P.has(role, {}, k) === (P.has(role, {}, r.key) && !P.explicitFor(k, role))))), true);

// Acciones que empiezan apagadas (optIn): "Cargar cuotas por mes" (pedido del dueno, 2026-11-16)
console.log('\nAcciones optIn (empiezan apagadas)');
equal('cargar cuotas por mes es optIn y nadie lo trae por defecto (ni el administrador)', [P.isOptIn('finanzas.cuotas_meses'), P.has('admin', {}, 'finanzas.cuotas_meses'), 'finanzas.cuotas_meses' in P.defaultsOf('admin'), P.has('operador', { 'finanzas.usar': true }, 'finanzas.cuotas_meses')], [true, false, false, false]);
equal('marcado en el usuario si lo tiene (con su paraguas, Modificar saldos), sin el paraguas no', [P.has('admin', { 'finanzas.cuotas_meses': true }, 'finanzas.cuotas_meses'), P.has('operador', { 'finanzas.usar': true, 'finanzas.saldos_modificar': true, 'finanzas.cuotas_meses': true }, 'finanzas.cuotas_meses'), P.has('operador', { 'finanzas.usar': true, 'finanzas.cuotas_meses': true }, 'finanzas.cuotas_meses'), P.has('admin', { 'finanzas.usar': false, 'finanzas.cuotas_meses': true }, 'finanzas.cuotas_meses')], [true, true, false, false]);
equal('toOverrides guarda la optIn solo si esta marcada', [P.toOverrides('admin', Object.keys(P.defaultsOf('admin'))), P.toOverrides('admin', [...Object.keys(P.defaultsOf('admin')), 'finanzas.cuotas_meses'])], [{}, { 'finanzas.cuotas_meses': true }]);
equal('effective y toOverrides van y vuelven con la optIn marcada', (() => { const o = { 'finanzas.cuotas_meses': true }; const e = P.effective('admin', o); return P.toOverrides('admin', Object.keys(e).filter((k) => e[k])); })(), { 'finanzas.cuotas_meses': true });
equal('marcarla a mano trae su paraguas y lo que necesita', (() => { const set = new Set(); P.toggle(set, 'finanzas.cuotas_meses', true); return ['finanzas.cuotas_meses', 'finanzas.usar', 'finanzas.residentes_editar'].map((k) => set.has(k)); })(), [true, true, true]);
equal('ninguna plantilla la trae (ni del sistema ni propia)', [P.TEMPLATES.some((t) => P.templateKeys(t).includes('finanzas.cuotas_meses')), P.templateKeys({ system: false, claves: ['finanzas.usar', 'finanzas.cuotas_meses'] }).includes('finanzas.cuotas_meses')], [false, false]);
// Cuota del mes (pedido del usuario el 2026-12-08: "eliminar boton Cuota del mes y mostrar solo a usuarios a quien se le autorice")
equal('Cuota del mes es optIn: nadie la trae por defecto (ni el administrador ni el operador con Finanzas) y la pantalla la marca aparte', [P.isOptIn('finanzas.cuotas_mes'), P.has('admin', {}, 'finanzas.cuotas_mes'), 'finanzas.cuotas_mes' in P.defaultsOf('admin'), P.has('operador', { 'finanzas.usar': true }, 'finanzas.cuotas_mes'), P.explicitFor('finanzas.cuotas_mes', 'admin')], [true, false, false, false, true]);
equal('Cuota del mes marcada en el usuario si la tiene (con su paraguas Usar el Sistema Financiero), sin el paraguas no', [P.has('admin', { 'finanzas.cuotas_mes': true }, 'finanzas.cuotas_mes'), P.has('operador', { 'finanzas.usar': true, 'finanzas.cuotas_mes': true }, 'finanzas.cuotas_mes'), P.has('operador', { 'finanzas.cuotas_mes': true }, 'finanzas.cuotas_mes')], [true, true, false]);
equal('Cuota del mes: ninguna plantilla la trae, ni el paraguas al marcarlo, y toOverrides la guarda solo marcada', [P.TEMPLATES.some((t) => P.templateKeys(t, 'operador').includes('finanzas.cuotas_mes') || P.templateKeys(t, 'admin').includes('finanzas.cuotas_mes')), (() => { const set = new Set(); P.toggle(set, 'finanzas.usar', true, { children: true }); return set.has('finanzas.cuotas_mes'); })(), P.toOverrides('admin', Object.keys(P.defaultsOf('admin'))), P.toOverrides('admin', [...Object.keys(P.defaultsOf('admin')), 'finanzas.cuotas_mes'])], [false, false, {}, { 'finanzas.cuotas_mes': true }]);
yes('las reglas piden Cuota del mes marcada (childOn), no solo el paraguas', /function pFinanzasCuotasMes\(c\) \{ return pFinanzasUsar\(c\) && childOn\(c, 'finanzas\.cuotas_mes'\); \}/.test(read('firestore.rules')));

// Acciones que solo trae el administrador (autoRoles): finiquitar y eliminar residentes (pedido del dueno, 2026-11-17)
console.log('\nAcciones que solo trae el administrador (autoRoles)');
const AUTO = ['finanzas.residentes_finiquitar', 'finanzas.residentes_eliminar'];
const otherRoles = P.ROLES.filter((r) => r !== 'admin');
const todoOp = new Set(['usuarios.ver', 'mensajes.recibir']);
P.toggle(todoOp, 'finanzas.usar', true, { children: true, role: 'operador' });
equal('finiquitar y eliminar residentes llevan autoRoles ["admin"] y no son optIn', AUTO.map((k) => [P.itemOf(k).autoRoles, P.isOptIn(k), P.itemOf(k).sensitive === true]), [[['admin'], false, true], [['admin'], false, true]]);
equal('el administrador las trae por defecto y el Master siempre', AUTO.map((k) => [P.has('admin', {}, k), k in P.defaultsOf('admin'), P.has('master', {}, k)]), [[true, true, true], [true, true, true]]);
equal('ningun otro rol las trae por defecto ni aunque tenga el paraguas de todo el Sistema Financiero', otherRoles.every((role) => AUTO.every((k) => !(k in P.defaultsOf(role)) && !P.has(role, { 'finanzas.usar': true, 'finanzas.ver': true, 'usuarios.ver': true }, k))), true);
equal('activar el paraguas con todas sus acciones para un operador no las trae', AUTO.map((k) => todoOp.has(k)), [false, false]);
equal('ese operador, con todo lo demas de Finanzas, las tiene apagadas', AUTO.map((k) => P.has('operador', P.toOverrides('operador', todoOp), k)), [false, false]);
equal('el operador conserva el resto de Finanzas (editar residentes, pagos, reportes)', ['finanzas.residentes_editar', 'finanzas.pagos_registrar', 'finanzas.reportes_exportar'].map((k) => P.has('operador', P.toOverrides('operador', todoOp), k)), [true, true, true]);
equal('marcarlas a mano a un operador las enciende (con su paraguas) y se guardan como true', (() => { const set = new Set(todoOp); AUTO.forEach((k) => P.toggle(set, k, true)); const ov = P.toOverrides('operador', set); return [AUTO.map((k) => ov[k]), AUTO.map((k) => P.has('operador', ov, k))]; })(), [[true, true], [true, true]]);
equal('sin el paraguas no valen aunque esten marcadas', AUTO.map((k) => P.has('operador', { 'finanzas.usar': false, [k]: true }, k)), [false, false]);
equal('a un administrador se le pueden quitar (false) y vuelven con su rol; con todo marcado no se guarda nada', [AUTO.map((k) => P.has('admin', { [k]: false }, k)), P.toOverrides('admin', Object.keys(P.defaultsOf('admin'))), (() => { const set = new Set(Object.keys(P.defaultsOf('admin'))); P.toggle(set, AUTO[0], false); return P.toOverrides('admin', set); })()], [[false, false], {}, { 'finanzas.residentes_finiquitar': false }]);
equal('effective y toOverrides van y vuelven en un operador con la accion marcada', (() => { const o = { 'finanzas.usar': true, 'finanzas.residentes_finiquitar': true }; const e = P.effective('operador', o); return P.toOverrides('operador', Object.keys(e).filter((k) => e[k]))['finanzas.residentes_finiquitar']; })(), true);
equal('explicitFor: para el administrador no, para los demas roles si, sin rol si; las optIn siempre', [P.explicitFor(AUTO[0], 'admin'), P.explicitFor(AUTO[0], 'operador'), P.explicitFor(AUTO[0]), P.explicitFor('finanzas.cuotas_meses', 'admin'), P.explicitFor('finanzas.pagos_registrar', 'operador')], [false, true, true, true, false]);
equal('la plantilla Contador (operador) ya no las trae, el administrador delegado si', [AUTO.map((k) => P.templateKeys(P.templateById('sys-contador')).includes(k)), AUTO.map((k) => P.templateKeys(P.templateById('sys-admin-delegado')).includes(k))], [[false, false], [true, true]]);
equal('una plantilla de administrador aplicada a otro rol tampoco las trae', AUTO.map((k) => P.templateKeys(P.templateById('sys-admin-delegado'), 'operador').includes(k)), [false, false]);
equal('una plantilla propia vieja (solo el paraguas) las amplia para un administrador y no para un operador', [AUTO.map((k) => P.templateKeys({ system: false, role: 'admin', claves: ['finanzas.usar'] }).includes(k)), AUTO.map((k) => P.templateKeys({ system: false, role: 'operador', claves: ['finanzas.usar'] }).includes(k)), AUTO.map((k) => P.expandTemplate(['finanzas.usar'], 'admin').includes(k)), AUTO.map((k) => P.expandTemplate(['finanzas.usar']).includes(k))], [[true, true], [false, false], [true, true], [false, false]]);
equal('una plantilla propia que las nombra no se las da a un operador', AUTO.map((k) => P.templateKeys({ system: false, role: 'operador', claves: ['finanzas.usar', ...AUTO] }).includes(k)), [false, false]);
yes('la pantalla de privilegios las trata como "se habilita aparte" para los demas roles (explicitFor con el rol) y ya no usa isOptIn', (() => { const ui = read('privilegios-ui.js'); return !/isOptIn/.test(ui) && /PRIV\.explicitFor\(i\.key, opts\.role\)/.test(ui) && /PRIV\.templateKeys\(tpl, role\)/.test(ui) && /templateKeys\(\{ \.\.\.tpl, claves: tpl\.claves \|\| \[\] \}, form\.role\)/.test(ui) && /role: opts\.role/.test(ui); })());
yes('admin.html pasa el rol al aplicar una plantilla a un usuario nuevo', /PRIV\.toOverrides\(role, PRIV\.templateKeys\(template, role\)\)/.test(read('admin.html')));
yes('OIKOS las protege en las tres capas con su privilegio: pantalla, subida a la nube y reglas', /\^\(openFiniquito\|reactivateResident\|handleFiniquitoSubmit\)/.test(read('finanzas-bloqueo.js')) && /\^deleteResident\\\(/.test(read('finanzas-bloqueo.js')) && /needs\.push\(\['finanzas\.residentes_finiquitar'\]\)/.test(read('finanzas-sync.js')) && /needs\.push\(\['finanzas\.residentes_eliminar'\]\)/.test(read('finanzas-sync.js')) && /pFinanzasResidentesFiniquitar\(condoId\)/.test(read('firestore.rules')) && /pFinanzasResidentesEliminar\(condoId\)/.test(read('firestore.rules')));

// Privilegios de gerente (pedido del dueno, 2026-11-18): eliminar residentes, cambiar la fecha de un pago, modificar saldos,
// cambiar nombres, anular ingresos y egresos y ver claves. Solo los tiene el usuario al que se le marcan
console.log('\nPrivilegios de gerente');
const GER = P.GROUPS.find((g) => g.id === 'gerente');
const GER_KEYS = ['finanzas.residentes_eliminar', 'finanzas.residentes_finiquitar', 'usuarios.vecinos_nombre', 'finanzas.saldos_modificar', 'finanzas.cargos_crear', 'finanzas.cargos_anular', 'finanzas.cuotas_meses', 'finanzas.cuotas_corregir', 'finanzas.saldos_ajustar', 'finanzas.reportes_correcciones', 'finanzas.pagos_fecha', 'finanzas.pagos_anular', 'finanzas.pagos_aplicar', 'finanzas.egresos_anular', 'finanzas.mora_descontar', 'finanzas.reportes_descuentos', 'usuarios.codigos', 'usuarios.eliminar'];
equal('la tarjeta de gerente va primero en la pantalla, con su nota, y trae exactamente lo pedido', [P.GROUPS[0].id, GER.handPicked, !!GER.note, GER.items.map((i) => i.key)], ['gerente', true, true, GER_KEYS]);
yes('cada privilegio de gerente es sensible (menos cuotas por mes, que ya era asi) y lo hacen cumplir las reglas (menos los reportes de descuentos de mora y de correccion de saldos, de pantalla)', GER.items.every((i) => (i.enforce === 'reglas' || i.key === 'finanzas.reportes_descuentos' || i.key === 'finanzas.reportes_correcciones') && (i.sensitive || i.key === 'finanzas.cuotas_meses')));
yes('el motor la procesa al final (sus paraguas estan en otras tarjetas)', GER.items.every((i) => !i.parent || P.KEYS.indexOf(i.parent) < P.KEYS.indexOf(i.key)) && P.KEYS.indexOf('finanzas.usar') < P.KEYS.indexOf('finanzas.saldos_modificar'));
equal('el administrador los trae todos (salvo cuotas por mes, que empieza apagado para todos)', GER_KEYS.filter((k) => !P.has('admin', {}, k)), ['finanzas.cuotas_meses']);
const opAllFin = new Set(['usuarios.ver', 'mensajes.recibir']);
['finanzas.usar', 'usuarios.editar', 'usuarios.panel'].forEach((k) => P.toggle(opAllFin, k, true, { children: true, role: 'operador' }));
equal('un operador con TODO Finanzas y Editar usuarios no tiene ninguno', GER_KEYS.filter((k) => P.has('operador', P.toOverrides('operador', opAllFin), k)), []);
equal('"Marcar todos" (todo lo que no se marca a mano) tampoco los da', (() => { const set = new Set(P.KEYS.filter((k) => P.allowedFor(k, 'operador') && !P.handOnly(k, 'operador'))); return GER_KEYS.filter((k) => P.has('operador', P.toOverrides('operador', set), k)); })(), []);
equal('ni las plantillas de operador, ni una propia que los nombre', [P.TEMPLATES.filter((t) => t.role === 'operador').some((t) => P.templateKeys(t).some((k) => GER_KEYS.includes(k))), P.templateKeys({ system: false, role: 'operador', claves: ['usuarios.ver', 'usuarios.codigos', 'finanzas.usar', 'finanzas.saldos_modificar', 'finanzas.cargos_crear', 'finanzas.pagos_fecha'] }).filter((k) => GER_KEYS.includes(k))], [false, []]);
equal('marcados a mano a un operador si valen y se guardan como true (los paraguas de claves y eliminar tambien)', (() => { const set = new Set(opAllFin); GER_KEYS.forEach((k) => P.toggle(set, k, true)); const ov = P.toOverrides('operador', set); return [GER_KEYS.filter((k) => !P.has('operador', ov, k)), ['finanzas.pagos_fecha', 'finanzas.saldos_modificar', 'usuarios.vecinos_nombre', 'usuarios.codigos'].map((k) => ov[k])]; })(), [[], [true, true, true, true]]);
equal('Modificar saldos es el paraguas de cargos, cuotas por mes, anular cargos y corregir duplicadas: marcarlo trae sus acciones (no las optIn)', [P.childrenOf('finanzas.saldos_modificar'), (() => { const set = new Set(opAllFin); P.toggle(set, 'finanzas.saldos_modificar', true, { children: true, role: 'operador' }); return ['finanzas.cargos_crear', 'finanzas.cargos_anular', 'finanzas.cuotas_corregir', 'finanzas.cuotas_meses'].map((k) => set.has(k)); })()], [['finanzas.cargos_crear', 'finanzas.cargos_anular', 'finanzas.cuotas_meses', 'finanzas.cuotas_corregir'], [true, true, true, false]]);
equal('sin Modificar saldos no vale ninguna de sus acciones aunque esten marcadas', ['finanzas.cargos_crear', 'finanzas.cargos_anular', 'finanzas.cuotas_corregir', 'finanzas.cuotas_meses'].map((k) => P.has('operador', { 'finanzas.usar': true, [k]: true }, k)), [false, false, false, false]);
equal('marcar una accion de saldos marca su paraguas (Modificar saldos)', (() => { const set = new Set(); P.toggle(set, 'finanzas.cargos_crear', true); return set.has('finanzas.saldos_modificar'); })(), true);
equal('a un administrador se le pueden quitar uno por uno', ['finanzas.pagos_fecha', 'finanzas.saldos_modificar', 'usuarios.vecinos_nombre', 'finanzas.pagos_anular'].map((k) => P.has('admin', { [k]: false }, k)), [false, false, false, false]);
equal('quitarle Modificar saldos al administrador le quita cargos y anular cargos', ['finanzas.cargos_crear', 'finanzas.cargos_anular'].map((k) => P.has('admin', { 'finanzas.saldos_modificar': false }, k)), [false, false]);
equal('handOnly: para un operador si, para el administrador no; tambien lo que cuelga de Modificar saldos', [P.handOnly('finanzas.cargos_crear', 'operador'), P.handOnly('finanzas.cargos_crear', 'admin'), P.handOnly('usuarios.codigos', 'operador'), P.handOnly('usuarios.codigos', 'admin'), P.handOnly('finanzas.pagos_registrar', 'operador')], [true, false, true, false, false]);
equal('el Contador ya no trae cargos ni anular (se le marcan aparte); el administrador delegado trae los de gerente de su rol, sin claves', [['finanzas.cargos_crear', 'finanzas.pagos_anular'].map((k) => P.templateKeys(P.templateById('sys-contador')).includes(k)), ['finanzas.pagos_fecha', 'finanzas.saldos_modificar', 'usuarios.vecinos_nombre', 'usuarios.codigos'].map((k) => P.templateKeys(P.templateById('sys-admin-delegado')).includes(k))], [[false, false], [true, true, true, false]]);
yes('la pantalla de privilegios: la tarjeta de gerente se pinta con su nota y su "Marcar todo" si la marca; "Marcar todos" usa handOnly', (() => { const ui = read('privilegios-ui.js'); return /g\.note \? `<p class="pv-card-note">/.test(ui) && /g\.handPicked && !opts\.template \? usable/.test(ui) && /group\.handPicked && !opts\.template/.test(ui) && (ui.match(/!PRIV\.handOnly\(k, (form\.)?role\)/g) || []).length === 2; })());
yes('OIKOS: la fecha del pago la oculta el bloqueo sin el privilegio y la sube solo quien lo tiene; el nombre se bloquea en OIKOS, admin.html y RONDIN', (() => {
    const bloqueo = read('finanzas-bloqueo.js'), sync = read('finanzas-sync.js'), oikos = read('finanzas/index.html'), admin = read('admin.html'), rondin = read('rondin/js/sisdel-api.js');
    return /\[\['pagos_fecha'\], \['#inc-date-wrap'\]\]/.test(bloqueo) && /if \(!can\('usuarios\.vecinos_nombre'\)\)/.test(bloqueo)
        && /\['finanzas\.pagos_fecha'\]/.test(sync) && /needs\.push\(\['usuarios\.vecinos_nombre'\]\)/.test(sync)
        && /id="inc-date-wrap"/.test(oikos) && /date: payDate \|\| new Date\(\)\.toISOString\(\)/.test(oikos)
        && /SISDEL\.can\('usuarios\.vecinos_nombre'\)/.test(admin) && /SISDEL\.can\('usuarios\.vecinos_nombre'\)/.test(rondin);
})());
yes('reglas: la fecha de un pago (incomeDateOk), el nombre de un vecino (vecinoNameOk) y deshacer ya no anula pagos ni egresos', (() => {
    const r = read('firestore.rules');
    return /pFinanzasPagosRegistrar\(condoId\) && incomeDateOk\(\)/.test(r) && /function incomeDateOk\(\) \{[\s\S]*?pFinanzasPagosFecha\(condoId\)/.test(r)
        && /adminNameKept\(\) && vecinoNameOk\(\)/.test(r) && /function vecinoNameOk\(\) \{[\s\S]*?pUsuariosVecinosNombre\(condoId\)/.test(r)
        && /resource\.data\.get\('type', ''\) == 'charge' && undoWindow\('created_at'\) && pFinanzasDeshacer\(condoId\)/.test(r);
})());
// Firestore evalua como maximo 1000 expresiones por peticion: las funciones de una accion (childOk, childOn, childAuto) no
// vuelven a preguntar si es miembro (lo pregunta el paraguas raiz), asi que nunca pueden usarse sueltas
yes('reglas: childOk, childOn y childAuto no repiten isMember y solo se usan detras de su paraguas (pParaguas(c) && childX)', (() => {
    const r = read('firestore.rules');
    const defs = ['childOk', 'childOn', 'childAuto'].map((f) => (r.match(new RegExp(`function ${f}\\([^)]*\\) \\{([\\s\\S]*?)\\n    \\}`)) || [])[1] || 'x');
    const calls = [...r.matchAll(/^.*\b(childOk|childOn|childAuto)\(.*$/gm)].map((m) => m[0]).filter((line) => !/^\s*function child/.test(line));
    return defs.every((body) => body !== 'x' && !/isMember/.test(body)) && calls.length > 50 && calls.every((line) => /^    function p[A-Z]\w*\(c\) \{ return p[A-Z]\w*\(c\) && child(Ok|On|Auto)\(c, '[a-z._]+'(, \[[^\]]*\])?\); \}$/.test(line));
})());

// Descontar mora y su reporte (pedido del dueno, 2026-11-18): en la tarjeta de gerente, solo los trae el administrador (autoRoles)
console.log('\nDescontar mora y su reporte (tarjeta de gerente)');
const DISC = ['finanzas.mora_descontar', 'finanzas.reportes_descuentos'];
equal('estan en la tarjeta de gerente (subgrupo Mora), cuelgan de Usar el Sistema Financiero (no de Modificar saldos), son sensibles y solo los trae el administrador', DISC.map((k) => [P.itemOf(k).group, P.itemOf(k).sub, P.itemOf(k).parent, P.itemOf(k).sensitive === true, P.itemOf(k).autoRoles, P.isOptIn(k)]), [['gerente', 'Mora', 'finanzas.usar', true, ['admin'], false], ['gerente', 'Mora', 'finanzas.usar', true, ['admin'], false]]);
equal('no los da Modificar saldos: se marcan uno por uno', (() => { const set = new Set(todoOp); P.toggle(set, 'finanzas.saldos_modificar', true); return DISC.map((k) => P.has('operador', P.toOverrides('operador', set), k)); })(), [false, false]);
equal('descontar mora la aplican las reglas; el reporte es de pantalla (los datos los protege finanzas.ver)', DISC.map((k) => P.itemOf(k).enforce), ['reglas', 'pantalla']);
equal('el administrador los trae y el Master siempre; un operador con todo Finanzas no', [DISC.map((k) => P.has('admin', {}, k)), DISC.map((k) => P.has('master', {}, k)), DISC.map((k) => todoOp.has(k)), DISC.map((k) => P.has('operador', P.toOverrides('operador', todoOp), k))], [[true, true], [true, true], [false, false], [false, false]]);
equal('marcados a mano a un operador se guardan como true y valen', (() => { const set = new Set(todoOp); DISC.forEach((k) => P.toggle(set, k, true)); const ov = P.toOverrides('operador', set); return [DISC.map((k) => ov[k]), DISC.map((k) => P.has('operador', ov, k))]; })(), [[true, true], [true, true]]);
equal('la pantalla de privilegios los marca "se habilita aparte" para los demas roles', DISC.map((k) => [P.explicitFor(k, 'admin'), P.explicitFor(k, 'operador')]), [[false, true], [false, true]]);
equal('descontar mora arrastra registrar pagos y ver estados de cuenta (la pestana esta en el Ingreso)', P.itemOf('finanzas.mora_descontar').requires, ['finanzas.pagos_registrar', 'finanzas.residentes_estado']);
{
    const rules = read('firestore.rules');
    const sync = read('finanzas-sync.js');
    const bloq = read('finanzas-bloqueo.js');
    const ui = read('finanzas/index.html');
    yes('reglas: el descuento lo crea solo quien puede descontar mora, con residente, cuotas, motivo y su propia cuenta como autor', /\(request\.resource\.data\.get\('type', ''\) == 'mora_discount' && moraDiscountOk\(\)\)/.test(rules) && /function moraDiscountOk\(\) \{[\s\S]*?pFinanzasMoraDescontar\(condoId\)[\s\S]*?d\.moraItems\.size\(\) <= 120[\s\S]*?d\.reason\.size\(\) >= 3[\s\S]*?d\.get\('byId', ''\) == request\.auth\.uid;/.test(rules));
    yes('reglas: anularlo pide descontar mora', /resource\.data\.get\('type', ''\) == 'mora_discount' && pFinanzasMoraDescontar\(condoId\)/.test(rules));
    yes('subida: finanzas-sync.js exige descontar mora para subirlo y para anularlo', /if \(type === 'mora_discount'\) return \[\['finanzas\.mora_descontar'\]\];/.test(sync) && /prev\.type === 'mora_discount' \? \['finanzas\.mora_descontar'\]/.test(sync));
    yes('pantalla: la pestana, su panel y el reporte se ocultan sin su privilegio; anular por tipo', /\[\['mora_descontar'\], \['#inc-tab-descuento', '#inc-pane-descuento'\]\]/.test(bloq) && /\[\['reportes_descuentos'\], \['#rep-tab-mora-discounts', '#disc-report-link'\]\]/.test(bloq) && /type === 'mora_discount' \? 'mora_descontar'/.test(bloq));
    yes('OIKOS: el Ingreso tiene la pestana Descontar mora junto a Pago y Detalle por concepto', (() => { const tabs = ui.slice(ui.indexOf('id="inc-tabs"'), ui.indexOf('id="inc-pane-descuento"')); return ['inc-tab-pago', 'inc-tab-detalle', 'inc-tab-descuento'].every((id) => tabs.includes(`id="${id}"`)) && /onclick="setIncTab\('descuento'\)"/.test(tabs); })());
    yes('OIKOS: la pestana trae la tabla de cuotas con casilla, la suma marcada, el total a descontar y el motivo', ['id="disc-all"', 'id="disc-rows"', 'id="disc-total"', 'id="disc-after"', 'id="disc-amount"', 'id="disc-reason"', 'onclick="applyMoraDiscount()"'].every((x) => ui.includes(x)) && /<th[^>]*>Cuota<\/th>[\s\S]*?>Pendiente<\/th>[\s\S]*?>Vence<\/th>[\s\S]*?>Mora<\/th>[\s\S]*?>A descontar<\/th>[\s\S]*?>Total<\/th>/.test(ui));
    yes('OIKOS: un total se reparte con el motor (los meses mas recientes primero) y lo marcado tambien', /SisdelMora\.discountPlan\(view\.ms, \{ amount:/.test(ui) && /SisdelMora\.discountPlan\(view\.ms, \{ ids: \[\.\.\.disc\.selected\] \}\)/.test(ui));
    yes('OIKOS: el descuento se guarda como mora_discount con sus cuotas, motivo, quien lo hizo y lo que debia antes y despues', /type: 'mora_discount', amount: plan\.total, resiId: String\(r\.id\)/.test(ui) && /moraItems: items, mode:/.test(ui) && /byId: who \? String\(who\.id \|\| ''\) : '', byName:/.test(ui) && /before, after/.test(ui));
    yes('OIKOS: lo que debe resta la mora descontada (tambien la fija) y el descuento no entra en caja ni en el libro del estado de cuenta', /- \(ms\.moraDaily \|\| 0\) \+ \(ms\.moraWaived \|\| 0\)/.test(ui) && /function isCashTx\(t\) \{ return !!t && \(t\.type === 'income' \|\| t\.type === 'expense'\) && !isNonCashCredit\(t\); \}/.test(ui) && !/filter\(t => t\.type !== 'charge'\)/.test(ui) && !/&& t\.type !== 'charge'; \}/.test(ui) && /if \(t\.type === 'mora_discount'\) return false;/.test(ui));
    yes('OIKOS: el reporte Descuentos de mora lista todos (tambien anulados) con motivo y quien lo hizo, y abre el detalle', /function buildMoraDiscountReport\(\)/.test(ui) && /headers: \['Fecha', 'Residente', 'Meses', 'Mora descontada', 'Debía', 'Quedó debiendo', 'Motivo', 'Registró', 'Estado'\]/.test(ui) && /kind: 'tx', txId: t\.id/.test(ui) && /m\.kind === 'tx' && m\.txId/.test(ui));
    yes('finanzas.html le dice a OIKOS quien lo usa (el Master con su id reservado) y abre el reporte desde el panel', /window\.sisdelWho = session\.role === 'master'/.test(read('finanzas.html')) && /owners\|marbetes\|visitas\|mora-discounts\|account-statement/.test(read('finanzas.html')));
    yes('OIKOS carga el motor nuevo (sisdel-mora.js?v=20261209a: la mora se carga el dia 6, la mora al corte y el pago dirigido a un cargo)', ui.includes('sisdel-mora.js?v=20261209a'));
}

// ───────── Copia en las functions ─────────
console.log('\nCopia en las functions');
equal('functions/src/privilegios.js es identico a privilegios.js', read('functions/src/privilegios.js'), read('privilegios.js'));

// ───────── Compatibilidad: los privilegios por defecto de cada rol son el acceso que tenia ─────────
console.log('\nCompatibilidad con los roles de siempre');
// Los 26 privilegios de siempre: el mismo acceso por rol que antes de las acciones
const legacyOn = (role) => sorted(keysOn(role).filter((k) => LEGACY.includes(k)));
equal('admin', legacyOn('admin'), sorted(['usuarios.panel', 'usuarios.ver', 'usuarios.crear', 'guardias.crear', 'usuarios.editar', 'usuarios.eliminar', 'usuarios.codigos', 'usuarios.privilegios', 'mensajes.enviar', 'mensajes.historial', 'visitas.ver', 'visitas.gestionar', 'garita.operar', 'garita.camara', 'panico.ver', 'panico.atender', 'finanzas.ver', 'finanzas.usar', 'rondas.ver', 'rondas.gestionar']));
equal('policia', legacyOn('policia'), sorted(['usuarios.ver', 'visitas.ver', 'garita.operar', 'garita.camara', 'panico.activar', 'panico.ver', 'panico.atender', 'rondas.patrullar']));
equal('supervisor', legacyOn('supervisor'), sorted(['usuarios.ver', 'guardias.crear', 'panico.activar', 'panico.ver', 'panico.atender', 'rondas.ver', 'rondas.gestionar', 'rondas.patrullar']));
equal('auditor', legacyOn('auditor'), sorted(['usuarios.ver', 'mensajes.historial', 'visitas.ver', 'garita.camara', 'panico.ver', 'finanzas.ver', 'rondas.ver', 'auditoria.ver', 'auditoria.exportar']));
equal('vecino', legacyOn('vecino'), sorted(['vecino.visitas', 'vecino.vehiculos', 'panico.activar']));
yes('recibir mensajes es de todos los roles que ya los leian', ['admin', 'policia', 'supervisor', 'auditor', 'vecino', 'operador'].every((r) => P.has(r, {}, 'mensajes.recibir')));
yes('el auditor sigue siendo solo lectura (ningun privilegio de escritura)',
    !keysOn('auditor').some((k) => /\.(crear|editar|eliminar|gestionar|enviar|usar|atender|patrullar|operar|activar|privilegios|codigos|registrar|anular|resolver|asignar|reportar|iniciar|terminar|marcar|rastrear|cancelar|ingreso|verificar|deshacer|limpiar|finiquitar|corregir|estado|pago|compartir|quitar|temporal)$/.test(k)));
yes('solo el admin asigna privilegios por defecto', P.ROLES.filter((r) => P.has(r, {}, 'usuarios.privilegios')).join() === 'admin');
equal('sin privilegios asignados el efectivo es el del rol', P.effective('policia', undefined), P.effective('policia', {}));
equal('un campo vacio o invalido no cambia nada', keysOn('policia', { 'no.existe': true, 'garita.operar': 'si', 'usuarios.ver': null }), keysOn('policia'));
yes('el master lo tiene todo', P.KEYS.every((k) => P.has('master', undefined, k)));

// Destinos del login: iguales a los de siempre
equal('admin va a admin.html', P.landing('admin', {}), 'admin.html');
equal('policia va a garita.html', P.landing('policia', {}), 'garita.html');
// Control Garita (2026-11-23): el escaner manual (lector de pistola) y su configuracion cuelgan de operar la garita
yes('Control Garita: usar el escaner manual y configurar Control Garita son acciones de operar la garita, de pantalla (se guardan en la computadora de la garita)', ['garita.lector', 'garita.configurar'].every((k) => P.itemOf(k).parent === 'garita.operar' && P.itemOf(k).enforce === 'pantalla' && !P.itemOf(k).sensitive));
yes('quien opera la garita (guardia, administrador) las trae por defecto y no pierde nada al publicarlas', ['policia', 'admin'].every((r) => keysOn(r).includes('garita.lector') && keysOn(r).includes('garita.configurar')));
yes('se pueden quitar una por una sin quitar la otra ni la garita', (() => { const on = keysOn('policia', { 'garita.lector': false }); return !on.includes('garita.lector') && on.includes('garita.configurar') && on.includes('garita.operar'); })());
yes('sin entrar a la garita no valen (un paraguas apagado apaga sus acciones)', !keysOn('policia', { 'garita.operar': false, 'garita.lector': true }).includes('garita.lector'));
yes('el garitero de plantilla trae las dos', ['garita.lector', 'garita.configurar'].every((k) => P.templateById('sys-garitero').claves.includes(k)));
// Plantilla PROGRAMA SEGURIDAD (pedido del usuario el 2026-11-28, para una usuaria de oficina): en Residentes de OIKOS solo marbetes, codigos del boton de panico y agregar placas
yes('"Generar el codigo del boton de panico" tiene su privilegio propio: accion de finanzas.usar (la trae todo el que ya usa Finanzas), de pantalla y sin depender de los mensajes', (() => { const it = P.itemOf('finanzas.residentes_panico'); return it.parent === 'finanzas.usar' && it.enforce === 'pantalla' && !it.autoRoles && !it.optIn && (it.requires || []).join() === 'finanzas.residentes_ver' && keysOn('admin').includes(it.key) && P.templateById('sys-contador').claves.includes(it.key); })());
yes('PROGRAMA SEGURIDAD: es una plantilla del sistema para el operador, con ese nombre', (() => { const t = P.templateById('sys-programa-seguridad'); return !!t && t.name === 'PROGRAMA SEGURIDAD' && t.role === 'operador' && t.system === true; })());
const PS = P.templateById('sys-programa-seguridad');
const psOn = P.effective('operador', P.toOverrides('operador', P.templateKeys(PS, 'operador')));
yes('al aplicarla queda con exactamente lo pedido: marbetes, codigos del boton de panico, imprimir, PDF, WhatsApp (exportar) y registrar vehiculos', ['finanzas.usar', 'finanzas.ver', 'finanzas.residentes_ver', 'finanzas.reportes_marbetes', 'finanzas.reportes_exportar', 'finanzas.residentes_panico', 'vehiculos.ver', 'vehiculos.crear', 'usuarios.ver', 'usuarios.contacto'].every((k) => psOn[k]));
yes('y NADA mas de Finanzas: ni mensajes, estado de cuenta, editar, crear, cuotas, pagos, saldos, bancos, otros reportes, tablero ni chat', P.KEYS.filter((k) => k.startsWith('finanzas.')).filter((k) => psOn[k]).sort().join() === ['finanzas.reportes_exportar', 'finanzas.reportes_marbetes', 'finanzas.residentes_panico', 'finanzas.residentes_ver', 'finanzas.usar', 'finanzas.ver'].sort().join());
yes('ni crear visitas, editar ni borrar visitas o vehiculos, ni el historial de la camara, ni claves, ni privilegios de otros', ['visitas.crear', 'visitas.editar', 'visitas.eliminar', 'vehiculos.editar', 'vehiculos.eliminar', 'garita.historial_borrar', 'usuarios.codigos', 'usuarios.privilegios', 'usuarios.crear', 'usuarios.editar', 'usuarios.eliminar', 'finanzas.residentes_contactar', 'finanzas.whatsapp_chat'].every((k) => !psOn[k]));
yes('entra a Finanzas (su pagina de inicio) y no a otras paginas', P.landing('operador', P.toOverrides('operador', P.templateKeys(PS, 'operador'))) === 'finanzas.html' && P.pagesFor('operador', P.toOverrides('operador', P.templateKeys(PS, 'operador'))).map((x) => x.page).join() === 'finanzas.html');
yes('agregar la placa de un vehiculo: el formulario va en la ventana del marbete (sin abrir la ficha ni editar residentes), con el mismo create, aviso de placa de otro vecino y solo con el privilegio de registrar vehiculos', (() => { const o = read('finanzas/index.html'); const b = read('finanzas-bloqueo.js'); return /<div id="mbm-add" class="hidden/.test(o) && /async function marbeteAddVehicle\(event\)/.test(o) && /bridge\.create\(String\(r\.id\), \{ plate: plate/.test(o) && /bridge\.findPlate\(plate\)/.test(o) && /resVehCan\('create'\)/.test(o.slice(o.indexOf('async function marbeteAddVehicle'))) && /addBox\.classList\.toggle\('hidden', !\(bridge && loaded && resVehCan\('create'\)\)\)/.test(o) && /\[\/\^marbeteAddVehicle\\\(\/, \['reportes_marbetes'\]\]/.test(b); })());
yes('el menu de la izquierda de cada residente se esconde si no hay nada que mostrar en el (sin estado de cuenta, mensajes ni chat)', /\[\['residentes_estado', 'residentes_contactar', 'whatsapp_chat', 'comprobantes', 'reportes_morosos'\], \['#residents-table-body button\.drop-btn\[title="Estado de cuenta y mensajes"\]'\]\]/.test(read('finanzas-bloqueo.js')));
// Quien imprime marbetes tambien registra placas y gestiona visitas de un vecino (pedido del usuario el 2026-11-24, operadora de Delco II)
yes('el reporte de marbetes pide ver vehiculos y tambien registrar vehiculos y crear visitas (sin editar ni borrar)', (() => { const r = P.itemOf('finanzas.reportes_marbetes').requires; return ['finanzas.ver', 'vehiculos.ver', 'vehiculos.crear', 'visitas.crear'].every((k) => r.includes(k)) && !r.some((k) => /editar|eliminar|historial_borrar/.test(k)); })());
yes('al marcar el reporte de marbetes a un operador quedan marcados ver, registrar vehiculos y crear visitas, y NADA mas del paraguas de administrar visitas y vehiculos', (() => {
    const set = P.toggle(new Set(), 'finanzas.reportes_marbetes', true, { role: 'operador' });
    const on = (k) => set.has(k);
    return ['vehiculos.crear', 'visitas.crear', 'visitas.gestionar', 'vehiculos.ver', 'finanzas.ver'].every(on)
        && !['visitas.editar', 'visitas.eliminar', 'vehiculos.editar', 'vehiculos.eliminar', 'garita.historial_borrar'].some(on);
})());
yes('guardado como diferencias, esas cinco acciones sensibles quedan en false y se pueden dar una por una', (() => {
    const set = P.toggle(new Set(), 'finanzas.reportes_marbetes', true, { role: 'operador' });
    const o = P.toOverrides('operador', set);
    const eff = P.effective('operador', o);
    return o['visitas.editar'] === false && o['visitas.eliminar'] === false && o['vehiculos.editar'] === false && o['vehiculos.eliminar'] === false && o['garita.historial_borrar'] === false
        && eff['vehiculos.crear'] && eff['visitas.crear'] && !eff['visitas.eliminar'] && !eff['garita.historial_borrar'];
})());
yes('desmarcar "Registrar vehiculos" o "Crear visitas" quita tambien el reporte de marbetes (depende de ellas)', (() => {
    const base = P.toggle(new Set(), 'finanzas.reportes_marbetes', true, { role: 'operador' });
    return !P.toggle(new Set(base), 'vehiculos.crear', false).has('finanzas.reportes_marbetes') && !P.toggle(new Set(base), 'visitas.crear', false).has('finanzas.reportes_marbetes');
})());
// La Central de Monitoreo (antes Control Garita) ya no muestra la franja ni la cifra de vecinos en mora (pedido del usuario el
// 2026-11-25): su privilegio garita.morosos se quito del catalogo. El medallon rojo EN MORA al leer un marbete sigue
yes('Central de Monitoreo: ya no existe el privilegio del aviso de morosos (se quito la franja y la cifra)', !P.ITEMS.some((i) => i.key === 'garita.morosos') && !keysOn('admin').includes('garita.morosos'));
yes('el medallon rojo EN MORA al leer un marbete sigue (no dependia de ese privilegio)', (() => { const g = fs.readFileSync(new URL('../garita.html', import.meta.url), 'utf8'); return /tone: late \? 'late' : 'ok'|const late = resident\.paymentStatus === SISDEL\.PAYMENT_STATUS\.MOROSO/.test(g) && !/garita\.morosos|kpiMorosos|urgentWarnings|viviendas en mora|getUsersByPaymentStatus/.test(g); })());
yes('la plantilla del garitero conserva todo lo de la garita', (() => { const t = P.templateKeys(P.templateById('sys-garitero'), 'policia'); return ['garita.operar', 'garita.lector', 'garita.configurar', 'garita.historial', 'garita.visitas_dia'].every((k) => t.includes(k)); })());
equal('supervisor va a rondin/', P.landing('supervisor', {}), 'rondin/');
equal('auditor va a auditor.html', P.landing('auditor', {}), 'auditor.html');
equal('vecino va a vecino.html', P.landing('vecino', {}), 'vecino.html');
equal('operador sin privilegios no va a ninguna parte', P.landing('operador', {}), null);

// ───────── Sobrescrituras por usuario ─────────
console.log('\nSobrescrituras por usuario');
equal('agregar un privilegio', P.has('policia', { 'finanzas.ver': true }, 'finanzas.ver'), true);
equal('quitar un privilegio del rol', P.has('admin', { 'finanzas.usar': false }, 'finanzas.usar'), false);
equal('lo demas no cambia al quitar uno', P.has('admin', { 'finanzas.usar': false }, 'usuarios.crear'), true);
equal('toOverrides guarda solo las diferencias', P.toOverrides('admin', keysOn('admin').filter((k) => k !== 'finanzas.usar')), { 'finanzas.usar': false });
equal('toOverrides de un conjunto igual al rol es vacio', P.toOverrides('policia', keysOn('policia')), {});
const withKids = (...list) => list.flatMap((k) => [k, ...P.descendantsOf(k)]);
equal('toOverrides del operador son sus paraguas (las acciones vienen con el)', P.toOverrides('operador', withKids('garita.operar', 'usuarios.ver', 'mensajes.recibir')), { 'usuarios.ver': true, 'garita.operar': true });
equal('el operador que no recibe mensajes lo guarda como false (los recibe por defecto)', P.toOverrides('operador', withKids('garita.operar', 'usuarios.ver')), { 'usuarios.ver': true, 'mensajes.recibir': false, 'garita.operar': true });
equal('toOverrides guarda una accion apagada como false', P.toOverrides('operador', ['usuarios.ver', 'garita.operar', 'mensajes.recibir']),
    { 'usuarios.ver': true, 'usuarios.contacto': false, 'usuarios.pagos_ver': false, 'garita.operar': true, 'garita.escanear': false, 'garita.verificar': false, 'garita.ingreso': false, 'garita.salida': false, 'garita.visitas_dia': false, 'garita.lector': false, 'garita.configurar': false });
equal('toOverrides acepta un mapa', P.toOverrides('operador', { 'garita.operar': true, 'usuarios.ver': false, 'mensajes.recibir': true }),
    { 'garita.operar': true, 'garita.escanear': false, 'garita.verificar': false, 'garita.ingreso': false, 'garita.salida': false, 'garita.visitas_dia': false, 'garita.lector': false, 'garita.configurar': false });
{
    const wanted = new Set();
    P.toggle(wanted, 'usuarios.ver', true, { children: true });
    P.toggle(wanted, 'mensajes.enviar', true, { children: true });
    equal('ida y vuelta: las diferencias reproducen el conjunto', sorted(keysOn('auditor', P.toOverrides('auditor', wanted))), sorted([...wanted]));
}
yes('ida y vuelta de cada plantilla del sistema: las diferencias reproducen exactamente su conjunto', P.TEMPLATES.every((t) => {
    const wanted = new Set(P.templateKeys(t));
    const got = keysOn(t.role, P.toOverrides(t.role, wanted));
    // lo que da el rol por defecto (p. ej. recibir mensajes) viene aparte de la plantilla
    return sorted(got.filter((k) => !P.defaultsOf(t.role)[k] || wanted.has(k))).join() === sorted([...wanted]).join();
}));
equal('cleanOverrides descarta claves ajenas y valores que no son booleanos', P.cleanOverrides({ 'garita.operar': false, otra: true, 'usuarios.ver': 1 }), { 'garita.operar': false });

// toOverrides acepta un Set (el editor de privilegios le pasa un Set: un error aqui borraba los privilegios al guardar)
equal('toOverrides con un Set', P.toOverrides('operador', new Set(withKids('usuarios.ver', 'garita.operar', 'mensajes.recibir'))), { 'usuarios.ver': true, 'garita.operar': true });
equal('toOverrides con un Set igual al rol es vacio', P.toOverrides('policia', new Set(keysOn('policia'))), {});
equal('toOverrides con Set, arreglo y mapa dan lo mismo', [P.toOverrides('auditor', new Set(['usuarios.ver'])), P.toOverrides('auditor', { 'usuarios.ver': true })], [P.toOverrides('auditor', ['usuarios.ver']), P.toOverrides('auditor', ['usuarios.ver'])]);
equal('toOverrides no guarda acciones de un paraguas que no se muestra', P.toOverrides('operador', ['rondas.panel_ver', 'mensajes.recibir']), {});

// Privilegios que solo pueden tener ciertos roles
yes('usuarios.privilegios solo es para administradores y operadores', JSON.stringify(P.itemOf('usuarios.privilegios').onlyRoles) === JSON.stringify(['admin', 'operador']));
equal('un guardia no puede tener usuarios.privilegios aunque se lo pongan', P.has('policia', { 'usuarios.privilegios': true }, 'usuarios.privilegios'), false);
equal('un operador si', P.has('operador', { 'usuarios.privilegios': true }, 'usuarios.privilegios'), true);
equal('toOverrides descarta lo que el rol no puede tener', P.toOverrides('policia', [...keysOn('policia'), 'usuarios.privilegios', 'plantillas.gestionar']), {});
equal('allowedFor', [P.allowedFor('usuarios.privilegios', 'vecino'), P.allowedFor('usuarios.privilegios', 'admin'), P.allowedFor('garita.operar', 'vecino'), P.allowedFor('no.existe', 'admin'), P.allowedFor('plantillas.gestionar', 'policia')], [false, true, true, false, false]);
equal('una clave heredada del prototipo no existe', [P.itemOf('constructor'), P.itemOf('__proto__'), P.cleanOverrides({ constructor: true })], [null, null, {}]);

// Dependencias
const set = new Set();
P.toggle(set, 'finanzas.usar', true);
equal('activar finanzas.usar activa lo que necesita', sorted([...set]), sorted(['finanzas.usar', 'finanzas.ver', 'usuarios.ver']));
P.toggle(set, 'usuarios.ver', false);
equal('quitar usuarios.ver quita lo que depende de el', [...set], ['finanzas.ver']);
const acciones = new Set();
P.toggle(acciones, 'finanzas.reportes_libro', true);
equal('activar una accion activa su paraguas y lo que necesita', sorted([...acciones]), sorted(['finanzas.reportes_libro', 'finanzas.usar', 'finanzas.ver', 'usuarios.ver']));
P.toggle(acciones, 'finanzas.usar', false);
equal('quitar el paraguas quita sus acciones (y deja lo que necesitaba)', sorted([...acciones]), sorted(['finanzas.ver', 'usuarios.ver']));
const todo = new Set();
P.toggle(todo, 'finanzas.usar', true, { children: true });
equal('activar el paraguas con { children: true } trae todas sus acciones menos las que se marcan a mano (optIn, de solo el administrador) y lo que cuelga de ellas', P.descendantsOf('finanzas.usar').every((k) => todo.has(k) === !P.handOnly(k)), true);
const sin = new Set(todo);
P.toggle(sin, 'finanzas.residentes_ver', false);
equal('quitar una accion quita las que la necesitan (ver residentes)', ['finanzas.residentes_datos', 'finanzas.residentes_crear', 'finanzas.cuotas_mes'].map((k) => sin.has(k)), [false, false, false]);
equal('expandTemplate amplia una plantilla vieja (solo paraguas) con todas sus acciones (menos las que se marcan a mano y lo que cuelga de ellas)', sorted(P.expandTemplate(['usuarios.ver', 'finanzas.usar', 'finanzas.ver'])), sorted([...withKids('usuarios.ver'), 'finanzas.ver', ...withKids('finanzas.usar')].filter((k) => !P.handOnly(k))));
equal('expandTemplate respeta una plantilla que ya nombra acciones', sorted(P.expandTemplate(['finanzas.usar', 'finanzas.pagos_registrar'])), sorted(['finanzas.usar', 'finanzas.pagos_registrar']));
equal('cascade avisa que se activaria', sorted(P.cascade(new Set(), 'garita.operar', true)), sorted(['usuarios.ver', 'visitas.ver', 'vehiculos.ver']));

// ───────── Paginas ─────────
console.log('\nPaginas');
const secretaria = P.templateById('sys-secretaria');
const secOverrides = P.toOverrides(secretaria.role, secretaria.claves);
equal('la secretaria entra a administracion', P.landing('operador', secOverrides), 'admin.html');
equal('el contador entra a finanzas', P.landing('operador', P.toOverrides('operador', P.templateById('sys-contador').claves)), 'finanzas.html');
equal('el garitero entra a la garita', P.landing('operador', P.toOverrides('operador', P.templateById('sys-garitero').claves)), 'garita.html');
equal('un admin sin panel cae en la garita', P.landing('admin', { 'usuarios.panel': false }), 'garita.html');
equal('un guardia sin garita cae en rondas', P.landing('policia', { 'garita.operar': false }), 'rondin/');
equal('un guardia sin garita ni rondas no tiene a donde ir', P.landing('policia', { 'garita.operar': false, 'rondas.patrullar': false }), null);
equal('las paginas de un admin empiezan por la suya', P.pagesFor('admin', {})[0].page, 'admin.html');
equal('un vecino solo tiene su panel', P.pagesFor('vecino', {}).map((p) => p.page), ['vecino.html']);
equal('un vecino con privilegios extra sigue empezando por su panel', P.pagesFor('vecino', { 'garita.operar': true }).map((p) => p.page), ['vecino.html', 'garita.html']);
equal('quien tiene privilegios de varias paginas las ve todas (admin; Facturar desde el 2026-12-09)', P.pagesFor('admin', {}).map((p) => p.page), ['admin.html', 'garita.html', 'finanzas.html', 'facturar.html', 'rondin/']);
// Ver y reimprimir recibos SAT (pedido del usuario el 2026-12-09): el administrador trae la facturacion; los demas roles no
equal('el administrador trae Ver facturas (y por eso emitir y anular), los demas roles no', [P.has('admin', {}, 'facturas.ver'), P.has('admin', {}, 'facturas.emitir'), P.has('admin', {}, 'facturas.anular'), P.has('operador', {}, 'facturas.ver'), P.has('auditor', {}, 'facturas.ver'), P.has('policia', {}, 'facturas.ver'), P.has('admin', { 'facturas.emitir': false }, 'facturas.emitir')], [true, true, true, false, false, false, false]);
yes('las reglas dejan leer los documentos de la SAT al administrador por su rol', /function pFacturasVer\(c\) \{ return can\(c, 'facturas\.ver', \['admin'\]\); \}/.test(read('firestore.rules')));
yes('el boton Facturar solo sale con la conexion a Digifact cargada (admin, auditor, garita y vecino)', ['admin.html', 'auditor.html', 'garita.html', 'vecino.html'].every((f) => read(f).includes("SISDEL.pruneUnavailablePanels('panelLinks');")) && /function pruneUnavailablePanels\(container\)/.test(read('sisdel-core.js')) && /collection\('fel_config'\)\.doc\('emisor'\)\.get\(\)/.test(read('sisdel-core.js')) && /felAvailable, pruneUnavailablePanels,/.test(read('sisdel-core.js')));

// ───────── Plantillas ─────────
console.log('\nPlantillas del sistema');
yes('cada plantilla tiene nombre, rol valido y claves existentes', P.TEMPLATES.every((t) => t.id && t.name && P.ROLES.includes(t.role) && t.claves.every((k) => P.KEYS.includes(k))));
yes('las plantillas del sistema estan marcadas como tales', P.TEMPLATES.every((t) => t.system === true));
yes('cada plantilla trae el paraguas de cada accion que nombra', P.TEMPLATES.every((t) => t.claves.every((k) => !P.itemOf(k).parent || t.claves.includes(P.itemOf(k).parent))));
yes('ninguna plantilla de operador trae privilegios que un operador no puede tener', P.TEMPLATES.filter((t) => t.role === 'operador').every((t) => t.claves.every((k) => P.allowedFor(k, 'operador'))));
yes('hay plantillas de Sistema Financiero y de rondas', ['sys-cajero', 'sys-auditor-financiero', 'sys-vigilancia-consulta'].every((id) => P.templateById(id)));
yes('el cajero cobra pagos pero no anula ni ve la configuracion', (() => { const k = P.templateById('sys-cajero').claves; return k.includes('finanzas.pagos_registrar') && !k.includes('finanzas.pagos_anular') && !k.some((x) => x.startsWith('finanzas.config')); })());
yes('el auditor financiero no escribe nada', P.templateById('sys-auditor-financiero').claves.every((k) => !/(_registrar|_crear|_editar|_anular|_eliminar|_finiquitar|_corregir|_general|_cuota|_conceptos|deshacer|limpiar|cuotas_)/.test(k)));
{
    const fiscal = P.templateById('sys-fiscalizador');
    const ov = P.toOverrides('vecino', P.templateKeys(fiscal));
    const has = (k) => P.has('vecino', ov, k);
    equal('el fiscalizador es una plantilla de vecino: el vecino sigue siendo vecino', [fiscal.role, fiscal.system, P.landing('vecino', ov)], ['vecino', true, 'vecino.html']);
    yes('el fiscalizador conserva todo lo de su panel de vecino (visitas, vehiculos, contactos, pánico, mensajes)', P.ITEMS.filter((i) => i.defaultRoles.includes('vecino')).every((i) => has(i.key)));
    equal('ademas abre la auditoria y el Sistema Financiero', P.pagesFor('vecino', ov).map((p) => p.page), ['vecino.html', 'auditor.html', 'finanzas.html']);
    yes('todas las claves de la plantilla son validas para un vecino (ninguna queda sin efecto)', P.templateKeys(fiscal).every((k) => has(k)));
    equal('el fiscalizador no escribe nada ni asigna privilegios', ['usuarios.crear', 'usuarios.editar', 'usuarios.eliminar', 'usuarios.codigos', 'usuarios.privilegios', 'guardias.crear', 'mensajes.enviar', 'visitas.gestionar', 'vehiculos.crear', 'finanzas.pagos_registrar', 'finanzas.egresos_registrar', 'finanzas.cargos_crear', 'finanzas.cuotas_mes', 'finanzas.config_cuota', 'finanzas.config_general', 'finanzas.residentes_crear', 'finanzas.residentes_editar', 'finanzas.deshacer', 'finanzas.limpiar', 'rondas.ver', 'garita.operar'].filter(has), []);
    equal('el fiscalizador no ve datos personales en pantalla ni contactos de emergencia', ['usuarios.contacto', 'finanzas.residentes_datos', 'finanzas.residentes_contactar', 'panico.contactos', 'auditoria.exportar_usuarios'].filter(has), []);
    yes('un vecino sin la plantilla no abre ningun panel de reportes', P.pagesFor('vecino', {}).map((p) => p.page).join() === 'vecino.html');
}
yes('la plantilla de vigilancia de consulta no administra ni patrulla', P.templateById('sys-vigilancia-consulta').claves.every((k) => !/(gestionar|patrullar|_crear|_editar|_eliminar|_atender|_resolver|_operar|_registrar|_asignar)/.test(k)));
// Central de Monitoreo sin rondas (pedido del usuario el 2026-11-25): la plantilla de los guardias de la garita
{
    const cm = P.templateById('sys-central-monitoreo');
    const keys = P.templateKeys(cm, 'policia');
    const ov = P.toOverrides('policia', keys);
    const guard = P.KEYS.filter((k) => P.effective('policia', {})[k]);
    yes('Central de Monitoreo: es una plantilla del rol guardia (asi se aplica a los usuarios de garita)', !!cm && cm.role === 'policia' && cm.system === true);
    equal('Central de Monitoreo: es lo del guardia sin rondas ni el boton de panico (que el guardia solo tiene dentro de RONDIN)', keys, guard.filter((k) => !k.startsWith('rondas.') && !k.startsWith('panico.activar') && k !== 'panico.cancelar'));
    equal('Central de Monitoreo: guarda solo las dos diferencias con el guardia de siempre', ov, { 'panico.activar': false, 'rondas.patrullar': false });
    equal('Central de Monitoreo: solo abre la Central de Monitoreo (sin el boton Rondas ni RONDIN)', [P.pagesFor('policia', ov).map((p) => p.page), P.landing('policia', ov)], [['garita.html'], 'garita.html']);
    yes('Central de Monitoreo: conserva toda la garita y las alertas de panico', ['garita.operar', 'garita.lector', 'garita.configurar', 'garita.ingreso', 'garita.salida', 'garita.camara', 'garita.historial', 'visitas.ver', 'panico.ver', 'panico.avisos', 'panico.atender', 'panico.resolver'].every((k) => keys.includes(k)));
    yes('Central de Monitoreo: el guardia de siempre (sin plantilla) sigue con Rondas', P.pagesFor('policia', {}).some((p) => p.page === 'rondin/'));
}
// Guardia RONDIN (pedido del usuario el 2026-11-30: "agregame un guardia RONDIN, tendra boton de panico como parte de sus privilegios")
{
    const gr = P.templateById('sys-guardia-rondin');
    const keys = P.templateKeys(gr, 'operador');
    const ov = P.toOverrides('operador', keys);
    const eff = P.effective('operador', ov);
    yes('Guardia RONDIN: es una plantilla del sistema de operador (la pestana Plantillas la aplica a GUARDIA 1)', !!gr && gr.role === 'operador' && gr.system === true && /bot[oó]n de p[aá]nico/i.test(gr.name));
    equal('Guardia RONDIN: entra directo a Rondas (RONDIN) y a nada mas', [P.pagesFor('operador', ov).map((p) => p.page), P.landing('operador', ov)], [['rondin/'], 'rondin/']);
    yes('Guardia RONDIN: tiene su boton de panico (activar y cancelar el suyo)', eff['panico.activar'] === true && eff['panico.cancelar'] === true);
    yes('Guardia RONDIN: patrulla completo (turno, ronda, puntos, incidentes y ubicacion)', ['rondas.patrullar', 'rondas.patrulla_iniciar', 'rondas.patrulla_terminar', 'rondas.patrulla_marcar', 'rondas.patrulla_rastrear', 'rondas.incidentes_reportar'].every((k) => eff[k] === true));
    yes('Guardia RONDIN: recibe la alarma de panico en Rondas y puede marcarla atendida', eff['panico.ver'] === true && eff['panico.atender'] === true);
    equal('Guardia RONDIN: sin la Central de Monitoreo, la administracion de rondas, cerrar alertas ni los contactos de los familiares', ['garita.operar', 'rondas.ver', 'rondas.gestionar', 'panico.resolver', 'panico.contactos', 'usuarios.panel', 'finanzas.usar', 'usuarios.contacto'].filter((k) => eff[k]), []);
    yes('Guardia RONDIN: RONDIN lo trata como guardia (un operador con Patrullar aparece en la lista de guardias)', /const inRondin = \(u\) => u\.role !== 'operador' \|\| \['rondas\.ver', 'rondas\.gestionar', 'rondas\.patrullar'\]/.test(read('rondin/js/sisdel-api.js')));
    yes('Guardia RONDIN: va justo despues de la Central de Monitoreo en la lista de plantillas', P.TEMPLATES.findIndex((t) => t.id === 'sys-guardia-rondin') === P.TEMPLATES.findIndex((t) => t.id === 'sys-central-monitoreo') + 1);
}
// Un usuario que no puede entrar (2026-11-30: GUARDIA 1 se creo como operador "sin privilegios" y el login lo rechazaba)
{
    const ui = read('privilegios-ui.js');
    const adminHtml = read('admin.html');
    yes('la pantalla de privilegios avisa cuando un usuario no puede entrar (sin ninguna pantalla)', /data-ref="noentry"/.test(ui) && /PRIV\.pagesFor\(role, PRIV\.toOverrides\(role, \[\.\.\.set\]\)\)/.test(ui) && /NO puede entrar al sistema/.test(ui) && /refreshEntry\(\);/.test(ui));
    yes('el aviso sale con el nombre como texto (sin HTML) y sugiere la plantilla Guardia RONDIN', /box\.textContent = /.test(ui) && /«Guardia RONDIN»/.test(ui));
    yes('al crear un operador sin plantilla se dice que no podra entrar', /Sin ninguno NO podrá entrar al sistema\./.test(adminHtml) && /«Guardia RONDIN»/.test(adminHtml));
    yes('admin y master cargan privilegios-ui.js con la misma version', (adminHtml.match(/privilegios-ui\.js\?v=(\w+)/) || [])[1] === (read('master.html').match(/privilegios-ui\.js\?v=(\w+)/) || [])[1]);
}
yes('los ids de las plantillas no se repiten', new Set(P.TEMPLATES.map((t) => t.id)).size === P.TEMPLATES.length);
yes('cada plantilla cumple sus dependencias (salvo las que la plantilla declara aparte en exceptRequires: PROGRAMA SEGURIDAD no da registrar vehiculos ni crear visitas)', P.TEMPLATES.every((t) => t.claves.every((k) => (P.itemOf(k).requires || []).every((r) => t.claves.includes(r) || (t.exceptRequires || []).includes(r)))));
yes('toda plantilla de operador deja entrar a alguna pagina', P.TEMPLATES.filter((t) => t.role === 'operador').every((t) => P.landing('operador', P.toOverrides('operador', t.claves))));
yes('el administrador delegado no asigna privilegios', !P.templateById('sys-admin-delegado').claves.includes('usuarios.privilegios'));
yes('el administrador sin finanzas no tiene finanzas', !P.templateById('sys-admin-sin-finanzas').claves.some((k) => k.startsWith('finanzas.')));
equal('buscar una plantilla propia', P.templateById('mia', [{ id: 'mia', name: 'Mia' }]).name, 'Mia');

// ───────── Reglas de Firestore ─────────
console.log('\nReglas de Firestore');
const rules = read('firestore.rules');
const camel = (key) => 'p' + key.split('.').map((x) => x.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join('')).join('');
// Paraguas: can(c, 'clave', [roles]); acciones: pPadre(c) && childOk(c, 'clave')
const rootWrappers = [...rules.matchAll(/function (p[A-Z]\w*)\(c\) \{ return can\(c, '([a-z._]+)', \[([^\]]*)\]\); \}/g)]
    .map((m) => ({ fn: m[1], key: m[2], roles: m[3].split(',').map((r) => r.trim().replace(/'/g, '')).filter(Boolean) }));
const childWrappers = [...rules.matchAll(/function (p[A-Z]\w*)\(c\) \{ return (p[A-Z]\w*)\(c\) && (childOk|childOn|childAuto)\(c, '([a-z._]+)'(?:, \[([^\]]*)\])?\); \}/g)]
    .map((m) => ({ fn: m[1], parentFn: m[2], check: m[3], key: m[4], roles: m[5] }));
const wrappers = [...rootWrappers, ...childWrappers];
const used = (fn) => (rules.match(new RegExp(`\\b${fn}\\(`, 'g')) || []).length;
yes('las reglas definen can(condoId, clave, roles) y childOk(condoId, clave)', /function can\(condoId, key, roles\)/.test(rules) && /function childOk\(condoId, key\)/.test(rules));
yes('can() lee el mapa privilegios del documento del usuario (leido una sola vez: canWith recibe el documento)', /function can\(condoId, key, roles\) \{\s*return inCondo\(condoId\) && canWith\(condoId, memberDoc\(condoId\), key, roles\);/.test(rules) && /function canWith\(condoId, m, key, roles\) \{\s*return memberOk\(condoId, m\) && m\.get\('privilegios', \{\}\)\.get\(key, m\.get\('role', ''\) in roles\) == true;/.test(rules));
yes('miembro vigente: el condominio con servicio y el usuario activo, con el documento del usuario leido una sola vez', /function memberOk\(condoId, m\) \{\s*return condoDoc\(condoId\)\.get\('active', false\) == true && m\.get\('active', true\) != false;/.test(rules) && /function isMember\(condoId\) \{\s*return inCondo\(condoId\) && memberOk\(condoId, memberDoc\(condoId\)\);/.test(rules) && /function isResident\(condoId\) \{ return inCondo\(condoId\) && residentWith\(condoId, memberDoc\(condoId\)\); \}/.test(rules));
yes('childOk() deja pasar una accion salvo que este apagada (false) en el documento del usuario', /function childOk\(condoId, key\) \{[\s\S]*?get\(key, true\) == true/.test(rules));
yes('childOn() deja pasar una accion optIn solo si esta marcada (true) en el documento del usuario', /function childOn\(condoId, key\) \{[\s\S]*?get\(key, false\) == true/.test(rules));
yes('cada accion optIn usa childOn, cada una con autoRoles childAuto y las demas childOk', childWrappers.every((w) => w.check === (P.isOptIn(w.key) ? 'childOn' : P.itemOf(w.key).autoRoles ? 'childAuto' : 'childOk')));
yes('childAuto() deja pasar a los roles de la lista salvo que se la quiten (false) y a los demas solo si la tienen marcada (true)', /function childAuto\(condoId, key, roles\) \{\s*return autoWith\(memberDoc\(condoId\), key, roles\);/.test(rules) && /function autoWith\(m, key, roles\) \{\s*return m\.get\('privilegios', \{\}\)\.get\(key, m\.get\('role', ''\) in roles\) == true;/.test(rules));
yes('las acciones con autoRoles pasan a las reglas los mismos roles del catalogo (las diez de la tarjeta de gerente que aplican las reglas, la entrega de claves con el QR, definir el presupuesto, las tres de Bancos que aplican las reglas y el marbete general)', childWrappers.filter((w) => P.itemOf(w.key).autoRoles).length === 16 && childWrappers.filter((w) => P.itemOf(w.key).autoRoles).every((w) => JSON.stringify((w.roles || '').split(',').map((r) => r.trim().replace(/'/g, ''))) === JSON.stringify(P.itemOf(w.key).autoRoles)));
yes('cada funcion pXxx usa el nombre de su clave', wrappers.every((w) => w.fn === camel(w.key)));
yes('cada clave de las reglas existe en el catalogo', wrappers.every((w) => P.KEYS.includes(w.key)));
yes('los roles por defecto de las reglas son los del catalogo', rootWrappers.every((w) => JSON.stringify(sorted(w.roles)) === JSON.stringify(sorted(P.itemOf(w.key).roles))));
yes('solo los paraguas llevan roles en las reglas; cada accion usa a su paraguas', rootWrappers.every((w) => !P.itemOf(w.key).parent) && childWrappers.every((w) => P.itemOf(w.key).parent && camel(P.itemOf(w.key).parent) === w.parentFn));
yes('toda clave que dice garantizarse por reglas tiene su funcion en las reglas', P.ITEMS.filter((i) => i.enforce === 'reglas').every((i) => wrappers.some((w) => w.key === i.key)));
yes('toda clave sin funcion en las reglas es solo de pantalla', P.KEYS.filter((k) => !wrappers.some((w) => w.key === k)).every((k) => P.itemOf(k).enforce === 'pantalla'));
const serverSrc = ['functions/src/auth.js', 'functions/src/index.js', 'functions/src/rondas.js', 'functions/src/panico-qr.js', 'functions/src/fel/index.js', 'functions/src/whatsapp-chat.js'].map((f) => { try { return read(f); } catch { return ''; } }).join('\n');
yes('toda funcion de una accion de reglas se usa en alguna regla o la clave la aplica el servidor', childWrappers.every((w) => used(w.fn) > 1 || serverSrc.includes(`'${w.key}'`)));
yes('todo paraguas con funcion se usa en alguna regla o en la de una accion', rootWrappers.every((w) => used(w.fn) > 1));
yes('las reglas ya no preguntan por el rol del usuario para dar acceso (isAdmin, isStaff...)', !/\b(isAdmin|isStaff|isGuard|isSupervisor|isAuditor)\(/.test(rules));
yes('los roles validos de usuarios incluyen al operador', /role in \['vecino', 'policia', 'admin', 'auditor', 'supervisor', 'operador'\]/.test(rules));
yes('con usuarios.crear solo se crean vecinos; guardias con guardias.crear; los demas roles exigen asignar privilegios',
    /role == 'vecino' && pUsuariosCrear\(c\)/.test(rules) && /role == 'policia' && \(pGuardiasCrear\(c\) \|\| \(pUsuariosCrear\(c\) && pUsuariosPrivilegios\(c\)\)\)/.test(rules)
    && /role in \['auditor', 'supervisor', 'admin', 'operador'\] && pUsuariosCrear\(c\) && pUsuariosPrivilegios\(c\)/.test(rules));
yes('quien ve codigos no ve los de administradores y operadores sin asignar privilegios', /pUsuariosCodigos\(resource\.data\.condominioId\)\s*&& \(pUsuariosPrivilegios\(resource\.data\.condominioId\) \|\| resource\.data\.role in \['vecino', 'policia', 'auditor', 'supervisor'\]\)/.test(rules));
yes('borrar codigos exige poder manejar a ese rol', /\(pUsuariosCodigos\(resource\.data\.condominioId\) \|\| pUsuariosEliminar\(resource\.data\.condominioId\)\)\s*&& manageable\(resource\.data\.condominioId, resource\.data\.role\)/.test(rules));
yes('usuarios.privilegios solo lo puede tener un administrador u operador', /get\('usuarios\.privilegios', false\) != true\s*\|\| request\.resource\.data\.role in \['admin', 'operador'\]/.test(rules));
yes('usuarios.eliminar solo borra visitas, vehiculos y expedientes de un usuario que deja de existir', (rules.match(/pUsuariosEliminar\(condoId\) && ownerGone\(/g) || []).length === 4 && /!existsAfter\(/.test(rules));
yes('el master tambien maneja las plantillas de privilegios', /isMaster\(\) \|\| pPlantillasGestionar\(condoId\)\) && request\.resource\.data\.condominioId == condoId/.test(rules) && /allow read: if isMaster\(\) \|\| pUsuariosPrivilegios\(condoId\);/.test(rules));
yes('nadie se cambia sus propios privilegios', /pUsuariosPrivilegios\(condoId\) && userId != request\.auth\.uid/.test(rules));
yes('un codigo nuevo solo apunta a un usuario que se crea en la misma escritura (salvo usuarios.codigos)', /newUserCode\(\)/.test(rules) && /pUsuariosCodigos\(c\) && manageable\(c, codeTargetRole\(\)\)/.test(rules));
yes('el mapa de privilegios de un usuario admite hasta 300 claves (un operador estrecho guarda cerca de cien en false)', /privilegios\.size\(\) <= 300/.test(rules));
// El bloque de funciones pXxx lo genera scripts/generar-reglas-privilegios.mjs: no se edita a mano
let generated = 'fallo';
try { execFileSync('node', [new URL('./generar-reglas-privilegios.mjs', import.meta.url).pathname, '--check'], { stdio: 'pipe' }); generated = 'ok'; } catch (e) { generated = String(e.stdout || e.message); }
equal('el bloque de privilegios de las reglas esta al dia con el catalogo (npm run reglas)', generated, 'ok');
// La tabla de privilegios del README tambien se genera del catalogo
let tableState = 'fallo';
try { execFileSync('node', [new URL('./generar-tabla-privilegios.mjs', import.meta.url).pathname, '--check'], { stdio: 'pipe' }); tableState = 'ok'; } catch (e) { tableState = String(e.stderr || e.message); }
equal('la tabla de privilegios del README esta al dia con el catalogo (node scripts/generar-tabla-privilegios.mjs)', tableState, 'ok');
// Finanzas y Rondas: cada operacion tiene su privilegio en las reglas
yes('Finanzas: cada tipo de movimiento exige su privilegio', ['pFinanzasPagosRegistrar', 'pFinanzasEgresosRegistrar', 'pFinanzasCargosCrear', 'pFinanzasCuotasMes', 'pFinanzasCuotasMeses'].every((fn) => used(fn) > 1));
yes('Finanzas: anular y deshacer son privilegios aparte', ['pFinanzasPagosAnular', 'pFinanzasEgresosAnular', 'pFinanzasCargosAnular', 'pFinanzasCuotasCorregir', 'pFinanzasDeshacer'].every((fn) => used(fn) > 1));
yes('Finanzas: configuracion separada en cuota, datos generales y conceptos', ['pFinanzasConfigCuota', 'pFinanzasConfigGeneral', 'pFinanzasConfigConceptos'].every((fn) => used(fn) > 1));
yes('Finanzas: finiquitar y eliminar residentes son privilegios aparte', used('pFinanzasResidentesFiniquitar') > 1 && used('pFinanzasResidentesEliminar') > 1);
yes('Finanzas: nada se borra, OIKOS anula', (rules.match(/match \/finanzas_(residentes|movimientos|config)\/\{docId\} \{[\s\S]*?allow delete: if false;/g) || []).length === 3);
yes('Rondas: rutas, puntos, asignaciones, alertas, incidentes, drones y patrulla tienen su privilegio', ['pRondasRutasCrear', 'pRondasPuntosCrear', 'pRondasAsignacionesCrear', 'pRondasAlertasAtender', 'pRondasIncidentesResolver', 'pRondasDronesOperar', 'pRondasPatrullaIniciar', 'pRondasPatrullaMarcar', 'pRondasPatrullaRastrear'].every((fn) => used(fn) > 1));
yes('Rondas: ver el mapa en vivo y el historial de ubicaciones son privilegios aparte', used('pRondasMonitoreoVer') > 1 && used('pRondasMonitoreoHistorial') > 1);

// ───────── Paginas y modulos ─────────
console.log('\nPaginas y modulos');
const guard = (file, page) => yes(`${file} pide el privilegio de ${page}`, new RegExp(`requireAuth\\(\\[[^\\]]*\\], '${page.replace('/', '\\/')}'\\)`).test(read(file)));
guard('admin.html', 'admin.html');
guard('garita.html', 'garita.html');
guard('auditor.html', 'auditor.html');
guard('finanzas.html', 'finanzas.html');
guard('vecino.html', 'vecino.html');
yes('master.html sigue entrando por rol', /requireAuth\(\[SISDEL\.ROLES\.MASTER\]\)/.test(read('master.html')));
const sisdelApi = read('rondin/js/sisdel-api.js');
yes('RONDIN decide por privilegios y no por rol', /rondas\.gestionar/.test(sisdelApi) && /rondas\.patrullar/.test(sisdelApi) && !/\['admin', 'supervisor', 'auditor'\]\.includes\(myRole\(\)\)/.test(sisdelApi));
for (const file of ['index.html', 'admin.html', 'garita.html', 'auditor.html', 'vecino.html', 'master.html', 'finanzas.html', 'rondin/index.html']) {
    const html = read(file);
    const core = html.match(/sisdel-core\.js\?v=(\d+[a-z]*)/);
    const cat = html.match(/privilegios\.js\?v=(\d+[a-z]*)/);
    yes(`${file} carga privilegios.js antes que sisdel-core.js y con la misma version`, core && cat && cat[1] === core[1] && html.indexOf('privilegios.js') < html.indexOf('sisdel-core.js'));
}
yes('admin.html carga la pantalla de privilegios', /privilegios-ui\.js/.test(read('admin.html')));
{
    // Configuracion: boton en el encabezado y vista con Usuarios, Privilegios y Plantillas (como en MULTISYS)
    const admin = read('admin.html');
    const ui = read('privilegios-ui.js');
    yes('admin.html tiene el boton Configuracion con icono SVG y sin emojis', /id="btnConfig"[\s\S]*?<svg[\s\S]*?Configuración\s*<\/button>/.test(admin));
    yes('la vista Configuracion tiene sus tres pestanas', ['usuarios', 'privilegios', 'plantillas'].every((t) => new RegExp(`data-cfg="${t}"`).test(admin)) && /id="viewConfig"/.test(admin));
    yes('el panel de siempre queda aparte de la vista Configuracion', /<div id="panelMain">/.test(admin) && /<\/div><!-- \/panelMain -->/.test(admin));
    yes('las pestanas del panel y las de Configuracion no se mezclan', !/querySelectorAll\('\.tab'\)/.test(admin) && (admin.match(/querySelectorAll\('#mainTabs \.tab'\)/g) || []).length === 2);
    const shown = (admin.match(/SISDEL\.canAny\(\[('usuarios\.[a-z]+'(?:, )?)+\]\)/) || [''])[0].match(/usuarios\.[a-z]+/g) || [];
    equal('el boton Configuracion lo ve quien tenga algun paraguas usuarios.* (las acciones cuelgan de ellos)', sorted(shown), sorted(P.ITEMS.filter((i) => i.key.startsWith('usuarios.') && !i.parent).map((i) => i.key)));
    yes('la vista se abre por direccion (#configuracion/pestana)', /#configuracion\(\?:\\\/\(usuarios\|privilegios\|plantillas\|panico\|vecino\)\)\?\$/.test(admin) && /hashchange/.test(admin));
    {
        // Configuracion > Boton de panico (pedido del usuario el 2026-11-20): telefonos de la garita y la PNC y los textos del aviso
        const ui = read('panico-config-ui.js');
        const rules = read('firestore.rules');
        const fnIndex = read('functions/index.js');
        const rondas = read('functions/src/rondas/index.js');
        const prueba = read('functions/src/panico-config.js');
        const def = P.ITEMS.find((i) => i.key === 'panico.configurar');
        yes('boton de panico: privilegio propio del administrador, sensible y en las reglas', !!def && !def.parent && JSON.stringify(def.roles) === '["admin"]' && def.sensitive === true && def.enforce === 'reglas');
        yes('boton de panico: la pestana existe, se abre con su privilegio y con #configuracion/panico', /data-cfg="panico">Botón de pánico</.test(admin) && /<section id="cfgPanico"/.test(admin)
            && /panico: SISDEL\.can\('panico\.configurar'\)/.test(admin) && /'usuarios\.privilegios', 'panico\.configurar', 'vecino\.configurar'\]\);/.test(admin));
        yes('boton de panico: la pagina carga el modulo de los avisos y la pestana', /<script src="panico-avisos\.js\?v=\d{8}[a-z]"><\/script>/.test(admin) && /<script src="panico-config-ui\.js\?v=\d{8}[a-z]"><\/script>/.test(admin)
            && admin.indexOf('panico-avisos.js?v=') < admin.indexOf('panico-config-ui.js?v='));
        yes('boton de panico: salir con cambios sin guardar pregunta (como Privilegios y Plantillas)', /\(panicTab && panicTab\.isDirty\(\)\)/.test(admin));
        yes('boton de panico: con solo este privilegio no se ven Usuarios, Privilegios ni Plantillas', /plantillas: SISDEL\.canAny\(\['usuarios\.panel'/.test(admin) && /\.find\(\(t\) => cfgAllowed\[t\]\)/.test(admin));
        // SISDEL es una constante global de sisdel-core.js, no cuelga de window: con window.SISDEL la pestana no arrancaba en admin.html
        yes('boton de panico: usa la constante SISDEL del nucleo (no window.SISDEL a secas)', /const S = typeof SISDEL !== 'undefined' \? SISDEL : window\.SISDEL;/.test(ui));
        yes('boton de panico: lo escrito se pinta como texto, nunca como HTML', !/innerHTML\s*=(?!\s*''\s*;)/.test(ui) && /textContent/.test(ui));
        // Simulacro del boton de panico (pedido del usuario el 2026-11-23): probarlo sin escribirle a los familiares
        {
            const vecino = read('vecino.html'); const qrPage = read('panico.html'); const core = read('rondas-core.js');
            const banner = read('panico-alertas.js'); const rondin = read('rondin/js/sisdel-api.js'); const qrFn = read('functions/src/panico-qr.js');
            yes('simulacro: el vecino y el QR tienen su boton, avisan antes que no llega a los familiares y no traban el boton grande', /id="btnPanicDrill"/.test(vecino) && /firePanic\(true\)/.test(vecino) && /if \(alert\.simulacro === true\) \{ showDrill\(alert\); return; \}/.test(vecino)
                && /id="pqDrill"/.test(qrPage) && /action: 'alert', simulacro: true/.test(qrPage) && /if \(a\.simulacro === true\) \{ showDrill\(a\); return; \}/.test(qrPage)
                && [vecino, qrPage].every((h) => /if \(!confirm\(SisdelPanicoPrueba\.CONFIRM\)\) return;/.test(h)) && /NO se avisa a sus contactos de emergencia ni a la PNC/.test(read('panico-prueba.js')));
            yes('simulacro: la alerta lleva simulacro: true (portal y QR) y el servidor la cuenta con su tope del dia', /\.\.\.\(simulacro === true \? \{ simulacro: true \} : \{\}\)/.test(core) && /\.\.\.\(data\.simulacro === true \? \{ simulacro: true \} : \{\}\)/.test(qrFn)
                && /if \(isDrill\(alert\)\) \{\s*const slot = await takeDrillSlot\(condoRef, alert\);/.test(rondas));
            yes('prueba (todo sin novedad): la garita la ve en verde y marcada como prueba; RONDIN no la anuncia (no suena su sirena) ni despacha drones', /\.pan-item\.drill \{ background: #047857; animation: none; \}/.test(banner) && /PRUEBA DEL VECINO · TODO SIN NOVEDAD/.test(banner)
                && /const drill = raw\.simulacro === true;\s*if \(drill\) return;/.test(rondin) && /if \(!drill\) dispatchDrone\(p, 'NEIGHBOR'\);/.test(rondin) && /if \(!drill\) dispatchDrone\(p, 'GUARD'\);/.test(rondin));
            // Prueba "todo sin novedad" (pedido del usuario el 2026-11-25): justo debajo del boton de panico, sin sirena, la pantalla de la
            // garita la recibe y la cierra sola, y el vecino ve punto por punto que funciono (panico-prueba.js)
            const prueba = read('panico-prueba.js'); const garitaPage = read('garita.html');
            const order = (h, ids) => ids.every((id, i) => i === 0 || h.indexOf(`id="${ids[i - 1]}"`) < h.indexOf(`id="${id}"`));
            yes('prueba: el boton va justo debajo del boton de panico (portal: despues de la ubicacion y antes de los contactos; QR: antes del estado)', order(vecino, ['panicBtnHost', 'panicGps', 'btnPanicDrill', 'panicStatus', 'btnContacts'])
                && order(qrPage, ['panicBtnHost', 'pqNoGps', 'pqDrill', 'panicStatus']) && [vecino, qrPage].every((h) => />Prueba: todo sin novedad</.test(h)));
            yes('prueba: el portal y el QR cargan panico-prueba.js con la misma version y pintan el resultado con el', [vecino, qrPage].every((h) => h.includes('panico-prueba.js?v=20261218b') && /SisdelPanicoPrueba\.render\(panicStatus,/.test(h)));
            yes('prueba: no suena ninguna sirena (ni unos segundos): solo una alerta real sin atender', !/DRILL_SIREN_MS|drillUntil|want\.drill/.test(banner) && /if \(want\.real\) \{ startSiren\(\); ownSiren = true; \}/.test(banner));
            yes('prueba: solo la pantalla de la garita la recibe y la cierra sola, con las mismas notas que lee el vecino', /autoReceiveTests: true/.test(garitaPage) && !/autoReceiveTests/.test(read('admin.html')) && !/autoReceiveTests/.test(read('finanzas.html'))
                && /SisdelRondas\.attendPanic\(a\.id, AUTO_RECEIVED_NOTE\)/.test(banner) && /SisdelRondas\.resolvePanic\(a\.id, AUTO_CLOSE_NOTE\)/.test(banner)
                && ['AUTO_RECEIVED_NOTE', 'AUTO_CLOSE_NOTE'].every((k) => { const v = (txt) => (txt.match(new RegExp(`const ${k} = '([^']*)'`)) || [])[1]; return !!v(banner) && v(banner) === v(prueba); })
                && /async function attendPanic\(id, notes\)/.test(core));
            yes('prueba: el QR sabe cuando y quien la recibio en la garita y la precision del GPS', /out\.receivedAt = /.test(qrFn) && /out\.receivedBy = /.test(qrFn) && /out\.accuracy = Math\.round\(a\.accuracy\)/.test(qrFn));
            // Respuesta del encargado de la Central a la prueba (pedido del usuario el 2026-12-18): dos botones en la prueba en verde, queda en
            // la alerta (centralReply), las reglas la dejan escribir solo en pruebas y el vecino la ve en su resultado (portal y QR)
            const rulesTxt = read('firestore.rules');
            yes('respuesta a la prueba: la barra de la Central trae "Confirmar: recibido correctamente" e "Informar: no llegaron las coordenadas" solo en la prueba y a quien atiende', /data-reply="\$\{REPLY_RECEIVED\}"/.test(banner) && /data-reply="\$\{REPLY_NO_COORDS\}"/.test(banner)
                && /Confirmar: recibido correctamente/.test(banner) && /Informar: no llegaron las coordenadas/.test(banner) && /const canReply = drill && !options\.readOnly && \['ACTIVE', 'ATTENDED'\]\.includes\(a\.status\)/.test(banner));
            yes('respuesta a la prueba: con la prueba sin coordenadas no se puede confirmar como correcta (el boton se apaga) y "no llegaron" late', /\$\{coords \? '' : ' disabled title=/.test(banner) && /\$\{coords \? '' : ' attn'\}/.test(banner));
            yes('respuesta a la prueba: informar que no llegaron cuando SI traia coordenadas pide confirmar antes', /kind === REPLY_NO_COORDS && hasCoords\(a\) && !confirm\(/.test(banner));
            yes('respuesta a la prueba: la escribe replyToTest (centralReply con quien y cuando; si la prueba seguia sin recibir, tambien la recibe) y rondas-core la exporta', /async function replyToTest\(id, kind, status\)/.test(core) && /centralReply: reply/.test(core) && /byId: uid\(\)/.test(core) && /status === 'ACTIVE' \? \{ status: 'ATTENDED'/.test(core) && /attendPanic, replyToTest, resolvePanic/.test(core));
            yes('respuesta a la prueba: la pantalla cierra sola la prueba a los 5 minutos y 1 minuto despues de la respuesta, no encima del temporizador de antes', /const AUTO_CLOSE_MS = 300000;/.test(banner) && /const REPLY_CLOSE_MS = 60000;/.test(banner) && /replyAt \+ REPLY_CLOSE_MS/.test(banner) && /prev\.due !== due/.test(banner) && /clearTimeout\(t\.timer\)/.test(banner));
            yes('respuesta a la prueba: la barra dice cuando y quien respondio', /Su respuesta al vecino/.test(banner) && /reply\.byName/.test(banner));
            yes('respuesta a la prueba: el vecino la ve como una fila de su resultado (portal y QR) y el QR sigue preguntando hasta que haya respuesta', /key: 'central'/.test(prueba) && /LA CENTRAL CONFIRMÓ/.test(prueba) && /LA CENTRAL INFORMA: NO LLEGÓ SU UBICACIÓN/.test(prueba)
                && /out\.centralReply = \{ kind: r\.kind/.test(qrFn) && /!a\.centralReply && \['ACTIVE', 'ATTENDED'\]\.includes\(a\.status\) && age < SisdelPanicoPrueba\.AUTO_CLOSE_MS/.test(qrPage));
            yes('respuesta a la prueba: las reglas aceptan centralReply solo de quien atiende, en una prueba, con su id y sin campos de mas', /function centralReplyOk\(\)/.test(rulesTxt) && /resource\.data\.get\('simulacro', false\) == true/.test(rulesTxt) && /r\.keys\(\)\.hasOnly\(\['kind', 'at', 'byId', 'byName'\]\)/.test(rulesTxt)
                && /r\.kind in \['recibida', 'sin_coordenadas'\]/.test(rulesTxt) && /r\.byId == request\.auth\.uid/.test(rulesTxt) && /'notes', 'centralReply'\]\)/.test(rulesTxt) && /hasAny\(\['centralReply'\]\) \|\| centralReplyOk\(\)/.test(rulesTxt));
            yes('respuesta a la prueba: en el telefono un aviso grande 30 segundos ("SU MENSAJE FUE RECIBIDO CON ÉXITO") y despues la prueba se cierra sola, sin reiniciar la cuenta con cada novedad', /const REPLY_SHOW_MS = 30000;/.test(prueba) && /SU MENSAJE FUE RECIBIDO CON ÉXITO/.test(prueba)
                && /const noticeSeen = new Map\(\)/.test(prueba) && /seen\.onClose\(\); \}, REPLY_SHOW_MS\)/.test(prueba) && /\.pp-notice-title \{ font-size: clamp\(1\.6rem/.test(prueba));
            yes('respuesta a la prueba: el QR no vuelve a abrir una prueba que se cerro mientras preguntaba', /if \(!current \|\| current\.id !== a\.id\) return;\s*if \(res\.ok && res\.alert\) \{ showAlert\(res\.alert\);/.test(qrPage));
            yes('coordenadas: arriba de "Ver ubicación" un chequesito verde si llegaron y una X roja si no, en la prueba y en la alerta de verdad', /<div class="pan-loc ok">/.test(banner) && /<div class="pan-loc no">/.test(banner) && /Coordenadas recibidas/.test(banner) && /Sin coordenadas/.test(banner)
                && /\.pan-loc\.ok \.pan-loc-mark svg \{ stroke: #16a34a; \}/.test(banner) && /\.pan-loc\.no \.pan-loc-mark svg \{ stroke: #dc2626; \}/.test(banner) && /\.pan-loc \{ display: flex; flex-direction: column;/.test(banner));
            // Sirena de alerta maxima, avisos de la casa y audio de doble via (2026-11-24)
            const sirena = read('sirena.js'); const audio = read('audio-panico.js'); const sw = read('sw-avisos.js'); const fin = read('finanzas.html'); const fnIndex = read('functions/index.js');
            // Central de Monitoreo (2026-11-25): la sirena siempre encendida y a la vista
            const central = read('garita.html');
            const manifestCentral = JSON.parse(read('manifest-monitoreo.webmanifest'));
            yes('Central de Monitoreo: el indicador de la sirena va siempre en el encabezado (verde activa, rojo parpadeando apagada) y reemplaza el boton flotante', /id="chipSirena"/.test(central) && /\.cg-chip\.siren-off \{/.test(central) && /'Sirena activa' : can \? 'Sirena apagada: toque aquí'/.test(central)
                && /soundButton: false/.test(central) && /options\.soundButton === false \? null/.test(banner));
            yes('la sirena se arma sola: al abrir (si el navegador lo deja), con el primer toque o tecla, y se reanuda si el equipo la suspende', /S\.arm\(\);/.test(banner) && /function arm\(\) \{ wake\(\); \}/.test(sirena)
                && /window\.addEventListener\('focus', revive\)/.test(sirena) && /act\.hasBeenActive/.test(sirena) && /ctx\.onstatechange = notify/.test(sirena));
            yes('Configuracion: probar la sirena e instalar la central para que suene sin ningun toque; el aviso no calla la prueba', /id="btnGcfgSirena"/.test(central) && /SisdelSirena\.test\(2000\)/.test(central) && /beforeinstallprompt/.test(central)
                && /function test\(ms = 2000\)/.test(sirena) && /else if \(ownSiren\) \{ stopSiren\(\); ownSiren = false; \}/.test(banner));
            yes('la central se puede instalar como aplicacion (Chrome deja sonar sin toque a una aplicacion instalada) y su pantalla no se apaga sola', /<link rel="manifest" href="manifest-monitoreo\.webmanifest">/.test(central)
                && manifestCentral.start_url === '/garita.html' && manifestCentral.display === 'standalone' && manifestCentral.icons.some((i) => i.sizes === '512x512')
                && /navigator\.wakeLock\.request\('screen'\)/.test(central) && /document\.addEventListener\('visibilitychange', keepScreenOn\)/.test(central));
            yes('Central de Monitoreo: activar la sirena es OBLIGATORIO: mientras no pueda sonar, la pantalla "ACTIVE LA SIRENA" tapa la central (la alerta queda encima) y su boton la activa y la prueba', /id="sirenGate"/.test(central) && /ACTIVAR LA SIRENA/.test(central)
                && /\.siren-gate \{ position: fixed; inset: 0; z-index: 2998;/.test(central) && /document\.getElementById\('sirenGate'\)\.hidden = on \|\| !can \|\| Date\.now\(\) < gateFrom;/.test(central) && /SisdelSirena\.test\(1500\)/.test(central));
            yes('en el iPhone la sirena suena aunque el telefono este en silencio: sesion de reproduccion y un audio mudo en bucle (solo mientras suena la sirena)', /s\.type = 'playback'/.test(sirena) && /keeper\.loop = true;/.test(sirena) && /keeperOn\(\); \/\/ iPhone en silencio/.test(sirena) && /siren = null;\s*keeperOff\(\);/.test(sirena) && /v\.setUint8\(44 \+ i, 128\);/.test(sirena) && /const IS_IOS = /.test(sirena) && /playbackSession\(\);/.test(sirena));
            // 2026-11-25: con la sesion en 'playback' Safari no abre el microfono (InvalidStateError): la central no oia al vecino del QR
            yes('iPhone: la sirena no pisa la sesion "play-and-record" y el microfono la pide antes de abrirse y la devuelve al soltarlo', /s\.type !== 'playback' && s\.type !== 'play-and-record'/.test(sirena)
                && /holdCapture\('vecino'\); \/\/ en el mismo toque[^\n]*\n\s*micPromise = navigator\.mediaDevices\.getUserMedia/.test(read('audio-panico.js'))
                && /holdCapture\(ctl\);[^\n]*\n\s*stream = await navigator\.mediaDevices\.getUserMedia/.test(read('audio-panico.js'))
                && /micStream = null;\n\s*dropCapture\('vecino'\);/.test(read('audio-panico.js')) && /dropCapture\(ctl\);/.test(read('audio-panico.js')));
            yes('la pagina de la garita se llama Central de Monitoreo en el encabezado y en los botones de los demas paneles', /<h1>CENTRAL DE MONITOREO<\/h1>/.test(central) && P.PAGES.find((p) => p.page === 'garita.html').label === 'Monitoreo');
            yes('sirena: suena sin parar mientras haya una alerta real sin atender, con destello; la prueba del vecino no suena; se puede silenciar', /function sirenWanted\(\)/.test(banner) && /a\.simulacro !== true && a\.status === 'ACTIVE' && !silenced\.has\(a\.id\)/.test(banner)
                && /data-mute=/.test(banner) && /class="pan-flash"|className = 'pan-flash'/.test(banner) && /const SisdelSirena = \(\(\) => \{/.test(sirena) && /function start\(\)/.test(sirena));
            yes('sirena: tambien en OIKOS, con los mismos privilegios que el panel', /SISDEL\.can\('panico\.ver'\) && SISDEL\.can\('panico\.avisos'\)\) \{\s*SisdelRondas\.init\(session\);\s*SisdelPanico\.watch\(/.test(fin));
            yes('sirena y audio: los mismos archivos y versiones en la garita, el panel, OIKOS, el portal y el QR', ['garita.html', 'admin.html', 'finanzas.html', 'panico.html'].every((f) => read(f).includes('sirena.js?v=20261209b'))
                && ['garita.html', 'admin.html', 'finanzas.html', 'panico.html', 'vecino.html'].every((f) => read(f).includes('audio-panico.js?v=20261218d')));
            yes('audio: la garita llama ("Escuchar / Hablar") y solo el telefono que envio la alerta contesta solo', /data-call="\$\{esc\(a\.id\)\}"/.test(banner) && /SisdelAudioPanico\.callNeighbor\(/.test(banner)
                && /SisdelAudioPanico\.answerCalls\(/.test(vecino) && /SisdelAudioPanico\.answerCalls\(/.test(qrPage) && /a\.mine === true && \['ACTIVE', 'ATTENDED'\]\.includes\(a\.status\)/.test(qrPage)
                && /panicAudio/.test(fnIndex));
            // 2026-11-25: "ahora si escucho al vecino pero el no me escucha a mi". La llamada es de DOBLE VIA desde que conecta: el
            // microfono de la central va abierto (antes cerrado hasta tocar "Hablar") y el boton lo silencia; la central ve sus barras
            yes('audio: doble via desde que conecta: el microfono de la central va abierto y el boton lo silencia', /talking: true,/.test(audio) && /t\.enabled = ctl\.talking; \}\); \/\/ abierto desde el principio/.test(audio)
                && !/t\.enabled = false; \}\); \/\/ primero solo se escucha/.test(audio) && /Silenciar mi micrófono/.test(banner) && /Abrir mi micrófono \(el vecino NO le oye\)/.test(banner)
                && /SU micrófono está SILENCIADO: el vecino NO le oye/.test(audio) && /class="talk-on" data-talk="1" disabled>Silenciar mi micrófono</.test(banner));
            yes('audio: la central ve cuanto sonido da su microfono y cuanto llega del vecino, y si su microfono no da sonido', /onLevel: \(\{ me, neighbor \}\) =>/.test(banner) && /pan-call-bar me/.test(banner) && /pan-call-bar them/.test(banner)
                && /function meterOf\(ctx, stream\)/.test(audio) && /SU micrófono está abierto pero NO da sonido/.test(audio) && /SILENT_MIC_MS/.test(audio));
            yes('audio: el telefono dice si la voz de la central esta SONANDO alla y la central lo ve', /dc\.send\(JSON\.stringify\(\{ mic: hasMic, hear: hearing\(\) \}\)\)/.test(audio) && /audioEl\.addEventListener\('playing', tellMic\)/.test(audio)
                && /el teléfono del vecino todavía NO deja sonar su voz/.test(audio) && /audioEl\.muted = false;\s*audioEl\.volume = 1;/.test(audio));
            yes('audio: cada lado manda su diagnostico de la llamada al registro (panicAudio diag), sin guardar nada', /call\('diag', \{ callId, diag: \{ side: 'central'/.test(audio) && /call\('diag', \{ callId: id, diag: \{ side: 'vecino'/.test(audio)
                && /if \(action === 'diag'\) \{\s*if \(!call \|\| call\.callId !== data\.callId\) return \{ ok: true \};\s*log\('ok', \{ callId: call\.callId, diag: cleanDiag\(data\.diag\) \}\);/.test(read('functions/src/panico-audio.js')));
            // "HABLAR A CENTRAL DE MONITOREO" (2026-11-25): el microfono ya no se pide solo al enviar la alerta, sino al tocar el boton
            yes('el telefono del vecino ya no pide el microfono solo al enviar la alerta: lo pide el boton "PRESIONE PARA HABLAR" (portal y QR)', !/SisdelAudioPanico\.prepareMic\(\)/.test(vecino) && !/SisdelAudioPanico\.prepareMic\(\)/.test(qrPage)
                && [vecino, qrPage].every((pg) => /id="panicTalk"/.test(pg) && /<b data-talk-label>ACTIVAR PARA HABLAR<\/b>/.test(pg) && /id="panicTalkNote"/.test(pg) && /talk\.callState\(state, info\)/.test(pg) && /function paintAudio\(state, text, info\)/.test(pg) && /\.show\(call, \{ key: /.test(pg))
                && /function talkButton\(\{ button, note, unlock, onVisible \}\)/.test(audio) && /const stream = await prepareMic\(\);/.test(audio) && /mine\('want', \{ mic: true \}\)/.test(audio) && /mine\('want', \{ mic: false, micError, micMs, ua:/.test(audio) && /micError = data\.mic === true \? '' : String\(data\.micError/.test(read('functions/src/panico-audio.js')) && /Su iPhone tiene el micrófono DENEGADO y ni siquiera pregunta/.test(audio));
            // La central no oia al vecino (2026-11-25): el telefono no habia dado el microfono y la central decia "escucha lo que pasa"
            yes('audio: el telefono del vecino siempre manda su linea (en silencio sin microfono) y el microfono entra despues en la misma llamada', /function silentLine\(\)/.test(audio) && /sender = pc\.addTrack\(silent\.track, silent\.stream\)/.test(audio)
                && /sender\.replaceTrack\(track\)/.test(audio) && /micListeners\.forEach/.test(audio) && /micListeners\.add\(onMic\)/.test(audio) && /micListeners\.delete\(onMic\)/.test(audio));
            yes('audio: el telefono le dice a la central si tiene microfono (canal de datos) y la central lo dice en pantalla, en ambar sin el', /pc\.createDataChannel\('sisdel-audio'\)/.test(audio) && /dc\.send\(JSON\.stringify\(\{ mic: hasMic, hear: hearing\(\) \}\)\)/.test(audio)
                && /NO dio permiso al micrófono: usted todavía no lo escucha/.test(audio) && /box\.classList\.toggle\('nomic'/.test(banner) && /\.pan-call\.nomic \{/.test(banner));
            yes('la barra de la central no se traba cuando el vecino pide hablar ("first" vuelve a existir: la lectura fallaba)', /let first = true;/.test(banner) && /handleTests\(list\);\s*first = false;/.test(banner) && /if \(!first && !S\.playing\(\)\) beep\(\);/.test(banner));
            // Prueba en un iPhone (2026-11-25): no se oyo en ningun lado y el boton no hacia nada; poco texto con la alerta abierta
            yes('audio: al contestar solo NO se pide el microfono (se usa si ya lo dio o si el navegador dice que esta permitido); solo lo pide el toque', /const stream = await micIfAllowed\(\);/.test(audio) && /async function micIfAllowed\(\)/.test(audio) && /st\.state === 'granted'/.test(audio));
            yes('audio: el toque hace sonar a la central (Safari no la deja sonar sin un toque) y, si Safari ya nego el microfono, ofrece recargar la pagina', /unlock\(\) \{/.test(audio) && [vecino, qrPage].every((pg) => /unlock: \(\) => \{ if \(audioCtl\) audioCtl\.unlock\(\); \}/.test(pg))
                && /Recargar la página y volver a intentar/.test(audio) && /onBlocked\(\)/.test(audio));
            yes('audio: con el microfono abierto el boton dice MICROFONO ACTIVO en verde, con barras que se mueven con la voz', /'MICRÓFONO ACTIVO'/.test(audio) && /createMediaStreamSource\(micStream\)/.test(audio) && /\.panic-talk\[data-state="live"\]/.test(audio) && /class="ap-wave w3"/.test(audio) && /'TRANSMITIENDO'/.test(audio) && /border-bottom: 7px solid/.test(audio));
            yes('con la alerta abierta solo quedan el boton de panico, su estado y "PRESIONE PARA HABLAR", justo debajo del boton de panico', /body\.vec-alert-open \.welcome-hero/.test(vecino) && /body\.vec-alert-real #panicStatus/.test(vecino) && /body\.pq-alert-open \.pq-top/.test(qrPage) && /body\.pq-alert-real #panicStatus/.test(qrPage) && /body\.pq-alert-open #pqDrill/.test(qrPage)
                && [vecino, qrPage].every((pg) => /id="panicBtnHost"[^>]*><\/div>\s*<!-- SISDEL: "ACTIVAR PARA HABLAR"[\s\S]*?-->\s*<button type="button" class="panic-talk" id="panicTalk"/.test(pg)));
            yes('audio: en linea sin microfono el boton sigue a la vista y, si el telefono lo bloquea, dice como desbloquearlo segun el telefono', /button\.hidden = !vis;/.test(audio) && /oncall: \['ACTIVAR PARA HABLAR'/.test(audio) && /function showMicHelp\(text, code, reload\)/.test(audio)
                && /function micHelp\(error\)/.test(audio) && /Configuración del sitio web > Micrófono > Permitir/.test(audio) && /Permisos > Micrófono > Permitir/.test(audio));
            // ACTIVAR PARA HABLAR, 5 minutos y la X (pedido del usuario el 2026-12-18)
            yes('ACTIVAR PARA HABLAR se ve 5 minutos desde que se presiono el boton (o se creo la alerta) y despues se oculta solo, con la cuenta a la vista', /const TALK_MS = 5 \* 60 \* 1000;/.test(audio)
                && /return Date\.now\(\) < until \|\| button\.dataset\.state === 'live';/.test(audio) && /Se oculta solo en \$\{Math\.floor\(secs \/ 60\)\}/.test(audio) && /ticker = setInterval\(paint, 1000\)/.test(audio)
                && /const since = Number\(o\.since\) > 0 && Number\(o\.since\) <= now \? Number\(o\.since\) : now;/.test(audio)
                && /const pressedAt = Date\.now\(\);/.test(vecino) && /followPanic\(saved\.id, pressedAt\)/.test(vecino) && /followPanic\(a\.id, Date\.parse\(a\.createdAt\)\)/.test(vecino) && /talkUi\(\)\.show\(call, \{ key: alertId, since \}\)/.test(vecino)
                && /talkPressed\.set\(res\.alert\.id, pressedAt\)/.test(qrPage) && /since: talkPressed\.get\(a\.id\) \|\| Date\.parse\(a\.createdAt\) \|\| Date\.now\(\)/.test(qrPage));
            yes('ACTIVAR PARA HABLAR trae una X para cerrarlo (fuera del boton): se recuerda por alerta, apaga el microfono y no se puede cerrar en una llamada', /closeBtn\.className = 'ap-talk-close';/.test(audio) && /aria-label', 'Cerrar el botón para hablar'/.test(audio)
                && /if \(!call \|\| inCall \|\| button\.dataset\.state === 'asking'\) return;\s*closed = true;\s*rememberTalkClosed\(key\);\s*if \(micLive\(\)\) releaseMic\(\);/.test(audio) && /closed = talkWasClosed\(key\);/.test(audio)
                && /if \(inCall \|\| button\.dataset\.state === 'asking'\) return true;\s*if \(closed\) return false;/.test(audio) && /closeBtn\.hidden = !vis \|\| inCall \|\| st === 'asking';/.test(audio) && !/<svg[^>]*>[^<]*&times;/.test(audio));
            yes('en la prueba, cerrado el boton para hablar salen "Terminar la prueba" y "Listo"; Listo ya no vuelve a abrir esa prueba', /body\.vec-alert-open\.vec-talk-on \.pp-actions/.test(vecino) && /body\.pq-alert-open\.pq-talk-on \.pp-actions/.test(qrPage)
                && /onVisible: \(v\) => document\.body\.classList\.toggle\('vec-talk-on', v\)/.test(vecino) && /onVisible: \(v\) => document\.body\.classList\.toggle\('pq-talk-on', v\)/.test(qrPage)
                && /onClose: \(\) => \{ drillDismissed = alert\.id;/.test(vecino) && /if \(alert && alert\.simulacro === true && alert\.id === drillDismissed\) \{ focusAlert\(null\); return; \}/.test(vecino));
            yes('la central ve "PIDE HABLAR" y su "Escuchar / Hablar" late en amarillo hasta que llama; suenan unos tonos si la sirena no suena', /function wantsToTalk\(a\)/.test(banner) && /PIDE HABLAR/.test(banner) && /\$\{wants \? ' class="want"' : ''\}/.test(banner)
                && /calledWant\.set\(a\.id, a\.audioWant\.at\)/.test(banner) && /if \(!first && !S\.playing\(\)\) beep\(\);/.test(banner));
            yes('avisos de la casa: el QR los activa con su propio registro (alcance /panico) y el aviso de panico se queda hasta tocarlo y abre el boton', /register\('sw-avisos\.js', \{ scope: '\.\/panico' \}\)/.test(qrPage) && /if \(p\.kind === 'panico'\) options\.vibrate/.test(sw)
                && /event\.notification\.data\.kind === 'panico'/.test(sw) && /if \(a\.mine === false && a\.simulacro !== true\) \{ showHouse\(a\); return; \}/.test(qrPage));
            yes('simulacro: los mismos scripts en todas las paginas (rondas-core, panico-alertas)', ['index.html', 'vecino.html', 'garita.html', 'admin.html', 'panico.html', 'finanzas.html'].every((f) => read(f).includes('rondas-core.js?v=20261218a'))
                && ['garita.html', 'admin.html', 'finanzas.html'].every((f) => read(f).includes('panico-alertas.js?v=20261218b')));
            // Pedido del usuario el 2026-11-30: arriba de las alertas, el nombre del condominio en letras grandes (las alertas una linea abajo)
            yes('alertas: el nombre del condominio en grande arriba de las alertas, escapado, con Minimizar en la misma franja',
                /\.pan-head \.pan-condo \{[^}]*font-size: clamp\(1\.3rem, 3\.6vw, 2\.3rem\)[^}]*font-weight: 900/.test(banner)
                && /<div class="pan-head\$\{onlyTests \? ' drill' : ''\}"><div class="pan-condo">\$\{esc\(condo\)\}<\/div><button class="pan-pill pan-min" data-minimize="1">Minimizar<\/button><\/div>/.test(banner)
                && /bar\.innerHTML = head \+ alerts\.map/.test(banner)
                && ['admin.html', 'finanzas.html'].every((f) => /SisdelPanico\.watch\(\{[^}]*condoName: session\.condominioName/.test(read(f))));
            // En la Central de Monitoreo el nombre esta fijo arriba TODO EL TIEMPO (2026-11-30, "ese nombre se debe mantener todo el tiempo"):
            // con textContent, la barra de alertas y las ventanas empiezan debajo y la barra no lo repite
            {
                const g = read('garita.html');
                yes('Central de Monitoreo: el nombre del condominio fijo arriba todo el tiempo, con las alertas, la sirena y las ventanas debajo',
                    /<div class="cg-band" id="cgBand" hidden role="banner"><b id="cgBandName"><\/b><\/div>/.test(g)
                    && /document\.getElementById\('cgBandName'\)\.textContent = session\.condominioName/.test(g)
                    && /\.cg-band \{ position: fixed; top: 0;[^}]*z-index: 3001/.test(g)
                    && /body\.cg-banded \.modal-overlay, body\.cg-banded \.siren-gate, body\.cg-banded \.lov \{ top: var\(--cg-band-h, 0px\); \}/.test(g)
                    && /setProperty\('--pan-top', h \+ 'px'\)/.test(g) && /\.pan-bar \{ position: fixed; top: var\(--pan-top, 0px\);/.test(banner)
                    && !/SisdelPanico\.watch\(\{[^}]*condoName/.test(g) && /onChange: \(list\) => cgBand\.classList\.toggle\('alerta'/.test(g));
            }
        }
        yes('boton de panico: la vista previa usa el MISMO modulo que el servidor', /A\(\)\.staffMessage\(/.test(ui) && /A\(\)\.familyMessage\(/.test(ui) && /require\('\.\/avisos'\)/.test(rondas));
        yes('boton de panico: guarda quien lo cambio y prueba solo lo guardado', /updatedBy: \{ id: session\.userId/.test(ui) && /btnTest\.disabled = dirty \|\| !savedPhonesCount/.test(ui) && /httpsCallable\('testPanicNotice'\)/.test(ui));
        yes('boton de panico: el interruptor de los vecinos pide su propio privilegio y escribe como RONDIN', /S\.can\('rondas\.ajustes_panicovecinos'\)/.test(ui) && /company_id: condoId, neighbor_panic_enabled: next \? 1 : 0/.test(ui));
        // 2026-12-01 (pedido del usuario): el interruptor se MOVIO de Rondas > Configuracion a esta pestana, arriba de todo
        yes('boton de panico: «Vecinos usarán botón de pánico» va ARRIBA DE TODO en la pestaña, como interruptor (SÍ / NO) que se ve aunque no se pueda cambiar',
            /root\.append\(switchCard, intro, phonesCard, msgCard, prevCard, actions\);/.test(ui) && /text: 'Vecinos usarán botón de pánico'/.test(ui)
            && /role: 'switch', 'aria-checked': 'false'/.test(ui) && /switchBtn\.setAttribute\('aria-checked', neighborOn \? 'true' : 'false'\)/.test(ui)
            && /switchLabel\.textContent = neighborOn \? 'SÍ' : 'NO'/.test(ui) && /switchBtn\.disabled = !canSwitch;/.test(ui) && /id: 'pcNeighborNoPriv'/.test(ui) && !/switchBtn\.style\.display = canSwitch/.test(ui));
        {
            const rapp = read('rondin/js/app.js');
            const cfgPage = rapp.slice(rapp.indexOf('async page_config() {'), rapp.indexOf('async toggleNeighborPanic(enabled) {'));
            yes('Rondas > Configuración ya no tiene el interruptor: dice si está activado, que se cambia en Configuración > Botón de pánico y lleva ahí a quien puede',
                cfgPage.length > 0 && !/id="cfg-panic-toggle"/.test(cfgPage) && !/toggleNeighborPanic\(/.test(cfgPage) && /id="cfg-panic-state"/.test(cfgPage)
                && /Administración &gt; Configuración &gt; Botón de pánico/.test(cfgPage) && /href="\.\.\/admin\.html#configuracion\/panico"/.test(cfgPage)
                && /S\.can\('panico\.configurar'\) && \(session\.role === 'master' \|\| S\.PRIV\.canEnter\(session\.role, session\.privilegios, adminPage\)\)/.test(cfgPage));
        }
        {
            const item = P.ITEMS.find((i) => i.key === 'rondas.ajustes_panicovecinos');
            const cfg = P.ITEMS.find((i) => i.key === 'panico.configurar');
            yes('el privilegio del interruptor dice para qué es y dónde está (la clave y su lugar en las reglas no cambian)', item.label === 'Activar o apagar el botón de pánico de los vecinos'
                && /Configuración > Botón de pánico/.test(item.description) && item.parent === 'rondas.gestionar' && item.enforce === 'reglas'
                && /pide además «Activar o apagar el botón de pánico de los vecinos»/.test(cfg.description));
        }
        yes('boton de panico: las reglas piden el privilegio, revisan cada campo y no dejan borrar', /match \/panico_config\/\{docId\} \{/.test(rules) && /allow read: if docId == 'general' && \(isMaster\(\) \|\| pPanicoConfigurar\(condoId\)\);/.test(rules)
            && /allow create, update: if pPanicoConfigurar\(condoId\) && panicConfigOk\(\);/.test(rules) 
            && /get\('updatedBy', \{\}\)\.get\('id', ''\) == request\.auth\.uid/.test(rules) && /'phones', 'notifyStaff', 'staffTitle', 'staffNote', 'familyNote', 'signature', 'updatedAt', 'updatedBy'/.test(rules));
        yes('boton de panico: cada alerta lee la configuracion del condominio', /collection\('panico_config'\)\.doc\('general'\)/.test(rondas) && /config: panicConfig/.test(rondas));
        yes('boton de panico: la prueba pide el privilegio, tiene tope y solo va a los telefonos guardados', /privilegios\.has\(.*'panico\.configurar'\)/.test(prueba) && /rateLimit\.isBlocked\('panico-prueba'/.test(prueba)
            && /for \(const p of cfg\.phones\)/.test(prueba) && !/request\.data\.(phone|phones|to)/.test(prueba));
        yes('boton de panico: la funcion de prueba y la bitacora estan publicadas', /testPanicNotice/.test(fnIndex) && /auditPanicConfig/.test(fnIndex));
    }
    yes('Configuracion reutiliza la lista, Agregar Usuario y el editor (sin duplicarlos)', /async function openNewUser\(\)/.test(admin) && /btnCfgNewUser'\)\.addEventListener\('click', openNewUser\)/.test(admin)
        && /mountPrivilegesTab\(/.test(admin) && /mountTemplatesTab\(/.test(admin) && (admin.match(/const userRow = /g) || []).length === 1);
    yes('Configuracion sin privilegios usuarios.privilegios queda en solo lectura', /readOnly: !caps\.privilegios/.test(admin) && /canManage: caps\.privilegios/.test(admin));
    yes('privilegios-ui.js ofrece el editor en linea, la ventana y las pestanas', /return \{ renderMatrix, mountEditor, openEditor, mountPrivilegesTab, mountTemplatesTab,/.test(ui));
    yes('la ventana del escudo usa el mismo editor en linea', /const editor = mountEditor\(overlay\.querySelector/.test(ui));
    yes('Marcar todos y Limpiar en el editor y en las plantillas', (ui.match(/data-act="all">Marcar todos/g) || []).length >= 2 && (ui.match(/data-act="none">Limpiar/g) || []).length >= 2);
    yes('las plantillas del sistema son de solo lectura y se duplican', /Duplicar como plantilla propia/.test(ui) && /Plantillas del sistema|Plantilla del sistema: solo se puede ver/.test(ui));
    yes('plantillas: "Aplicar a todos" aplica la plantilla a cada usuario de su rol (menos uno mismo), salta a quien ya la tiene y la deja guardada en la lista', /data-act="applyAll"/.test(ui) && /kind === 'applyAll'/.test(ui)
        && /const pending = plan\.filter\(\(x\) => x\.changes > 0\);/.test(ui) && /x\.user\.privilegios = privilegios;/.test(ui) && /if \(applyAllButton\) applyAllButton\.disabled = changed;/.test(ui));
    yes('privilegios-ui.js sube de version en admin.html y master.html por igual', (() => {
        const a = admin.match(/privilegios-ui\.js\?v=(\w+)/); const m = read('master.html').match(/privilegios-ui\.js\?v=(\w+)/);
        return a && m && a[1] === m[1];
    })());
}
{
    // Panel de Reportes del administrador (admin.html + reportes-ui.js) y salidas de la garita
    const admin = read('admin.html');
    const rp = read('reportes-ui.js');
    const garita = read('garita.html');
    const core = read('sisdel-core.js');
    const fin = read('finanzas.html');
    const oikos = read('finanzas/index.html');
    yes('admin.html tiene el boton Reportes junto a Configuracion, con icono SVG y sin emojis', /id="btnReports"[\s\S]*?<svg[\s\S]*?Reportes\s*<\/button>\s*<button class="btn btn-ghost btn-sm head-btn" id="btnConfig"/.test(admin));
    // Pedido del usuario el 2026-11-18: el texto de la fila del encabezado un 30 % mas grande (0.85 -> 1.105rem, el nombre
    // 0.7 -> 0.91rem, Salir 1 -> 1.3rem) y en negrita; sin tamanos en linea que lo pisen
    {
        const headTag = (id) => (admin.match(new RegExp(`<[a-z]+ [^>]*id="${id}"[^>]*>`)) || [''])[0];
        const panelLink = (admin.match(/getElementById\('panelLinks'\)\.innerHTML[\s\S]*?<a ([^>]*)>/) || ['', ''])[1];
        yes('admin.html: el texto de la fila del encabezado es un 30 % mas grande y en negrita',
            /\.top-bar-actions \.btn \{ font-weight: 700; \}/.test(admin) && /\.top-bar-actions \.head-btn \{ font-size: 1\.105rem; \}/.test(admin)
            && /#btnLogout \{ font-size: 1\.3rem; \}/.test(admin) && /#adminName \{ font-size: 0\.91rem; \}/.test(admin)
            && ['btnReports', 'btnConfig'].every((id) => /class="[^"]*\bhead-btn\b/.test(headTag(id)) && !/font-size/.test(headTag(id)))
            && /class="[^"]*\bhead-btn\b/.test(panelLink) && !/font-size/.test(panelLink)
            && !/font-size/.test(headTag('adminName')) && !/font-size/.test(headTag('btnLogout')));
        // Lo mismo en los demas paneles (sus botones median 1rem y las etiquetas 0.7rem)
        for (const page of ['garita.html', 'auditor.html', 'vecino.html', 'master.html']) {
            const html = read(page);
            const row = (html.match(/class="top-bar-actions"[\s\S]*?<\/header>/) || [''])[0];
            const links = (html.match(/getElementById\('panelLinks'\)\.innerHTML[\s\S]*?<a ([^>]*)>/) || ['', ''])[1];
            yes(`${page}: el texto de la fila del encabezado es un 30 % mas grande y en negrita, y baja de linea si no cabe`,
                /\.top-bar-actions \.btn \{ font-weight: 700; \}/.test(html) && /\.top-bar-actions \.btn-sm \{ font-size: 1\.3rem; \}/.test(html)
                && /\.top-bar-actions \{ flex-wrap: wrap; justify-content: flex-end; margin-left: auto; \}/.test(html)
                && row.length > 0 && !/font-size/.test(row) && !/font-size/.test(links)
                && (page !== 'auditor.html' || /\.top-bar-actions \.badge, \.top-bar-actions \.ro-badge \{ font-size: 0\.91rem; \}/.test(html)));
        }
        // La garita en celular (2026-11-18): Medios de Acceso y Visitas del Dia iban siempre en dos columnas y la pagina
        // media unos 590 px en un telefono de 390 (se movia de lado)
        const garitaHtml = read('garita.html');
        yes('garita.html (Control Garita): el lector de marbetes y las visitas del dia van una debajo de la otra en celular y tableta (la pagina no se sale de lado)',
            /<div class="garita-columns">\s*<!-- Lector de marbetes/.test(garitaHtml)
            && /\.garita-columns \{ display: grid; grid-template-columns: minmax\(0, 1\.55fr\) minmax\(0, 1fr\);/.test(garitaHtml)
            && /@media \(max-width: 860px\) \{ \.garita-columns \{ grid-template-columns: minmax\(0, 1fr\); \} \}/.test(garitaHtml)
            && !/grid-template-columns: 1fr 1fr/.test(garitaHtml));
    }
    yes('la vista Reportes vive aparte del panel y se abre por direccion (#reportes y #reportes/reporte)', /id="viewReportes"/.test(admin) && admin.includes('/^#reportes(?:\\/([a-z-]+))?$/') && /id="reportesMount"/.test(admin));
    yes('admin.html carga reportes-ui.js antes del script de la pagina', admin.indexOf('reportes-ui.js') > 0 && admin.indexOf('reportes-ui.js') < admin.indexOf('SisdelReportes.available()'));
    yes('el panel, Configuracion y Reportes son vistas exclusivas', /function paintViews\(\)/.test(admin) && /if \(open\) repOpen = false;/.test(admin) && /if \(open\) cfgOpen = false;/.test(admin));
    yes('el boton Reportes solo aparece si hay alguna seccion disponible', /btnReports\.style\.display = canReports \? '' : 'none'/.test(admin) && /const canReports = reportIds\.length > 0/.test(admin));
    // Los datos van en bruto en el modelo (nombres, placas, motivos los escriben otros usuarios) y se escapan al dibujar la tabla
    yes('reportes-ui.js escapa cada celda, encabezado y titulo que dibuja', /function esc\(value\)/.test(rp) && /function tableHtml\(t\)[\s\S]*?return esc\(value\);[\s\S]*?\}/.test(rp) && /\$\{esc\(h\)\}/.test(rp) && /\$\{esc\(t\.title\)\}/.test(rp) && /\$\{esc\(m\.title\)\}/.test(rp) && /\$\{esc\(r\.label\)\}/.test(rp));
    // SISDEL es una constante global de sisdel-core.js (no cuelga de window): leerlo solo de window dejaba el boton oculto
    yes('reportes-ui.js lee SISDEL como constante global y no solo de window', /typeof SISDEL !== 'undefined' \? SISDEL : window\.SISDEL/.test(rp) && (rp.match(/window\.SISDEL/g) || []).length === 1);
    // Cada clave que usa el modulo existe en el catalogo
    const used = [...rp.matchAll(/can\('([a-z_]+\.[a-z_]+)'\)/g)].map((m) => m[1]);
    yes('reportes-ui.js solo usa privilegios del catalogo', used.length > 10 && used.every((k) => P.itemOf(k)));
    yes('las claves de los reportes de OIKOS (FIN_REPORTS) son privilegios de Finanzas', [...rp.matchAll(/key: '(finanzas\.reportes_[a-z]+)'/g)].every((m) => P.itemOf(m[1])) && (rp.match(/key: 'finanzas\.reportes_/g) || []).length === 17);
    // Los accesos directos llegan a pantallas que existen en OIKOS
    const ids = [...rp.matchAll(/\{ id: '([a-z-]+)', key: 'finanzas\.reportes_/g)].map((m) => m[1]);
    equal('los diecisiete reportes de OIKOS tienen acceso directo (en el orden de sus categorias)', ids, ['income', 'expense-cat', 'budget', 'month-balance', 'account-statement', 'anulados', 'resumen', 'morosos', 'mora-list', 'pay-map', 'adelantados', 'historial', 'mora-discounts', 'owners', 'marbetes', 'visitas', 'correcciones']);
    yes('cada acceso directo corresponde a una pestana de reportes de OIKOS (o al reporte financiero)', ids.filter((i) => i !== 'resumen').every((i) => oikos.includes(`id="rep-tab-${i}"`) && oikos.includes(`selectReport('${i}')`)) && /function openReportModal\(/.test(oikos));
    // La lista de Reportes de OIKOS trae los mismos cinco que el panel Reportes de SISDEL, en el mismo orden
    const oikosCatalog = oikos.slice(oikos.indexOf('id="rep-catalog"'), oikos.indexOf('id="rep-detail"'));
    const oikosList = [...oikosCatalog.matchAll(/id="rep-tab-([a-z-]+)"/g)].map((m) => m[1]);
    equal('la lista de Reportes de OIKOS es la misma del panel Reportes', oikosList, ids);
    yes('el reporte financiero de la lista abre su ventana', /onclick="openReportModal\(\)" id="rep-tab-resumen"/.test(oikos));
    yes('la barra de Contabilidad ya no tiene el boton "Reporte" (el reporte financiero se abre desde Reportes) y conserva Cargo, Ingreso y Gasto', !/id="lbl-btn-report"/.test(oikos) && !/button onclick="openReportModal\(\)"/.test(oikos) && ["openModal('modal-bulk-charge')", "openModal('modal-income')", "openModal('modal-expense')"].every((a) => oikos.includes(`onclick="${a}"`)) && !/#view-accounting button\[onclick="openReportModal\(\)"\]/.test(read('finanzas-bloqueo.js')));
    yes('la barra de Contabilidad ya no tiene el boton PDF (dependia de la ventana del reporte financiero; el PDF del mes esta en Reportes)', !/exportToPDF/.test(oikos) && !/exportToPDF/.test(read('finanzas-bloqueo.js')));
    {
        // 2026-12-11 (pedido del usuario): "Editar residentes: solo NIT, telefono, lote o casa y Airbnb" (finanzas.residentes_editar_limitado)
        const rules = read('firestore.rules');
        const bloq = read('finanzas-bloqueo.js');
        yes('edicion limitada: las reglas la dejan tocar solo el NIT, el tipo y el Airbnb del residente y el telefono de un vecino', /function limitedResidentKeys\(\) \{ return \['nit', 'ownerGroup', 'unitType', 'airbnb', 'airbnbHost', 'airbnbPhone'\]; \}/.test(rules)
            && /\|\| \(pFinanzasResidentesEditarLimitado\(condoId\) && limitedResidentOk\(\)\)/.test(rules)
            && /\|\| \(pFinanzasResidentesEditarLimitado\(condoId\) && resource\.data\.role == 'vecino'\s+&& request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\['phone', 'updatedAt'\]\)/.test(rules));
        yes('edicion limitada: OIKOS guarda solo esos datos (RES_LIMITED_KEYS) y no revisa el DPI repetido', /var RES_LIMITED_KEYS = \['contact', 'nit', 'ownerGroup', 'unitType', 'airbnb', 'airbnbHost', 'airbnbPhone'\];/.test(oikos)
            && /const limitedEdit = !!\(id && prev && window\.sisdelResEditLimited === true\);/.test(oikos) && /if \(limitedEdit\) Object\.keys\(data\)\.forEach\(\(k\) => \{ if \(!RES_LIMITED_KEYS\.includes\(k\)\) delete data\[k\]; \}\);/.test(oikos)
            && /const duplicate = dpi && !limitedEdit \?/.test(oikos));
        yes('edicion limitada: el bloqueo la activa solo sin la edicion total, cierra los demas campos y avisa arriba del formulario', /const limitedOnly = !can\(PREFIX \+ 'residentes_editar'\) && can\(PREFIX \+ 'residentes_editar_limitado'\);/.test(bloq)
            && /win\.sisdelResEditLimited = limitedOnly;/.test(bloq) && /note\.id = 'res-limited-note';/.test(bloq) && /const keys = editing \? \['residentes_editar', 'residentes_editar_limitado'\] : \['residentes_crear'\];/.test(bloq));
    }
    // Estado de cuenta de un residente: WhatsApp, Excel, imprimir y PDF, con los mismos datos y la misma mora que la pantalla
    const ecButtons = oikos.slice(oikos.indexOf('id="modal-estado-cuenta"'), oikos.indexOf('<!-- RECEIPT IMAGE VIEWER -->'));
    // Pedido del usuario el 2026-12-15: un icono de descargar el estado de cuenta, pegado a Enviar por WhatsApp
    yes('el icono de descargar el estado de cuenta va justo antes de Enviar por WhatsApp (el ultimo boton), con su titulo para quien no ve el texto',
        /<button id="ec-download" onclick="downloadEstadoCuentaPDF\(\)" title="Descargar el estado de cuenta en PDF \(la vista elegida\)" aria-label="Descargar estado de cuenta en PDF"[^>]*><i class="fas fa-download"><\/i><\/button>\s*<button onclick="shareEstadoCuentaWhatsApp\(\)"[^\n]*<\/button>\s*<\/div>/.test(ecButtons)
        && ecButtons.indexOf('onclick="printEstadoCuenta()"') < ecButtons.indexOf('id="ec-download"') && !/Descargar PDF<\/button>/.test(ecButtons));
    yes('el Estado de cuenta ofrece Enviar por WhatsApp, Exportar a Excel, Imprimir y Descargar PDF', ['shareEstadoCuentaWhatsApp()', 'exportEstadoCuentaExcel()', 'printEstadoCuenta()', 'downloadEstadoCuentaPDF()'].every((a) => ecButtons.includes(`onclick="${a}"`)) && /Enviar por WhatsApp/.test(ecButtons) && /Exportar a Excel/.test(ecButtons));
    {
        // 2026-12-11 (pedido del usuario): Enviar por WhatsApp sale por el WhatsApp institucional de garita.app (el PDF con la plantilla
        // estado_cuenta, el mismo envio de Mensajes masivos); el resumen en texto desde el WhatsApp propio queda como respaldo
        const fn = oikos.slice(oikos.indexOf('async function shareEstadoCuentaWhatsApp()'), oikos.indexOf('function shareEstadoCuentaMine()'));
        yes('Enviar por WhatsApp del estado de cuenta manda el PDF por el WhatsApp oficial de garita.app (sendReminderOne, mode estado, plantilla estado_cuenta)', fn.length > 200 && /bridge\.one\(\{ residentId: String\(r\.id\), text, mode: 'estado'/.test(fn) && /remConn\.templates\.estado/.test(fn) && /pdf: file\.pdf, fileName: file\.fileName/.test(fn) && /WhatsApp oficial de garita\.app/.test(fn) && /if \(!bridge \|\| typeof bridge\.one !== 'function'\) return shareEstadoCuentaMine\(\);/.test(fn));
        yes('manda la vista elegida (Con movimientos con su propio PDF) y, si no se puede, ofrece el WhatsApp propio con el resumen', /ecView === 'movs' \? downloadEstadoCuentaPDF\(true\)/.test(oikos) && /if \(asDoc === true\) return doc;/.test(oikos) && /return mine\(`No se envió por \$\{via\}/.test(fn) && /function shareEstadoCuentaMine\(\) \{[\s\S]{0,900}wa\.me/.test(oikos));
    }
    yes('el Excel del Estado de cuenta es un .xlsx de verdad (modulo comun) con montos numericos y con signo', /function exportEstadoCuentaExcel\(\)[\s\S]{0,700}SisdelReportExport\.buildXlsx\(model\)/.test(oikos) && /numeric: \[3, 4\]/.test(oikos) && /const signed = \(row\) => \(row\.tipo === 'Pago' \? 1 : -1\) \* row\.monto;/.test(oikos));
    yes('WhatsApp va al telefono del residente (wa.me/numero) y, sin telefono, deja elegir el contacto', /'https:\/\/wa\.me\/' \+ phone \+ '\?text=' \+ encodeURIComponent\(text\) : SisdelReportExport\.whatsappUrl\(text\)/.test(oikos) && /const model = ecView === 'movs' \? ecReportModel\(true\) : ecDueModel\(true\);/.test(oikos));
    yes('pantalla, PDF, impresion y Excel usan la misma mora (ecMora) y ya no el saldo guardado del residente', /function ecMora\(\) \{ return sisdelMoraOf\(ecResidentId, sisdelLedgerBalance\(ecResidentId\)\); \}/.test(oikos) && (oikos.match(/ecDebt\(\)/g) || []).length >= 5 && /const ms = ecMora\(\);\s*if \(!ms \|\| typeof SisdelReportesOikos === 'undefined'\) return null;/.test(oikos) && !/r\.balance !== undefined \? r\.balance : sisdelLedgerBalance/.test(oikos));
    yes('Imprimir el Estado de cuenta escapa el nombre, la casa, el condominio y los conceptos (se escriben en una ventana nueva)', (() => {
        const body = (oikos.match(/function printEstadoCuenta\(\) \{[\s\S]*?const w = window\.open/) || [''])[0];
        return /\$\{esc\(r\.name\)\}/.test(body) && /\$\{esc\(r\.unit\)\}/.test(body) && /\$\{esc\(row\.concept\)\}/.test(body) && /\$\{esc\(s\.name \|\| 'OIKOS'\)\}/.test(body) && !/\$\{r\.name\}|\$\{row\.concept\}|\$\{r\.unit\}/.test(body);
    })());
    // Lote o casa (unitType): el formulario, la lista, la herramienta en bloque y los reportes por residente
    yes('el formulario del residente tiene dos botones, Solo lote y Casa con lote, y se los exige a los residentes nuevos', /<input type="hidden" id="res-unit-type" value="">/.test(oikos) && /id="res-type-lote"[^>]*onclick="setResUnitType\('lote'\)"[^>]*><i class="fas fa-vector-square mr-2"><\/i>Solo lote<\/button>/.test(oikos) && /id="res-type-casa"[^>]*onclick="setResUnitType\('casa'\)"[^>]*><i class="fas fa-home mr-2"><\/i>Casa con lote<\/button>/.test(oikos) && /if \(!id && !isUnitType\(val\('res-unit-type'\)\)\) \{ resTab\('datos'\); alert\(/.test(oikos) && /function paintResUnitType\(\)/.test(oikos));
    yes('el tipo se guarda con el residente (unitType: solo lote o casa) y viaja con los datos financieros, no con el vecino de SISDEL', /opt\('unitType', isUnitType\(val\('res-unit-type'\)\) \? val\('res-unit-type'\) : ''\);/.test(oikos) && !/CORE_FIELDS = \[[^\]]*unitType/.test(read('finanzas-sync.js')));
    yes('el tipo efectivo es el que se marco o, si no, el que dice el agua, y lo usan la lista, los reportes y los Recordatorios', /function unitTypeOf\(r\) \{\s*if \(unitTypeMarked\(r\)\) return r\.unitType;\s*return typeof SisdelCuotas !== 'undefined' && SisdelCuotas\.waterUnits\(r\) > 0 \? 'casa' : 'lote';/.test(oikos) && /const hasHouse = unitTypeOf\(r\) === 'casa';/.test(oikos) && /return !!r && unitTypeOf\(r\) === filter;/.test(oikos));
    yes('los ayudantes del tipo son funciones (la lista se pinta al arrancar, antes de que corra una variable declarada mas abajo)', /function isUnitType\(v\) \{ return v === 'lote' \|\| v === 'casa'; \}/.test(oikos) && /function unitTypeLabel\(r\)/.test(oikos) && !/UNIT_TYPES/.test(oikos));
    yes('la lista de Residentes se filtra por tipo, muestra el tipo bajo la referencia y la busqueda entiende "lote" y "casa"', /\.filter\(r => unitTypeMatches\(r, resTypeFilter\)\)/.test(oikos) && /id="res-type-filter" onchange="resTypeChanged\(this\.value\)"/.test(oikos) && />\$\{unitTypeLabel\(r\)\}<\/span>/.test(oikos) && /r\.dpi, unitTypeLabel\(r\), /.test(oikos));
    yes('Marcar tipo: una ventana con su X que marca solo a los que no tienen tipo y se puede deshacer', /id="modal-bulk-type"/.test(oikos) && /onclick="closeModal\('modal-bulk-type'\)"[^>]*><i class="fas fa-times sisdel-x-lg">/.test(oikos) && /const targets = res\.filter\(r => !unitTypeMarked\(r\)\);\s*if \(!targets\.length\)[^\n]*\n\s*History\.push\(\);/.test(oikos) && /onclick="applyBulkType\('agua'\)"/.test(oikos));
    // Casa en Airbnb (2026-12-09): una casilla del formulario, solo con casa con lote, con su encargado (opcional)
    yes('casa en Airbnb: la casilla sale solo con casa con lote, con el encargado y su telefono al marcarla',
        /<div id="res-airbnb-wrap" class="hidden /.test(oikos) && /<input type="checkbox" id="res-airbnb" onchange="paintResAirbnb\(\)"/.test(oikos) && /id="res-airbnb-more" class="hidden /.test(oikos)
        && /id="res-airbnb-host" maxlength="80"/.test(oikos) && /id="res-airbnb-phone" maxlength="20"/.test(oikos)
        && /const house = resFormUnitType\(\) === 'casa';/.test(oikos) && /paintResAirbnb\(\);   \/\/ SISDEL: la casilla de Airbnb solo con "Casa con lote"/.test(oikos));
    yes('casa en Airbnb: se guarda con los datos financieros (no con el vecino de SISDEL) y solo si es casa con lote; sin marcar no se escribe en quien nunca la tuvo',
        /const airbnb = resFormUnitType\(\) === 'casa' && !!\(document\.getElementById\('res-airbnb'\) \|\| \{\}\)\.checked;/.test(oikos) && /if \(airbnb \|\| \(prev && prev\.airbnb !== undefined\)\) data\.airbnb = airbnb;/.test(oikos)
        && /opt\('airbnbHost', airbnb \?/.test(oikos) && /opt\('airbnbPhone', airbnb \?/.test(oikos) && !/CORE_FIELDS = \[[^\]]*airbnb/.test(read('finanzas-sync.js'))
        && /function isAirbnb\(r\) \{ return !!r && r\.airbnb === true && unitTypeOf\(r\) === 'casa'; \}/.test(oikos));
    yes('casa en Airbnb: la marca en la lista (escapada), el filtro de Residentes y de los reportes y la busqueda',
        /class="resident-airbnb [^"]*" title="\$\{esc\(/.test(oikos) && /if \(filter === 'airbnb'\) return isAirbnb\(r\);/.test(oikos) && /airbnb: 'Casa en Airbnb'/.test(oikos)
        && /resTypeFilter = \['lote', 'casa', 'airbnb', 'none'\]/.test(oikos) && /repTypeFilter = \['lote', 'casa', 'airbnb', 'none'\]/.test(oikos) && /isAirbnb\(r\) \? \['Airbnb renta por dias', r\.airbnbHost, r\.airbnbPhone\]/.test(oikos));
    // Pagos: una boleta no se registra dos veces y el saldo del residente se ve al pagar
    yes('el ingreso muestra el saldo del residente (lo que debe, al dia o a favor) y como quedaria con el monto', /id="inc-balance-box"/.test(oikos) && /id="inc-bal-total"/.test(oikos) && /id="inc-bal-after"/.test(oikos) && /id="inc-amount" oninput="renderIncomeBalance\(\)"/.test(oikos) && /function renderIncomeBalance\(\)/.test(oikos) && /const o = sisdelOwedOf\(r\);/.test(oikos) && /updateIncomeConcepts\(\) \{\s*const resId = document\.getElementById\('inc-resident'\)\.value; if \(!resId\) \{ renderIncomeBalance\(\); return; \}/.test(oikos));
    yes('una boleta (No. de Documento) no se registra dos veces: avisa al escribirla y se rechaza al guardar, antes de numerar el recibo; un pago anulado no cuenta', /id="inc-receipt-num" oninput="checkIncomeDoc\(\)"/.test(oikos) && /id="inc-doc-msg"/.test(oikos) && /function normDocNum\(v\)/.test(oikos) && /!t\.deleted && t\.type === 'income' && t\.docNum/.test(oikos) && /const dup = checkIncomeDoc\(\);\s*if \(dup\) \{ alert\(duplicateDocText\(dup\)\);[^\n]*return; \}[\s\S]*?History\.push\(\);\s*let tx = /.test(oikos));
    yes('el ingreso trae la pestaña Detalle por concepto: lo que debe por concepto con su columna Pagar, el reparto automatico del motor (previewPayment) y, si se anota a mano, el pago dirigido (alloc) que debe sumar el monto', /id="inc-tabs"/.test(oikos) && /id="inc-pane-detalle"/.test(oikos) && /id="inc-pane-pago"/.test(oikos) && /id="inc-alloc-rows"/.test(oikos) && /function incDebtRows\(/.test(oikos) && /SisdelMora\.previewPayment\(/.test(oikos) && /function incAllocInput\(/.test(oikos) && /if \(alloc\) tx\.alloc = alloc;/.test(oikos) && /allocConcept\(alloc\)/.test(oikos) && /Lo anotado en el Detalle por concepto no suma el monto del pago/.test(oikos) && /if \(!incAlloc\.driving\) incAlloc\.manual = false;/.test(oikos) && /function handleIncomeConceptChange\(\) \{\s*handleIncomeConceptChangeCore\(\);\s*renderIncomeBalance\(\);/.test(oikos));
    yes('la pestaña Detalle (lo que debe el residente) se oculta sin ver estados de cuenta', /'#inc-balance-box', '#inc-tabs', '#inc-pane-detalle'/.test(read('finanzas-bloqueo.js')));
    // El estado de cuenta desde el pago (pedido del usuario el 2026-11-18): boton con menu en el Ingreso y bloque en el comprobante
    {
        const incBox = oikos.slice(oikos.indexOf('id="inc-balance-box"'), oikos.indexOf('id="inc-tabs"'));
        const voucher = oikos.slice(oikos.indexOf('id="modal-voucher-options"'), oikos.indexOf('<!-- INGRESOS DEL MES'));
        const outs = (where) => ['ecQuickView', 'ecQuickWhatsApp', 'ecQuickPrint', 'ecQuickPDF'].map((f) => `onclick="${f}('${where}')"`);
        yes('el Ingreso trae el boton "Estado de cuenta" junto al saldo, con su menu: Mostrar, Enviar por WhatsApp, Imprimir y Descargar PDF', /id="inc-ec-btn" onclick="toggleEcQuickMenu\(\)" aria-haspopup="menu"/.test(incBox) && /id="inc-ec-menu" role="menu"/.test(incBox) && outs('inc').every((a) => incBox.includes(a)) && /Mostrar estado de cuenta/.test(incBox) && /Enviar por WhatsApp/.test(incBox) && /Imprimir/.test(incBox) && /Descargar PDF/.test(incBox));
        yes('el comprobante que sale al registrar el pago ofrece el estado de cuenta ya con ese pago (las mismas cuatro salidas)', /id="voucher-ec" class="ec-quick hidden/.test(voucher) && outs('voucher').every((a) => voucher.includes(a)) && /const ecRes = isInc && tx\.resiId \?/.test(oikos) && /ecBox\.classList\.toggle\('hidden', !ecRes\)/.test(oikos) && /ecWho\.textContent = ecRes \? ecRes\.unit \+ ' - ' \+ ecRes\.name : '';/.test(oikos));
        yes('las salidas desde el pago son las de la ventana Estado de cuenta, con el mismo periodo (prepareEstadoCuenta)', /function openEstadoCuenta\(id\) \{\s*if \(!prepareEstadoCuenta\(id\)\) return;/.test(oikos) && /function ecQuickWhatsApp\(where\) \{ if \(ecQuickPrepare\(where\)\) shareEstadoCuentaWhatsApp\(\); \}/.test(oikos) && /function ecQuickPrint\(where\) \{ if \(ecQuickPrepare\(where\)\) printEstadoCuenta\(\); \}/.test(oikos) && /function ecQuickPDF\(where\) \{ if \(ecQuickPrepare\(where\)\) downloadEstadoCuentaPDF\(\); \}/.test(oikos) && /if \(id && prepareEstadoCuenta\(id\)\) return true;/.test(oikos));
        yes('el bloqueo pide ver estados de cuenta para todo y a cada salida su privilegio', /\[\/\^\(toggleEcQuickMenu\|ecQuickView\|ecQuickWhatsApp\|ecQuickPrint\|ecQuickPDF\)\\\(\/, \['residentes_estado'\]\]/.test(read('finanzas-bloqueo.js')) && /'#inc-pane-detalle', '\.ec-quick'[,\]]/.test(read('finanzas-bloqueo.js')));
    }
    yes('el comprobante en PDF y el detalle del movimiento dicen a que conceptos se aplico un pago dirigido', /const allocLines = isInc && tx\.alloc && !tx\.allocTo \? allocLinesOf\(tx\.alloc\) : \(isInc \? /.test(oikos) && /rows \+= row\('Aplicado a', `<div class="space-y-0\.5">\$\{appliedRows\(allocLinesOf\(tx\.alloc\)\)\}<\/div>`\);/.test(oikos) && /doc\.text\('Aplicado a:'/.test(oikos));
    // Saldo a favor aplicado a los meses siguientes (pedido del usuario el 2026-11-18): el motor ya lo descuenta solo; OIKOS dice a que meses llega
    yes('el saldo a favor dice a que meses llega (creditCoverage de sisdel-reportes.js) desde el mes que sigue a la ultima cuota cargada, con la cuota del lote', /function creditCoverage\(credit, monthlyFee, firstPeriod, opts\)/.test(read('finanzas/sisdel-reportes.js')) && /function creditFirstPeriod\(r\)/.test(oikos) && /let first = last && last >= cur \? SisdelReportesOikos\.addMonths\(last, 1\) : cur;/.test(oikos) && /SisdelReportesOikos\.creditCoverage\(credit, SisdelCuotas\.residentFee\(Store\.get\('settings'\), r\), creditFirstPeriod\(r\), \{ money: formatMoney \}\)/.test(oikos) && /if \(!isResidentActive\(r\)\) return \{ closed: true/.test(oikos));
    yes('el ingreso dice a que meses llega el saldo a favor que deja el pago (o el que ya tiene), dentro de la caja del saldo', /id="inc-bal-cover"/.test(oikos) && oikos.indexOf('id="inc-bal-cover"') > oikos.indexOf('id="inc-balance-box"') && oikos.indexOf('id="inc-bal-cover"') < oikos.indexOf('id="inc-tabs"') && /creditLeft = left > 0\.004 \? left : 0;/.test(oikos) && /creditCoverText\(creditCoverageOf\(r, creditLeft\)\)/.test(oikos));
    yes('el pago que deja saldo a favor lo anota (creditAfter, creditNote) y el comprobante, sus opciones y el detalle del movimiento lo dicen', /if \(creditInfo\) \{ tx\.creditAfter = creditInfo\.after; if \(creditInfo\.note\) tx\.creditNote = creditInfo\.note; \}/.test(oikos) && /doc\.text\('Saldo a favor después de este pago:'/.test(oikos) && /deja un saldo a favor de ' \+ formatMoney\(tx\.creditAfter\)/.test(oikos) && /Dejó un saldo a favor de \$\{esc\(formatMoney\(tx\.creditAfter\)\)\}/.test(oikos));
    yes('la lista de Residentes dice hasta que mes cubre un saldo a favor y el estado de cuenta (pantalla, PDF, impresion, Excel y WhatsApp) a que meses llega', /a favor · \$\{esc\(creditCov\.until\)\}/.test(oikos) && /id="ec-credit-cover"/.test(oikos) && (oikos.match(/ecCreditCover\(r\)/g) || []).length >= 4 && /label: 'Aplicación del saldo a favor'/.test(oikos) && /\$\{creditHtml\}/.test(oikos) && !/if \(d\.credit > 0\) kpis\.push/.test(oikos));
    yes('OIKOS carga la version nueva de sisdel-reportes.js (con creditCoverage, cashMonths, la Tabla general en una linea por vecino y las graficas del tablero)', /sisdel-reportes\.js\?v=20261231a/.test(oikos));
    // Las tres graficas del tablero (pedido del usuario, 2026-11-18): Ingresos, Gastos y Saldo del mes de 3 meses, con flechas
    // Plazo de pago de 35 dias (pedido del dueno el 2026-11-19, para todos los condominios): la cuota de un mes se paga durante
    // ese mes y hasta el dia 5 del siguiente; hasta entonces no es mora ni sale en los morosos, y en la Tabla general va en blanco
    yes('quien es moroso es quien debe algo ya vencido: lo debido menos las cuotas que siguen en su plazo (checkIsMoroso y sisdelFeesInWindow)',
        /function checkIsMoroso\(r\) \{[\s\S]{0,260}sisdelFeesInWindow\(\)\.get\(String\(r\.id\)\)[\s\S]{0,120}\(-r\.balance - notDue\) > 0\.005/.test(oikos)
        && /function sisdelFeesInWindow\(\)[\s\S]{0,2200}sisdelPeriodDue\(period\) >= today/.test(oikos) && !/cDay \+ gDays/.test(oikos));
    yes('sin regla de mora el vencimiento es el dia 5 del mes siguiente (SisdelCuotas.dueKey), no el dia de cobro mas la gracia', /function sisdelPeriodDue\(period\)[\s\S]{0,900}return SisdelCuotas\.dueKey\(period\) \|\| '';/.test(oikos));
    yes('los botones Al Dia y Morosos de Residentes usan la misma regla (checkIsMoroso): quien solo debe una cuota en su plazo esta al dia', /const morosos = res\.filter\(r => checkIsMoroso\(r\)\);\s*const aldia = res\.filter\(r => !checkIsMoroso\(r\)\);/.test(oikos) && !/const morosos = res\.filter\(r => r\.balance < 0\)/.test(oikos) && /Cuota en su plazo: \$\{formatMoney\(-r\.balance\)\}/.test(oikos));
    yes('la Tabla general tiene un buscador inteligente (SisdelBusqueda) que filtra a los residentes antes de armar el reporte: cifras, totales y exportaciones salen de quien se busco',
        /id="pm-search" autocomplete="off"[^>]*oninput="payMapSearchChanged\(\)"/.test(oikos) && /function payMapSearchChanged\(\)/.test(oikos)
        && /if \(extra\.search\) residents = SisdelBusqueda\.filter\(residents, extra\.search, residentSearchFields\);/.test(oikos) && /search: payMapSearch, coverage: true/.test(oikos)
        && /SisdelBusqueda\.highlight\(label, payMapSearch\)/.test(oikos) && /Ningún residente coincide con/.test(oikos));
    yes('el listado de Morosos solo trae a quien ya tiene algo vencido y no lista los meses que siguen en su plazo', /if \(!\(x\.late > 0\) && !\(x\.owed\.mora > 0\)\) return;/.test(oikos) && /sisdelPeriodDue\(d\.period\) >= today/.test(oikos) && /\|\| 'Solo mora'/.test(oikos));
    yes('en la Tabla general la cuota en su plazo va en blanco (sin color ni monto) y la leyenda lo dice; en Excel tampoco lleva relleno',
        /pending: '',   \/\/ en su plazo/.test(oikos) && /if \(c\.status === 'pending'\) return \{ text: '', status: 'pending' \};/.test(oikos) && /En blanco: la cuota del mes, en su plazo/.test(oikos) && !/Amarillo: debe, aún no vence/.test(oikos) && /STATUS_STYLE = \{ owed: 4, paid: 5, warn: 6 \}/.test(read('finanzas/sisdel-reportes.js')));
    yes('Configuracion muestra el plazo fijo (5 dias despues de fin de mes) y explica la regla; el dia de cobro y la gracia ya no deciden la mora',
        /id="cfg-grace" readonly/.test(oikos) && /cfg-grace'\)\.value = SisdelCuotas\.PAYMENT_WINDOW_DAYS/.test(oikos) && /El <strong>plazo de pago<\/strong> es el mismo en todos los condominios/.test(oikos));
    // Desde el 2026-11-30 (pedido del usuario) las tres graficas son UNA POR MES, cada una con Ingresos, Egresos y Saldo
    yes('el tablero de OIKOS trae tres graficas, una por mes (cada una con Ingresos, Egresos y Saldo), con Mes anterior, Mes siguiente, Mes actual y Ver el reporte, y ya no las de un concepto por grafica ni la de Tendencia',
        ['dash-chart-m0', 'dash-chart-m1', 'dash-chart-m2', 'dash-month-title-0', 'dash-month-title-1', 'dash-month-title-2', 'dash-month-now-2', 'dash-months-total-income', 'dash-months-total-expense', 'dash-months-total-balance',
            'dash-months-prev', 'dash-months-next', 'dash-months-today', 'dash-months-report', 'dash-months-range', 'dash-months-note'].every((id) => oikos.includes(`id="${id}"`))
        && !/id="dash-chart-(income|expense|balance)"/.test(oikos) && !oikos.includes('trendChart') && !/\bmyChart\b/.test(oikos)
        && /const DASH_BARS = \[\['income', 'Ingresos', '#10b981'\], \['expense', 'Egresos', '#f43f5e'\], \['balance', 'Saldo', '#3b82f6'\]\];/.test(oikos)
        && /months\.forEach\(\(m, i\) => \{[\s\S]{0,460}dashChart\(i, m, scale, tc, grid\);/.test(oikos)
        && /onclick="dashMonthsGo\(-1\)"/.test(oikos) && /onclick="dashMonthsGo\(1\)"/.test(oikos) && /onclick="dashMonthsGo\(0\)"/.test(oikos)
        && /SisdelReportesOikos\.cashMonths\(txs \|\| Store\.get\('transactions'\) \|\| \[\], \{ end: dashMonthsEndKey\(\), count: DASH_MONTHS_COUNT, dayKey: localDayKey \}\)/.test(oikos));
    yes('las tres graficas del tablero van en la misma escala (se compara un mes con otro) y el monto que no cabe sobre su barra se escribe en corto',
        /function dashScale\(months\) \{[\s\S]{0,420}return \{ max: hi \* 1\.12, min: lo \* 1\.12, allZero: all\.every\(v => !v\) \};/.test(oikos)
        && /suggestedMax: scale\.max, suggestedMin: scale\.min, ticks: \{ display: !scale\.allZero/.test(oikos)
        && /if \(ctx\.measureText\(text\)\.width > slot - 6\) text = dashMoneyShort\(v\);/.test(oikos));
    // El nombre del condominio en la barra de finanzas.html, un 30 % mas grande (pedido del usuario, 2026-11-30: de 1rem a 1.3rem;
    // en el celular de 0.9rem a 1.17rem, y sigue en una linea con puntos suspensivos si no cabe)
    yes('en la barra de Finanzas el nombre del condominio va un 30 % mas grande (1.3rem; en el celular 1.17rem) y no se parte en dos lineas',
        /\.fin-brand h1 \{ font-size: 1\.3rem; line-height: 1\.2; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/.test(read('finanzas.html'))
        && /@media \(max-width: 640px\) \{[\s\S]{0,900}\.fin-brand h1 \{ font-size: 1\.17rem; \}/.test(read('finanzas.html')) && /<h1 id="condoName">/.test(read('finanzas.html')));
    yes('las variables de las graficas del tablero se declaran arriba (el tablero se pinta al arrancar)', oikos.indexOf('let dashMonthsEnd = null, dashCharts = {};') > 0 && oikos.indexOf('let dashMonthsEnd = null, dashCharts = {};') < oikos.indexOf('function renderDashboard()') && oikos.indexOf('const DASH_MONTHS_COUNT = 3;') < oikos.indexOf('function renderDashboard()') && oikos.indexOf('const DASH_BARS = ') > 0 && oikos.indexOf('const DASH_BARS = ') < oikos.indexOf('function renderDashboard()'));
    yes('un pago igual (mismo residente y monto) de los ultimos minutos pide confirmar, y el boton Registrar queda apagado despues de guardar', /findRecentSamePayment\(document\.getElementById\('inc-resident'\)\.value, amt\)/.test(oikos) && /if \(same && !again && !confirm\(/.test(oikos) && /if \(type === 'income'\) \{ const regBtn = document\.getElementById\('btn-inc-reg'\); if \(regBtn\) regBtn\.disabled = true; \}/.test(oikos) && /renderIncomeBalance\(\); checkIncomeDoc\(\);/.test(oikos));
    // No. de documento OBLIGATORIO y sin repetir, tambien contra la nube (pedido del usuario el 2026-12-02)
    yes('Ingreso: el No. de documento es obligatorio (asterisco, "obligatorio" en el campo y su ayuda) y ya no dice "Opcional"', /<label for="inc-receipt-num"[^>]*>[^<]*<i[^>]*><\/i>Documento de Pago <span class="text-rose-500" title="Obligatorio">\*<\/span><\/label>/.test(oikos) && /id="inc-receipt-num"[^>]*aria-required="true"[^>]*placeholder="No\. de boleta o documento \(obligatorio\)"/.test(oikos) && /id="inc-doc-help"[^>]*>Obligatorio\. Un mismo número no se puede registrar dos veces\.<\/p>/.test(oikos) && !/id="inc-receipt-num"[^>]*Opcional/.test(oikos));
    yes('Ingreso: sin un documento de verdad no se registra (antes de la boleta repetida, del recibo y de guardar nada) y se dice bajo el campo, en la pestana Pago', /if \(docNumProblem\(docValue\)\) \{ checkIncomeDoc\('submit'\); setIncTab\('pago'\); if \(docEl\) docEl\.focus\(\); return; \}\s*\/\/[^\n]*\n\s*const dup = checkIncomeDoc\(\);/.test(oikos) && /function docNumProblem\(v\)/.test(oikos) && /onblur="checkIncomeDoc\(true\)"/.test(oikos));
    yes('Ingreso: justo antes de guardar se pregunta a la nube (puente sisdelDocCheck) y se vuelve a registrar sin volver a preguntar lo confirmado; el pago guarda su docKey', /if \(type === 'income' && incomeDocCloudCheck\(document\.getElementById\('inc-receipt-num'\)\.value, \(\) => handleTransactionSubmit\(e, type, true\)\)\) return;[\s\S]{0,1200}?History\.push\(\);/.test(oikos) && /if \(docNum && type === 'income'\) tx\.docKey = normDocNum\(docNum\);/.test(oikos) && /window\.parent\.sisdelDocCheck/.test(oikos) && /incDocCloud = null; incDocCloudBusy = false;/.test(oikos));
    {
        // normDocNum y docNumProblem, sacadas de la pagina tal cual y probadas con los casos de verdad
        const fnSource = (name) => { const start = oikos.indexOf(`function ${name}(`); let depth = 0, k = oikos.indexOf('{', start); for (; k < oikos.length; k++) { if (oikos[k] === '{') depth++; else if (oikos[k] === '}' && --depth === 0) break; } return oikos.slice(start, k + 1); };
        const fns = new Function(`${fnSource('normDocNum')}\n${fnSource('docNumProblem')}\nreturn { normDocNum, docNumProblem };`)();
        equal('normDocNum: las formas de escribir la misma boleta dan la misma clave (palabras del principio, signos, acentos y ceros a la izquierda)', ['B-123', 'b 123', '0123', 'No. 0123', 'Boleta #123', 'Boleta No. 0123', 'NÚMERO: 123', 'Doc. 00123', 'A-045', 'NOV-2026-1', '00', ''].map(fns.normDocNum), ['B123', 'B123', '123', '123', '123', '123', '123', '123', 'A045', 'NOV20261', '0', '']);
        equal('docNumProblem: en blanco, sin cifras, muy corto o repetido no sirve; una boleta, un recibo con serie o con ceros si', ['', '   ', 'S/N', 'efectivo', '0', '1', '12', '000', '1111', 'A-045', '0001', '12345678', 'TRF-0001', 'x'.repeat(61) + '1'].map((v) => fns.docNumProblem(v) ? 'no' : 'si'), ['no', 'no', 'no', 'no', 'no', 'no', 'no', 'no', 'no', 'si', 'si', 'si', 'si', 'no']);
    }
    {
        const fin = read('finanzas.html');
        yes('finanzas.html: el puente sisdelDocCheck solo lee (finanzas.ver o el Master), del servidor y por docKey', /window\.sisdelDocCheck = null;\s*if \(session\.role === 'master' \|\| SISDEL\.can\('finanzas\.ver'\)\)/.test(fin) && /\.where\('docKey', '==', k\)\.limit\(10\)\.get\(\{ source: 'server' \}\)/.test(fin));
    }
    // La clave del residente bajo su nombre (pedido del dueno, 2026-11-17)
    yes('finanzas.html abre el puente de las claves solo con usuarios.codigos y poder ver residentes, y escucha solo las de vecinos de este condominio', /window\.sisdelCodes = null;\s*if \(SISDEL\.can\('usuarios\.codigos'\) && SISDEL\.can\('finanzas\.residentes_ver'\)\)/.test(read('finanzas.html')) && /collection\('codigos'\)\s*\.where\('condominioId', '==', condoId\)\.where\('role', '==', 'vecino'\)\s*\.onSnapshot/.test(read('finanzas.html')));
    yes('OIKOS muestra la clave del residente bajo el nombre, en azul intenso y negrita (2026-11-30) y .75em de la letra del nombre, solo si el puente existe', /function residentCodeOf\(id\)/.test(oikos) && /window\.parent\.sisdelCodes/.test(oikos) && /const codeLine = codeNow \? `<span class="resident-code block[^`]*font-bold[^`]*text-blue-700 dark:text-blue-400" style="font-size:\.75em"/.test(oikos) && /\$\{closedBadge\}\$\{moraBadge\}\$\{codeLine\}/.test(oikos) && /function renderResidents\(\) \{\s*startResidentCodes\(\);/.test(oikos));
    yes('la clave se escapa al pintarla y no esta en la busqueda ni en los reportes', /\$\{esc\(codeNow\)\}/.test(oikos) && !/residentSearchFields\(r\) \{[^\n]*residentCodeOf/.test(oikos));
    yes('el privilegio de ver codigos avisa que tambien muestra la clave en la lista de Residentes de OIKOS', /tambi[eé]n muestra la clave de cada residente/.test(P.itemOf('usuarios.codigos').description) && P.itemOf('usuarios.codigos').roles.join() === 'admin');
    yes('Por fase tiene una flecha de seleccion con las fases (cada una con cuantos hay), el aviso sin fases y el boton de asignarlas por sector', /<select id="rem-fase-select"/.test(oikos) && /id="rem-fase-empty"/.test(oikos) && /id="rem-fase-assign" onclick="openAssignFases\(\)"/.test(oikos) && /const items = fases\.map\(f => \[f, faseLabel\(f\)\]\);/.test(oikos) && /Por fase<i class="fas fa-chevron-down/.test(oikos) && !/rem-fase-chips/.test(oikos));
    yes('Fases por sector: una ventana con su X que pone la fase por las letras de la referencia, sin pisar las que ya existen si se marca, y se puede deshacer', /id="modal-assign-fases"/.test(oikos) && /onclick="closeModal\('modal-assign-fases'\)"[^>]*><i class="fas fa-times sisdel-x-lg">/.test(oikos) && /function sectorOfUnit\(r\)[^\n]*match\(\/\^\[A-Za-z\]\+\/\)/.test(oikos) && /if \(keep && String\(r\.fase \|\| ''\)\.trim\(\)\) return false;/.test(oikos) && /if \(!targets\.length\) \{ showToast\('No hay nada que cambiar con eso\.'\); return; \}\s*History\.push\(\);/.test(oikos) && /id="res-assign-fase-btn" onclick="openAssignFases\(\)"/.test(oikos));
    yes('el nombre de una fase dice "Fase" una sola vez (Reportes y Recordatorios)', /function faseLabel\(f\)/.test(oikos) && /escapeHtml\(faseLabel\(f\)\) \+ '<\/option>'/.test(oikos));
    yes('la Tabla general es una linea por vecino: residente, fase y tipo, cada ano y mes, lo que debe, saldo a favor y hasta cuando cubre',
        /headers: \['Residente', 'Fase', 'Tipo'\]\.concat\(map\.columns\.map\(function \(c\) \{ return c\.label; \}\), \['Meses en mora', 'En mora desde', 'Cuotas vencidas', 'Por vencer', 'Mora a hoy', 'Total que debe', 'Saldo a favor', 'Pagado hasta'\]\)/.test(oikos)
        && /cellStatus: cells\.map\(function \(list\) \{ return \[null, null, null\]\.concat/.test(oikos) && /totals: \['TOTAL', '', ''\]/.test(oikos));
    yes('la Tabla general se filtra por fase, se ordena por deuda, por lote (como la hoja) o por nombre y muestra la cuota o la cuota con su mora; se recuerda en el equipo',
        ['pm-fase', 'pm-order', 'pm-view', 'rep-paymap-filters'].every((id) => oikos.includes(`id="${id}"`)) && /localStorage\.setItem\('sisdel_tabla_orden', payMapOrder\)/.test(oikos)
        && /sisdelPayMap\(\{ fase: payMapFase, order: payMapOrder, search: payMapSearch, coverage: true, mora: withMora \}\)/.test(oikos) && /if \(key === 'pay-map'\) payMapPrepareFilters\(\);/.test(oikos));
    yes('los meses que cubre el saldo a favor salen "Adelantado" en verde (con su leyenda)', /coverageOf: extra\.coverage \?/.test(oikos) && /'Adelantado'/.test(oikos) && /"Adelantado": cubierto con su saldo a favor/.test(oikos));
    yes('Morosos, la Tabla general y el Listado de propietarios se pueden sacar solo de lotes o solo de casas, y lo dicen en su texto', /<select id="rep-type" onchange="repTypeChanged\(this\.value\)"/.test(oikos) && /(?:const|let) residents = extra\.only \|\| reportResidents\(\);/.test(oikos) && /R\.ownersList\(reportResidents\(\), /.test(oikos) && (oikos.match(/unitTypeFilterText\(repTypeFilter\)/g) || []).length === 7 && /const byResident = key === 'morosos' \|\| key === 'mora-list' \|\| key === 'pay-map' \|\| key === 'owners' \|\| key === 'adelantados' \|\| key === 'marbetes' \|\| key === 'visitas';/.test(oikos));
    // Lo que debe el residente: cuotas y cargos pendientes + mora = TOTAL QUE DEBE, en la pantalla y en las cuatro salidas
    yes('el Estado de cuenta muestra cuotas y cargos pendientes + mora = TOTAL QUE DEBE y la tabla de cuotas pendientes', ['ec-pending', 'ec-overdue', 'ec-upcoming', 'ec-mora', 'ec-total-due', 'ec-pending-wrap', 'ec-pending-body', 'ec-pending-foot'].every((id) => oikos.includes(`id="${id}"`)) && /= Total que debe/.test(oikos) && /Saldo sin mora/.test(oikos));
    yes('el PDF, la impresion, el Excel y WhatsApp traen primero el total que debe y la tabla de cuotas pendientes', /doc\.text\('= TOTAL QUE DEBE'/.test(oikos) && /'= Total que debe', formatMoney\(d\.total\)/.test(oikos) && /label: 'TOTAL QUE DEBE', value: money\(d\.total\)/.test(oikos) && /title: 'Cuotas pendientes y su mora'/.test(oikos) && (oikos.match(/ecPendingTable\(dd\.list, (?:true|false)\)/g) || []).length === 2);
    yes('la impresion y el PDF no parten los montos ni el saldo en dos lineas', (() => {
        const printBody = (oikos.match(/function printEstadoCuenta\(\) \{[\s\S]*?const w = window\.open/) || [''])[0];
        const pdfBody = (oikos.match(/function downloadEstadoCuentaPDF\((?:asDoc)?\) \{[\s\S]*?doc\.save\(/) || [''])[0];
        return (printBody.match(/white-space:nowrap/g) || []).length >= 10 && (pdfBody.match(/cellWidth: 'wrap'/g) || []).length >= 8;
    })());
    yes('la tabla de cuotas pendientes escapa lo que escriben los usuarios (el concepto de un cargo) en pantalla e impresion', /\$\{ecEsc\(r\.label\)\}/.test(oikos) && /\$\{esc\(r\.label\)\}/.test(oikos));
    yes('la vista Con movimientos sin regla de mora no cambia (ecDebt devuelve null y queda el saldo de siempre)', /if \(!ms \|\| typeof SisdelReportesOikos === 'undefined'\) return null;/.test(oikos) && /dd \? 'Saldo sin mora' : 'Saldo'/.test(oikos));
    yes('el PDF del Estado de cuenta cambia los signos que su fuente no tiene (latin1)', /function downloadEstadoCuentaPDF\((?:asDoc)?\)[\s\S]{0,900}SisdelReportExport\.latin1\(v\)/.test(oikos) && /L\(row\.concept\)/.test(oikos) && /doc\.text\(L\(r\.unit \+ ' - ' \+ r\.name\), 14, 40\);/.test(oikos));
    // Estado de cuenta: solo las cuotas pendientes (pedido del usuario el 2026-11-20)
    yes('el detalle de cada cuota pendiente ("Pendiente de pago diciembre 2026") va un 30 % mas grande (18.2 px) y en negrita (2026-12-13)', /<span class="ec-due-label text-\[18\.2px\] leading-snug font-bold">\$\{ecEsc\(r\.label\)\}<\/span>/.test(oikos) && /<table class="w-full text-left border-collapse text-sm">\s*<thead id="ec-due-head"/.test(oikos));
    yes('el Estado de cuenta tiene dos vistas y abre siempre en Cuotas pendientes (tambien las salidas desde el pago)', ['ec-tabs', 'ec-tab-pending', 'ec-tab-movs', 'ec-pane-pending', 'ec-pane-movs'].every((id) => oikos.includes(`id="${id}"`))
        && /onclick="ecSetView\('pending'\)"/.test(oikos) && /onclick="ecSetView\('movs'\)"/.test(oikos) && /ecResidentId = r\.id;\s*ecView = 'pending';/.test(oikos) && /<div id="ec-pane-movs" class="hidden">/.test(oikos));
    yes('el estado de cuenta pide pagar en los primeros cinco dias, 30 % mas grande y en negrita (pantalla, impresion y PDF), con la nota de mora aparte', /function ecPayRequest\(\) \{ return 'Agradeceríamos pagar su cuota los primeros cinco días de cada mes; eso nos ayudará a cumplir con los pagos de todos los servicios correspondientes\.'; \}/.test(oikos) && /class="text-\[14\.3px\] [^"]*font-bold[^"]*" id="ec-pay-request"/.test(oikos) && /font-size:14\.3px;font-weight:700[^>]*>\$\{ecEsc\(ecPayRequest\(\)\)\}/.test(oikos) && /doc\.setFont\('helvetica', 'bold'\); doc\.setFontSize\(9\.1\)[\s\S]{0,120}splitTextToSize\(L\(ecPayRequest\(\)\)/.test(oikos) && !/lo que falta pagar de cada cuota/.test(oikos));
    yes('Cuotas pendientes: las cifras, la tabla (con la mora solo si aplica) y el aviso de al dia', ['ec-due-box', 'ec-due-capital', 'ec-due-count', 'ec-due-mora-card', 'ec-due-total', 'ec-due-head', 'ec-due-body', 'ec-due-foot', 'ec-due-empty', 'ec-due-note'].every((id) => oikos.includes(`id="${id}"`))
        && /showMora: withMora \|\| list\.mora > 0/.test(oikos) && /headers: m \? \['Cuota', 'Pendiente', 'Mora', 'Total'\] : \['Cuota', 'Pendiente'\]/.test(oikos));
    yes('cuotas pendientes: cada fila dice el mes que debe ("Pendiente de pago noviembre 2026") y no hay columna Vence (pantalla, impresion, PDF, Excel y WhatsApp)', /function ecMonthOwedLabel\(period\) \{ const \{ y, m \} = feePeriodParts\(period\); return `Pendiente de pago \$\{String\(FEE_MONTHS_ES\[m\] \|\| '\?'\)\.toLowerCase\(\)\} \$\{y\}`; \}/.test(oikos) && /return longLabel \? ecMonthOwedLabel\(item\.period\)/.test(oikos) && !/function (renderEcDue|printEcDue)\(\) \{[\s\S]{0,4000}?th\('Vence'\)/.test(oikos));
    yes('sin regla de mora las cuotas pendientes salen del motor con el plazo de 35 dias y el total del libro', /SisdelReportesOikos\.withDueDates\(SisdelMora\.stateOf\(r\.id, Store\.get\('transactions'\) \|\| \[\], \{\}, today\), sisdelPeriodDue, today\)/.test(oikos) && /\(parseFloat\(sisdelLedgerBalance\(r\.id\)\) \|\| 0\) - \(state\.moraDaily \|\| 0\) \+ \(state\.moraWaived \|\| 0\)/.test(oikos));
    yes('imprimir, PDF, Excel y WhatsApp sacan la vista elegida', /if \(ecView !== 'movs'\) return printEcDue\(\);/.test(oikos) && /if \(ecView !== 'movs'\) return downloadEcDuePDF\(\);/.test(oikos) && /const model = ecView === 'movs' \? ecReportModel\(false\) : ecDueModel\(false\);/.test(oikos) && /const model = ecView === 'movs' \? ecReportModel\(true\) : ecDueModel\(true\);/.test(oikos));
    yes('la vista escapa lo que escriben los usuarios y no pone ids dentro del onclick', (() => {
        const body = (oikos.match(/function renderEcDue\(\) \{[\s\S]*?\n        \}\n/) || [''])[0];
        const print = (oikos.match(/function printEcDue\(\) \{[\s\S]*?const w = window\.open/) || [''])[0];
        return /\$\{ecEsc\(r\.label\)\}/.test(body) && /data-tx="\$\{ecEsc\(r\.id\)\}" onclick="openTxDetail\(this\.dataset\.tx\)"/.test(body) && /\$\{ecEsc\(x\.label\)\}/.test(print) && /\$\{ecEsc\(r\.name\)\}/.test(print) && /\$\{ecEsc\(k\.condo\)\}/.test(print) && /condo: s\.name \|\| 'OIKOS'/.test(oikos)
            && (print.match(/white-space:nowrap/g) || []).length >= 3;
    })());
    // El diseno del estado de cuenta (2026-12-02: el usuario eligio la propuesta C, con talon de pago, en azul en vez del verde)
    yes('impresion y PDF con el diseno elegido: condominio, recuadro ESTADO DE CUENTA (corte, referencia, pagar antes de), datos del residente, resumen, tabla con su estado, banco y talon de pago, en azul', (() => {
        const print = (oikos.match(/function printEcDue\(\) \{[\s\S]*?const w = window\.open/) || [''])[0];
        const pdf = (oikos.match(/function buildEcDuePdf\(dd\) \{[\s\S]*?\n            return doc;\n        \}/) || [''])[0];
        const both = ['ESTADO DE CUENTA', 'Referencia', 'Pagar antes de', 'DATOS DEL RESIDENTE', 'RESUMEN DE SU CUENTA', 'TOTAL A PAGAR', 'Mes pendiente', 'DEPOSITE EN', 'No. de boleta', 'Recibido por'];
        return both.every((t) => print.includes(t) && pdf.includes(t)) && print.includes('TALÓN DE PAGO') && pdf.includes("L('TALÓN DE PAGO')")
            && print.includes("'#1E4E8C'") && pdf.includes('BLUE = [30, 78, 140]') && !/0F4C5C|15, 76, 92/.test(print + pdf)
            && /new jsPDF\(\{ format: 'letter' \}\)/.test(pdf) && /Página ' \+ i \+ ' de ' \+ pages/.test(pdf) && /if \(k\.owes\) \{/.test(pdf) && /const talonHtml = k\.owes \?/.test(print);
    })());
    yes('el documento no pone el telefono completo, toma el banco favorito solo si este usuario ve Bancos y escapa lo que escriben los usuarios', /phone: digits\.length >= 4 \? '\*\*\*\*-' \+ digits\.slice\(-4\) : ''/.test(oikos) && /const bd = bankData\(\);\s*if \(bd\.api && bd\.ready\)/.test(oikos)
        && (() => { const print = (oikos.match(/function printEcDue\(\) \{[\s\S]*?const w = window\.open/) || [''])[0]; return ['ecEsc(k.condo)', 'ecEsc(r.name)', 'ecEsc(k.unit)', 'ecEsc(k.fase)', 'ecEsc(k.ref)', 'ecEsc(k.bank.number)', 'ecEsc(k.bank.holder)', 'ecEsc(x.label)', 'ecEsc(st)'].every((t) => print.includes(t)); })());
    yes('pagar antes de: el dia antes del proximo cargo de mora, el vencimiento de la cuota en su plazo o "De inmediato"', /if \(next\) payBy = ecDayText\(lastDay\);\s*else if \(late\.length\) payBy = 'De inmediato';/.test(oikos) && /no se le carga más mora; el \$\{ecLongDay\(next\.date\)\} se cargarían/.test(oikos));
    yes('WhatsApp junta las cuotas por ano cuando son muchas (como mucho 12 lineas)', /if \(forText && list\.rows\.length > 12\) \{\s*const groups = SisdelReportesOikos\.pendingByYear\(list, \{ max: 11 \}\);/.test(oikos));
    // OIKOS en el celular y Contabilidad sin la lista (pedido del usuario el 2026-11-20)
    yes('en el celular el menu de OIKOS se esconde, se abre con su boton y se cierra al elegir una opcion', /@media \(max-width: 767px\), \(max-width: 1023px\) and \(pointer: coarse\) \{\s*#oikos-sidebar \{ position: fixed;[^}]*transform: translateX\(-100%\)/.test(oikos) && /body\.oikos-menu-open #oikos-sidebar \{ transform: none;/.test(oikos)
        && /<aside id="oikos-sidebar"/.test(oikos) && /id="oikos-menu-btn" onclick="oikosMenu\(true\)"/.test(oikos) && /<div id="oikos-menu-backdrop" onclick="oikosMenu\(false\)"><\/div>/.test(oikos) && /oikosMenu\(false\);\s*\/\/ SISDEL: en el celular, al elegir una opcion/.test(oikos));
    // Pedido del usuario el 2026-12-12 (captura del telefono acostado, 844 px): el menu abatible vale tambien hasta 1023 px en una
    // pantalla tactil; lo demas del celular (encabezado mas bajo, sin fecha, columnas de Residentes) sigue en menos de 768 px
    yes('el menu abatible vale tambien con el telefono acostado (hasta 1023 px, pantalla tactil) y lo demas del celular sigue en menos de 768 px', /@media \(max-width: 767px\), \(max-width: 1023px\) and \(pointer: coarse\) \{[^@]*#oikos-menu-btn \{ display: inline-flex; \}[^@]*\}\s*@media \(max-width: 767px\) \{\s*#oikos-header \{[^}]*height: 3\.25rem; \}\s*#current-date \{ display: none; \}/.test(oikos)
        && !/pointer: coarse\) \{[^@]*#current-date/.test(oikos));
    yes('en el celular la lista de Residentes cabe (sin DPI, telefono ni lote) y la barra de SISDEL va en una linea', /#view-residents table tr > th:nth-child\(3\)/.test(oikos) && /\.fin-bar \{ flex-wrap: nowrap;/.test(read('finanzas.html')) && /\.sync-pill\[data-state="ok"\] #syncText \{ display: none; \}/.test(read('finanzas.html')));
    yes('Contabilidad ya no trae la lista completa de movimientos ni sus filtros, y lleva al Estado de cuenta general', !oikos.includes('id="accounting-table-body"') && !/onclick="setTxFilter\(/.test(oikos) && /id="acc-moves-note"/.test(oikos) && /function openMovementsReport\(\) \{\s*navigate\('reports'\);\s*selectReport\('account-statement'\);/.test(oikos));
    // Ingreso y Gasto son los botones principales de Contabilidad: mas grandes y de color lleno (2026-12-04)
    yes('Ingreso y Gasto resaltan en Contabilidad (grandes y de color lleno) y Cargo queda secundario', /<button onclick="openModal\('modal-income'\)" class="acc-main-btn [^"]*bg-emerald-600 text-white[^"]*text-base font-bold/.test(oikos)
        && /<button onclick="openModal\('modal-expense'\)" class="acc-main-btn [^"]*bg-rose-600 text-white[^"]*text-base font-bold/.test(oikos) && /<button onclick="openModal\('modal-bulk-charge'\)" class="[^"]*text-sm font-semibold[^"]*border-slate-300/.test(oikos));
    // Contabilidad: solo los ultimos 8 movimientos de dinero y el boton "Ver todos los movimientos" (2026-12-04)
    const accCard = (oikos.match(/<div id="acc-moves-note"[\s\S]*?\n {20}<\/div>/) || [''])[0];
    const accJs = oikos.slice(oikos.indexOf('function lastCashMovements()'), oikos.indexOf('function renderCharges()'));
    // Pedido del usuario el 2026-12-12: un icono pequeno en el pago con recibo SAT certificado
    yes('Ultimos movimientos: el pago con documento certificado ante la SAT lleva un icono pequeno, solo donde se ve lo de la SAT', /function accFelIcon\(tx, esc\) \{\s*if \(!felReadable\(\) \|\| !felCash\(tx\)\) return '';/.test(accJs)
        && /class="acc-fel shrink-0 text-\[11px\][^"]*\$\{title \? '' : ' hidden'\}"[^>]*><i class="fas fa-file-invoice"><\/i><\/span>/.test(accJs) && /\$\{accFelIcon\(t, esc\)\}/.test(accJs)
        && /function accFelTitle\(found\) \{[^\n]*felCertified\(found\) \?/.test(accJs));
    yes('el icono pregunta por cada pago de la lista como mucho cada medio minuto y sigue a lo ultimo que se supo del documento', /var ACC_FEL_FRESH_MS = 30 \* 1000;/.test(accJs)
        && /if \(now - \(accFelAt\[tx\.id\] \|\| 0\) < ACC_FEL_FRESH_MS\) return;\s*accFelAt\[tx\.id\] = now;/.test(accJs) && /accFelRefresh\(list\);/.test(accJs)
        && /felFound\[txId\] = found;\s*accFelAt\[txId\] = Date\.now\(\);\s*accFelPaint\(txId\);/.test(oikos) && /accFelPaint\(st\.txId\);/.test(oikos));
    // Pedido del usuario el 2026-12-13: la ventana del movimiento mas ordenada, mas grande y clara
    const detailJs = oikos.slice(oikos.indexOf('function openTxDetail(txId) {'), oikos.indexOf('function downloadEstadoCuentaPDF('));
    yes('la ventana del movimiento es mas ancha y siempre clara (como el Estado de cuenta), con el monto en grande arriba y los datos en una lista de dos columnas',
        /<div id="modal-tx-detail" class="oikos-claro fixed inset-0 /.test(oikos) && /\.dark #modal-tx-detail\.oikos-claro > div \{ color: #0f172a; color-scheme: light; \}/.test(oikos)
        && /<div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-\[92vh\] overflow-y-auto" id="tx-detail-card">/.test(oikos)
        && /<p class="mt-3 text-4xl font-bold tracking-tight tabular-nums /.test(detailJs) && /sm:grid-cols-\[11rem_minmax\(0,1fr\)\]/.test(detailJs)
        && ['Residente', 'Concepto', 'Aplicado a', 'No. de documento', 'Cuenta destino', 'Fecha del comprobante', 'Observaciones'].every((label) => detailJs.includes(`row('${label}'`))
        && /row\('Residente', [\s\S]{0,200}, 'tx-resident'\)/.test(detailJs) && /<div class="tx-applied space-y-0\.5">/.test(detailJs)
        && /return `<section class="\$\{tx\.deleted \? 'hidden' : ''\}" id="tx-fel" data-tx="\$\{id\}">/.test(oikos));
    yes('la ventana del movimiento: un solo boton lleno (Imprimir / Descargar), Anular con borde a la izquierda y sin el "Volver" repetido abajo',
        detailJs.indexOf('deleteTransaction(') < detailJs.indexOf('class="tx-apply-fix') && detailJs.indexOf('class="tx-apply-fix') < detailJs.indexOf('openVoucherOptions(')
        && /sm:mr-auto border-rose-200 text-rose-600/.test(detailJs) && /class="px-3 sm:px-5 py-2 bg-indigo-600 /.test(detailJs)
        && /let footerHtml = '';/.test(detailJs) && /footer\.classList\.toggle\('hidden', !footerHtml\);/.test(detailJs)
        && /onclick="closeModal\('modal-tx-detail'\); setTimeout\(\(\) => deleteTransaction\('\$\{esc\(tx\.id\)\}'\), 150\)"/.test(detailJs)
        && /onclick="closeModal\('modal-tx-detail'\); setTimeout\(\(\) => openVoucherOptions\('\$\{esc\(tx\.id\)\}'\), 200\)"/.test(detailJs));
    // Pedido del usuario el 2026-12-14: la imagen ampliada del documento se abria detras de la ventana del movimiento
    const zOf = (id) => Number((oikos.match(new RegExp('<div id="' + id + '" class="[^"]*\\bz-\\[(\\d+)\\]')) || [])[1]);
    yes('la imagen ampliada del documento se abre ENCIMA de la ventana del movimiento (y debajo de "Guardando"), mas grande y se cierra con Escape',
        zOf('modal-receipt-viewer') > zOf('modal-tx-detail') && zOf('modal-receipt-viewer') < zOf('modal-saving')
        && /viewReceiptImage\('\$\{esc\(tx\.id\)\}'\)/.test(detailJs) && /max-w-5xl p-4 sm:p-6 max-h-\[94vh\]/.test(oikos) && /id="receipt-viewer-img"[^>]*max-h-\[78vh\]/.test(oikos)
        && /if \(e\.key !== 'Escape' \|\| !viewer \|\| viewer\.classList\.contains\('hidden-section'\)\) return;[\s\S]{0,80}closeModal\('modal-receipt-viewer'\);\s*\}, true\);/.test(oikos));
    // Pedido del usuario el 2026-12-13: el mismo icono en el Estado de cuenta general, junto al No. de Documento
    const ledgerJs = oikos.slice(oikos.indexOf('function buildAccountStatementReport()'), oikos.indexOf('function buildAccountStatementReport()') + 9000);
    const paintJs = oikos.slice(oikos.indexOf('function paintReportTable()'), oikos.indexOf('function stripCellHtml('));
    yes('Estado de cuenta general: el pago con recibo SAT lleva el icono antes del No. de Documento y el icono se pinta en cualquier lista donde este el pago', /const icon = accFelIcon\(tx, bankEsc\);\s*return icon \? '<span class="inline-flex items-center justify-end gap-1\.5 whitespace-nowrap">' \+ icon \+ button \+ '<\/span>' : button;/.test(ledgerJs)
        && /felIcons: true,/.test(ledgerJs) && /class="acc-fel [^"]*" data-fel-tx="\$\{esc\(tx\.id\)\}"/.test(accJs)
        && /function accFelPaint\(txId\) \{[\s\S]{0,400}'\.acc-fel\[data-fel-tx="' \+[\s\S]{0,200}document\.querySelectorAll\(sel\)/.test(accJs));
    yes('en el reporte se pregunta solo por los pagos que se ven en pantalla (IntersectionObserver), con la misma espera de medio minuto, y la vigilancia se renueva con cada tabla', /function repFelWatch\(d, tbody\) \{\s*repFelStop\(\);\s*if \(!d \|\| !d\.felIcons \|\| !tbody\) return;/.test(accJs)
        && /new IntersectionObserver\(\(entries\) => \{\s*entries\.forEach\(\(entry\) => \{ if \(entry\.isIntersecting\) repFelAsk\(rows\.get\(entry\.target\)\); \}\);/.test(accJs)
        && /const row = icon\.closest\('tr'\) \|\| icon\.parentElement;[\s\S]{0,120}repFelObserver\.observe\(row\);/.test(accJs)
        && /function repFelAsk\(txId\) \{\s*if \(!txId \|\| Date\.now\(\) - \(accFelAt\[txId\] \|\| 0\) < ACC_FEL_FRESH_MS\) return;/.test(accJs)
        && /const emptyEl = document\.getElementById\('rep-empty'\);\s*repFelStop\(\);/.test(paintJs) && /repFelWatch\(d, tbody\);\s*\}\n/.test(paintJs));
    yes('Contabilidad muestra "Ultimos movimientos" y el boton dice "Ver todos los movimientos"', /Últimos movimientos/.test(accCard) && /<div id="acc-last-list"/.test(accCard)
        && /<button type="button" onclick="openMovementsReport\(\)"[^>]*>Ver todos los movimientos</.test(accCard) && !/Dónde están los movimientos/.test(oikos));
    yes('son los ultimos 8 pagos y gastos vivos (sin cuotas, cargos ni saldos de apertura), del mas reciente al mas antiguo', /const LAST = 8;/.test(accJs)
        && /filter\(t => t && !t\.deleted && isCajaTx\(t\)\)/.test(accJs) && /\.slice\(0, LAST\)/.test(accJs) && /time\.get\(b\)\[0\] - time\.get\(a\)\[0\]/.test(accJs));
    yes('cada fila abre su detalle sin el id dentro del onclick y escapa lo que viene de la base', /data-id="\$\{esc\(t\.id\)\}" onclick="openTxDetail\(this\.dataset\.id\)"/.test(accJs)
        && /\$\{esc\(main\)\}/.test(accJs) && /\$\{esc\(sub\)\}/.test(accJs) && !/\$\{(main|sub|who|t\.concept|t\.category)\}/.test(accJs));
    yes('solo se pinta con Contabilidad a la vista (la funcion se llama despues de cada cambio)', /if \(box && currentView === 'accounting'\)/.test(accJs));
    // Cuota del mes: privilegio con su nombre y, en cobro manual, la clave de quien la aplica
    const auth = read('functions/src/auth.js');
    yes('el privilegio se llama como el boton: "Cuota del mes: aplicarla a todos los residentes" y avisa que pide la clave en cobro manual', (() => { const k = P.itemOf('finanzas.cuotas_mes'); return !!k && /^Cuota del mes/.test(k.label) && /pide la clave/.test(k.description) && k.sensitive === true; })());
    yes('el servidor confirma SOLO la propia clave (usuario, condominio y estado), con 5 intentos y sin registrar el codigo', /const confirmOwnCode = onCall/.test(auth) && /found\.user\.id === uid/.test(auth) && /found\.user\.condominioId === token\.condominioId/.test(auth) && /CONFIRM_LIMIT = \{ max: 5,/.test(auth) && !/logger\.info\('confirmar clave', \{[^}]*code[,: ]/.test(auth) && /module\.exports = \{ login, verifyAccessCode, confirmOwnCode[, ]/.test(auth) && /confirmOwnCode, (easyLogin, )?deleteCondominio/.test(read('functions/index.js')));
    yes('finanzas.html le da a OIKOS el puente para confirmar la clave', /window\.sisdelConfirmCode = async \(code\) => \{[\s\S]{0,200}httpsCallable\('confirmOwnCode'\)/.test(read('finanzas.html')));
    yes('Cuota del mes en cobro manual pide la clave (y en automatico o fuera de SISDEL queda la pregunta de siempre)', /function feeRunNeedsKey\(settings\) \{ return \(settings\.feeMode \|\| 'auto'\) === 'manual' && !!sisdelConfirmBridge\(\); \}/.test(oikos) && /if \(feeRunNeedsKey\(s\)\) \{ openFeeConfirm\(summary, \(\) => commitFeeRun\(period\)\); return; \}/.test(oikos) && /if \(!confirm\(`¿Aplicar la cuota de/.test(oikos));
    yes('la cuota solo se aplica despues de que el servidor confirme la clave (falla cerrada si no se puede verificar) y se recalcula a quien le toca', /if \(!result \|\| result\.ok !== true\) return fail\('Clave incorrecta/.test(oikos) && /no se aplicó ninguna cuota/.test(oikos) && /function commitFeeRun\(period\) \{[\s\S]{0,400}const targets = feeRunTargets\(\);[\s\S]{0,120}if \(targets\.period !== period\) return;/.test(oikos));
    yes('la ventana de la clave es de contrasena (type=password) dentro de un formulario (al cerrarla se borra la clave) con su X, y si se cierra mientras el servidor verifica no se aplica nada', /id="fc-code"[^>]*type="password"|type="password" id="fc-code"/.test(oikos) && /<form autocomplete="off" onsubmit="event\.preventDefault\(\); submitFeeConfirm\(\)">/.test(oikos) && /onclick="closeModal\('modal-fee-confirm'\)"[^>]*><i class="fas fa-times sisdel-x-lg">/.test(oikos) && /function closeFeeConfirm\(\) \{\s*feeConfirmAction = null;/.test(oikos) && /if \(action && stillOpen\) action\(\);/.test(oikos) && /input\.value = ''; input\.focus\(\)/.test(oikos));
    // Cada reporte ofrece Imprimir, PDF, Excel, WhatsApp y su grafica de barras
    const repDetail = oikos.slice(oikos.indexOf('id="rep-detail"'), oikos.indexOf('id="rep-table-wrap"'));
    yes('la pantalla de Reportes trae grafica, Imprimir, PDF, Excel y WhatsApp', ['toggleReportChart()', 'printCurrentReport()', 'downloadCurrentReportPDF()', 'exportCurrentReportExcel()', 'shareCurrentReportWhatsApp()'].every((f) => repDetail.includes(`onclick="${f}"`)));
    yes('la ventana del reporte financiero trae grafica, Imprimir, PDF, Excel y WhatsApp', ['toggleSummaryChart()', 'printReport()', 'downloadReportPDF()', 'exportReportExcel()', 'shareReportWhatsApp()'].every((f) => oikos.includes(`onclick="${f}"`)));
    // Totales por hoja del PDF de los reportes (pedido del usuario el 2026-12-13 con el Estado de cuenta general de Delco II)
    const repPdf = oikos.slice(oikos.indexOf('function downloadCurrentReportPDF()'), oikos.indexOf('// SISDEL: opciones comunes de los calculos de finanzas/sisdel-reportes.js'));
    yes('el PDF de los reportes ya no repite el total en cada hoja: cada hoja lleva el suyo y la ultima el total del reporte (las tablas de resumen del final si llevan su pie)', !/\bfoot,/.test(repPdf.slice(0, repPdf.indexOf('(d.extraTables || []).forEach'))) && !/showFoot/.test(repPdf.slice(0, repPdf.indexOf('(d.extraTables || []).forEach'))) && repPdf.includes('(d.extraTables || []).forEach') && /SisdelReportesOikos\.pageTotals\(d, rowPage, modes\)/.test(repPdf) && /'Total de esta hoja'/.test(repPdf) && /grand\[0\] = 'TOTAL DEL REPORTE'/.test(repPdf) && /margin: d\.totals \? \{ bottom: 14 \+ 2 \* totalRowH \+ 2 \}/.test(repPdf));
    yes('la impresion de los reportes lleva el total una sola vez, al final (el tfoot no se repite en cada hoja)', /tfoot\{display:table-row-group\}/.test(oikos.slice(oikos.indexOf('function printCurrentReport()'), oikos.indexOf('function downloadCurrentReportPDF()'))));
    yes('el Estado de cuenta general sin saldo inicial en un condominio con settings.statementOpeningBalance = false (Delco II)', /const withOpening = \(Store\.get\('settings'\) \|\| \{\}\)\.statementOpeningBalance !== false;/.test(oikos) && /if \(from && withOpening\) \{/.test(oikos) && /withOpening \? 'Saldo' : 'Saldo del período'/.test(oikos));
    // Listado de vecinos con morosidad (pedido del usuario el 2026-11-20)
    yes('el Listado de vecinos con morosidad esta en la lista de reportes de OIKOS, con su nombre y su filtro propio', /id="rep-tab-mora-list"/.test(oikos) && /'mora-list': 'Listado de vecinos con morosidad'/.test(oikos) && /id="rep-moralist-filters"/.test(oikos) && /if \(key === 'mora-list'\) moraListPrepareFilters\(\);/.test(oikos) && /else if \(currentReportKey === 'mora-list'\) currentReportData = buildMoraListReport\(\);/.test(oikos));
    yes('el listado usa buscador inteligente, fase, orden (por lote, deuda o alfabetico) y minimo de meses', ['ml-search', 'ml-fase', 'ml-order', 'ml-dir', 'ml-min'].every((id) => oikos.includes(`id="${id}"`)) && /sisdelPayMap\(\{ fase: moraListFase, order: 'unit', search: moraListSearch, mora: ranged, monthsFrom: ranged \? \(moraListFrom \|\| '1900-01'\) : '' \}\)/.test(oikos) && /SisdelReportesOikos\.moraList\(map, \{ minMonths: moraListMin, order: moraListOrder, dir: moraListDir, from: moraListFrom, to: moraListTo \}\)/.test(oikos) && /sisdel_mora_orden/.test(oikos) && /sisdel_mora_sentido/.test(oikos));
    yes('el listado se ordena por lote, morosidad (meses), total adeudado o nombre, en sentido ascendente o descendente', ['unit', 'months', 'debt', 'name'].every((v) => oikos.includes(`<option value="${v}">`)) && /<option value="desc">Descendente/.test(oikos) && /function moraListNaturalDir\(order\)/.test(oikos) && /moraListFiltersChanged\('order'\)/.test(oikos));
    yes('el listado pinta de rojo los meses adeudados, fija el lote y el nombre y trae su total, WhatsApp y grafica', /a > 0 \? 'owed' : null/.test(oikos) && /pinCols: 2/.test(oikos) && /d\.pinCols === 2/.test(oikos) && /headers: \['Lote \/ Casa', 'Nombre', 'Teléfono'\]\.concat\(list\.columns\.map\(function \(c\) \{ return c\.label; \}\), \['Meses', 'Cuotas adeudadas', 'Mora', 'Total adeudado'\]\)/.test(oikos) && /compact: \{\s*headers: \['Lote', 'Nombre', 'Meses', 'Total adeudado'\]/.test(oikos) && /chartLabel: 'Cuotas vencidas por período'/.test(oikos));
    yes('el nombre del vecino va en negrita y un 20 % mas grande en pantalla, impresion, PDF y Excel (emphasisCols)', /emphasisCols: \[1\]/.test(oikos) && /'font-weight:700;font-size:' \+ emphScale\(i\) \+ 'em'/.test(oikos) && /return \(d\.emphasisScale && d\.emphasisScale\[i\]\) \|\| 1\.2;/.test(oikos) && /const emphPx = \(i\) => Math\.round\(12 \* \(\(d\.emphasisScale && d\.emphasisScale\[i\]\) \|\| 1\.2\) \* 10\) \/ 10;/.test(oikos) && /fontStyle: 'bold', fontSize: Math\.round\(pdfBodySize \* \(\(d\.emphasisScale && d\.emphasisScale\[i\]\) \|\| 1\.2\) \* 10\) \/ 10/.test(oikos) && /report\.emphasisCols/.test(read('finanzas/sisdel-reportes.js')));
    yes('la impresion y el PDF llevan la leyenda de colores y el PDF el pie con "Pagina X de Y"', /SISDEL_LEGEND_COLORS/.test(oikos) && (oikos.match(/\(d\.legend \|\| \[\]\)\.length/g) || []).length >= 2 && /'Página ' \+ p \+ ' de ' \+ pageCount/.test(oikos));
    // Por periodo, con telefono, cuota y mora, y el aviso a los vecinos por WhatsApp (pedido del usuario el 2026-12-03)
    yes('el listado se saca por periodo: desde y hasta con una lista de mes y otra de año (solo el año = el año completo), Todo, Este año, Año pasado y Últimos 6 meses; "desde" despues de "hasta" se da vuelta',
        ['ml-from-m', 'ml-from-y', 'ml-to-m', 'ml-to-y'].every((id) => oikos.includes(`<select id="${id}" onchange="moraListFiltersChanged()"`)) && !/type="month" id="ml-/.test(oikos)
        && /if \(!m && !y\) return '';\s*return \(y \|\| thisYear\) \+ '-' \+ \(m \|\| \(end \? '12' : '01'\)\);/.test(oikos) && /function moraListSetPeriod\(from, to\)/.test(oikos)
        && ['all', 'year', 'last', '6'].every((k) => oikos.includes(`onclick="moraListPeriodPreset('${k}')" data-ml-preset="${k}"`))
        && /if \(moraListFrom && moraListTo && moraListFrom > moraListTo\) \{ const t = moraListFrom; moraListFrom = moraListTo; moraListTo = t; \}/.test(oikos)
        && /function moraListPeriodText\(\)/.test(oikos) && /' · período: ' \+ period/.test(oikos));
    yes('cada vecino trae su telefono, las cuotas adeudadas, la mora (siempre, aunque sea cero) y el total, y lo dicen los totales',
        /\[show\(r\.unit \|\| '—'\), nameOf\(r\), show\(r\.contact \|\| '—'\)\]\.concat\(x\.amounts\.map\(money\), \[x\.months \? String\(x\.months\) : '—', money\(x\.late\) \|\| '—', money\(x\.mora\) \|\| '—', formatMoney\(x\.total\)\]\)/.test(oikos)
        && /totals: \['TOTAL', count \+ \(count === 1 \? ' vecino' : ' vecinos'\), ''\]\.concat\(total\.byColumn\.map\(money\), \[String\(total\.months\), formatMoney\(total\.late\), formatMoney\(total\.mora\), formatMoney\(total\.total\)\]\)/.test(oikos)
        && /nowrapCols: \[0, 1, 2\]/.test(oikos) && /leftCols: \[1, 2\]/.test(oikos));
    yes('Avisar a los vecinos del listado: por el WhatsApp oficial (el envio del servidor) o desde mi WhatsApp (uno por uno), con el mensaje por morosidad y SOLO esos vecinos marcados',
        /id="ml-send"/.test(oikos) && /onclick="moraListSend\('oficial'\)"/.test(oikos) && /onclick="moraListSend\('mine'\)"/.test(oikos)
        && /async function moraListSend\(kind\) \{[\s\S]{0,900}openReminders\(\);\s*if \(currentRemMode !== 'mora'\) setReminderMode\('mora'\);\s*usable\.forEach\(function \(r\) \{ remSelected\.add\(String\(r\.id\)\); \}\);\s*remOnlySelected = true;[\s\S]{0,300}renderRemindersList\('seleccion'\);[\s\S]{0,250}if \(official\) await sendRemindersToAll\(\);\s*else remManualStart\(\);/.test(oikos)
        && /moraListShownIds = list\.rows\.map\(function \(x\) \{ return String\(x\.row\.resident\.id\); \}\);/.test(oikos)
        && /official\.classList\.toggle\('hidden', !remBridge\(\)\);/.test(oikos));
    yes('comprobar la conexion de WhatsApp mientras ya se comprueba espera ese resultado (enviar justo al abrir sabe si el canal es el oficial)',
        /if \(remConnBusy && remConnPromise\) return remConnPromise;/.test(oikos) && /remConnPromise = checkRemConnectionNow\(bridge\);/.test(oikos));
    yes('el aviso a los vecinos del listado se oculta y se bloquea sin "Mensajes masivos a los residentes"',
        /\|moraListSend\)\\\(\/, \['residentes_contactar'\]\]/.test(read('finanzas-bloqueo.js')) && /'#modal-contact', '#ml-send'\]\]/.test(read('finanzas-bloqueo.js')));
    yes('la logica del listado vive en sisdel-reportes.js y se exporta', /function moraList\(map, opts\)/.test(read('finanzas/sisdel-reportes.js')) && /paymentMap, moraList, ownersList/.test(read('finanzas/sisdel-reportes.js')));
    yes('todas las graficas de los reportes son de barras', !/chartType: '(?!bar')/.test(oikos) && (oikos.match(/chartType: 'bar'/g) || []).length === 16);
    // Impresion de marbetes por fase (pedido del usuario el 2026-11-20)
    // Pago de marbetes (pedido del usuario el 2026-12-01): un concepto fijo del Cargo Especial y del Ingreso
    yes('el Cargo Especial y el Ingreso ofrecen "Pago de marbetes" (escapado, sin repetirse y sin guardarse en la lista de conceptos usados)',
        /function fixedIncomeConcepts\(\) \{ return \['Pago de marbetes'\]; \}/.test(oikos) && (oikos.match(/\$\{incomeConceptOptions\(cus\)\}/g) || []).length === 2
        && /<option value="fee">' \+ ds \+ '<\/option>' \+ incomeConceptOptions\(cus\) \+ '<option value="custom">Personalizar\.\.\.<\/option>'/.test(oikos)
        && /if \(conceptSel !== 'fee' && !isFixedIncomeConcept\(concept\)\)/.test(oikos) && /SisdelBusqueda\.escapeHtml\(c\)/.test(oikos)
        && !/cus\.map\(c => /.test(oikos));
    // Anular un ingreso o un egreso (pedido del usuario el 2026-12-04: "crear opcion para anular un ingreso o egreso... eso revierte
    // tambien lo que agrego o debito en modulo de bancos... solo la tenga el usuario con el privilegio asignado")
    {
        const blq = read('finanzas-bloqueo.js');
        const rules = read('firestore.rules');
        const sync = read('finanzas-sync.js');
        yes('Contabilidad trae "Anular un ingreso o un egreso" con los ultimos movimientos, y su ventana con la busqueda y la confirmacion',
            /<button type="button" id="btn-annul-open" onclick="openAnnulSearch\(\)"/.test(oikos) && oikos.indexOf('id="btn-new-exp"') < oikos.indexOf('id="btn-annul-open"')
            && (oikos.match(/<div id="acc-moves-note"[\s\S]*?\n {20}<\/div>/) || [''])[0].includes('id="btn-annul-open"')
            && ['modal-annul', 'annul-search-pane', 'annul-type-income', 'annul-type-expense', 'annul-range', 'annul-q', 'annul-results', 'annul-confirm-pane', 'annul-tx', 'annul-effects', 'annul-chips', 'annul-reason', 'annul-confirm'].every((id) => oikos.includes(`id="${id}"`)));
        yes('anular sin motivo abre la ventana de confirmar (ya no el cuadro del navegador); con el motivo anula y guarda quien lo hizo',
            /if \(reason === null\) \{ openAnnul\(tx\.id\); return false; \}/.test(oikos) && !/const reason = prompt\(`Anular /.test(oikos)
            && /if \(who && who\.id\) \{ tx\.deleted_by = String\(who\.id\); tx\.deleted_by_name = String\(who\.name \|\| ''\)\.slice\(0, 120\); \}/.test(oikos)
            && !/Movimiento anulado \(Ctrl\+Z para deshacer\)/.test(oikos));
        yes('la confirmacion dice lo que cambia: el saldo del residente (con su mora), el comprobante y la cuenta de Bancos con su saldo antes y despues',
            /function annulResidentAfter\(r, tx\)/.test(oikos) && /SisdelMora\.statesByResident\(mine, s, localDayKey\(new Date\(\)\)\)/.test(oikos)
            && /const map = SisdelBancos\.automaticByAccount\(d\.accounts, d\.favorites, \[tx\]\);/.test(oikos) && /Su saldo pasa de \$\{annulEsc\(bankMoney\(bank\.before, a\.currency\)\)\} a/.test(oikos)
            && /queda ANULADO: si el residente lo tiene impreso, ya no vale/.test(oikos));
        yes('el motivo es obligatorio (5 letras o mas) y la busqueda solo trae pagos y gastos de dinero vivos, con la busqueda inteligente',
            /const ok = text\.length >= 5;[\s\S]{0,200}?document\.getElementById\('annul-confirm'\)\.disabled = !ok \|\| annulBusy \|\| annulFelPending\(\);/.test(oikos)
            && /\(Store\.get\('transactions'\) \|\| \[\]\)\.filter\(t => t && t\.type === annulType && isCashTx\(t\)/.test(oikos) && /SisdelBusqueda\.filter\(list, text, annulSearchFields\)/.test(oikos)
            && /data-type="\$\{annulEsc\(t\.type\)\}" data-id="\$\{annulEsc\(t\.id\)\}" onclick="deleteTransaction\(this\.dataset\.id\)"/.test(oikos));
        yes('el detalle del movimiento y el estado de cuenta dicen quien lo anulo',
            /\$\{tx\.deleted_by_name \? ' por ' \+ esc\(tx\.deleted_by_name\) : ''\}/.test(oikos) && /deletedBy: t\.deleted_by_name \|\| ''/.test(oikos));
        yes('privilegios: el boton y la busqueda con anular pagos o egresos, cada tipo con el suyo; la ventana con cualquier privilegio de anular',
            /\[\/\^\(openAnnulSearch\|annulSetType\|annulSearch\)\\\(\/, \['pagos_anular', 'egresos_anular'\]\]/.test(blq) && /\[\/\^annulConfirm\\\(\/, ANNUL_KEYS\]/.test(blq)
            && /\[\['pagos_anular', 'egresos_anular'\], \['#btn-annul-open', '#annul-search-pane'\]\]/.test(blq)
            && /\[\['pagos_anular'\], \['#annul-type-income', '#annul-results \[data-type="income"\]'\]\]/.test(blq)
            && /\[\['egresos_anular'\], \['#annul-type-expense', '#annul-results \[data-type="expense"\]'\]\]/.test(blq) && /'#modal-annul'\]\]/.test(blq));
        const pagos = P.itemOf('finanzas.pagos_anular');
        const egresos = P.itemOf('finanzas.egresos_anular');
        yes('los privilegios Anular ingresos y Anular egresos siguen siendo de gerente (solo el administrador; a otro se le marcan a mano) y dicen lo de Bancos',
            pagos.label === 'Anular ingresos (pagos)' && egresos.label === 'Anular egresos (gastos)' && /Bancos/.test(pagos.description) && /Bancos/.test(egresos.description)
            && JSON.stringify(pagos.autoRoles) === '["admin"]' && JSON.stringify(egresos.autoRoles) === '["admin"]' && P.has('admin', {}, 'finanzas.pagos_anular')
            && !P.has('operador', { 'finanzas.usar': true }, 'finanzas.pagos_anular') && P.has('operador', { 'finanzas.usar': true, 'finanzas.pagos_anular': true }, 'finanzas.pagos_anular'));
        yes('reglas: la anulacion puede anotar quien la hizo, solo la sesion y con un nombre corto; finanzas-sync.js lo sube con la anulacion',
            /function annulByOk\(\) \{\s*return \(!finChanged\(\)\.hasAny\(\['deleted_by'\]\) \|\| request\.resource\.data\.get\('deleted_by', ''\) == request\.auth\.uid\)/.test(rules)
            && /finChanged\(\)\.hasOnly\(\['deleted', 'deleted_at', 'deleted_reason', 'deleted_by', 'deleted_by_name', 'updated_at', 'server_at'\]\)\s*&& annulByOk\(\)/.test(rules)
            && /const MOVEMENT_ANNUL_KEYS = \['deleted', 'deleted_at', 'deleted_reason', 'deleted_by', 'deleted_by_name', 'restored_at', 'updated_at'\];/.test(sync));
        yes('el reporte Ingresos y egresos anulados esta en Ingresos y gastos despues del estado de cuenta general, con el privilegio del libro',
            oikos.indexOf('id="rep-tab-account-statement"') < oikos.indexOf('id="rep-tab-anulados"') && oikos.indexOf('id="rep-tab-anulados"') < oikos.indexOf('id="rep-tab-resumen"')
            && /anulados: 'Ingresos y egresos anulados'/.test(oikos) && /else if \(currentReportKey === 'anulados'\) currentReportData = buildAnnulledReport\(\);/.test(oikos)
            && /R\.annulledList\(Store\.getRaw\('transactions'\) \|\| \[\], \{ from, to, dayKey: localDayKey, residentName: annulResidentLabel \}\)/.test(oikos)
            && /headers: \['Anulado el', 'Anuló', 'Tipo', 'Fecha del movimiento', 'Comprobante', 'Documento', 'Residente o categoría', 'Monto', 'Motivo', 'Anulado después de'\]/.test(oikos)
            && /anulados: 'reportes_libro'/.test(blq) && /\{ id: 'anulados', key: 'finanzas\.reportes_libro', title: 'Ingresos y egresos anulados'/.test(rp)
            && /\|account-statement\|anulados\|correcciones\|resumen\)\$\//.test(read('finanzas.html')));
    }
    // Reimprimir el ultimo pago y el Historial de pagos por residente (pedido del usuario el 2026-12-04)
    {
        const blq = read('finanzas-bloqueo.js');
        yes('menu del residente: Reimprimir ultimo pago e Historial de pagos (con su id en data-id), en el menu de estado de cuenta y mensajes',
            /<button onclick="reprintLastPayment\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"[^>]*><i class="fas fa-receipt w-5"><\/i> Reimprimir último pago<\/button>/.test(oikos)
            && /<button onclick="openPaymentHistory\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"[^>]*><i class="fas fa-list-ol w-5"><\/i> Historial de pagos<\/button>/.test(oikos)
            && oikos.indexOf('reprintLastPayment(this.dataset.id)') > oikos.indexOf('id="menu-fav-${r.id}"') && oikos.indexOf('reprintLastPayment(this.dataset.id)') < oikos.indexOf('id="menu-${r.id}"'));
        yes('reimprimir: el ultimo pago en dinero sin anular (no el saldo a favor inicial ni una actualizacion de saldo) abre la ventana del comprobante como reimpresion; sin pagos, lo dice',
            /if \(!t \|\| t\.deleted \|\| t\.type !== 'income' \|\| String\(t\.resiId\) !== String\(residentId\) \|\| !isCajaTx\(t\)\) return;/.test(oikos)
            && /openVoucherOptions\(tx\.id, \{ reprint: true \}\);/.test(oikos) && /todavía no tiene pagos registrados en el sistema/.test(oikos) && /closeBtn\.textContent = reprint \? 'Cerrar' : 'Cerrar sin comprobante';/.test(oikos));
        yes('el comprobante se manda por WhatsApp (solo el de un residente): en el celular comparte el PDF y en la computadora lo descarga y abre su chat',
            /id="btn-voucher-whatsapp" onclick="shareVoucherWhatsApp\(\)"/.test(oikos) && /waBtn\.classList\.toggle\('hidden', !ecRes\);/.test(oikos)
            && /async function shareVoucherWhatsApp\(\)/.test(oikos) && /navigator\.share\(\{ files: \[file\], title: 'Comprobante '/.test(oikos) && /openMyWhatsApp\(r\.contact, text\)/.test(oikos));
        yes('el reporte Historial de pagos por residente esta en Cobranza despues de los pagos adelantados, con su nombre, filtros, periodo y construccion',
            oikos.indexOf('id="rep-tab-adelantados"') < oikos.indexOf('id="rep-tab-historial"') && oikos.indexOf('id="rep-tab-historial"') < oikos.indexOf('id="rep-tab-mora-discounts"')
            && /historial: 'Historial de pagos por residente'/.test(oikos) && ['kx-resident', 'kx-presets', 'kx-deleted', 'rep-historial-filters'].every((id) => oikos.includes(`id="${id}"`))
            && /if \(key === 'historial'\) historyPrepareFilters\(\);/.test(oikos) && /else if \(currentReportKey === 'historial'\) currentReportData = buildHistoryReport\(\);/.test(oikos)
            && /initResidentPicker\('kx-resident'\);/.test(oikos) && /R\.paymentHistory\(Store\.getRaw\('transactions'\) \|\| \[\], r\.id, \{ from, to, dayKey: localDayKey, includeDeleted: !!historyShowDeleted \}\)/.test(oikos));
        yes('el historial trae las columnas del kardex y cada movimiento abre su detalle', /const headers = \['Fecha', 'Documento', 'Concepto', 'Tipo', 'Cargo', 'Abono', 'Saldo'\];/.test(oikos) && /meta\.push\(\{ kind: 'tx', txId: x\.id, title: 'Ver el detalle del movimiento/.test(oikos) && /title = m\.title \|\| 'Ver el detalle del descuento';/.test(oikos));
        yes('privilegios: reimprimir y WhatsApp del comprobante con comprobantes; el historial con el de los reportes de cobranza (tambien desde el menu)',
            /\[\/\^\(reprintLastPayment\|shareVoucherWhatsApp\)\\\(\/, \['comprobantes'\]\]/.test(blq) && /\[\/\^selectReport\\\('historial'\\\)\/, \['reportes_morosos'\]\]/.test(blq)
            && /historial: 'reportes_morosos'/.test(blq) && blq.includes(`'#btn-voucher-whatsapp'`) && blq.includes(`'#rep-tab-historial'`) && blq.includes(`'#residents-table-body .dropdown button[onclick^="openPaymentHistory("]'`)
            && /\{ id: 'historial', key: 'finanzas\.reportes_morosos', title: 'Historial de pagos por residente'/.test(rp));
    }
    // Vecinos con pagos adelantados (pedido del usuario el 2026-12-01: nombre, telefono, lote y saldo a favor)
    {
        const adv = oikos.slice(oikos.indexOf('function buildAdvancedReport()'), oikos.indexOf('// ─── SISDEL: Impresion de marbetes por fase'));
        yes('Vecinos con pagos adelantados esta en la lista de OIKOS despues de la Tabla general, con su nombre, sus filtros y su acceso por la direccion',
            oikos.indexOf('id="rep-tab-pay-map"') < oikos.indexOf('id="rep-tab-adelantados"') && oikos.indexOf('id="rep-tab-adelantados"') < oikos.indexOf('id="rep-tab-mora-discounts"')
            && /adelantados: 'Vecinos con pagos adelantados'/.test(oikos) && ['ad-search', 'ad-fase', 'ad-show', 'ad-order'].every((id) => oikos.includes(`id="${id}"`))
            && /if \(key === 'adelantados'\) advancedPrepareFilters\(\);/.test(oikos) && /else if \(currentReportKey === 'adelantados'\) currentReportData = buildAdvancedReport\(\);/.test(oikos)
            && /\|pay-map\|adelantados\|historial\|owners\|/.test(read('finanzas.html')));
        yes('las columnas que pidio el usuario (nombre, telefono, lote y saldo a favor) y lo que se agrego: hasta donde alcanza y el ultimo pago',
            /headers: \['Nombre', 'Teléfono', 'Lote \/ Casa', 'Saldo a favor', 'Alcanza para', 'Último pago'\]/.test(adv) && /numericCols: \[3\]/.test(adv) && /emphasisCols: \[0\]/.test(adv));
        yes('el saldo a favor es el de la lista de Residentes (con la mora), le alcanza segun la cuota de su lote y el ultimo pago es dinero (isCashTx)',
            /creditOf: \(r\) => residentShownBalance\(r\)\.shown/.test(adv) && /feeOf: \(r\) => SisdelCuotas\.residentFee\(settings, r\)/.test(adv) && /firstPeriodOf: creditFirstPeriod/.test(adv)
            && /activeOf: isResidentActive/.test(adv) && /R\.advancedList\(residents, \{/.test(adv) && /t\.type !== 'income' \|\| t\.resiId === undefined \|\| t\.resiId === null \|\| !isCashTx\(t\)/.test(oikos));
        yes('los finiquitados van aparte en ambar (su saldo no se aplica solo) y lo dice el aviso; toque un vecino abre su estado de cuenta; grafica, WhatsApp y busqueda resaltada',
            /cellStatus: list\.rows\.map\(x => \[null, null, null, x\.active \? 'paid' : 'warn', null, null\]\)/.test(adv) && /notice: t\.closed \?/.test(adv)
            && /rowsMeta: list\.rows\.map\(x => \(\{ kind: 'resident', residentId: x\.resident\.id \}\)\)/.test(adv) && /compact: \{/.test(adv) && /chartValues: top\.map\(x => x\.credit\)/.test(adv)
            && /SisdelBusqueda\.filter\(residents, advancedSearch, residentSearchFields\)/.test(adv) && /SisdelBusqueda\.highlight\(/.test(adv));
        yes('el orden se recuerda en el equipo y el calculo vive en sisdel-reportes.js (advancedList) y se exporta',
            /localStorage\.setItem\('sisdel_adelantados_orden', advancedOrder\)/.test(oikos) && /function advancedList\(residents, opts\)/.test(read('finanzas/sisdel-reportes.js')) && /ownersList, advancedList, marbetesList,/.test(read('finanzas/sisdel-reportes.js')));
        yes('lo abre el privilegio de los reportes de cobranza (reportes_morosos) en la pantalla y en el panel Reportes',
            /adelantados: 'reportes_morosos'/.test(read('finanzas-bloqueo.js')) && /\[\/\^selectReport\\\('adelantados'\\\)\/, \['reportes_morosos'\]\]/.test(read('finanzas-bloqueo.js')) && /'#rep-tab-adelantados'/.test(read('finanzas-bloqueo.js'))
            && /\{ id: 'adelantados', key: 'finanzas\.reportes_morosos', title: 'Vecinos con pagos adelantados'/.test(rp));
    }
    yes('la Impresion de marbetes por fase esta en la lista de reportes de OIKOS (despues del Listado de propietarios), con su nombre y sus filtros', /id="rep-tab-marbetes"/.test(oikos) && oikos.indexOf('id="rep-tab-owners"') < oikos.indexOf('id="rep-tab-marbetes"') && /marbetes: 'Impresión de marbetes por fase'/.test(oikos) && ['mb-view', 'mb-search', 'mb-fase', 'mb-show', 'mb-order'].every((id) => oikos.includes(`id="${id}"`)) && /if \(key === 'marbetes'\) marbetesPrepareFilters\(\);/.test(oikos) && /else if \(currentReportKey === 'marbetes'\) currentReportData = buildMarbetesReport\(\);/.test(oikos));
    yes('el reporte agrupa por fase (marbetesList) con un subtotal por fase, solo residentes vigentes, y la busqueda tambien mira placa, marca, color y codigo', /R\.marbetesList\(residents, vehicles, \{ fase: marbetesFase, show: marbetesShow, order: marbetesOrder \}\)/.test(oikos) && /meta\.push\(\{ kind: 'subtotal' \}\);/.test(oikos) && /let residents = reportResidents\(\)\.filter\(isResidentActive\);/.test(oikos) && /SisdelBusqueda\.filter\(residents, marbetesSearch, r => residentSearchFields\(r\)\.concat\([^\n]*v\.plate, v\.brand, v\.model, v\.color, v\.marbeteCode/.test(oikos) && /function marbetesList\(residents, vehicles, opts\)/.test(read('finanzas/sisdel-reportes.js')) && /ownersList, advancedList, marbetesList,/.test(read('finanzas/sisdel-reportes.js')));
    yes('columnas: No., fase, lote o casa, residente, placa, marca y modelo, color, codigo y la firma de recibido, que en pantalla no se pinta (printOnlyLast)', /headers: \['No\.', 'Fase', 'Lote \/ Casa', 'Residente', 'Placa', 'Marca y modelo', 'Color', 'Código del marbete', 'Estado de pago', 'Recibido \(firma\)'\]/.test(oikos) && /printOnlyLast: true/.test(oikos) && /function reportScreenView\(d\)/.test(oikos) && /const d = reportScreenView\(currentReportData\);/.test(oikos));
    yes('los textos del reporte se escapan (o se resaltan con SisdelBusqueda, que escapa) y avisa si no hay vehiculos o no se pueden leer', /const show = \(text\) => \(marbetesSearch \? SisdelBusqueda\.highlight\(String\(text \|\| ''\), marbetesSearch\) : esc\(text\)\);/.test(oikos) && /show\(r\.unit \|\| '—'\), show\(r\.name \|\| ''\)/.test(oikos) && /Todavía no hay vehículos registrados en este condominio/.test(oikos) && /su usuario necesita el privilegio «Ver vehículos»/.test(oikos));
    yes('los marbetes se ven como "Mi Marbete" del vecino (placa, MARBETE VEHICULAR, QR y "Vehiculo: ... Residente:" con el nombre en negrita y un 25 % mas grande), todo escapado', (() => {
        const card = (oikos.match(/function marbeteCardHtml\(x, qrHtml\) \{[\s\S]*?\n        \}\n/) || [''])[0];
        return /esc\(x\.plate \|\| 'Sin placa'\)/.test(card) && /Marbete vehicular/.test(card) && /esc\(\[x\.unit, x\.fase\]\.filter\(Boolean\)\.join\(' · '\)\)/.test(card) && /'Residente: <b class="mbc-name">' \+ esc\(x\.name\) \+ '<\/b>/.test(card) && /'Vehículo: ' \+ esc\(veh\)/.test(card) && !/\+ x\.(name|unit|plate|code|fase) \+/.test(card);
    })() && /\.mbc-name\{font-weight:700;font-size:1\.25em/.test(oikos) && /\.mbc\{background:#1e293b/.test(oikos));
    yes('vista "Los marbetes" (por defecto) o "Listado de control"; con los marbetes, Imprimir y PDF los sacan, una fase por hoja de oficio (3 x 3)', /<select id="mb-view" onchange="marbetesFiltersChanged\(\)"/.test(oikos) && /<option value="cards">Los marbetes \(como los ve el vecino\)<\/option>/.test(oikos) && /localStorage\.getItem\('sisdel_marbetes_vista'\) === 'list' \? 'list' : 'cards'/.test(oikos) && /if \(currentReportKey === 'marbetes' && marbetesView === 'cards'\) return printMarbeteCards\(\);/.test(oikos) && /if \(currentReportKey === 'marbetes' && marbetesView === 'cards'\) return downloadMarbeteCardsPDF\(\);/.test(oikos) && /paintReportTable\(\);\s*paintMarbetesView\(\);/.test(oikos) && /id="rep-mb-cards"/.test(oikos) && !/id="rep-marbetes-print"/.test(oikos) && (() => {
        const body = (oikos.match(/function marbeteCardsHtml\(data, lib\) \{[\s\S]*?\n        \}\n/) || [''])[0];
        return /@page\{size:8\.5in 13in;margin:10mm\}/.test(body) && /\.fase-page \+ \.fase-page\{break-before:page/.test(body) && /grid-template-columns:repeat\(3,62mm\)/.test(body) && /esc\(condo\)/.test(body);
    })());
    yes('el QR lleva el codigo del marbete y lo dibuja la libreria de vendor/ (la del QR de panico), sin internet; solo los vehiculos tienen marbete', /var MARBETE_QR_LIB = '\.\.\/vendor\/qrcode-generator-1\.4\.4\.js';/.test(oikos) && fs.existsSync(root('vendor/qrcode-generator-1.4.4.js')) && /marbeteQrSvg\(lib, x\.code\)/.test(oikos) && /m\.runs\.forEach\(t => doc\.rect\(/.test(oikos) && /if \(v\) items\.push\(\{ fase: fase,/.test(oikos) && !/qrcodejs/.test(oikos));
    yes('el marbete impreso lleva la placa en una franja celeste a TODO el ancho, arriba, de alto el doble de la letra, sin el estado de pago ni la leyenda de colores (pantalla, impresion y PDF)', /<div class="mbc-band"><span class="mbc-plate">' \+ esc\(x\.plate \|\| 'Sin placa'\) \+ '<\/span><\/div>'\s*\+ '<div class="mbc-body">'/.test(oikos) && /\.mbc-band\{background:#38bdf8;color:#0f172a;width:100%;height:2em;/.test(oikos) && /\.mbc\{[^']*overflow:hidden/.test(oikos) && ['#rep-mb-cards .mbc-band{font-size:1.7rem}', '#mbm-body .mbc-band{font-size:1.7rem}'].every((c) => oikos.includes(c)) && /\.mbc-band\{font-size:20pt\}/.test(oikos) && /const em = size \* 0\.3528, bandH = em \* 2;/.test(oikos) && /doc\.setFillColor\(56, 189, 248\);\s*doc\.roundedRect\(left, top, W, bandH, 4, 4, 'F'\);\s*doc\.rect\(left, top \+ 4, W, bandH - 4, 'F'\);/.test(oikos) && !/mbc-band-late|mbc-band-ok|mbc-status|mbc-st-ok|mbc-plate-row/.test(oikos) && !/'EN MORA' : 'AL DÍA'/.test(oikos) && /lo muestra la garita al leer su código QR/.test(oikos));
    yes('la garita muestra el marbete leido con una franja a todo el ancho, verde al dia y roja en mora, del doble de la letra de la placa, con todo escapado', (() => {
        const garita = read('garita.html');
        return /\.mbg-band \{ font-size: 2\.2rem; height: 2em;/.test(garita) && /\.mbg-plate \{ font-size: 1em;/.test(garita) && /\.mbg-ok \.mbg-band \{ background: #16a34a; \}/.test(garita) && /\.mbg-late \.mbg-band \{ background: #dc2626; \}/.test(garita) && /<div class="mbg \$\{isMoroso \? 'mbg-late' : 'mbg-ok'\}" id="marbeteLeido">/.test(garita) && /<span class="mbg-plate">\$\{esc\(obj\.plate \|\| 'Sin placa'\)\}<\/span>/.test(garita) && /<b class="mbg-name">\$\{esc\(resident\.name\)\}<\/b>/.test(garita) && /\$\{esc\(where\)\}/.test(garita) && /\$\{esc\(veh\)\}/.test(garita) && /const isMoroso = resident && resident\.paymentStatus === SISDEL\.PAYMENT_STATUS\.MOROSO;/.test(garita);
    })());
    yes('el nombre del residente va en su propia linea, centrado (pantalla, impresion y PDF)', /\.mbc-name\{font-weight:700;font-size:1\.25em;color:#f8fafc;display:block/.test(oikos) && /\.mbc\{background:#1e293b;[^']*text-align:center/.test(oikos));
    // Generar marbete (menu de cada residente; pedido del usuario el 2026-11-20)
    yes('el menu de cada residente trae "Generar marbete" (sin el id dentro del onclick) y abre su ventana con la X', /<button onclick="openMarbete\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"[^>]*><i class="fas fa-id-card w-5"><\/i> Generar marbete<\/button>/.test(oikos) && /id="modal-marbete"/.test(oikos) && /onclick="closeModal\('modal-marbete'\)"[^>]*><i class="fas fa-times sisdel-x-lg">/.test(oikos) && oikos.indexOf('id="modal-marbete"') < oikos.indexOf('id="modal-resident"'));
    yes('la ventana muestra los marbetes del residente con el mismo diseno (marbeteCardHtml) y Imprimir, Descargar PDF y Enviar por WhatsApp', /function marbeteResidentData\(r\)/.test(oikos) && /items\.map\(x => marbeteCardHtml\(x, lib && x\.code \? marbeteQrSvg\(lib, x\.code\) : ''\)\)/.test(oikos) && ['printResidentMarbete()', 'downloadResidentMarbetePDF()', 'sendResidentMarbeteWhatsApp()'].every((f) => oikos.includes(`onclick="${f}"`)) && /return printMarbetesData\(x\.data, /.test(oikos) && /const doc = await marbetePdf\(x\.data, 'card'\);/.test(oikos));
    yes('WhatsApp: en el celular comparte el PDF (navigator.share con el archivo); si no se puede, descarga el PDF y abre el chat del residente desde mi WhatsApp', /navigator\.canShare\(\{ files: \[file\] \}\)/.test(oikos) && /await navigator\.share\(\{ files: \[file\], title: /.test(oikos) && /if \(e && e\.name === 'AbortError'\) return;/.test(oikos) && /if \(openMyWhatsApp\(x\.r\.contact, text\)\)/.test(oikos) && /function marbeteWhatsAppText\(r, data\)/.test(oikos));
    yes('sin vehiculos lo dice y ofrece agregar la placa en su ficha; los textos se escapan', /Este residente no tiene vehículos registrados/.test(oikos) && /onclick="marbeteEditPlates\(this\.dataset\.id\)" data-id="' \+ esc\(r\.id\) \+ '"/.test(oikos) && /function marbeteEditPlates\(residentId\) \{\s*closeModal\('modal-marbete'\);\s*editResident\(residentId\);/.test(oikos) && /if \(info\) info\.textContent = /.test(oikos));
    yes('el PDF y la impresion se comparten con el reporte (marbetePdf: hojas de oficio o un marbete por pagina)', /async function marbetePdf\(data, mode\)/.test(oikos) && /format: sheet \? \[215\.9, 330\.2\] : \[W \+ 10, H \+ 10\]/.test(oikos) && /async function printMarbetesData\(data, emptyText\)/.test(oikos) && /const doc = await marbetePdf\(currentReportData, 'sheet'\);/.test(oikos));
    yes('en el listado el nombre del residente va en negrita y un 25 % mas grande (lote y placa, un 20 %)', /emphasisCols: \[2, 3, 4\],\s*emphasisScale: \{ 3: 1\.25 \},/.test(oikos));
    yes('finanzas.html entrega los vehiculos a OIKOS solo con Ver vehiculos y el privilegio del reporte, y abre el reporte desde el panel', /if \(SISDEL\.can\('vehiculos\.ver'\) && SISDEL\.can\('finanzas\.reportes_marbetes'\)\) \{/.test(read('finanzas.html')) && /\.collection\('condominios'\)\.doc\(condoId\)\.collection\('vehiculos'\)/.test(read('finanzas.html')) && /window\.sisdelVehicles = \{/.test(read('finanzas.html')) && /window\.parent\.sisdelVehicles/.test(oikos));
    // Gestionar visita (menu de cada residente de OIKOS; pedido del usuario el 2026-11-24)
    yes('el menu "Mas opciones" de cada residente trae "Gestionar visita" solo si hay puente de visitas (sin el id dentro del onclick), con su ventana con la X', /\$\{visitBridge\(\) \? `<button onclick="openVisitModal\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"/.test(oikos) && /<div id="modal-visita" class="fixed inset-0 z-50/.test(oikos) && /onclick="closeModal\('modal-visita'\)"[^>]*><i class="fas fa-times sisdel-x-lg">/.test(oikos));
    yes('la ventana crea el pase con el mismo createVisit del portal (nombre, fecha de hoy o proxima, hora, placa y asunto), con el QR del codigo del pase, Imprimir, PDF de 100 x 150 mm y WhatsApp', /async function vsmCreate\(event\)/.test(oikos) && /date < vsmToday\(\)/.test(oikos) && /marbeteQrSvg\(lib, v\.qrCode\)/.test(oikos) && /async function vsmPrint\(\)/.test(oikos) && /format: \[100, 150\]/.test(oikos) && /async function vsmWhatsApp\(\)/.test(oikos) && /navigator\.canShare/.test(oikos.slice(oikos.indexOf('async function vsmWhatsApp'))));
    yes('lo que escriben los usuarios se escapa en el pase y la lista, y los ids van en data-* (no dentro del onclick)', /vsmEsc\(v\.visitorName\)/.test(oikos) && /onclick="vsmShow\(this\.dataset\.id\)" data-id="' \+ vsmEsc\(v\.id\)/.test(oikos) && /onclick="vsmCancel\(this\.dataset\.id\)" data-id="' \+ vsmEsc\(v\.id\)/.test(oikos) && !/onclick="vsm\w+\('\$\{/.test(oikos));
    yes('cancelar una visita pide confirmar y solo se ofrece si tiene visitas.eliminar y la visita aun no ingreso', /bridge\.can && bridge\.can\.remove/.test(oikos) && /canRemove && !entered/.test(oikos) && /if \(!confirm\('¿Cancelar la visita de '/.test(oikos));
    yes('finanzas.html ofrece el puente de visitas solo con visitas.ver, visitas.crear, el reporte de marbetes y ver residentes; cancelar sigue siendo del privilegio de borrar visitas', (() => { const f = read('finanzas.html'); return /window\.sisdelResidentVisits = null;\s*if \(SISDEL\.can\('visitas\.ver'\) && SISDEL\.can\('visitas\.crear'\) && SISDEL\.can\('finanzas\.reportes_marbetes'\) && SISDEL\.can\('finanzas\.residentes_ver'\)\)/.test(f) && /can: \{ remove: SISDEL\.can\('visitas\.eliminar'\) \}/.test(f) && /SISDEL\.createVisit\(condoId, String\(v\.userId\)/.test(f); })());
    yes('el bloqueo de pantalla ofrece Gestionar visita a quien puede generar marbetes (imprimir y PDF piden exportar; WhatsApp, exportar o contactar)', (() => { const b = read('finanzas-bloqueo.js'); return /\[\/\^\(openVisitModal\|vsmCreate\|vsmShow\|vsmCancel\)\\\(\/, \['reportes_marbetes'\]\]/.test(b) && /\[\/\^\(vsmPrint\|vsmDownloadPdf\)\\\(\/, \['reportes_exportar'\]\]/.test(b) && /\[\/\^vsmWhatsApp\\\(\/, \['reportes_exportar', 'residentes_contactar'\]\]/.test(b) && /'button\[onclick\^="openVisitModal\("\]', '#modal-visita'/.test(b) && /'#vsm-print', '#vsm-pdf'/.test(b) && /'#mbm-wa', '#vsm-wa'/.test(b); })());
    yes('la pestana Vehiculos dice que privilegio pedir en vez de solo "no puede registrar"', /pídale al administrador el privilegio «Registrar vehículos»/.test(oikos) && !/' Su usuario no puede registrar vehículos\.'/.test(oikos));
    {
        const mb = P.itemOf('finanzas.reportes_marbetes');
        yes('privilegio propio del reporte: accion de "Usar el Sistema Financiero", de pantalla, sensible y que arrastra ver vehiculos', !!mb && mb.parent === 'finanzas.usar' && mb.enforce === 'pantalla' && mb.sensitive === true && ['finanzas.ver', 'vehiculos.ver'].every((k) => (mb.requires || []).includes(k)));
        equal('el administrador lo trae y la plantilla Contador no (no ve vehiculos)', [P.has('admin', {}, 'finanzas.reportes_marbetes'), P.templateKeys(P.templateById('sys-contador')).includes('finanzas.reportes_marbetes')], [true, false]);
    }
    // Dos funciones con el mismo nombre: la segunda pisa a la primera (asi Imprimir y PDF de Reportes sacaban la ventana del reporte financiero)
    const fnNames = [...oikos.matchAll(/^        (?:async )?function ([A-Za-z_$][\w$]*)\s*\(/gm)].map((m) => m[1]);
    equal('OIKOS no repite nombres de funciones', fnNames.filter((n, i) => fnNames.indexOf(n) !== i), []);
    // Un condominio que solo tiene cuotas y cargos (La Perla al cargarlo) no debe ver ceros sin explicacion
    yes('la ventana del reporte financiero muestra cuotas y cargos emitidos, por cobrar y un aviso sin pagos ni gastos', ['rep-val-chg', 'rep-val-rec', 'rep-sum-notice'].every((id) => oikos.includes(`id="${id}"`)) && /SisdelReportesOikos\.periodSummary\(/.test(oikos));
    yes('la ventana del reporte financiero abre en el ultimo mes con movimientos hasta hoy (no en el mas adelantado)', /const initial = sorted\.find\(k => k <= nowKey\)/.test(oikos));
    yes('los reportes muestran un aviso y explican por que la tabla sale vacia', ['rep-notice', 'rep-notice-text', 'rep-empty-text'].every((id) => oikos.includes(`id="${id}"`)) && (oikos.match(/sisdelNoCashNotice\(/g) || []).length === 3);
    // Residentes: en un condominio grande la lista abre con los que mas deben; los demas se buscan
    yes('la lista de residentes va en orden alfabetico, de 50 en 50 con flechas, y la busqueda busca entre todos', /const RES_PAGE_SIZE = 50;/.test(oikos) && /const byName = \(a, b\) => String\(a\.name \|\| ''\)\.localeCompare\(String\(b\.name \|\| ''\), 'es'/.test(oikos) && /SisdelBusqueda\.filter\(res, search, residentSearchFields\)/.test(oikos) && ['res-list-note', 'res-pager-top', 'res-pager'].every((id) => oikos.includes(`id="${id}"`)) && /oninput="resSearchChanged\(\)"/.test(oikos));
    yes('un selector ordena la lista alfabeticamente, por morosidad (con la mora del dia) o por casa', /<select id="res-order" onchange="resOrderChanged\(this\.value\)"/.test(oikos) && ['value="name"', 'value="debt"', 'value="unit"'].every((v) => oikos.includes(v)) && /Math\.max\(0, -residentShownBalance\(r\)\.shown\)/.test(oikos) && /\(owed\.get\(b\.id\) - owed\.get\(a\.id\)\) \|\| byName\(a, b\)/.test(oikos));
    yes('anterior/siguiente del formulario recorre a todos en el mismo orden (no solo la pagina)', /function visibleResidents\(\) \{ return residentsView\(\)\.ordered; \}/.test(oikos) && /list: ordered\.slice\(start, start \+ RES_PAGE_SIZE\)/.test(oikos));
    yes('la linea entre residentes es mas marcada', oikos.includes('id="residents-table-body" class="text-sm text-slate-700 dark:text-slate-200 divide-y divide-slate-200 dark:divide-slate-600"'));
    // Todas las ventanas tienen la X de cerrar arriba a la derecha (pedido del usuario)
    const oikosModals = [...oikos.matchAll(/<div id="(modal-[\w-]+)"/g)].map((m) => m[1]);
    const oikosSinX = oikosModals.filter((id) => {
        const start = oikos.indexOf(`<div id="${id}"`);
        const next = oikos.indexOf('<div id="modal-', start + 10);
        const chunk = oikos.slice(start, next < 0 ? undefined : next);
        return !/fa-times sisdel-x-(lg|md)/.test(chunk);
    });
    equal('cada ventana de OIKOS tiene la X de cerrar', [oikosModals.length > 10, oikosSinX], [true, []]);
    const sinX = [];
    ['admin.html', 'master.html', 'garita.html', 'vecino.html', 'auditor.html', 'index.html', 'finanzas.html'].forEach((file) => {
        const html = read(file);
        const starts = [...html.matchAll(/<div[^>]*class="[^"]*modal-overlay[^"]*"[^>]*>/g)].map((m) => m.index);
        starts.forEach((start, i) => {
            const chunk = html.slice(start, starts[i + 1]);
            if (!/modal-close/.test(chunk)) sinX.push(`${file}#${(/id="([^"]+)"/.exec(chunk) || [])[1]}`);
        });
    });
    equal('cada ventana de las paginas de SISDEL tiene la X de cerrar', sinX, []);
    yes('las ventanas de RONDIN muestran la X de cerrar (menos los avisos cortos)', /Swal\.fire = function sisdelFire/.test(read('rondin/js/sisdel-api.js')) && /showCloseButton: true/.test(read('rondin/js/sisdel-api.js')) && /!first\.toast/.test(read('rondin/js/sisdel-api.js')));
    // Envio de recordatorios: orden alfabetico, busqueda inteligente, mensaje personalizable y nombres escapados
    const remCode = oikos.slice(oikos.indexOf('function renderRemindersList'), oikos.indexOf('// ========== RESIDENT STATUS REPORTS'));
    yes('los recordatorios van en orden alfabetico y con la busqueda inteligente', /localeCompare\(String\(b\.name \|\| ''\), 'es'/.test(remCode) && /SisdelBusqueda\.filter\(res, text, residentSearchFields\)/.test(remCode) && oikos.includes('id="rem-search"'));
    // El buscador de Recordatorios va inmediatamente arriba de la lista de residentes (pedido del usuario, 2026-11-17)
    yes('en Recordatorios el buscador va inmediatamente arriba de la lista de residentes (despues del editor del mensaje, solo con su cuenta entre medio)', (() => { const at = (id) => oikos.indexOf(`id="${id}"`); return at('rem-bulk') < at('rem-msg-box') && at('rem-msg-box') < at('rem-search') && at('rem-search') < at('rem-count') && at('rem-count') < at('reminders-list') && /id="rem-count"[^>]*><\/p>\s*<div class="overflow-y-auto[^"]*" id="reminders-list">/.test(oikos); })());
    // Palomitas del chat sin el aviso de UltraMsg (el 2026-11-17 whatsappWebhook aun no existia en produccion)
    yes('el chat repasa las palomitas de lo enviado sin entregar con loadChatHistory (solo UltraMsg, solo del chat abierto, con tope de intentos) y se cancela al abrir otro', /function scheduleChatAckRefresh\(id\)/.test(oikos) && /c\.channel === 'meta'/.test(oikos) && /api\.loadHistory\(id\)/.test(oikos) && /CHAT_ACK_MAX_TRIES/.test(oikos) && /function openChat\(id\) \{\s*clearTimeout\(chatAckTimer\)/.test(oikos) && /scheduleChatRead\(\);\s*scheduleChatAckRefresh\(opened\);/.test(oikos));
    // Numero sin WhatsApp: no se reenvia y se corrige el telefono (pedido tras una captura del usuario, 2026-11-17)
    yes('el servidor no cuenta ni reenvia a los rechazados con motivo invalid (numero sin WhatsApp) y los suma aparte en noWhatsapp', (() => { const core = read('functions/src/recordatorios-core.js'); return /const NO_WHATSAPP = 'invalid';/.test(core) && /resend: totals\.rechazado - noWhatsapp \+ totals\.desconocido \+ totals\.sinEnviar/.test(core) && /!noWa\(x\) && \(x\.delivery === 'rechazado'/.test(core); })());
    yes('OIKOS avisa cuantos tienen numero sin WhatsApp (reenviarles no sirve) y ofrece Corregir telefono en No recibieron, solo con editar residentes', /del\.noWhatsapp[^`]*con número sin WhatsApp/.test(oikos) && /reenviarles no sirve/.test(oikos) && /const fixPhone = it\.group === 'no_recibieron' && it\.deliveryReason === 'invalid'/.test(oikos) && /onclick="editResident\(this\.dataset\.id\)" data-id="\$\{esc\(it\.id\)\}"/.test(oikos) && read('finanzas-bloqueo.js').includes('#rem-rec-list button[onclick^="editResident("]'));
    // Envio cuidadoso (pedido del usuario el 2026-11-17): OIKOS dice el ritmo nuevo y cuando un envio esta en espera
    yes('OIKOS usa el ritmo del servidor (40 s en promedio, 120 por dia, 6:00 a 21:00) y dice cuando un envio esta en espera y por que', /const REM_PAUSE_SECONDS = 40;/.test(oikos) && /const REM_DAILY_LIMIT = 120;/.test(oikos) && /function remEstimate\(n\)/.test(oikos) && /function remWaitingText\(c\)/.test(oikos) && /ya salieron los \$\{REM_DAILY_LIMIT\} de hoy/.test(oikos) && /fuera del horario de envío \(6:00 a 21:00\)/.test(oikos) && /de a poco para que WhatsApp no lo bloquee/.test(oikos) && !/un mensaje cada ~8 segundos/.test(oikos));
    yes('el servidor manda de a poco: pausa de 25 a 55 s, horario de Guatemala y tope por dia con UltraMsg (con Meta no)', (() => { const core = read('functions/src/recordatorios-core.js'); return /const PAUSE_MIN_MS = 25000;/.test(core) && /const PAUSE_MAX_MS = 55000;/.test(core) && /const DAILY_LIMIT = 120;/.test(core) && /const capped = !!schedule && !templatesOn\(whatsapp, config\);/.test(core) && /schedule = SCHEDULE \}\)/.test(core); })());
    yes('el mensaje de los recordatorios se personaliza y se guarda en la configuracion del condominio', ['rem-msg-mora', 'rem-msg-save'].every((id) => oikos.includes(`id="${id}"`)) && /s\.reminderMessages = \{ \.\.\.prev, mora:/.test(oikos) && oikos.includes('(nombre|casa|saldo|cuotas|mora|condominio|fecha)'));
    // Dos mensajes para elegir (pedido del usuario, 2026-11-16): por morosidad o mensajes varios; el elegido es el que se envia
    yes('la ventana de recordatorios es un 30 % mas ancha (55rem) y elige entre mensaje por morosidad y mensajes varios', /id="modal-reminders"[\s\S]{0,400}max-w-\[55rem\]/.test(oikos) && ['rem-mode-mora', 'rem-mode-varios', 'rem-msg-general', 'tab-rem-all', 'rem-preview'].every((id) => oikos.includes(`id="${id}"`)));
    yes('se envia el texto del mensaje seleccionado y se guardan los tres textos para todos', /if \(currentRemMode === 'varios'\) return pick\('rem-msg-general'/.test(oikos) && /const template = reminderTemplateFor\(r\)/.test(oikos) && /s\.reminderMessages = \{ \.\.\.prev, mora: [^}]*general:/.test(oikos));
    yes('ya no hay texto a quien esta en plazo: el mensaje por morosidad va solo a los morosos (lo guardado antes se conserva)', !oikos.includes('rem-msg-pending') && /if \(!remWide\(\) \|\| scope === 'mora'\) return all\.filter\(r => checkIsMoroso\(r\)\)/.test(oikos) && /function remWide\(\) \{ return currentRemMode === 'varios' \|\| currentRemMode === 'estado' \|\| currentRemMode === 'marbete'; \}/.test(oikos));
    yes('el saldo de los recordatorios es lo que debe con la mora, igual que los reportes (sisdelOwedOf)', /function reminderOwedOf\(r\) \{\s*const o = sisdelOwedOf\(r\);/.test(oikos));
    yes('los recordatorios escapan nombre, casa y telefono y no meten el telefono en el onclick', !/\$\{r\.name\}/.test(remCode) && /onclick="sendReminder\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"/.test(remCode) && !/contactSingleWhatsApp\('\$\{r\.contact\}'/.test(oikos));
    // Listado general de propietarios (pedido del usuario, 2026-11-16): columnas, filtros, grafica, Excel, PDF e impresion
    const ownCode = oikos.slice(oikos.indexOf('function buildOwnersReport'), oikos.indexOf('// ========== REPORTS (mensual del dashboard'));
    yes('el listado de propietarios trae las seis columnas pedidas y su fila de totales', /headers: \['Número de lote', 'Nombre', 'Teléfono', 'Deuda por cuotas', 'Deuda por mora', 'Saldo total'\]/.test(ownCode) && /totals: \['TOTAL'/.test(ownCode) && /numericCols: \[3, 4, 5\]/.test(ownCode));
    yes('el listado de propietarios usa el mismo calculo que Residentes (sisdelOwedOf) y el de ownersList', /owedOf: sisdelOwedOf/.test(ownCode) && /R\.ownersList\(/.test(ownCode));
    yes('el listado de propietarios filtra por periodo (meses), fase, orden y a quienes mostrar, con todo por defecto', ['own-from', 'own-to', 'own-fase', 'own-order', 'own-show', 'rep-owners-filters'].every((id) => oikos.includes(`id="${id}"`)) && /<option value="name">Alfabético<\/option>[\s\S]{0,80}<option value="debt">De mayor a menor deuda<\/option>/.test(oikos) && /<option value="all">Todos los propietarios<\/option>/.test(oikos));
    yes('el listado de propietarios tiene grafica (barras apiladas de cuotas y mora), Excel, PDF, imprimir y WhatsApp como todos', /chartStacked: true/.test(ownCode) && /chartDatasets: \[/.test(ownCode) && /compact: \{/.test(ownCode) && /selectReport\('owners'\)/.test(oikos) && /else if \(currentReportKey === 'owners'\) currentReportData = buildOwnersReport\(\)/.test(oikos));
    yes('imprimir y PDF de los reportes salen en tamano oficio (8.5 x 13 pulgadas) y en horizontal', /@page\{size:13in 8\.5in;margin:10mm\}/.test(oikos) && /new jsPDF\(\{ orientation: 'landscape', unit: 'mm', format: \[215\.9, 330\.2\] \}\)/.test(oikos) && !/isWide/.test(oikos));
    // Chat de WhatsApp con los residentes (pedido del dueno, 2026-11-17)
    const chatItem = P.itemOf('finanzas.whatsapp_chat');
    yes('el chat de WhatsApp es un privilegio propio (paraguas) del administrador, sensible y de reglas', !!chatItem && !chatItem.parent && JSON.stringify(chatItem.roles) === '["admin"]' && chatItem.sensitive === true && chatItem.enforce === 'reglas' && P.has('admin', {}, 'finanzas.whatsapp_chat') && !P.has('operador', { 'finanzas.usar': true }, 'finanzas.whatsapp_chat') && P.has('operador', { 'finanzas.whatsapp_chat': true }, 'finanzas.whatsapp_chat'));
    yes('el administrador sin finanzas no trae el chat de WhatsApp', !P.templateKeys(P.templateById('sys-admin-sin-finanzas')).includes('finanzas.whatsapp_chat'));
    yes('OIKOS tiene la pantalla Chats WhatsApp (menu oculto sin el chat, con el numero de chats sin leer) y el chat de cada residente', oikos.includes('id="view-chats"') && /id="nav-chats" class="nav-item hidden/.test(oikos) && oikos.includes('id="nav-chats-badge"') && /onclick="openResidentChat\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"/.test(oikos) && /if \(v === 'chats'\) initChats\(\)/.test(oikos));
    const chatCode = oikos.slice(oikos.indexOf('// ========== SISDEL: CHATS DE WHATSAPP'), oikos.indexOf('// ========== SISDEL: BANCOS'));
    yes('el chat escapa todo lo que pinta y no mete ids en los onclick', /function chatEsc\(/.test(chatCode) && !/\$\{(m|c|r)\.(body|name|phone|id)\}/.test(chatCode) && /onclick="openChat\(this\.dataset\.id\)" data-id="' \+ chatEsc\(c\.id\)/.test(chatCode) && /chatEsc\(shown\)/.test(chatCode) && /const shown = mine && m\.template && m\.aviso \? m\.aviso : m\.body/.test(chatCode));
    yes('el chat solo muestra archivos con https y los abre aparte', /\/\^https:\\\/\\\/\/i\.test\(m\.media/.test(chatCode) && /rel="noopener noreferrer"/.test(chatCode));
    yes('enviar, marcar leido y traer lo anterior los hace el servidor (OIKOS no escribe chats)', /api\.send\(target, text, file \? \{ name: file\.name, mime: file\.mime, data: file\.data \} : null\)/.test(chatCode) && /api\.markRead\(/.test(chatCode) && /api\.loadHistory\(/.test(chatCode) && !/collection\('whatsapp_chats'\)/.test(chatCode));
    const chatsJs = read('finanzas-chats.js');
    yes('finanzas.html abre los chats solo con el privilegio y finanzas-chats.js solo lee (whatsapp_chats y wa_mensajes)', /SISDEL\.can\('finanzas\.whatsapp_chat'\) && typeof SisdelFinanzasChats/.test(read('finanzas.html')) && /collection\('wa_mensajes'\)/.test(chatsJs) && !/\.(set|update)\(|batch\(|runTransaction|collection\([^)]*\)\.add\(/.test(chatsJs));
    yes('las reglas dejan leer los chats solo con el chat de WhatsApp y nadie los escribe desde el navegador', /match \/whatsapp_chats\/\{chatId\} \{\s*allow read: if isMaster\(\) \|\| pFinanzasWhatsappChat\(condoId\);\s*allow write: if false;\s*match \/wa_mensajes\/\{msgId\} \{\s*allow read: if isMaster\(\) \|\| pFinanzasWhatsappChat\(condoId\);\s*allow write: if false;/.test(rules) && /match \/whatsapp_sin_asignar\/\{chatId\} \{\s*allow read: if isMaster\(\);\s*allow write: if false;/.test(rules) && /match \/whatsapp_estados\/\{waId\} \{\s*allow read: if isMaster\(\);\s*allow write: if false;/.test(rules));
    yes('el chat respeta las 24 horas del WhatsApp oficial (fuera de ellas no envia por el servidor; la caja queda abierta para Mi WhatsApp)', /function chatWindowOf\(c\)/.test(chatCode) && /btn\.disabled = !w\.allowed \|\| chatSending/.test(chatCode) && /if \(chatCurrentId && !chatWindowOf\(chatOf\(chatCurrentId\)\)\.allowed\) \{ showToast\([^)]*Mi WhatsApp[^)]*\); return; \}/.test(chatCode));
    // Chat: por que no llego un mensaje y borrar los enviados, solo para mi o para todos (pedido del usuario el 2026-12-10)
    {
        const delItem = P.itemOf('finanzas.whatsapp_chat_borrar');
        yes('borrar mensajes del chat para todos es una accion del chat de WhatsApp, sensible y que exige el servidor', !!delItem && delItem.parent === 'finanzas.whatsapp_chat' && delItem.sensitive === true && delItem.enforce === 'reglas' && !delItem.optIn && !delItem.autoRoles);
        equal('la trae quien tiene el chat (el administrador, o un operador al que se le dio), se le puede quitar y sin el chat no vale', [P.has('admin', {}, 'finanzas.whatsapp_chat_borrar'), P.has('operador', { 'finanzas.whatsapp_chat': true }, 'finanzas.whatsapp_chat_borrar'), P.has('operador', { 'finanzas.whatsapp_chat': true, 'finanzas.whatsapp_chat_borrar': false }, 'finanzas.whatsapp_chat_borrar'), P.has('operador', { 'finanzas.usar': true, 'finanzas.whatsapp_chat_borrar': true }, 'finanzas.whatsapp_chat_borrar'), P.has('admin', { 'finanzas.whatsapp_chat': false }, 'finanzas.whatsapp_chat_borrar')], [true, true, false, false, false]);
        const chatFn = read('functions/src/whatsapp-chat.js');
        const chatCore = read('functions/src/whatsapp-chat-core.js');
        yes('el servidor tiene la funcion de borrar: pide el chat y, para todos, el privilegio aparte (lo decide el servidor, no el navegador)', /deleteChatMessage/.test(read('functions/index.js')) && /const DELETE_ALL_KEY = 'finanzas\.whatsapp_chat_borrar';/.test(chatFn) && /canDeleteAll: privilegios\.has\(me\.data\(\)\.role, me\.data\(\)\.privilegios, DELETE_ALL_KEY\)/.test(chatFn) && /core\.deleteMessage\(\{ db, whatsapp, condominioId, caller, data, canDeleteAll \}\)/.test(chatFn) && /if \(scope === 'todos' && !canDeleteAll\) throw fail\('permission-denied'/.test(chatCore));
        const delCore = chatCore.slice(chatCore.indexOf('async function deleteMessage('), chatCore.indexOf('// ── Traer los mensajes de antes de un chat'));
        yes('borrar no borra nada de la base (marca el mensaje, con quien y cuando) y solo vale para mensajes enviados', delCore.length > 500 && !/\.delete\(\)|recursiveDelete|tx\.delete/.test(delCore) && /hiddenFor: hidden/.test(delCore) && /byId: who\.id, byName: who\.name/.test(delCore) && /deletedLog/.test(delCore) && /if \(!first\.data\(\)\.fromMe\) throw fail\('failed-precondition'/.test(delCore));
        yes('por el WhatsApp oficial no se llama a nadie para retirar el mensaje (Meta no lo permite); por UltraMsg si', /\(m0\.channel \|\| ''\) === 'meta' \|\| \/\^wamid\\\.\/\.test\(String\(m0\.waId \|\| ''\)\)\) onPhone = 'queda';/.test(delCore) && /whatsapp\.revokeMessage\(config, String\(m0\.waId\)\)/.test(delCore) && /messages\/delete/.test(chatFn));
        yes('el aviso de Meta guarda el codigo del fallo y, con el 131049, el servidor reenvia una sola vez con el aviso general', /errorCode: e && Number\.isInteger\(Number\(e\.code\)\)/.test(chatCore) && /const MARKETING_BLOCK = 131049;/.test(chatCore) && /ev\.errorCode === MARKETING_BLOCK/.test(chatCore) && /if \(!m \|\| m\.retry \|\| m\.deleted \|\| m\.ack !== 'failed'/.test(chatCore) && /core\.handleWebhook\(\{ db, body, whatsapp \}\)/.test(chatFn));
        yes('a un numero +1 o a un chat que ya fallo con ese motivo le sale de una vez el aviso general', /if \(template && template\.fallback && marketingBlocked\(chatData, phone, now\(\)\.getTime\(\)\)\) template = template\.fallback;/.test(chatCore) && /const isNanp = \(phone\) => \/\^1\[2-9\]\\d\{9\}\$\/\.test/.test(chatCore));
        yes('el puente borra por el servidor y sabe quien mira; finanzas.html le dice si puede borrar para todos', /call\('deleteChatMessage', \{ chatId: String\(chatId\), messageId: String\(messageId\), scope: String\(scope \|\| ''\), restore: !!restore \}\)/.test(chatsJs) && /SisdelFinanzasChats\.start\(condoId, \{ uid: \(window\.sisdelWho \|\| \{\}\)\.id \|\| '', canDeleteAll: SISDEL\.can\('finanzas\.whatsapp_chat_borrar'\) \}\)/.test(read('finanzas.html')));
        const delUi = oikos.slice(oikos.indexOf('// ── SISDEL (2026-12-10): borrar un mensaje enviado'), oikos.indexOf('// ========== SISDEL: PRESUPUESTO ANUAL Y MENSUAL'));
        yes('OIKOS: cada mensaje enviado tiene su boton de borrar (el id en data-msg) y la ventana con las dos opciones', /onclick="chatAskDelete\(this\.dataset\.msg\)" data-msg="' \+ chatEsc\(m\.id\)/.test(oikos) && /id="modal-chat-delete"/.test(oikos) && /id="chat-del-me" onclick="chatDeleteRun\('yo'\)"/.test(oikos) && /id="chat-del-all" onclick="chatDeleteRun\('todos'\)"/.test(oikos) && /Borrar solo para mí/.test(oikos) && /Borrar para todos/.test(oikos));
        yes('la ventana pone sus textos con textContent, dice ANTES que el WhatsApp oficial no deja retirar el mensaje del telefono y apaga «para todos» sin el privilegio', delUi.length > 2000 && /getElementById\('chat-del-preview'\)\.textContent = /.test(delUi) && /Meta no permite retirar un mensaje enviado/.test(delUi) && /En el teléfono del vecino NO se borra/.test(delUi) && /all\.disabled = !can\.all;/.test(delUi) && !/innerHTML = [^;]*(m\.body|m\.aviso|preview)/.test(delUi));
        yes('los borrados no se pintan salvo con «Ver borrados», donde salen con quien los borro y Restaurar', /const list = chatShowDeleted \? chatMessages : chatMessages\.filter\(function \(m\) \{ return !chatHiddenBy\(m\); \}\);/.test(oikos) && /id="chat-deleted-bar"/.test(oikos) && /onclick="chatToggleDeleted\(\)"/.test(delUi) && /onclick="chatRestore\(this\.dataset\.msg, this\.dataset\.scope\)"/.test(oikos) && /chatEsc\(chatDeletedText\(m, gone\)\)/.test(oikos) && /chatShowDeleted = false;\s*renderChatList\(\);/.test(oikos));
        yes('un mensaje que no se envio dice el motivo en claro (escapado) y lo que respondio WhatsApp queda al pasar el raton', /const info = m\.ack === 'failed' \? chatErrorInfo\(m\) : null;/.test(oikos) && /No se envió: ' \+ chatEsc\(info\.text\)/.test(oikos) && /chatEsc\('WhatsApp respondió: ' \+ info\.detail\)/.test(oikos) && /Reenviado como aviso general: Meta no entregó el mensaje corto/.test(oikos));
        const bloqueoJs = read('finanzas-bloqueo.js');
        yes('el bloqueo de pantalla pide el chat para borrar y el privilegio aparte para «para todos»', /chatAskDelete\|chatDeleteRun\|chatRestore\|chatToggleDeleted\)\\\(\/, \['whatsapp_chat'\]\]/.test(bloqueoJs) && /\[\/\^chatDeleteRun\\\('todos'\\\)\/, \['whatsapp_chat_borrar'\]\]/.test(bloqueoJs));
    }
    // Bancos: pantalla, datos en finanzas.html y bloqueo por privilegios
    yes('OIKOS tiene la pantalla Bancos con su menu (oculto sin bancos) y carga sus calculos', oikos.includes('id="view-banks"') && /id="nav-banks" class="nav-item hidden/.test(oikos) && /<script src="\.\/sisdel-bancos\.js\?v=\w+"><\/script>/.test(oikos) && /\['dashboard', 'residents', 'chats', 'accounting', 'banks', 'budget', 'reports', 'settings'\]/.test(oikos));
    // Bancos solo para quien se le habilite (pedido del usuario el 2026-12-02): el administrador los trae y a cualquier otro se le marcan
    {
        const bk = ['finanzas.bancos_ver', 'finanzas.bancos_cuentas', 'finanzas.bancos_movimientos', 'finanzas.bancos_anular'];
        yes('Bancos: las cuatro claves las trae solo el administrador (autoRoles) y a los demas se les marcan a mano', bk.every((k) => JSON.stringify(P.itemOf(k).autoRoles) === JSON.stringify(['admin']) && P.explicitFor(k, 'operador') && !P.explicitFor(k, 'admin')));
        equal('Bancos: el administrador los ve; un operador con todo Finanzas no, hasta que se le marquen', [P.has('admin', {}, 'finanzas.bancos_ver'), P.has('operador', { 'finanzas.usar': true, 'finanzas.ver': true }, 'finanzas.bancos_ver'), P.has('operador', { 'finanzas.usar': true, 'finanzas.ver': true, 'finanzas.bancos_ver': true }, 'finanzas.bancos_ver'), P.has('admin', { 'finanzas.bancos_ver': false }, 'finanzas.bancos_ver')], [true, false, true, false]);
        yes('Bancos: ninguna plantilla del sistema que no sea de administrador los da (se marcan a mano)', P.TEMPLATES.filter((t) => t.system && t.role !== 'admin').every((t) => !P.templateKeys(t).some((k) => bk.includes(k))) && P.templateKeys(P.templateById('sys-admin-delegado')).includes('finanzas.bancos_ver'));
        const rulesTxt = read('firestore.rules');
        yes('Bancos: el saldo de inicio se corrige con motivo, quien y cuando (bankOpeningOk) y la fecha de apertura sigue sin cambiarse',
            /function bankOpeningOk\(d\)/.test(rulesTxt) && /d\.get\('openingChangedBy', ''\) == request\.auth\.uid/.test(rulesTxt) && /nearNow\(d\.get\('openingChangedAt', ''\)\)/.test(rulesTxt)
            && /\|\| bankOpeningOk\(request\.resource\.data\)\)/.test(rulesTxt) && !/'openedAt', 'openingBalance', 'openingReason'/.test(rulesTxt.slice(rulesTxt.indexOf('allow update: if pFinanzasBancosCuentas'), rulesTxt.indexOf('allow update: if pFinanzasBancosCuentas') + 600)));
        yes('Bancos: OIKOS trae el boton y la ventana del saldo de inicio (con el de hoy o el del dia que se abrio), el aviso en la tarjeta y el modulo guarda con setOpening',
            /id="btn-bank-opening"/.test(oikos) && /id="modal-bank-opening"/.test(oikos) && /SisdelBancos\.openingFromToday\(amount, x\.account, x\.data(, \{ dayKey: localDayKey \})?\)/.test(oikos) && /Falta el saldo de inicio/.test(oikos)
            && /api\.setOpening\(c\.x\.account\.id, \{ amount: c\.opening, reason \}\)/.test(oikos) && /async function setOpening\(id, data\)/.test(read('finanzas-bancos.js')) && /function openingFromToday\(todayBalance, account, data(, opts)?\)/.test(read('finanzas/sisdel-bancos.js')));
    }
    yes('finanzas.html arranca los bancos solo con el privilegio de verlos', /<script src="finanzas-bancos\.js\?v=\w+"><\/script>/.test(fin) && /SISDEL\.can\('finanzas\.bancos_ver'\) && typeof SisdelFinanzasBancos !== 'undefined'/.test(fin));
    yes('los pagos y gastos no se copian al banco: se leen (ningun set de movimientos de OIKOS en bancos)', !/finanzas_movimientos/.test(read('finanzas-bancos.js')));
    yes('la cuenta favorita solo la cambia el servidor (funcion con el codigo del administrador)', /httpsCallable\('setFavoriteBank'\)/.test(read('finanzas-bancos.js')) && /setFavoriteBank/.test(read('functions/index.js')));
    yes('las reglas protegen cuentas y movimientos de bancos y nadie los borra', /match \/finanzas_bancos\/\{accountId\}[\s\S]*?allow delete: if false;/.test(read('firestore.rules')) && /match \/finanzas_bancos_movs\/\{movId\}[\s\S]*?allow delete: if false;/.test(read('firestore.rules')) && /nearNow\(request\.resource\.data\.openedAt\)/.test(read('firestore.rules')));
    yes('OIKOS carga los calculos de reportes y el modulo de Excel y WhatsApp de SISDEL', /<script src="\.\/sisdel-reportes\.js\?v=\w+"><\/script>/.test(oikos) && /<script src="\.\.\/reportes-export\.js\?v=\w+"><\/script>/.test(oikos));
    yes('finanzas.html abre el reporte pedido en la direccion (#reportes/...) solo la primera vez', /function openReportFromHash\(win\)/.test(fin) && ids.every((i) => fin.includes(i)) && /openReportFromHash\(mounted\.contentWindow\)/.test(fin) && /deepLinkDone/.test(fin));
    yes('el reporte financiero pide su privilegio aun por direccion', /SISDEL\.can\('finanzas\.reportes_resumen'\)/.test(fin));
    // Quien ve cada seccion (se carga el modulo con privilegios de verdad)
    const sandbox = { window: {}, document: {} };
    vm.createContext(sandbox);
    vm.runInContext(rp + '\nthis.SisdelReportes = SisdelReportes;', sandbox);
    const reports = sandbox.SisdelReportes;
    const sectionsFor = (role, overrides) => { sandbox.window.SISDEL = { can: (k) => P.has(role, overrides, k) }; return reports.available(); };
    equal('el administrador ve las cinco secciones', sectionsFor('admin', {}), ['garita', 'morosos', 'finanzas', 'rondas', 'seguridad']);
    equal('el administrador sin finanzas no ve los reportes de OIKOS', sectionsFor('admin', P.toOverrides('admin', P.templateKeys(P.templateById('sys-admin-sin-finanzas')))), ['garita', 'morosos', 'rondas', 'seguridad']);
    equal('el administrador delegado ve las cinco', sectionsFor('admin', P.toOverrides('admin', P.templateKeys(P.templateById('sys-admin-delegado')))), ['garita', 'morosos', 'finanzas', 'rondas', 'seguridad']);
    equal('quien tiene la plantilla de consulta ve solo los reportes de garita', sectionsFor('operador', P.toOverrides('operador', P.templateKeys(P.templateById('sys-consulta')))), ['garita']);
    equal('el auditor tiene sus reportes en su panel: no ve el boton del administrador', sectionsFor('auditor', {}), []);
    equal('un guardia o un vecino no ven Reportes', [sectionsFor('policia', {}), sectionsFor('vecino', {})], [[], []]);
    equal('quitar reportes.garita lo oculta aunque pueda leer los datos', sectionsFor('admin', { 'reportes.garita': false }), ['morosos', 'finanzas', 'rondas', 'seguridad']);
    equal('sin el paraguas reportes.ver no hay ninguna seccion', sectionsFor('admin', { 'reportes.ver': false }), []);
    equal('quitar la lectura del historial de la camara oculta la seccion de garita', sectionsFor('admin', { 'garita.camara': false }), ['morosos', 'finanzas', 'rondas', 'seguridad']);
    equal('quitar reportes.panico_qr oculta la seccion de seguridad (QR de panico)', sectionsFor('admin', { 'reportes.panico_qr': false }), ['garita', 'morosos', 'finanzas', 'rondas']);
    // Catalogo en acordeon: categorias con los reportes que cada usuario puede abrir
    const catalogOf = (role, overrides) => { const can = (k) => P.has(role, overrides, k); return reports.catalogFor(can).map((c) => `${c.id}:${c.items.length}`); };
    equal('el administrador ve cinco categorias, con 8, 1, 17, 1 y 1 reportes (con la correccion de saldos, que trae por su rol)', catalogOf('admin', {}), ['garita:8', 'morosos:1', 'finanzas:17', 'rondas:1', 'seguridad:1']);
    equal('la plantilla de consulta ve solo la categoria de garita, con sus 8 reportes', catalogOf('operador', P.toOverrides('operador', P.templateKeys(P.templateById('sys-consulta')))), ['garita:8']);
    equal('quitar un reporte de OIKOS quita solo ese del catalogo', catalogOf('admin', { 'finanzas.reportes_libro': false }), ['garita:8', 'morosos:1', 'finanzas:15', 'rondas:1', 'seguridad:1']);
    equal('sin el reporte financiero se quitan el y el de ingresos y egresos por mes', catalogOf('admin', { 'finanzas.reportes_resumen': false }), ['garita:8', 'morosos:1', 'finanzas:15', 'rondas:1', 'seguridad:1']);
    equal('sin el de morosos se quitan el, el mapa de pagos y el listado de propietarios', catalogOf('admin', { 'finanzas.reportes_morosos': false }), ['garita:8', 'morosos:1', 'finanzas:11', 'rondas:1', 'seguridad:1']);
    equal('sin el privilegio de marbetes el panel Reportes no ofrece ese reporte', catalogOf('admin', { 'finanzas.reportes_marbetes': false }), ['garita:8', 'morosos:1', 'finanzas:16', 'rondas:1', 'seguridad:1']);
    equal('sin el privilegio de visitas el panel Reportes no ofrece ese reporte', catalogOf('admin', { 'finanzas.reportes_visitas': false }), ['garita:8', 'morosos:1', 'finanzas:16', 'rondas:1', 'seguridad:1']);
    equal('sin reportes.ver el catalogo esta vacio', catalogOf('admin', { 'reportes.ver': false }), []);
    equal('un guardia, un vecino y el auditor no tienen catalogo del administrador', [catalogOf('policia', {}), catalogOf('vecino', {}), catalogOf('auditor', {})], [[], [], []]);
    const allDefs = reports.catalogFor(() => true).flatMap((c) => c.items);
    yes('cada reporte tiene un identificador unico y un texto', new Set(allDefs.map((r) => r.id)).size === allDefs.length && allDefs.every((r) => r.label && r.text));
    equal('los reportes de Finanzas y Rondas se abren en OIKOS y RONDIN; los de garita, morosos y QR de panico se arman aqui', [allDefs.filter((r) => r.href).map((r) => r.href.split('#')[0]).filter((h, i, a) => a.indexOf(h) === i), allDefs.filter((r) => !r.href).length], [['finanzas.html', 'rondin/'], 10]);
    yes('el catalogo es un acordeon: arranca cerrado, abre una categoria a la vez y se vuelve con "Volver al catalogo"', rp.includes('Click en una categoría para ver sus reportes.') && /aria-expanded/.test(rp) && /openCat = openCat === b\.dataset\.rpCat \? null/.test(rp) && rp.includes('Volver al catálogo') && /let openCat = null;/.test(rp));
    yes('cada reporte propio ofrece Imprimir, PDF, WhatsApp y Excel con el privilegio reportes.exportar', /actionsHtml\(\{ print: canExport, pdf: canExport, whatsapp: canExport, excel: canExport \}\)/.test(rp) && /const canExport = can\('reportes\.exportar'\)/.test(rp));
    yes('admin.html carga reportes-export.js antes de reportes-ui.js', admin.indexOf('src="reportes-export.js') > 0 && admin.indexOf('src="reportes-export.js') < admin.indexOf('src="reportes-ui.js'));
    const auditorHtml = read('auditor.html');
    yes('el panel del auditor usa los mismos botones: imprimir y PDF con auditoria.imprimir; WhatsApp y Excel con auditoria.exportar', /actionsHtml\(\{ print: can\.imprimir, pdf: can\.imprimir, whatsapp: can\.exportar, excel: can\.exportar \}\)/.test(auditorHtml) && auditorHtml.includes('reportes-export.js') && !/downloadCsv|data-export/.test(auditorHtml));
    yes('el Excel del auditor suma los listados completos solo con el privilegio de cada uno', /can\.exportar && can\.exportarAccesos/.test(auditorHtml) && /can\.exportar && can\.exportarVisitas/.test(auditorHtml) && /can\.exportar && can\.exportarUsuarios/.test(auditorHtml));
    equal('de donde viene cada lectura (vecino, visita o placa desconocida)', ['Vecino permanente: Ana', 'Visita programada: Luis', 'Visita: Luis → Casa 4', 'Placa no registrada', 'Marbete QR: Toyota — Ana', 'Acceso QR: Ana — Casa 4', 'Ana - MOROSO'].map((reason) => reports.logKind({ reason, status: 'Authorized' })),
        ['vecino', 'visita', 'visita', 'desconocido', 'vecino', 'vecino', 'vecino']);
    // Salidas de la garita
    yes('garita.salida es un privilegio con las reglas, dentro de operar la garita', P.itemOf('garita.salida').parent === 'garita.operar' && P.itemOf('garita.salida').enforce === 'reglas');
    yes('el guardia y el administrador de siempre pueden registrar salidas (hereda de operar la garita)', P.has('policia', {}, 'garita.salida') && P.has('admin', {}, 'garita.salida'));
    yes('un auditor no registra salidas', !P.has('auditor', {}, 'garita.salida'));
    yes('garita.html ofrece Registrar Salida solo con el privilegio y confirma antes', /id="btnRegisterExit"/.test(garita) && /salida: SISDEL\.can\('garita\.salida'\)/.test(garita) && /btnExit\.style\.display = g\.salida/.test(garita));
    yes('la visita dentro se reconoce por su ingreso y su salida (un acceso temporal puede volver a entrar)', /function isVisitInside\(visit\)/.test(core) && /exitedAt < visit\.enteredAt/.test(core));
    yes('el nucleo guarda la salida de una visita en la propia visita y la de un vecino en salidas', /updateVisit\(visitId, \{ exitedAt: nowIso\(\) \}\)/.test(core) && /exits: 'salidas'/.test(core) && /createExit, getExitsBetween, getExitsToday/.test(core));
    yes('los ultimos accesos de la garita (Control Garita) muestran entradas y salidas del registro de accesos, y solo con garita.historial', /<span class="dir \$\{isIn \? 'in' : 'out'\}">\$\{isIn \? 'ENTRADA' : 'SALIDA'\}<\/span>/.test(garita) && /getAccessBetween\(condoId/.test(garita) && /if \(!g\.historial\) return;/.test(garita));
    yes('las reglas tienen el bloque de salidas y la salida de visitas', /match \/salidas\/\{exitId\}/.test(read('firestore.rules')) && /pGaritaSalida\(condoId\) && onlyChanges\(\['exitedAt'\]\)/.test(read('firestore.rules')));
    // Boton Copiar: avisa en el propio boton (palomita verde, o cruz roja si no pudo copiar) y despues se restaura
    yes('el boton Copiar cambia a una palomita y luego vuelve a lo de antes', /function flashCopied\(button, copied\)/.test(core) && /points="20 6 9 17 4 12"/.test(core) && /copyText\(button\.getAttribute\('data-copy'\), 'Código copiado'\)\.then\(\(copied\) => flashCopied\(button, copied\)\)/.test(core) && /button\.innerHTML = before\.html;/.test(core) && /button\.style\.color = before\.color;/.test(core));
    yes('si no se pudo copiar el boton muestra una cruz roja y no una palomita', /const mark = copied \? COPY_CHECK : COPY_FAIL;/.test(core) && /<line x1="18" y1="6" x2="6" y2="18"\/>/.test(core));
}
{
    // La X de cerrar de los formularios: arriba a la derecha, en negrita y un 30 % mas grande
    const css = read('styles.css');
    yes('la cabecera de las ventanas va en fila: el titulo a la izquierda y la X a la derecha', /\.modal-header \{[^}]*display: flex;[^}]*justify-content: space-between;/.test(css));
    yes('la X de cerrar mide 52 px (un 30 % mas que los 40 px del boton de icono), va en negrita y pegada a la derecha',
        /\.btn-icon\.modal-close \{[^}]*width: 52px;[^}]*height: 52px;[^}]*margin-left: auto;[^}]*font-size: 1\.3rem;[^}]*font-weight: 800;/.test(css) && /\.btn-icon \{[^}]*width: 40px;[^}]*height: 40px;/.test(css));
    yes('una ventana alta se desplaza en vez de cortarse por arriba (donde esta la X)', /\.modal-overlay \{[^}]*align-items: safe center;[^}]*overflow-y: auto;/.test(css));
    // Los avisos (SISDEL.showToast) no tenian estilo: salian al final de la pagina y en finanzas.html le quitaban el alto a OIKOS
    yes('los avisos flotan sobre la pagina (no ocupan lugar ni reciben clics) y su icono mide 20 px',
        /\.toast-container \{[^}]*position: fixed;[^}]*z-index: 10000;[^}]*pointer-events: none;/.test(css) && /\.toast-icon svg \{[^}]*width: 20px;[^}]*height: 20px;/.test(css) && /@keyframes fadeOut/.test(css) && /animation = 'fadeOut 0\.3s ease forwards'/.test(read('sisdel-core.js')));
    for (const file of ['admin.html', 'master.html', 'vecino.html', 'privilegios-ui.js']) {
        const closers = [...read(file).matchAll(/<button[^>]*(?:id="btnClose[A-Za-z]+"|data-act="close")[^>]*>&times;<\/button>/g)].map((m) => m[0]);
        yes(`${file}: las ${closers.length} X de cerrar usan la clase modal-close`, closers.length > 0 && closers.every((tag) => /class="[^"]*\bmodal-close\b/.test(tag)));
    }
    const oikosX = [...read('finanzas/index.html').matchAll(/onclick="closeModal\('[a-z-]+'\)"[^>]*>\s*<i class="fas fa-times[^"]*"><\/i>/g)].map((m) => m[0]);
    yes('las X de las ventanas de OIKOS (una por ventana, arriba a la derecha) son un 30 % mas grandes', oikosX.length === (read('finanzas/index.html').match(/<div id="modal-[\w-]+"/g) || []).length && oikosX.some((tag) => tag.includes("closeModal('modal-resident')")) && oikosX.every((tag) => /sisdel-x-(lg|md)/.test(tag)) && /\.sisdel-x-lg \{ font-size: 1\.46rem; \}/.test(read('finanzas/index.html')) && /\.sisdel-x-md \{ font-size: 1\.3rem; \}/.test(read('finanzas/index.html')));
    {
        // "Crear nueva categoria" en el Gasto de OIKOS (pedido del usuario el 2026-11-20)
        const oik = read('finanzas/index.html');
        const expModal = oik.slice(oik.indexOf('<div id="modal-expense"'), oik.indexOf('<div id="modal-bulk-charge"'));
        yes('el Gasto trae el boton "Crear nueva categoria" junto a Categoria, con su recuadro (nombre, Guardar y Cancelar) arriba del campo',
            /id="exp-cat-new-btn" onclick="openNewExpCategory\(\)"[^>]*>[\s\S]{0,60}Crear nueva categoría<\/button>/.test(expModal)
            && expModal.indexOf('id="exp-cat-new-btn"') < expModal.indexOf('id="exp-cat-new"') && expModal.indexOf('id="exp-cat-new"') < expModal.indexOf('id="exp-concept-input"')
            && /id="exp-cat-new-name" maxlength="60"/.test(expModal) && /onclick="saveNewExpCategory\(\)"/.test(expModal) && /onclick="closeNewExpCategory\(\)"/.test(expModal)
            && /<button type="button" id="exp-cat-new-btn"/.test(expModal) && /<button type="button" id="exp-cat-new-save"/.test(expModal));
        yes('Enter en el nombre guarda la categoria sin enviar el gasto; Escape cierra el recuadro',
            /function newExpCategoryKey\(event\) \{[\s\S]{0,200}event\.key === 'Enter'\) \{ event\.preventDefault\(\); saveNewExpCategory\(\);[\s\S]{0,120}event\.key === 'Escape'\)/.test(oik));
        yes('la categoria nueva va a settings.customExpenseConcepts (la que sube la sincronizacion) y no se repite sin importar mayusculas ni acentos',
            /function expCategoryKey\(c\) \{[\s\S]{0,80}normalize\('NFD'\)/.test(oik) && /function saveNewExpCategory\(\) \{[\s\S]{0,700}findExpCategory\(name\)[\s\S]{0,300}createAndSelectExpCategory\(name\)/.test(oik)
            && /function createAndSelectExpCategory\(cat\) \{[\s\S]{0,500}const existing = findExpCategory\(normalized\);[\s\S]{0,80}s\.customExpenseConcepts\.push\(normalized\);\s*Store\.set\('settings', s\);/.test(oik));
        yes('"Crear ..." de la lista guarda lo escrito tal cual (antes, en minusculas) y refresca la lista de Configuracion (antes llamaba a una funcion que no existe)',
            /expCategPendingCreate = raw \|\| q;/.test(oik) && /renderExpCategoryDropdown\(q, \(input\.value \|\| ''\)\.trim\(\)\)/.test(oik) && !/renderExpCategoryDropdown\(\(event\.target\.value \|\| ''\)\.toLowerCase\(\)\)/.test(oik)
            && /typeof renderCustomConceptsSettings === 'function'/.test(oik) && !/renderCustomConcepts\(\)/.test(oik));
        yes('el recuadro empieza cerrado al abrir el Gasto y los conceptos de Configuracion se escapan al pintarlos',
            /if \(id === 'modal-expense'\) \{[\s\S]{0,700}closeNewExpCategory\(\);/.test(oik) && /function renderCustomConceptsSettings\(\) \{[\s\S]{0,800}\$\{esc\(c\)\} <button type="button" onclick="removeCustomConcept\('income'[\s\S]{0,600}\$\{esc\(c\)\} <button type="button" onclick="removeCustomConcept\('expense'/.test(oik));
        yes('las reglas y la sincronizacion dejan agregar categorias de gasto a quien registra egresos (el bloqueo pide lo mismo)',
            /!finChanged\(\)\.hasAny\(\['customExpenseConcepts'\]\) \|\| pFinanzasConfigConceptos\(condoId\) \|\| pFinanzasEgresosRegistrar\(condoId\)/.test(read('firestore.rules'))
            && /customExpenseConcepts'\)\) needs\.push\(\['finanzas\.config_conceptos', 'finanzas\.egresos_registrar'\]\)/.test(read('finanzas-sync.js'))
            && /\(openNewExpCategory\|saveNewExpCategory\|closeNewExpCategory\)\\\(\/, \['egresos_registrar', 'config_conceptos'\]\]/.test(read('finanzas-bloqueo.js')));
    }
    {
        // Formulario del residente de OIKOS: la X fija y las placas al editar (pedido del usuario el 2026-11-20)
        const oik = read('finanzas/index.html'), fin = read('finanzas.html'), blq = read('finanzas-bloqueo.js');
        const resModal = oik.slice(oik.indexOf('<div id="modal-resident"'), oik.indexOf('<div id="modal-', oik.indexOf('<div id="modal-resident"') + 20));
        yes('la X del formulario de residente va en un encabezado fijo (sticky, pegado al borde de arriba) y cierra la ventana',
            /<div id="res-modal-head" class="sticky -top-8 z-30[^"]*-mx-8 -mt-8[^"]*bg-white dark:bg-slate-800/.test(resModal) && /id="res-modal-close" onclick="closeModal\('modal-resident'\)"[^>]*aria-label="Cerrar"><i class="fas fa-times sisdel-x-lg">/.test(resModal)
            && resModal.indexOf('id="res-modal-head"') < resModal.indexOf('id="res-nav"'));
        yes('las reglas de vehiculos exigen lo mismo que el puente (crear y eliminar por privilegio)',
            /match \/vehiculos\/\{vehicleId\} \{[\s\S]{0,700}pVehiculosCrear\(condoId\)[\s\S]{0,500}pVehiculosEliminar\(condoId\)/.test(read('firestore.rules')));
    }
    {
        // Dos menus por residente y "Generar codigo boton de panico" en OIKOS; la clave del QR de panico guardada en el telefono (pedidos del usuario el 2026-11-20)
        const oik = read('finanzas/index.html'), pan = read('panico.html'), qrmod = read('panico-qr.js'), blq = read('finanzas-bloqueo.js'), fn = read('functions/src/panico-qr.js');
        const row = oik.slice(oik.indexOf('<td class="py-4 px-6 text-center relative whitespace-nowrap">'), oik.indexOf('</tr>`;', oik.indexOf('<td class="py-4 px-6 text-center relative whitespace-nowrap">')));
        const order = (text, names) => names.map((n) => text.indexOf(n));
        const increasing = (xs) => xs.every((x, i) => x > 0 && (i === 0 || x > xs[i - 1]));
        yes('la celda de acciones: tres puntos a la izquierda, el lapiz y tres puntos a la derecha',
            increasing(order(row, ["toggleMenu('menu-fav-${r.id}')", "editResident('${r.id}')\" title=\"Editar\"", "toggleMenu('menu-${r.id}')"])) && (row.match(/class="drop-btn /g) || []).length === 2);
        const fav = row.slice(row.indexOf('id="menu-fav-'), row.indexOf('id="menu-${r.id}"'));
        const more = row.slice(row.indexOf('id="menu-${r.id}"'));
        yes('el menu de la izquierda (uso diario): Estado de Cuenta, Contactar, Enviar desde mi WhatsApp y Chat, en ese orden',
            increasing(order(fav, ['openEstadoCuenta(', 'contactWhatsApp(', 'contactMyWhatsApp(', 'openResidentChat('])) && !/editResident|deleteResident|openFiniquito|openMarbete|openPanicQr/.test(fav));
        yes('el de la derecha: Cargar cuotas, Generar marbete, Generar codigo boton de panico, Finiquitar o Reactivar y Eliminar al final',
            increasing(order(more, ['openResidentFeeMonths(', 'openMarbete(', 'openPanicQr(', 'reactivateResident(', 'deleteResident('])) && /Generar código botón de pánico/.test(more) && !/openEstadoCuenta|contactWhatsApp|openResidentChat/.test(more));
        yes('los dos menus son .dropdown (se cierran al abrir el otro y con un clic fuera)', /id="menu-fav-\$\{r\.id\}" class="dropdown /.test(row) && /id="menu-\$\{r\.id\}" class="dropdown /.test(row));
        yes('la ventana del codigo del boton de panico: una X, tarjeta, tamano, hoja, enlace y los cuatro botones',
            /<div id="modal-panico-qr"/.test(oik) && /onclick="closeModal\('modal-panico-qr'\)"[^>]*><i class="fas fa-times sisdel-x-lg">/.test(oik) && /id="pqm-copy" onclick="panicQrCopyLink\(\)"/.test(oik) && /id="pqm-print" onclick="printPanicQr\(\)"/.test(oik)
            && /id="pqm-pdf" onclick="downloadPanicQrPDF\(\)"/.test(oik) && /id="pqm-wa" onclick="sendPanicQrWhatsApp\(\)"/.test(oik) && /id="pqm-size"/.test(oik) && /id="pqm-url" type="text" readonly/.test(oik));
        yes('usa el modulo del QR de panico (el mismo de admin.html y panico.html, con la misma version) y la libreria del QR de vendor/',
            /<script src="\.\.\/panico-qr\.js\?v=(\w+)"><\/script>/.test(oik) && oik.match(/\.\.\/panico-qr\.js\?v=(\w+)/)[1] === read('panico.html').match(/panico-qr\.js\?v=(\w+)/)[1] && oik.match(/\.\.\/panico-qr\.js\?v=(\w+)/)[1] === read('admin.html').match(/panico-qr\.js\?v=(\w+)/)[1]
            && /MARBETE_QR_LIB = '\.\.\/vendor\/qrcode-generator-1\.4\.4\.js'/.test(oik));
        yes('el enlace del QR es el del modulo (condominio y vecino, sin codigo) y el WhatsApp solo manda ese enlace con los pasos',
            /Q\.cardsFor\(list, Q\.publicOrigin\(location\), panicQrCondoId\(\)\)/.test(oik) && /function panicQrWhatsAppText\(r, card\)[\s\S]{0,700}card\.url/.test(oik) && !/codes?\b[\s\S]{0,40}residentCodeOf[\s\S]{0,200}panicQrWhatsAppText/.test(oik)
            && /openMyWhatsApp\(r\.contact, panicQrWhatsAppText\(r, card\)\)/.test(oik));
        yes('el bloqueo pide contactar residentes para todo lo del QR de panico y oculta la opcion y la ventana sin ese privilegio',
            /\(openPanicQr\|panicQrSetSize\|panicQrSetPaper\|panicQrCopyLink\|printPanicQr\|downloadPanicQrPDF\|sendPanicQrWhatsApp\|panicDeliveryArm\|panicDeliveryCancel\|panicDeliveryLoad\)\\\(\/, \['residentes_panico', 'residentes_contactar'\]/.test(blq) && /\[\['residentes_panico', 'residentes_contactar'\], \['#residents-table-body \.dropdown button\[onclick\^="openPanicQr\("\]', '#modal-panico-qr'\]\]/.test(blq) && !/\[\['residentes_contactar'\], \[[^\]]*openPanicQr/.test(blq));
        // Entregar la clave con el QR (pedido del usuario el 2026-11-22): la oficina activa la entrega y el vecino la ve una sola vez
        const finHtml = read('finanzas.html');
        yes('el puente de la entrega de la clave solo existe con "Ver y cambiar codigos de acceso" y llama al servidor (panicCodeDelivery)',
            /window\.sisdelPanicDelivery = null;\s*if \(SISDEL\.can\('usuarios\.codigos'\)\) \{\s*const delivery = callServer\('panicCodeDelivery'\);/.test(finHtml)
            && /status: \(residentId\) => delivery\(\{ action: 'status', residentId: String\(residentId\), condoId \}\)/.test(finHtml) && /arm: \(residentId\) => delivery\(\{ action: 'arm'/.test(finHtml) && /cancel: \(residentId\) => delivery\(\{ action: 'cancel'/.test(finHtml));
        yes('la ventana del QR trae "Entregar la clave con este QR" solo con ese puente, y lo consulta al abrir (sin pintar el estado de otro residente)',
            /\+ \(panicDeliveryBridge\(\) \? '<div id="pqm-delivery"/.test(oik) && /openModal\('modal-panico-qr'\);\s*panicDeliveryLoad\(\);/.test(oik) && /if \(panicQrModalId !== id\) return; \/\/ ya se abrio otro residente/.test(oik));
        yes('activar pide confirmar (y avisa si ya se entrego), y el estado dice pendiente, activa, entregada (cuando y en que telefono), vencida o cancelada',
            /function panicDeliveryArm\(\)[\s\S]{0,900}ya se entregó el[\s\S]{0,400}panicDeliveryRun\('arm', q\)/.test(oik) && /case 'armed': return 'Entrega ACTIVA hasta el '/.test(oik) && /case 'delivered': return 'Clave ENTREGADA el '/.test(oik) && /case 'expired':/.test(oik) && /case 'cancelled':/.test(oik) && /default: return general \? 'Pendiente aquí\.' \+ general : 'Pendiente: /.test(oik)
            && /La entrega general de claves \(Reportes > QR de pánico\) está ACTIVA hasta el /.test(oik) && /st\.via === 'general' \? ' \(por la entrega general\)'/.test(oik));
        yes('lo que dice el servidor (nombre de quien la activo) se escapa al pintarlo y la clave nunca pasa por OIKOS', /esc\(status\)/.test(oik) && !/function panicDelivery[\s\S]{0,4000}residentCodeOf/.test(oik.slice(oik.indexOf('var panicDelivery = '), oik.indexOf('function panicQrReady()'))));
        yes('los pasos de la ventana dicen como se entrega la clave con el QR', /Al darle la tarjeta al vecino, active <b>Entregar la clave con este QR<\/b>/.test(oik) && /ve su clave de acceso <b>una sola vez<\/b> y su teléfono queda vinculado/.test(oik));
        // La clave guardada en el telefono
        yes('panico-qr.js guarda la clave en localStorage e IndexedDB, repone la copia que falte y pide que el navegador no la borre',
            /function createKeeper\(env, key\)/.test(qrmod) && /indexedDB\.open\|idbFactory\.open\(IDB_NAME, 1\)|idbFactory\.open\(IDB_NAME, 1\)/.test(qrmod) && /nav\.storage\.persist/.test(qrmod) && /if \(!local && writeLocal\(link\)\) repaired = true;/.test(qrmod) && /if \(!fromIdb && await writeIdb\(link\)\) repaired = true;/.test(qrmod));
        yes('panico.html usa las dos copias, repone la de IndexedDB antes de pedir el codigo y ofrece guardarlo en la pantalla de inicio (con su icono)',
            /Q\.createKeeper\(\{ localStorage: safeStorage, indexedDB: window\.indexedDB, navigator \}, KEY\)/.test(pan) && /keeper\.load\(\)\.then\(\(r\) => \{\s*if \(r && r\.link && !link\)/.test(pan) && /let restoreDone = !!link;/.test(pan) && /if \(!gpsDone \|\| !restoreDone\) return;/.test(pan)
            && /id="pqStepSave"/.test(pan) && /apple-mobile-web-app-capable/.test(pan) && /<link rel="apple-touch-icon" href="icono-panico\.png">/.test(pan) && fs.existsSync(root('icono-panico.png')));
        yes('panico.html no guarda el codigo de acceso: solo la clave del vinculo',
            /input\.value = '';\s*\/\/ el codigo no se queda en la pagina/.test(pan) && !/keeper\.save\([^)]*code/.test(pan) && !/setItem\([^)]*code/.test(pan));
        yes('el servidor reemplaza al telefono mas viejo sin uso en vez de negarle el boton a quien tiene su codigo',
            /oldest = live\.sort\(/.test(fn) && /revokedBy: 'reemplazado'/.test(fn) && !/ya tiene \$\{MAX_DEVICES\} teléfonos vinculados/.test(fn));
    }
    {
        // Enviar la clave de acceso del vecino y el enlace de garita.app (pedido del usuario el 2026-11-20)
        const oik = read('finanzas/index.html'), core = read('functions/src/recordatorios-core.js'), fns = read('functions/src/recordatorios.js'), fin = read('finanzas.html'), blq = read('finanzas-bloqueo.js');
        const R = require('../functions/src/recordatorios-core.js');
        yes('la opcion "Enviar clave de acceso" va en el menu de mensajes y SOLO si este usuario ve la clave del residente (el puente de claves pide usuarios.codigos)',
            /\$\{codeNow \? `<button onclick="openSendCode\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"[^`]*Enviar clave de acceso<\/button>` : ''\}/.test(oik)
            && oik.indexOf('openSendCode(this.dataset.id)') > oik.indexOf('id="menu-fav-') && oik.indexOf('openSendCode(this.dataset.id)') < oik.indexOf('id="menu-${r.id}"'));
        yes('la ventana: una X, la clave, el telefono al que va, el mensaje, el aviso de revisar el telefono y los tres botones',
            /<div id="modal-clave"/.test(oik) && /onclick="closeModal\('modal-clave'\)"[^>]*><i class="fas fa-times sisdel-x-lg">/.test(oik) && /id="clv-code"/.test(oik) && /id="clv-phone"/.test(oik) && /id="clv-text" rows="9" readonly/.test(oik)
            && /Revise que el teléfono sea del vecino/.test(oik) && /id="clv-copy" onclick="copyCodeMessage\(\)"/.test(oik) && /id="clv-server" onclick="sendCodeServer\(\)"/.test(oik) && /id="clv-mine" onclick="sendCodeMine\(\)"/.test(oik));
        yes('desde el numero del condominio el navegador solo manda el id: la clave la lee y la escribe el servidor',
            /bridge\.sendCode\(\{ residentId: String\(r\.id\) \}\)/.test(oik) && /sendCode: callServer\('sendAccessCode'\)/.test(fin) && /db\.collection\('codigos'\)\.where\('userId', '==', residentId\)/.test(core));
        yes('el servidor pide recordatorios Y ver las claves (usuarios.codigos), solo manda la de un vecino y no anota la clave',
            /const sendAccessCode = wrap\('sendAccessCode'[\s\S]{0,400}privilegios\.has\(me\.role, me\.privilegios, 'usuarios\.codigos'\)/.test(fns) && /skipReason\(user, fichaSnap/.test(core.slice(core.indexOf('async function sendAccessCode')))
            && /text: 'Clave de acceso a garita\.app \(la clave no se guarda\)', mode: 'clave'/.test(core) && !/logger\.[a-z]+\([^)]*code[^)]*\)/.test(fns.slice(fns.indexOf('const sendAccessCode'), fns.indexOf('// Que paso de verdad'))));
        yes('con el WhatsApp oficial de Meta el servidor no la manda (solo plantillas) y la pantalla lo dice antes',
            /if \(templatesOn\(whatsapp, config\)\) \{\s*throw fail\('failed-precondition', 'Con el WhatsApp oficial \(Meta\)/.test(core) && /if \(remMetaMode\(\)\) return 'Con el WhatsApp oficial \(Meta\)/.test(oik));
        const server = R.accessCodeText({ name: 'Ana García', code: 'VA101', condoName: 'Villa Ferrer' });
        const client = oik.slice(oik.indexOf('function accessCodeMessage(r, code)'), oik.indexOf("].join('\\n');", oik.indexOf('function accessCodeMessage(r, code)')));
        // El cierre lo pidio el usuario el 2026-11-21 (antes: "No comparta esta clave: con ella cualquiera entra como usted...")
        const codeClosing = 'Favor guarde y no comparta su clave. ESTA APLICACIÓN SERÁ DE GRAN UTILIDAD PARA EL TEMA DE SEGURIDAD, YA QUE AL PRESIONAR EL BOTÓN DE PÁNICO EL MENSAJE LLEGARÁ A GARITA, A PNC Y A 5 FAMILIARES PREVIAMENTE CONFIGURADOS.';
        yes('el mensaje de Mi WhatsApp es el mismo del servidor: saludo, la clave, el enlace https://garita.app/ y al final guardar la clave y el boton de panico',
            ['su clave de acceso a garita.app', 'Para entrar abra https://garita.app/ y escriba su clave. Ahí registra sus visitas, ve su marbete y tiene su botón de pánico.', codeClosing].every((t) => server.includes(t) && client.includes(t))
            && /^Hola Ana García,\nsu clave de acceso a garita\.app \(Villa Ferrer\) es: VA101\n\n/.test(server) && server.endsWith('\n\n' + codeClosing)
            && !/No comparta esta clave/.test(server + client));
        yes('el bloqueo pide contactar residentes y oculta la opcion y la ventana sin el', /\(openSendCode\|sendCodeMine\|sendCodeServer\|copyCodeMessage\)\\\(\/, \['residentes_contactar'\]/.test(blq) && /button\[onclick\^="openSendCode\("\]', '#modal-clave'/.test(blq));
        yes('la funcion se exporta en functions/index.js', /sendReminderOne, sendAccessCode, checkWhatsAppConnection/.test(read('functions/index.js')));
    }
    yes('privilegios-ui.js sube de version junto con su X (admin.html y master.html por igual)', (() => {
        const a = read('admin.html').match(/privilegios-ui\.js\?v=(\w+)/); const m = read('master.html').match(/privilegios-ui\.js\?v=(\w+)/);
        return a && m && a[1] === m[1];
    })());
}
yes('el servidor pide garita.verificar para verificar codigos', /has\(me\.data\(\)\.role, me\.data\(\)\.privilegios, 'garita\.verificar'\)/.test(read('functions/src/auth.js')));
yes('el login decide el destino con el catalogo', /privilegios\.landing\(user\.role, user\.privilegios\)/.test(read('functions/src/auth.js')));

// ───────── Sintaxis de las paginas y modulos ─────────
console.log('\nSintaxis');
const syntaxOk = (name, code) => { try { new vm.Script(code, { filename: name }); return true; } catch (e) { console.log(`    ${name}: ${e.message}`); return false; } };
for (const file of ['sisdel-core.js', 'privilegios.js', 'privilegios-ui.js', 'reportes-ui.js', 'reportes-export.js', 'rondin/js/sisdel-api.js', 'rondin/js/privilegios-rondin.js', 'finanzas-sync.js', 'finanzas-bloqueo.js', 'panico-alertas.js', 'rondas-core.js']) {
    yes(`${file} no tiene errores de sintaxis`, syntaxOk(file, read(file)));
}
for (const file of ['index.html', 'admin.html', 'garita.html', 'auditor.html', 'vecino.html', 'master.html', 'finanzas.html', 'finanzas/index.html']) {
    const inline = [...read(file).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    yes(`${file}: sus scripts no tienen errores de sintaxis`, inline.length > 0 && inline.every((code, i) => syntaxOk(`${file}#${i}`, code)));
}
yes('master.html carga la pantalla de privilegios', /privilegios-ui\.js/.test(read('master.html')));

// Sistema Financiero y RONDIN: los bloqueos de pantalla estan cargados y conectados
console.log('\nBloqueos de Finanzas y Rondas');
{
    const fin = read('finanzas.html');
    const ver = (html, file) => (html.match(new RegExp(file.replace('.', '\\.') + '\\?v=(\\w+)')) || [])[1];
    yes('finanzas.html carga finanzas-bloqueo.js y finanzas-sync.js con la misma version', ver(fin, 'finanzas-bloqueo.js') && ver(fin, 'finanzas-bloqueo.js') === ver(fin, 'finanzas-sync.js'));
    yes('finanzas.html carga el bloqueo antes de usarlo', fin.indexOf('finanzas-bloqueo.js') > 0 && fin.indexOf('finanzas-bloqueo.js') < fin.indexOf('SisdelFinanzasBloqueo.install'));
    yes('finanzas.html aplica los privilegios al cargar OIKOS y oculta el iframe hasta entonces', /SisdelFinanzasBloqueo\.install\(mounted\.contentWindow, \(key\) => SISDEL\.can\(key\)\)/.test(fin) && /iframe\.classList\.add\('pendiente'\)/.test(fin) && /visibility: hidden/.test(fin));
    yes('finanzas.html le pasa los privilegios a la sincronizacion', /can: \(key\) => SISDEL\.can\(key\)/.test(fin) && /onBlocked:/.test(fin));
    const sync = read('finanzas-sync.js');
    yes('la sincronizacion filtra cada subida con los privilegios (push pasa por gate)', /items = gate\(kind, items\);/.test(sync) && /function revertRejected\(/.test(sync));
    yes('las cuotas automaticas rechazadas no avisan (no son una accion del usuario)', /item\.type === 'charge' && item\.auto === true/.test(sync));
    const bloqueo = read('finanzas-bloqueo.js');
    yes('OIKOS: "Cerrar Sesión" pasa a "Regresar al panel principal" salvo que finanzas.html sea el unico panel', /function exitToHome\(win\)/.test(fin) && /home === 'finanzas\.html'/.test(fin) && /Regresar al panel principal/.test(fin) && /data-sisdel-exit/.test(fin));
    yes('OIKOS: el boton de regresar actua antes que logout() de OIKOS (fase de captura) y espera a que se guarde todo', /event\.stopPropagation\(\);\s*leave\(\(\) => \{ window\.location\.href = home; \}\);\s*\}, true\);/.test(fin));
    yes('RONDIN: lo mismo en el menu y en la vista del guardia, salvo que RONDIN sea el panel principal', /home !== 'rondin\/'/.test(read('rondin/js/sisdel-api.js')) && /Regresar al panel principal/.test(read('rondin/js/sisdel-api.js')) && /new MutationObserver\(relabel\)/.test(read('rondin/js/sisdel-api.js')));
    yes('RONDIN: la sesion vencida sigue cerrandose sola (API.logout no cambia)', /async logout\(\) \{/.test(read('rondin/js/sisdel-api.js')) && /if \(e\.status === 401\) \{ this\.logout\(\); \}/.test(read('rondin/js/sisdel-api.js')));
    yes('el bloqueo de OIKOS dice que es de pantalla y que las reglas son la barrera real', /no seguridad/.test(bloqueo) && /firestore\.rules/.test(bloqueo));
    yes('el modulo de RONDIN se carga antes que el adaptador, con la misma version', (() => { const h = read('rondin/index.html'); return h.indexOf('privilegios-rondin.js') > 0 && h.indexOf('privilegios-rondin.js') < h.indexOf('sisdel-api.js') && ver(h, 'privilegios-rondin.js') === ver(h, 'sisdel-api.js'); })());
}

// ───────── Nucleo de SISDEL (sisdel-core.js) con un navegador y una base simulados ─────────
console.log('\nNucleo de SISDEL');
const CONDO = 'condo-1';
function makeCore({ session, authUid, docs = {}, failWith = null }) {
    const store = new Map();
    if (session) store.set('sisdel_session', JSON.stringify(session));
    const updates = [];
    const sessionStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    const window = { location: { href: '' }, SisdelPrivilegios: P };
    const authUser = authUid ? { uid: authUid } : null;
    const docRef = (path) => ({
        id: path.split('/').pop(), parent: { parent: { id: CONDO } },
        get: async () => {
            if (failWith) throw failWith;
            return docs[path] ? { exists: true, id: path.split('/').pop(), data: () => docs[path], ref: docRef(path) } : { exists: false };
        },
        update: async (changes) => { updates.push({ path, changes }); },
        collection: (name) => ({ doc: (id) => docRef(`${path}/${name}/${id}`) })
    });
    window.sisdelFirebase = {
        auth: { onAuthStateChanged: (cb) => { Promise.resolve().then(() => cb(authUser)); return () => {}; }, currentUser: authUser },
        db: { collection: (name) => ({ doc: (id) => docRef(`${name}/${id}`) }) }
    };
    const ctx = vm.createContext({
        window, document: { addEventListener() {}, createTextNode: (text) => ({ nodeType: 3, textContent: text }) }, sessionStorage, localStorage: {}, performance: { now: () => 0 }, console: { log() {}, warn() {}, error() {} }, setTimeout,
        firebase: { firestore: { FieldValue: { delete: () => '__borrar__' } } }
    });
    vm.runInContext(read('sisdel-core.js'), ctx);
    return { SISDEL: vm.runInContext('SISDEL', ctx), window, store, updates };
}
const sess = (role, privilegios = {}, extra = {}) => ({ role, userId: 'u1', userName: 'Prueba', condominioId: CONDO, condominioName: 'Condo', privilegios, ...extra });
const userDoc = (role, privilegios, extra = {}) => ({ [`condominios/${CONDO}/usuarios/u1`]: { role, name: 'Prueba', active: true, ...(privilegios ? { privilegios } : {}), ...extra } });

let core = makeCore({ session: sess('policia') });
yes('SISDEL expone el catalogo', core.SISDEL.PRIV === P);
yes('un guardia puede operar la garita', core.SISDEL.can('garita.operar'));
yes('un guardia no ve las finanzas', !core.SISDEL.can('finanzas.ver'));
equal('inicio del guardia', core.SISDEL.homePage(), 'garita.html');
equal('otros paneles del guardia', core.SISDEL.otherPanels('garita.html').map((p) => p.page), ['rondin/']);
yes('canAny', core.SISDEL.canAny(['finanzas.ver', 'garita.camara']));
core = makeCore({ session: sess('operador', secOverrides) });
yes('la secretaria puede crear usuarios', core.SISDEL.can('usuarios.crear'));
yes('la secretaria no asigna privilegios', !core.SISDEL.can('usuarios.privilegios'));
equal('inicio de la secretaria', core.SISDEL.homePage(), 'admin.html');
equal('privilegios efectivos de la secretaria (cantidad)', Object.values(core.SISDEL.effectivePrivileges()).filter(Boolean).length, new Set([...secretaria.claves, ...Object.keys(P.defaultsOf('operador'))]).size);
core = makeCore({ session: { role: 'master' } });
yes('el master lo puede todo', core.SISDEL.can('usuarios.privilegios') && core.SISDEL.can('finanzas.usar'));
equal('inicio del master', core.SISDEL.homePage(), 'master.html');
equal('el master no tiene paneles de condominio', core.SISDEL.otherPanels('x'), []);
core = makeCore({ session: null });
yes('sin sesion no puede nada', !core.SISDEL.can('usuarios.ver'));
equal('sin sesion el inicio es el login', core.SISDEL.homePage(), 'index.html');

// Un solo "Salir" para todo el sistema: en el panel principal cierra la sesion; en los demas, "Regresar al panel principal"
{
    const fakeButton = () => {
        const children = [{ nodeType: 3, textContent: 'Salir' }];
        children[0].remove = () => children.splice(children.indexOf(children[0]), 1);
        const handlers = [];
        return {
            childNodes: children, querySelector: () => null, appendChild: (node) => children.push(node), setAttribute() {},
            addEventListener: (event, handler) => handlers.push(handler), click: () => handlers.forEach((h) => h()),
            text: () => children.map((n) => n.textContent).join('').trim()
        };
    };
    const adminCore = makeCore({ session: sess('admin') });
    const inHome = fakeButton();
    equal('el administrador en su panel principal conserva "Salir"', [adminCore.SISDEL.bindExitButton(inHome, 'admin.html'), inHome.text()], [false, 'Salir']);
    const inGarita = fakeButton();
    equal('el administrador en la garita ve "Regresar al panel principal"', [adminCore.SISDEL.bindExitButton(inGarita, 'garita.html'), inGarita.text()], [true, 'Regresar al panel principal']);
    inGarita.click();
    equal('y ese boton lo lleva a su panel principal sin cerrar la sesion', [adminCore.window.location.href, adminCore.store.has('sisdel_session')], ['admin.html', true]);
    const guardCore = makeCore({ session: sess('policia') });
    equal('el guardia en su garita conserva "Salir"; en Auditoria (si pudiera entrar) regresaria a la garita', [guardCore.SISDEL.bindExitButton(fakeButton(), 'garita.html'), guardCore.SISDEL.bindExitButton(fakeButton(), 'auditor.html')], [false, true]);
    const fiscalCore = makeCore({ session: sess('vecino', P.toOverrides('vecino', P.templateKeys(P.templateById('sys-fiscalizador')))) });
    equal('el fiscalizador: "Salir" en su panel de vecino, "Regresar" en la auditoria y en finanzas', [fiscalCore.SISDEL.bindExitButton(fakeButton(), 'vecino.html'), fiscalCore.SISDEL.bindExitButton(fakeButton(), 'auditor.html'), fiscalCore.SISDEL.bindExitButton(fakeButton(), 'finanzas.html')], [false, true, true]);
    equal('sin boton no hace nada', adminCore.SISDEL.bindExitButton(null, 'admin.html'), false);
    for (const page of ['admin.html', 'garita.html', 'auditor.html', 'vecino.html', 'master.html']) {
        yes(`${page}: su boton de salida pasa por SISDEL.bindExitButton`, new RegExp(`SISDEL\\.bindExitButton\\(document\\.getElementById\\('btnLogout'\\), '${page.replace('.', '\\.')}'\\)`).test(read(page)) && !/btnLogout'\)\.addEventListener\('click', \(\) => SISDEL\.logout\(\)\)/.test(read(page)));
    }
}

// Copiar codigos: el nucleo ofrece el boton y las listas de usuarios lo usan
{
    const c = makeCore({ session: sess('admin') });
    yes('SISDEL ofrece copyText y copyButton', typeof c.SISDEL.copyText === 'function' && typeof c.SISDEL.copyButton === 'function');
    const button = c.SISDEL.copyButton('AB"C<1');
    yes('el boton Copiar lleva el codigo escapado en data-copy', button.includes('data-copy="AB&quot;C&lt;1"') && !button.includes('AB"C<1'));
    yes('el boton Copiar es accesible (titulo y etiqueta)', /title="Copiar código"/.test(button) && /aria-label="Copiar código"/.test(button));
    yes('el boton Copiar de un valor vacio no revienta', c.SISDEL.copyButton(null).includes('data-copy=""'));
    const master = read('master.html');
    const adminPage = read('admin.html');
    yes('master.html: cada usuario, el administrador de cada condominio y la ventana de edicion traen Copiar', (master.match(/SISDEL\.copyButton\(/g) || []).length === 2 && /id="btnCopyEditCode"/.test(master) && /btnCopyEditCode'\)\.setAttribute\('data-copy'/.test(master));
    yes('master.html escapa el codigo, la casa y el telefono al pintarlos', /Code: \$\{esc\(u\.accessCode\)\}/.test(master) && /esc\(u\.casa\)/.test(master) && /Tel: \$\{esc\(a\.phone/.test(master));
    yes('master.html: cada condominio de la lista trae Eliminar junto a Detalles (por data-*, sin el id dentro de onclick)', /data-condo-action="details" data-condo-id="\$\{esc\(c\.id\)\}"/.test(master) && /data-condo-action="delete" data-condo-id="\$\{esc\(c\.id\)\}"/.test(master) && !/onclick="viewCondoDetails\(/.test(master));
    yes('master.html: la lista de condominios escapa nombre y direccion', /<div class="item-name">\$\{esc\(c\.name\)\}/.test(master) && /esc\(c\.address \|\| 'Sin dirección'\)/.test(master));
    yes('master.html: la ventana de borrado no se cierra mientras elimina', /function closeDeleteCondo\(\) \{\s*if \(deleteBusy\) return;/.test(master) && /if \(!deleteTarget \|\| deleteBusy\) return;/.test(master));
    yes('admin.html: Copiar solo aparece donde el usuario ya ve el codigo', /\$\{u\.accessCode \? `<code[^`]*\$\{SISDEL\.copyButton\(u\.accessCode\)\}` : ''\}/.test(adminPage) && /copyEditCode\.style\.display = user\.accessCode \? '' : 'none'/.test(adminPage));
}

// Un vecino con la plantilla de fiscalizador ve botones hacia sus paneles de reportes y puede volver a su panel
{
    const fiscalOv = P.toOverrides('vecino', P.templateKeys(P.templateById('sys-fiscalizador')));
    const c = makeCore({ session: sess('vecino', fiscalOv) });
    equal('fiscalizador: desde su panel ve los de reportes', c.SISDEL.otherPanels('vecino.html').map((p) => p.page), ['auditor.html', 'finanzas.html']);
    equal('fiscalizador: desde la auditoria puede volver a su panel', c.SISDEL.otherPanels('auditor.html').map((p) => p.page), ['vecino.html', 'finanzas.html']);
    equal('fiscalizador: su inicio sigue siendo su panel de vecino', c.SISDEL.homePage(), 'vecino.html');
    equal('un vecino de siempre no tiene otros paneles', makeCore({ session: sess('vecino') }).SISDEL.otherPanels('vecino.html'), []);
    equal('los demas roles no cambian: la garita sigue ofreciendo solo rondas al guardia', makeCore({ session: sess('policia') }).SISDEL.otherPanels('garita.html').map((p) => p.page), ['rondin/']);
}

// requireAuth: lee de nuevo el usuario, aplica los privilegios vigentes y manda a cada quien a su pagina
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia') });
let result = await core.SISDEL.requireAuth([], 'garita.html');
yes('el guardia entra a la garita', result && result.role === 'policia' && core.window.location.href === '');
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia', { 'garita.operar': false }) });
result = await core.SISDEL.requireAuth([], 'garita.html');
equal('si el administrador le quito la garita, lo manda a rondas', [result, core.window.location.href], [null, 'rondin/']);
equal('la sesion guarda los privilegios nuevos', JSON.parse(core.store.get('sisdel_session')).privilegios, { 'garita.operar': false });
core = makeCore({ session: sess('operador'), authUid: 'u1', docs: userDoc('operador', secOverrides) });
result = await core.SISDEL.requireAuth([], 'admin.html');
yes('un operador con privilegios entra aunque su sesion no los trajera', result && core.SISDEL.can('usuarios.crear'));
core = makeCore({ session: sess('operador', secOverrides), authUid: 'u1', docs: userDoc('operador', secOverrides) });
result = await core.SISDEL.requireAuth([], 'finanzas.html');
equal('la secretaria no entra a finanzas: va a su panel', [result, core.window.location.href], [null, 'admin.html']);
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia', { 'garita.operar': false, 'rondas.patrullar': false }) });
result = await core.SISDEL.requireAuth([], 'garita.html');
equal('sin ninguna pagina a la que ir, vuelve al login', [result, core.window.location.href], [null, 'index.html']);
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia', undefined, { active: false }) });
result = await core.SISDEL.requireAuth([], 'garita.html');
equal('un usuario desactivado sale', [result, core.window.location.href, core.store.has('sisdel_session')], [null, 'index.html', false]);
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: {} });
result = await core.SISDEL.requireAuth([], 'garita.html');
equal('un usuario eliminado sale', [result, core.window.location.href], [null, 'index.html']);
core = makeCore({ session: sess('policia'), authUid: 'otro', docs: userDoc('policia') });
result = await core.SISDEL.requireAuth([], 'garita.html');
equal('la sesion debe coincidir con el usuario de Firebase', [result, core.window.location.href], [null, 'index.html']);
core = makeCore({ session: null, authUid: null });
result = await core.SISDEL.requireAuth([], 'garita.html');
equal('sin sesion va al login', [result, core.window.location.href], [null, 'index.html']);
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia'), failWith: { code: 'unavailable', message: 'offline' } });
result = await core.SISDEL.requireAuth([], 'garita.html');
yes('sin conexion se sigue con los privilegios del login', result && core.window.location.href === '');
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia'), failWith: { code: 'permission-denied', message: 'x' } });
result = await core.SISDEL.requireAuth([], 'garita.html');
equal('si ya no tiene permiso (usuario o condominio inactivo) sale', [result, core.window.location.href], [null, 'index.html']);
core = makeCore({ session: { role: 'master' }, authUid: 'master' });
result = await core.SISDEL.requireAuth([core.SISDEL.ROLES.MASTER]);
yes('el master entra a su panel', result && result.role === 'master');
core = makeCore({ session: { role: 'master' }, authUid: 'master' });
result = await core.SISDEL.requireAuth([], 'admin.html');
equal('el master no entra a paginas de condominio', [result, core.window.location.href], [null, 'master.html']);
core = makeCore({ session: sess('vecino'), authUid: 'u1', docs: userDoc('vecino') });
result = await core.SISDEL.requireAuth([core.SISDEL.ROLES.MASTER]);
equal('master.html (solo por rol) no deja entrar a un vecino', [result, core.window.location.href], [null, 'index.html']);

// refreshAccess
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia') });
equal('sin cambios', await core.SISDEL.refreshAccess(), { ok: true, changed: false });
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('policia', { 'finanzas.ver': true }) });
equal('con cambios', await core.SISDEL.refreshAccess(), { ok: true, changed: true });
core = makeCore({ session: sess('policia'), authUid: 'u1', docs: userDoc('supervisor') });
equal('un cambio de rol tambien cuenta', (await core.SISDEL.refreshAccess()).changed, true);
core = makeCore({ session: sess('operador', { 'usuarios.ver': true }), authUid: 'u1', docs: userDoc('operador', { 'usuarios.ver': true, 'no.existe': true, 'garita.operar': 'si' }) });
equal('las claves invalidas del documento se descartan', (await core.SISDEL.refreshAccess()).changed, false);

// setUserAccess
core = makeCore({ session: sess('admin'), authUid: 'u1', docs: userDoc('admin') });
equal('setUserAccess guarda solo claves validas y recorta el cargo', await core.SISDEL.setUserAccess('u1', { privilegios: { 'finanzas.ver': true, basura: true }, cargo: '  Contadora  ' }), true);
equal('lo que se escribio', [core.updates[0].changes.privilegios, core.updates[0].changes.cargo, typeof core.updates[0].changes.updatedAt], [{ 'finanzas.ver': true }, 'Contadora', 'string']);
await core.SISDEL.setUserAccess('u1', { privilegios: {} });
equal('sin diferencias se borra el campo (vuelve a los del rol)', core.updates[1].changes.privilegios, '__borrar__');
equal('si no se indica el cargo no se toca', 'cargo' in core.updates[1].changes, false);

console.log('\nNombre del condominio (solo el programador, con la clave master)');
{
    const masterHtml = read('master.html');
    const oikosHtml = read('finanzas/index.html');
    const rules = read('firestore.rules');
    yes('el panel master cambia el nombre con la clave master (ventana con su X)', /id="modalRenameCondo"/.test(masterHtml) && /id="renameCondoCode"[^>]*type="password"|type="password"[^>]*id="renameCondoCode"/.test(masterHtml) && /id="btnCloseRenameCondo"/.test(masterHtml) && /SISDEL\.renameCondominio\(/.test(masterHtml));
    yes('el nucleo llama a la funcion del servidor', /httpsCallable\('renameCondominio'\)/.test(read('sisdel-core.js')));
    yes('las reglas no dejan cambiar el nombre directo', /allow update: if isMaster\(\) && !request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(\['name'/.test(rules) && /request\.resource\.data\.name == officialName\(\)/.test(rules));
    yes('en OIKOS el nombre es de solo lectura y no se guarda desde el campo', /id="cfg-name" readonly/.test(oikosHtml) && /name: oldS\.name,/.test(oikosHtml) && !/name: document\.getElementById\('cfg-name'\)\.value/.test(oikosHtml));
    yes('el nombre de un administrador tambien se cambia solo con la clave master', /data-rename-admin=/.test(masterHtml) && /SISDEL\.renameAdmin\(/.test(masterHtml) && /httpsCallable\('renameAdmin'\)/.test(read('sisdel-core.js')) && /function adminNameKept\(\)/.test(rules) && /allow update: if \(isMaster\(\) && adminNameKept\(\)\)/.test(rules));
    yes('las ventanas Editar no mandan el nombre de un administrador', /isAdminUser \? \{ accessCode: code, casa \}/.test(masterHtml) && /editing\.role === SISDEL\.ROLES\.ADMIN \|\| nameLockedFor\(editing\)\)\) delete updates\.name/.test(read('admin.html')));
    yes('la ventana de cambio de nombre queda por encima de las demas', /id="modalRenameCondo" style="display:none; z-index:1100;"/.test(masterHtml));
    yes('el Sistema Financiero abre con el nombre vigente del condominio', /SISDEL\.getCondominio\(condoId\)/.test(read('finanzas.html')) && /msname: condoName/.test(read('finanzas.html')));
}

console.log('\nRecordatorios por WhatsApp a todos (servidor)');
{
    const oikos = read('finanzas/index.html');
    const rules = read('firestore.rules');
    const funcs = read('functions/index.js');
    yes('las funciones del envio estan exportadas', ['startReminderCampaign', 'controlReminderCampaign', 'sendReminderTest', 'processReminderQueue'].every((f) => new RegExp(`\\b${f}\\b`).test(funcs)));
    yes('piden el privilegio de recordatorios y tienen limites', /const KEY = 'finanzas\.residentes_contactar'/.test(read('functions/src/recordatorios.js')) && /CREATE_LIMIT/.test(read('functions/src/recordatorios.js')) && /TEST_LIMIT/.test(read('functions/src/recordatorios.js')));
    yes('el telefono sale de la ficha del vecino, no de lo que manda OIKOS', /normalizePhone\(user\.phone\)/.test(read('functions/src/recordatorios-core.js')) && !/item\.phone|data\.phone[^a-zA-Z]/.test(read('functions/src/recordatorios-core.js').replace(/sendTest[\s\S]*$/, '')));
    yes('las reglas dejan leer el avance al privilegio y no escribir a nadie', /match \/recordatorios_envios\/\{campId\}[\s\S]{0,200}pFinanzasResidentesContactar\(condoId\)[\s\S]{0,120}allow write: if false/.test(rules));
    yes('el privilegio de recordatorios lo hace cumplir el servidor', /finanzas\.residentes_contactar[^}]*enforce: 'reglas'/.test(read('privilegios.js')));
    yes('OIKOS pide el envio por el puente de finanzas.html y sin el puente no hay envio automatico', /window\.sisdelWhatsApp = \{/.test(read('finanzas.html')) && /window\.parent\.sisdelWhatsApp/.test(oikos) && /function sendRemindersToAll/.test(oikos));
    yes('el bloqueo de pantalla cubre las funciones nuevas', /sendRemindersToAll\|sendReminderTest\|controlRemCampaign/.test(read('finanzas-bloqueo.js')));
    yes('las ventanas que abre OIKOS (WhatsApp) escapan del sandbox del iframe: sin esto salia "Se bloqueo api.whatsapp.com"', (() => { const m = /setAttribute\('sandbox', '([^']*)'\)/.exec(read('finanzas.html')); return !!m && m[1].split(' ').includes('allow-popups-to-escape-sandbox') && !m[1].includes('allow-top-navigation'); })());
    // Con el numero del condominio bloqueado, Enviar de una fila ofrece Mi WhatsApp con una pregunta corta (pedido del usuario el
    // 2026-11-18, tras ver el aviso largo con la pregunta cortada abajo)
    yes('con el numero del condominio bloqueado o desconectado, Enviar ofrece Mi WhatsApp con una pregunta corta y sin llamar al servidor; el aviso largo del servidor ya no va en el cuadro',
        /function remKnownBlock\(\)/.test(oikos) && /Date\.now\(\) - c\.at > 10 \* 60 \* 1000/.test(oikos) && /function remMineAsk\(kind, label\)/.test(oikos)
        && /if \(known\) return confirm\(remMineAsk\(known, label\)\) \? manual\(\) : false;/.test(oikos) && /remNoteBlock\(kind, result\.error\);/.test(oikos)
        && !/confirm\(result\.error \+/.test(oikos) && (oikos.match(/, at: Date\.now\(\) \}/g) || []).length >= 2
        && /const manual = \(\) => \{ if \(openMyWhatsApp\(r\.contact, text\)\) \{ myWhatsAppToast\(label\); return true; \} return false; \};/.test(oikos));
    yes('Enviar de la fila y Contactar mandan desde el servidor sin pedir telefono', /function remSendOne/.test(oikos) && /bridge\.one\(\{ residentId/.test(oikos) && /one: callServer\('sendReminderOne'\)/.test(read('finanzas.html')) && /contactWhatsApp\(this\.dataset\.id\)/.test(oikos) && /sendReminderOne\b/.test(funcs) && /match \/recordatorios_individuales\/\{msgId\}[\s\S]{0,160}allow write: if false/.test(rules));
    yes('OIKOS avisa cuanto tarda (de a poco, con el ritmo del envio cuidadoso) y pide confirmar antes de enviar', /de a poco para que WhatsApp no lo bloquee \(uno cada 25 a 55 segundos, de 6:00 a 21:00 y hasta \$\{REM_DAILY_LIMIT\} por día\)`/.test(oikos) && /\$\{how\}: \$\{remEstimate\(items\.length\)\}\. Puede cerrar esta ventana/.test(oikos) && /¿Enviar\?`\)/.test(oikos) && /SOLO a los \$\{items\.length\} residentes que seleccion/.test(oikos));
    // Tope de Meta (pedido del 2026-11-30): con el WhatsApp oficial el envio dice el cupo de vecinos distintos por 24 horas
    yes('con el WhatsApp oficial OIKOS dice el cupo de Meta (vecinos distintos en 24 horas), estima los dias con el y explica la espera', /function remMetaCap\(\)/.test(oikos) && /hasta \$\{remMetaCap\(\)\} vecinos distintos cada 24 horas/.test(oikos) && /c\.waitingReason === 'tope_meta'/.test(oikos) && /id="rem-meta-cupo"/.test(oikos) && /Math\.ceil\(count \/ remMetaCap\(\)\)/.test(oikos));
    // Seleccion de residentes (pedido del usuario el 2026-11-16): con casillas se envia solo a los elegidos, para una prueba de unos 20
    const bloqueo = read('finanzas-bloqueo.js');
    yes('cada fila de Recordatorios tiene su casilla de seleccion (solo si hay telefono y envio desde el servidor)', /class="rem-pick /.test(oikos) && /remBridge\(\) && hasPhone/.test(oikos) && /onchange="remTogglePick\(this\.dataset\.id, this\.checked\)"/.test(oikos));
    yes('hay buscador + Seleccionar los de la lista, Quitar seleccion y Ver solo los seleccionados', /onclick="remPickAll\(\)"/.test(oikos) && /onclick="remClearPicks\(\)"/.test(oikos) && /id="rem-only-selected"/.test(oikos) && /id="rem-pick-count"/.test(oikos));
    yes('con "Por seleccion" el envio es SOLO a los marcados (sin marcar a nadie no se envia) y el boton lo dice', /const list = sel \? remSelectedSendable\(\) : reminderSendable\(remShownList\)/.test(oikos) && /Enviar a los seleccionados\$\{num\}/.test(oikos) && /Marque al menos un residente con teléfono/.test(oikos));
    yes('la seleccion se limpia al enviar, al cambiar de mensaje y al abrir la ventana', (oikos.match(/remSelected\.clear\(\)/g) || []).length >= 4);
    yes('las funciones de la seleccion piden el mismo privilegio que los recordatorios', /remTogglePick\|remPickAll\|remClearPicks\|remToggleOnlySelected\|sendRemindersGarita\|remEstadoSample\|moraListSend\)\\\(\/, \['residentes_contactar'\]/.test(bloqueo));
    // Enviar desde MI WhatsApp (pedido del usuario el 2026-11-18): sale del WhatsApp de quien envia, uno por uno y con su clic
    yes('Enviar desde mi WhatsApp: recuadro propio ARRIBA del envio del servidor, visible aunque ese envio no exista (fuera de #rem-bulk)', (() => { const i = oikos.indexOf('id="rem-manual"'); const bulk = oikos.indexOf('id="rem-bulk"'); const tabs = oikos.indexOf('id="rem-tabs"'); return i > tabs && i < bulk && /id="rem-manual" class="(?![^"]*\bhidden\b)/.test(oikos) && /onclick="remManualStart\(\)"/.test(oikos) && /id="rem-manual-dest" onchange="remManualSetDest\(this\.value\)"/.test(oikos); })());
    yes('Enviar desde mi WhatsApp: abre WhatsApp Web (computadora) o wa.me (celular) con el texto codificado y nunca pulsa Enviar por la persona', /dest === 'app' \? `https:\/\/wa\.me\/\$\{phone\}\?text=\$\{t\}` : `https:\/\/web\.whatsapp\.com\/send\?phone=\$\{phone\}&text=\$\{t\}`/.test(oikos) && /const t = encodeURIComponent\(String\(text \|\| ''\)\)/.test(oikos) && !/web\.whatsapp\.com[^\n]*\.click\(\)/.test(oikos));
    yes('Enviar desde mi WhatsApp: telefono como el servidor (8 cifras = 502; menos de 10 no sirve) y la misma lista de la barra (con "Por seleccion", los marcados)', /if \(digits\.length === 8\) return '502' \+ digits;\s*return digits\.length >= 10 \? digits : '';/.test(oikos) && /function remManualList\(\) \{\s*const list = currentRemFilter === 'seleccion' \? remSelectedSendable\(\) : reminderSendable\(remShownList\);/.test(oikos));
    yes('Enviar desde mi WhatsApp: avisa que sale de SU numero y, con muchos, que WhatsApp lo puede restringir', /El mensaje sale desde SU WhatsApp, no desde el número del condominio/.test(oikos) && /items\.length > REM_MANUAL_WARN/.test(oikos) && /WhatsApp puede restringir SU número/.test(oikos));
    yes('Enviar desde mi WhatsApp: sus funciones piden el privilegio de los recordatorios', /\|remManualStart\|remManualOpen\|remManualNext\|remManualSkip\|remManualStop\|remManualClose\|remManualSetDest\|/.test(bloqueo) && /remManualSetDest\|remTogglePick[^\n]*\['residentes_contactar'\]/.test(bloqueo));
    yes('Mi WhatsApp tambien en el menu de cada residente, en cada fila de Recordatorios y en el chat (pedido del usuario el 2026-11-18)', /onclick="contactMyWhatsApp\(this\.dataset\.id\)" data-id="\$\{esc\(r\.id\)\}"[^>]*>[\s\S]{0,80}Enviar desde mi WhatsApp<\/button>/.test(oikos) && /onclick="sendReminderMine\(this\.dataset\.id\)"/.test(oikos) && /onclick="chatSendFromMine\(\)" id="chat-send-mine"/.test(oikos));
    yes('Mi WhatsApp usa el telefono como el servidor (8 cifras = Guatemala)', /function openMyWhatsApp\(contact, text\) \{\s*const phone = remWaPhone\(contact\);/.test(oikos));
    // Ventana "Contactar al residente" (pedido del usuario el 2026-11-20): se elige que enviar, se escribe o cambia el texto y se elige desde donde sale
    yes('Contactar y Enviar desde mi WhatsApp abren la ventana (ya no mandan de una vez ni avisan "escriba el aviso general")', /function contactWhatsApp\(residentId\) \{ openContact\(residentId\); \}/.test(oikos) && /function contactMyWhatsApp\(residentId\) \{ openContact\(residentId\); \}/.test(oikos) && !/Escriba el aviso general en Recordatorios \(Mensajes varios\) y use "Guardar para todos" antes de (?:contactar|escribirle)/.test(oikos));
    yes('la ventana ofrece aviso de morosidad, aviso general, estado de cuenta y mensaje propio, con el texto editable y los dos envios', ['mora', 'general', 'estado', 'propio'].every((k) => oikos.includes(`id: '${k}', icon:`)) && ['ct-text', 'ct-kinds', 'ct-send-mine', 'ct-send-server', 'ct-reset', 'ct-count', 'ct-note', 'ct-error'].every((id) => oikos.includes(`id="${id}"`)) && /id="modal-contact"/.test(oikos) && /function contactSendServer\(\)/.test(oikos) && /function contactSendMine\(\)/.test(oikos) && /function contactOpenStatement\(\)/.test(oikos));
    yes('el estado de cuenta en texto: cuotas pendientes, mora, total, meses vencidos y ultimo pago, en menos de 1000 caracteres (el limite del servidor)', /function contactStatementText\(r\)/.test(oikos) && /\*Total que debe: /.test(oikos) && /'Meses vencidos:'/.test(oikos) && /'Último pago: '/.test(oikos) && /text\.length > 950 \? text\.slice\(0, 947\)/.test(oikos) && /sisdelPayMap\(\{ only: \[r\] \}\)/.test(oikos));
    yes('el aviso general sin escribir se escribe en la misma ventana (no se envia con [Escriba aqui el aviso]) y desde el servidor sale sin volver a confirmar', /text\.includes\(SISDEL_REMINDER_PLACEHOLDER\)\) \{ setContactError\('Escriba el aviso donde dice /.test(oikos) && /remSendOne\(r, text, st\.kind === 'mora' \? 'mora' : 'varios', \{ noConfirm: true, \.\.\.\(aviso \? \{ aviso \} : \{\}\) \}\)/.test(oikos) && /opts && opts\.noConfirm/.test(oikos));
    yes('con el WhatsApp oficial de Meta solo salen desde el servidor los avisos con plantilla y sin cambiar el texto; con el numero bloqueado se avisa y queda Mi WhatsApp', /Con el WhatsApp oficial solo salen los avisos con su plantilla aprobada/.test(oikos) && /Con el WhatsApp oficial solo sale el texto aprobado/.test(oikos) && /const known = remKnownBlock\(\);\s*if \(known\) return known === 'desconectado'/.test(oikos));
    yes('la ventana de contactar se bloquea sin "contactar a los residentes" (funciones y ventana)', /contactSendServer\|contactOpenStatement/.test(read('finanzas-bloqueo.js')) && /'#modal-contact'/.test(read('finanzas-bloqueo.js')));
    // Pestana Vehiculos del formulario del residente (pedido del usuario el 2026-11-20)
    {
        const fin = read('finanzas.html');
        yes('el formulario del residente tiene la pestana Vehiculos (oculta hasta que SISDEL abra el puente) con su panel, lista y los cuatro campos', /id="res-tab-veh"[^>]*data-res-tab="veh"|data-res-tab="veh"[^>]*id="res-tab-veh"/.test(oikos) && /class="res-tab hidden [^"]*"\s+data-res-tab="veh"/.test(oikos) && /data-res-pane="veh"/.test(oikos) && ['res-veh-list', 'res-veh-form', 'res-veh-plate', 'res-veh-brand', 'res-veh-model', 'res-veh-color', 'res-veh-save', 'res-veh-cancel', 'res-veh-note'].every((id) => oikos.includes(`id="${id}"`)));
        yes('las placas ya no se escriben en la pestana Datos (se agregan en Vehiculos con su marca, modelo y color)', !/id="res-plates"/.test(oikos) && !/res-plates-wrap/.test(oikos) && !/val\('res-plates'\)/.test(oikos));
        yes('un residente nuevo manda sus vehiculos (placa, marca, modelo y color) a finanzas-sync por sisdelPendingPlates, y el registro los acepta como objeto o como texto', /const vehicles = resVehPending\.map\(v => \(\{ plate: v\.plate, brand: v\.brand, model: v\.model, color: v\.color \}\)\);/.test(oikos) && /sisdelPendingPlates\.set\(newResidentId, vehicles\)/.test(oikos) && /createVehicle: \(userId, item\) => \{\s*const v = typeof item === 'string' \? \{ plate: item \} : \(item \|\| \{\}\);/.test(fin));
        yes('finanzas.html abre el puente de vehiculos solo con vehiculos.ver y poder ver residentes, y dice que mas puede hacer el usuario (registrar, editar y quitar: cada uno su privilegio)', /window\.sisdelResidentVehicles = null;\s*if \(SISDEL\.can\('vehiculos\.ver'\) && SISDEL\.can\('finanzas\.residentes_ver'\)\)/.test(fin) && /can: \{ create: SISDEL\.can\('vehiculos\.crear'\), edit: SISDEL\.can\('vehiculos\.editar'\), remove: SISDEL\.can\('vehiculos\.eliminar'\) \}/.test(fin));
        yes('el puente usa lo de siempre: los vehiculos de este condominio, createVehicle y deleteVehicle de SISDEL, y cambia placa, marca, modelo y color sin tocar el marbete', /collection\('condominios'\)\.doc\(condoId\)\.collection\('vehiculos'\)/.test(fin) && /SISDEL\.createVehicle\(String\(userId\), condoId, plateOf\(v\)/.test(fin) && /SISDEL\.deleteVehicle\(String\(vehicleId\)\)/.test(fin) && /plate, plateNorm: plate, brand: cleanText\(v\.brand, 40\), model: cleanText\(v\.model, 40\), color: cleanText\(v\.color, 30\)/.test(fin) && !/marbeteCode/.test(fin.slice(fin.indexOf('window.sisdelResidentVehicles = {'), fin.indexOf('const banner = document.getElementById'))));
        yes('la pestana solo aparece con el puente, y agregar, editar y quitar piden su privilegio (tambien en las funciones, no solo en la pantalla)', /tab\.classList\.toggle\('hidden', !resVehBridge\(\)\)/.test(oikos) && /resVehCan\('create'\)/.test(oikos) && /resVehCan\('edit'\)/.test(oikos) && /resVehCan\('remove'\)/.test(oikos) && /Su usuario no puede registrar vehículos/.test(oikos) && /Su usuario no puede editar vehículos/.test(oikos) && /Su usuario no puede quitar vehículos/.test(oikos));
        yes('una placa no se repite en el mismo vecino y en otro vecino se pregunta; Enter agrega el vehiculo en vez de enviar el residente; una lectura vieja de otro vecino se descarta', /Este vecino ya tiene la placa/.test(oikos) && /ya está registrada a nombre de \$\{resVehOwnerText\(other\.userId\)\}/.test(oikos) && /if \(event\.key === 'Enter'\) \{ event\.preventDefault\(\); resVehSave\(\); \}/.test(oikos) && /if \(String\(residentBeingEditedId\) !== asked\) return;/.test(oikos));
        yes('lo que escribe una persona (placa, marca, modelo, color, marbete) se escapa al pintar y los ids de la base van en data-*, no en onclick', /resEsc\(v\.plate\)/.test(oikos) && /resEsc\(resVehDetail\(v\)\)/.test(oikos) && /resEsc\(v\.marbeteCode\)/.test(oikos) && /data-veh-act="edit" data-veh-key="\$\{resEsc\(key\)\}"/.test(oikos) && !/onclick="resVeh(?:StartEdit|Remove)\(/.test(oikos));
        yes('los vehiculos de un residente nuevo cuentan como cambio sin guardar al pasar a otro vecino (y los de uno que existe no: se guardan al momento)', /\(residentBeingEditedId \? '' : JSON\.stringify\(resVehPending\)\)/.test(oikos));
    }
    yes('el chat deja escribir aunque el WhatsApp oficial no deje (para Mi WhatsApp), pero el envio del servidor sigue respetando las 24 horas', /input\.disabled = false;/.test(oikos) && /if \(chatCurrentId && !chatWindowOf\(chatOf\(chatCurrentId\)\)\.allowed\) \{ showToast\([^)]*Mi WhatsApp[^)]*\); return; \}/.test(oikos) && /btn\.disabled = !w\.allowed \|\| chatSending;/.test(oikos));
    yes('con el numero del condominio restringido o desconectado, el aviso rojo dice que se use Mi WhatsApp', (oikos.match(/Mientras tanto puede usar «Enviar desde mi WhatsApp» \(arriba\)/g) || []).length === 2);
    yes('Enviar desde mi WhatsApp: lo que viene de la base se escapa al pintarlo (nombre, telefono y texto)', /\$\{esc\(item\.label\)\}/.test(oikos) && /\+\$\{esc\(item\.phone\)\}/.test(oikos) && /\$\{esc\(item\.text\)\}/.test(oikos));
    // El servidor sigue sin confiar en la seleccion: solo recibe ids de residente y texto, y toma el telefono de la ficha
    // La ventana se desplaza entera (pedido del usuario, 2026-11-16): con el envio en marcha lo de abajo quedaba fuera de la pantalla
    yes('la ventana de Recordatorios se desplaza entera y la lista tiene su altura (los botones Pausar / Cancelar y la lista se alcanzan)', /id="modal-reminders"[^>]*>\s*(?:<!--[\s\S]*?-->\s*)?<div class="[^"]*max-h-\[90vh\][^"]*overflow-y-auto[^"]*">/.test(oikos) && /class="overflow-y-auto shrink-0[^"]*max-h-\[60vh\][^"]*" id="reminders-list"/.test(oikos));
    // Pausar y Continuar (pedido del usuario, 2026-11-17)
    yes('el panel de progreso tiene Pausar (en curso), Continuar (en pausa o detenido) y Cancelar, y cancelar no reanuda el mismo envio', /controlRemCampaign\('pause'\)[\s\S]{0,260}Pausar/.test(oikos) && /\(c\.status === 'paused' \|\| c\.status === 'error'\) && \(c\.pending \|\| 0\) > 0 && !oldChannel\) buttons\.push\([^\n]*controlRemCampaign\('resume'\)[^\n]*Continuar/.test(oikos) && !/c\.status === 'canceled'\) && \(c\.pending/.test(oikos) && /Continuar con los que faltan/.test(oikos));
    // Continuar con los que faltan (2026-11-27): un envio cancelado (o hecho con el numero anterior con Meta encendido) sigue con uno
    // NUEVO solo con los pendientes y fallidos; a los que ya se les mando no se les repite
    const contSrc = oikos.slice(oikos.indexOf('async function continueRemCampaign('), oikos.indexOf('async function controlRemCampaign('));
    yes('«Continuar con los que faltan» sale para un envio cancelado o del numero anterior y crea uno nuevo solo con los que faltan', /c\.status === 'canceled' \|\| \(\(c\.status === 'paused' \|\| c\.status === 'error'\) && oldChannel\)/.test(oikos) && /const oldChannel = remMetaMode\(\) && c\.channel !== 'meta'/.test(oikos) && /it\.status === 'pending' \|\| it\.status === 'failed'/.test(contSrc) && /bridge\.start\(\{ mode: currentRemMode, items, continueOf: c\.id \}\)/.test(contSrc) && /reminderTemplateReady\(list\[0\]\)/.test(contSrc) && /NO se les repite/.test(contSrc) && /action: 'cancel'/.test(contSrc));
    // Chat de WhatsApp: Enter envia (2026-11-27); Mayus+Enter cambia de linea; no envia al cerrar una letra compuesta
    const chatKeySrc = oikos.slice(oikos.indexOf('function chatInputKey('), oikos.indexOf('function chatSendFromMine('));
    // El Ingreso por etapas (pedido del usuario el 2026-12-04): primero el residente, despues lo demas
    yes('Ingreso por etapas: sin residente elegido no se ven las pestanas, el pago ni Registrar; la etapa la pone renderIncomeBalance', /#inc-modal-box\.inc-sin-residente #inc-tabs,[^{]*#inc-pane-pago,[^{]*#inc-pane-detalle,[^{]*#inc-pane-descuento,[^{]*#btn-inc-reg \{ display: none !important; \}/.test(oikos) && /<div id="inc-modal-box" class="inc-sin-residente /.test(oikos) && /<p id="inc-step-hint"/.test(oikos) && /incBox\.classList\.toggle\('inc-sin-residente', !r\)/.test(oikos.slice(oikos.indexOf('function renderIncomeBalance('), oikos.indexOf('function renderIncomeBalance(') + 900)));
    // Verificar el comprobante del Ingreso (pedido del usuario el 2026-12-04)
    {
        const verifySrc = oikos.slice(oikos.indexOf('function confirmIncDoc()'), oikos.indexOf('function paintIncDocSummary()'));
        yes('Ingreso: subir la boleta abre Verificar comprobante (la boleta y solo monto, banco, referencia y fecha) y lo que se guarda sigue siendo la miniatura de 800 px', /<div id="modal-inc-doc" /.test(oikos) && ['idv-amount', 'idv-bank', 'idv-ref', 'idv-date', 'idv-confirm', 'idv-img'].every((id) => oikos.includes('id="' + id + '"')) && /if \(prefix === 'inc'\) \{ incDocInfo = null; openIncDocVerify\(\); \}/.test(oikos) && /getElementById\(prefix \+ '-receipt-thumb'\)\.src = receiptDataUrl\(src, 800, 0\.6\)/.test(oikos) && ['incDocRotate(-1)', 'incDocRotate(1)', 'incDocZoom(-1)', 'incDocZoom(1)', 'incDocReset()', 'confirmIncDoc()'].every((f) => oikos.includes('onclick="' + f + '"')));
        // Recortar la boleta (2026-12-04)
        const cropSrc = oikos.slice(oikos.indexOf('function incDocCropStart()'), oikos.indexOf('function viewReceiptImage('));
        yes('Verificar comprobante: boton Recortar, la capa del recuadro con sus ocho puntos y los botones Cancelar y Recortar', /<button type="button" onclick="incDocCropStart\(\)" title="Recortar"/.test(oikos) && /<div id="idv-crop" class="hidden" onpointerdown="incDocCropDown\(event\)" onpointermove="incDocCropMove\(event\)" onpointerup="incDocCropUp\(event\)" onpointercancel="incDocCropUp\(event\)">/.test(oikos)
            && ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].every((h) => oikos.includes('<span class="idv-h" data-h="' + h + '"></span>')) && /<div id="idv-crop-tools" class="hidden [^"]*">[\s\S]{0,900}onclick="incDocCropCancel\(\)"[\s\S]{0,500}onclick="incDocCropApply\(\)"/.test(oikos) && /#idv-crop \{[^}]*touch-action: none;/.test(oikos));
        yes('recortar cambia la foto de trabajo (de ahi salen la boleta de la ventana y la miniatura de 800 px) y guarda la original para Restablecer', /const full = receiptCanvas\(src, 3200\);/.test(cropSrc) && /if \(!src\.orig\) src\.orig = src\.img;/.test(cropSrc) && /src\.img = cut; src\.rot = 0;/.test(cropSrc) && /renderReceipt\('inc'\);/.test(cropSrc)
            && /if \(src\.orig\) \{ src\.img = src\.orig; delete src\.orig; \}/.test(oikos) && /function receiptDataUrl\(src, maxDim, quality\) \{ return receiptCanvas\(src, maxDim\)\.toDataURL\('image\/jpeg', quality\); \}/.test(oikos));
        yes('un recorte a medias no sobrevive a cerrar la ventana, quitar la boleta ni abrirla de nuevo, y recortando no se acerca ni se gira', /if \(id === 'modal-inc-doc'\) \{ paintIncDocSummary\(\); incDocCrop = null; paintIncDocCrop\(\); \}/.test(oikos) && /incDocInfo = null; incDocCrop = null; paintIncDocCrop\(\); paintIncDocSummary\(\);/.test(oikos)
            && /incDocZoomLevel = 1;\s*incDocCrop = null; paintIncDocCrop\(\);\s*openModal\('modal-inc-doc'\);/.test(oikos) && /if \(incDocCrop\) return;   \/\/ recortando/.test(oikos) && /if \(!src \|\| incDocCrop\) return;/.test(oikos));
        yes('Verificar comprobante: la referencia pasa por las revisiones del No. de documento, la fecha no pasa de hoy y sin los cuatro datos no confirma', /const refProblem = dup \? duplicateDocText\(dup\) : docNumProblem\(ref\);/.test(oikos) && /date > today \? 'La fecha no puede ser posterior a hoy\.'/.test(oikos) && /if \(st\.missing > 0 \|\| !receiptSrc\.inc\) \{ paintIncDocVerify\(\); return; \}/.test(verifySrc));
        yes('Verificar comprobante: al confirmar lleva monto y numero al Ingreso, la fecha solo si este usuario la ve (pagos_fecha), y el pago guarda banco y fecha del comprobante', /el\('inc-amount'\)\.value = incDocInfo\.amount\.toFixed\(2\);/.test(verifySrc) && /num\.value = st\.ref;/.test(verifySrc) && /const canDate = !!wrap && !!incDate && window\.getComputedStyle\(wrap\)\.display !== 'none';/.test(verifySrc) && /if \(canDate\) \{ incDate\.value = st\.date; checkIncomeDate\(\); \}/.test(verifySrc) && /tx\.bank = incDocInfo\.bank; tx\.docDate = incDocInfo\.date;/.test(oikos) && /if \(incDocInfo\) return;/.test(oikos));
    }
    // Verificar comprobante: solo los bancos dados de alta en Bancos (pedido del dueno el 2026-12-04)
    {
        const ownSrc = oikos.slice(oikos.indexOf('function incDocOwnBanks()'), oikos.indexOf('function openIncDocVerify()'));
        const finHtml = read('finanzas.html');
        const namesSrc = finHtml.slice(finHtml.indexOf('window.sisdelBankNames = null;'), finHtml.indexOf('window.sisdelPresupuesto = null;'));
        yes('Verificar comprobante: con cuentas registradas en Bancos solo salen esas (sin la lista general ni "Otro...") y una sola ya queda elegida; la lista general queda para el condominio sin cuentas', /if \(own\.length\) \{[\s\S]*?own\.length === 1 \? own\[0\] : ''[\s\S]*?own\.map\(v => opt\(v, picked\)\)\.join\(''\), other: false, registered: true \};\s*\}/.test(ownSrc) && !/optgroup/.test(ownSrc) && /INC_DOC_BANKS\.map\(v => opt\(v, selected\)\)[\s\S]*__otro[\s\S]*registered: false/.test(ownSrc) && /a\.active !== false && !a\.deleted/.test(ownSrc) && /el\('idv-bank-hint'\)\.classList\.toggle\('hidden', bank\.registered\);/.test(oikos) && /id="idv-bank-hint"/.test(oikos));
        yes('Verificar comprobante: quien registra pagos sin "Ver bancos" recibe solo el nombre del banco y el numero de cada cuenta (sin saldos ni movimientos)', /if \(sisdelBanks\(\)\) accounts = bankData\(\)\.accounts;/.test(ownSrc) && /window\.parent\.sisdelBankNames/.test(ownSrc) && /if \(!window\.sisdelBancos && SISDEL\.can\('finanzas\.pagos_registrar'\)\)/.test(namesSrc) && /return \{ id: d\.id, bankName: text\(x\.bankName\), accountNumber: text\(x\.accountNumber\), active: x\.active !== false, openedAt: text\(x\.openedAt\) \};/.test(namesSrc) && !/openingBalance|finanzas_bancos_movs/.test(namesSrc));
    }
    // El documento de la SAT (FEL con Digifact) desde un pago (pedido del dueno el 2026-12-04)
    {
        const finHtml = read('finanzas.html');
        const bridge = read('finanzas-fel.js');
        const felSrc = oikos.slice(oikos.indexOf('var felState = null;'), oikos.indexOf('function felPaintDone(body)'));
        const pdfVersion = (html) => (/<script src="factura-pdf\.js\?v=([0-9a-z]+)"><\/script>/.exec(html) || [])[1];
        yes('Documento de la SAT desde el pago: finanzas.html arranca el puente con "Ver facturas y recibos" (o el Master), emitir solo con "Emitir" (canIssue), y carga el mismo PDF que Facturar',
            /window\.sisdelFel = null;\s*if \(\(session\.role === 'master' \|\| SISDEL\.can\('facturas\.ver'\)\) && typeof SisdelFinanzasFel !== 'undefined'\)/.test(finHtml)
            && /canIssue: session\.role === 'master' \|\| SISDEL\.can\('facturas\.emitir'\)/.test(finHtml) && /const canIssue = opts\.canIssue !== false;/.test(bridge) && /canIssue: \(\) => canIssue,/.test(bridge)
            && !!pdfVersion(finHtml) && pdfVersion(finHtml) === pdfVersion(read('facturar.html')) && /<script src="finanzas-fel\.js\?v=/.test(finHtml));
        yes('Documento de la SAT desde el pago: el puente no trae credenciales ni arma el documento; certifica el servidor (felIssue) y el Master dice de que condominio',
            /issue: \(input\) => call\('felIssue', input\)/.test(bridge) && /lookupNit: \(nit\) => call\('felLookupNit', \{ nit \}\)/.test(bridge) && /isMaster \? \{ condominioId: condoId \} : \{\}/.test(bridge)
            && !/password|username|token/i.test(bridge) && !/\.(set|update|add|delete)\(/.test(bridge.replace(/listeners\.(add|delete)\(/g, '')) && (() => { try { new Function(bridge); return true; } catch (e) { return false; } })());
        // Reimprimir el ultimo recibo SAT (pedido del usuario el 2026-12-09)
        yes('Reimprimir el ultimo recibo SAT: la ventana del comprobante trae Imprimir, PDF y WhatsApp del recibo certificado (voucherFelAction) y, al reimprimir sin recibo, el ultimo del residente',
            ['btn-voucher-fel-print', 'btn-voucher-fel-pdf', 'btn-voucher-fel-wa', 'voucher-fel-actions', 'voucher-fel-last', 'voucher-fel-msg'].every((id) => oikos.includes(`id="${id}"`))
            && ['print', 'download', 'whatsapp'].every((a) => oikos.includes(`onclick="voucherFelAction('${a}')"`))
            && /voucherReprint = reprint;/.test(oikos) && /async function felLastDocOf\(residentId\)/.test(oikos) && /const ok = \(docs \|\| \[\]\)\.filter\(d => d && d\.status === 'certified'\);/.test(oikos)
            && /function felTxOfDoc\(docId, residentId\)/.test(oikos) && /async function felRunDocAction\(doc, resident, act, say, base64\)/.test(oikos)
            && /try \{ await felRunDocAction\(doc, st\.resident, act, felDoneMessage, st\.pdfBase64\); \}/.test(oikos)
            && /docType: d\.docType \|\| '', number: d\.number \|\| ''/.test(bridge) && /finanzas-fel\.js\?v=\d{8}[a-z]/.test(finHtml));
        // Anular el documento ante la SAT sin ir a Facturar (2026-12-11, tras una consulta de La Perla: anularon un pago y su recibo
        // siguio vigente ante la SAT; "no encuentro la opcion de facturar")
        const annulSrc = oikos.slice(oikos.indexOf('async function annulConfirm()'), oikos.indexOf('function nextResidentRef()'));
        yes('Anular el recibo SAT desde el pago: el puente anula con el servidor (felCancel) y solo con "Anular facturas y recibos" (canCancel), que finanzas.html le pasa',
            /const canCancel = opts\.canCancel === true;/.test(bridge) && /canCancel: \(\) => canCancel,/.test(bridge) && /cancel: \(id, reason\) => call\('felCancel', \{ id: String\(id\), reason: String\(reason \|\| ''\) \}\)/.test(bridge)
            && /canCancel: session\.role === 'master' \|\| SISDEL\.can\('facturas\.anular'\)/.test(finHtml)
            && /function felCanCancel\(\) \{ const api = felApi\(\); return !!\(api && typeof api\.canCancel === 'function' && api\.canCancel\(\) && typeof api\.cancel === 'function'\); \}/.test(oikos)
            && /if \(!api \|\| !doc \|\| !felCanCancel\(\)\) return \{ ok: false, message: felNoCancelText\(\) \};/.test(oikos));
        yes('Anular el recibo SAT desde el pago: al anular un pago con documento vigente se ofrece anularlo en el mismo paso (marcado, solo a quien puede) y a los demas se les avisa que sigue vigente',
            ['annul-fel', 'annul-fel-text', 'annul-fel-opt', 'annul-fel-check', 'annul-fel-label', 'annul-fel-hint', 'annul-fel-msg'].every((id) => oikos.includes(`id="${id}"`))
            && /annulFelLoad\(tx\);/.test(oikos) && /if \(!felReadable\(\) \|\| !felCash\(tx\)\) return;\s*const mine = annulFel = \{ txId: String\(tx\.id\), pending: true, found: null, can: felCanCancel\(\), failed: false \};/.test(oikos)
            && /return !!\(st && !st\.pending && st\.can && felCertified\(st\.found\) && document\.getElementById\('annul-fel-check'\)\.checked\);/.test(oikos)
            && /Su usuario no puede anularlo ante la SAT: si anula el pago, el documento SIGUE VIGENTE/.test(oikos));
        yes('Anular el recibo SAT desde el pago: primero la SAT y despues el pago; si la SAT no anula, el pago tampoco, y la ventana no se cierra a medias',
            annulSrc.indexOf('await felCancelDoc(fel.found.doc, reason)') > 0 && annulSrc.indexOf('await felCancelDoc(fel.found.doc, reason)') < annulSrc.indexOf('deleteTransaction(id, { reason, quiet: true })')
            && /if \(!result\.ok\) \{\s*annulFelMessage\('El documento NO se anuló ante la SAT, así que el pago tampoco se anuló\. ' \+ result\.message \+ ' Intente de nuevo o quite la marca para anular solo el pago\.'\);\s*return;\s*\}/.test(annulSrc)
            && /if \(annulBusy \|\| annulFelPending\(\)\) return;/.test(annulSrc) && /if \(id === 'modal-annul' && annulBusy\) return;/.test(oikos)
            && /if \(id === 'modal-fel-cancel'\) \{ if \(felCancelState && felCancelState\.busy\) return; felCancelState = null; \}/.test(oikos));
        yes('Anular el recibo SAT desde el pago: el aviso rojo de un pago anulado trae el boton "Anular recibo SAT" (ya no manda a Facturar) y su ventana pide el motivo',
            /id="tx-fel-cancel" onclick="openFelCancel\('\$\{id\}'\)"/.test(oikos) && !/anúlelo en Facturar/.test(oikos) && /\(can \? 'anúlelo aquí\.' : 'lo anula quien tenga «Anular facturas y recibos»\.'\)/.test(oikos)
            && ['modal-fel-cancel', 'fel-cancel-doc', 'fel-cancel-reason', 'fel-cancel-msg', 'fel-cancel-confirm'].every((id) => oikos.includes(`id="${id}"`)) && /onclick="felCancelConfirm\(\)"/.test(oikos)
            && /if \(!felCanCancel\(\)\) \{ showToast\(felNoCancelText\(\), 6000\); return; \}/.test(oikos) && /if \(reason\.length < 5\) \{ felCancelInput\(true\);/.test(oikos)
            && /canceledDoc: gone/.test(oikos) && /': también está anulado ante la SAT\.'/.test(oikos));
        yes('Acceso a Facturar desde Finanzas: el boton de la barra solo con "Ver facturas y recibos" y la conexion a Digifact, y sale esperando a que se guarde todo',
            /<button class="btn btn-ghost btn-sm" id="btnFacturar" style="display:none;"/.test(finHtml)
            && /if \(window\.sisdelFel && SISDEL\.otherPanels\('finanzas\.html'\)\.some\(\(p\) => p\.page === 'facturar\.html'\)\)/.test(finHtml)
            && /btnFacturar\.style\.display = config && config\.configured \? '' : 'none';/.test(finHtml)
            && /btnFacturar\.addEventListener\('click', \(\) => leave\(\(\) => \{ window\.location\.href = 'facturar\.html'; \}\)\);/.test(finHtml));
        yes('Reimprimir el ultimo recibo SAT: ver y reimprimir solo piden el puente (Ver facturas); sin "Emitir" no se ofrece emitir y la ventana no muestra el formulario',
            /function felReadable\(\) \{ const api = felApi\(\); return !!\(api && typeof SisdelRecibo !== 'undefined' && api\.state && api\.state\.config && api\.state\.config\.configured\); \}/.test(oikos) && /const show = felReadable\(\) && felEligible\(tx\);/.test(oikos)
            && /emitBtn\.classList\.toggle\('hidden', !felUsable\(\)\);/.test(oikos) && /if \(!felReadable\(\) \|\| !felCash\(tx\)\) return;/.test(oikos)
            && /if \(!felUsable\(\)\) \{ st\.view = 'error'; st\.message = 'Este pago todavía no tiene recibo SAT\.' \+ felNoEmitText\(\);/.test(oikos) && /Su usuario no puede emitirlo: lo emite quien tenga «Emitir facturas y recibos»/.test(oikos)
            && /todavía no tiene recibos SAT anteriores\./.test(oikos) && !/if \(!felUsable\(\)\) box\.classList\.add\('hidden'\)/.test(oikos));
        yes('Documento de la SAT desde el pago: Recibo por defecto, desde Q2,500 pide el NIT, el total es el del pago, un pago = un documento y nada se emite sin pulsar Emitir y aceptar',
            /st\.docType = types\.indexOf\('RECI'\) >= 0 \? 'RECI' : types\[0\];/.test(felSrc)
            && /if \(st\.buyer\.kind === 'CF' && \(parseFloat\(st\.tx\.amount\) \|\| 0\) >= SisdelRecibo\.CF_LIMIT\) st\.buyer\.kind = 'NIT';/.test(felSrc)
            && /tiene que ser el del pago/.test(felSrc) && /requestId: SisdelRecibo\.requestId\(st\.txId, st\.found \? st\.found\.attempt : 1\)/.test(felSrc)
            && /if \(!confirm\(ask\)\) return;\s*const input = \{/.test(felSrc) && (oikos.match(/felSubmit\(/g) || []).length === 2 && /onclick="felSubmit\(\)"/.test(felSrc)
            && /function felUsable\(\) \{ const api = felApi\(\); return !!\(api && typeof SisdelRecibo !== 'undefined' && api\.usable\(\) && \(typeof api\.canIssue !== 'function' \|\| api\.canIssue\(\)\)\); \}/.test(felSrc)
            && /<div id="modal-fel"/.test(oikos) && /<script src="\.\/sisdel-recibo\.js\?v=/.test(oikos));
        // La vista previa como una hoja (pedido del usuario el 2026-12-04: "debe parecerse mas a una factura ya realizada")
        yes('Documento de la SAT: la vista previa es una hoja blanca (tambien en oscuro) en una ventana ancha, y lo demas de la ventana sigue angosto',
            /#fel-sheet \{ background: #fff; color: #1a1a1a; color-scheme: light;/.test(oikos) && /#fel-sheet \.fel-in, \.dark #fel-sheet \.fel-in \{[^}]*background-color: transparent !important;/.test(oikos)
            && /<div id="fel-sheet">/.test(felSrc) && /<div id="fel-card" class="[^"]*\bmax-w-xl\b/.test(oikos)
            && /card\.classList\.toggle\('max-w-4xl', st\.view === 'form'\); card\.classList\.toggle\('max-w-xl', st\.view !== 'form'\);/.test(felSrc));
        yes('Documento de la SAT: el emisor, las frases y el total en letras de la hoja salen del mismo modelo del PDF, y el logo del puente (solo una imagen PNG)',
            /lib\.model\(\{ docType: st\.docType, env: cfg\.env, buyer: \{\}, items: \[\], total: 0 \}, cfg\)/.test(felSrc) && /lib \? lib\.amountInWords\(check\.total\) : ''/.test(felSrc)
            && /logo: loadLogo,/.test(bridge) && /\/\^data:image\\\/png;base64,\[A-Za-z0-9\+\/=\]\+\$\/\.test\(String\(image\.data \|\| ''\)\)/.test(felSrc)
            && /<textarea id="fel-notes" rows="1" maxlength="500"/.test(felSrc) && /id="fel-words"/.test(felSrc) && /id="fel-tax-rows"/.test(felSrc));
        // Los NIT o DPI usados antes y el aviso de que se esta buscando (pedidos del usuario el 2026-12-04)
        yes('Documento de la SAT: bajo el receptor se ofrecen los NIT o DPI con que ya se le emitio al residente (de sus documentos, sin escribir nada), escapados, y no se eligen solos',
            /async function docsOf\(residentId\)/.test(bridge) && /collection\('facturas'\)\.where\('residentId', '==', String\(residentId\)\)\.limit\(300\)\.get\(\)/.test(bridge) && /\n            docsOf,\n/.test(bridge)
            && /st\.recent = SisdelRecibo\.recentBuyers\(docs, \{ max: 3 \}\);/.test(felSrc) && /<div class="hidden[^"]*" id="fel-recent"><\/div>/.test(felSrc)
            && /onclick="felUseRecent\(\$\{i\}\)"/.test(felSrc) && /<b>\$\{bankEsc\(label\)\}<\/b>/.test(felSrc) && /<span class="fel-recent-name">\$\{bankEsc\(r\.name\)\}<\/span>/.test(felSrc)
            && /function felUseRecent\(index\) \{/.test(felSrc) && (felSrc.match(/felUseRecent\(/g) || []).length === 2 && /recentBuyers, validNit/.test(read('finanzas/sisdel-recibo.js')));
        yes('Documento de la SAT: mientras se busca el NIT en la SAT el boton gira y dice Buscando, la casilla del nombre late y se avisa; al terminar todo vuelve',
            /function felPaintLooking\(\) \{/.test(felSrc) && /const on = !!st\.looking && st\.buyer\.kind === 'NIT';/.test(felSrc) && /fa-circle-notch fa-spin mr-1"><\/i>Buscando/.test(felSrc)
            && /name\.classList\.toggle\('fel-looking', on\);/.test(felSrc) && /Buscando en la SAT\.\.\./.test(felSrc) && /const mine = \{\};\s*st\.looking = mine;\s*felPaintLooking\(\);\s*felPaintTotals\(\);/.test(felSrc) && /const buyerText = st\.looking && st\.buyer\.kind === 'NIT' \? '' : check\.buyerProblem;/.test(felSrc)
            && /if \(st\.looking === mine\) \{\s*st\.looking = null;/.test(felSrc) && /#fel-sheet \.fel-in\.fel-looking, \.dark #fel-sheet \.fel-in\.fel-looking \{[^}]*animation: fel-shimmer/.test(oikos)
            && /@keyframes fel-shimmer/.test(oikos) && /prefers-reduced-motion: reduce\) \{ #fel-sheet \.fel-in\.fel-looking, \.dark #fel-sheet \.fel-in\.fel-looking \{ animation: none;/.test(oikos));
        yes('Documento de la SAT: un rechazo conocido de la SAT se dice en claro y el texto original queda en el detalle tecnico (nunca como HTML)',
            /function felRejection\(raw\) \{/.test(oikos) && /FEL_INFO_NIT\|FELINFOFISCALNIT\|MINIRTU\|FEL_RCP30\[123\]/.test(oikos) && /const said = st\.message \? felRejection\(st\.message\) :/.test(felSrc)
            && /<details class="hidden[^"]*" id="fel-warn-detail">/.test(felSrc) && /rawText\.textContent = /.test(felSrc) && /felRejection\(doc\.error\)\.text/.test(felSrc));
    }
    // El Estado de cuenta siempre en el tema claro (pedido del usuario el 2026-12-04)
    yes('Estado de cuenta, ventana del movimiento e Ingreso en el tema claro: el modo oscuro de Tailwind no entra en una ventana .oikos-claro (sin sumar especificidad) y las tres ventanas la llevan; sus campos tambien claros', /darkMode: \['variant', '&:is\(\.dark \*\):where\(:not\(\.oikos-claro, \.oikos-claro \*\)\)'\]/.test(oikos) && /<div id="modal-estado-cuenta" class="oikos-claro /.test(oikos) && /\.dark #modal-estado-cuenta select, \.dark #modal-estado-cuenta textarea \{ background-color: #ffffff !important;/.test(oikos) && (oikos.match(/class="[^"]*\boikos-claro\b/g) || []).length === 3 && /<div id="modal-tx-detail" class="oikos-claro /.test(oikos));
    // Pedido del usuario el 2026-12-16: el Ingreso tambien en el tema claro, con sus campos claros aunque OIKOS este en oscuro
    yes('el Ingreso va siempre en el tema claro (como el Estado de cuenta), con sus campos, listas y textos claros',
        /<div id="modal-income" class="oikos-claro fixed inset-0 /.test(oikos)
        && /\.dark #modal-income select, \.dark #modal-income textarea \{ background-color: #ffffff !important; border-color: #e2e8f0 !important; color: #0f172a; \}/.test(oikos)
        && /\.dark #modal-income select option \{ background-color: #ffffff; color: #0f172a; \}/.test(oikos) && /\.dark #modal-income\.oikos-claro > div \{ color: #0f172a; color-scheme: light; \}/.test(oikos));
    yes('en el chat Enter envia (tambien el del teclado numerico), Mayus+Enter no, ni al componer una letra; la caja se vacia al enviar y vuelve si falla', /event\.key === 'Enter'/.test(chatKeySrc) && /NumpadEnter/.test(chatKeySrc) && /event\.keyCode === 13/.test(chatKeySrc) && /event\.shiftKey \|\| event\.isComposing \|\| event\.keyCode === 229/.test(chatKeySrc) && /input\.value = '';\s*if \(file\) \{ window\.__chatFile = null; paintChatFile\(\); \}\s*const restore/.test(chatKeySrc) && /Se está enviando el mensaje anterior/.test(chatKeySrc) && /onkeydown="chatInputKey\(event\)"/.test(oikos));
    // Adjuntar una imagen o un archivo al chat (pedido del usuario el 2026-12-03)
    {
        const chatJs = read('finanzas-chats.js');
        const sendSrc = oikos.slice(oikos.indexOf('function sendChatFromInput()'), oikos.indexOf('function chatSendFromMine()'));
        yes('chat: el clip, el archivo escondido (imagenes, PDF, Word, Excel, PowerPoint y texto), la vista del archivo elegido y pegar o arrastrar', /id="chat-attach"[^>]*title="Adjuntar una imagen o un archivo/.test(oikos) && /onclick="chatPickFile\(\)" id="chat-attach"/.test(oikos) && /accept="image\/\*,\.pdf,\.doc,\.docx,\.xls,\.xlsx,\.ppt,\.pptx,\.txt" onchange="chatFileChosen\(this\)"/.test(oikos) && /id="chat-file-preview"/.test(oikos) && /onpaste="chatPaste\(event\)"/.test(oikos) && /ondrop="chatDrop\(event\)"/.test(oikos));
        yes('chat: un archivo no sale fuera de las 24 horas del WhatsApp oficial (ni con plantilla) y con archivo el texto es de hasta 1024 letras', /if \(file\) \{\s*const why = chatAttachBlocked\(\);\s*if \(why\) \{ alert\(why\); return; \}\s*if \(text\.length > 1024\)/.test(sendSrc) && /if \(!w\.allowed \|\| w\.template\) return 'Con el WhatsApp oficial solo se pueden mandar imágenes y archivos/.test(oikos));
        yes('chat: la imagen se achica (JPEG de hasta 1600 px y menos de 900 KB) y una JPG o PNG chica va tal cual; un archivo hasta 5 MB', /function chatImageReady\(f\)/.test(oikos) && /\[1600, 1280, 1024, 800\]\.some\(function \(side\)/.test(oikos) && /side \/ Math\.max/.test(oikos) && /const LIMIT = 900 \* 1024;/.test(oikos) && /f\.size > 5 \* 1024 \* 1024/.test(oikos));
        yes('chat: las imagenes (tambien las que manda el vecino por el WhatsApp oficial) se piden al servidor y lo demas se abre con un clic; todo escapado', /function chatMediaHtml\(m\)/.test(oikos) && /api\.loadMedia\(chatId, id\)/.test(oikos) && /else if \(chatHasFile\(m\)\) media = chatMediaHtml\(m\);/.test(oikos) && /data-msg="' \+ chatEsc\(id\) \+ '"/.test(oikos) && /chatLoadImages\(\);/.test(oikos));
        yes('chat: un archivo elegido no pasa a otro chat ni a otro vecino', /if \(String\(id \|\| ''\) !== String\(chatCurrentId \|\| ''\)\) window\.__chatFile = null;/.test(oikos) && /String\(chatNewResident\.id\) !== String\(r\.id\)\) window\.__chatFile = null;/.test(oikos));
        yes('finanzas-chats.js manda el archivo y pide el de un mensaje (loadChatMedia), con su version nueva en finanzas.html', /call\('loadChatMedia', \{ chatId: String\(chatId\), messageId: String\(messageId\) \}\)/.test(chatJs) && /file: \{ name: String\(file\.name \|\| ''\), mime: String\(file\.mime \|\| ''\), data: String\(file\.data \|\| ''\) \}/.test(chatJs) && /finanzas-chats\.js\?v=\d{8}[a-z]/.test(read('finanzas.html')));
        yes('el bloqueo de pantalla pide el chat de WhatsApp para adjuntar y abrir archivos', /chatPickFile\|chatClearFile\|chatOpenMedia[|)]/.test(read('finanzas-bloqueo.js')));
    }
    // El chat es del numero oficial (2026-11-27): a cualquier vecino, fuera de las 24 horas con el aviso aprobado (aviso_general)
    const chatCore = read('functions/src/whatsapp-chat-core.js');
    yes('con el WhatsApp oficial el chat sale por ese numero y, fuera de las 24 horas o sin que el residente le haya escrito, con el aviso aprobado', /const official = whatsapp\.defaultChannel\(config\) === 'meta'/.test(chatCore) && /const open = \(chatData && chatData\.channel\) === 'meta'/.test(chatCore) && /whatsapp\.chatTemplate\(config, \{ nombre, condominio:/.test(chatCore) && /template: template\.tpl\.name, aviso: body/.test(chatCore) && /function chatTemplate\(config, vars\)/.test(read('functions/src/whatsapp-chat.js')) && /meta\.sendTemplate\(config, phone, template\.tpl, template\.params\)/.test(read('functions/src/whatsapp-chat.js')));
    yes('la pantalla del chat lo dice y no apaga el envio fuera de las 24 horas con el oficial', /function chatOfficial\(\)/.test(oikos) && /template: true, text: 'WhatsApp oficial · el vecino no le ha escrito en 24 horas/.test(oikos) && /chatCheckOfficial\(\);/.test(oikos) && /chatNewResident \? chatWindowOf\(null\)/.test(oikos));
    yes('el chat tiene la pestaña Vecinos con todos los residentes y el buscador tambien encuentra vecinos sin chat para escribirles', /id="chat-filter-vecinos"/.test(oikos) && /function chatResidentRows\(text, limit\)/.test(oikos) && /chatFilter === 'vecinos'/.test(oikos) && /Otros vecinos · escribirles/.test(oikos) && /c \? 'openChat\(this\.dataset\.id\)' : 'startChatWith\(this\.dataset\.id\)'/.test(oikos) && /placeholder="Buscar vecino, lote, teléfono o palabra\.\.\."/.test(oikos));
    // Busqueda en los mensajes (pedido del usuario el 2026-12-03): palabra o frase en cualquier mensaje enviado o recibido
    yes('el buscador de los chats tambien busca en los mensajes: espera a que se termine de escribir y muestra Chats y Mensajes por aparte',
        /oninput="chatSearchChanged\(\)"/.test(oikos) && /function chatMessageResults\(text, scope\)/.test(oikos) && /api\.searchMessages\(entries, text, SisdelBusqueda\)/.test(oikos)
        && /Chats · ' \+ chats\.length/.test(oikos) && /Mensajes · ' \+ found\.results\.length/.test(oikos) && /chatMsgLimit \+= 60/.test(oikos));
    yes('la primera busqueda lee los mensajes de todos los chats y despues solo los que cambiaron (sin escribir nada), de a 8 chats a la vez',
        /function loadMessageIndex\(onProgress\)/.test(read('finanzas-chats.js')) && /const INDEX_WORKERS = 8;/.test(read('finanzas-chats.js'))
        && /e\.version !== versionOf\(c\)/.test(read('finanzas-chats.js')) && /if \(r && r\.changed && currentView === 'chats'\) renderChatList\(\);/.test(oikos));
    yes('tocar un resultado abre el chat en ESE mensaje, centrado y resaltado (con lo buscado marcado), una sola vez',
        /onclick="openChatAt\(this\.dataset\.chat, this\.dataset\.msg\)"/.test(oikos) && /chatJump = chatJumpNext && chatJumpNext\.chatId === chatCurrentId \? chatJumpNext : null;/.test(oikos)
        && /'<div data-msg-id="' \+ chatEsc\(m\.id\) \+ '"/.test(oikos) && /target && chatJump\.q \? SisdelBusqueda\.highlight\(shown, chatJump\.q\) : chatEsc\(shown\)/.test(oikos) && /chatJump\.done = true;/.test(oikos)
        && /\|openChatAt\|chatMoreResults\|/.test(read('finanzas-bloqueo.js')));
    yes('el chat muestra lo escrito como un mensaje normal (la plantilla en una linea chica), sin nombres repetidos, y No leidos con su numero y activo al entrar', /const shown = mine && m\.template && m\.aviso \? m\.aviso : m\.body/.test(oikos) && /Mensaje oficial \(plantilla de Meta\)/.test(oikos) && /all\.indexOf\(n\) === i/.test(oikos) && /function paintChatFilters\(\)/.test(oikos) && /'No leídos \(' \+/.test(oikos) && /chatUnreadAuto = true; chatFilter = 'unread'/.test(oikos));
    yes('el chat usa la plantilla corta mensaje_chat con la general de respaldo, y los avisos de Recordatorios por Meta quedan en el chat del vecino', /fallback: general/.test(read('functions/src/whatsapp-chat.js')) && /name: 'mensaje_chat'/.test(read('functions/src/rondas/meta-estado.js')) && /async function recordOutgoing\(/.test(read('functions/src/whatsapp-chat-core.js')) && (read('functions/src/recordatorios-core.js').match(/await toChat\(/g) || []).length === 2 && /opts\.ids\.push/.test(read('functions/src/rondas/whatsapp.js')) && /if \(args\.chat\)/.test(read('scripts/set-whatsapp-plantillas.mjs')));
    yes('el bloqueo de pantalla pide el privilegio de mensajes para continuar', /controlRemCampaign\|continueRemCampaign\|/.test(read('finanzas-bloqueo.js')));
    yes('el servidor no sigue con Meta un envio del numero anterior (mandaria texto libre por UltraMsg)', /templatesOn\(whatsapp, config\) && camp\.channel !== 'meta'\) throw fail\('failed-precondition', OLD_CHANNEL\)/.test(read('functions/src/recordatorios-core.js')) && /if \(claimed\.channel !== 'meta'\)/.test(read('functions/src/recordatorios-core.js')));
    yes('un envio en pausa tambien bloquea el boton de enviar a todos', /remCampaign\.status === 'running' \|\| remCampaign\.status === 'paused'/.test(oikos));
    const core = read('functions/src/recordatorios-core.js');
    yes('el servidor pausa y revisa el estado antes de CADA mensaje (no cada 5)', /action === 'pause'/.test(core) && /where\('status', 'in', \['running', 'paused'\]\)/.test(core) && !/tick\+\+ % 5/.test(core));
    yes('pausar, cancelar y continuar no tocan el turno (lockUntil) de la corrida que esta mandando', !/status: 'canceled', canceledAt: iso, lockUntil/.test(core) && !/status: 'running', lockUntil: 0, errorMessage/.test(core));
    // Control de la conexion de WhatsApp (2026-11-17): UltraMsg acepta los mensajes con la instancia desconectada y los deja en cola
    const waSrc = read('functions/src/rondas/whatsapp.js');
    yes('el servidor comprueba la conexion antes de crear un envio, de mandar a uno, de la prueba y de continuar, y cada pocos mensajes', (core.match(/requireConnected\(whatsapp/g) || []).length >= 4 && /sinceCheck >= CONN_CHECK_EVERY/.test(core) && /stoppedBy = 'conexion'/.test(core) && /whatsapp \? await requireConnected|if \(whatsapp\) await requireConnected|if \(whatsapp\) \{[\s\S]{0,400}await requireConnected\(whatsapp, config\)/.test(core));
    // Numero restringido por WhatsApp (2026-11-17): conectado, pero los mensajes no salen (sin palomita). Se frena todo menos la prueba
    const sendTestSrc = core.slice(core.indexOf('async function sendTest('), core.indexOf('async function connectionInfo('));
    yes('el servidor frena el envio a todos, a uno y continuar si WhatsApp no deja salir los mensajes, y la corrida se detiene', (core.match(/await requireConfirming\(whatsapp, config\)/g) || []).length >= 3 && /stoppedBy = 'restringido'/.test(core) && /startHealth\.confirming === false/.test(core) && sendTestSrc.length > 0 && !/requireConfirming/.test(sendTestSrc));
    yes('whatsapp.js expone si salen los mensajes (solo UltraMsg) y la pantalla recibe el aviso', /health: \(config\) => \(meta\.usesMeta\(config\) \? \{ confirming: null \} : estado\.health\(config\)\)/.test(waSrc) && /healthMessage: health\.confirming === false/.test(core));
    yes('OIKOS lo muestra en rojo, no deja Enviar a todos pero si la prueba, y lo vuelve a comprobar despues de la prueba', /id="rem-wa-restricted"/.test(oikos) && /btn\.disabled = !n \|\| running \|\| down \|\| restricted/.test(oikos) && /testBtn\.disabled = down;/.test(oikos) && /remConn\.confirming === false\) checkRemConnection\(\)/.test(oikos));
    yes('whatsapp.js expone la conexion y la cola de UltraMsg, y la funcion para la pantalla esta exportada y pide el privilegio', /connection: \(config\) => \(meta\.usesMeta\(config\) \? meta\.connection\(config\) : estado\.connection\(config\)\)/.test(waSrc) && /instance\/status/.test(read('functions/src/rondas/ultramsg-estado.js')) && /checkWhatsAppConnection/.test(funcs) && /wrap\('checkWhatsAppConnection', async \(request\) => \{\s*const \{ uid \} = await authorize\(request\)/.test(read('functions/src/recordatorios.js')));
    yes('el puente de finanzas.html trae el estado y OIKOS lo muestra, bloquea los botones y lo vuelve a comprobar antes de enviar', /status: callServer\('checkWhatsAppConnection'\)/.test(read('finanzas.html')) && /id="rem-wa-status"/.test(oikos) && /function checkRemConnection/.test(oikos) && (oikos.match(/await checkRemConnection\(\)/g) || []).length >= 2 && /const down = !!\(remConn && remConn\.connected === false\)/.test(oikos) && /checkRemConnection\|/.test(bloqueo));
    // Que llego de verdad (2026-11-17): "enviado" solo era "UltraMsg lo acepto"
    const recSrc = read('functions/src/recordatorios.js');
    yes('el servidor mira lo que UltraMsg dice de un envio suelto y de la prueba (no basta con que lo acepte)', /await verifyDelivery\(/.test(core) && (core.match(/verifyDelivery\(\{/g) || []).length >= 2 && /delivery: delivery \? delivery\.state : null/.test(core));
    yes('comprobar entregas y reenviar solo a los que no recibieron: funciones exportadas, con el privilegio y limites, y el puente', ['reconcileReminderCampaign', 'resendReminderCampaign'].every((f) => new RegExp(`\\b${f}\\b`).test(funcs) && new RegExp(`wrap\\('${f}', async \\(request\\) => \\{\\s*const \\{[^}]*\\} = await authorize\\(request\\)`).test(recSrc)) && /RECONCILE_LIMIT/.test(recSrc) && /reconcile: callServer\('reconcileReminderCampaign'\)/.test(read('finanzas.html')) && /resend: callServer\('resendReminderCampaign'\)/.test(read('finanzas.html')));
    yes('reenviar solo toma a los rechazados, sin rastro o sin enviar (nunca a los entregados) y con el texto que ya tenian', /x\.delivery === 'rechazado' \|\| x\.delivery === 'desconocido' \|\| x\.delivery === 'sin_enviar'/.test(core) && /Primero pulse "Comprobar entregas"/.test(core) && /resendOf/.test(core));
    yes('un mismo texto al mismo telefono se manda una sola vez', /mismo mensaje al mismo teléfono/.test(core) && /seenMessages/.test(core));
    yes('OIKOS ya no da por enviado lo que solo UltraMsg acepto: cuenta lo que paso de verdad y tiene Comprobar entregas y Reenviar', /function remOutcome/.test(oikos) && !/if \(result\.sent\) showToast\(`Mensaje enviado a/.test(oikos) && /function reconcileRemCampaign/.test(oikos) && /function resendRemCampaign/.test(oikos) && /id="rem-bulk-delivery"/.test(oikos) && /reconcileRemCampaign\|resendRemCampaign/.test(bloqueo));
    // Quienes recibieron el ultimo mensaje (2026-11-17): listado con boton en Recordatorios
    const wa = read('finanzas.html');
    yes('el listado de quienes recibieron: boton, panel, grupos por lo que WhatsApp confirmo y buscador', /id="rem-rec-btn"/.test(oikos) && /id="rem-recipients"/.test(oikos) && /function remRecGroup/.test(oikos) && /it\.delivery === 'entregado' \|\| it\.delivery === 'enviado'\) return 'recibieron'/.test(oikos) && /SisdelBusqueda\.filter\(rows, query/.test(oikos) && /showRemRecipients\|hideRemRecipients\|setRemRecTab\|renderRemRecipients/.test(bloqueo));
    yes('el puente lee a los destinatarios del envio (sin el texto ni telefonos completos) con el privilegio de recordatorios', /recipients: async \(\{ campaignId \}\) =>/.test(wa) && /collection\('recordatorios_envios'\)\s*\.doc\(String\(campaignId\)\)\.collection\('destinatarios'\)\.get\(\)/.test(wa) && !/text: x\.text|params: x\.params/.test(wa.slice(wa.indexOf('recipients: async'), wa.indexOf('watch: (callback)'))) && /match \/recordatorios_envios\/\{campId\}[\s\S]{0,200}pFinanzasResidentesContactar\(condoId\)/.test(rules));
    // A quienes se envia: por fase y por tipo de propietario (2026-11-17)
    yes('A quienes se envia esta todo en UNA barra de opciones (todos, morosos, pendientes, por fase, solo casas, solo lotes y por seleccion), sin selectores aparte; con casa = el lote paga agua', ['tab-rem-all', 'tab-rem-mora', 'tab-rem-todos', 'tab-rem-fase', 'tab-rem-casas', 'tab-rem-lotes', 'tab-rem-seleccion'].every((id) => oikos.includes(`id="${id}"`)) && !/id="rem-fase"|id="rem-tipo"/.test(oikos) && /id="rem-fase-bar"/.test(oikos) && /<select id="rem-fase-select" onchange="setRemFase\(this\.value\)"/.test(oikos) && /function remScopes/.test(oikos) && /function remPassFilters/.test(oikos) && /SisdelCuotas\.waterUnits\(r\) > 0/.test(oikos) && /function remScopeWho/.test(oikos) && /function remSendLabel/.test(oikos) && /residentes de la fase \$\{remFaseSel\}/.test(oikos) && /setRemFase/.test(bloqueo));
    yes('las casillas y la barra de marcar solo salen en Por seleccion', /const pick = currentRemFilter === 'seleccion' && \(garitaBridge\(\) \|\| \(remBridge\(\) && hasPhone\)\)/.test(oikos) && /id="rem-pick-bar" class="hidden /.test(oikos) && /pickBar\.classList\.toggle\('hidden', !sel\)/.test(oikos));
    yes('el cliente no controla la espera de la verificacion (solo el servidor)', !/data\.verify/.test(core) && /verify = \{\}/.test(core));
    yes('el token de UltraMsg nunca se anota ni se devuelve: solo va dentro de la direccion de la consulta', !/logger\.[a-z]+\([^)]*ultramsgToken/.test(waSrc + read('functions/src/rondas/ultramsg-estado.js')) && !/ultramsgToken/.test(read('functions/src/rondas/ultramsg-estado.js').replace(/new URLSearchParams\(\{[^}]*token: config\.ultramsgToken[^}]*\}\)/g, '').replace(/!config\.ultramsgToken/g, '')));
    yes('la seleccion no manda telefonos al servidor (solo residentId, text y los datos de la plantilla)', /const items = list\.map\(remItemFor\)/.test(oikos) && /function remItemFor\(r\) \{\s*return \{ residentId: String\(r\.id\), text: reminderText\(reminderTemplateFor\(r\), r\), \.\.\.\(remMetaMode\(\) \? \{ vars: remMetaVars\(r\) \} : \{\}\) \};/.test(oikos) && !/contact|phone/.test((/function remItemFor[\s\S]*?\n        \}/.exec(oikos) || [''])[0]));
    // WhatsApp oficial de Meta con plantillas (2026-11-17): el numero de UltraMsg fue bloqueado por WhatsApp (temporary_block)
    const metaSrc = read('functions/src/rondas/meta-estado.js');
    const setScript = read('scripts/set-whatsapp-plantillas.mjs');
    yes('Meta: manda SOLO por Meta con channel meta (sin caer a UltraMsg) y con plantilla si se pide; el token nunca se anota', /if \(meta\.usesMeta\(config\) && opts\.template\) return \(await sendMetaOfficial/.test(waSrc) && /sendTemplate\(config, to, opts\.template/.test(waSrc) && !/logger\.[a-z]+\([^)]*metaToken/.test(waSrc + metaSrc) && /Authorization: `Bearer \$\{config\.metaToken\}`/.test(metaSrc));
    // Desde el 2026-11-25 las alertas de panico tienen su propio interruptor (panicChannel, panico-meta.js): el canal de los
    // recordatorios (channel) no las mueve; con panicChannel salen con SU plantilla (scripts/test-panico-meta.mjs)
    yes('Meta: las alertas de panico NO pasan al canal de los recordatorios: van por sendPanic, con su propio interruptor (panicChannel)', /whatsapp\.sendPanic\(config, r\.telefono, r\.mensaje, \{ tipo: r\.tipo/.test(read('functions/src/rondas/index.js')) && /meta\.usesMeta\(config\) && opts\.template/.test(waSrc) && /config\.panicChannel === 'meta'/.test(read('functions/src/rondas/panico-meta.js')));
    yes('Meta: el servidor exige la plantilla en el envio, a un residente y la prueba, y la corrida se detiene si falta', (core.match(/templateOrFail\(whatsapp, config/g) || []).length >= 3 && /stoppedBy: 'plantilla'/.test(core) && /paramsOf\(whatsapp, tpl/.test(core) && /renderTemplate\(tpl, params\)/.test(core));
    // Mensajes varios con la plantilla aviso_general (2026-11-25): el aviso que se escribe en OIKOS va en su hueco {{3}}
    {
        const ox = read('finanzas/index.html');
        yes('Meta: aviso_general: con el WhatsApp oficial sale la casilla del aviso y el aviso viaja en vars.aviso (envio a todos, a uno y la prueba)', ox.includes('id="rem-meta-aviso"') && /function remMetaVars\(r, aviso\)/.test(ox) && /vars: remMetaVars\(r\) \} : \{\}\) \};/.test(ox) && /vars: remMetaVars\(r, opts && opts\.aviso != null \? opts\.aviso : null\)/.test(ox) && /mode: currentRemMode, \.\.\.\(remMetaMode\(\) \? \{ vars: remMetaVars\(r\) \}/.test(ox) && !/vars: reminderVars\(r\)/.test(ox));
        yes('Meta: aviso_general: sin escribir el aviso el texto lleva [Escriba aquí el aviso] y no se envia (lleva a la casilla del aviso)', /remTemplateWithAviso\(tpl, remMetaAvisoRaw\(\)\)/.test(ox) && /split\('\{aviso\}'\)\.join\(aviso \|\| SISDEL_REMINDER_PLACEHOLDER\)/.test(ox) && /function remAvisoMissing\(\)/.test(ox) && !/document\.getElementById\('rem-msg-general'\)\.focus\(\);\n\s+return alert/.test(ox));
        yes('Meta: Contactar al residente: con el WhatsApp oficial solo se cambia el aviso (el principio y el final los fija la plantilla) y se manda como aviso', /function contactAvisoOf\(text\)/.test(ox) && /Con el WhatsApp oficial solo se cambia el aviso/.test(ox) && /noConfirm: true, \.\.\.\(aviso \? \{ aviso \} : \{\}\)/.test(ox));
        yes('Meta: con el WhatsApp oficial no dice "UltraMsg aceptó" (Meta lo aceptó)', /outcome === 'unconfirmed' && remMetaMode\(\)\) \{ showToast\(`Enviado por el WhatsApp oficial/.test(ox) && /outcome === 'unconfirmed' && remMetaMode\(\)\) showToast\(`Prueba enviada por el WhatsApp oficial/.test(ox));
        yes('Meta: el servidor no manda una plantilla con hueco para el aviso sin el aviso (envio a todos, a uno y la prueba)', (core.match(/avisoMissing\(tpl, (item|data)\)/g) || []).length === 3);
        yes('Meta: el script carga aviso_mora y aviso_general (--avisos) y --canal=meta pide las dos', setScript.includes('if (args.avisos)') && /faltan plantillas de los avisos/.test(setScript) && metaSrc.includes("params: ['nombre', 'condominio', 'aviso']"));
    }
    yes('Meta: el estado de la conexion trae el canal y las plantillas, y con Meta no se consulta el listado de UltraMsg', /channel: onMeta \? 'meta' : 'ultramsg', templates/.test(core) && /if \(templatesOn\(whatsapp, config\)\) return null;/.test(core) && /listMessages: \(config, options\) => \(meta\.usesMeta\(config\) \? null/.test(waSrc));
    yes('Meta: OIKOS muestra el texto de la plantilla (no editable) y manda los datos de cada residente', /id="rem-template-box"/.test(oikos) && /function remMetaMode/.test(oikos) && /function remTemplateAsText/.test(oikos) && /bridge\.one\(\{ residentId: String\(r\.id\), text, mode, \.\.\.\(remMetaMode\(\) \? \{ vars: remMetaVars\(r, opts && opts\.aviso != null \? opts\.aviso : null\) \} : \{\}\) \}\)/.test(oikos) && /reminderTemplateReady\(r\) \{\s*if \(remMetaMode\(\) && !remMetaTemplate\(\)\)/.test(oikos));
    yes('Meta: el script de plantillas valida los datos y los huecos, comprueba que esten aprobadas y nunca imprime el token', /normalizeTemplate/.test(setScript) && /bodyParamCount\(tpl\.body\) !== tpl\.params\.length/.test(setScript) && /status === 'APPROVED'/.test(setScript) && !/console\.log\([^)]*metaToken/.test(setScript) && /--canal=meta/.test(setScript));
}

// El QR de panico por vecino tambien desde Finanzas > Reportes > Seguridad (un operador de oficina con el privilegio no entra a
// Administracion, donde vive el reporte)
{
    const fin = read('finanzas.html');
    const oik = read('finanzas/index.html');
    const admin = read('admin.html');
    yes('finanzas.html ofrece el reporte solo con Abrir Reportes, QR de panico y Ver usuarios, y monta el mismo reporte de Administracion',
        /window\.sisdelPanicQrReport = null;\s*if \(SISDEL\.can\('reportes\.ver'\) && SISDEL\.can\('reportes\.panico_qr'\) && SISDEL\.can\('usuarios\.ver'\)\) \{/.test(fin)
        && /SisdelReportes\.mount\(mount, \{ condominioId: condoId, condoName, userName: session\.userName, getUsers: \(\) => users \}\)/.test(fin) && /mounted\.show\('panico-qr'\);/.test(fin) && /users = await SISDEL\.getUsers\(condoId\);/.test(fin));
    const lazy = (fin.match(/for \(const src of \[([^\]]+)\]\) await loadScript\(src\);/) || [])[1] || '';
    const versionsOk = ['sisdel-busqueda.js', 'reportes-export.js', 'panico-qr.js', 'rondas-core.js', 'reportes-ui.js'].every((f) => {
        const mine = (lazy.match(new RegExp(`${f.replace('.', '\\.')}\\?v=(\\w+)`)) || [])[1];
        const theirs = (admin.match(new RegExp(`${f.replace('.', '\\.')}\\?v=(\\w+)`)) || [])[1];
        return mine && mine === theirs;
    });
    yes('los scripts del reporte se cargan al abrirlo, con las mismas versiones que admin.html (al subir una alla, subirla aqui)', versionsOk);
    yes('el reporte va encima de OIKOS con la X de cerrar de SISDEL (y Escape), sin "Volver al catalogo"',
        /<section class="pq-report" id="pqReport" hidden/.test(fin) && /<button type="button" class="btn btn-ghost btn-icon modal-close" id="pqReportClose"/.test(fin) && /#pqReportMount \.rp-back \{ display: none; \}/.test(fin) && /if \(e\.key === 'Escape'\) close\(\);/.test(fin));
    yes('OIKOS: Reportes trae la seccion Seguridad con "QR de panico por vecino" solo si finanzas.html la ofrece (fuera de la lista de los once)',
        /<div id="rep-security" class="hidden /.test(oik) && /onclick="openPanicQrReport\(\)" id="rep-seg-panico-qr"/.test(oik)
        && /const off = \(cat\.id === 'rep-security' && !panicQrReportBridge\(\)\) \|\| shown === 0;/.test(oik)
        && oik.indexOf('id="rep-security"') > oik.indexOf('id="rep-catalog"') && oik.indexOf('id="rep-security"') < oik.indexOf('id="rep-detail"'));
}

// Reporte gerencial: correccion de saldos (pedido del usuario el 2026-12-22: "disponible solo para administrador general del sistema y
// para usuarios a quienes se les habilite o deshabilite el privilegio ... fecha, usuario, lote, monto anterior y monto ajustado, por
// periodo, con opcion a imprimir, descargar en PDF y exportar a Excel")
console.log('\nReporte gerencial: correccion de saldos');
{
    const K = 'finanzas.reportes_correcciones';
    const item = P.itemOf(K);
    const oik = read('finanzas/index.html');
    const blo = read('finanzas-bloqueo.js');
    yes('el privilegio esta en la tarjeta de gerente (Saldos), es sensible, de pantalla, cuelga de Usar el Sistema Financiero y arrastra Exportar e imprimir',
        item && P.GROUPS.find((g) => g.id === 'gerente').items.some((i) => i.key === K) && item.sub === 'Saldos' && item.sensitive && item.enforce === 'pantalla' && item.parent === 'finanzas.usar'
        && JSON.stringify(item.requires) === JSON.stringify(['finanzas.ver', 'finanzas.reportes_exportar']));
    equal('lo trae el administrador (y se le puede quitar); los demas solo si se les marca; el Master siempre',
        [P.has('admin', {}, K), P.has('admin', { [K]: false }, K), P.has('operador', { 'finanzas.usar': true, 'finanzas.ver': true }, K), P.has('operador', { 'finanzas.usar': true, [K]: true }, K), P.has('auditor', {}, K), P.has('master', {}, K)],
        [true, false, false, true, false, true]);
    yes('no lo encienden el paraguas, Marcar todo ni las plantillas (salvo las del administrador, como los demas privilegios de gerente)', P.handOnly(K, 'operador') && P.explicitFor(K, 'operador') && P.TEMPLATES.filter((t) => t.role !== 'admin').every((t) => !P.templateKeys(t, t.role).includes(K)));
    yes('OIKOS: la categoria Gerencial (entre Residentes y vehiculos y Seguridad) con el reporte, su nombre, sus filtros, el periodo y su construccion',
        oik.indexOf('data-cat="residentes"') < oik.indexOf('data-cat="gerencial"') && oik.indexOf('data-cat="gerencial"') < oik.indexOf('data-cat="seguridad"')
        && /onclick="selectReport\('correcciones'\)" id="rep-tab-correcciones"/.test(oik) && /correcciones: 'Corrección de saldos'/.test(oik)
        && ['cs-search', 'cs-user', 'cs-kind', 'cs-order', 'cs-presets', 'cs-annulled'].every((id) => oik.includes(`id="${id}"`))
        && /if \(key === 'correcciones'\) correctionsPrepareFilters\(\);/.test(oik) && /else if \(currentReportKey === 'correcciones'\) currentReportData = buildCorrectionsReport\(\);/.test(oik)
        && /key === 'anulados' \|\| key === 'correcciones';/.test(oik));
    yes('las columnas pedidas (fecha, usuario, lote, monto anterior y monto ajustado) mas el residente, la diferencia, el motivo, el respaldo y el estado; los montos son numeros en el Excel',
        /const headers = \['Fecha', 'Usuario', 'Lote \/ Casa', 'Residente', 'Monto anterior', 'Monto ajustado', 'Diferencia'\]\.concat\(withKind \? \['Corrección'\] : \[\]\)\.concat\(\['Motivo', 'Respaldo', 'Estado'\]\);/.test(oik)
        && /numericCols: \[4, 5, 6\],/.test(oik.slice(oik.indexOf('function buildCorrectionsReport'))));
    yes('lo que viene de la base se escapa (o se resalta escapado) y la lista de usuarios tambien', /const mark = function \(v\) \{ return text \? SisdelBusqueda\.highlight\(v, text\) : esc\(v\); \};/.test(oik)
        && /'<option value="' \+ esc\(u\.name\) \+ '">' \+ esc\(u\.name\)/.test(oik) && /esc\(state\(x\)\)/.test(oik));
    yes('el bloqueo lo pide: la pestana, los filtros y abrir el reporte; Reportes se abre con el aunque sea el unico',
        /correcciones: 'reportes_correcciones'/.test(blo) && /\[\['reportes_correcciones'\], \['#rep-tab-correcciones', '#rep-correcciones-filters'\]\]/.test(blo)
        && /'reportes_presupuesto', 'reportes_correcciones'\];/.test(blo) && /'anulados', 'correcciones'\];/.test(blo));
    yes('el panel Reportes del administrador lo ofrece (y finanzas.html lo abre por la direccion)', /\{ id: 'correcciones', key: 'finanzas\.reportes_correcciones'/.test(read('reportes-ui.js'))
        && /\|anulados\|correcciones\|resumen\)\$\//.test(read('finanzas.html')));
}

// Listado de vecinos con morosidad: al final, cuantos vecinos deben cada mes (pedido del usuario el 2026-12-22), en pantalla, la
// impresion, el PDF, el Excel y WhatsApp; y el PDF ya no encima los totales de las columnas angostas
console.log('\nListado de vecinos con morosidad: resumen por mes y totales del PDF');
{
    const oik = read('finanzas/index.html');
    const build = oik.slice(oik.indexOf('function buildMoraListReport()'), oik.indexOf('function paintMoraListSend()'));
    yes('el listado arma la tabla de resumen (los ultimos 12 meses y lo anterior por año) con sus columnas, y solo si hay vecinos',
        /SisdelReportesOikos\.moraMonthSummary\(map, list, \{ today, lastDue \}\)/.test(build) && /headers: \['Mes', 'Vecinos que deben', 'Vecinos que no deben', '% que debe \(de ' \+ sum\.base \+ '\)', 'Cuotas adeudadas'\]/.test(build)
        && /for \(let i = 0; i < 3 && !\(today > sisdelPeriodDue\(m\)\); i\+\+\) m = p\(m, -1\);/.test(build)
        && /extraTables: count \? \[summaryTable\] : \[\],/.test(build) && /title: 'Resumen: vecinos que deben por mes'/.test(build));
    yes('en pantalla va debajo de la tabla (paintReportExtras, con el titulo y la nota escapados)', /<div id="rep-extra" class="hidden space-y-6"><\/div>/.test(oik)
        && oik.indexOf('id="rep-table-wrap"') < oik.indexOf('id="rep-extra"') && /function paintReportExtras\(d\)/.test(oik) && /paintReportExtras\(currentReportData\);/.test(oik) && /esc\(t\.title\)/.test(oik));
    const print = oik.slice(oik.indexOf('function printCurrentReport()'), oik.indexOf('function downloadCurrentReportPDF()'));
    const pdf = oik.slice(oik.indexOf('function downloadCurrentReportPDF()'), oik.indexOf('function sisdelReportOptions('));
    yes('la impresion y el PDF la llevan al final, con su titulo, nota y total', /const extraHtml = \(d\.extraTables \|\| \[\]\)\.map/.test(print) && /\$\{extraHtml\}/.test(print)
        && /\(d\.extraTables \|\| \[\]\)\.forEach\(\(t\) => \{/.test(pdf) && /foot: t\.totals \? \[t\.totals\.map\(pdfText\)\] : undefined,/.test(pdf));
    yes('el PDF: cada total cabe en su lugar (usa las columnas vacias de al lado, junta la etiqueta con el texto que sigue y achica la letra si hace falta)',
        /text = text \+ ' · ' \+ texts\[j\];/.test(pdf) && /doc\.setFontSize\(Math\.max\(3\.2, Math\.floor\(pdfBodySize \* room \/ w \* 10\) \/ 10\)\);/.test(pdf) && /if \(right\) \{ for \(let j = i - 1; j >= 0 && !used\[j\]/.test(pdf));
    yes('el total de cada hoja escribe como el total del reporte: un monto con su moneda y una cuenta (los meses) sin ella; el pie del resumen a la derecha',
        /cells\[i\] = \/\^\[\^\\d\\s\.,\]\/\.test\(grandText\) \? formatMoney\(pt\.values\[i\]\) : String\(Math\.round\(pt\.values\[i\] \* 100\) \/ 100\);/.test(pdf)
        && /if \(data\.section !== 'body' && data\.column\.index > 0 && num\.has\(data\.column\.index\)\) data\.cell\.styles\.halign = 'right';/.test(pdf));
    yes('la grafica de barras verticales de los ultimos 6 meses (cuantos deben, su % y lo que deben), en pantalla, impresion y PDF',
        /bars: sum\.rows\.filter\(function \(r\) \{ return r\.kind === 'month'; \}\)\.slice\(-6\)/.test(build) && /function repBarChartHtml\(chart, print\)/.test(oik)
        && /repBarChartHtml\(t\.chart, false\)/.test(oik) && /repBarChartHtml\(t\.chart, true\)/.test(print) && /repSplitLabel\(b\.label\)\.forEach/.test(pdf) && /doc\.rect\(cx - bw \/ 2, bottom - h, bw, h, 'F'\)/.test(pdf));
    yes('al Excel y a WhatsApp van como otra tabla (exportModel)', /\(fullReport\.extraTables \|\| \[\]\)\.map\(\(t\) => \{/.test(read('finanzas/sisdel-reportes.js')));
}

// Finanzas > Reportes en acordeon por categoria ("ordena los reportes segun su categoria en forma de concertina")
{
    const oik = read('finanzas/index.html');
    const catalog = oik.slice(oik.indexOf('id="rep-catalog"'), oik.indexOf('id="rep-detail"'));
    const cats = [...catalog.matchAll(/data-cat="([a-z]+)">[\s\S]*?<\/ul>/g)].map((m) => [m[1], [...m[0].matchAll(/id="rep-(?:tab|seg)-([a-z-]+)"/g)].map((x) => x[1])]);
    equal('cinco categorias con sus reportes: ingresos y gastos, cobranza y morosidad, residentes y vehiculos, gerencial y seguridad', cats, [
        ['dinero', ['income', 'expense-cat', 'budget', 'month-balance', 'account-statement', 'anulados', 'resumen']],
        ['cobranza', ['morosos', 'mora-list', 'pay-map', 'adelantados', 'historial', 'mora-discounts']],
        ['residentes', ['owners', 'marbetes', 'visitas']],
        ['gerencial', ['correcciones']],
        ['seguridad', ['panico-qr']]
    ]);
    yes('cada categoria es un boton que abre y cierra su lista (una a la vez), con cuantos reportes tiene y su flecha',
        (catalog.match(/onclick="toggleReportCategory\('[a-z]+'\)" class="rep-cat-head /g) || []).length === 5 && (catalog.match(/<ul class="rep-cat-items hidden /g) || []).length === 5
        && /function toggleReportCategory\(id\) \{\s*repOpenCat = repOpenCat === id \? null : id;/.test(oik) && /const open = !off && cat\.dataset\.cat === repOpenCat;/.test(oik));
    yes('las que el bloqueo oculta no cuentan (y una categoria sin ninguna no sale); se recuerda la ultima abierta y al volver de un reporte se abre la suya',
        /function repItemShown\(btn\) \{ return !!btn && getComputedStyle\(btn\)\.display !== 'none'; \}/.test(oik) && /localStorage\.setItem\('sisdel_rep_cat', repOpenCat\)/.test(oik)
        && /repReturnKey = key; \/\/ al volver a la lista se abre su categoria/.test(oik) && /if \(cat\) repOpenCat = cat\.dataset\.cat;/.test(oik));
}

// La busqueda de Configuracion > Privilegios no importa acentos (el usuario escribio "panico" y no salio "QR de pánico")
{
    const ui = read('privilegios-ui.js');
    const src = ui.slice(ui.indexOf('const foldText'), ui.indexOf('// ── Tarjetas por modulo ──'));
    const matches = new Function(`${src}; return matchesSearch;`)();
    yes('buscar privilegios no importa acentos ni mayusculas y acepta varias palabras en cualquier orden',
        matches('QR de pánico de los vecinos', 'panico') && matches('Botón de pánico', 'PANICO boton') && matches('QR de pánico', 'qr pánico') && !matches('Reportes de garita', 'panico') && matches('lo que sea', '  '));
    yes('la busqueda de usuarios la usa y la de privilegios usa searchScore (nombre, tarjeta, subgrupo, clave y descripcion)',
        /searchScore\(i, g\.title, filter\)/.test(ui) && /foldText\(`\$\{groupTitle\} \$\{item\.sub \|\| ''\} \$\{item\.key\}`\)/.test(ui) && /matchesSearch\(`\$\{u\.name\} /.test(ui) && !/toLowerCase\(\)\.includes\(filter\)/.test(ui));
    // Pedido del usuario el 2026-11-24: escribio "marbete" y "Reporte de marbetes por fase" quedaba en la septima tarjeta
    const helpers = new Function(`${ui.slice(ui.indexOf('function esc('), ui.indexOf('function injectStyles'))}${ui.slice(ui.indexOf('const foldText'), ui.indexOf('// Lleva la pantalla al privilegio buscado'))}; return { searchScore, markSearch };`)();
    const ranked = (q) => {
        const out = [];
        P.GROUPS.forEach((g) => g.items.forEach((i) => { const s = helpers.searchScore(i, g.title, q); if (s > 0) out.push({ key: i.key, s }); }));
        return out.sort((a, b) => b.s - a.s).map((x) => x.key);
    };
    yes('"marbete" pone primero los que lo tienen en el nombre: el reporte de marbetes y el marbete general entre los cuatro primeros, antes de los que solo lo mencionan en la descripcion',
        ranked('marbete').slice(0, 4).includes('finanzas.reportes_marbetes') && ranked('marbete').slice(0, 4).includes('finanzas.marbete_general') && ranked('marbete').indexOf('finanzas.reportes_marbetes') < ranked('marbete').indexOf('vehiculos.ver'));
    yes('"reporte marbete" deja solo ese privilegio, y sin acentos ni mayusculas "PANICO qr" encuentra el QR de panico de primero',
        ranked('reporte marbete').length === 1 && ranked('reporte marbete')[0] === 'finanzas.reportes_marbetes' && ranked('PANICO qr')[0] === 'reportes.panico_qr');
    yes('cada palabra tiene que estar en algun lado (como antes) y sin busqueda no hay puntaje',
        ranked('marbete inexistentezz').length === 0 && helpers.searchScore(P.itemOf('vehiculos.ver'), 'Visitas', '  ') === 0);
    yes('lo buscado se resalta sin importar acentos y el resto queda escapado',
        helpers.markSearch('QR de pánico <b>', 'PANICO') === 'QR de <mark class="pv-hit">pánico</mark> &lt;b&gt;' && helpers.markSearch('Reporte de marbetes', 'marbete') === 'Reporte de <mark class="pv-hit">marbete</mark>s');
    yes('las tarjetas se ordenan por el que mejor coincide, arriba sale "Ir directo a" con los mejores y Enter lleva al primero',
        /groups = groups\.slice\(\)\.sort\(\(a, b\) => b\.best - a\.best \|\| a\.order - b\.order\)/.test(ui) && /class="pv-jump" data-jump=/.test(ui)
        && /container\.dataset\.firstMatch = /.test(ui) && (ui.match(/if \(matrix\.dataset\.firstMatch\) jumpToPrivilege\(matrix, matrix\.dataset\.firstMatch\)/g) || []).length === 2
        && /scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/.test(ui) && /ranked\.length === 1\) container\._pvJumpTimer = setTimeout/.test(ui));
    const v = (f) => (read(f).match(/privilegios-ui\.js\?v=(\w+)/) || [])[1];
    yes('privilegios-ui.js lleva la misma version en admin.html y master.html', v('admin.html') && v('admin.html') === v('master.html'));
}

// Pedido del usuario el 2026-11-24: en la pestana Plantillas eligio la plantilla para Lourdes y "Guardar plantilla" estaba
// apagado (no habia cambios en la plantilla) y no habia como darsela a nadie: ahora "Aplicar esta plantilla a"
console.log('\nPlantillas: aplicar una plantilla a un usuario');
{
    const ui = read('privilegios-ui.js');
    const admin = read('admin.html');
    yes('la pestana Plantillas ofrece "Aplicar esta plantilla a" con una plantilla guardada y el privilegio de asignar privilegios',
        /const canApply = canManage && !!tpl\.id;/.test(ui) && /<label for="pvApplyUser">Aplicar esta plantilla a<\/label>/.test(ui) && /data-act="apply">Aplicar y guardar<\/button>/.test(ui) && /\$\{applyBlock\}/.test(ui));
    yes('solo a usuarios del rol de la plantilla, nunca a uno mismo ni al Master (nadie cambia sus propios privilegios)',
        /users\.filter\(\(u\) => u\.role === form\.role && u\.id !== options\.currentUserId && u\.id !== 'master'\)/.test(ui));
    yes('aplica lo que la plantilla da a ESE rol (templateKeys con su rol, sin lo que el rol no puede tener), confirma y guarda con setUserAccess',
        /PRIV\.templateKeys\(\{ \.\.\.tpl, claves: tpl\.claves \|\| \[\] \}, user\.role\)\.filter\(\(k\) => PRIV\.allowedFor\(k, user\.role\)\)/.test(ui)
        && /if \(!confirm\(`¿Aplicar la plantilla/.test(ui) && /SISDEL\.setUserAccess\(user\.id, \{ privilegios: PRIV\.toOverrides\(user\.role, keys\) \}\)/.test(ui)
        && /ya tiene exactamente los privilegios de esta plantilla/.test(ui));
    yes('con cambios sin guardar en la plantilla no se aplica (primero se guarda) y la nota lo dice',
        /if \(applyButton\) applyButton\.disabled = changed;/.test(ui) && /Guarde primero los cambios de la plantilla para aplicarla\./.test(ui));
    yes('admin.html le pasa los usuarios, quien es y que refrescar, y le entrega la lista nueva al cambiar',
        /users: allUsersCache, currentUserId: session\.userId,/.test(admin) && /onApplied: async \(\) => \{ await renderStats\(\); await renderUsers\(\); \}/.test(admin)
        && /if \(tplTab\) tplTab\.setUsers\(allUsers\);/.test(admin) && /setUsers\(next\) \{\s*users = next \|\| \[\];/.test(ui));
    // Lo que se guarda reproduce EXACTAMENTE la plantilla para ese rol (cada plantilla del sistema y cada rol que puede recibirla)
    let exact = true;
    for (const tpl of P.TEMPLATES) for (const role of P.ROLES) {
        const keys = P.templateKeys(tpl, role).filter((k) => P.allowedFor(k, role));
        const eff = P.effective(role, P.toOverrides(role, keys));
        if (P.KEYS.some((k) => !!eff[k] !== keys.includes(k))) { exact = false; console.log('    distinto:', tpl.id, role); }
    }
    yes('lo que se guarda al aplicar da exactamente los privilegios de la plantilla (todas las plantillas del sistema, todos los roles)', exact);
}

// ───────── Visitas autorizadas por residente (OIKOS > Reportes, 2026-11-24) ─────────
console.log('\nVisitas autorizadas por residente');
{
    const oik = read('finanzas/index.html'); const fin = read('finanzas.html'); const blo = read('finanzas-bloqueo.js');
    const def = P.itemOf('finanzas.reportes_visitas');
    yes('privilegio propio (accion de Usar el Sistema Financiero), de pantalla, sensible, que pide ver visitas; el contador no lo trae',
        !!def && def.parent === 'finanzas.usar' && def.enforce === 'pantalla' && def.sensitive === true && JSON.stringify(def.requires) === '["finanzas.ver","visitas.ver"]'
        && P.has('admin', {}, 'finanzas.reportes_visitas') && !P.templateKeys(P.templateById('sys-contador'), 'operador').includes('finanzas.reportes_visitas'));
    yes('en la lista de OIKOS despues de la impresion de marbetes, con su nombre, sus filtros y su construccion',
        oik.indexOf('id="rep-tab-marbetes"') < oik.indexOf('id="rep-tab-visitas"') && /visitas: 'Visitas autorizadas por residente'/.test(oik)
        && ['vs-search', 'vs-show', 'vs-order', 'vs-recent'].every((id) => oik.includes(`id="${id}"`)) && /if \(key === 'visitas'\) visitsPrepareFilters\(\);/.test(oik)
        && /else if \(currentReportKey === 'visitas'\) currentReportData = buildVisitsReport\(\);/.test(oik) && /key === 'mora-discounts' \|\| key === 'visitas' \|\| key === 'historial' \|\| key === 'anulados' \|\| key === 'correcciones';/.test(oik));
    yes('las columnas pedidas (fecha, hora, nombre, placa, tiempo autorizado y salida) mas el vecino, el ingreso y el estado',
        /headers: \['Lote \/ Casa', 'Residente', 'Fecha', 'Hora', 'Visitante', 'Placa', 'Tiempo autorizado', 'Ingresó', 'Salió', 'Estado'\]/.test(oik));
    yes('busca por visitante y placa (y vecino o lote) con la busqueda inteligente; el orden y las fechas se recuerdan en el equipo',
        /SisdelBusqueda\.filter\(visits, visitsSearch, v => \{ const r = byId\.get\(String\(v\.userId\)\); return \[v\.visitorName, v\.vehiclePlate, r \? r\.name : '', r \? r\.unit : v\.casa\]; \}\)/.test(oik)
        && /localStorage\.setItem\('sisdel_visitas_orden', visitsOrder\)/.test(oik) && /localStorage\.setItem\('sisdel_visitas_recientes'/.test(oik));
    yes('los pases los da finanzas.html solo con Ver visitas y el privilegio del reporte, por rango y con tope',
        /window\.sisdelVisitsReport = null;\s*if \(SISDEL\.can\('visitas\.ver'\) && SISDEL\.can\('finanzas\.reportes_visitas'\)\) \{/.test(fin)
        && /\.where\('visitDate', '>=', dayBefore\(from, 62\)\)\.where\('visitDate', '<=', to\)\.limit\(MAX \+ 1\)\.get\(\)/.test(fin));
    yes('el bloqueo de OIKOS lo pide (pestana, filtros y abrir el reporte) y Reportes se abre con el aunque sea el unico',
        /visitas: 'reportes_visitas'/.test(blo) && /\[\/\^selectReport\\\('visitas'\\\)\/, \['reportes_visitas'\]\]/.test(blo) && /\[\['reportes_visitas'\], \['#rep-tab-visitas', '#rep-visitas-filters'\]\]/.test(blo) && /'reportes_marbetes', 'reportes_visitas', 'reportes_presupuesto', 'reportes_correcciones'\];/.test(blo));
    yes('lo que viene de la base se escapa (o se resalta escapado) al pintarlo', /const show = \(text\) => \(visitsSearch \? SisdelBusqueda\.highlight\(String\(text \|\| ''\), visitsSearch\) : esc\(text\)\);/.test(oik)
        && /x\.plate \? show\(x\.plate\) \+ \(x\.color \? ' ' \+ esc\(x\.color\) : ''\) : muted\('Sin placa'\)/.test(oik) && /show\(x\.visitor \|\| '—'\) \+ \(x\.companions \? ' \(\+' \+ x\.companions \+ '\)' : ''\)/.test(oik));
}

// ───────── Panel del vecino: marbete y pases encendidos o apagados para todos (2026-11-24) ─────────
// Pedido del usuario: "cuando el vecino entra con su clave el puede generar su marbete y gestionar sus visitas, eso es lo que
// necesito que este en configuracion para activar o desactivar"
console.log('\nPanel del vecino: marbete y pases para todos los vecinos');
{
    const { createRequire } = await import('node:module');
    const C = createRequire(import.meta.url)('../vecino-config.js');
    const admin = read('admin.html'); const vecino = read('vecino.html'); const ui = read('vecino-config-ui.js'); const rules = read('firestore.rules');
    // La clave de acceso con el QR de panico tambien aqui (2026-11-25: el usuario la buscaba en esta pantalla): el mismo interruptor
    // de la entrega general de claves de Reportes > QR de panico, con su estado; para todos los vecinos
    yes('panel del vecino: la clave con el QR se ve con usuarios.codigos y se enciende o apaga con reportes.panico_entrega (el servidor lo exige)', /const canSeeKeys = S\.can\('usuarios\.codigos'\)/.test(ui) && /const canSwitchKeys = canSeeKeys && S\.can\('reportes\.panico_entrega'\)/.test(ui)
        && /httpsCallable\('panicCodeDelivery'\)/.test(ui) && /action: 'generalStatus'/.test(ui) && /runKeys\(\{ action: 'generalOn', days \}/.test(ui) && /runKeys\(\{ action: 'generalOff' \}/.test(ui)
        && /root\.append\(intro, \.\.\.\(canSeeKeys \? \[keysCard\] : \[\]\), marbeteCard, visitasCard, foot\);/.test(ui) && /keysState\.textContent = text;/.test(ui));
    const def = P.itemOf('vecino.configurar');
    yes('privilegio propio (paraguas) del administrador, sensible, de reglas y solo para administrador u operador',
        !!def && !def.parent && JSON.stringify(def.roles) === '["admin"]' && JSON.stringify(def.onlyRoles) === '["admin","operador"]' && def.sensitive === true && def.enforce === 'reglas'
        && P.has('admin', {}, 'vecino.configurar') && !P.has('operador', {}, 'vecino.configurar') && P.has('operador', { 'vecino.configurar': true }, 'vecino.configurar') && !P.allowedFor('vecino.configurar', 'vecino'));
    yes('sin documento o sin el campo, todo encendido (como antes); solo un false apaga',
        JSON.stringify(C.clean(null)) === JSON.stringify(C.DEFAULTS) && C.clean({ marbete: 0, visitas: 'no' }).marbete === true && C.clean({ marbete: false }).marbete === false && C.clean({ visitas: false }).temporal === true);
    yes('sin pases no hay accesos temporales; el mensaje propio manda y en blanco va el de siempre',
        C.effective({ visitas: false, temporal: true }).temporal === false && C.effective({ temporal: false }).visitas === true && C.effective({ temporal: false }).temporal === false
        && C.noteFor({}, 'marbete') === C.DEFAULT_NOTES.marbete && C.noteFor({ visitasNote: '  Llame a la oficina\n ' }, 'visitas') === 'Llame a la oficina' && C.clean({ marbeteNote: 'x'.repeat(500) }).marbeteNote.length === C.NOTE_MAX);
    const doc = C.toDoc({ marbete: false, visitas: true, extra: 1 }, { id: 'u1', name: 'Ana' }, '2026-11-24T00:00:00.000Z');
    yes('el documento que se guarda trae solo las claves que piden las reglas, con quien lo guardo',
        JSON.stringify(Object.keys(doc).sort()) === JSON.stringify(['marbete', 'marbeteNote', 'maxAcompanantes', 'maxPasesDia', 'temporal', 'updatedAt', 'updatedBy', 'visitas', 'visitasNote'])
        && doc.updatedBy.id === 'u1' && doc.marbete === false && doc.maxAcompanantes === null && doc.maxPasesDia === null && /d\.keys\(\)\.hasOnly\(\['marbete', 'visitas', 'temporal', 'marbeteNote', 'visitasNote', 'maxAcompanantes', 'maxPasesDia', 'updatedAt', 'updatedBy'\]\)/.test(rules));
    yes('reglas: la lee cualquier miembro (el portal la necesita), la escribe vecino.configurar, no se borra',
        /match \/vecino_config\/\{docId\}/.test(rules) && /allow read: if docId == 'general' && \(isMaster\(\) \|\| isMember\(condoId\)\);\s*allow create, update: if pVecinoConfigurar\(condoId\) && vecinoConfigOk\(\);\s*allow delete: if false;/.test(rules)
        && /get\('updatedBy', \{\}\)\.get\('id', ''\) == request\.auth\.uid/.test(rules));
    yes('reglas: con los pases apagados el vecino no crea ni cambia pases (ni temporales con temporal apagado); la oficina no cambia',
        /function vecinoOpcion\(condoId, opcion\) \{\s*let path = \/databases\/\$\(database\)\/documents\/condominios\/\$\(condoId\)\/vecino_config\/general;\s*return !exists\(path\) \|\| get\(path\)\.data\.get\(opcion, true\) != false;/.test(rules)
        && /return vecinoOpcion\(c, 'visitas'\)\s*&& \(request\.resource\.data\.get\('visitType', null\) != 'temporal' \|\| \(pVecinoTemporal\(c\) && vecinoOpcion\(c, 'temporal'\)\)\);/.test(rules)
        && /\|\| pVisitasCrear\(condoId\)\s*\|\| \(isResident\(condoId\) && pVecinoVisitas\(condoId\) && willOwn\(condoId\) && residentVisitOk\(condoId\) && residentLimitsOk\(condoId\)\);/.test(rules));
    // Limites de los pases de visita de los vecinos (pedido del usuario el 2026-12-02)
    {
        const VC = require('../vecino-config.js');
        yes('limites: acompanantes de 0 a 30 y pases por dia de 1 a 50; en blanco, invalido o fuera de rango = sin limite (null)',
            JSON.stringify([VC.cleanLimit('4', 'maxAcompanantes'), VC.cleanLimit(0, 'maxAcompanantes'), VC.cleanLimit(31, 'maxAcompanantes'), VC.cleanLimit('', 'maxPasesDia'), VC.cleanLimit(0, 'maxPasesDia'), VC.cleanLimit(2.5, 'maxPasesDia'), VC.cleanLimit(50, 'maxPasesDia')]) === JSON.stringify([4, 0, null, null, null, null, 50])
            && VC.clean({}).maxAcompanantes === null && VC.clean({}).maxPasesDia === null);
        const over = VC.checkVisit({ maxAcompanantes: 2 }, { acompanantes: 3 }, 0);
        const full = VC.checkVisit({ maxPasesDia: 2 }, { acompanantes: 9 }, 2);
        yes('pasado un limite se le dice que se comunique con la administracion para autorizar sus visitas; sin limites, siempre se puede',
            !over.ok && over.reason === 'acompanantes' && over.message.endsWith(VC.LIMIT_MESSAGE) && /máximo 2 acompañantes/.test(over.message)
            && !full.ok && full.reason === 'cupo' && /los 2 pases permitidos/.test(full.message) && VC.LIMIT_MESSAGE === 'Comuníquese con la administración para autorizar sus visitas.'
            && VC.checkVisit({}, { acompanantes: 25 }, 40).ok && VC.checkVisit({ maxAcompanantes: 2, maxPasesDia: 2 }, { acompanantes: 2 }, 1).ok && VC.cupoId('u-ana', '2026-12-02') === 'u-ana_2026-12-02');
        yes('reglas: el pase de un vecino no pasa del maximo de acompanantes y, con pases por dia, suma uno en su contador en la misma escritura sin pasar del limite',
            /function residentLimitsOk\(c\) \{[\s\S]*?cfg\.get\('maxAcompanantes', null\)[\s\S]*?d\.get\('acompanantes', 0\) <= maxAc\)\)[\s\S]*?maxDia == null \|\| residentCupoOk\(c, d, maxDia\)/.test(rules)
            && /return existsAfter\(p\) && getAfter\(p\)\.data\.n <= maxDia && getAfter\(p\)\.data\.n == \(exists\(p\) \? get\(p\)\.data\.n : 0\) \+ 1;/.test(rules)
            && /visitas_cupo\/\$\(request\.auth\.uid \+ '_' \+ d\.visitDate\)/.test(rules) && /affectedKeys\(\)\.hasAny\(\['visitDate', 'acompanantes'\]\)/.test(rules)
            && /limitOk\(d\.get\('maxAcompanantes', null\), 0, 30\) && limitOk\(d\.get\('maxPasesDia', null\), 1, 50\)/.test(rules));
        yes('reglas: el contador (visitas_cupo/{vecino}_{dia}) lo escribe el propio vecino solo sumando uno; no baja ni se borra',
            /match \/visitas_cupo\/\{cupoId\}/.test(rules) && /allow create: if isResident\(condoId\) && pVecinoVisitas\(condoId\) && cupoDocOk\(\) && request\.resource\.data\.n == 1;/.test(rules)
            && /request\.resource\.data\.n == resource\.data\.n \+ 1;\s*allow delete: if false;/.test(rules) && /cupoId == request\.auth\.uid \+ '_' \+ d\.day/.test(rules));
        const vec = read('vecino.html');
        yes('vecino.html: el pase pide nombre, personas que acompanan, placa y color (o "viene a pie") y avisa los limites antes de generar',
            ['vName', 'vCompanions', 'vPlate', 'vColor', 'vOnFoot', 'vLimitNote'].every((id) => vec.includes(`id="${id}"`))
            && /SisdelVecinoConfig\.checkVisit\(cfg, \{ acompanantes: companions \}, used\)/.test(vec) && /cupo: cfg\.maxPasesDia !== null, limited: true/.test(vec)
            && /SisdelVecinoConfig\.LIMIT_MESSAGE/.test(vec) && /Escriba el color del vehículo/.test(vec) && !/SISDEL\.updateVisit\(visit\.id, \{\s*visitType: 'temporal'/.test(vec));
        const coreJs = read('sisdel-core.js');
        yes('sisdel-core: el pase guarda color, acompanantes y a pie; con cupo escribe el pase y su contador juntos (batch)',
            /if \(x\.cupo\) \{[\s\S]*?batch\.set\(ref, data\);\s*batch\.set\(cupoRef, \{ userId, day: data\.visitDate, n: used \+ 1, updatedAt: nowIso\(\) \}\);/.test(coreJs) && /async function getVisitQuotaUsed\(/.test(coreJs) && /data\.acompanantes = /.test(coreJs) && /if \(x\.aPie\) data\.aPie = true;/.test(coreJs));
        const fin = read('finanzas.html');
        const oik = read('finanzas/index.html');
        yes('OIKOS > Configuracion: la tarjeta de los limites sale solo con el puente (vecino.configurar) y guarda sin tocar lo demas del documento',
            /<div id="cfg-visit-limits" class="hidden/.test(oik) && ['cfg-vl-companions', 'cfg-vl-perday', 'cfg-vl-save', 'cfg-vl-status'].every((id) => oik.includes(`id="${id}"`))
            && /if \(v === 'settings'\) \{ renderSettings\(\); renderVisitLimits\(\); \}/.test(oik) && /function saveVisitLimits\(\)/.test(oik)
            && /if \(window\.SisdelVecinoConfig && SISDEL\.can\('vecino\.configurar'\)\) \{/.test(fin) && /const next = \{ \.\.\.r\.config, maxAcompanantes:/.test(fin)
            && ['admin.html', 'vecino.html', 'finanzas.html'].every((f) => read(f).includes('vecino-config.js?v=20261202a')));
        const gar = read('garita.html');
        yes('garita: la visita dice cuantas personas acompanan y el vehiculo (placa y color) o "A pie"', /const visitCompanions = \(v\) =>/.test(gar) && /const visitVehicle = \(v\) =>/.test(gar) && (gar.match(/visitCompanions\(obj\)/g) || []).length >= 4);
    }
    yes('admin.html: la pestana "Panel del vecino" sale con su privilegio, se abre con #configuracion/vecino y avisa si queda un mensaje sin guardar',
        /data-cfg="vecino">Panel del vecino</.test(admin) && /<section id="cfgVecino"/.test(admin) && /vecino: SISDEL\.can\('vecino\.configurar'\) \};/.test(admin)
        && /SisdelVecinoConfigUI\.mount\(document\.getElementById\('cfgVecino'\), \{ condominioId: condoId, session \}\)/.test(admin) && /\(vecinoTab && vecinoTab\.isDirty\(\)\)/.test(admin)
        && /<script src="vecino-config\.js\?v=\d{8}[a-z]"><\/script>\s*<script src="vecino-config-ui\.js\?v=\d{8}[a-z]"><\/script>/.test(admin));
    yes('la pestana: interruptores (role=switch) que guardan al instante con confirmacion, y lo escrito se pinta como texto',
        (ui.match(/role: 'switch'/g) || []).length === 1 && /makeSwitch\('vcfMarbete'/.test(ui) && /makeSwitch\('vcfVisitas'/.test(ui) && /makeSwitch\('vcfTemporal'/.test(ui)
        && /if \(!confirm\(QUESTIONS\[option\]\[on \? 1 : 0\]\)\) return;/.test(ui) && /C\(\)\.save\(db, condoId, next, who\)/.test(ui) && !/innerHTML\s*=(?!\s*''\s*;)/.test(ui)
        && /const S = typeof SISDEL !== 'undefined' \? SISDEL : window\.SISDEL;/.test(ui));
    const v = (f, name) => (read(f).match(new RegExp(name.replace('.', '\\.') + '\\?v=(\\w+)')) || [])[1];
    yes('vecino.html y admin.html cargan vecino-config.js con la misma version', v('admin.html', 'vecino-config.js') && v('admin.html', 'vecino-config.js') === v('vecino.html', 'vecino-config.js'));
    yes('vecino.html: los privilegios de siempre y ENCIMA el interruptor del condominio (sin el, el marbete no se muestra)',
        /const privVisits = SISDEL\.can\('vecino\.visitas'\);/.test(vecino) && /const privMarbete = SISDEL\.can\('vecino\.marbete'\);/.test(vecino) && /let canMarbete = false;/.test(vecino)
        && /canVisits = privVisits && cfg\.visitas;/.test(vecino) && /canTemporal = privTemporal && cfg\.temporal && canVisits;/.test(vecino)
        && /canMarbete = privMarbete && portalCfg !== null && !portalFailed && cfg\.marbete;/.test(vecino) && /SisdelVecinoConfig\.read\(window\.sisdelFirebase\.db, session\.condominioId\)/.test(vecino));
    yes('vecino.html: apagado no hay boton ni codigo (sin marbete tampoco se ve su codigo) y se le dice por que',
        /if \(!canMarbete\) return;/.test(vecino) && /\$\{canMarbete \? ` · Marbete: <strong>\$\{escHtml\(v\.marbeteCode\)\}<\/strong>` : ''\}/.test(vecino)
        && /if \(!canVisits\) list\.querySelectorAll\('\[onclick\^="repeatVisit"\]'\)/.test(vecino) && /id="portalNotice"/.test(vecino) && /id="marbeteOffNote"/.test(vecino)
        && /SisdelVecinoConfig\.noteFor\(portalCfg, 'visitas'\)/.test(vecino) && /p\.append\(b, document\.createTextNode\(text\)\)/.test(vecino));
}

// ───────── Portal del vecino con pestañas y actualizacion de datos (2026-11-23) ─────────
console.log('\nPortal del vecino: pestañas y actualizacion de datos');
{
    const vecino = read('vecino.html');
    const admin = read('admin.html');
    const ui = read('actualizaciones-ui.js');
    const rules = read('firestore.rules');
    const item = P.ITEMS.find((i) => i.key === 'usuarios.actualizaciones');
    yes('el privilegio usuarios.actualizaciones: accion de usuarios.editar, sensible, la hacen cumplir las reglas y pide ver usuarios y la ficha',
        item && item.parent === 'usuarios.editar' && item.sensitive === true && item.enforce === 'reglas' && item.requires.includes('usuarios.ver') && item.requires.includes('usuarios.ficha'));
    yes('el administrador la trae por defecto y un vecino o un guardia no', P.has('admin', {}, 'usuarios.actualizaciones') && !P.has('vecino', {}, 'usuarios.actualizaciones') && !P.has('policia', {}, 'usuarios.actualizaciones'));
    yes('las reglas: pUsuariosActualizaciones existe y la coleccion nunca se borra', /function pUsuariosActualizaciones\(c\)/.test(rules) && /match \/actualizaciones_datos\/\{reqId\} \{[\s\S]*?allow delete: if false;/.test(rules));
    yes('las reglas: el vecino crea solo la suya, pendiente, y la corrige solo mientras esta pendiente (sin tocar la revision)',
        /allow create: if isResident\(condoId\) && pVecinoFicha\(condoId\)[\s\S]{0,400}request\.resource\.data\.status == 'pendiente' && ownRequestOk\(\)/.test(rules)
        && /resource\.data\.userId == request\.auth\.uid && resource\.data\.status == 'pendiente'[\s\S]{0,200}request\.resource\.data\.status in \['pendiente', 'cancelada'\][\s\S]{0,200}onlyChanges\(\['status', 'origin', 'name', 'casa', 'current', 'proposed', 'changed', 'sinCambios', 'noNit', 'noDpi', 'updatedAt'\]\)/.test(rules));
    yes('las reglas: la administracion solo la pasa de pendiente a aplicada o rechazada, con su revision a su nombre', /pUsuariosActualizaciones\(condoId\) && resource\.data\.status == 'pendiente'[\s\S]{0,160}request\.resource\.data\.status in \['aplicada', 'rechazada'\][\s\S]{0,80}onlyChanges\(\['status', 'review'\]\)[\s\S]{0,200}review\.byId == request\.auth\.uid/.test(rules));
    yes('vecino.html: tres pestañas (Seguridad, Visitas y Mis datos), con su panel cada una, y el panico va en Seguridad',
        ['tabBtnSeguridad', 'tabBtnVisitas', 'tabBtnDatos', 'panelSeguridad', 'panelVisitas', 'panelDatos', 'vecTabs'].every((id) => vecino.includes(`id="${id}"`))
        && /<section class="vec-panel" id="panelSeguridad"[\s\S]*?id="panicCard"[\s\S]*?id="btnContacts"[\s\S]*?<\/section>/.test(vecino) && /<section class="vec-panel" id="panelVisitas"[\s\S]*?id="visitasList"/.test(vecino));
    yes('vecino.html: en el celular las pestañas van abajo y fijas (con el area segura del iPhone) y el contenido deja espacio',
        /@media \(max-width: 640px\) \{[\s\S]{0,300}\.vec-tabs \{ position: fixed; left: 0; right: 0; bottom: 0;[^}]*env\(safe-area-inset-bottom\)[\s\S]{0,700}\.page-content \{ padding-bottom: 6\.5rem; \}/.test(vecino));
    yes('vecino.html: se puede abrir una pestaña directo (#seguridad, #visitas, #datos) y la de pánico solo sale si RONDIN lo activa',
        /const TAB_PANELS = \{ seguridad: 'panelSeguridad', visitas: 'panelVisitas', datos: 'panelDatos' \}/.test(vecino) && /hashchange/.test(vecino) && /tabState\.seguridad = panicOn;\s*startTabs\(\);/.test(vecino));
    yes('vecino.html: la ficha vieja con guardado directo ya no esta (ni su ventana ni sus escrituras)', !/modalFicha|btnMyFicha|fichaForm/.test(vecino) && !/SISDEL\.saveFinanceResident\(/.test(vecino) && !/SISDEL\.updateUser\(session\.userId/.test(vecino));
    yes('vecino.html: lo que escribe el vecino va a una solicitud (nunca a la base): la crea o corrige la suya y se revisa antes',
        /reqCol\(\)\.add\(doc\)/.test(vecino) && /reqCol\(\)\.doc\(pend\.id\)\.update\(/.test(vecino) && /A\.validate\(values, flags\)/.test(vecino) && /A\.buildRequest\(/.test(vecino));
    yes('vecino.html: la primera vez (ninguna solicitud) se le piden los datos; "Ahora no" lo deja para su siguiente ingreso y no le cierra el panico',
        /myRequests\.length === 0 && datosUser && !later\) openDatosForm\('primer-ingreso'\)/.test(vecino) && /sessionStorage\.setItem\(LATER_KEY, '1'\)/.test(vecino) && /id="btnDatosLater"/.test(vecino));
    yes('vecino.html: lo que viene de la base se escapa al pintarlo', /\$\{esc\(label\)\}<\/dt><dd\$\{value \? '' : ' class="vacio"'\}>\$\{value \? esc\(value\) : 'Sin dato'\}/.test(vecino) && /esc\(r\.label\)\}: \$\{esc\(r\.proposed/.test(vecino));
    yes('el formulario trae lote, telefono, correo, NIT y DPI (con "no tengo") y, aparte, propietario y direccion',
        ['dCasa', 'dPhone', 'dEmail', 'dNit', 'dNoNit', 'dDpi', 'dNoDpi', 'dPropietario', 'dDireccion'].every((id) => vecino.includes(`id="${id}"`)) && /<details class="dato-more">/.test(vecino));
    yes('admin.html: la barra de datos por revisar y los dos scripts, con la misma version que vecino.html',
        /id="actBar"/.test(admin) && /SisdelActualizacionesUI\.mount\(\{ bar: document\.getElementById\('actBar'\), condoId, session \}\)/.test(admin)
        && (admin.match(/sisdel-actualizaciones\.js\?v=(\w+)/) || [])[1] && (admin.match(/sisdel-actualizaciones\.js\?v=(\w+)/) || [])[1] === (vecino.match(/sisdel-actualizaciones\.js\?v=(\w+)/) || [])[1]);
    yes('la lista del administrador: aplicar pide SU clave y la verifica el servidor ANTES de tocar nada (falla cerrado), y rechazar pide un motivo',
        /httpsCallable\('confirmOwnCode'\)/.test(ui) && /const key = await confirmKey\(rows\.length\);\s*if \(key === null\) return;[\s\S]{0,200}for \(const r of rows\) \{[\s\S]{0,120}applyOne\(r\)/.test(ui)
        && /result\.data && result\.data\.ok \? '' : 'Esa no es su clave\.'/.test(ui) && /Escriba el motivo \(3 letras o más\)/.test(ui));
    yes('la lista del administrador: cambia el vecino (lote, telefono, correo) y su ficha (NIT, DPI...) con sus propios privilegios y deja la solicitud como aplicada, con quien y cuando',
        /SISDEL\.updateUser\(r\.userId, plan\.usuarios\)/.test(ui) && /SISDEL\.saveFinanceResident\(condoId, r\.userId, plan\.finanzas, ficha\)/.test(ui) && /status: 'aplicada', review: \{ at: new Date\(\)\.toISOString\(\), byId: session\.userId, byName: session\.userName/.test(ui));
    yes('la lista del administrador: todo lo que viene de la base se escapa (tambien en la impresion) y los ids no van dentro de un onclick',
        !/onclick=/.test(ui) && (ui.match(/\$\{esc\(/g) || []).length > 30 && /<td>\$\{esc\(row\.label\)\}<\/td>/.test(ui) && /row\.map\(\(c\) => `<td>\$\{esc\(c\)\}<\/td>`\)/.test(ui));
}

// ───────── El estado de cuenta en PDF por WhatsApp (pedido del usuario el 2026-11-30) ─────────
console.log('\nEstado de cuenta en PDF por WhatsApp (OIKOS > Mensajes)');
{
    const oik = read('finanzas/index.html'); const fin = read('finanzas.html'); const blo = read('finanzas-bloqueo.js'); const fnIndex = read('functions/index.js');
    const MT = require('../functions/src/rondas/meta-estado.js');
    yes('Mensajes trae el tercer tipo de mensaje: Estado de cuenta en PDF', /id="rem-mode-estado"[^>]*onclick|onclick="setReminderMode\('estado'\)" id="rem-mode-estado"/.test(oik) && oik.includes('id="rem-estado-box"') && oik.includes('id="rem-estado-prep"'));
    const tpl = MT.DEFAULT_TEMPLATES.estado;
    const asText = tpl.body.replace(/\{\{(\d+)\}\}/g, (_, n) => `{${tpl.params[Number(n) - 1]}}`);
    const own = (oik.match(/var REM_ESTADO_TEXT = '([^']+)';/) || [])[1];
    equal('sin la plantilla de Meta, el mensaje que acompana al PDF es el mismo texto de la plantilla estado_cuenta', own, asText);
    yes('{fecha} existe en los mensajes de OIKOS', /fecha: remTodayLabel\(\)/.test(oik) && oik.includes('(nombre|casa|saldo|cuotas|mora|condominio|fecha)'));
    yes('el PDF es el de la ventana Estado de cuenta (vista Cuotas pendientes): buildEcDuePdf lo arma y downloadEcDuePDF lo descarga', /function buildEcDuePdf\(dd\) \{/.test(oik) && /buildEcDuePdf\(dd\)\.save\(/.test(oik) && /const uri = buildEcDuePdf\(dd\)\.output\('datauristring'\);/.test(oik));
    yes('armar el PDF de otro residente deja la ventana como estaba (ecResidentId vuelve a lo de antes)', /function remEstadoPdfOf\(r\) \{\s*const prev = ecResidentId;[\s\S]{0,500}finally \{\s*ecResidentId = prev;/.test(oik));
    yes('los PDF suben antes de crear el envio y el envio va con su tanda', /bridge\.stage\(\{ batchId, files: chunk \}\)/.test(oik) && /bridge\.start\(\{ mode, items, filesBatch: batchId/.test(oik));
    yes('con el estado de cuenta no se ofrece Mi WhatsApp ni garita.app (no llevan archivos) y no se recuerda el tipo', /manualBox\.classList\.toggle\('hidden', estado\)/.test(oik) && /if \(garitaBox && estado\) garitaBox\.classList\.add\('hidden'\)/.test(oik) && /if \(next !== 'estado' && next !== 'marbete'\) \{ try \{ localStorage\.setItem\('sisdel_rem_modo'/.test(oik));
    yes('el puente de finanzas.html sube los archivos con stageReminderFiles', /stage: callServer\('stageReminderFiles'\)/.test(fin));
    yes('la funcion del servidor esta publicada en functions/index.js', /stageReminderFiles, controlReminderCampaign/.test(fnIndex));
    yes('el bloqueo pide ver estados de cuenta para el estado de cuenta en PDF (y oculta su opcion sin el)', /\[\/\^setReminderMode\\\('estado'\\\)\/, \['residentes_estado'\]\]/.test(blo) && /\[\/\^remEstadoSample\\\(\/, \['residentes_estado', 'marbete_general'\]\]/.test(blo) && /'#rem-mode-estado'\]\]/.test(blo) && /\[\['residentes_estado', 'marbete_general'\], \['#rem-estado-box', '#rem-estado-prep'\]\]/.test(blo));
    yes('todo lo de un residente se escapa o va con textContent en el recuadro (nombre, casa, mensaje)', /document\.getElementById\('rem-estado-who'\)\.textContent = /.test(oik) && /document\.getElementById\('rem-estado-preview'\)\.textContent = /.test(oik));
}

// ───────── Presupuesto anual y mensual de OIKOS (pedido del usuario el 2026-11-30) ─────────
// El modulo de Presupuesto de MULTISYS en OIKOS, anual y mensual: una linea por categoria y ano con sus 12 meses, semaforo de
// MULTISYS (verde hasta 70 %, amarillo hasta 100 %, rojo si se pasa), pantalla, tarjeta del tablero, aviso del Gasto y reporte
console.log('\nPresupuesto anual y mensual');
{
    const oik = read('finanzas/index.html'); const fin = read('finanzas.html'); const blo = read('finanzas-bloqueo.js'); const rules = read('firestore.rules');
    const fnIndex = read('functions/index.js'); const rp = read('reportes-ui.js');
    yes('tres privilegios: ver el presupuesto (pantalla), definirlo (reglas, sensible) y su reporte (pantalla), todos de Finanzas',
        P.itemOf('finanzas.presupuesto_ver').parent === 'finanzas.usar' && P.itemOf('finanzas.presupuesto_ver').enforce === 'pantalla'
        && P.itemOf('finanzas.presupuesto_editar').parent === 'finanzas.usar' && P.itemOf('finanzas.presupuesto_editar').enforce === 'reglas' && P.itemOf('finanzas.presupuesto_editar').sensitive === true
        && P.itemOf('finanzas.reportes_presupuesto').parent === 'finanzas.usar' && P.itemOf('finanzas.reportes_presupuesto').enforce === 'pantalla');
    yes('definir el presupuesto solo lo trae el administrador (autoRoles) y a cualquier otro hay que marcarselo a mano', P.has('admin', {}, 'finanzas.presupuesto_editar') && !P.has('operador', { 'finanzas.usar': true }, 'finanzas.presupuesto_editar') && P.has('operador', { 'finanzas.usar': true, 'finanzas.presupuesto_editar': true }, 'finanzas.presupuesto_editar') && P.explicitFor('finanzas.presupuesto_editar', 'operador') === true && !P.explicitFor('finanzas.presupuesto_editar', 'admin'));
    yes('ver el presupuesto y su reporte los trae el administrador, y el auditor financiero y el fiscalizador', P.has('admin', {}, 'finanzas.presupuesto_ver') && P.has('admin', {}, 'finanzas.reportes_presupuesto')
        && ['sys-auditor-financiero', 'sys-fiscalizador'].every((id) => { const keys = P.templateKeys(P.templateById(id)); return keys.includes('finanzas.presupuesto_ver') && keys.includes('finanzas.reportes_presupuesto') && !keys.includes('finanzas.presupuesto_editar'); }));
    yes('las reglas tienen su funcion generada y la coleccion finanzas_presupuestos (crear y cambiar con el privilegio, nunca borrar)',
        /function pFinanzasPresupuestoEditar\(c\)/.test(rules) && /match \/finanzas_presupuestos\/\{lineId\}/.test(rules) && /allow delete: if false/.test(rules.slice(rules.indexOf('match /finanzas_presupuestos/'), rules.indexOf('match /finanzas_presupuestos/') + 2400)) && /pFinanzasPresupuestoEditar\(condoId\)/.test(rules.slice(rules.indexOf('match /finanzas_presupuestos/'))));
    yes('la bitacora anota el presupuesto (auditBudgets) y esta publicada en functions/index.js', /finanzas_presupuestos/.test(read('functions/src/bitacora/entrada.js')) && /auditBudgets: audit\('finanzas_presupuestos'\)/.test(read('functions/src/bitacora/index.js')) && /auditBudgets/.test(fnIndex));
    yes('finanzas.html le da a OIKOS el presupuesto solo a quien puede verlo (con quien lo cambia) y carga sus dos scripts con la misma version', /SISDEL\.can\('finanzas\.presupuesto_ver'\)/.test(fin) && /window\.sisdelPresupuesto = SisdelFinanzasPresupuesto\.start\(/.test(fin) && /canEdit: SISDEL\.can\('finanzas\.presupuesto_editar'\)/.test(fin)
        && (fin.match(/sisdel-presupuesto\.js\?v=(\w+)/) || [])[1] && (fin.match(/sisdel-presupuesto\.js\?v=(\w+)/) || [])[1] === (fin.match(/finanzas-presupuesto\.js\?v=(\w+)/) || [])[1] && (oik.match(/sisdel-presupuesto\.js\?v=(\w+)/) || [])[1] === (fin.match(/sisdel-presupuesto\.js\?v=(\w+)/) || [])[1]);
    yes('OIKOS tiene su menu (oculto sin presupuesto), su pantalla anual y mensual y la tarjeta del tablero', /id="nav-budget" class="nav-item hidden/.test(oik) && oik.includes('id="view-budget"') && oik.includes('id="dash-budget"') && /id="bud-tab-month"/.test(oik) && /id="bud-tab-year"/.test(oik) && /if \(!sisdelBudgetApi\(\)\) document\.getElementById\('nav-budget'\)\.classList\.add\('hidden'\)/.test(oik) && /if \(v === 'budget'\) initBudget\(\);/.test(oik) && /renderBudgetDashboard\(\);   \/\/ SISDEL/.test(oik));
    yes('sus variables van sin valor inicial (el tablero las usa al arrancar, antes de llegar a esas lineas)', ['budView', 'budYear', 'budMonth', 'budUnsubscribe', 'budEdit', 'budRepView', 'budRepYear', 'budRepMonth'].every((v) => new RegExp(`var ${v};`).test(oik)) && !/\bvar bud\w+ = /.test(oik));
    yes('el semaforo es el de MULTISYS (verde, amarillo, rojo y sin presupuesto) y el amarillo tambien se pinta en la tabla, la impresion, el PDF y el Excel',
        /warn: 'bg-amber-300/.test(oik) && /warn: \['#fcd34d', '#1e293b'\]/.test(oik) && /warn: '#fcd34d'/.test(oik) && /warn: \{ bar: '#f59e0b'/.test(oik) && /STATUS_STYLE = \{ owed: 4, paid: 5, warn: 6 \}/.test(read('finanzas/sisdel-reportes.js')) && /Amarillo: atención/.test(oik));
    yes('editar el presupuesto: el total del año se reparte parejo en 12 meses, cada mes se escribe aparte, y cerrar con cambios sin guardar pregunta',
        /function budEditTotal\(i, v\)[\s\S]{0,300}SisdelPresupuesto\.splitYear\(v\)/.test(oik) && /function budEditMonth\(i, k, v\)/.test(oik) && /if \(id === 'modal-budget-edit'\) \{ if \(!budCanClose\(\)\) return; budEdit = null; \}/.test(oik) && /d\.api\.saveYear\(year, wanted\)/.test(oik) && /d\.api\.copyFrom\(from, year, pct\)/.test(oik));
    yes('lo que viene de la base (nombres de categoria) se escapa al pintarlo', /function budEsc\(v\)/.test(oik) && /\$\{budEsc\(r\.name\)\}/.test(oik) && /value="\$\{budEsc\(l\.name\)\}"/.test(oik) && /budEsc\(P\.MONTHS\[month - 1\]\)/.test(oik));
    yes('las columnas del acumulado del año se llaman por los meses que ya pasaron (Ene–Nov) y no "a la fecha", en la pantalla, el tablero y el reporte', /function budRangeLabel\(through\)/.test(oik) && /<th class="\$\{th\}">Presupuesto \$\{budEsc\(rng\)\}<\/th>/.test(oik) && /`Presupuesto \$\{rng\}`, `Gastado \$\{rng\}`, `% \$\{rng\}`/.test(oik) && /'Acumulado ' \+ budEsc\(budRangeLabel\(yearCmp\.through\)\)/.test(oik) && !/<th[^>]*>(Presupuesto|Gastado) a la fecha/.test(oik));
    yes('el Gasto avisa (sin impedir guardar) cuanto va del presupuesto del mes de la categoria', /id="exp-budget-hint"/.test(oik) && /function updateExpenseBudgetHint\(\)/.test(oik) && /oninput="filterExpCategories\(\); updateExpenseBudgetHint\(\)"/.test(oik) && /id="exp-amount" oninput="updateExpenseBudgetHint\(\)"/.test(oik) && /updateExpenseBudgetHint\(\);   \/\/ SISDEL: el presupuesto de la categoria elegida/.test(oik));
    yes('el reporte Gastos contra el presupuesto esta en la lista de OIKOS (despues de Gastos por periodo), en el panel Reportes y con su nombre, sus filtros y tres vistas',
        /id="rep-tab-budget"/.test(oik) && /budget: 'Gastos contra el presupuesto'/.test(oik) && /id="rep-budget-filters"/.test(oik) && /<option value="grid">Mes a mes<\/option>/.test(oik) && /else if \(currentReportKey === 'budget'\) currentReportData = buildBudgetReport\(\);/.test(oik) && /if \(key === 'budget'\) budRepPrepareFilters\(\);/.test(oik)
        && oik.indexOf('id="rep-tab-expense-cat"') < oik.indexOf('id="rep-tab-budget"') && oik.indexOf('id="rep-tab-budget"') < oik.indexOf('id="rep-tab-month-balance"') && /\{ id: 'budget', key: 'finanzas\.reportes_presupuesto'/.test(rp) && /\|budget\|/.test(fin));
    yes('el reporte pinta cada celda con su estado, trae su leyenda y sus textos propios, y sale por WhatsApp en su version corta', /statusText/.test(oik) && /\(d\.statusText && d\.statusText\[st\]\) \|\| SISDEL_STATUS_TEXT\[st\]/.test(oik) && /compact: \{ headers: \['Categoría', 'Presupuesto', 'Gastado', '% usado'\]/.test(oik));
    yes('el bloqueo de pantalla conoce la pantalla, el reporte y las acciones del presupuesto', /budget: \['presupuesto_ver'\]/.test(blo) && /'reportes_visitas', 'reportes_presupuesto', 'reportes_correcciones'\];/.test(blo) && /\[\/\^selectReport\\\('budget'\\\)\/, \['reportes_presupuesto'\]\]/.test(blo) && /\['presupuesto_editar'\], \['#btn-bud-edit'/.test(blo) && /\[\['reportes_presupuesto'\], \['#rep-tab-budget', '#rep-budget-filters'\]\]/.test(blo));
    yes('subieron las versiones de lo que cambio (sisdel-core.js y privilegios.js iguales en todas las paginas, reportes-ui.js, finanzas-bloqueo.js y finanzas-sync.js)', (() => {
        const pages = ['index.html', 'admin.html', 'garita.html', 'auditor.html', 'vecino.html', 'master.html', 'finanzas.html', 'rondin/index.html'];
        const vs = (file, name) => (read(file).match(new RegExp(name.replace('.', '\\.') + '\\?v=(\\w+)')) || [])[1];
        const core = pages.map((f) => vs(f, 'sisdel-core.js')); const priv = pages.map((f) => vs(f, 'privilegios.js'));
        return core.every((v) => v && v === core[0]) && priv.every((v) => v === core[0]) && vs('admin.html', 'reportes-ui.js') === vs('finanzas.html', 'reportes-ui.js') && vs('finanzas.html', 'finanzas-bloqueo.js') === vs('finanzas.html', 'finanzas-sync.js');
    })());
}

// ── Ningun pago ni gasto se pierde en silencio (2026-12-09) ──
// En Delco II (recibo 187) y en La Perla (recibo 74) se perdio un pago registrado pasada la medianoche con el formulario
// abierto desde antes: salia con la fecha de ayer, quien lo registro no podia cambiar la fecha y el pago se quitaba de la
// lista con un aviso que se iba solo, ya con su numero de recibo.
console.log('\nNingun pago ni gasto se pierde en silencio');
{
    const oikos = read('finanzas/index.html'), sync = read('finanzas-sync.js'), fin = read('finanzas.html');
    const fnSource = (name) => { const start = oikos.indexOf(`function ${name}(`); let depth = 0, k = oikos.indexOf('{', start); for (; k < oikos.length; k++) { if (oikos[k] === '{') depth++; else if (oikos[k] === '}' && --depth === 0) break; } return oikos.slice(start, k + 1); };
    // incomePayDate tal como esta en la pagina, con un formulario de mentira: el campo de la fecha y si este usuario lo ve
    const payDate = (field, shown, today = '2026-12-04') => {
        const alerts = [];
        const doc = { getElementById: (id) => (id === 'inc-date' ? field : id === 'inc-date-wrap' ? { shown } : null) };
        const win = { getComputedStyle: (el) => ({ display: el.shown ? 'block' : 'none' }) };
        const fn = new Function('document', 'window', 'localDayKey', 'alert', `${fnSource('incomePayDate')}\nreturn incomePayDate();`);
        return [fn(doc, win, () => today, (m) => alerts.push(m)), alerts.length];
    };
    const noon = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 12, 0, 0).toISOString(); };
    const field = (value, opened, touched) => ({ value, dataset: { opened, touched: touched ? '1' : '' } });
    equal('quien NO ve la fecha del pago registra siempre con la hora exacta, aunque el formulario se abriera ayer', [payDate(field('2026-12-03', '2026-12-03', false), false), payDate(field('2026-11-20', '2026-12-04', true), false), payDate(field('', '', false), false)], [[null, 0], [null, 0], [null, 0]]);
    equal('quien la ve y no la toco: si paso la medianoche con el formulario abierto, el pago es de hoy', payDate(field('2026-12-03', '2026-12-03', false), true), [null, 0]);
    equal('quien la ve y eligio otro dia (a mano o con la fecha del comprobante) lo conserva, a mediodia', [payDate(field('2026-12-03', '2026-12-03', true), true), payDate(field('2026-11-28', '2026-12-04', false), true)], [[noon('2026-12-03'), 0], [noon('2026-11-28'), 0]]);
    equal('hoy es la hora exacta; una fecha posterior a hoy no vale y se avisa', [payDate(field('2026-12-04', '2026-12-04', false), true), payDate(field('2026-12-06', '2026-12-04', true), true)], [[null, 0], [false, 1]]);
    yes('el formulario anota el dia en que se abrio y si alguien toco la fecha (a mano o al confirmar el comprobante)', /incDate\.dataset\.opened = incDate\.value; incDate\.dataset\.touched = '';/.test(oikos) && /id="inc-date" oninput="this\.dataset\.touched = '1'; checkIncomeDate\(\)"/.test(oikos) && /if \(canDate\) incDate\.dataset\.touched = '1';/.test(oikos) && /if \(el\.max !== today\) el\.max = today;/.test(oikos));
    yes('subir la boleta no es registrar: el aviso al confirmar lo dice y cerrar el Ingreso con una boleta sin registrar tambien', /Datos del comprobante confirmados\. Falta pulsar Registrar para guardar el pago\./.test(oikos) && /id === 'modal-income' && !window\.sisdelIncSaved && receiptSrc && receiptSrc\.inc/.test(oikos) && /el pago NO se registró\. Se cerró el formulario sin pulsar Registrar\./.test(oikos) && /if \(type === 'income'\) window\.sisdelIncSaved = true;/.test(oikos) && /window\.sisdelIncSaved = false;/.test(oikos));
    yes('la sincronizacion rescata el pago que solo tenia mal la fecha, antes de descartar nada', /const saved = kind === 'transactions' && hasId\(item\) && !synced\.transactions\.has\(docIdOf\(item\)\) \? salvagePayment\(item, can\) : null;/.test(sync) && /tell\(onFixed, \{ kind, items: fixed\.map/.test(sync) && sync.indexOf('salvagePayment(item, can) : null;') < sync.indexOf('revertRejected(kind, rejected);\n                report(kind, rejected'));
    yes('lo que se descarta se describe antes de devolver la lista a la de la nube, y se dice si era dinero', /const details = rejected\.map\(\(item\) => describe\(kind, item\)\);\s+revertRejected\(kind, rejected\);/.test(sync) && /tell\(onBlocked, \{ kind, count: rejected\.length, silent, items: details, money: /.test(sync));
    yes('un rechazo de la nube no frena a los demas movimientos del envio y se avisa una sola vez', /if \(denied && kind === 'transactions' && items\.length > 1\) \{/.test(sync) && /await writeTransactions\(\[item\], prevById\); saved\.push\(item\);/.test(sync) && /if \(told\.length\) tell\(onDenied, /.test(sync) && /deniedTold\.add\(key\)/.test(sync));
    yes('finanzas.html: un pago o un gasto que no se guardo sale en una ventana que se cierra a mano (X modal-close en su modal-header), con textContent', /<div class="modal-overlay" id="finLost" hidden role="alertdialog"/.test(fin) && /<div class="modal-header">\s*<h2 id="finLostTitle"><\/h2>\s*<button type="button" class="btn btn-ghost btn-icon modal-close" id="finLostClose"/.test(fin) && /#finLost\[hidden\] \{ display: none; \}/.test(fin) && /head\.textContent = lostWhat\(it\);/.test(fin) && !/finLost[A-Za-z]*'\)\.innerHTML/.test(fin));
    yes('finanzas.html: avisa lo descartado (con el privilegio que falto), la fecha corregida y el rechazo de la nube; deja rastro en el equipo y en _diag, sin la foto', /onBlocked: \(\{ count, silent, items \}\) => \{/.test(fin) && /NO quedó registrado/.test(fin) && /onFixed: \(\{ items \}\) => \{/.test(fin) && /onDenied: \(\{ items \}\) => \{/.test(fin) && /NO se guardó en la nube/.test(fin) && /page: 'finanzas-no-guardado'/.test(fin) && /sisdel_fin_no_guardados_/.test(fin) && /SisdelPrivilegios\.itemOf\(key\)/.test(fin) && !/receiptImg/.test(fin.slice(fin.indexOf('function logLost'), fin.indexOf('function showLost'))));
    yes('cerrar la pagina avisa tambien cuando quedo algo sin subir (no solo mientras se esta subiendo)', /if \(sync\.hasPending\(\) \|\| sync\.hasUnsynced\(\)\) \{ event\.preventDefault\(\); event\.returnValue = ''; \}/.test(fin) && /return \{ ready: hydrate\(\), hasPending, hasUnsynced, unsyncedMovements, whenSaved, checkNew, retry, waitIdle, dispose, store, pendingIsSafe \};/.test(sync));
    yes('_diag admite lo que anota el rastro (las mismas claves de siempre: sin reglas nuevas)', /request\.resource\.data\.keys\(\)\.hasOnly\(\['page', 'at', 'uid', 'role', 'condominioId', 'ms', 'net', 'ua'\]\)/.test(read('firestore.rules')) && /page: 'finanzas-no-guardado', at, uid: user \? user\.uid : null, role: session\.role \|\| null, condominioId: condoId,\s+ms: \{[^}]*\},\s+net: \{[^}]*\},\s+ua: /.test(fin));
    // Segunda etapa (2026-12-09): la nube confirma, aviso fijo, registro de intentos, control de recibos y "Aplicado a"
    const rules = read('firestore.rules'), block = read('finanzas-bloqueo.js'), rep = read('finanzas/sisdel-reportes.js'), recibo = read('finanzas/sisdel-recibo.js');
    yes('el comprobante y "Registrado" salen cuando la nube confirma: OIKOS espera a finanzas.html (sisdelSaved.when) y, si tarda, dice PENDIENTE',
        /sisdelAfterSaved\(tx, 'Registrado - Ref: ' \+ tx\.receiptNum/.test(oikos) && /if \(!sisdelSavedBridge\(\)\) \{ showToast\(doneText\); setTimeout\(\(\) => openVoucherOptions\(tx\.id\), 200\); return; \}/.test(oikos)
        && /if \(state === 'saved'\) \{\s+window\.savingTx = null; sisdelSavingHide\(\);\s+showToast\(cur\.text\);\s+setTimeout\(\(\) => openVoucherOptions\(cur\.id\), 200\);/.test(oikos)
        && /PENDIENTE: todavía NO está guardado en la nube/.test(oikos) && /no entregue el comprobante/.test(oikos)
        && /window\.sisdelSaved = \{\s+when: \(id, ms\) => sync\.whenSaved\(id, ms\)\.then\(/.test(fin) && /retry: \(\) => sync\.retry\(\),/.test(fin));
    yes('la sincronizacion dice que paso con cada movimiento (guardado, descartado, rechazado por la nube o pendiente) y nunca falla la espera',
        /function whenSaved\(id, timeoutMs = 12000\)/.test(sync) && /report\(kind, rejected\.filter\(hasId\)\.map\(docIdOf\), 'rejected'\)/.test(sync) && /, 'saved'\);/.test(sync) && /, 'denied'\);/.test(sync) && /finish\(outcomes\.get\(key\) === 'denied' \? 'denied' : 'pending'\)/.test(sync));
    yes('la ventana de espera tiene su X (cierra el aviso: el movimiento sigue subiendo y se avisa cuando la nube lo confirma)',
        /onclick="closeModal\('modal-saving'\)"[^>]*><i class="fas fa-times sisdel-x-md"><\/i>/.test(oikos) && /if \(id === 'modal-saving'\) \{ sisdelSavingClose\(\); return; \}/.test(oikos));
    yes('finanzas.html: aviso fijo arriba mientras haya un pago o gasto sin guardar en la nube, con Reintentar y Ver cuales',
        /id="unsyncedBanner"/.test(fin) && /id="btnUnsyncedRetry"/.test(fin) && /id="btnUnsyncedView"/.test(fin) && /const UNSYNCED_AFTER_MS = 8000;/.test(fin) && /MOVIMIENTOS SIN GUARDAR EN LA NUBE/.test(fin) && /No cierre esta página ni la sesión\./.test(fin));
    yes('finanzas.html: avisa si el reloj del equipo esta corrido 15 minutos o mas (las reglas rechazan un pago con la hora muy corrida)',
        /const clockSkewMinutes = \(localMs, serverMs\) =>/.test(fin) && /method: 'HEAD', cache: 'no-store'/.test(fin) && /logLost\('reloj'/.test(fin));
    yes('cada pago o gasto registrado anota en la nube lo que se intento guardar, aparte del movimiento y sin la foto',
        /txs\.push\(tx\); Store\.set\('transactions', txs\);\s+sisdelLogAttempt\(tx\);/.test(oikos) && /window\.sisdelIntentos = \{/.test(fin) && /kind: 'intento', type: tx\.type, amount: Number\(tx\.amount\) \|\| 0/.test(fin)
        && !/receiptImg/.test(fin.slice(fin.indexOf('window.sisdelIntentos = {'), fin.indexOf('// ── Aviso fijo'))) && /canReview: SISDEL\.can\('finanzas\.pagos_anular'\)/.test(fin));
    yes('reglas: finanzas_intentos solo se agrega (intento de quien usa Finanzas, revision de quien anula pagos), con quien y la hora del servidor',
        /match \/finanzas_intentos\/\{docId\} \{/.test(rules) && /d\.get\('byId', ''\) == request\.auth\.uid/.test(rules) && /d\.get\('serverAt', null\) == request\.time/.test(rules)
        && /d\.get\('kind', ''\) == 'revision' && \(isMaster\(\) \|\| pFinanzasPagosAnular\(condoId\)\)/.test(rules) && /docId == 'rev_' \+ string\(d\.n\)/.test(rules)
        && /allow create: if \(isMaster\(\) \|\| pFinanzasUsar\(condoId\)\) && attemptOk\(\);\s+allow update, delete: if false;/.test(rules));
    yes('Control de recibos: el calculo esta en sisdel-reportes.js y la ventana lo pinta con textContent (nada de la base se vuelve HTML)',
        /function receiptControl\(txs, opts\)/.test(rep) && ['receiptNumber', 'receiptControl'].every((name) => rep.slice(rep.lastIndexOf('return {')).includes(name)) && /<div id="modal-recibos"/.test(oikos) && /function paintReceiptControl\(\)/.test(oikos)
        && !/innerHTML/.test(oikos.slice(oikos.indexOf('function paintReceiptControl()'), oikos.indexOf('function receiptReviewAsk('))));
    yes('el tablero avisa en rojo de un recibo sin movimiento y Contabilidad trae el boton Control de recibos',
        /<div id="dash-recibos" class="hidden [^"]*" role="alert">/.test(oikos) && /paintReceiptAlert\(\);       \/\/ SISDEL/.test(oikos) && /id="btn-recibos" onclick="openReceiptControl\(\)"/.test(oikos)
        && /if \(!window\.sisdelReceiptNotes\) \{ box\.classList\.add\('hidden'\); loadReceiptNotes\(\); return; \}/.test(oikos));
    yes('el bloqueo de pantalla: el control de recibos lo ve quien ve todos los movimientos (reportes_libro)',
        /\[\/\^\(openReceiptControl\|receiptControlRefresh\|receiptControlMore\|receiptReviewAsk\)\\\(\/, \['reportes_libro'\]\]/.test(block) && /'#btn-recibos', '#dash-recibos', '#modal-recibos'/.test(block));
    yes('"Aplicado a": el Ingreso dice a que se aplicara el pago y avisa si el concepto nombra otro mes; el comprobante y el detalle dicen a que se aplico',
        /function applied\(paid\)/.test(recibo) && /function monthMismatch\(concept, paid\)/.test(recibo) && /id="inc-bal-applied"/.test(oikos) && /id="inc-apply-choice" class="hidden [^"]*" role="alert"/.test(oikos)
        && /paintIncApplied\(\);  \/\/ SISDEL/.test(oikos) && /id="inc-concept-custom" rows="2" maxlength="300" oninput="paintIncApplied\(\)"/.test(oikos) && /id="voucher-opts-applied"/.test(oikos)
        && /isInc && tx\.alloc && !tx\.allocTo \? allocLinesOf\(tx\.alloc\) : \(isInc \? \(\(\) => \{/.test(oikos) && /class="tx-applied /.test(oikos) && /el\.textContent = text;/.test(oikos));
    {
        // Las versiones solo suben: con cada cambio posterior la prueba sigue valiendo
        const v = (src, file) => (src.match(new RegExp(file.replace(/[.]/g, '\\.') + '\\?v=(\\d{8}[a-z])')) || [])[1] || '';
        yes('las versiones de lo que cambio subieron juntas', v(fin, 'finanzas-sync.js') >= '20261210a' && v(fin, 'finanzas-bloqueo.js') === v(fin, 'finanzas-sync.js') && v(oikos, 'sisdel-reportes.js') >= '20261210a' && v(oikos, 'sisdel-recibo.js') >= '20261209d');
    }
    // 2026-12-10 ("esos errores se deben corregir en automatico, no mostrarlos")
    {
        const sub = oikos.slice(oikos.indexOf('function handleTransactionSubmit('), oikos.indexOf('// ========== SISDEL: CONTROL DE RECIBOS'));
        const sync = read('finanzas-sync.js');
        yes('antes de numerar el recibo, OIKOS pregunta si la nube aceptara el movimiento; si no, avisa y NO gasta el numero',
            sub.indexOf('sisdelCheckMovement({') > 0 && sub.indexOf('sisdelCheckMovement({') < sub.indexOf('History.push();') && sub.indexOf('History.push();') < sub.indexOf('getNextReceiptNumber(')
            && /No se usó ningún número de recibo/.test(sub) && /function sisdelCheckMovement\(tx\)/.test(oikos));
        yes('finanzas.html responde esa pregunta con lo mismo que decide la subida (checkNew: privilegios y el rescate de la fecha)',
            /function checkNew\(item\) \{[\s\S]{0,400}movementNeeds\(item, null\)[\s\S]{0,200}salvagePayment\(item, can\)/.test(sync) && /whenSaved, checkNew, retry/.test(sync)
            && /check\(tx\) \{[\s\S]{0,200}sync\.checkNew\(tx\)[\s\S]{0,200}lostWhy\(found\)/.test(fin));
        yes('el Control de recibos corrige solo lo que ya se registro con otro numero: en verde, sin boton ni aviso rojo, y la fila dice con cual',
            /state: review \? 'revisado' : fix \? 'corregido' : 'falta'/.test(rep) && /alert: counts\.missing \+ lost\.length/.test(rep) && /c\.id = 'rc-fixed';/.test(oikos)
            && /corregido: \['Corregido solo', /.test(oikos) && /'El mismo pago se registró como ' \+ r\.fix\.tx\.ref/.test(oikos) && /\['Revisados o corregidos', k\.reviewed \+ \(k\.fixed \|\| 0\)/.test(oikos));
    }
    yes('el programa que revisa los recibos de todos los condominios solo lee y usa el mismo calculo', /R\.receiptControl\(txs, \{/.test(read('scripts/auditar-recibos.mjs')) && !/\.(set|update|delete|create)\(/.test(read('scripts/auditar-recibos.mjs')));
}

// Bancos: movimientos anteriores a la cuenta y boleta y factura en el libro (pedido del usuario el 2026-12-15 con Delco II)
console.log('\nBancos: movimientos anteriores a la cuenta, boleta y factura');
{
    const oikos = read('finanzas/index.html');
    const fin = read('finanzas.html');
    const rules = read('firestore.rules');
    const bridge = read('finanzas-bancos.js');
    yes('el libro tiene Fecha, Recibo, Detalle, No. de boleta, Depositado, No. de factura, Gastado y Saldo (pantalla y salidas)',
        /<th[^>]*>No\. de boleta<\/th><th[^>]*>Depositado<\/th><th[^>]*>No\. de factura<\/th><th[^>]*>Gastado<\/th>/.test(oikos)
        && oikos.includes("headers: ['Fecha', 'Recibo', 'Detalle', 'No. de boleta', 'Depositado', 'No. de factura', 'Gastado', 'Saldo']"));
    yes('el boton y la ventana de movimientos anteriores, con su motivo y lo que entraria', oikos.includes('id="btn-bank-history"') && oikos.includes('id="modal-bank-history"')
        && oikos.includes('id="bank-hist-reason"') && /function bankHistoryPreview\(\)/.test(oikos) && /api\.setHistory\(account\.id, \{ from, reason(, rule)? \}\)/.test(oikos));
    yes('la ventana tiene su X de cerrar arriba a la derecha', /id="modal-bank-history"[\s\S]{0,800}fa-times sisdel-x-lg/.test(oikos));
    yes('el puente guarda la fecha con motivo, quien y cuando', /async function setHistory\(id, data\)/.test(bridge) && /historyChangedBy: who\.uid/.test(bridge) && /setHistory, addMovement/.test(bridge));
    yes('las reglas piden el privilegio de cuentas, la fecha AAAA-MM-DD, el motivo, la hora y quien', /function bankHistoryOk\(d\)/.test(rules) && /'historyFrom', 'historyRule', 'historyReason', 'historyChangedAt', 'historyChangedBy', 'historyChangedByName'\]\)\s*\n\s*\|\| bankHistoryOk\(request\.resource\.data\)/.test(rules));
    yes('abrir una cuenta igual a otra pregunta antes (Delco II abrio dos con un segundo de diferencia)', /Ya hay una cuenta igual:/.test(oikos) && /if \(button\.disabled\) return;/.test(oikos));
    yes('el saldo de inicio cuenta desde el dia en que empieza el libro', /SisdelBancos\.startDay\(account, \{ dayKey: localDayKey \}\)/.test(oikos) && /openingFromToday\(amount, x\.account, x\.data, \{ dayKey: localDayKey \}\)/.test(oikos));
    yes('las versiones subieron juntas', /sisdel-bancos\.js\?v=20261216a/.test(oikos) && /finanzas-bancos\.js\?v=20261215b/.test(fin) && /finanzas-sync\.js\?v=20261231a/.test(fin) && /finanzas-bloqueo\.js\?v=20261231a/.test(fin));
    yes('la ventana elige que entra (pagos, gastos, solo lo registrado en Finanzas, solo con foto) y lo guarda con la regla',
        ['bank-hist-in', 'bank-hist-out', 'bank-hist-manual', 'bank-hist-photo'].every((id) => oikos.includes('id="' + id + '"')) && /api\.setHistory\(account\.id, \{ from, reason, rule \}\)/.test(oikos)
        && /historyRule = \{ income: r\.income !== false/.test(bridge) && /'historyRule', \{\}\)\.keys\(\)\.hasOnly\(\['income', 'expense', 'manualOnly', 'withPhoto'\]\)/.test(rules));
}

console.log('\nHistorial de nombres del residente (2026-12-16)');
{
    const oikos = read('finanzas/index.html');
    const fin = read('finanzas.html');
    yes('Editar residente: boton Historial de nombres junto al nombre y Propietarios anteriores junto al propietario', oikos.includes('id="res-name-history-btn" onclick="openNameHistory(\'name\')"') && oikos.includes('id="res-owner-history-btn" onclick="openNameHistory(\'propietario\')"')
        && oikos.includes('id="res-name-history-count"') && oikos.includes('id="res-owner-history-count"'));
    yes('al escribir otro nombre (o propietario) avisa que el de antes pasara al historial', oikos.includes('oninput="resMirrorOwner(); resNameChangeNote()"') && oikos.includes('oninput="resOwnerMirror = false; resNameChangeNote()"')
        && oikos.includes('id="res-name-change-note"') && oikos.includes('id="res-owner-change-note"') && /pasará al historial de nombres anteriores/.test(oikos));
    yes('la ventana: nombres anteriores del residente y propietarios anteriores, todo escapado, encima del formulario', oikos.includes('id="modal-name-history" class="fixed inset-0 z-[70]') && /function openNameHistory\(first\)/.test(oikos)
        && /\$\{bankEsc\(x\.name\)\}/.test(oikos) && /bankEsc\(x\.newName\)/.test(oikos) && /bankEsc\(x\.byName\)/.test(oikos));
    yes('la busqueda de residentes tambien encuentra el nombre anterior', /nameHistoryText\(r\.id\)\]; \}/.test(oikos));
    yes('el boton sale solo al editar un residente que ya existe (uno nuevo no)', /paintResNameHistory\(\);   \/\/ SISDEL: el boton Historial de nombres con cuantos tiene/.test(oikos) && /residentBeingEditedId = null;\s*paintResNameHistory\(\);/.test(oikos));
    yes('finanzas.html da el historial solo con Ver residentes (y leer Finanzas o ver usuarios, lo que piden las reglas)', /window\.sisdelNameHistory = null;/.test(fin)
        && /SISDEL\.can\('finanzas\.residentes_ver'\) && \(SISDEL\.can\('finanzas\.ver'\) \|\| SISDEL\.can\('usuarios\.ver'\)\)/.test(fin) && /collection\('historial_nombres'\)/.test(fin));
}

// ───────── Marbete general del propietario (pedido del usuario el 2026-12-31) ─────────
console.log('\nMarbete general del propietario (sin placas; al leerlo, solo un nombre, un apellido y el lote)');
{
    const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    const oik = read('finanzas/index.html'), fin = read('finanzas.html'), gar = read('garita.html'), core = read('sisdel-core.js'), rules = read('firestore.rules'), blo = read('finanzas-bloqueo.js');
    const lector = read('lector-codigos.js'), srv = read('functions/src/recordatorios-core.js');
    const it = P.itemOf('finanzas.marbete_general');
    yes('el privilegio: accion de "Usar el Sistema Financiero", de reglas, sensible; solo lo trae el administrador (a los demas se les marca)',
        !!it && it.parent === 'finanzas.usar' && it.enforce === 'reglas' && it.sensitive === true && JSON.stringify(it.autoRoles) === '["admin"]' && P.explicitFor('finanzas.marbete_general', 'operador') && !P.explicitFor('finanzas.marbete_general', 'admin'));
    yes('las reglas: lo leen la garita (ver vehiculos), quien lo genera y el propio vecino; lo crea y corrige quien tiene el privilegio; nadie lo borra',
        /match \/marbetes_generales\/\{code\} \{[\s\S]{0,700}pVehiculosVer\(condoId\)[\s\S]{0,200}pFinanzasMarbeteGeneral\(condoId\)[\s\S]{0,200}resource\.data\.userId == request\.auth\.uid\);[\s\S]{0,200}ownerMarbeteNewOk\(condoId, code\);[\s\S]{0,200}ownerMarbeteUpdateOk\(\);\s*allow delete: if false;/.test(rules));
    yes('un codigo nuevo: el id es el codigo (PRO + 9), del condominio, activo, con quien lo creo; una correccion no cambia el residente ni vuelve a activar uno anulado',
        /d\.code == code && d\.condominioId == condoId/.test(rules) && /d\.active == true/.test(rules) && /d\.createdById == request\.auth\.uid/.test(rules)
        && /affectedKeys\(\)\.hasOnly\(\['label', 'unit', 'labelManual', 'active'/.test(rules) && /d\.active == false \|\| resource\.data\.active == true/.test(rules));
    yes('el nucleo lo lee por su id, solo con el formato del codigo', /async function getOwnerMarbete\(qrCode, condominioId\) \{[\s\S]{0,400}OWNER_CODE_RE\.test\(code\)[\s\S]{0,200}sub\(scope, 'marbetes_generales'\)\.doc\(code\)\.get\(SERVER\)/.test(core) && /getVehicleByQR, getOwnerMarbete, deleteVehicle/.test(core));
    yes('la garita lo busca antes que lo demas (una lectura) y solo en su condominio', /if \(\/\^PRO\[A-HJKMNP-Z2-9\]\{9\}\$\/\.test\(String\(code \|\| ''\)\.trim\(\)\.toUpperCase\(\)\)\) \{\s*const owner = await SISDEL\.getOwnerMarbete\(code, condoId\);\s*return owner && owner\.condominioId === condoId \? \{ obj: owner, type: 'owner' \} : null;/.test(gar));
    const model = gar.slice(gar.indexOf("if (type === 'owner') {\n                        // Marbete general del propietario (pedido"), gar.indexOf("if (type === 'vehicle') {\n                        const resident = await SISDEL.getUserById(obj.userId);\n                        if (!resident"));
    yes('la tarjeta del escaner: PROPIETARIO en azul con el nombre corto y el lote, sin la fase, el vehiculo ni si esta al dia; uno reemplazado dice NO VALIDO',
        model.length > 100 && /tone: 'owner'/.test(model) && /word: 'PROPIETARIO'/.test(model) && /name: shortName, plate: lot, info: 'Marbete general'/.test(model) && !/paymentStatus|faseText|obj\.brand/.test(model)
        && /bad\('NO VÁLIDO'/.test(model) && /\.lov-card\.owner \.lov-medal/.test(gar) && /\.cg-medal\.owner/.test(gar));
    yes('el registro de accesos guarda lo mismo que se ve (nombre corto y lote), sin mora; la ultima lectura no guarda mas datos',
        /if \(type === 'owner'\) \{\s*\/\/ Marbete general del propietario: el registro guarda lo mismo que se ve[\s\S]{0,200}outcome: 'autorizado', moroso: false[\s\S]{0,100}name: obj\.label \|\| ''/.test(gar) && /owner: \['id', 'code', 'userId', 'label', 'unit'\]/.test(gar));
    yes('la camara del telefono y el codigo escrito tambien: PROPIETARIO IDENTIFICADO, solo el nombre y el lote', /title\.textContent = 'PROPIETARIO IDENTIFICADO'/.test(gar) && /<p><strong>Propietario:<\/strong> \$\{esc\(shortName\)\}<\/p><p><strong>Lote:<\/strong> \$\{esc\(obj\.unit \|\| 'N\/A'\)\}<\/p>/.test(gar));
    yes('el lector reconoce el codigo metido entre otras letras', /const p = run\.lastIndexOf\('PRO'\);\s*if \(p >= 0 && run\.length - p >= 12\) out\.push\(run\.slice\(p, p \+ 12\)\);/.test(lector));
    yes('el puente de finanzas.html solo existe con el privilegio y nunca borra (reemplazar deja el anterior con active false)',
        /window\.sisdelOwnerMarbetes = null;\s*if \(session\.role === 'master' \|\| SISDEL\.can\('finanzas\.marbete_general'\)\)/.test(fin) && /active: false, revokedAt: at/.test(fin) && !/marbetes_generales[\s\S]{0,3000}\.delete\(\)/.test(fin.slice(fin.indexOf('window.sisdelOwnerMarbetes = null'), fin.indexOf('window.sisdelOwnerMarbetes = null') + 9000)));
    yes('OIKOS: "Marbete general" en el menu de cada residente, con su ventana (generar, nombre, otro codigo, imprimir, PDF y WhatsApp)',
        /onclick="openOwnerMarbete\(this\.dataset\.id\)"/.test(oik) && oik.includes('id="modal-owner-marbete"') && ['openOwnerMarbete', 'ownerMarbeteGenerate', 'ownerMarbeteSaveName', 'ownerMarbeteReplace', 'ownerMarbetePrint', 'ownerMarbetePDF', 'ownerMarbeteWhatsApp'].every((f) => oik.includes(`function ${f}(`)));
    yes('el nombre sale del propietario (o del residente) con un nombre y un apellido', /const owner = String\(r\.propietario \|\| ''\)\.trim\(\) \|\| String\(r\.name \|\| ''\);\s*return \{ userId: String\(r\.id\), label: SisdelReportesOikos\.ownerShortName\(owner\)/.test(oik));
    yes('la tarjeta impresa: sin placas, el lote en una franja AMBAR, "Marbete general" y el nombre corto (pantalla, impresion y PDF)',
        /if \(x && x\.kind === 'owner'\) \{[\s\S]{0,300}ownerBandText\(x\.unit\)/.test(oik) && /function ownerBandText\(unit\) \{[\s\S]{0,200}'LOTE ' \+ u;/.test(oik) && /\.mbc\.owner \.mbc-band\{background:#fbbf24/.test(oik) && /if \(owner\) doc\.setFillColor\(251, 191, 36\)/.test(oik) && /owner \? 'MARBETE GENERAL' : 'MARBETE VEHICULAR'/.test(oik));
    const MT = require('../functions/src/rondas/meta-estado.js');
    const tpl = MT.DEFAULT_TEMPLATES.marbete;
    const asText = tpl.body.replace(/\{\{(\d+)\}\}/g, (_, n) => `{${tpl.params[Number(n) - 1]}}`);
    equal('Mensajes masivos: sin la plantilla de Meta, el texto que acompana al marbete es el mismo de la plantilla marbete_sin_placas_de_vehiculos', (oik.match(/var REM_MARBETE_TEXT = '([^']+)';/) || [])[1], asText);
    yes('Mensajes masivos: el cuarto tipo "Marbete general en PDF" solo con el privilegio; crea los codigos que faltan, arma el PDF de cada uno y envia con su tipo',
        /onclick="setReminderMode\('marbete'\)" id="rem-mode-marbete"/.test(oik) && /mode === 'marbete' && ownerMarbeteBridge\(\)/.test(oik) && /async function remPdfOf\(r\) \{ return currentRemMode === 'marbete' \? remMarbetePdfOf\(r\) : remEstadoPdfOf\(r\); \}/.test(oik)
        && /if \(mode === 'marbete'\) \{\s*paintRemEstadoPrep\('Generando los códigos de los marbetes que faltan\.\.\.', 3\);\s*if \(!\(await remMarbeteEnsure\(list\)\)\)/.test(oik) && /bridge\.start\(\{ mode, items, filesBatch: batchId/.test(oik)
        && oik.includes('function remMarbetePrintAll(') && oik.includes('id="rem-marbete-print"'));
    yes('el bloqueo de pantalla pide el privilegio para todo eso', /\[\/\^\(openOwnerMarbete\|ownerMarbeteGenerate\|ownerMarbeteRefresh\|ownerMarbeteSaveName\|ownerMarbeteReplace\|ownerMarbetePrint\|ownerMarbetePDF\|ownerMarbeteWhatsApp\|remMarbetePrintAll\)\\\(\/, \['marbete_general'\]\]/.test(blo)
        && /\[\/\^setReminderMode\\\('marbete'\\\)\/, \['marbete_general'\]\]/.test(blo) && /\[\['marbete_general'\], \['#residents-table-body \.dropdown button\[onclick\^="openOwnerMarbete\("\]', '#modal-owner-marbete', '#rem-mode-marbete', '#rem-marbete-print'\]\]/.test(blo));
    yes('el servidor manda el marbete como el estado de cuenta (mode marbete, su archivo y su plantilla)', /const modeOf = \(m\) => \(m === 'varios' \|\| m === 'estado' \|\| m === 'marbete' \? m : 'mora'\);/.test(srv) && /const isPdfMode = \(m\) => m === 'estado' \|\| m === 'marbete';/.test(srv) && /marbete: whatsapp\.templateFor\(config, 'marbete'\)/.test(srv));
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
