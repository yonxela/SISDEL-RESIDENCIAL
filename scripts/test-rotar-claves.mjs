// Prueba de punta a punta (contra los emuladores) del cambio de claves de los vecinos (scripts/rotar-claves-vecinos.mjs, 2026-11-30): en un
// condominio de prueba propio (no toca los de la siembra) crea vecinos con claves de las de antes, vincula un telefono al QR de panico, corre
// el script y comprueba: el simulacro no cambia nada; al aplicar, cada vecino entra con su clave nueva de 7, la vieja ya no entra y dice que
// se cambio por seguridad, el personal no se toca, el telefono del QR sigue vinculado, la entrega de la clave con el QR vuelve a ofrecerse,
// la lista para entregarlas queda fuera del repositorio y una segunda corrida no cambia nada. Uso: node test-rotar-claves.mjs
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

// Un condominio de prueba con dos vecinos (uno con dos claves) y un guardia, con claves de las de antes
const now = new Date().toISOString();
const OLD = { v1: 'PK101', v2a: 'PK102', v2b: 'PK103', g1: 'PK901' };
await cleanup();
await db.doc(`condominios/${C}`).set({ name: 'Condominio Prueba Claves', active: true, createdAt: now });
await db.doc(`condominios/${C}/rondas_config/general`).set({ neighbor_panic_enabled: true });
const user = (id, role, name, casa) => db.doc(`condominios/${C}/usuarios/${id}`).set({ name, role, casa, phone: '5555-0000', active: true, paymentStatus: 'al_dia', createdAt: now });
await user('u-v1', 'vecino', 'Vecina Uno', 'A1');
await user('u-v2', 'vecino', 'Vecino Dos', 'A2');
await user('u-g1', 'policia', 'Guardia Uno', '');
const code = (id, userId, role) => db.doc(`codigos/${id}`).set({ condominioId: C, userId, role, createdAt: '2026-01-01T00:00:00.000Z' });
await code(OLD.v1, 'u-v1', 'vecino');
await code(OLD.v2a, 'u-v2', 'vecino');
await code(OLD.v2b, 'u-v2', 'vecino');
await code(OLD.g1, 'u-g1', 'policia');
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
yes('dice cuantos vecinos cambian y que el telefono del QR sigue vinculado, sin mostrar claves', /2 vecinos cambian de clave \(1 tenian dos claves: queda una\); 1 telefonos del QR de panico siguen vinculados/.test(dry) && !Object.values(OLD).some((c) => dry.includes(c)));
equal('y no cambia nada', (await codesOf()).map((c) => c.id).sort(), Object.values(OLD).sort());

console.log('\nAplicar');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'claves-prueba-'));
const out = run(['--aplicar', `--carpeta=${folder}`]);
yes('termina sin errores ni problemas al comprobar', /Listo: 2 claves cambiadas, 0 con error, 0 problemas al comprobar/.test(out));
const after = await codesOf();
const of = (uid) => after.filter((c) => c.userId === uid);
const [v1, v2, g1] = [of('u-v1'), of('u-v2'), of('u-g1')];
yes('cada vecino queda con UNA clave nueva de 7 caracteres al azar (sin 0, O, 1, I ni L)', v1.length === 1 && v2.length === 1 && isNewFormat(v1[0].id) && isNewFormat(v2[0].id) && v1[0].id !== v2[0].id);
yes('con rol, condominio, fecha del cambio y rotatedAt', v1[0].role === 'vecino' && v1[0].condominioId === C && v1[0].rotatedAt && v1[0].createdAt >= now);
equal('el guardia conserva su clave (el personal no se toca)', g1.map((c) => c.id), [OLD.g1]);
yes('las claves de antes ya no existen', !after.some((c) => [OLD.v1, OLD.v2a, OLD.v2b].includes(c.id)));
const retired = await db.doc(`_privado/codigos_retirados/items/${sha256(OLD.v1)}`).get();
yes('de la vieja queda solo su huella, con el condominio y la fecha (nunca la clave)', retired.exists && retired.data().condominioId === C && !JSON.stringify(retired.data()).includes(OLD.v1));
const v1Login = await call('login', { code: v1[0].id.toLowerCase() });
yes('la vecina entra con su clave nueva (tambien escrita en minusculas)', v1Login.success && v1Login.session && v1Login.session.userId === 'u-v1');
const oldLogin = await call('login', { code: OLD.v1 });
yes('con la vieja no entra y le dice que se cambio por seguridad y a quien pedirla', !oldLogin.success && /se cambió por seguridad/.test(oldLogin.error) && /administración de Condominio Prueba Claves/.test(oldLogin.error));
equal('una clave que nunca existio sigue diciendo "no valido"', (await call('login', { code: 'ZZ998' })).error, 'Código de acceso no válido');
equal('el guardia sigue entrando con la suya', (await call('login', { code: OLD.g1 })).success, true);
const check = await call('panicDevice', { action: 'check', c: C, v: 'u-v1', secret: link.secret });
yes('el telefono vinculado al QR de panico sigue vinculado (no hay que volver a escribir la clave)', check.ok === true);
const dev = await db.doc(`condominios/${C}/panico_dispositivos/${sha256(link.secret)}`).get();
equal('su huella ahora es la de la clave nueva', dev.data().codeHash, sha256(v1[0].id));
equal('la entrega de la clave con el QR se le vuelve a ofrecer (la de antes era de la clave vieja)', (await call('panicCodeReveal', { action: 'peek', c: C, v: 'u-v1' })).available, true);
const csv = fs.readFileSync(path.join(folder, 'claves-nuevas.csv'), 'utf8');
yes('la lista para entregarlas trae lote, nombre y la clave nueva de cada vecino, y no la del guardia', csv.includes(`"A1","Vecina Uno","5555-0000","${v1[0].id}"`) && csv.includes(v2[0].id) && !csv.includes('Guardia'));
equal('los archivos quedan solo para su dueno (permisos 600)', ['claves-nuevas.csv', 'respaldo-para-deshacer.json'].map((f) => (fs.statSync(path.join(folder, f)).mode & 0o777).toString(8)), ['600', '600']);
yes('queda anotado el cambio (cuantos), sin claves', (await db.collection('_privado/rotaciones_claves/items').get()).docs.some((d) => d.data().changed === 2 && !JSON.stringify(d.data()).includes(v1[0].id)));

console.log('\nOtra corrida');
const again = run([]);
yes('una segunda corrida no cambia nada (las ya cambiadas se dejan)', /Total: 0 vecinos/.test(again) && /2 ya se cambio/.test(again));
yes('el script se niega a dejar la lista dentro de un repositorio', (() => { try { run(['--aplicar', '--forzar', `--carpeta=${new URL('../', import.meta.url).pathname}`]); return false; } catch (e) { return /dentro de un repositorio/.test(String(e.stderr || e.message)); } })());
equal('y por eso no cambio nada', (await codesOf()).map((c) => c.id).sort(), [...v1, ...v2, ...g1].map((c) => c.id).sort());

fs.rmSync(folder, { recursive: true, force: true });
await cleanup(); // el condominio de prueba no se queda: otras pruebas cuentan los condominios y usuarios de la siembra
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
