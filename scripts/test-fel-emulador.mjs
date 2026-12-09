// Facturacion electronica FEL de extremo a extremo contra los emuladores: las funciones (felSaveConfig, felIssue...) llamadas
// como las llama facturar.html, con el emisor "simulado" (no sale nada a Digifact), y las reglas de lo que se lee.
// Usa el condominio de prueba Villa Ferrer y limpia lo suyo al empezar y al terminar.
// Uso: node test-fel-emulador.mjs (tambien corre con npm test; necesita los emuladores y `npm run seed`).
import fs from 'node:fs';
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithCustomToken } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, setDoc, collection } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { connect } from './admin.mjs';
import { PROJECT_ID, EMULATOR } from './lib.mjs';

const seed = JSON.parse(fs.readFileSync(new URL('./dev-seed.json', import.meta.url), 'utf8'));
const admin = connect('emulator');
const A = 'condo-villa-ferrer';
const B = 'condo-los-olivos';
const codeOf = (condoId, role) => seed.condominios.find((c) => c.id === condoId).usuarios.find((u) => u.role === role).code;
const idOf = (condoId, role) => seed.condominios.find((c) => c.id === condoId).usuarios.find((u) => u.role === role).id;

let passed = 0;
const failures = [];
let apps = 0;
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); } else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
async function fails(name, fn, code) {
    try { await fn(); record(name, false, '-> se esperaba un rechazo'); } catch (e) { record(name, String(e.code || '').includes(code), `-> se esperaba ${code}, llego ${e.code || e.message}`); }
}
async function allowed(name, fn) {
    try { await fn(); record(name, true); } catch (e) { record(name, false, `-> se esperaba permitido: ${e.code || e.message}`); }
}
async function loginAs(code) {
    const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake-api-key' }, `fel-${++apps}`);
    const auth = getAuth(app);
    connectAuthEmulator(auth, `http://${EMULATOR.auth}`, { disableWarnings: true });
    const db = getFirestore(app);
    const [host, port] = EMULATOR.firestore.split(':');
    connectFirestoreEmulator(db, host, Number(port));
    const functions = getFunctions(app, 'us-central1');
    connectFunctionsEmulator(functions, ...EMULATOR.functions);
    const result = await httpsCallable(functions, 'login')({ code });
    if (!result.data.success) throw new Error(`No se pudo entrar con el codigo de prueba: ${result.data.error}`);
    await signInWithCustomToken(auth, result.data.token);
    return { db, call: (name, data) => httpsCallable(functions, name)(data).then((r) => r.data) };
}

// NIT inventados con su digito verificador
function nitFrom(body) {
    let sum = 0;
    for (let i = 0; i < body.length; i++) sum += Number(body[i]) * (body.length + 1 - i);
    const mod = (11 - (sum % 11)) % 11;
    return body + (mod === 10 ? 'K' : String(mod));
}
const SELLER = nitFrom('9000001');
const BUYER = nitFrom('8000002');
const ADMIN_ID = idOf(A, 'admin');
const adminDoc = admin.doc(`condominios/${A}/usuarios/${ADMIN_ID}`);
// update reemplaza el mapa entero (las claves llevan punto: no se pueden nombrar como ruta)
const setPrivileges = (map) => adminDoc.update({ privilegios: map });

async function cleanup() {
    await admin.recursiveDelete(admin.collection(`condominios/${A}/facturas`));
    await admin.recursiveDelete(admin.collection(`condominios/${A}/fel_config`));
    await admin.recursiveDelete(admin.collection(`condominios/${A}/fel_uso`));
    await admin.doc(`_privado/fel/emisores/${A}`).delete();
    await admin.recursiveDelete(admin.collection('_privado/rate/fel_emitir'));
    await admin.recursiveDelete(admin.collection('_privado/rate/fel_anular'));
    await admin.recursiveDelete(admin.collection('_privado/rate/fel_nit'));
    // Si una corrida anterior se corto, quita lo que haya dejado en el administrador de prueba
    const left = { ...(((await adminDoc.get()).data() || {}).privilegios || {}) };
    delete left['facturas.ver']; delete left['facturas.anular'];
    await setPrivileges(left);
}
await cleanup();
// Las claves del mapa de privilegios llevan punto: se escriben como mapa completo, conservando lo que hubiera
const previous = ((await adminDoc.get()).data() || {}).privilegios || {};
const withFel = (extra) => setPrivileges({ ...previous, ...extra });

const master = await loginAs(seed.masterCode);
const boss = await loginAs(codeOf(A, 'admin'));
const neighbor = await loginAs(codeOf(A, 'vecino'));
const other = await loginAs(codeOf(B, 'admin'));

const config = {
    condominioId: A, env: 'simulado', taxId: SELLER, username: 'USUARIO1', password: 'clave-de-prueba', sellerName: 'ASOCIACION DE PRUEBA', tipoPersoneria: '724',
    branch: { code: 1, name: 'OFICINA', address: 'CALLE 1', postalCode: '11001', municipio: 'San Felipe', departamento: 'Retalhuleu' },
    docs: { RECI: { enabled: true, frases: [{ tipo: 4, escenario: 5 }] }, RDON: { enabled: true, frases: [{ tipo: 8, escenario: 4 }, { tipo: 4, escenario: 4 }] } }, quota: 1000
};
const recibo = (requestId, extra = {}) => ({ requestId, docType: 'RECI', items: [{ description: 'CUOTA DE MANTENIMIENTO DE PRUEBA', qty: 1, price: 460 }], buyer: { kind: 'NIT', taxId: BUYER, name: 'RECEPTOR DE PRUEBA' }, ...extra });

console.log('\nConexion: solo el Master');
await fails('el administrador no guarda la conexion', () => boss.call('felSaveConfig', config), 'permission-denied');
await fails('ni la prueba', () => boss.call('felTestConnection', {}), 'permission-denied');
await fails('el Master tiene que decir de que condominio', () => master.call('felSaveConfig', { ...config, condominioId: '' }), 'invalid-argument');
equal('el Master guarda la conexion', await master.call('felSaveConfig', config), { ok: true });
equal('y la prueba', await master.call('felTestConnection', { condominioId: A }), { ok: true, env: 'simulado' });
await fails('nadie lee las credenciales desde el navegador (ni el Master)', () => getDoc(doc(master.db, `_privado/fel/emisores/${A}`)), 'permission-denied');
equal('en el servidor quedaron guardadas', ((await admin.doc(`_privado/fel/emisores/${A}`).get()).data() || {}).password, 'clave-de-prueba');
const LOGO = { data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', width: 300, height: 100 };
await fails('el administrador no sube el logo', () => boss.call('felSaveLogo', { logo: LOGO }), 'permission-denied');
equal('el Master sube el logo del emisor', await master.call('felSaveLogo', { condominioId: A, logo: LOGO }), { ok: true });
await fails('un logo que no es PNG se rechaza', () => master.call('felSaveLogo', { condominioId: A, logo: { ...LOGO, data: 'data:image/svg+xml;base64,PHN2Zz4=' } }), 'invalid-argument');

console.log('\nEl administrador lo trae por su rol (desde el 2026-12-09)');
await setPrivileges({ ...previous });
{
    const pub = (await getDoc(doc(boss.db, `condominios/${A}/fel_config/emisor`))).data();
    equal('sin nada marcado, el administrador lee la configuracion publica', [pub.taxId, 'password' in pub], [SELLER, false]);
    await allowed('y el historial', () => getDocs(collection(boss.db, `condominios/${A}/facturas`)));
    equal('y busca un NIT (puede emitir)', (await boss.call('felLookupNit', { nit: BUYER })).ok, true);
}

console.log('\nSin el privilegio (el Master se lo quita)');
await withFel({ 'facturas.ver': false });
await fails('el administrador no lee la configuracion', () => getDoc(doc(boss.db, `condominios/${A}/fel_config/emisor`)), 'permission-denied');
await fails('ni el historial', () => getDocs(collection(boss.db, `condominios/${A}/facturas`)), 'permission-denied');
await fails('ni emite', () => boss.call('felIssue', recibo('emu-solicitud-01')), 'permission-denied');
await fails('ni busca un NIT', () => boss.call('felLookupNit', { nit: BUYER }), 'permission-denied');

console.log('\nCon facturas.ver (trae emitir y anular)');
await withFel({ 'facturas.ver': true });
{
    const pub = (await getDoc(doc(boss.db, `condominios/${A}/fel_config/emisor`))).data();
    equal('lee la configuracion publica, sin nada secreto', [pub.taxId, pub.sellerName, 'password' in pub, 'username' in pub], [SELLER, 'ASOCIACION DE PRUEBA', false, false]);
    equal('lee el logo para el PDF', (await getDoc(doc(boss.db, `condominios/${A}/fel_config/logo`))).data().data, LOGO.data);
    await fails('no escribe el logo desde el navegador', () => setDoc(doc(boss.db, `condominios/${A}/fel_config/logo`), LOGO), 'permission-denied');
    equal('busca el nombre de un NIT', (await boss.call('felLookupNit', { nit: BUYER })).ok, true);
    const r = await boss.call('felIssue', recibo('emu-solicitud-01'));
    equal('emite un recibo', [r.ok, r.total, typeof r.authNumber, typeof r.pdfBase64], [true, 460, 'string', 'string']);
    const saved = (await getDoc(doc(boss.db, `condominios/${A}/facturas/emu-solicitud-01`))).data();
    equal('lo ve en el historial', [saved.status, saved.docType, saved.buyer.taxId, saved.emittedBy, saved.env], ['certified', 'RECI', BUYER, ADMIN_ID, 'simulado']);
    equal('con el establecimiento y las frases con que se emitio', [saved.branch.address, saved.frases], ['CALLE 1', [{ tipo: 4, escenario: 5 }]]);
    equal('y su PDF', (await getDoc(doc(boss.db, `condominios/${A}/facturas/emu-solicitud-01/archivos/pdf`))).data().data, r.pdfBase64);
    const month = (await getDocs(collection(boss.db, `condominios/${A}/fel_uso`))).docs.map((d) => d.data().pruebas);
    equal('el contador del mes', month, [1]);
    equal('repetir la solicitud no emite dos veces', [(await boss.call('felIssue', recibo('emu-solicitud-01'))).repeated, (await getDocs(collection(boss.db, `condominios/${A}/fel_uso`))).docs[0].data().pruebas], [true, 1]);
    equal('un recibo por donacion', (await boss.call('felIssue', recibo('emu-solicitud-02', { docType: 'RDON', buyer: { kind: 'CUI', taxId: '1234567890101', name: 'DONANTE' } }))).ok, true);
    await fails('consumidor final desde Q2,500', () => boss.call('felIssue', recibo('emu-solicitud-03', { buyer: { kind: 'CF' }, items: [{ description: 'x', qty: 1, price: 2500 }] })), 'invalid-argument');
    await fails('una factura, que este emisor no tiene activa', () => boss.call('felIssue', recibo('emu-solicitud-04', { docType: 'FACT' })), 'failed-precondition');
    await fails('no escribe el historial desde el navegador', () => setDoc(doc(boss.db, `condominios/${A}/facturas/falsa`), { status: 'certified' }), 'permission-denied');
    await fails('ni la configuracion', () => setDoc(doc(boss.db, `condominios/${A}/fel_config/emisor`), { env: 'prod' }, { merge: true }), 'permission-denied');
    await fails('ni el contador', () => setDoc(doc(boss.db, `condominios/${A}/fel_uso/2026-12`), { emitidos: 0 }), 'permission-denied');
}

console.log('\nAnular');
await withFel({ 'facturas.ver': true, 'facturas.anular': false });
await fails('sin facturas.anular no anula', () => boss.call('felCancel', { id: 'emu-solicitud-01', reason: 'Error en el monto' }), 'permission-denied');
equal('pero sigue emitiendo', (await boss.call('felIssue', recibo('emu-solicitud-05'))).ok, true);
await withFel({ 'facturas.ver': true });
equal('con el privilegio anula', await boss.call('felCancel', { id: 'emu-solicitud-01', reason: 'Error en el monto' }), { ok: true });
equal('queda anulado en el historial', (await getDoc(doc(boss.db, `condominios/${A}/facturas/emu-solicitud-01`))).data().status, 'canceled');

console.log('\nOtros usuarios');
await fails('un vecino no lee el historial', () => getDocs(collection(neighbor.db, `condominios/${A}/facturas`)), 'permission-denied');
await fails('ni emite', () => neighbor.call('felIssue', recibo('emu-solicitud-06')), 'permission-denied');
await fails('el administrador de otro condominio no lee este historial', () => getDocs(collection(other.db, `condominios/${A}/facturas`)), 'permission-denied');
await allowed('el Master si lo lee', () => getDocs(collection(master.db, `condominios/${A}/facturas`)));
equal('el Master emite en el condominio que elige', (await master.call('felIssue', { ...recibo('emu-solicitud-07'), condominioId: A })).ok, true);
equal('y queda a nombre del Master', (await admin.doc(`condominios/${A}/facturas/emu-solicitud-07`).get()).data().emittedBy, 'master');

await cleanup();
await setPrivileges(previous);
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) { console.log(failures.map((f) => ` - ${f}`).join('\n')); process.exit(1); }
process.exit(0);
