// Pruebas del ingreso facil (entrar con el Face ID, la huella o el PIN del telefono, o con el ingreso recordado del vecino), sin
// emuladores: la comprobacion de la llave (functions/src/webauthn.js) con un telefono de mentira que firma de verdad
// (telefono-falso.mjs), la funcion easyLogin con una base simulada, el modulo del navegador (ingreso-facil.js) de punta a punta
// contra esa funcion, y lo que deben tener la pagina de ingreso, las reglas y el indice de funciones.
// Uso: node test-ingreso-facil.mjs (tambien corre con npm test).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { createPhone, b64url, fromB64url, cbor } from './telefono-falso.mjs';

const require = createRequire(import.meta.url);
let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);
const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
const errOf = async (fn) => { try { await fn(); return 'sin error'; } catch (e) { return e.message; } };
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

// ═══ 1. La comprobacion de la llave ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\nLlave del telefono: alta y firma (webauthn.js)');
const W = require('../functions/src/webauthn.js');
{
    equal('garita.app y su espejo son paginas permitidas, cada una con su dominio', [W.rpIdOf('https://garita.app'), W.rpIdOf('https://www.garita.app'), W.rpIdOf('https://sisdel-datacenter.web.app')], ['garita.app', 'garita.app', 'sisdel-datacenter.web.app']);
    equal('otra pagina no (ni una que se le parezca)', [W.rpIdOf('https://garita.app.evil.com'), W.rpIdOf('https://evil.com'), W.rpIdOf('http://garita.app'), W.rpIdOf(''), W.rpIdOf('constructor')], ['', '', '', '', '']);
    equal('localhost solo con los emuladores', [W.rpIdOf('http://localhost:5050'), W.rpIdOf('http://localhost:5050', { local: true }), W.rpIdOf('http://localhost.evil.com', { local: true }), W.rpIdOf('http://127.0.0.1:5050', { local: true })], ['', 'localhost', '', '']);

    const phone = createPhone();
    const challenge = W.newChallenge();
    const user = { id: Buffer.from('condo1/u-ana'), name: 'Ana - Condominio' };
    const created = phone.wire(await phone.create({ publicKey: { challenge: fromB64url(challenge), rp: { id: 'garita.app' }, user } }));
    const key = W.verifyRegistration({ credential: created, challenge });
    equal('el alta devuelve el identificador, la llave publica (P-256) y el dominio', [key.credentialId === created.id, key.publicKey.kty, key.publicKey.crv, key.alg, key.rpId, key.signCount], [true, 'EC', 'P-256', -7, 'garita.app', 0]);
    yes('la llave privada no viaja (solo x, y)', !('d' in key.publicKey));
    equal('alta con el reto de otro: rechazada', await errOf(async () => W.verifyRegistration({ credential: created, challenge: W.newChallenge() })), 'el reto no coincide');
    equal('alta sin reto esperado: rechazada', await errOf(async () => W.verifyRegistration({ credential: created, challenge: '' })), 'el reto no coincide');
    equal('alta con otro identificador: rechazada', await errOf(async () => W.verifyRegistration({ credential: { ...created, id: b64url(crypto.randomBytes(20)) }, challenge })), 'el identificador de la llave no coincide');
    equal('alta incompleta: rechazada', await errOf(async () => W.verifyRegistration({ credential: { id: created.id, response: {} }, challenge })), 'alta incompleta');
    equal('alta con basura en lugar de la llave: rechazada', /cbor|incompleto|alta/.test(await errOf(async () => W.verifyRegistration({ credential: { id: created.id, response: { clientDataJSON: created.response.clientDataJSON, attestationObject: b64url(crypto.randomBytes(80)) } }, challenge }))), true);

    // Otra pagina (phishing): el navegador pone SU direccion en lo que firma
    const evil = createPhone({ origin: 'https://garita.app.evil.com', rpId: 'garita.app' });
    const evilCreated = evil.wire(await evil.create({ publicKey: { challenge: fromB64url(challenge), user } }));
    equal('alta pedida desde otra pagina: rechazada', await errOf(async () => W.verifyRegistration({ credential: evilCreated, challenge })), 'pagina no permitida');
    const otherRp = createPhone({ origin: 'https://garita.app', rpId: 'otro.com' });
    equal('alta con una llave de otro dominio: rechazada', await errOf(async () => W.verifyRegistration({ credential: otherRp.wire(await otherRp.create({ publicKey: { challenge: fromB64url(challenge), user } })), challenge })), 'la llave es de otro dominio');
    const noFace = createPhone({ verified: false });
    equal('alta sin que el telefono reconozca a la persona: rechazada', await errOf(async () => W.verifyRegistration({ credential: noFace.wire(await noFace.create({ publicKey: { challenge: fromB64url(challenge), user } })), challenge })), 'el telefono no reconocio a la persona');

    // Firma
    const stored = { publicKey: key.publicKey, alg: key.alg, signCount: key.signCount, rpId: key.rpId };
    const c2 = W.newChallenge();
    const signed = phone.wire(await phone.get({ publicKey: { challenge: fromB64url(c2) } }));
    equal('la firma del telefono se acepta', W.verifyAssertion({ credential: signed, challenge: c2, stored }).signCount, 0);
    equal('trae de quien es la llave (condominio/usuario)', fromB64url(signed.response.userHandle).toString(), 'condo1/u-ana');
    equal('la misma firma con otro reto: rechazada', await errOf(async () => W.verifyAssertion({ credential: signed, challenge: W.newChallenge(), stored })), 'el reto no coincide');
    const other = createPhone();
    await other.create({ publicKey: { challenge: fromB64url(challenge), user } });
    const forged = other.wire(await other.get({ publicKey: { challenge: fromB64url(c2) } }));
    equal('la firma de OTRO telefono (otra llave): rechazada', await errOf(async () => W.verifyAssertion({ credential: forged, challenge: c2, stored })), 'la firma no es de esta llave');
    const tampered = { ...signed, response: { ...signed.response, authenticatorData: b64url(Buffer.concat([fromB64url(signed.response.authenticatorData).subarray(0, 36), Buffer.from([9])])) } };
    equal('datos cambiados despues de firmar: rechazada', await errOf(async () => W.verifyAssertion({ credential: tampered, challenge: c2, stored })), 'la firma no es de esta llave');
    equal('un alta no sirve como firma', /incompleta|esperada/.test(await errOf(async () => W.verifyAssertion({ credential: created, challenge, stored }))), true);
    equal('una firma no sirve como alta', await errOf(async () => W.verifyRegistration({ credential: { ...signed, response: { ...signed.response, attestationObject: created.response.attestationObject } }, challenge: c2 })), 'operacion no esperada');
    phone.state.verified = false;
    const c3 = W.newChallenge();
    equal('firma sin reconocer a la persona (sin cara ni huella): rechazada', await errOf(async () => W.verifyAssertion({ credential: phone.wire(await phone.get({ publicKey: { challenge: fromB64url(c3) } })), challenge: c3, stored })), 'el telefono no reconocio a la persona');
    phone.state.verified = true;
    phone.state.origin = 'https://evil.com';
    equal('firma pedida desde otra pagina: rechazada', await errOf(async () => W.verifyAssertion({ credential: phone.wire(await phone.get({ publicKey: { challenge: fromB64url(c3) } })), challenge: c3, stored })), 'pagina no permitida');
    phone.state.origin = 'https://sisdel-datacenter.web.app';
    equal('firma desde el espejo con una llave de garita.app: rechazada', await errOf(async () => W.verifyAssertion({ credential: phone.wire(await phone.get({ publicKey: { challenge: fromB64url(c3) } })), challenge: c3, stored })), 'la llave es de otro dominio');

    // Windows Hello (RSA) y un equipo que lleva la cuenta de usos
    const hello = createPhone({ alg: -257, counter: true });
    const hc = W.newChallenge();
    const helloKey = W.verifyRegistration({ credential: hello.wire(await hello.create({ publicKey: { challenge: fromB64url(hc), user } })), challenge: hc });
    equal('alta con una llave RSA (Windows Hello)', [helloKey.publicKey.kty, helloKey.alg, helloKey.signCount], ['RSA', -257, 1]);
    const helloStored = { publicKey: helloKey.publicKey, alg: -257, signCount: helloKey.signCount, rpId: helloKey.rpId };
    const hSigned = hello.wire(await hello.get({ publicKey: { challenge: fromB64url(hc) } }));
    equal('su firma se acepta y el contador sube', W.verifyAssertion({ credential: hSigned, challenge: hc, stored: helloStored }).signCount, 2);
    equal('la misma firma otra vez (contador repetido): rechazada', await errOf(async () => W.verifyAssertion({ credential: hSigned, challenge: hc, stored: { ...helloStored, signCount: 2 } })), 'contador de la llave repetido');

    // CBOR
    equal('lee enteros, bytes, texto, listas y mapas', (() => { const [v] = W.decodeCbor(cbor(new Map([[1, 2], [-3, Buffer.from([7])], ['a', [1, 'b', true, null]]]))); return [v.get(1), v.get(-3)[0], v.get('a')]; })(), [2, 7, [1, 'b', true, null]]);
    equal('rechaza largos indefinidos y datos cortados', [await errOf(async () => W.decodeCbor(Buffer.from([0x5f, 0x41, 0x00, 0xff]))), /incompleto|range|bounds/i.test(await errOf(async () => W.decodeCbor(Buffer.from([0x58, 0x20, 1, 2]))))], ['cbor: largo indefinido', true]);
    equal('rechaza demasiados niveles', await errOf(async () => W.decodeCbor(Buffer.concat([Buffer.alloc(12, 0x81), Buffer.from([0])]))), 'cbor: demasiados niveles');
    equal('una llave de una curva que no se admite: rechazada', await errOf(async () => W.coseToJwk(new Map([[1, 2], [3, -7], [-1, 2], [-2, Buffer.alloc(32)], [-3, Buffer.alloc(32)]]))), 'llave: curva no admitida');
}

// ═══ 2. La funcion easyLogin con una base simulada ═════════════════════════════════════════════════════════════════════════════
console.log('\nServidor: activar y entrar (easyLogin, base simulada)');
const store = new Map();
const snapOf = (path) => ({ exists: store.has(path), data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined), id: path.split('/').pop(), ref: docRef(path) });
function docRef(path) {
    return {
        path, id: path.split('/').pop(),
        get: async () => snapOf(path),
        delete: async () => { store.delete(path); },
        set: async (data) => { store.set(path, structuredClone(data)); },
        create: async (data) => { if (store.has(path)) throw new Error('ya existe'); store.set(path, structuredClone(data)); },
        update: async (data) => { if (!store.has(path)) throw new Error('no existe'); store.set(path, { ...store.get(path), ...structuredClone(data) }); }
    };
}
function collectionRef(path, filters = []) {
    return {
        doc: (id) => docRef(`${path}/${id}`),
        where: (field, op, value) => collectionRef(path, [...filters, [field, op, value]]),
        get: async () => {
            const docs = [...store.keys()].filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'))
                .filter((k) => filters.every(([f, op, v]) => op === '==' && store.get(k)[f] === v)).map(snapOf);
            return { docs, size: docs.length, empty: !docs.length };
        }
    };
}
const fakeDb = {
    doc: docRef, collection: (path) => collectionRef(path),
    runTransaction: async (fn) => fn({ get: async (ref) => ref.get(), set: (ref, data) => store.set(ref.path, structuredClone(data)), update: (ref, data) => store.set(ref.path, { ...store.get(ref.path), ...structuredClone(data) }) })
};
const tokens = [];
const fakeAuth = { createCustomToken: async (uid, claims) => { tokens.push({ uid, claims }); return `token-de-${uid}`; } };
process.env.FUNCTIONS_EMULATOR = 'true';
// El registro del servidor (quien entro y como) no se imprime en la prueba, pero se guarda para revisar que nunca lleve claves
const logged = [];
const writeOut = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => (/^\{"[\s\S]*"severity"/.test(String(chunk)) ? (logged.push(String(chunk)), true) : writeOut(chunk, ...rest));
const firebasePath = require.resolve('../functions/src/firebase.js');
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db: fakeDb, auth: fakeAuth } };
const { easyLogin, MAX_DEVICES, REMEMBER_IDLE_MS, STAFF_REMEMBER_IDLE_MS, userHandle, parseHandle } = require('../functions/src/ingreso-facil.js');
const { login } = require('../functions/src/auth.js');

const ORIGIN = 'https://garita.app';
let ipCounter = 0;
const req = (data, session, { origin = ORIGIN, ip, ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)' } = {}) => ({
    auth: session ? { uid: session.uid, token: { role: session.role, condominioId: session.condominioId } } : null, data,
    rawRequest: { headers: { origin, 'user-agent': ua, 'x-forwarded-for': ip || `10.1.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}` }, ip: '127.0.0.1' }
});
const call = (data, session, opts) => easyLogin.run(req(data, session, opts));
const codeOf = async (p) => { try { await p; return 'sin error'; } catch (e) { return e.code || e.message; } };
const devices = (condo = 'c1') => [...store.keys()].filter((k) => k.startsWith(`condominios/${condo}/ingreso_dispositivos/`)).map((k) => ({ id: k.split('/').pop(), ...store.get(k) }));

function seed() {
    store.clear();
    store.set('condominios/c1', { name: 'Residencial Prueba', active: true });
    store.set('condominios/c2', { name: 'Otro Condominio', active: true });
    const user = (c, id, role, extra = {}) => store.set(`condominios/${c}/usuarios/${id}`, { name: `Nombre ${id}`, role, casa: 'Casa 12', active: true, ...extra });
    user('c1', 'u-ana', 'vecino'); user('c1', 'u-guardia', 'policia'); user('c1', 'u-admin', 'admin'); user('c1', 'u-oper', 'operador'); user('c2', 'u-ana', 'vecino');
    const code = (code, c, userId, role, createdAt = '2026-11-01T00:00:00.000Z') => store.set(`codigos/${code}`, { condominioId: c, userId, role, createdAt });
    code('ANA111', 'c1', 'u-ana', 'vecino'); code('GUA222', 'c1', 'u-guardia', 'policia'); code('ADM333', 'c1', 'u-admin', 'admin'); code('OPE444', 'c1', 'u-oper', 'operador'); code('ANA999', 'c2', 'u-ana', 'vecino');
}
const ANA = { uid: 'u-ana', role: 'vecino', condominioId: 'c1' };
const GUARD = { uid: 'u-guardia', role: 'policia', condominioId: 'c1' };
const ADMIN = { uid: 'u-admin', role: 'admin', condominioId: 'c1' };

// Activa el Face ID de un telefono para esa sesion. Devuelve la respuesta del alta
async function activate(phone, session, opts) {
    const options = await call({ action: 'options' }, session, opts);
    if (!options.biometria) return options;
    const created = await phone.create({ publicKey: phone.optionsFromServer(options.publicKey) });
    return call({ action: 'register', credential: phone.wire(created) }, session, opts);
}
async function enterWith(phone, opts) {
    const ch = await call({ action: 'challenge' }, null, opts);
    const signed = await phone.get({ publicKey: phone.optionsFromServer(ch.publicKey) });
    return { result: await call({ action: 'enter', credential: phone.wire(signed) }, null, opts), signed: phone.wire(signed) };
}

{
    seed();
    equal('el identificador que guarda el telefono dice condominio y usuario, sin datos personales', [fromB64url(userHandle('c1', 'u-ana')).toString(), parseHandle(userHandle('c1', 'u-ana')), userHandle('c'.repeat(40), 'u'.repeat(40))], ['c1/u-ana', { condoId: 'c1', userId: 'u-ana' }, '']);
    equal('uno mal formado no se acepta', [parseHandle(b64url('c1')), parseHandle(b64url('c1/u/x')), parseHandle(b64url('c 1/u')), parseHandle(''), parseHandle(null)], [null, null, null, null, null]);

    equal('sin sesion no se puede activar nada', [await codeOf(call({ action: 'options' })), await codeOf(call({ action: 'register' })), await codeOf(call({ action: 'remember' }))], ['unauthenticated', 'unauthenticated', 'unauthenticated']);
    equal('una accion que no existe se rechaza', await codeOf(call({ action: 'borrar' })), 'invalid-argument');
    equal('el Master no tiene ingreso facil: siempre entra con su clave', (await call({ action: 'options' }, { uid: 'master', role: 'master' })).reason, 'master');

    const options = await call({ action: 'options' }, ANA);
    equal('al vecino se le ofrecen las dos formas', [options.ok, options.biometria, options.recordar, options.name, options.condo], [true, true, true, 'Nombre u-ana', 'Residencial Prueba']);
    equal('la llave que se pide: de este equipo, que reconozca a la persona y atada a garita.app', [options.publicKey.rp.id, options.publicKey.authenticatorSelection.authenticatorAttachment, options.publicKey.authenticatorSelection.userVerification, options.publicKey.authenticatorSelection.residentKey, options.publicKey.attestation, options.publicKey.user.id === userHandle('c1', 'u-ana')], ['garita.app', 'platform', 'required', 'required', 'none', true]);
    equal('al guardia y al administrador tambien se les ofrece recordar (desde el 2026-12-18, sin Face ID)', [(await call({ action: 'options' }, GUARD)).recordar, (await call({ action: 'options' }, ADMIN)).recordar, (await call({ action: 'options' }, GUARD)).biometria], [true, true, true]);
    equal('desde una pagina que no es garita.app no se ofrece la llave', (await call({ action: 'options' }, ANA, { origin: 'https://evil.com' })).biometria, false);
    yes('pedir las opciones no escribe ningun telefono', devices().length === 0);

    // Alta y entrada
    const phone = createPhone();
    const registered = await activate(phone, ANA);
    equal('el alta queda guardada', [registered.ok, registered.kind, registered.name, registered.condo], [true, 'biometria', 'Nombre u-ana', 'Residencial Prueba']);
    const saved = devices()[0];
    equal('guarda la llave publica, de quien es y la huella de su clave (nunca la clave)', [saved.id === sha256(phone.state.lastCreated), saved.kind, saved.userId, saved.role, saved.codeHash === sha256('ANA111'), saved.publicKey.kty, saved.rpId, saved.device, saved.revokedAt], [true, 'biometria', 'u-ana', 'vecino', true, 'EC', 'garita.app', 'iPhone', null]);
    yes('en la base no queda la clave de acceso ni la llave privada', !JSON.stringify(devices()).includes('ANA111') && !('d' in saved.publicKey));

    tokens.length = 0;
    const first = await enterWith(phone);
    equal('con el Face ID entra: la misma sesion que con la clave', [first.result.success, first.result.token, first.result.role, first.result.redirect, first.result.via, first.result.session.userId, first.result.session.condominioId, first.result.session.condominioName, first.result.user.name], [true, 'token-de-u-ana', 'vecino', 'vecino.html', 'biometria', 'u-ana', 'c1', 'Residencial Prueba', 'Nombre u-ana']);
    equal('la sesion se firma para ese usuario y ese condominio', tokens, [{ uid: 'u-ana', claims: { role: 'vecino', condominioId: 'c1' } }]);
    yes('la sesion NO trae la clave de acceso', !('code' in first.result.session) && !JSON.stringify(first.result).includes('ANA111'));
    equal('se anota el uso', [devices()[0].uses, !!devices()[0].lastUsedAt], [1, true]);
    equal('la misma firma otra vez (copiada) no entra', [(await call({ action: 'enter', credential: first.signed })).success, (await call({ action: 'enter', credential: first.signed })).retry], [false, true]);
    equal('otra firma nueva si entra', (await enterWith(phone)).result.success, true);

    // Con la clave (login) sigue igual, y trae la clave en la sesion como siempre
    const byCode = await login.run(req({ code: 'ana111' }));
    equal('entrar con la clave sigue igual', [byCode.success, byCode.redirect, byCode.session.code, byCode.session.userId, byCode.user.casa], [true, 'vecino.html', 'ANA111', 'u-ana', 'Casa 12']);
    equal('una clave que no existe no entra', (await login.run(req({ code: 'NOEXISTE' }))).error, 'Código de acceso no válido');

    // Retos
    const stale = await call({ action: 'challenge' });
    const realNow = Date.now;
    Date.now = () => realNow() + 6 * 60 * 1000;
    const late = await call({ action: 'enter', credential: phone.wire(await phone.get({ publicKey: phone.optionsFromServer(stale.publicKey) })) });
    Date.now = realNow;
    equal('un reto vencido (mas de 5 minutos) no entra y pide tocar otra vez', [late.success, late.retry], [false, true]);
    const invented = await call({ action: 'enter', credential: phone.wire(await phone.get({ publicKey: { challenge: crypto.randomBytes(40) } })) });
    equal('un reto que no hizo el servidor no entra', invented.success, false);
    const regChallenge = (await call({ action: 'options' }, ANA)).publicKey.challenge;
    equal('el reto del alta no sirve para entrar', (await call({ action: 'enter', credential: phone.wire(await phone.get({ publicKey: { challenge: fromB64url(regChallenge) } })) })).success, false);
    const loginChallenge = (await call({ action: 'challenge' })).publicKey.challenge;
    const p2 = createPhone();
    const wrongPurpose = await call({ action: 'register', credential: p2.wire(await p2.create({ publicKey: { challenge: fromB64url(loginChallenge), user: { id: Buffer.from('c1/u-guardia') } } })) }, GUARD);
    equal('el reto de entrar no sirve para dar de alta', wrongPurpose.reason, 'reto');
    const anaOptions = await call({ action: 'options' }, ANA);
    const stolen = await call({ action: 'register', credential: p2.wire(await p2.create({ publicKey: p2.optionsFromServer(anaOptions.publicKey) })) }, GUARD);
    equal('el reto del alta de un usuario no sirve a otro', stolen.reason, 'reto');
    equal('desde otra pagina no se da reto', (await call({ action: 'challenge' }, null, { origin: 'https://evil.com' })).ok, false);

    // Un telefono que el servidor no conoce, o una firma con el nombre de otro
    const stranger = createPhone();
    await stranger.create({ publicKey: { challenge: crypto.randomBytes(32), user: { id: Buffer.from('c1/u-admin') } } });
    const strangerTry = await enterWith(stranger);
    equal('una llave que nunca se dio de alta no entra (aunque diga ser el administrador)', [strangerTry.result.success, strangerTry.result.gone], [false, true]);
    const anaKey = phone.keys.get(phone.state.lastCreated);
    anaKey.userHandle = Buffer.from('c1/u-admin');
    const disguised = await enterWith(phone);
    equal('la llave de Ana diciendo ser el administrador no entra', [disguised.result.success, tokens.some((t) => t.uid === 'u-admin')], [false, false]);
    anaKey.userHandle = Buffer.from('c2/u-ana');
    equal('ni en otro condominio', (await enterWith(phone)).result.success, false);
    anaKey.userHandle = Buffer.from('c1/u-ana');

    // El usuario o el condominio dejan de estar activos
    store.get('condominios/c1/usuarios/u-ana').active = false;
    const inactive = await enterWith(phone);
    equal('usuario desactivado: no entra y lo dice (el telefono sigue activado por si lo reactivan)', [inactive.result.success, inactive.result.error, !!inactive.result.gone, devices()[0].revokedAt], [false, 'Usuario inactivo. Contacte al administrador.', false, null]);
    store.get('condominios/c1/usuarios/u-ana').active = true;
    store.get('condominios/c1').active = false;
    equal('condominio inactivo: no entra', (await enterWith(phone)).result.error, 'El condominio no está activo');
    store.get('condominios/c1').active = true;
    store.get('condominios/c1/usuarios/u-oper').privilegios = {};
    const operPhone = createPhone();
    equal('un operador sin ninguna pagina tampoco entra con el Face ID', [(await activate(operPhone, { uid: 'u-oper', role: 'operador', condominioId: 'c1' })).ok, (await enterWith(operPhone)).result.error], [true, 'Su usuario no tiene accesos asignados. Contacte al administrador.']);

    // Le cambian la clave: todos sus telefonos dejan de servir
    store.delete('codigos/ANA111');
    store.set('codigos/ANA555', { condominioId: 'c1', userId: 'u-ana', role: 'vecino', createdAt: '2026-11-27T00:00:00.000Z' });
    const changed = await enterWith(phone);
    const anaDevice = () => devices().find((d) => d.userId === 'u-ana' && d.kind === 'biometria');
    equal('si le cambian la clave, el telefono deja de entrar y queda anulado', [changed.result.success, changed.result.gone, anaDevice().revokedBy], [false, true, 'clave']);
    equal('y sigue sin entrar', (await enterWith(phone)).result.gone, true);
    const again = await activate(phone, ANA);
    equal('entra con la clave nueva y lo activa otra vez', [again.ok, (await enterWith(phone)).result.success, devices().find((d) => d.userId === 'u-ana' && !d.revokedAt).codeHash === sha256('ANA555')], [true, true, true]);

    // Quitar el ingreso facil de un telefono
    equal('quitarlo de este telefono lo anula en el servidor', [(await call({ action: 'forget', c: 'c1', key: phone.state.lastCreated })).ok, devices().find((d) => d.id === sha256(phone.state.lastCreated)).revokedBy, (await enterWith(phone)).result.gone], [true, 'usuario', true]);
    equal('quitar uno que no existe no falla ni dice nada', await call({ action: 'forget', c: 'c1', key: 'x'.repeat(30) }), { ok: true });
}

console.log('\nServidor: el ingreso recordado del vecino (sin Face ID ni huella)');
{
    seed();
    const remembered = await call({ action: 'remember' }, ANA, { ua: 'Mozilla/5.0 (Linux; Android 8.0)' });
    equal('el vecino puede pedir que el telefono recuerde su ingreso', [remembered.ok, remembered.kind, /^[A-Za-z0-9_-]{43}$/.test(remembered.token), remembered.name], [true, 'recordado', true, 'Nombre u-ana']);
    const saved = devices()[0];
    equal('en la base queda solo la huella de la clave al azar', [saved.id === sha256(remembered.token), saved.kind, saved.device, JSON.stringify(devices()).includes(remembered.token), JSON.stringify(devices()).includes('ANA111')], [true, 'recordado', 'Android', false, false]);
    // Desde el 2026-12-18 tambien el personal (pedido del usuario: "no pedir face id porque muchos pasos para activar, mejor solo
    // recordar clave"); el Master nunca
    const staffGuard = await call({ action: 'remember' }, GUARD, { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' });
    const staffAdmin = await call({ action: 'remember' }, ADMIN);
    equal('el guardia y el administrador tambien pueden, sin Face ID', [staffGuard.ok, staffGuard.kind, staffAdmin.ok, staffAdmin.kind], [true, 'recordado', true, 'recordado']);
    const asAdmin = await call({ action: 'token', c: 'c1', token: staffAdmin.token });
    equal('y entran con un toque, como el vecino', [asAdmin.success, asAdmin.via, asAdmin.session.userId, (await call({ action: 'token', c: 'c1', token: staffGuard.token })).success], [true, 'recordado', 'u-admin', true]);
    const operTry = await call({ action: 'remember' }, { uid: 'u-oper', role: 'operador', condominioId: 'c1' });
    equal('al operador sin ninguna pagina se le recuerda, pero no entra (el ingreso es el mismo que con la clave)', [operTry.ok, (await call({ action: 'token', c: 'c1', token: operTry.token })).success], [true, false]);
    equal('el Master no', (await call({ action: 'remember' }, { uid: 'master', role: 'master', condominioId: null })).ok, false);
    // El personal: vence a los 30 dias sin usarse (el vecino a los 90)
    const staffPath = `condominios/c1/ingreso_dispositivos/${sha256(staffAdmin.token)}`;
    store.get(staffPath).lastUsedAt = new Date(Date.now() - STAFF_REMEMBER_IDLE_MS + 60000).toISOString();
    equal('el administrador a punto de cumplir 30 dias sin usarlo todavia entra', (await call({ action: 'token', c: 'c1', token: staffAdmin.token })).success, true);
    store.get(staffPath).lastUsedAt = new Date(Date.now() - STAFF_REMEMBER_IDLE_MS - 60000).toISOString();
    const staffExpired = await call({ action: 'token', c: 'c1', token: staffAdmin.token });
    equal('pasados 30 dias sin entrar, el del personal vence', [staffExpired.success, staffExpired.gone, store.get(staffPath).revokedBy], [false, true, 'vencido']);
    // El guardia pasa a ser administrador: lo recordo como guardia y ya no entra solo
    store.get('condominios/c1/usuarios/u-guardia').role = 'admin';
    const guardUp = await call({ action: 'token', c: 'c1', token: staffGuard.token });
    equal('si al personal le cambian el rol, su ingreso recordado deja de servir', [guardUp.success, guardUp.gone, store.get(`condominios/c1/ingreso_dispositivos/${sha256(staffGuard.token)}`).revokedBy], [false, true, 'rol']);
    store.get('condominios/c1/usuarios/u-guardia').role = 'policia';

    const entered = await call({ action: 'token', c: 'c1', token: remembered.token });
    equal('con el ingreso recordado entra', [entered.success, entered.token, entered.redirect, entered.via, entered.session.userId, 'code' in entered.session], [true, 'token-de-u-ana', 'vecino.html', 'recordado', 'u-ana', false]);
    equal('una clave al azar que no existe no entra', [(await call({ action: 'token', c: 'c1', token: b64url(crypto.randomBytes(32)) })).gone, (await call({ action: 'token', c: 'c1', token: 'corta' })).gone], [true, true]);
    equal('la de un condominio no sirve en otro', (await call({ action: 'token', c: 'c2', token: remembered.token })).gone, true);
    const phone = createPhone();
    await activate(phone, ANA);
    equal('el identificador de una llave de Face ID no sirve como ingreso recordado', (await call({ action: 'token', c: 'c1', token: phone.state.lastCreated.padEnd(43, 'A') })).success, false);

    // Vence a los 90 dias sin usarse
    const path = `condominios/c1/ingreso_dispositivos/${sha256(remembered.token)}`;
    store.get(path).lastUsedAt = new Date(Date.now() - REMEMBER_IDLE_MS + 60000).toISOString();
    equal('a punto de cumplir 90 dias sin usarse todavia entra', (await call({ action: 'token', c: 'c1', token: remembered.token })).success, true);
    store.get(path).lastUsedAt = new Date(Date.now() - REMEMBER_IDLE_MS - 60000).toISOString();
    const expired = await call({ action: 'token', c: 'c1', token: remembered.token });
    equal('pasados 90 dias sin entrar, vence', [expired.success, expired.gone, store.get(path).revokedBy], [false, true, 'vencido']);

    // El vecino pasa a ser personal: el telefono ya no entra solo
    const r2 = await call({ action: 'remember' }, ANA);
    store.get('condominios/c1/usuarios/u-ana').role = 'admin';
    const promoted = await call({ action: 'token', c: 'c1', token: r2.token });
    equal('si el vecino pasa a ser administrador, su ingreso recordado deja de servir', [promoted.success, promoted.gone, store.get(`condominios/c1/ingreso_dispositivos/${sha256(r2.token)}`).revokedBy], [false, true, 'rol']);
    store.get('condominios/c1/usuarios/u-ana').role = 'vecino';

    // Cambio de clave
    const r3 = await call({ action: 'remember' }, ANA);
    store.delete('codigos/ANA111');
    store.set('codigos/ANA777', { condominioId: 'c1', userId: 'u-ana', role: 'vecino', createdAt: '2026-11-27T00:00:00.000Z' });
    equal('si le cambian la clave, el ingreso recordado deja de servir', [(await call({ action: 'token', c: 'c1', token: r3.token })).gone, store.get(`condominios/c1/ingreso_dispositivos/${sha256(r3.token)}`).revokedBy], [true, 'clave']);

    // Tope de telefonos
    seed();
    const list = [];
    for (let i = 0; i < MAX_DEVICES + 2; i++) {
        const r = await call({ action: 'remember' }, ANA, { ip: `10.9.0.${i}` });
        list.push(r.token);
        store.get(`condominios/c1/ingreso_dispositivos/${sha256(r.token)}`).createdAt = new Date(Date.UTC(2026, 10, 1 + i)).toISOString();
    }
    const live = devices().filter((d) => !d.revokedAt);
    equal(`hasta ${MAX_DEVICES} telefonos por usuario: el sexto suelta al mas viejo`, [live.length, devices().filter((d) => d.revokedBy === 'reemplazado').length, (await call({ action: 'token', c: 'c1', token: list[0] })).gone, (await call({ action: 'token', c: 'c1', token: list[list.length - 1] })).success], [MAX_DEVICES, 2, true, true]);

    // Limites
    seed();
    let blockedAt = 0;
    for (let i = 1; i <= 45 && !blockedAt; i++) {
        const r = await call({ action: 'token', c: 'c1', token: b64url(crypto.randomBytes(32)) }, null, { ip: '10.8.8.8' });
        if (/Demasiados intentos/.test(r.error || '')) blockedAt = i;
    }
    equal('40 intentos fallidos desde una misma red bloquean 15 minutos', blockedAt, 41);
    const ok = await call({ action: 'remember' }, ANA, { ip: '10.8.8.9' });
    equal('desde otra red se sigue entrando', (await call({ action: 'token', c: 'c1', token: ok.token }, null, { ip: '10.8.8.9' })).success, true);
    yes('el registro del servidor dice quien entro y como, y nunca lleva la clave de acceso ni la clave al azar', logged.some((l) => /"message":"login"/.test(l) && /"via":"recordado"/.test(l)) && logged.some((l) => /"via":"biometria"/.test(l)) && !logged.some((l) => l.includes(ok.token) || /ANA111|ANA555|ADM333/.test(l)));
    let setupBlocked = '';
    for (let i = 0; i < 24 && !setupBlocked; i++) { const r = await codeOf(call({ action: 'options' }, GUARD)); if (r !== 'sin error') setupBlocked = r; }
    equal('y activar tiene su propio tope por usuario', setupBlocked, 'resource-exhausted');
}

// ═══ 3. El modulo del navegador, de punta a punta contra la funcion ════════════════════════════════════════════════════════════
console.log('\nNavegador: ingreso-facil.js con un telefono de mentira');
const Easy = require('../ingreso-facil.js');
const retired = []; // las llaves que la pagina le pidio al telefono dejar de ofrecer
function fakeBrowser({ phone, platform = true, ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1', origin = ORIGIN, session = null, storage = new Map() } = {}) {
    const env = {
        isSecureContext: true, location: { origin },
        navigator: { userAgent: ua, platform: 'iPhone', maxTouchPoints: 5, credentials: phone ? { create: (o) => phone.create(o), get: (o) => phone.get(o) } : undefined },
        PublicKeyCredential: phone ? { isUserVerifyingPlatformAuthenticatorAvailable: async () => platform, signalUnknownCredential: async (o) => { retired.push(o); } } : undefined,
        localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) }
    };
    const state = { session, calls: [] };
    const easy = Easy.create({ env, call: async (data) => { state.calls.push(data.action); return call(data, ['options', 'register', 'remember'].includes(data.action) ? state.session : null, { origin, ua }); } });
    return { easy, env, storage, state };
}
const SESSION = { userId: 'u-ana', condominioId: 'c1', userName: 'Nombre u-ana', condominioName: 'Residencial Prueba', role: 'vecino' };
{
    equal('cada equipo llama a lo suyo por su nombre', [Easy.labelFor('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7)').method, Easy.labelFor('Mozilla/5.0 (Linux; Android 14)').method, Easy.labelFor('Mozilla/5.0 (Windows NT 10.0)').method, Easy.labelFor('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)').method, Easy.labelFor('Mozilla/5.0 (Macintosh)', 'MacIntel', 5).method, Easy.labelFor('').method], ['Face ID', 'huella o rostro', 'Windows Hello', 'Touch ID', 'Face ID', 'la llave de este equipo']);
    equal('los bytes van y vienen como texto', [Easy.toText(Easy.toBytes('AQID-_8')), Easy.toText(new Uint8Array([251, 255]).buffer), [...Easy.toBytes('-_8')]], ['AQID-_8', '-_8', [251, 255]]);
    yes('si el iPhone no deja activar, se dice lo de las Contraseñas de iCloud', /Contraseñas de iCloud/.test(Easy.explain({ name: 'NotAllowedError' }, { ios: true })) && !/iCloud/.test(Easy.explain({ name: 'NotAllowedError' }, { ios: false })));
    yes('al entrar, cancelar dice que toque otra vez o escriba su clave', /escriba su clave/.test(Easy.explain({ name: 'NotAllowedError' }, { entering: true })));
    yes('un mensaje raro del navegador no se muestra tal cual', Easy.explain({ name: 'X', message: '<b>hola</b>' }) === 'No se pudo completar. Inténtelo de nuevo.');

    seed();
    const phone = createPhone();
    const b = fakeBrowser({ phone, session: ANA });
    equal('un telefono nuevo no tiene nada activado', [b.easy.hint(), await b.easy.canBiometrics()], [null, true]);
    equal('sin nada activado no entra solo', (await b.easy.enter()).success, false);
    equal('que se le ofrece se sabe sin preguntar al servidor (la pregunta sale de inmediato)', [await b.easy.offerFor(SESSION), b.state.calls], [{ biometria: true, recordar: true }, []]);
    const offer = await b.easy.prepare();
    equal('despues de entrar con la clave se le ofrece el Face ID', offer, { biometria: true, recordar: true, name: 'Nombre u-ana', condo: 'Residencial Prueba' });
    const done = await b.easy.activate(SESSION);
    equal('lo activa', done, { ok: true, kind: 'biometria' });
    const hint = b.easy.hint();
    equal('el telefono recuerda de quien es (para el boton), nunca la clave', [hint.kind, hint.c, hint.userId, hint.name, hint.condo, hint.key === phone.state.lastCreated, [...b.storage.values()].join(' ').includes('ANA111')], ['biometria', 'c1', 'u-ana', 'Nombre u-ana', 'Residencial Prueba', true, false]);
    equal('una segunda alta sin pedir otro reto no sale', (await b.easy.activate(SESSION)).ok, false);

    // Otra visita: la sesion ya no existe, solo el telefono
    b.state.session = null;
    b.state.calls.length = 0;
    equal('al abrir la pagina pide el reto por adelantado', [await b.easy.prefetch(), b.state.calls], [true, ['challenge']]);
    const entered = await b.easy.enter();
    equal('al tocar el boton entra con el Face ID, sin pedir nada mas al servidor antes de firmar', [entered.success, entered.via, entered.session.userId, b.state.calls], [true, 'biometria', 'u-ana', ['challenge', 'enter']]);
    equal('otra vez: pide un reto nuevo (cada uno sirve una vez)', [(await b.easy.enter()).success, b.state.calls.filter((a) => a === 'challenge').length], [true, 2]);
    phone.state.cancel = true;
    const canceled = await b.easy.enter();
    equal('si cancela el Face ID no entra, se le dice y el telefono sigue activado', [canceled.success, canceled.canceled, /escriba su clave/.test(canceled.error), !!b.easy.hint()], [false, true, true, true]);
    phone.state.cancel = false;
    await new Promise((r) => setTimeout(r, 5)); // el reto que se pide solo despues de cancelar

    // Dos cuentas en el mismo telefono: la persona elige y el boton queda con esa
    b.state.session = { uid: 'u-ana', role: 'vecino', condominioId: 'c2' };
    const second = await activate(phone, b.state.session);
    b.state.session = null;
    phone.state.pick = phone.state.lastCreated;
    const picked = await b.easy.enter();
    equal('con dos llaves en el telefono entra la que la persona elige, y el boton queda con su nombre', [second.ok, picked.session.condominioId, b.easy.hint().c, b.easy.hint().condo, b.easy.hint().key === phone.state.lastCreated], [true, 'c2', 'c2', 'Otro Condominio', true]);
    phone.state.pick = null;

    // La persona elige en el telefono la llave de OTRA cuenta que ya no sirve: el ingreso facil de este equipo sigue en pie
    const staleId = [...phone.keys].find(([, k]) => k.userHandle.toString() === 'c1/u-ana')[0];
    await call({ action: 'forget', c: 'c1', key: staleId });
    phone.state.pick = staleId;
    retired.length = 0;
    const stale = await b.easy.enter();
    equal('si elige la llave vieja de otra cuenta: no entra, se le dice que elija la suya y el boton sigue con su cuenta', [stale.success, !!stale.gone, /elija la suya/.test(stale.error), b.easy.hint().c, b.easy.hint().key === phone.state.lastCreated], [false, false, true, 'c2', true]);
    equal('y se le pide al telefono que deje de ofrecer esa llave', retired, [{ rpId: 'garita.app', credentialId: staleId }]);
    phone.state.pick = null;
    await new Promise((r) => setTimeout(r, 5));

    // El servidor deja de reconocerlo (cambio de clave)
    store.delete('codigos/ANA999');
    store.set('codigos/ANA000', { condominioId: 'c2', userId: 'u-ana', role: 'vecino', createdAt: '2026-11-27T00:00:00.000Z' });
    const gone = await b.easy.enter();
    equal('si le cambiaron la clave: no entra, se le dice y el boton se quita solo', [gone.success, gone.gone, /Ingrese con su clave/.test(gone.error), b.easy.hint()], [false, true, true, null]);

    // La pregunta de despues de entrar (y su "No, gracias") ya no existe: ahora es la casilla "Recordar mi clave" (2026-11-30)
    {
        const old = new Map([['sisdel_ingreso_facil_no', '{"at":"2026-11-28"}']]);
        const viejo = fakeBrowser({ phone, storage: old });
        equal('ya no hay "No, gracias" en el modulo, y la marca que dejo en un equipo se limpia sola', [typeof viejo.easy.declined, typeof viejo.easy.decline, typeof viejo.easy.wantAgain, 'NO_KEY' in Easy, old.has('sisdel_ingreso_facil_no')], ['undefined', 'undefined', 'undefined', false, false]);
    }

    // Quitar
    b.state.session = ANA;
    await b.easy.prepare();
    await b.easy.activate(SESSION);
    b.state.session = null;
    const key = b.easy.hint().key;
    retired.length = 0;
    equal('quitarlo: el equipo lo olvida, el servidor lo anula y el telefono deja de ofrecer la llave', [await b.easy.forget(), b.easy.hint(), devices().find((d) => d.id === sha256(key)).revokedBy, retired], [true, null, 'usuario', [{ rpId: 'garita.app', credentialId: key }]]);

    // Activar que falla
    const b2 = fakeBrowser({ phone: createPhone(), session: ANA });
    b2.env.navigator.credentials.create = async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); };
    await b2.easy.prepare();
    const failed = await b2.easy.activate(SESSION);
    equal('si el telefono no deja crear la llave: no queda activado y dice por que', [failed.ok, failed.canceled, /iCloud/.test(failed.error), b2.easy.hint()], [false, true, true, null]);

    // Un telefono sin Face ID ni huella
    const old = fakeBrowser({ phone: createPhone(), platform: false, session: ANA, ua: 'Mozilla/5.0 (Linux; Android 8.0)' });
    equal('al vecino sin Face ID ni huella se le ofrece recordar su ingreso', await old.easy.prepare(), { biometria: false, recordar: true, name: 'Nombre u-ana', condo: 'Residencial Prueba' });
    equal('lo acepta', await old.easy.remember(SESSION), { ok: true, kind: 'recordado' });
    equal('el equipo guarda una clave al azar, no su clave de acceso', [old.easy.hint().kind, /^[A-Za-z0-9_-]{43}$/.test(old.easy.hint().key), [...old.storage.values()].join(' ').includes('ANA111')], ['recordado', true, false]);
    old.state.session = null;
    old.state.calls.length = 0;
    const byToken = await old.easy.enter();
    equal('la proxima vez entra con un toque', [byToken.success, byToken.via, old.state.calls, await old.easy.prefetch()], [true, 'recordado', ['token'], false]);
    const none = fakeBrowser({ phone: null, session: GUARD });
    equal('al guardia sin Face ID ni huella se le ofrece recordar (desde el 2026-12-18), sin llamar al servidor; con Face ID, las dos; al Master, nunca', [await none.easy.offerFor({ role: 'policia' }), [...none.state.calls], await none.easy.prepare(), await b.easy.offerFor({ role: 'policia' }), await b.easy.offerFor({ role: 'master' }), await b.easy.offerFor(null)], [{ biometria: false, recordar: true }, [], { biometria: false, recordar: true, name: 'Nombre u-guardia', condo: 'Residencial Prueba' }, { biometria: true, recordar: true }, null, null]);
    // Entra solo hasta que presione Salir (2026-12-18): con el ingreso recordado y sin la marca de Salir
    equal('con el ingreso recordado entra solo al abrir la pagina', old.easy.autoEnter(), true);
    old.storage.set(Easy.OUT_KEY, JSON.stringify(new Date().toISOString()));
    equal('despues de Salir (la marca que deja SISDEL.logout) ya no', old.easy.autoEnter(), false);
    old.state.session = null;
    equal('al entrar de nuevo con el boton se quita la marca y vuelve a entrar solo', [(await old.easy.enter()).success, old.storage.has(Easy.OUT_KEY), old.easy.autoEnter()], [true, false, true]);
    const withFace = fakeBrowser({ phone: null, session: ANA, storage: new Map([[Easy.HINT_KEY, JSON.stringify({ v: 1, kind: 'biometria', c: 'c1', userId: 'u-ana', key: 'llave-1' })]]) });
    equal('con el Face ID nunca entra solo (necesita el toque de la persona); sin nada recordado, tampoco', [withFace.easy.hint().kind, withFace.easy.autoEnter(), fakeBrowser({ phone: null, session: ANA }).easy.autoEnter()], ['biometria', false, false]);
    const priv = fakeBrowser({ phone: null, session: ANA });
    priv.env.localStorage.setItem = () => { throw new Error('modo privado'); };
    equal('si el navegador no deja guardar (modo privado) se dice', /modo privado/.test((await priv.easy.remember(SESSION)).error), true);
    const offline = fakeBrowser({ phone: createPhone(), session: ANA });
    const offEasy = Easy.create({ env: offline.env, call: async () => { throw new Error('sin red'); } });
    equal('sin conexion no se puede activar y se dice (el ingreso sigue)', [await offEasy.prepare(), /conexión/.test((await offEasy.activate(SESSION)).error)], [null, true]);
    // Toca "Si, activar" antes de que el servidor conteste: espera la respuesta y sigue
    const quick = fakeBrowser({ phone: createPhone(), session: ANA });
    quick.easy.prepare();
    equal('si toca antes de que el servidor conteste, espera y lo activa igual', await quick.easy.activate(SESSION), { ok: true, kind: 'biometria' });
}

// ═══ 4. La pagina, las reglas y el indice ══════════════════════════════════════════════════════════════════════════════════════
console.log('\nLa pagina de ingreso, las reglas y las funciones');
{
    const page = read('index.html');
    const core = read('sisdel-core.js');
    const rules = read('firestore.rules');
    const index = read('functions/index.js');
    const server = read('functions/src/ingreso-facil.js');
    yes('index.html carga ingreso-facil.js con version, despues del nucleo', /sisdel-core\.js\?v=\d+[a-z]"><\/script>\s*<script src="ingreso-facil\.js\?v=\d{8}[a-z]">/.test(page));
    yes('tiene el boton del ingreso facil ARRIBA del formulario de la clave', page.indexOf('id="easyBtn"') > 0 && page.indexOf('id="easyBtn"') < page.indexOf('id="loginForm"'));
    yes('y el enlace para dejar de recordarlo; el de "pedirlo despues" ya no existe (lo reemplaza la casilla)', /id="easyForget"/.test(page) && !/easyOffer/.test(page) && !/easyAskAlt/.test(page));
    // La casilla "Recordar mi clave" (pedido del usuario el 2026-11-30: a los vecinos se les hacia muy complicado el Face ID)
    yes('el formulario trae la casilla "Recordar mi clave", SIN marcar, entre la clave y el boton de entrar',
        /<input type="checkbox" id="rememberMe">/.test(page) && !/id="rememberMe"[^>]*checked/.test(page)
        && page.indexOf('id="accessCode"') < page.indexOf('id="rememberMe"') && page.indexOf('id="rememberMe"') < page.indexOf('id="btnSubmit"')
        && page.indexOf('id="loginForm"') < page.indexOf('id="rememberMe"') && /<strong id="rememberLabel">Recordar mi clave en este celular<\/strong>/.test(page));
    yes('sin la casilla marcada el ingreso no pregunta ni guarda nada', /async function rememberAfterLogin\(\) \{\s*try \{\s*if \(!\$\('rememberMe'\)\.checked\) return;/.test(page) && /if \(offer\) await rememberAfterLogin\(\);/.test(page) && /await afterLogin\(result, \{ offer: true \}\)/.test(page) && !/offerEasyLogin|easy\.declined|easy\.decline\(|wantAgain/.test(page));
    yes('a quien la marca, VECINO o PERSONAL, se le recuerda sin ninguna pregunta (ni Face ID ni ventana; 2026-12-18)', /if \(h\) await easy\.forget\(\);[\s\S]{0,300}const result = await easy\.remember\(logged\);/.test(page) && !/logged\.role === 'vecino'/.test(page));
    yes('el Master nunca; el equipo recuerda a UNA persona y no repite a quien ya recuerda', /if \(logged\.role === 'master'\) \{[^}]*return; \}/.test(page) && /if \(h && h\.c === logged\.condominioId && h\.userId === logged\.userId\) return;/.test(page) && /if \(h\) await easy\.forget\(\);/.test(page));
    yes('ya no hay ventana del Face ID para el personal (la pidio quitar el usuario el 2026-12-18)', !/id="modalEasy"/.test(page) && !/askEasy/.test(page) && !/easy\.prepare\(\)/.test(page));
    yes('entrar con el ingreso facil no vuelve a preguntar', /afterLogin\(result, \{ offer: false, auto \}\)/.test(page));
    yes('entra solo al abrir la pagina si el equipo recuerda la clave, sin sesion abierta y no dos veces en 30 s; sin esperar la ubicacion', /if \(!easy\.autoEnter\(\) \|\| SISDEL\.getSession\(\)\) return;[\s\S]{0,400}Date\.now\(\) - last < 30000[\s\S]{0,200}enterEasy\(true\);/.test(page) && /if \(!auto\) await askLocationAtLogin\(\);/.test(page));
    yes('Salir deja la marca en el equipo (sisdel-core.js logout)', /function logout\(to\) \{[\s\S]{0,400}localStorage\.setItem\('sisdel_ingreso_facil_salio'/.test(core));
    yes('la sesion del ingreso facil la abre el nucleo, igual que la de la clave', /SISDEL\.openSession\(data, startedAt\)/.test(page) && /async function openSession\(data, startedAt/.test(core) && /return openSession\(result\.data, startedAt\);/.test(core) && /login, openSession, getSession/.test(core));
    yes('los nombres se pintan como texto (no como HTML)', /\$\('easyName'\)\.textContent = /.test(page) && /\$\('easyCondo'\)\.textContent = /.test(page) && !/easy[A-Za-z]*'\)\.innerHTML/.test(page));
    yes('sin ingreso facil el cursor queda en la clave; con el, no (el teclado taparia el boton)', /if \(easy\.hint\(\)\) \{[\s\S]{0,400}\} else \{[\s\S]{0,300}accessCodeInput\.focus\(\);/.test(page));
    yes('las reglas no dejan leer ni escribir los telefonos desde el navegador', /match \/ingreso_dispositivos\/\{deviceId\} \{\s*allow read, write: if false;/.test(rules));
    yes('functions/index.js publica easyLogin', /const \{ easyLogin \} = require\('\.\/src\/ingreso-facil'\)/.test(index) && /confirmOwnCode, easyLogin,/.test(index));
    yes('el servidor nunca anota claves ni la clave al azar en el registro', !/log\([^)]*(secret|token:|code:)/.test(server));
    yes('recordar el ingreso: cualquier usuario de un condominio (el Master no); el personal vence a los 30 dias y un cambio de rol lo corta', /const REMEMBER_ROLES = CONDO_ROLES;/.test(server)
        && /const STAFF_REMEMBER_IDLE_MS = 30 \* 24 \* 3600 \* 1000;/.test(server) && /device\.role && device\.role !== user\.role/.test(server));
    yes('auth.js sigue sin devolver la clave salvo cuando se escribio', /if \(code\) session\.code = code;/.test(read('functions/src/auth.js')));
}

console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
if (failures.length) console.log('Fallaron:\n - ' + failures.join('\n - '));
process.exit(failures.length ? 1 : 0);
