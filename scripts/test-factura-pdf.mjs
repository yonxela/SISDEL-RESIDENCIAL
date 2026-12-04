// Prueba del PDF propio de la facturacion electronica (factura-pdf.js): los datos que arma (model), el enlace del QR al
// verificador de la SAT, la cantidad en letras (la misma del servidor) y el dibujo con el jsPDF y la libreria del QR de
// verdad (los del repo, que tambien corren en Node). Sin emuladores, sin internet y con NIT y nombres inventados.
// Uso: node test-factura-pdf.mjs (tambien corre con npm test).
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const P = require('../factura-pdf.js');
const D = require('../functions/src/fel/digifact.js');
const { jsPDF } = require('../finanzas/vendor/jspdf.umd.min.js');
const qrcode = require('../vendor/qrcode-generator-1.4.4.js');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);
const section = (title) => console.log(`\n${title}`);

// NIT inventado con su digito verificador (modulo 11)
function nitFrom(body) {
    let sum = 0;
    for (let i = 0; i < body.length; i++) sum += Number(body[i]) * (body.length + 1 - i);
    const mod = (11 - (sum % 11)) % 11;
    return body + (mod === 10 ? 'K' : String(mod));
}
const SELLER = nitFrom('9000001');
const BUYER = nitFrom('8000002');
const AUTH = 'A1B2C3D4-5E6F-4A7B-8C9D-0E1F2A3B4C5D';
const CONFIG = {
    env: 'prod', taxId: SELLER.padStart(12, '0'), sellerName: 'ASOCIACIÓN DE VECINOS DE PRUEBA', afiliacionIVA: 'EXE',
    branch: { code: '1', name: 'OFICINA DE PRUEBA', address: 'CALLE 1, zona 0', postalCode: '11001', municipio: 'San Felipe', departamento: 'Retalhuleu' },
    docs: { RECI: { enabled: true, frases: [{ tipo: 4, escenario: 5 }] }, RDON: { enabled: true, frases: [{ tipo: 8, escenario: 4 }, { tipo: 4, escenario: 4 }] }, FACT: { enabled: true, frases: [{ tipo: 1, escenario: 1 }] } }
};
const invoice = (extra = {}) => ({
    id: 'solicitud-0001', docType: 'RECI', env: 'prod', status: 'certified', reference: 'SISDEL-SOLICITUD0001',
    issuedAt: '2026-12-03T10:15:00-06:00', certifiedAt: '2026-12-03T10:15:02-06:00', authNumber: AUTH, serial: 'A1B2C3D4', number: '1584354171',
    sellerTaxId: SELLER.padStart(12, '0'), sellerName: 'ASOCIACIÓN DE VECINOS DE PRUEBA', branchCode: '1',
    buyer: { kind: 'NIT', taxId: BUYER, name: 'RECEPTOR DE PRUEBA', address: 'Lote 12' },
    items: [{ description: 'Cuota de mantenimiento de prueba', qty: 1, price: 300, type: 'Servicio' }, { description: 'Servicio de agua de prueba', qty: 2, price: 40, type: 'Servicio' }],
    total: 380, tax: 0, currency: 'GTQ', observaciones: 'Pago por transferencia', ...extra
});

// jsPDF de verdad que ademas anota lo que se le pide escribir y las imagenes que recibe
function spy() {
    const log = { texts: [], pages: {}, images: 0, docs: [] };
    function Spy(options) {
        const doc = new jsPDF({ ...options, compress: false });
        const text = doc.text.bind(doc);
        const addImage = doc.addImage.bind(doc);
        doc.text = (value, ...rest) => {
            const list = Array.isArray(value) ? value : [value];
            const page = doc.getCurrentPageInfo().pageNumber;
            list.forEach((line) => { log.texts.push(String(line)); (log.pages[page] = log.pages[page] || []).push(String(line)); });
            return text(value, ...rest);
        };
        doc.addImage = (...args) => { log.images++; return addImage(...args); };
        log.docs.push(doc);
        return doc;
    }
    return { Spy, log };
}
function render(inv, options = {}) {
    const { Spy, log } = spy();
    const doc = P.build({ jsPDF: Spy, qrcode: options.noQr ? null : qrcode, invoice: inv, config: options.config === undefined ? CONFIG : options.config, logo: options.logo || null });
    const bytes = Buffer.from(doc.output('arraybuffer'));
    return { doc, log, bytes, pages: doc.getNumberOfPages(), has: (t) => log.texts.some((line) => line.includes(t)) };
}

section('Cantidad en letras, montos y fechas');
{
    const amounts = [0, 0.5, 1, 1.01, 21, 21.21, 100, 101, 160, 380, 999.99, 1000, 1001, 2500, 21000, 100000, 1000000, 1234567.89, 2000001];
    equal('la cantidad en letras es la misma que el servidor manda a Digifact', amounts.map(P.amountInWords), amounts.map((n) => D.amountInWords(n)));
    equal('montos con separador de miles y dos decimales', [P.money(0), P.money(380), P.money(1234567.891), P.money('80')], ['Q 0.00', 'Q 380.00', 'Q 1,234,567.89', 'Q 80.00']);
    equal('la fecha de emision ya viene en hora de Guatemala: no se convierte', P.dateText('2026-12-03T19:48:57-06:00'), '03/12/2026 19:48');
    equal('la de anulacion se guarda en UTC y se pasa a hora de Guatemala', [P.localDateText('2026-12-04T02:10:00.000Z'), P.localDateText('nada')], ['03/12/2026 20:10', '']);
    equal('lo que la letra del PDF no trae se cambia por su equivalente', [P.clean('“Lote” – B012…'), P.clean('  dos   espacios '), P.clean('ñandú É ü'), P.clean('precio 😀 ok'), P.clean(null)], ['"Lote" - B012...', 'dos espacios', 'ñandú É ü', 'precio ? ok', '']);
}

section('Enlace del QR: el verificador de la SAT');
{
    const url = new URL(P.verifyUrl(invoice()));
    equal('va al verificador publico de la SAT', url.origin + url.pathname, 'https://felpub.c.sat.gob.gt/verificador-web/publico/vistas/verificacionDte.jsf');
    equal('con la autorizacion, el emisor sin ceros adelante, el receptor y el monto con 6 decimales', [...url.searchParams.entries()], [['tipo', 'autorizacion'], ['numero', AUTH], ['emisor', SELLER], ['receptor', BUYER], ['monto', '380.000000']]);
    equal('un consumidor final va como CF', new URL(P.verifyUrl(invoice({ buyer: { kind: 'CF', taxId: 'CF' } }))).searchParams.get('receptor'), 'CF');
}

section('Los datos del documento (model)');
{
    const m = P.model(invoice(), CONFIG);
    equal('titulo, serie, numero y autorizacion', [m.title, m.serial, m.number, m.authNumber], ['RECIBO', 'A1B2C3D4', '1584354171', AUTH]);
    equal('el emisor: nombre, NIT sin ceros, nombre comercial, direccion y establecimiento', [m.seller.name, m.seller.taxId, m.seller.tradeName, m.seller.address, m.seller.place, m.seller.branchCode], ['ASOCIACIÓN DE VECINOS DE PRUEBA', SELLER, 'OFICINA DE PRUEBA', 'CALLE 1, zona 0', 'San Felipe, Retalhuleu', '1']);
    equal('el receptor', [m.buyer.name, m.buyer.idLabel, m.buyer.id, m.buyer.address], ['RECEPTOR DE PRUEBA', 'NIT', BUYER, 'Lote 12']);
    equal('las lineas con su total', m.items.map((i) => [i.n, i.qty, i.type, i.price, i.total]), [[1, '1', 'Servicio', 'Q 300.00', 'Q 300.00'], [2, '2', 'Servicio', 'Q 40.00', 'Q 80.00']]);
    equal('total, en letras y sin IVA en un recibo', [m.totalText, m.words, m.tax, m.subtotal], ['Q 380.00', 'TRESCIENTOS OCHENTA QUETZALES CON 00/100', 0, 380]);
    equal('las frases del tipo de documento, con su texto', m.phrases, [P.PHRASES['4-5']]);
    equal('fechas y observaciones', [m.issuedAt, m.certifiedAt, m.notes], ['03/12/2026 10:15', '03/12/2026 10:15', 'Pago por transferencia']);
    equal('el certificador', [m.certifier.name, m.certifier.taxId], ['DIGIFACT SERVICIOS, SOCIEDAD ANÓNIMA', '77454820']);

    const snap = P.model(invoice({ branch: { code: '3', name: 'SEDE VIEJA', address: 'AVENIDA 9', municipio: 'Mazatenango', departamento: 'Suchitepéquez' }, branchCode: '3', frases: [{ tipo: 4, escenario: 4 }] }), CONFIG);
    equal('un documento que guardo su establecimiento y sus frases usa esos, no los de la conexion de hoy', [snap.seller.tradeName, snap.seller.address, snap.seller.place, snap.seller.branchCode, snap.phrases], ['SEDE VIEJA', 'AVENIDA 9', 'Mazatenango, Suchitepéquez', '3', [P.PHRASES['4-4']]]);

    const don = P.model(invoice({ docType: 'RDON', buyer: { kind: 'CUI', taxId: '1234567890101', name: 'DONANTE DE PRUEBA' } }), CONFIG);
    equal('recibo por donacion: titulo, DPI y sus dos frases', [don.title, don.buyer.idLabel, don.buyer.id, don.phrases.length], ['RECIBO POR DONACIÓN', 'DPI', '1234567890101', 2]);
    const cf = P.model(invoice({ buyer: { kind: 'CF', taxId: 'CF', name: '' } }), CONFIG);
    equal('consumidor final', [cf.buyer.name, cf.buyer.idLabel, cf.buyer.id], ['CONSUMIDOR FINAL', '', 'Consumidor final']);
    const fact = P.model(invoice({ docType: 'FACT', total: 112, tax: 12, items: [{ description: 'Servicio', qty: 1, price: 112 }] }), CONFIG);
    equal('factura: IVA incluido y subtotal', [fact.title, fact.tax, fact.subtotal, fact.totalText], ['FACTURA', 12, 100, 'Q 112.00']);
    equal('una frase que no esta en la lista sale por su codigo, no inventada', P.phraseText({ tipo: 9, escenario: 7 }), 'Frase 9, escenario 7 del catálogo de la SAT');
    equal('la observacion vacia que se manda a Digifact ("-") no se imprime', P.model(invoice({ observaciones: '-' }), CONFIG).notes, '');
    const canceled = P.model(invoice({ status: 'canceled', canceledAt: '2026-12-04T02:10:00.000Z', cancelReason: 'Documento de prueba' }), CONFIG);
    equal('anulado: fecha en hora de Guatemala y motivo', [canceled.status, canceled.canceledAt, canceled.cancelReason], ['canceled', '03/12/2026 20:10', 'Documento de prueba']);
    equal('sin datos no se cae', [P.model(null, null).title, P.model({}, {}).items.length, P.model({}, {}).verifyUrl], ['RECIBO', 0, '']);
}

section('QR');
{
    const matrix = P.qrMatrix(qrcode, P.verifyUrl(invoice()));
    const runs = P.qrRuns(matrix);
    let dark = 0;
    for (let r = 0; r < matrix.size; r++) for (let c = 0; c < matrix.size; c++) if (matrix.dark(r, c)) dark++;
    yes('el enlace cabe en un QR', matrix.size >= 21);
    equal('los tramos cubren exactamente los modulos oscuros', runs.reduce((sum, run) => sum + run.w, 0), dark);
    yes('y ninguno se sale ni pisa un modulo claro', runs.every((run) => run.x >= 0 && run.x + run.w <= matrix.size && Array.from({ length: run.w }, (_, i) => matrix.dark(run.y, run.x + i)).every(Boolean)));
}

section('El PDF: un recibo certificado');
{
    const r = render(invoice());
    equal('es un PDF de una hoja carta vertical', [r.bytes.slice(0, 5).toString(), r.pages, Math.round(r.doc.internal.pageSize.getWidth() * 10) / 10, Math.round(r.doc.internal.pageSize.getHeight() * 10) / 10], ['%PDF-', 1, 215.9, 279.4]);
    equal('trae el documento, el emisor, el receptor, el detalle, el total, las frases y el certificador', [
        'RECIBO', 'A1B2C3D4', '1584354171', AUTH, 'ASOCIACIÓN DE VECINOS DE PRUEBA', `NIT ${SELLER}`, 'RECEPTOR DE PRUEBA', `NIT ${BUYER}`,
        'Cuota de mantenimiento de prueba', 'Servicio de agua de prueba', 'Q 380.00', 'TRESCIENTOS OCHENTA QUETZALES CON 00/100', 'Exenta del IVA',
        'Pago por transferencia', 'DIGIFACT SERVICIOS, SOCIEDAD ANÓNIMA', 'NIT 77454820', 'SISDEL-SOLICITUD0001', 'Página 1 de 1'
    ].filter((t) => !r.has(t)), []);
    equal('un documento vigente de produccion no lleva marca de agua', [r.has('ANULADO'), r.has('SIN VALIDEZ')], [false, false]);
    equal('sin logo no hay imagen: sale el nombre del emisor', [r.log.images, r.has('OFICINA DE PRUEBA')], [0, true]);
    yes('todo lo escrito cabe en la letra del PDF (Latin-1)', r.log.texts.every((t) => /^[\x09\x0A\x20-\x7E\xA1-\xFF]*$/.test(t)));
    yes('no dice IVA en un recibo', !r.has('IVA 12'));

    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    equal('con logo, la imagen va al PDF', render(invoice(), { logo: { data: PNG, width: 300, height: 100 } }).log.images, 1);
    const noQr = render(invoice(), { noQr: true });
    equal('sin la libreria del QR el PDF sale igual, con el numero de autorizacion', [noQr.pages, noQr.has(AUTH)], [1, true]);
    yes('sin la configuracion del emisor tambien (documento con sus propios datos)', render(invoice({ branch: CONFIG.branch, frases: [{ tipo: 4, escenario: 5 }] }), { config: null }).has('OFICINA DE PRUEBA'));
}

section('El PDF: anulado, de prueba, factura y documento largo');
{
    const canceled = render(invoice({ status: 'canceled', canceledAt: '2026-12-04T02:10:00.000Z', cancelReason: 'Documento de prueba' }));
    equal('anulado: recuadro con la fecha y el motivo, y la marca de agua', [canceled.has('DOCUMENTO ANULADO'), canceled.has('03/12/2026 20:10'), canceled.has('Documento de prueba'), canceled.log.texts.includes('ANULADO')], [true, true, true, true]);
    const test = render(invoice({ env: 'test' }));
    equal('un documento del ambiente de pruebas dice que no tiene validez', [test.log.texts.includes('SIN VALIDEZ'), test.has('SIN VALIDEZ FISCAL')], [true, true]);
    const fact = render(invoice({ docType: 'FACT', total: 112, tax: 12, items: [{ description: 'Servicio de prueba', qty: 1, price: 112 }] }));
    equal('factura: subtotal sin IVA, IVA y total', [fact.has('FACTURA'), fact.has('Q 100.00'), fact.has('Q 12.00'), fact.has('Q 112.00')], [true, true, true, true]);

    const many = Array.from({ length: 60 }, (_, i) => ({ description: `Línea de prueba número ${i + 1} con una descripción algo más larga para que ocupe espacio en la tabla`, qty: 1, price: 10, type: 'Servicio' }));
    const long = render(invoice({ items: many, total: 600 }));
    yes('un documento de 60 lineas ocupa varias hojas', long.pages > 1);
    equal('estan todas las lineas', many.filter((_, i) => !long.has(`número ${i + 1} `)).length, 0);
    equal('cada hoja lleva su numero', Array.from({ length: long.pages }, (_, i) => (long.log.pages[i + 1] || []).includes(`Página ${i + 1} de ${long.pages}`)), Array(long.pages).fill(true));
    const at = (t) => long.log.texts.findIndex((line) => line.includes(t));
    yes('el total va despues de la ultima linea y el certificador en la ultima hoja', at('Q 600.00') > at('número 60 ') && (long.log.pages[long.pages] || []).some((t) => t.includes('DIGIFACT')));
    const longCanceled = render(invoice({ items: many, total: 600, status: 'canceled', canceledAt: '2026-12-04T02:10:00.000Z', cancelReason: 'Prueba' }));
    equal('anulado: la marca de agua va en todas las hojas', Array.from({ length: longCanceled.pages }, (_, i) => (longCanceled.log.pages[i + 1] || []).includes('ANULADO')), Array(longCanceled.pages).fill(true));
}

section('Nombre del archivo y la pantalla');
{
    equal('nombre del archivo', [P.fileName(invoice()), P.fileName(invoice({ docType: 'RDON', number: '' })), P.fileName({ docType: 'FACT', id: 'x1' })], ['recibo-1584354171.pdf', `recibo-por-donacion-${AUTH}.pdf`, 'factura-x1.pdf']);
    const html = fs.readFileSync(new URL('../facturar.html', import.meta.url), 'utf8');
    const ui = fs.readFileSync(new URL('../facturacion-ui.js', import.meta.url), 'utf8');
    const pdfAt = html.indexOf('<script src="factura-pdf.js?v=');
    const uiAt = html.indexOf('<script src="facturacion-ui.js?v=');
    yes('facturar.html carga factura-pdf.js antes que facturacion-ui.js', pdfAt > 0 && uiAt > pdfAt);
    equal('con la misma version', /factura-pdf\.js\?v=(\w+)/.exec(html)[1], /facturacion-ui\.js\?v=(\w+)/.exec(html)[1]);
    const libs = [...ui.matchAll(/'((?:finanzas\/)?vendor\/[^']+\.js)'/g)].map((m) => m[1]);
    equal('las librerias que la pantalla carga para el PDF existen en el repo', [libs.length, libs.filter((lib) => !fs.existsSync(new URL('../' + lib, import.meta.url)))], [2, []]);
    yes('la pantalla arma el PDF con el modulo y guarda el logo por el servidor', ui.includes('SisdelFacturaPdf.build(') && ui.includes("call('felSaveLogo'"));
    yes('si el PDF propio falla, usa el que devolvio Digifact', /catch \(error\) \{ console\.warn\('fel: PDF propio/.test(ui) && ui.includes(".collection('archivos').doc('pdf')"));
    yes('el modulo no trae NIT ni nombres de emisores reales', !/\b1209\d{5}\b/.test(fs.readFileSync(new URL('../factura-pdf.js', import.meta.url), 'utf8')));
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) { console.log(failures.map((f) => ` - ${f}`).join('\n')); process.exit(1); }
process.exit(0);
