// Busqueda en Chats WhatsApp (pedido del usuario el 2026-12-03: "busqueda de palabra o frase en cualquier mensaje recibido o
// enviado, nombres de vecinos o numeros de telefono"). Prueba la logica pura de finanzas-chats.js (searchMessages, snippet,
// messageText) y la lectura de los mensajes de todos los chats con un Firestore de mentira (loadMessageIndex: la primera vez lee
// todos, despues solo los que cambiaron). Sin emuladores. Todos los datos son inventados.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const C = require('../finanzas-chats.js');
const B = require('../sisdel-busqueda.js');

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
function equal(name, actual, expected) {
    record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
}

console.log('\nEl texto de un mensaje');
equal('un mensaje recibido: su texto y el nombre del archivo', C.messageText({ body: 'Le mando la boleta', fileName: 'boleta.jpg' }), { shown: 'Le mando la boleta', extra: 'boleta.jpg' });
equal('uno enviado dentro de una plantilla: lo escrito y, aparte, lo que le llego', C.messageText({ fromMe: true, template: 'mensaje_chat', aviso: 'Ya recibimos su pago', body: 'Mensaje de la administración: Ya recibimos su pago.' }), { shown: 'Ya recibimos su pago', extra: 'Mensaje de la administración: Ya recibimos su pago.' });
equal('sin nada', C.messageText(null), { shown: '', extra: '' });

console.log('\nBuscar en los mensajes');
const chatA = { id: '50255550001', names: ['Ana Quiñónez'], units: ['A001'] };
const chatB = { id: '50255550002', names: ['Beto Ramírez'], units: ['B014'] };
const entries = [
    { chat: chatA, messages: [
        { id: 'a1', body: 'Pero no he recibido nada de la boleta', at: '2026-12-01T15:00:00.000Z' },
        { id: 'a2', fromMe: true, template: 'mensaje_chat', aviso: 'Ya recibimos su PAGO de noviembre', body: 'Mensaje de la administración: Ya recibimos su PAGO de noviembre.', at: '2026-12-02T15:00:00.000Z' },
        { id: 'a3', body: '', type: 'image', fileName: 'comprobante-pago.jpg', at: '2026-12-02T16:00:00.000Z' },
        { id: 'a4', body: 'repetido', duplicateOf: 'a1', at: '2026-12-02T17:00:00.000Z' },
        { id: 'a5', placeholder: true, body: '', at: '2026-12-02T18:00:00.000Z' }
    ] },
    { chat: chatB, messages: [
        { id: 'b1', body: 'Aún no lo he recibido, el marbete; no he podido ir', at: '2026-12-03T15:00:00.000Z' },
        { id: 'b2', body: 'Gracias, avisaremos a oficina', at: '2026-11-28T15:00:00.000Z' }
    ] }
];
const ids = (text) => C.searchMessages(entries, text, B).results.map((x) => x.message.id);
equal('una palabra: los mensajes que la traen, del mas nuevo al mas viejo, sin importar acentos ni mayusculas', ids('recibido'), ['b1', 'a1']);
equal('la FRASE tal cual va primero; despues los que traen las palabras en otro orden', ids('no he recibido'), ['a1', 'b1']);
record('dice cual trae la frase', C.searchMessages(entries, 'no he recibido', B).results[0].phrase === true && C.searchMessages(entries, 'no he recibido', B).results[1].phrase === false);
equal('lo escrito en un mensaje enviado con plantilla y el nombre de un archivo tambien cuentan', ids('pago'), ['a3', 'a2']);
equal('"aun" encuentra "Aún" y "OFICINA" encuentra "oficina"', [ids('aun'), ids('OFICINA')], [['b1'], ['b2']]);
equal('un mensaje repetido o sin texto todavia no sale', ids('repetido'), []);
equal('menos de 2 letras no busca; nada que coincida da vacio', [ids('a'), ids(''), ids('zzzz')], [[], [], []]);
equal('si nada empieza asi, la parte escrita dentro de una palabra (desde 3 letras)', ids('cibid'), ['b1', 'a1']);
record('cada resultado trae su chat', C.searchMessages(entries, 'marbete', B).results[0].chat === chatB);

console.log('\nEl pedazo del mensaje que se muestra');
const long = 'Buenas tardes, ' + 'le escribo para avisar que '.repeat(6) + 'ya deposité la cuota de noviembre en la cuenta del condominio ' + 'y quedo atento '.repeat(6);
const piece = C.snippet(long, 'deposite', B, 90);
record('un texto largo se corta alrededor de lo buscado, con "…" donde se corta', piece.length <= 92 && piece.startsWith('…') && piece.endsWith('…') && /deposité/.test(piece), piece);
equal('un texto corto queda entero (sin espacios de mas)', C.snippet('  Hola   vecino  ', 'hola', B), 'Hola vecino');
record('si lo buscado no esta, el principio', C.snippet('x'.repeat(200), 'zz', B, 50).length === 50 && C.snippet('x'.repeat(200), 'zz', B, 50).endsWith('…'));

console.log('\nLeer los mensajes de todos los chats (Firestore de mentira)');
// Un Firestore minimo: condominios/{c}/whatsapp_chats (onSnapshot de la lista) y cada wa_mensajes (get)
const store = { '50255550001': [{ id: 'm1', body: 'hola', at: '2026-12-01' }], '50255550002': [{ id: 'm2', body: 'adios', at: '2026-12-01' }] };
const reads = [];
let listCb = null;
const fakeDb = {
    collection: () => ({ doc: () => ({ collection: () => ({
        orderBy: () => ({ limit: () => ({ onSnapshot: (ok) => { listCb = ok; return () => {}; } }) }),
        doc: (id) => ({ collection: () => ({ orderBy: () => ({ limitToLast: () => ({
            onSnapshot: () => () => {},
            get: async () => { reads.push(id); if (id === 'falla') throw new Error('sin red'); return { docs: (store[id] || []).map((m) => ({ id: m.id, data: () => ({ ...m }) })) }; }
        }) }) }) })
    }) }) })
};
globalThis.window = { sisdelFirebase: { db: fakeDb, functions: { httpsCallable: () => async () => ({ data: {} }) } } };
const api = C.start('condo-prueba');
const listSnap = (chats) => listCb({ docs: chats.map((c) => ({ id: c.id, data: () => ({ ...c }) })) });
listSnap([{ id: '50255550001', lastAt: '2026-12-01T10:00:00Z' }, { id: '50255550002', lastAt: '2026-12-01T09:00:00Z' }]);
equal('antes de buscar no se lee nada y el indice no esta completo', [reads.length, api.messageIndex().complete, api.messageIndex().entries.length], [0, false, 0]);
const progress = [];
const first = await api.loadMessageIndex((ix) => progress.push(ix.done));
equal('la primera vez lee los mensajes de cada chat, una vez, y avisa como va', [first.changed, reads.slice().sort(), progress], [2, ['50255550001', '50255550002'], [1, 2]]);
equal('queda completo, con los mensajes de cada chat', [api.messageIndex().complete, api.messageIndex().entries.map((e) => e.messages.map((m) => m.id).join())], [true, ['m1', 'm2']]);
reads.length = 0;
equal('otra busqueda sin cambios no lee nada', [(await api.loadMessageIndex()).changed, reads.length], [0, 0]);
// Llega un mensaje nuevo a un chat (cambia su lastAt en la lista en tiempo real): solo se vuelve a leer ese chat
store['50255550002'].push({ id: 'm3', body: 'nuevo mensaje', at: '2026-12-02' });
listSnap([{ id: '50255550002', lastAt: '2026-12-02T10:00:00Z' }, { id: '50255550001', lastAt: '2026-12-01T10:00:00Z' }]);
equal('un chat que cambio deja el indice incompleto', api.messageIndex().complete, false);
const again = await api.loadMessageIndex();
equal('y solo ese chat se vuelve a leer', [again.changed, reads], [1, ['50255550002']]);
record('el mensaje nuevo ya se encuentra', C.searchMessages(api.messageIndex().entries, 'nuevo', B).results.map((x) => x.message.id).join() === 'm3');
// Dos busquedas a la vez no leen dos veces
reads.length = 0;
listSnap([{ id: '50255550001', lastAt: '2026-12-03T10:00:00Z' }, { id: '50255550002', lastAt: '2026-12-02T10:00:00Z' }]);
const [p1, p2] = [api.loadMessageIndex(), api.loadMessageIndex()];
record('dos lecturas al mismo tiempo son la misma (no se lee dos veces)', p1 === p2 && (await p1).changed === 1 && reads.length === 1, JSON.stringify(reads));
// Un chat que no se puede leer: lo dice y la lectura sigue con los demas
reads.length = 0;
listSnap([{ id: 'falla', lastAt: '2026-12-03T11:00:00Z' }, { id: '50255550001', lastAt: '2026-12-03T10:00:00Z' }, { id: '50255550002', lastAt: '2026-12-02T10:00:00Z' }]);
const origError = console.error; console.error = () => {};
await api.loadMessageIndex();
console.error = origError;
const ixErr = api.messageIndex();
record('un chat que no se pudo leer lo dice y los demas siguen', !!ixErr.error && /No se pudieron leer/.test(ixErr.error) && ixErr.entries.length === 2 && !ixErr.complete, JSON.stringify(ixErr.error));
api.stop();

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) { failures.forEach((f) => console.log(`  - ${f}`)); process.exitCode = 1; }
