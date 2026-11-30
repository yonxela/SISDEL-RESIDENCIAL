// Pruebas sin emuladores de las claves de acceso nuevas (2026-11-30): el formato de 7 al azar, el plan para cambiarlas todas
// (scripts/lib-claves.mjs) y que la pagina (sisdel-core.js) use la misma regla. Uso: node test-claves.mjs (tambien con npm test)
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { CODE_ALPHABET, CODE_LENGTH, newCode, isNewFormat, planRotation, summarize, deliveryCsv } from './lib-claves.mjs';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, v) => equal(name, !!v, true);

console.log('Formato de la clave nueva');
equal('31 caracteres posibles, sin los que se confunden (0, O, 1, I, L)', [CODE_ALPHABET.length, /[0O1IL]/.test(CODE_ALPHABET)], [31, false]);
const many = Array.from({ length: 5000 }, () => newCode());
yes('7 caracteres del alfabeto', many.every((c) => c.length === CODE_LENGTH && isNewFormat(c)));
equal('5000 claves al azar no se repiten', new Set(many).size, 5000);
yes('salen todos los caracteres (el azar cubre el alfabeto)', [...CODE_ALPHABET].every((ch) => many.some((c) => c.includes(ch))));
yes('el formato de antes (RC123) no es del nuevo', !isNewFormat('RC123') && !isNewFormat('ABCDEF0'));
equal('unas 27 mil millones de claves posibles (la de antes: 900 por cada par de iniciales)', Math.round(CODE_ALPHABET.length ** CODE_LENGTH / 1e9), 28);

console.log('\nLa pagina usa la misma regla');
const core = read('sisdel-core.js');
yes('sisdel-core.js genera con el mismo alfabeto y largo, con el azar del navegador', core.includes(`const CODE_ALPHABET = '${CODE_ALPHABET}';`) && core.includes(`const CODE_LENGTH = ${CODE_LENGTH};`) && /crypto\.getRandomValues\(values\)/.test(core));
yes('ya no arma la clave con las iniciales del condominio y del nombre', !/initial\(condominioName\)/.test(core) && !/function initial\(/.test(core));
// La funcion de la pagina corrida de verdad (con el azar de Node)
const fn = core.slice(core.indexOf('    const CODE_ALPHABET'), core.indexOf('    // Las dos formas'));
const sandbox = { crypto: { getRandomValues: (a) => crypto.getRandomValues(a) } };
vm.createContext(sandbox);
vm.runInContext(`${fn}\nthis.gen = generateAccessCode;`, sandbox);
const fromPage = Array.from({ length: 500 }, () => sandbox.gen());
yes('la clave que genera la pagina es del formato nuevo', fromPage.every(isNewFormat) && new Set(fromPage).size === 500);
yes('finanzas.html (vecinos nuevos desde OIKOS) usa ese generador', /newAccessCode: \(\) => SISDEL\.generateAccessCode\(\)/.test(read('finanzas.html')));

console.log('\nEl plan para cambiarlas');
const condos = new Map([['c1', { name: 'Uno' }], ['c2', { name: 'Dos' }]]);
const users = new Map([
    ['c1/a', { name: 'Ana', role: 'vecino', casa: 'A2', phone: '1' }], ['c1/b', { name: 'Beto', role: 'vecino', casa: 'A10', phone: '2' }],
    ['c1/g', { name: 'Guardia', role: 'policia' }], ['c1/x', { name: 'Ex vecino', role: 'auditor' }], ['c2/d', { name: 'Dora', role: 'vecino', casa: 'B1' }],
    ['c1/r', { name: 'Rita', role: 'vecino', casa: 'A3' }]
]);
const codes = [
    { id: 'UA101', condominioId: 'c1', userId: 'a', role: 'vecino' },
    { id: 'UB102', condominioId: 'c1', userId: 'b', role: 'vecino' }, { id: 'UB103', condominioId: 'c1', userId: 'b', role: 'vecino' },
    { id: 'UG901', condominioId: 'c1', userId: 'g', role: 'policia' },
    { id: 'UX555', condominioId: 'c1', userId: 'x', role: 'vecino' },
    { id: 'UZ000', condominioId: 'c1', userId: 'zz', role: 'vecino' },
    { id: 'DD200', condominioId: 'c2', userId: 'd', role: 'vecino' },
    { id: 'GH300', condominioId: 'c9', userId: 'h', role: 'vecino' },
    { id: 'K7M4PRW', condominioId: 'c1', userId: 'r', role: 'vecino', rotatedAt: '2026-11-30T10:00:00.000Z' }
];
const plan = planRotation({ codes, users, condos });
const byUser = Object.fromEntries(plan.changes.map((c) => [`${c.condominioId}/${c.userId}`, c]));
equal('cambian los vecinos de todos los condominios', Object.keys(byUser).sort(), ['c1/a', 'c1/b', 'c2/d']);
equal('el vecino con dos claves queda con una (las dos viejas se retiran)', byUser['c1/b'].oldCodes, ['UB102', 'UB103']);
yes('el guardia no aparece (el personal no se toca)', !plan.changes.some((c) => c.userId === 'g') && !plan.skipped.some((s) => s.userId === 'g'));
equal('se dejan, con su motivo: quien ya no es vecino, el vecino que ya no existe, el condominio que ya no existe y la ya cambiada', plan.skipped.map((s) => `${s.id}:${s.reason}`).sort(), ['GH300:el condominio ya no existe', 'K7M4PRW:ya se cambio', 'UX555:el usuario ya no es vecino (auditor)', 'UZ000:el vecino ya no existe']);
yes('con --forzar tambien se cambia la ya cambiada', planRotation({ codes, users, condos, force: true }).changes.some((c) => c.userId === 'r'));
equal('solo los condominios elegidos', planRotation({ codes, users, condos, scope: new Set(['c2']) }).changes.map((c) => c.userId), ['d']);
// Una clave nueva nunca repite una que ya existe: con un azar que primero da la de otro vecino, se busca otra
let calls = 0;
const forced = planRotation({ codes: [...codes, { id: 'AAAAAAA', condominioId: 'c2', userId: 'd2', role: 'vecino' }], users, condos, scope: new Set(['c1']), randomInt: (n) => (calls++ < 7 ? 0 : crypto.randomInt(n)) });
yes('nunca da una clave que ya existe (el azar dio primero la de otro vecino y se busco otra)', calls > 7 && forced.changes.every((c) => c.newCode !== 'AAAAAAA'));
const sum = summarize(plan.changes, plan.skipped, condos);
equal('el resumen por condominio dice cuantos cambian y cuantos tenian dos', sum.map((r) => [r.name, r.change, r.twoCodes]), [['Uno', 2, 1], ['Dos', 1, 0], ['c9', 0, 0]]);
const csv = deliveryCsv(plan.changes, condos);
const lines = csv.trim().split('\n');
equal('la lista para entregarlas: encabezado y una linea por vecino, por condominio y en orden de lote (A2 antes que A10)', [lines[0], lines.slice(1).map((l) => l.split(',').slice(0, 2).join(','))], ['Condominio,Lote / Casa,Nombre,Telefono,Clave nueva', ['"Dos","B1"', '"Uno","A2"', '"Uno","A10"']]);
yes('con la clave nueva de cada uno', plan.changes.every((c) => csv.includes(c.newCode)));

console.log('\nEl script');
const script = read('scripts/rotar-claves-vecinos.mjs');
yes('sin --aplicar es un simulacro; en la nube pide --confirmo', /if \(!apply\) \{/.test(script) && /const CONFIRM = 'CAMBIAR LAS CLAVES DE LOS VECINOS';/.test(script) && /target === 'prod' && args\.confirmo !== CONFIRM/.test(script));
yes('guarda la lista y el respaldo FUERA del repositorio y con permisos 600, antes de tocar la base', /if \(insideGit\(folder\)\)/.test(script) && /mode: 0o600/.test(script) && script.indexOf('insideGit(folder)') < script.indexOf('batch.commit()'));
yes('retira la clave vieja dejando solo su huella y mantiene vinculados los telefonos del QR de panico', /_privado\/codigos_retirados\/items\/\$\{sha256\(old\)\}/.test(script) && /batch\.update\(d\.ref, \{ codeHash: newHash/.test(script));
const auth = read('functions/src/auth.js');
yes('el login dice que la clave se cambio por seguridad (solo si de verdad se retiro)', /const retired = found \? null : await retiredCode\(code\);/.test(auth) && /se cambió por seguridad/.test(auth));
yes('la entrega con el QR cuenta solo lo entregado despues de la clave vigente', /function forCode\(d, codeAt\)/.test(read('functions/src/panico-qr.js')));
yes('borrar un condominio tambien borra las huellas de sus claves retiradas', /_privado\/codigos_retirados\/items'\)\.where\('condominioId', '==', id\)/.test(read('functions/src/purga.js')));

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
