// Prueba de la facturacion electronica FEL con Digifact (functions/src/fel): el armado del documento (digifact.js) y la
// logica (core.js) con una base de datos y un Digifact de mentira. Sin emuladores, sin internet y con NIT inventados.
// Uso: node test-fel.mjs (tambien corre con npm test).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const D = require('../functions/src/fel/digifact.js');
const { createFel } = require('../functions/src/fel/core.js');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);
const section = (title) => console.log(`\n${title}`);
const errorOf = async (fn) => { try { await fn(); return null; } catch (e) { return e.userCode || 'otro: ' + e.message; } };
const errorSync = (fn) => { try { fn(); return null; } catch (e) { return e.userCode || 'otro: ' + e.message; } };

// NIT inventado con su digito verificador (modulo 11)
function nitFrom(body) {
    let sum = 0;
    for (let i = 0; i < body.length; i++) sum += Number(body[i]) * (body.length + 1 - i);
    const mod = (11 - (sum % 11)) % 11;
    return body + (mod === 10 ? 'K' : String(mod));
}
const SELLER = nitFrom('9000001');
const BUYER = nitFrom('8000002');
const withK = ['100', '101', '102', '103', '104', '105', '106', '107', '108', '109', '110', '111'].map(nitFrom).find((n) => n.endsWith('K'));

// ══════════ digifact.js ══════════
section('NIT, DPI y cantidad en letras');
yes('un NIT con su digito verificador es valido', D.validNit(SELLER));
yes('con guion y espacios tambien', D.validNit(`${SELLER.slice(0, -1)}-${SELLER.slice(-1)} `));
equal('con el digito cambiado no', D.validNit(SELLER.slice(0, -1) + ((Number(SELLER.slice(-1)) + 1) % 10)), false);
yes('el digito verificador 10 se escribe K', !!withK && D.validNit(withK) && D.validNit(withK.toLowerCase()));
equal('CF, vacio o letras no son un NIT', ['CF', '', 'ABC', '12K4'].map(D.validNit), [false, false, false, false]);
equal('el NIT va a 12 digitos con ceros adelante', D.pad12('123456-7'), '000001234567');
equal('un DPI son 13 numeros', [D.validCui('1234 56789 0101'), D.validCui('123456789'), D.validCui('12345678901234')], [true, false, false]);
equal('cantidad en letras', [1, 21, 31, 100, 101, 160, 460, 1000, 2001, 21000, 1000000, 1234567.89].map((n) => D.amountInWords(n)), [
    'UN QUETZAL CON 00/100', 'VEINTIUN QUETZALES CON 00/100', 'TREINTA Y UN QUETZALES CON 00/100', 'CIEN QUETZALES CON 00/100',
    'CIENTO UN QUETZALES CON 00/100', 'CIENTO SESENTA QUETZALES CON 00/100', 'CUATROCIENTOS SESENTA QUETZALES CON 00/100',
    'MIL QUETZALES CON 00/100', 'DOS MIL UN QUETZALES CON 00/100', 'VEINTIUN MIL QUETZALES CON 00/100', 'UN MILLON QUETZALES CON 00/100',
    'UN MILLON DOSCIENTOS TREINTA Y CUATRO MIL QUINIENTOS SESENTA Y SIETE QUETZALES CON 89/100']);
equal('los centavos se redondean a dos cifras', D.amountInWords(0.999), 'UN QUETZAL CON 00/100');
equal('la hora del documento es la de Guatemala (UTC-6)', D.guatemalaDateTime(Date.UTC(2026, 11, 2, 2, 30, 5)), '2026-12-01T20:30:05-06:00');

const emitter = {
    taxId: SELLER, sellerName: 'ASOCIACION DE PRUEBA', afiliacionIVA: 'GEN', tipoPersoneria: '724',
    branch: { code: '2', name: 'OFICINA', address: 'CALLE 1', postalCode: '11001', municipio: 'San Felipe', departamento: 'Retalhuleu' },
    docs: {
        FACT: { enabled: true, frases: [{ tipo: 1, escenario: 2 }] },
        RECI: { enabled: true, frases: [{ tipo: 4, escenario: 5 }] },
        RDON: { enabled: true, frases: [{ tipo: 8, escenario: 4 }, { tipo: 4, escenario: 4 }] }
    }
};
const OPTS = { reference: 'SISDEL-TEST', issuedAt: '2026-12-01T10:00:00-06:00' };
const cuota = [{ description: 'PAGO CUOTA MANTENIMIENTO Y AGUA DE LOTE X001 CORRESPONDIENTE A NOVIEMBRE 2026', qty: 1, price: 460 }];

section('Recibo (RECI): sin IVA');
{
    const b = D.buildDte(emitter, { docType: 'RECI', items: cuota, buyer: { kind: 'NIT', taxId: BUYER, name: 'JUAN PEREZ' } }, OPTS);
    // El recibo lleva el tipo de personeria si el emisor lo tiene: sin el, la SAT exige afiliacion al IVA ("[9004] FEL_RCP302")
    equal('tipo, fecha, moneda y el tipo de personeria del emisor', b.dte.Header, { DocType: 'RECI', IssuedDateTime: OPTS.issuedAt, Currency: 'GTQ', AdditionalIssueDocInfo: [{ Name: 'TipoPersoneria', Data: null, Value: '724' }] });
    for (const bad of ['', undefined, '72', 'abc', '12345']) {
        const plain = D.buildDte({ ...emitter, tipoPersoneria: bad }, { docType: 'RECI', items: cuota, buyer: { kind: 'CF' } }, OPTS);
        equal(`sin un tipo de personeria valido (${JSON.stringify(bad)}) el recibo se arma igual, sin ese dato`, plain.dte.Header, { DocType: 'RECI', IssuedDateTime: OPTS.issuedAt, Currency: 'GTQ' });
    }
    equal('las lineas no llevan impuestos y el total no trae IVA', [b.dte.Items[0].Taxes, b.dte.Totals], [null, { GrandTotal: { InvoiceTotal: '460.000000' } }]);
    equal('la frase del emisor va como un par con el mismo numero', b.dte.Seller.AdditionlInfo, [{ Name: 'TipoFrase', Data: '1', Value: '4' }, { Name: 'Escenario', Data: '1', Value: '5' }]);
    equal('el emisor va sin ceros y con su establecimiento', [b.dte.Seller.TaxID, b.dte.Seller.BranchInfo.Code, b.dte.Seller.BranchInfo.AddressInfo.City], [SELLER, '2', '11001']);
    equal('receptor con NIT', [b.dte.Buyer.TaxID, b.dte.Buyer.TaxIDType, b.dte.Buyer.Name], [BUYER, undefined, 'JUAN PEREZ']);
    const adenda = b.dte.AdditionalDocumentInfo.AdditionalInfo[0];
    equal('adenda con la referencia, observaciones y la cantidad en letras', [adenda.Code, adenda.AditionalData.Data[0].Info.map((i) => i.Value)], ['SISDEL-TEST', ['-', 'CUATROCIENTOS SESENTA QUETZALES CON 00/100']]);
    equal('servicio, cantidad y precio a seis decimales', [b.dte.Items[0].Type, b.dte.Items[0].UnitOfMeasure, b.dte.Items[0].Qty, b.dte.Items[0].Price], ['Servicio', 'SER', '1.000000', '460.000000']);
    equal('devuelve el total y el IVA (cero)', [b.total, b.tax], [460, 0]);
}

section('Recibo por donacion (RDON)');
{
    const b = D.buildDte(emitter, { docType: 'RDON', items: [{ description: 'DONACION POR AGUA', qty: 1, price: 160 }], buyer: { kind: 'CUI', taxId: '1234567890101', name: 'ANA LOPEZ' } }, OPTS);
    equal('lleva el tipo de personeria del emisor', b.dte.Header.AdditionalIssueDocInfo, [{ Name: 'TipoPersoneria', Data: null, Value: '724' }]);
    equal('dos frases, cada una con su numero', b.dte.Seller.AdditionlInfo.map((i) => `${i.Name}${i.Data}=${i.Value}`), ['TipoFrase1=8', 'Escenario1=4', 'TipoFrase2=4', 'Escenario2=4']);
    equal('receptor con DPI: TaxIDType CUI', [b.dte.Buyer.TaxID, b.dte.Buyer.TaxIDType], ['1234567890101', 'CUI']);
    equal('sin personeria no se arma', errorSync(() => D.buildDte({ ...emitter, tipoPersoneria: '' }, { docType: 'RDON', items: cuota, buyer: { kind: 'CF' } }, OPTS)), 'failed-precondition');
}

section('Factura (FACT): IVA incluido');
{
    const b = D.buildDte(emitter, { docType: 'FACT', items: [{ description: 'Servicio', qty: 2, price: 56 }, { description: 'Tarjeta', qty: 1, price: 11.2, type: 'Bien' }], buyer: { kind: 'CF' } }, OPTS);
    equal('la factura no lleva el tipo de personeria aunque el emisor lo tenga', b.dte.Header.AdditionalIssueDocInfo, undefined);
    equal('base = total / 1.12 e IVA en cada linea', b.dte.Items.map((i) => [i.Taxes.Tax[0].TaxableAmount, i.Taxes.Tax[0].Amount, i.Totals.TotalItem]), [['100.000000', '12.000000', '112.000000'], ['10.000000', '1.200000', '11.200000']]);
    equal('total de IVA y total del documento', [b.dte.Totals.TotalTaxes.TotalTax[0].Amount, b.dte.Totals.GrandTotal.InvoiceTotal, b.total, b.tax], ['13.200000', '123.200000', 123.2, 13.2]);
    equal('un bien va en unidades', [b.dte.Items[1].Type, b.dte.Items[1].UnitOfMeasure], ['Bien', 'UNI']);
    equal('consumidor final', [b.dte.Buyer.TaxID, b.dte.Buyer.Name], ['CF', 'CONSUMIDOR FINAL']);
}

section('Emisor sin afiliacion al IVA (recibos por su tipo de personeria)');
{
    // FEL_RCP423 del catalogo oficial de la SAT: RECI y RDON con la casilla AfiliacionIVA vacia y un tipo de personeria de su lista
    const sinIva = { ...emitter, afiliacionIVA: 'SIN' };
    const afil = (em, docType) => D.buildDte(em, { docType, items: cuota, buyer: { kind: 'CF' } }, OPTS).dte;
    const r = afil(sinIva, 'RECI');
    equal('el recibo lleva la casilla de afiliacion vacia', r.Seller.TaxIDAdditionalInfo, [{ Name: 'AfiliacionIVA', Data: null, Value: '' }]);
    equal('y el tipo de personeria del emisor', r.Header.AdditionalIssueDocInfo, [{ Name: 'TipoPersoneria', Data: null, Value: '724' }]);
    const don = afil(sinIva, 'RDON');
    equal('el recibo por donacion, igual', [don.Seller.TaxIDAdditionalInfo[0].Value, don.Header.AdditionalIssueDocInfo[0].Value], ['', '724']);
    equal('no emite facturas', errorSync(() => afil(sinIva, 'FACT')), 'failed-precondition');
    equal('sin tipo de personeria no emite recibos', errorSync(() => afil({ ...sinIva, tipoPersoneria: '' }, 'RECI')), 'failed-precondition');
    equal('las demas afiliaciones siguen igual (una desconocida vale GEN)', ['GEN', 'EXE', 'PEQ', 'XXX', undefined].map((a) => afil({ ...emitter, afiliacionIVA: a }, 'RECI').Seller.TaxIDAdditionalInfo[0].Value), ['GEN', 'EXE', 'PEQ', 'GEN', 'GEN']);
}

section('Validaciones');
{
    const build = (input) => errorSync(() => D.buildDte(emitter, { docType: 'RECI', items: cuota, buyer: { kind: 'CF' }, ...input }, OPTS));
    equal('consumidor final hasta Q2,499.99', build({ items: [{ description: 'x', qty: 1, price: 2499.99 }] }), null);
    equal('desde Q2,500 no se admite consumidor final', build({ items: [{ description: 'x', qty: 1, price: 2500 }] }), 'invalid-argument');
    equal('con NIT si se admite', build({ items: [{ description: 'x', qty: 1, price: 2500 }], buyer: { kind: 'NIT', taxId: BUYER, name: 'A' } }), null);
    equal('NIT con digito malo, DPI corto o nombre vacio', [build({ buyer: { kind: 'NIT', taxId: '1234567', name: 'A' } }), build({ buyer: { kind: 'CUI', taxId: '123', name: 'A' } }), build({ buyer: { kind: 'NIT', taxId: BUYER, name: ' ' } })], ['invalid-argument', 'invalid-argument', 'invalid-argument']);
    equal('sin lineas, sin descripcion, precio cero o cantidad negativa', [build({ items: [] }), build({ items: [{ description: ' ', qty: 1, price: 5 }] }), build({ items: [{ description: 'x', qty: 1, price: 0 }] }), build({ items: [{ description: 'x', qty: -1, price: 5 }] })], ['invalid-argument', 'invalid-argument', 'invalid-argument', 'invalid-argument']);
    equal('mas de 50 lineas', build({ items: Array.from({ length: 51 }, () => ({ description: 'x', qty: 1, price: 1 })) }), 'invalid-argument');
    equal('tipo de documento desconocido', build({ docType: 'NCRE' }), 'invalid-argument');
    equal('un emisor sin frases para ese tipo', errorSync(() => D.buildDte({ ...emitter, docs: { RECI: { enabled: true, frases: [] } } }, { docType: 'RECI', items: cuota, buyer: { kind: 'CF' } }, OPTS)), 'failed-precondition');
    equal('las frases fuera de rango se descartan', D.normalizePhrases([{ tipo: 4, escenario: 5 }, { tipo: 0, escenario: 1 }, { tipo: 4, escenario: 100 }, null]), [{ tipo: 4, escenario: 5 }]);
    equal('Digifact certifica con code 1 (o 0) y numero de autorizacion', [D.certified({ code: 1, authNumber: 'A' }), D.certified({ code: '0', authNumber: 'A' }), D.certified({ code: 1 }), D.certified({ code: 9, authNumber: 'A' }), D.certified(null)], [true, true, false, false, false]);
    equal('anulacion: Codigo 1, o 0 con acuse', [D.canceled({ Codigo: 1 }), D.canceled({ Codigo: 0, AcuseReciboSAT: 'x' }), D.canceled({ Codigo: 0 }), D.canceled({ Codigo: 5, Mensaje: 'no' })], [true, true, false, false]);
}

// ══════════ core.js con una base y un Digifact de mentira ══════════
const store = new Map();
const INC = Symbol('inc');
const FieldValue = { increment: (n) => ({ [INC]: n }) };
function merged(previous, data, merge) {
    const out = merge ? { ...(previous || {}) } : {};
    Object.entries(data).forEach(([k, v]) => { out[k] = v && v[INC] != null ? (Number((previous || {})[k]) || 0) + v[INC] : v; });
    return out;
}
const docRef = (path) => ({
    path,
    get: async () => ({ exists: store.has(path), data: () => (store.has(path) ? { ...store.get(path) } : undefined) }),
    set: async (data, options) => { store.set(path, merged(store.get(path), data, options && options.merge)); },
    delete: async () => { store.delete(path); }
});
const db = {
    doc: docRef,
    runTransaction: async (fn) => fn({ get: (ref) => ref.get(), set: (ref, data, options) => { store.set(ref.path, merged(store.get(ref.path), data, options && options.merge)); } }),
    batch: () => { const ops = []; return { set: (ref, data, options) => ops.push(() => ref.set(data, options)), commit: async () => { for (const op of ops) await op(); } }; }
};

let clock = Date.UTC(2026, 11, 1, 16, 0, 0);
const calls = [];
let respond = () => ({ status: 200, body: {} });
const fetchImpl = async (url, options = {}) => {
    const entry = { url, method: options.method || 'GET', auth: options.headers && options.headers.Authorization, body: options.body ? JSON.parse(options.body) : null };
    calls.push(entry);
    const r = await respond(entry);
    if (r instanceof Error) throw r;
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.body };
};
const quiet = { info() {}, warn() {}, error() {} };
const fel = createFel({ db, fetchImpl, FieldValue, now: () => clock, logger: quiet });
const felSim = createFel({ db, fetchImpl, FieldValue, now: () => clock, logger: quiet, allowSimulated: true });
const MASTER = { id: 'master', name: 'Master' };
const ANA = { id: 'u-admin', name: 'Ana Admin' };
const config = (extra = {}) => ({
    env: 'test', taxId: SELLER, username: 'USUARIO1', password: 'secreta-1', sellerName: 'ASOCIACION DE PRUEBA', tipoPersoneria: '724',
    branch: { code: 2, name: 'OFICINA', address: 'CALLE 1', postalCode: '11001', municipio: 'San Felipe', departamento: 'Retalhuleu' },
    docs: { RECI: { enabled: true, frases: [{ tipo: 4, escenario: 5 }] }, RDON: { enabled: true, frases: [{ tipo: 8, escenario: 4 }, { tipo: 4, escenario: 4 }] }, FACT: { enabled: false, frases: [] } },
    quota: 1000, ...extra
});
// Digifact de mentira: entrega token, certifica, busca NIT y anula
let tokens = 0;
const digifact = (entry) => {
    if (entry.url.endsWith('/login/get_token')) return entry.body.Password === 'secreta-1' ? { status: 200, body: { Token: `TOKEN-${++tokens}` } } : { status: 401, body: { response: 'Credenciales incorrectas' } };
    if (entry.url.includes('/v2/transform/nuc_json')) return { status: 200, body: { code: 1, authNumber: `AUTH-${calls.filter((c) => c.url.includes('nuc_json')).length}`, batch: 'SERIE1', serial: '12345', issuedTimeStamp: '2026-12-01T10:00:01', responseData3: 'UERGLWRlLXBydWViYQ==' } };
    if (entry.url.includes('SHARED_GETINFONITcom')) return { status: 200, body: { RESPONSE: [{ NIT: BUYER, NOMBRE: 'JUAN CARLOS,,PEREZ,LOPEZ,' }] } };
    if (entry.url.endsWith('/CancelFelGT')) return { status: 200, body: { Codigo: 1, Mensaje: 'Anulado', AcuseReciboSAT: 'ACUSE' } };
    return { status: 404, body: {} };
};
const reset = () => { store.clear(); calls.length = 0; tokens = 0; respond = digifact; store.set('condominios/c1', { name: 'Condominio Uno' }); };
const recibo = (requestId, extra = {}) => ({ requestId, docType: 'RECI', items: cuota, buyer: { kind: 'NIT', taxId: BUYER, name: 'JUAN PEREZ' }, ...extra });
const posts = () => calls.filter((c) => c.url.includes('nuc_json'));

section('Conexion: guardar la configuracion del emisor');
reset();
equal('un condominio que no existe', await errorOf(() => fel.saveConfig('nadie', config(), MASTER)), 'not-found');
equal('se guarda', await fel.saveConfig('c1', config(), MASTER), { ok: true });
{
    const pub = store.get('condominios/c1/fel_config/emisor');
    const priv = store.get('_privado/fel/emisores/c1');
    yes('la parte publica no trae usuario, contraseña ni token', !('password' in pub) && !('username' in pub) && !('token' in pub) && !JSON.stringify(pub).includes('secreta'));
    equal('la parte publica: emisor, establecimiento, documentos y quien la guardo', [pub.env, pub.taxId, pub.sellerName, pub.branch.code, pub.docs.RECI.enabled, pub.docs.FACT.enabled, pub.quota, pub.active, pub.configured, pub.updatedBy], ['test', SELLER, 'ASOCIACION DE PRUEBA', '2', true, false, 1000, true, true, 'master']);
    equal('la privada guarda las credenciales', [priv.username, priv.password, priv.taxId, priv.env], ['USUARIO1', 'secreta-1', SELLER, 'test']);
}
equal('NIT del emisor invalido', await errorOf(() => fel.saveConfig('c1', config({ taxId: '1234567' }), MASTER)), 'invalid-argument');
equal('ambiente desconocido', await errorOf(() => fel.saveConfig('c1', config({ env: 'otro' }), MASTER)), 'invalid-argument');
equal('el ambiente simulado no existe fuera del emulador', await errorOf(() => fel.saveConfig('c1', config({ env: 'simulado' }), MASTER)), 'invalid-argument');
equal('sin ningun documento activo', await errorOf(() => fel.saveConfig('c1', config({ docs: {} }), MASTER)), 'invalid-argument');
equal('un documento activo sin frases no cuenta como activo', await errorOf(() => fel.saveConfig('c1', config({ docs: { RECI: { enabled: true, frases: [] } } }), MASTER)), 'invalid-argument');
equal('donacion sin personeria', await errorOf(() => fel.saveConfig('c1', config({ tipoPersoneria: '' }), MASTER)), 'invalid-argument');
equal('sin direccion del establecimiento', await errorOf(() => fel.saveConfig('c1', config({ branch: { code: 1 } }), MASTER)), 'invalid-argument');
equal('sin afiliacion al IVA: exige el tipo de personeria', await errorOf(() => fel.saveConfig('c1', config({ afiliacionIVA: 'SIN', tipoPersoneria: '', docs: { RECI: { enabled: true, frases: [{ tipo: 4, escenario: 5 }] } } }), MASTER)), 'invalid-argument');
equal('sin afiliacion al IVA: no admite la Factura activa', await errorOf(() => fel.saveConfig('c1', config({ afiliacionIVA: 'SIN', docs: { RECI: { enabled: true, frases: [{ tipo: 4, escenario: 5 }] }, FACT: { enabled: true, frases: [{ tipo: 1, escenario: 2 }] } } }), MASTER)), 'invalid-argument');
equal('sin afiliacion al IVA con recibos y personeria: se guarda', [await fel.saveConfig('c1', config({ afiliacionIVA: 'SIN' }), MASTER), store.get('condominios/c1/fel_config/emisor').afiliacionIVA], [{ ok: true }, 'SIN']);
equal('y se puede volver a exento', [await fel.saveConfig('c1', config({ afiliacionIVA: 'EXE' }), MASTER), store.get('condominios/c1/fel_config/emisor').afiliacionIVA], [{ ok: true }, 'EXE']);
reset();
equal('la primera vez la contraseña es obligatoria', await errorOf(() => fel.saveConfig('c1', config({ password: '' }), MASTER)), 'invalid-argument');
await fel.saveConfig('c1', config(), MASTER);

section('Conexion: token de Digifact');
equal('probar la conexion pide un token', await fel.testConnection('c1'), { ok: true, env: 'test' });
equal('el usuario es GT.<NIT a 12 digitos>.<usuario> y va al ambiente de pruebas', [calls[0].url, calls[0].body.Username], ['https://testnucgt.digifact.com/api/login/get_token', `GT.${SELLER.padStart(12, '0')}.USUARIO1`]);
equal('el token queda guardado solo en la parte privada', [store.get('_privado/fel/emisores/c1').token, 'token' in store.get('condominios/c1/fel_config/emisor')], ['TOKEN-1', false]);
await fel.saveConfig('c1', config({ password: '', sellerName: 'OTRO NOMBRE' }), MASTER);
equal('guardar sin escribir la contraseña la conserva, y el token tambien', [store.get('_privado/fel/emisores/c1').password, store.get('_privado/fel/emisores/c1').token], ['secreta-1', 'TOKEN-1']);
await fel.saveConfig('c1', config({ password: 'mala' }), MASTER);
equal('al cambiar la contraseña el token guardado se descarta', store.get('_privado/fel/emisores/c1').token, undefined);
{
    const result = await fel.testConnection('c1');
    equal('credenciales rechazadas: lo dice sin tronar', [result.ok, /Credenciales incorrectas/.test(result.error)], [false, true]);
}
await fel.saveConfig('c1', config(), MASTER);

section('Logo del emisor para el PDF');
{
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    const path = 'condominios/c1/fel_config/logo';
    equal('un condominio que no existe', await errorOf(() => fel.saveLogo('nadie', { logo: { data: PNG, width: 300, height: 100 } }, MASTER)), 'not-found');
    equal('se guarda', await fel.saveLogo('c1', { logo: { data: PNG, width: 300.7, height: 100 } }, MASTER), { ok: true });
    equal('queda la imagen, su tamaño y quien la subio', [store.get(path).data, store.get(path).width, store.get(path).height, store.get(path).updatedBy], [PNG, 300, 100, 'master']);
    equal('lo que no es un PNG en base64 se rechaza', [
        await errorOf(() => fel.saveLogo('c1', { logo: { data: 'data:image/svg+xml;base64,PHN2Zz4=', width: 300, height: 100 } }, MASTER)),
        await errorOf(() => fel.saveLogo('c1', { logo: { data: 'data:image/png;base64,AAAA"><script>', width: 300, height: 100 } }, MASTER)),
        await errorOf(() => fel.saveLogo('c1', { logo: { data: 'https://ejemplo.test/logo.png', width: 300, height: 100 } }, MASTER)),
        await errorOf(() => fel.saveLogo('c1', { logo: {} }, MASTER))
    ], ['invalid-argument', 'invalid-argument', 'invalid-argument', 'invalid-argument']);
    equal('una imagen enorme tambien', await errorOf(() => fel.saveLogo('c1', { logo: { data: 'data:image/png;base64,' + 'A'.repeat(400000), width: 300, height: 100 } }, MASTER)), 'invalid-argument');
    equal('y un tamaño sin sentido', [await errorOf(() => fel.saveLogo('c1', { logo: { data: PNG, width: 0, height: 100 } }, MASTER)), await errorOf(() => fel.saveLogo('c1', { logo: { data: PNG, width: 300, height: 9000 } }, MASTER))], ['invalid-argument', 'invalid-argument']);
    equal('un rechazo no toca el logo guardado', store.get(path).data, PNG);
    await fel.saveConfig('c1', config({ sellerName: 'ASOCIACION DE PRUEBA' }), MASTER);
    yes('guardar la conexion no borra el logo', store.has(path));
    equal('se quita', [await fel.saveLogo('c1', { logo: null }, MASTER), store.has(path)], [{ ok: true, removed: true }, false]);
}

section('Emitir');
calls.length = 0;
{
    const r = await fel.issue('c1', recibo('solicitud-0001'), ANA);
    equal('certificado: autorizacion, serie, numero, total y PDF', [r.ok, r.authNumber, r.serial, r.number, r.total, r.pdfBase64], [true, 'AUTH-1', 'SERIE1', '12345', 460, 'UERGLWRlLXBydWViYQ==']);
    const post = posts()[0];
    yes('va a nuc_json con el NIT a 12 digitos, el usuario y FORMAT=PDF', post.url.startsWith('https://testnucgt.digifact.com/api/v2/transform/nuc_json?') && post.url.includes(`TAXID=${SELLER.padStart(12, '0')}`) && post.url.includes('USERNAME=USUARIO1') && post.url.endsWith('FORMAT=PDF'));
    yes('el token va crudo en Authorization, sin Bearer', /^TOKEN-\d+$/.test(post.auth));
    equal('el documento enviado es el recibo', [post.body.Header.DocType, post.body.Totals.GrandTotal.InvoiceTotal, post.body.Buyer.TaxID], ['RECI', '460.000000', BUYER]);
    const doc = store.get('condominios/c1/facturas/solicitud-0001');
    equal('queda en el historial como certificado, con quien lo emitio', [doc.status, doc.authNumber, doc.number, doc.env, doc.total, doc.buyer.taxId, doc.emittedBy, doc.emittedByName, doc.hasPdf, doc.reference], ['certified', 'AUTH-1', '12345', 'test', 460, BUYER, 'u-admin', 'Ana Admin', true, 'SISDEL-SOLICITUD0001']);
    equal('el PDF se guarda aparte', store.get('condominios/c1/facturas/solicitud-0001/archivos/pdf').data, 'UERGLWRlLXBydWViYQ==');
    equal('guarda el establecimiento y las frases con que se emitio (para su PDF)', [doc.branch, doc.frases], [{ code: '2', name: 'OFICINA', address: 'CALLE 1', postalCode: '11001', municipio: 'San Felipe', departamento: 'Retalhuleu' }, [{ tipo: 4, escenario: 5 }]]);
    equal('en pruebas cuenta como prueba, no como documento del mes', [store.get('condominios/c1/fel_uso/2026-12').pruebas, store.get('condominios/c1/fel_uso/2026-12').pruebas_RECI, store.get('condominios/c1/fel_uso/2026-12').emitidos], [1, 1, undefined]);
    yes('el historial no guarda nada secreto', !JSON.stringify(doc).includes('secreta') && !JSON.stringify(doc).includes('TOKEN'));
}
{
    const before = posts().length;
    const again = await fel.issue('c1', recibo('solicitud-0001'), ANA);
    equal('repetir la misma solicitud no emite otra vez: devuelve el mismo documento', [again.ok, again.repeated, again.authNumber, posts().length - before], [true, true, 'AUTH-1', 0]);
    equal('y el contador no sube', store.get('condominios/c1/fel_uso/2026-12').pruebas, 1);
}
equal('solicitud sin identificador valido', await errorOf(() => fel.issue('c1', recibo('x'), ANA)), 'invalid-argument');
equal('un tipo de documento que el emisor no tiene activo', await errorOf(() => fel.issue('c1', recibo('solicitud-0002', { docType: 'FACT' }), ANA)), 'failed-precondition');
equal('un documento invalido no deja rastro ni llama a Digifact', [await errorOf(() => fel.issue('c1', recibo('solicitud-0003', { items: [] }), ANA)), store.has('condominios/c1/facturas/solicitud-0003')], ['invalid-argument', false]);
equal('un condominio sin configurar', await errorOf(() => fel.issue('c2', recibo('solicitud-0004'), ANA)), 'failed-precondition');

section('Emitir: rechazos, token vencido y sin respuesta');
{
    respond = (entry) => (entry.url.includes('nuc_json') ? { status: 200, body: { code: 3, message: 'Error de validacion', description: 'NIT del receptor no existe' } } : digifact(entry));
    const r = await fel.issue('c1', recibo('solicitud-0010'), ANA);
    equal('Digifact lo rechaza: se dice el motivo y queda como no certificado', [r.ok, r.message, store.get('condominios/c1/facturas/solicitud-0010').status, store.get('condominios/c1/fel_uso/2026-12').pruebas], [false, 'Error de validacion: NIT del receptor no existe', 'failed', 1]);
    respond = digifact;
    const retry = await fel.issue('c1', recibo('solicitud-0010'), ANA);
    equal('corregido, la misma solicitud si se puede volver a intentar', [retry.ok, store.get('condominios/c1/facturas/solicitud-0010').status, store.get('condominios/c1/facturas/solicitud-0010').error], [true, 'certified', null]);
}
{
    let first = true;
    const logins = () => calls.filter((c) => c.url.endsWith('get_token')).length;
    const before = logins();
    respond = (entry) => { if (entry.url.includes('nuc_json') && first) { first = false; return { status: 401, body: {} }; } return digifact(entry); };
    const r = await fel.issue('c1', recibo('solicitud-0011'), ANA);
    equal('con un 401 pide otro token y reintenta una sola vez', [r.ok, logins() - before, posts().slice(-2).map((p) => p.auth).every((a, i, list) => i === 0 || a !== list[0])], [true, 1, true]);
    respond = digifact;
}
{
    respond = (entry) => (entry.url.includes('nuc_json') ? new Error('socket hang up') : digifact(entry));
    const r = await fel.issue('c1', recibo('solicitud-0012'), ANA);
    equal('sin respuesta de Digifact queda "sin confirmar" (pudo certificarse)', [r.ok, r.uncertain, store.get('condominios/c1/facturas/solicitud-0012').status], [false, true, 'uncertain']);
    respond = digifact;
    equal('no se vuelve a emitir sin revisar', await errorOf(() => fel.issue('c1', recibo('solicitud-0012'), ANA)), 'failed-precondition');
    equal('con la revision hecha (force) si', (await fel.issue('c1', recibo('solicitud-0012', { force: true }), ANA)).ok, true);
}
{
    respond = (entry) => (entry.url.includes('nuc_json') ? { status: 502, body: {} } : digifact(entry));
    const r = await fel.issue('c1', recibo('solicitud-0015'), ANA);
    equal('un error 502 de Digifact sin detalle tambien queda "sin confirmar"', [r.ok, r.uncertain, store.get('condominios/c1/facturas/solicitud-0015').status], [false, true, 'uncertain']);
    respond = (entry) => (entry.url.includes('nuc_json') ? { status: 500, body: { code: 7, message: 'Error interno al validar' } } : digifact(entry));
    const explained = await fel.issue('c1', recibo('solicitud-0016'), ANA);
    equal('si el error trae su explicacion, es un rechazo', [explained.ok, explained.uncertain, store.get('condominios/c1/facturas/solicitud-0016').status], [false, undefined, 'failed']);
    respond = digifact;
}
{
    store.set('condominios/c1/facturas/solicitud-0013', { status: 'processing', createdAt: new Date(clock - 60000).toISOString() });
    equal('un documento que se esta emitiendo no se emite a la vez', await errorOf(() => fel.issue('c1', recibo('solicitud-0013'), ANA)), 'already-exists');
    store.set('condominios/c1/facturas/solicitud-0013', { status: 'processing', createdAt: new Date(clock - 4 * 60000).toISOString() });
    equal('si quedo interrumpido hace mas de 3 minutos se puede retomar', (await fel.issue('c1', recibo('solicitud-0013'), ANA)).ok, true);
}
{
    await fel.saveConfig('c1', config({ active: false }), MASTER);
    equal('con el servicio desactivado no se emite', await errorOf(() => fel.issue('c1', recibo('solicitud-0014'), ANA)), 'failed-precondition');
    await fel.saveConfig('c1', config({ active: true }), MASTER);
}

section('Buscar el nombre de un NIT');
{
    const r = await fel.lookupNit('c1', `${BUYER.slice(0, -1)}-${BUYER.slice(-1)}`);
    equal('devuelve el nombre de la SAT sin las comas', r, { ok: true, nit: BUYER, name: 'JUAN CARLOS PEREZ LOPEZ' });
    yes('pregunta a Shared con el NIT', calls[calls.length - 1].url.includes('DATA1=SHARED_GETINFONITcom') && calls[calls.length - 1].url.includes(`DATA2=NIT%7C${BUYER}`));
    equal('un NIT mal escrito no se consulta', await errorOf(() => fel.lookupNit('c1', '1234567')), 'invalid-argument');
    respond = (entry) => (entry.url.includes('Shared') ? { status: 200, body: { RESPONSE: [] } } : digifact(entry));
    equal('si la SAT no lo conoce', (await fel.lookupNit('c1', BUYER)).ok, false);
    respond = digifact;
}

section('Anular');
{
    equal('falta el motivo', await errorOf(() => fel.cancel('c1', { id: 'solicitud-0001', reason: 'no' }, ANA)), 'invalid-argument');
    equal('un documento que no existe', await errorOf(() => fel.cancel('c1', { id: 'solicitud-9999', reason: 'Error en el monto' }, ANA)), 'not-found');
    store.set('condominios/c1/facturas/solicitud-0020', { status: 'failed' });
    equal('solo se anula un documento certificado', await errorOf(() => fel.cancel('c1', { id: 'solicitud-0020', reason: 'Error en el monto' }, ANA)), 'failed-precondition');
    respond = (entry) => (entry.url.endsWith('/CancelFelGT') ? { status: 200, body: { Codigo: 5, Mensaje: 'Fuera de plazo' } } : digifact(entry));
    const no = await fel.cancel('c1', { id: 'solicitud-0001', reason: 'Error en el monto' }, ANA);
    equal('si Digifact no lo anula, sigue certificado y se dice el motivo', [no.ok, no.message, store.get('condominios/c1/facturas/solicitud-0001').status], [false, 'Fuera de plazo', 'certified']);
    respond = digifact;
    const r = await fel.cancel('c1', { id: 'solicitud-0001', reason: 'Error en el monto' }, ANA);
    const sent = calls[calls.length - 1];
    equal('se anula', r, { ok: true });
    equal('lo que se manda a CancelFelGT', [sent.url, sent.body, /^TOKEN-/.test(sent.auth)], ['https://testnucgt.digifact.com/api/CancelFelGT', { Taxid: SELLER, Autorizacion: 'AUTH-1', IdReceptor: BUYER, FechaEmisionDocumentoAnular: '2026-12-01T10:00:00', MotivoAnulacion: 'Error en el monto', Username: 'USUARIO1' }, true]);
    const doc = store.get('condominios/c1/facturas/solicitud-0001');
    equal('queda anulado con motivo y quien lo anulo, sin perder sus datos', [doc.status, doc.cancelReason, doc.canceledBy, doc.authNumber, doc.total], ['canceled', 'Error en el monto', 'u-admin', 'AUTH-1', 460]);
    equal('cuenta en las anulaciones del mes', store.get('condominios/c1/fel_uso/2026-12').pruebas_anuladas, 1);
    const before = calls.length;
    equal('anular de nuevo no vuelve a llamar a Digifact', [(await fel.cancel('c1', { id: 'solicitud-0001', reason: 'Error en el monto' }, ANA)).repeated, calls.length - before], [true, 0]);
    equal('un documento anulado no se vuelve a emitir con la misma solicitud', await errorOf(() => fel.issue('c1', recibo('solicitud-0001'), ANA)), 'failed-precondition');
}

section('Produccion y ambiente simulado');
{
    await fel.saveConfig('c1', config({ env: 'prod' }), MASTER);
    calls.length = 0;
    const r = await fel.issue('c1', recibo('solicitud-0030'), ANA);
    yes('en produccion va a la direccion de produccion', r.ok && calls.every((c) => c.url.startsWith('https://nucgt.digifact.com/gt.com.apinuc/api/')));
    equal('y cuenta como documento emitido del mes', [store.get('condominios/c1/fel_uso/2026-12').emitidos, store.get('condominios/c1/fel_uso/2026-12').emitidos_RECI, store.get('condominios/c1/facturas/solicitud-0030').env], [1, 1, 'prod']);
    clock = Date.UTC(2027, 0, 1, 5, 59, 0); // 31 de diciembre 23:59 en Guatemala
    await fel.issue('c1', recibo('solicitud-0031'), ANA);
    clock = Date.UTC(2027, 0, 1, 6, 1, 0); // 1 de enero 00:01 en Guatemala
    await fel.issue('c1', recibo('solicitud-0032'), ANA);
    equal('el mes del contador es el de Guatemala', [store.get('condominios/c1/fel_uso/2026-12').emitidos, store.get('condominios/c1/fel_uso/2027-01').emitidos], [2, 1]);

    await felSim.saveConfig('c1', config({ env: 'simulado' }), MASTER);
    calls.length = 0;
    const sim = await felSim.issue('c1', recibo('solicitud-0040'), ANA);
    equal('simulado (emulador): certifica sin llamar a internet y con un PDF de mentira', [sim.ok, /^[0-9A-F-]{36}$/.test(sim.authNumber), calls.length, Buffer.from(sim.pdfBase64, 'base64').toString().startsWith('%PDF')], [true, true, 0, true]);
    equal('simulado: buscar NIT, rechazar a pedido y anular', [(await felSim.lookupNit('c1', BUYER)).ok, (await felSim.issue('c1', recibo('solicitud-0041', { items: [{ description: 'RECHAZAR', qty: 1, price: 5 }] }), ANA)).ok, (await felSim.cancel('c1', { id: 'solicitud-0040', reason: 'Prueba de anulacion' }, ANA)).ok, calls.length], [true, false, true, 0]);
    equal('fuera del emulador un emisor simulado no emite', await errorOf(() => fel.issue('c1', recibo('solicitud-0042'), ANA)), 'failed-precondition');
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) { console.log(failures.map((f) => ` - ${f}`).join('\n')); process.exit(1); }
process.exit(0);
