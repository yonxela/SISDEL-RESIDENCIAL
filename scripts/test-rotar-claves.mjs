// Prueba de punta a punta (contra los emuladores) del cambio de claves (scripts/rotar-claves-vecinos.mjs, 2026-11-30): en un condominio de
// prueba propio (no toca los de la siembra) crea vecinos con claves de las de antes (y uno con una de 7 de la primera corrida), un guardia y un
// administrador, vincula un telefono al QR de panico, corre el script y comprueba: el simulacro no cambia nada; sin --todos cambian solo los
// vecinos (3 letras + 3 numeros), entran con la nueva, la vieja dice que se cambio por seguridad, el telefono del QR sigue vinculado y la
// entrega con el QR se vuelve a ofrecer; con --todos cambian el guardia y el administrador (a quien se le dice que la pida al soporte); la
// lista queda fuera del repositorio; otra corrida no cambia nada. Uso: node test-rotar-claves.mjs (tambien con npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { connect } from './admin.mjs';
import { PROJECT_ID, EMULATOR, sha256 } from './lib.mjs';
import { isNewFormat } from './lib-claves.mjs';

const db = connect('emulator');
const C = 'condo-prueba-claves';
let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, v) => equal(name, !!v, true);
const call = async (name, data) => {
    const res = await fetch(`http://${EMULATOR.functions[0]}:${EMULATOR.functions[1]}/${PROJECT_ID}/us-central1/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }) });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
};
const codesOf = async () => (await db.collection('codigos').where('condominioId', '==', C).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const run = (extra) => execFileSync(process.execPath, [new URL('./rotar-claves-vecinos.mjs', import.meta.url).pathname, `--condo=${C}`, ...extra], { encoding: 'utf8' });

// Solo en el emulador: quita el condominio de prueba, sus claves, las huellas de las retiradas y lo anotado por el script
async function cleanup() {
    const del = async (snap) => Promise.all(snap.docs.map((d) => d.ref.delete()));
    await del(await db.collection('codigos').where('condominioId', '==', C).get());
    await del(await db.collection('_privado/codigos_retirados/items').where('condominioId', '==', C).get());
    const runs = await db.collection('_privado/rotaciones_claves/items').get();
    await Promise.all(runs.docs.filter((d) => (d.data().scope || []).includes(C)).map((d) => d.ref.delete()));
    await db.recursiveDelete(db.doc(`condominios/${C}`));
}

// Tres vecinos (uno con dos claves y otro con una de 7 de la primera corrida), un guardia y un administrador
const now = new Date().toISOString();
const OLD = { v1: 'PK101', v2a: 'PK102', v2b: 'PK103', v3: 'K7M4PRW', g1: 'PK901', a1: 'PK902' };
await cleanup();
await db.doc(`condominios/${C}`).set({ name: 'Condominio Prueba Claves', active: true, createdAt: now });
await db.doc(`condominios/${C}/rondas_config/general`).set({ neighbor_panic_enabled: true });
const user = (id, role, name, casa) => db.doc(`condominios/${C}/usuarios/${id}`).set({ name, role, casa, phone: '5555-0000', active: true, paymentStatus: 'al_dia', createdAt: now });
await user('u-v1', 'vecino', 'Vecina Uno', 'A1');
await user('u-v2', 'vecino', 'Vecino Dos', 'A2');
await user('u-v3', 'vecino', 'Vecina Tres', 'A3');
await user('u-g1', 'policia', 'Guardia Uno', '');
await user('u-a1', 'admin', 'Admin Uno', '');
const code = (id, userId, role, extra = {}) => db.doc(`codigos/${id}`).set({ condominioId: C, userId, role, createdAt: '2026-01-01T00:00:00.000Z', ...extra });
await code(OLD.v1, 'u-v1', 'vecino');
await code(OLD.v2a, 'u-v2', 'vecino');
await code(OLD.v2b, 'u-v2', 'vecino');
await code(OLD.v3, 'u-v3', 'vecino', { createdAt: '2026-11-30T16:50:20.663Z', rotatedAt: '2026-11-30T16:50:20.663Z' });
await code(OLD.g1, 'u-g1', 'policia');
await code(OLD.a1, 'u-a1', 'admin');
// Ya se le habia entregado la clave con el QR (antes del cambio) y hay una entrega general activa
await db.doc(`condominios/${C}/panico_entregas/u-v1`).set({ userId: 'u-v1', condominioId: C, status: 'delivered', deliveredAt: '2026-11-01T12:00:00.000Z', deliveredOn: 'iPhone', via: 'general', history: [] });
await db.doc(`condominios/${C}/panico_config/entregas`).set({ enabled: true, campaignId: 'prueba', startedAt: now, until: new Date(Date.now() + 3 * 86400000).toISOString(), days: 3 });

console.log('\nAntes del cambio');
equal('la vecina entra con su clave de antes', (await call('login', { code: OLD.v1 })).success, true);
const link = await call('linkPanicDevice', { c: C, v: 'u-v1', code: OLD.v1 });
yes('su telefono queda vinculado al QR de panico', link.ok && link.secret);
equal('la entrega con el QR no se le ofrece (ya la recibio)', (await call('panicCodeReveal', { action: 'peek', c: C, v: 'u-v1' })).available, false);

console.log('\nSimulacro');
const dry = run([]);
yes('dice cuantos cambian (los 3 vecinos, tambien la clave de 7) y que el telefono del QR sigue vinculado, sin mostrar claves', /3 cambian de clave \(3 vecinos\); 1 tenian dos claves: queda una; 1 telefonos del QR de panico siguen vinculados/.test(dry) && !Object.values(OLD).some((c) => dry.includes(c)));
yes('y que el personal no se toca sin --todos', /NO se toca \(para incluirlo: --todos\)/.test(dry));
equal('no cambia nada', (await codesOf()).map((c) => c.id).sort(), Object.values(OLD).sort());

console.log('\nAplicar (solo vecinos)');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'claves-prueba-'));
const out = run(['--aplicar', `--carpeta=${folder}`]);
yes('termina sin errores ni problemas al comprobar', /Listo: 3 claves cambiadas, 0 con error, 0 problemas al comprobar/.test(out));
let after = await codesOf();
const of = (uid) => after.filter((c) => c.userId === uid);
const [v1, v2, v3] = [of('u-v1'), of('u-v2'), of('u-v3')];
yes('cada vecino queda con UNA clave nueva de 3 letras + 3 numeros (tambien quien tenia la de 7)', [v1, v2, v3].every((l) => l.length === 1 && isNewFormat(l[0].id) && /^[A-Z]{3}[0-9]{3}$/.test(l[0].id)) && new Set([v1[0].id, v2[0].id, v3[0].id]).size === 3);
yes('con rol, condominio, fecha del cambio y rotatedAt', v1[0].role === 'vecino' && v1[0].condominioId === C && v1[0].rotatedAt && v1[0].createdAt >= now);
equal('el guardia y el administrador conservan su clave (sin --todos)', [of('u-g1').map((c) => c.id), of('u-a1').map((c) => c.id)], [[OLD.g1], [OLD.a1]]);
yes('las claves de antes ya no existen', !after.some((c) => [OLD.v1, OLD.v2a, OLD.v2b, OLD.v3].includes(c.id)));
const retired = await db.doc(`_privado/codigos_retirados/items/${sha256(OLD.v1)}`).get();
yes('de la vieja queda solo su huella, con el condominio, el puesto y la fecha (nunca la clave)', retired.exists && retired.data().condominioId === C && retired.data().role === 'vecino' && !JSON.stringify(retired.data()).includes(OLD.v1));
const v1Login = await call('login', { code: v1[0].id.toLowerCase() });
yes('la vecina entra con su clave nueva (tambien escrita en minusculas)', v1Login.success && v1Login.session && v1Login.session.userId === 'u-v1');
const oldLogin = await call('login', { code: OLD.v1 });
yes('con la vieja no entra y le dice que se cambio por seguridad y que la pida a la administracion', !oldLogin.success && /se cambió por seguridad/.test(oldLogin.error) && /administración de Condominio Prueba Claves/.test(oldLogin.error));
yes('la de 7 de la primera corrida tambien queda retirada con el mismo aviso', /se cambió por seguridad/.test((await call('login', { code: OLD.v3 })).error));
equal('una clave que nunca existio sigue diciendo "no valido"', (await call('login', { code: 'ZZZ998' })).error, 'Código de acceso no válido');
equal('el guardia sigue entrando con la suya', (await call('login', { code: OLD.g1 })).success, true);
const check = await call('panicDevice', { action: 'check', c: C, v: 'u-v1', secret: link.secret });
yes('el telefono vinculado al QR de panico sigue vinculado (no hay que volver a escribir la clave)', check.ok === true);
const dev = await db.doc(`condominios/${C}/panico_dispositivos/${sha256(link.secret)}`).get();
equal('su huella ahora es la de la clave nueva', dev.data().codeHash, sha256(v1[0].id));
equal('la entrega de la clave con el QR se le vuelve a ofrecer (la de antes era de la clave vieja)', (await call('panicCodeReveal', { action: 'peek', c: C, v: 'u-v1' })).available, true);
const csv = fs.readFileSync(path.join(folder, 'claves-nuevas.csv'), 'utf8');
yes('la lista para entregarlas trae puesto, lote, nombre y la clave nueva de cada vecino, y no la del personal', csv.includes(`"Vecino","A1","Vecina Uno","5555-0000","${v1[0].id}"`) && csv.includes(v3[0].id) && !csv.includes('Guardia'));
equal('los archivos quedan solo para su dueno (permisos 600)', ['claves-nuevas.csv', 'respaldo-para-deshacer.json'].map((f) => (fs.statSync(path.join(folder, f)).mode & 0o777).toString(8)), ['600', '600']);
yes('queda anotado el cambio (cuantos), sin claves', (await db.collection('_privado/rotaciones_claves/items').get()).docs.some((d) => d.data().changed === 3 && !JSON.stringify(d.data()).includes(v1[0].id)));

console.log('\nCon --todos (tambien el personal)');
const dryAll = run(['--todos']);
yes('el simulacro cuenta al guardia y al administrador; los vecinos ya cambiados se dejan', /2 cambian de clave \(1 guardia, 1 administrador\)/.test(dryAll) && /3 ya se cambio/.test(dryAll) && /Tambien el personal/.test(dryAll));
const folder2 = fs.mkdtempSync(path.join(os.tmpdir(), 'claves-prueba-'));
const outAll = run(['--todos', '--aplicar', `--carpeta=${folder2}`]);
yes('cambia las 2 del personal sin errores', /Listo: 2 claves cambiadas, 0 con error, 0 problemas al comprobar/.test(outAll));
after = await codesOf();
const [g1, a1] = [of('u-g1'), of('u-a1')];
yes('el guardia y el administrador quedan con una clave del formato de hoy, con su puesto', g1.length === 1 && a1.length === 1 && isNewFormat(g1[0].id) && isNewFormat(a1[0].id) && g1[0].role === 'policia' && a1[0].role === 'admin');
yes('los vecinos no cambiaron otra vez', [v1, v2, v3].every((l) => after.some((c) => c.id === l[0].id)));
yes('el guardia entra con la nueva; con la vieja le dice que la pida a la administracion', (await call('login', { code: g1[0].id })).success && /administración de Condominio Prueba Claves/.test((await call('login', { code: OLD.g1 })).error));
const adminOld = await call('login', { code: OLD.a1 });
yes('al administrador, con la vieja, le dice que la pida al soporte de SISDEL', /se cambió por seguridad/.test(adminOld.error) && /soporte de SISDEL/.test(adminOld.error));
equal('el administrador entra con la nueva', (await call('login', { code: a1[0].id })).success, true);
const csv2 = fs.readFileSync(path.join(folder2, 'claves-nuevas.csv'), 'utf8');
yes('la lista dice el puesto (Guardia, Administrador)', csv2.includes(`"Guardia","","Guardia Uno","5555-0000","${g1[0].id}"`) && csv2.includes('"Administrador"'));

console.log('\nOtra corrida');
const again = run(['--todos']);
yes('una segunda corrida no cambia nada (las ya cambiadas se dejan)', /Total: 0 claves/.test(again) && /5 ya se cambio/.test(again));
yes('el script se niega a dejar la lista dentro de un repositorio', (() => { try { run(['--aplicar', '--forzar', `--carpeta=${new URL('../', import.meta.url).pathname}`]); return false; } catch (e) { return /dentro de un repositorio/.test(String(e.stderr || e.message)); } })());
equal('y por eso no cambio nada', (await codesOf()).map((c) => c.id).sort(), after.map((c) => c.id).sort());

fs.rmSync(folder, { recursive: true, force: true });
fs.rmSync(folder2, { recursive: true, force: true });
await cleanup(); // el condominio de prueba no se queda: otras pruebas cuentan los condominios y usuarios de la siembra
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
