// Pruebas del historial de alertas de panico atendidas de la Central de Monitoreo (panico-historial.js), sin emuladores:
// fechas en hora de Guatemala, rangos de "Buscar por fechas", lo que se pinta de cada alerta, los filtros (estado, pruebas del vecino y
// busqueda inteligente), la cifra de hoy, la mezcla con lo que llega en vivo, que todo lo escrito por otros se escape, y lo que debe tener
// garita.html. La ventana de verdad se prueba en Chrome con test-panico-historial-navegador.mjs.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const H = require('../panico-historial.js');
const B = require('../sisdel-busqueda.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let passed = 0;
const failures = [];
function yes(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => yes(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);

console.log('\nFechas en hora de Guatemala');
equal('el dia empieza a las 06:00 UTC', H.dayStartIso('2026-11-30'), '2026-11-30T06:00:00.000Z');
equal('el dia siguiente', H.nextDayIso('2026-11-30'), '2026-12-01T06:00:00.000Z');
equal('fin de ano', H.nextDayIso('2026-12-31'), '2027-01-01T06:00:00.000Z');
equal('una fecha que no existe no da rango', H.dayStartIso('2026-02-30'), null);
equal('las 05:59 UTC todavia son el dia anterior', H.dayKey('2026-11-30T05:59:00.000Z'), '2026-11-29');
equal('fecha y hora en 12 horas (manana)', H.stampLabel('2026-11-30T16:35:00.000Z'), '30/11/2026 10:35 a. m.');
equal('medianoche', H.stampLabel('2026-11-30T06:05:00.000Z'), '30/11/2026 12:05 a. m.');
equal('mediodia', H.stampLabel('2026-11-30T18:00:00.000Z'), '30/11/2026 12:00 p. m.');
equal('sin fecha', H.stampLabel(''), 'Sin fecha');
equal('el mismo dia: solo la hora', H.whenLabel('2026-11-30T16:40:00.000Z', '2026-11-30T16:35:00.000Z'), 'a las 10:40 a. m.');
equal('otro dia: con la fecha', H.whenLabel('2026-12-01T07:10:00.000Z', '2026-11-30T16:35:00.000Z'), 'el 01/12/2026 1:10 a. m.');
equal('hoy', H.todayKey(Date.parse('2026-11-30T05:00:00.000Z')), '2026-11-29');
equal('tiempo: menos de un minuto', H.durationLabel(40000), 'menos de 1 min');
equal('tiempo: minutos', H.durationLabel(3 * 60000 + 59000), '3 min');
equal('tiempo: horas', H.durationLabel(65 * 60000), '1 h 05 min');
equal('tiempo: horas justas', H.durationLabel(120 * 60000), '2 h');
equal('tiempo: dias', H.durationLabel(3 * 86400000), '3 días');
equal('tiempo negativo no se dice', H.durationLabel(-5), '');

console.log('\nBuscar por fechas');
const NOW = Date.parse('2026-11-30T18:00:00.000Z');
equal('sin fechas: sin limites', H.rangeOf('', '', NOW), { start: null, end: null, label: '' });
equal('un rango', H.rangeOf('2026-11-01', '2026-11-15', NOW), { start: '2026-11-01T06:00:00.000Z', end: '2026-11-16T06:00:00.000Z', label: 'Del 01/11/2026 al 15/11/2026' });
equal('un solo dia', H.rangeOf('2026-11-20', '2026-11-20', NOW).label, 'Del 20/11/2026');
equal('solo desde', H.rangeOf('2026-11-20', '', NOW), { start: '2026-11-20T06:00:00.000Z', end: null, label: 'Desde el 20/11/2026' });
equal('solo hasta', H.rangeOf('', '2026-11-20', NOW), { start: null, end: '2026-11-21T06:00:00.000Z', label: 'Hasta el 20/11/2026' });
yes('desde despues de hasta: error', /posterior/.test(H.rangeOf('2026-11-20', '2026-11-10', NOW).error || ''));
yes('desde en el futuro: error', /todav/.test(H.rangeOf('2026-12-05', '', NOW).error || ''));
yes('una fecha mal escrita: error', /v[aá]lida/.test(H.rangeOf('2026-13-01', '', NOW).error || ''));

console.log('\nLo que se pinta de cada alerta');
const base = { id: 'a1', source: 'vecino', userId: 'u1', userName: 'Ana Núñez', casa: 'Lote A012', phone: '5555-1234', lat: 14.634912, lng: -90.506871, accuracy: 12, createdAt: '2026-11-30T16:35:00.000Z' };
const attended = H.rowOf({ ...base, status: 'ATTENDED', attendedByName: 'Pedro Ramírez', attendedAt: '2026-11-30T16:38:10.000Z', notes: 'Se envió la patrulla' });
equal('atendida: estado', attended.status.label, 'Atendida');
equal('atendida: quien y a los cuantos minutos', attended.lines, ['Atendió Pedro Ramírez a las 10:38 a. m. (a los 3 min)']);
equal('fecha y hora de la alerta', attended.when, '30/11/2026 10:35 a. m.');
equal('nombre, tipo y lote', [attended.name, attended.kind, attended.casa], ['Ana Núñez', 'Vecino', 'Lote A012']);
equal('telefono para llamar', attended.tel, 'tel:55551234');
equal('mapa con la precision del GPS', [attended.location.url, attended.location.note, attended.location.coords], ['https://www.google.com/maps?q=14.634912,-90.506871', '±12 m', '14.63491, -90.50687']);
equal('observaciones', attended.notes, 'Se envió la patrulla');
const resolved = H.rowOf({ ...base, status: 'RESOLVED', attendedByName: 'Pedro Ramírez', attendedAt: '2026-11-30T16:36:00.000Z', resolvedByName: 'Luis Gómez', resolvedAt: '2026-11-30T17:40:00.000Z', notes: 'Falsa alarma' });
equal('resuelta: quien la atendio y quien la cerro', resolved.lines, ['Atendió Pedro Ramírez a las 10:36 a. m. (a los 1 min)', 'Cerró Luis Gómez a las 11:40 a. m.']);
const resolvedDirect = H.rowOf({ ...base, status: 'RESOLVED', resolvedByName: 'Luis Gómez', resolvedAt: '2026-11-30T16:45:00.000Z' });
equal('cerrada sin pasar por atendida: el tiempo va con quien la cerro', resolvedDirect.lines, ['Cerró Luis Gómez a las 10:45 a. m. (a los 10 min)']);
const nextDay = H.rowOf({ ...base, createdAt: '2026-12-01T05:50:00.000Z', status: 'ATTENDED', attendedByName: 'Pedro', attendedAt: '2026-12-01T06:20:00.000Z' });
equal('atendida al dia siguiente: con la fecha', nextDay.lines, ['Atendió Pedro el 01/12/2026 12:20 a. m. (a los 30 min)']);
const cancelled = H.rowOf({ ...base, status: 'CANCELLED', cancelledAt: '2026-11-30T16:36:00.000Z' });
equal('cancelada por el vecino', [cancelled.status.label, cancelled.lines], ['Cancelada por el vecino', ['El vecino la canceló a las 10:36 a. m.']]);
const guard = H.rowOf({ id: 'g1', source: 'guardia', userName: 'Pedro Ramírez', casa: 'Ronda', phone: '', lat: null, lng: null, status: 'ATTENDED', createdAt: base.createdAt });
equal('alerta de un guardia sin GPS ni telefono', [guard.kind, guard.location.text, guard.location.url, guard.phone, guard.tel], ['Guardia', 'Sin GPS', '', '', '']);
equal('GPS aproximado', H.rowOf({ ...base, status: 'ATTENDED', accuracy: 850 }).location.note, '±850 m (aproximada)');
equal('coordenadas que no son numeros no hacen mapa', H.rowOf({ ...base, status: 'ATTENDED', lat: '14.6', lng: '-90.5' }).location.url, '');
equal('etiquetas: prueba, QR y avisos por WhatsApp', H.rowOf({ ...base, status: 'RESOLVED', simulacro: true, via: 'qr', whatsapp: { sent: true, recipients: [{ exito: true }, { exito: false }, { exito: true }] } }).tags,
    ['Prueba del vecino (todo sin novedad)', 'Desde el QR de pánico', 'Avisos por WhatsApp: 2 de 3']);
equal('el motivo si no salio el WhatsApp', H.rowOf({ ...base, status: 'ATTENDED', whatsapp: { sent: false, reason: 'WhatsApp sin configurar' } }).tags, ['WhatsApp: WhatsApp sin configurar']);
equal('un telefono corto no se llama', H.telHref('1234'), '');

console.log('\nFiltros');
const iso = (h) => new Date(Date.parse('2026-11-30T18:00:00.000Z') - h * 3600000).toISOString();
const list = [
    { id: 'x1', status: 'ACTIVE', userName: 'Activa Uno', createdAt: iso(0) },
    { id: 'x2', status: 'ATTENDED', userName: 'Ana Núñez', casa: 'A012', phone: '5555-1234', createdAt: iso(1) },
    { id: 'x3', status: 'RESOLVED', userName: 'Bruno Pérez', casa: 'B003', notes: 'Se reviso el lote', resolvedByName: 'Luis Gómez', createdAt: iso(2) },
    { id: 'x4', status: 'CANCELLED', userName: 'Carla Ruiz', casa: 'C001', createdAt: iso(3) },
    { id: 'x5', status: 'RESOLVED', userName: 'Ana Núñez', casa: 'A012', simulacro: true, createdAt: iso(4) },
    { id: 'x6', status: 'RESOLVED', userName: 'Diego Sosa', casa: 'D020', attendedByName: 'Pedro Ramírez', createdAt: iso(30) }
];
const ids = (l) => l.map((a) => a.id);
equal('por defecto: atendidas y resueltas, sin pruebas ni activas ni canceladas, de la mas nueva a la mas vieja', ids(H.pick(list, {}, B)), ['x2', 'x3', 'x6']);
equal('solo resueltas', ids(H.pick(list, { show: 'resueltas' }, B)), ['x3', 'x6']);
equal('atendidas sin cerrar', ids(H.pick(list, { show: 'abiertas' }, B)), ['x2']);
equal('canceladas por el vecino', ids(H.pick(list, { show: 'canceladas' }, B)), ['x4']);
equal('todas menos las que esperan', ids(H.pick(list, { show: 'todas' }, B)), ['x2', 'x3', 'x4', 'x6']);
equal('con las pruebas del vecino', ids(H.pick(list, { tests: true }, B)), ['x2', 'x3', 'x5', 'x6']);
equal('pruebas ocultas que se cuentan', H.hiddenTests(list, {}), 1);
equal('con las pruebas a la vista no hay ocultas', H.hiddenTests(list, { tests: true }), 0);
equal('busqueda sin acentos ni mayusculas', ids(H.pick(list, { search: 'nunez' }, B)), ['x2']);
equal('busqueda por lote', ids(H.pick(list, { search: 'b003' }, B)), ['x3']);
equal('busqueda por telefono', ids(H.pick(list, { search: '1234' }, B)), ['x2']);
equal('busqueda por quien la atendio', ids(H.pick(list, { search: 'pedro' }, B)), ['x6']);
equal('busqueda por observacion', ids(H.pick(list, { search: 'revisó' }, B)), ['x3']);
equal('busqueda que conserva el orden por fecha', ids(H.pick(list, { search: 'a', tests: true }, B)).length > 0, true);
equal('sin el modulo de busqueda: cada palabra en algun campo', ids(H.pick(list, { search: 'NUÑEZ a012' }, null)), ['x2']);
equal('un estado desconocido vuelve al de siempre', ids(H.pick(list, { show: 'nada' }, B)), ['x2', 'x3', 'x6']);

console.log('\nLa cifra de hoy y lo que llega en vivo');
const today = [
    { id: 't1', status: 'ATTENDED', createdAt: '2026-11-30T15:00:00.000Z' },
    { id: 't2', status: 'RESOLVED', createdAt: '2026-11-30T07:00:00.000Z' },
    { id: 't3', status: 'ACTIVE', createdAt: '2026-11-30T15:30:00.000Z' },
    { id: 't4', status: 'RESOLVED', simulacro: true, createdAt: '2026-11-30T15:40:00.000Z' },
    { id: 't5', status: 'CANCELLED', createdAt: '2026-11-30T15:50:00.000Z' },
    { id: 't6', status: 'RESOLVED', createdAt: '2026-11-30T05:00:00.000Z' }
];
equal('hoy: solo las de verdad ya atendidas de hoy (Guatemala)', H.countToday(today, NOW), 2);
const merged = H.merge([{ id: 'a', status: 'ATTENDED', createdAt: '2026-11-30T10:00:00.000Z' }, { id: 'b', status: 'RESOLVED', createdAt: '2026-11-29T10:00:00.000Z' }],
    [{ id: 'a', status: 'RESOLVED', createdAt: '2026-11-30T10:00:00.000Z' }, { id: 'c', status: 'ATTENDED', createdAt: '2026-11-30T12:00:00.000Z' }]);
equal('lo nuevo reemplaza por id y queda en orden', merged.map((a) => `${a.id}:${a.status}`), ['c:ATTENDED', 'a:RESOLVED', 'b:RESOLVED']);

console.log('\nTodo lo que escribieron otros se escapa');
const evil = H.rowOf({ ...base, status: 'ATTENDED', userName: '<img src=x onerror=alert(1)>', casa: '"><b>', phone: '<script>', notes: '</td><script>x()</script>', attendedByName: '<i>yo</i>' });
const html = H.rowsHtml([evil]);
yes('la fila no trae etiquetas de lo escrito', !/<img|<script|<i>yo/.test(html) && html.includes('&quot;&gt;&lt;b&gt;'), html.slice(0, 200));
yes('pero si el texto escapado', html.includes('&lt;img src=x onerror=alert(1)&gt;') && html.includes('&lt;/td&gt;&lt;script&gt;'));
const printed = H.printHtml([evil], { condoName: '<b>Condo</b>', userName: '<u>x</u>', filterLabel: 'Atendidas' });
yes('la hoja de impresion tambien escapa', !/<img|<script>x|<b>Condo|<u>x/.test(printed) && printed.includes('&lt;b&gt;Condo&lt;/b&gt;'));
yes('la hoja de impresion trae las seis columnas pedidas', ['Fecha y hora', 'Nombre', 'Teléfono', 'Estado', 'Ubicación', 'Observaciones'].every((h) => printed.includes(`<th>${h}</th>`)));
yes('la busqueda resaltada sigue escapada', !/<img/.test(H.rowsHtml([evil], (t) => B.highlight(t, 'img'))));

console.log('\nCentral de Monitoreo (garita.html) y el modulo');
const garita = read('garita.html');
const admin = read('admin.html');
const mod = read('panico-historial.js');
const version = (html, file) => { const m = html.match(new RegExp(file.replace('.', '\\.') + '\\?v=([\\w]+)')); return m ? m[1] : null; };
const pending = garita.indexOf('id="kpiPending"'), btn = garita.indexOf('id="kpiPanicHistory"');
const kpis = garita.slice(garita.indexOf('<div class="cg-kpis">'), garita.indexOf('<div class="garita-columns">'));
yes('el boton va a la par de PASES POR LLEGAR, en la misma fila de cifras', pending > 0 && btn > pending && kpis.indexOf('id="kpiPending"') > 0 && kpis.indexOf('id="kpiPanicHistory"') > kpis.indexOf('id="kpiPending"'));
yes('el boton es un boton, empieza oculto y abre una ventana', /<button type="button" class="cg-card cg-kpi cg-kpi-btn" id="kpiPanicHistory" style="display:none;" aria-haspopup="dialog"/.test(garita));
yes('dice ALERTAS ATENDIDAS HOY con su cifra y "Ver historial"', /ALERTAS ATENDIDAS HOY<\/small><b id="panicHistoryCount">0<\/b><span class="cg-kpi-go">Ver historial/.test(garita));
yes('carga la busqueda inteligente (misma version que admin) y despues el historial', version(garita, 'sisdel-busqueda.js') === version(admin, 'sisdel-busqueda.js') && garita.indexOf('src="sisdel-busqueda.js') < garita.indexOf('src="panico-historial.js'));
yes('el historial se carga con su version', !!version(garita, 'panico-historial.js'));
yes('solo con panico.ver (lo que exigen las reglas para leer las alertas)', /if \(SISDEL\.can\('panico\.ver'\)\) SisdelPanicoHistorial\.mount\(\{/.test(garita));
yes('el boton y la cifra van al modulo', /button: document\.getElementById\('kpiPanicHistory'\), countEl: document\.getElementById\('panicHistoryCount'\)/.test(garita));
yes('la ventana tiene la X de siempre en su cabecera', /<div class="modal-header ph-head">[\s\S]*?<button type="button" class="btn btn-ghost btn-icon modal-close" data-ph="close"/.test(mod));
yes('lee ordenado por fecha, de 60 en 60, sin pedir indices compuestos (el estado se filtra en la pagina)', /orderBy\('createdAt', 'desc'\)/.test(mod) && /limit\(FETCH\)/.test(mod) && !/where\('status'/.test(mod) && H.FETCH === 60);
yes('muestra 20 y "Ver 20 mas" suma 20', H.PAGE === 20 && /data-ph="more" id="phMore" hidden>Ver 20 más</.test(mod) && /st\.shown \+= PAGE/.test(mod));
yes('"Buscar por fechas" para las alertas mas antiguas', /Buscar por fechas \(para ver alertas más antiguas\)/.test(mod) && /where\('createdAt', '>=', st\.range\.start\)/.test(mod) && /where\('createdAt', '<', st\.range\.end\)/.test(mod));
yes('una busqueda sin resultados no lee sin fin', H.MAX_READS === 12 && /reads < MAX_READS/.test(mod));
yes('la cifra de hoy se escucha en vivo y se renueva al cambiar el dia', /onSnapshot\(/.test(mod) && /setInterval\(watchToday, 60000\)/.test(mod));
yes('la ventana no pone el foco en la busqueda (el lector de pistola escribiria ahi)', !/phSearch'\)\.focus\(/.test(mod) && /\[data-ph="close"\]'\)\.focus\(\)/.test(mod));
yes('Escape cierra la ventana', /e\.key === 'Escape' && overlay\.style\.display !== 'none'\) close\(\)/.test(mod));
yes('el mapa solo se arma con numeros', /typeof a\.lat === 'number' && typeof a\.lng === 'number'/.test(mod));
yes('las paginas cargan sisdel-busqueda.js con la misma version (garita incluida)', ['finanzas/index.html', 'auditor.html', 'rondin/index.html'].every((f) => version(read(f), 'sisdel-busqueda.js') === version(garita, 'sisdel-busqueda.js')));

console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
if (failures.length) { console.log('Fallaron:\n - ' + failures.join('\n - ')); process.exit(1); }
