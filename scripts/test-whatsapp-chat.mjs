// Pruebas del chat de WhatsApp con los residentes (functions/src/whatsapp-chat-core.js y el aviso whatsappWebhook) contra
// los emuladores, con un WhatsApp de mentira (nadie recibe nada). Condominios propios (condo-chat-a y condo-chat-b), que
// se borran al empezar y al terminar.
// Uso: node test-whatsapp-chat.mjs (tambien corre con npm test; necesita los emuladores y `npm run seed`).
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { connect } from './admin.mjs';
import { EMULATOR } from './lib.mjs';

const require = createRequire(import.meta.url);
const C = require('../functions/src/whatsapp-chat-core.js');
const db = connect('emulator');

let passed = 0;
const failures = [];
function ok(name, condition, detail = '') {
    if (condition) { passed++; console.log(`  ok   ${name}`); } else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
function equal(name, actual, expected) {
    ok(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
}
async function rejects(name, fn, code) {
    try { await fn(); ok(name, false, '-> se esperaba un rechazo'); } catch (e) { ok(name, e && e.userCode === code, `-> se esperaba ${code}, error: ${e && (e.userCode || e.message)}`); }
}

const A = 'condo-chat-a';
const B = 'condo-chat-b';
const caller = { id: 'adm-chat', name: 'Administradora' };
const now = new Date().toISOString();
const sec = Math.floor(Date.now() / 1000);
const jid = (p) => `${p}@c.us`;
const ME = '50243093379';
// Telefonos inventados: Ana en A; Beto en A con dos lotes (el mismo telefono); Carla en A y tambien en B
const ANA = '50244440101', BETO = '50244440202', CARLA = '50244440303', DORA = '50244440404', NADIE = '50244449999', SIN = 'sin-telefono';
// Feli (de Guatemala) y Gary (un numero de Estados Unidos, +1): para lo que Meta no entrega con la plantilla corta
const FELI = '50244440606', GARY = '15085550199';

async function cleanup() {
    for (const id of [A, B]) await db.recursiveDelete(db.doc(`condominios/${id}`));
    for (const p of [NADIE]) await db.recursiveDelete(db.doc(`whatsapp_sin_asignar/${p}`));
    for (const w of ['wamid.desconocido', 'wamid.ajeno']) await db.doc(`whatsapp_estados/${w}`).delete();
}
await cleanup();
const user = (condo, id, name, casa, phone, role = 'vecino') => db.doc(`condominios/${condo}/usuarios/${id}`).set({ id, name, casa, phone, role, active: true, createdAt: now });
await db.doc(`condominios/${A}`).set({ name: 'Chat A', active: true, createdAt: now });
await db.doc(`condominios/${B}`).set({ name: 'Chat B', active: true, createdAt: now });
await user(A, 'ana', 'Ana Prueba', 'C001', '4444-0101');
await user(A, 'beto1', 'Beto Ejemplo', 'C002', '+502 4444 0202');
await user(A, 'beto2', 'Beto Ejemplo', 'C003', '44440202');
await user(A, 'carla', 'Carla Demo', 'C004', '44440303');
await user(A, 'sinfono', 'Sin Telefono', 'C005', '');
await user(A, 'dora', 'Dora Oficial', 'C006', '44440404');
await user(A, 'eva', 'Eva Sin Chat', 'C007', '44440505');
await user(A, 'feli', 'Feli Corta', 'C008', '44440606');
await user(A, 'gary', 'Gary Lejos', 'C009', '+1 (508) 555-0199');
await user(A, 'adm-chat', 'Administradora', '', '', 'admin');
await user(B, 'carla-b', 'Carla en B', 'L-9', '+50244440303');
C._resetIndex();

const chatA = (p) => db.doc(`condominios/${A}/whatsapp_chats/${p}`);
const msgsA = (p) => chatA(p).collection('wa_mensajes');
const allMsgs = async (ref) => (await ref.collection('wa_mensajes').orderBy('at').get()).docs.map((d) => ({ ...d.data(), _id: d.id }));
const inbound = (from, id, body, extra = {}) => ({ event_type: 'message_received', instanceId: 'instance1', data: { id, from: jid(from), to: jid(ME), pushname: 'Ana WA', type: 'chat', body, media: '', fromMe: false, ack: '', time: sec, ...extra } });
const outbound = (to, id, body, extra = {}) => ({ event_type: 'message_create', instanceId: 'instance1', data: { id, from: jid(ME), to: jid(to), type: 'chat', body, fromMe: true, ack: 'server', time: sec, ...extra } });
const ack = (to, id, value) => ({ event_type: 'message_ack', instanceId: 'instance1', data: { id, from: jid(ME), to: jid(to), fromMe: true, ack: value } });

console.log('\nLeer los avisos de UltraMsg');
equal('un mensaje que entra', (({ kind, phone, fromMe, body, pushname }) => ({ kind, phone, fromMe, body, pushname }))(C.parseWebhook(inbound(ANA, 'w1', 'Hola'))), { kind: 'message', phone: ANA, fromMe: false, body: 'Hola', pushname: 'Ana WA' });
equal('un mensaje que sale (desde SISDEL o el telefono) es del chat del destinatario', (({ kind, phone, fromMe, ack: a }) => ({ kind, phone, fromMe, ack: a }))(C.parseWebhook(outbound(ANA, 'w2', 'Buenas'))), { kind: 'message', phone: ANA, fromMe: true, ack: 'server' });
equal('una palomita', (({ kind, phone, ack: a }) => ({ kind, phone, ack: a }))(C.parseWebhook(ack(ANA, 'w2', 'read'))), { kind: 'ack', phone: ANA, ack: 'read' });
equal('grupos, estados y otros avisos no son chats de un residente', [C.parseWebhook(inbound('120363@g.us', 'g', 'x')).phone, C.phoneOfJid('status@broadcast'), C.parseWebhook({ event_type: 'instance_status' }).kind, C.phoneOfJid('1234@lid')], ['', '', 'ignore', '']);
equal('un numero de 8 cifras es de Guatemala y la hora viene en segundos', [C.phoneOfJid('44440101@c.us'), C.parseWebhook(inbound(ANA, 'w', 'x', { time: 1700000000 })).at], [ANA, '2023-11-14T22:13:20.000Z']);
equal('solo se guardan enlaces https de archivos', [C.parseWebhook(inbound(ANA, 'w', '', { type: 'image', media: 'https://cdn.ultramsg.com/a.jpg' })).media, C.parseWebhook(inbound(ANA, 'w', '', { type: 'image', media: 'javascript:alert(1)' })).media, C.parseWebhook(inbound(ANA, 'w', '', { media: 'http://x/a.jpg' })).media], ['https://cdn.ultramsg.com/a.jpg', '', '']);

console.log('\nMensajes que entran');
let r = await C.handleWebhook({ db, body: inbound(ANA, 'in-1', 'Hola, ya pague') });
equal('el mensaje de un residente va al chat de su condominio', r.condos, [A]);
let chat = (await chatA(ANA).get()).data();
equal('el chat trae su nombre, lote, telefono y un no leido', [chat.names, chat.units, chat.residentIds, chat.phone, chat.unread, chat.lastMessage.text, chat.lastPushname], [['Ana Prueba'], ['C001'], ['ana'], ANA, 1, 'Hola, ya pague', 'Ana WA']);
await C.handleWebhook({ db, body: inbound(ANA, 'in-1', 'Hola, ya pague') });
equal('el mismo aviso dos veces no duplica ni suma otro no leido', [(await allMsgs(chatA(ANA))).length, (await chatA(ANA).get()).data().unread], [1, 1]);
await C.handleWebhook({ db, body: inbound(ANA, 'in-2', 'Le mando el comprobante', { type: 'image', media: 'https://cdn.ultramsg.com/c.jpg', time: sec + 5 }) });
chat = (await chatA(ANA).get()).data();
equal('una imagen tambien es un mensaje; dos no leidos', [chat.unread, chat.lastMessage.type, (await allMsgs(chatA(ANA))).map((m) => m.type)], [2, 'image', ['chat', 'image']]);
r = await C.handleWebhook({ db, body: inbound(BETO, 'in-b', 'Soy Beto') });
chat = (await chatA(BETO).get()).data();
equal('un telefono de dos lotes es un solo chat con los dos', [chat.residentIds, chat.units], [['beto1', 'beto2'], ['C002', 'C003']]);
r = await C.handleWebhook({ db, body: inbound(CARLA, 'in-c', 'Hola') });
equal('un telefono que vive en dos condominios queda en los dos', [r.condos.sort(), (await db.doc(`condominios/${B}/whatsapp_chats/${CARLA}`).get()).data().names], [[A, B].sort(), ['Carla en B']]);
r = await C.handleWebhook({ db, body: inbound(NADIE, 'in-n', 'Quien es?') });
equal('un numero que no es de nadie queda aparte (solo lo ve el master)', [r.condos, (await db.doc(`whatsapp_sin_asignar/${NADIE}`).get()).exists], [[null], true]);
equal('los avisos de grupos no se guardan', (await C.handleWebhook({ db, body: inbound('120363@g.us', 'g-1', 'grupo') })).handled, 0);

console.log('\nEnviar desde OIKOS');
const sent = [];
let failNext = false;
const fakeWa = {
    loadConfig: async () => ({ provider: 'simulado' }),
    canChat: (cfg) => !!cfg,
    defaultChannel: () => 'ultramsg',
    needsWindow: (channel) => channel === 'meta',
    sendChat: async (cfg, phone, body, ref) => { sent.push({ phone, body, ref }); if (failNext) { failNext = false; return { ok: false, error: 'rechazado' }; } return { ok: true, id: `Q-${sent.length}` }; },
    chatHistory: async () => [
        { id: 'h-1', from: jid(ANA), to: jid(ME), body: 'Mensaje viejo', fromMe: false, type: 'chat', time: sec - 86400 },
        { id: 'h-2', from: jid(ME), to: jid(ANA), body: 'Respuesta vieja', fromMe: true, type: 'chat', ack: 'read', time: sec - 86000 },
        { id: 'in-1', from: jid(ANA), to: jid(ME), body: 'Hola, ya pague', fromMe: false, type: 'chat', time: sec }
    ]
};
r = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: ANA, text: 'Gracias, ya lo vemos' } });
equal('se envia al telefono del chat (no a uno que mande el navegador)', [r.ok, sent[0].phone, sent[0].body, r.chatId], [true, ANA, 'Gracias, ya lo vemos', ANA]);
let mine = (await msgsA(ANA).doc(r.id).get()).data();
equal('queda en cola, con quien lo envio', [mine.ack, mine.fromMe, mine.source, mine.sentByName, mine.waId], ['pending', true, 'sisdel', 'Administradora', null]);
await C.handleWebhook({ db, body: { ...outbound(ANA, 'wa-out-1', 'Gracias, ya lo vemos'), referenceId: r.id } });
mine = (await msgsA(ANA).doc(r.id).get()).data();
equal('el aviso de UltraMsg se junta con el mensaje enviado (por la referencia): no se duplica', [mine.waId, mine.ack, (await allMsgs(chatA(ANA))).filter((m) => m.fromMe).length], ['wa-out-1', 'server', 1]);
await C.handleWebhook({ db, body: ack(ANA, 'wa-out-1', 'device') });
await C.handleWebhook({ db, body: ack(ANA, 'wa-out-1', 'read') });
await C.handleWebhook({ db, body: ack(ANA, 'wa-out-1', 'device') });
mine = (await msgsA(ANA).doc(r.id).get()).data();
chat = (await chatA(ANA).get()).data();
equal('las palomitas suben (entregado, leido) y nunca bajan; la lista tambien lo muestra', [mine.ack, chat.lastMessage.ack], ['read', 'read']);
r = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: ANA, text: 'Otro aviso' } });
await C.handleWebhook({ db, body: outbound(ANA, 'wa-out-2', 'Otro aviso') });
equal('sin referencia, se reconoce por el mismo texto al mismo telefono', [(await msgsA(ANA).doc(r.id).get()).data().waId, (await allMsgs(chatA(ANA))).filter((m) => m.body === 'Otro aviso').length], ['wa-out-2', 1]);
await C.handleWebhook({ db, body: outbound(ANA, 'wa-tel-1', 'Contestado desde el telefono') });
equal('lo que se contesta desde el telefono tambien queda en el chat', (await allMsgs(chatA(ANA))).some((m) => m.waId === 'wa-tel-1' && m.fromMe && m.source === 'whatsapp'), true);
await C.handleWebhook({ db, body: ack(ANA, 'wa-early', 'device') });
await C.handleWebhook({ db, body: outbound(ANA, 'wa-early', 'Llego despues de su palomita') });
const early = (await msgsA(ANA).doc('wa-early').get()).data();
equal('una palomita que llega antes que su mensaje deja un borrador que despues se completa', [early.placeholder, early.body, early.ack], [false, 'Llego despues de su palomita', 'device']);
await C.handleWebhook({ db, body: { ...outbound(ANA, 'wa-out-1', 'Gracias, ya lo vemos'), referenceId: 'otra' } });
equal('el mismo aviso de un enviado otra vez no lo duplica', (await allMsgs(chatA(ANA))).filter((m) => m.body === 'Gracias, ya lo vemos').length, 1);
r = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: ANA, text: 'Palomita adelantada' } });
await C.handleWebhook({ db, body: ack(ANA, 'wa-out-3', 'device') });
await C.handleWebhook({ db, body: { ...outbound(ANA, 'wa-out-3', 'Palomita adelantada'), referenceId: r.id } });
const shown = (await allMsgs(chatA(ANA))).filter((m) => m.body === 'Palomita adelantada' && !m.duplicateOf);
equal('si la palomita de un enviado llega antes que su aviso, se ve una sola vez, con quien lo envio y su palomita', [shown.length, shown[0] && shown[0].sentByName, shown[0] && shown[0].ack, (await msgsA(ANA).doc(r.id).get()).data().duplicateOf], [1, 'Administradora', 'device', 'wa-out-3']);
r = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { residentId: 'beto2', text: 'Hola Beto' } });
equal('se le puede escribir a un residente por su ficha (va al chat de su telefono)', [r.chatId, sent[sent.length - 1].phone], [BETO, BETO]);
r = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: B, caller, data: { residentId: 'carla-b', text: 'Hola Carla' } });
equal('un chat nuevo por la ficha trae los residentes de ese condominio', [(await db.doc(`condominios/${B}/whatsapp_chats/${CARLA}`).get()).data().names], [['Carla en B']]);
failNext = true;
r = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: ANA, text: 'Este falla' } });
equal('si WhatsApp no lo acepta, queda marcado como no enviado (no se borra)', [r.ok, (await msgsA(ANA).doc(r.id).get()).data().ack, (await msgsA(ANA).doc(r.id).get()).data().error], [false, 'failed', 'rechazado']);
await rejects('no se envia un mensaje vacio', () => C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: ANA, text: '   ' } }), 'invalid-argument');
await rejects('ni uno demasiado largo', () => C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: ANA, text: 'x'.repeat(4097) } }), 'invalid-argument');
await rejects('ni a un residente sin telefono', () => C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { residentId: 'sinfono', text: 'Hola' } }), 'failed-precondition');
await rejects('ni a un chat de otro condominio (un numero cualquiera)', () => C.sendMessage({ db, whatsapp: fakeWa, condominioId: B, caller, data: { chatId: ANA, text: 'Hola' } }), 'not-found');
await rejects('ni a un numero que no es chat de nadie', () => C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: '50299998888', text: 'Hola' } }), 'not-found');
await rejects('ni sin WhatsApp conectado', () => C.sendMessage({ db, whatsapp: { ...fakeWa, loadConfig: async () => null }, condominioId: A, caller, data: { chatId: ANA, text: 'Hola' } }), 'failed-precondition');

console.log('\nLeidos e historial');
equal('marcar como leido deja el chat en cero', [(await C.markRead({ db, condominioId: A, caller, data: { chatId: ANA } })).changed, (await chatA(ANA).get()).data().unread, (await chatA(ANA).get()).data().readBy], [true, 0, 'adm-chat']);
await rejects('no se marca un chat de otro condominio', () => C.markRead({ db, condominioId: B, caller, data: { chatId: ANA } }), 'not-found');
const before = (await allMsgs(chatA(ANA))).length;
r = await C.loadHistory({ db, whatsapp: fakeWa, condominioId: A, data: { chatId: ANA } });
chat = (await chatA(ANA).get()).data();
equal('traer los mensajes de antes agrega solo los que faltan, sin no leidos ni mover el chat', [r.saved, (await allMsgs(chatA(ANA))).length - before, chat.unread, chat.lastMessage.text !== 'Mensaje viejo', !!chat.historyLoadedAt], [2, 2, 0, true, true]);
r = await C.loadHistory({ db, whatsapp: fakeWa, condominioId: A, data: { chatId: ANA } });
equal('traerlos otra vez no duplica', r.saved, 0);

console.log('\nWhatsApp oficial (Meta)');
const metaBody = (messages = [], statuses = [], contacts = []) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'PNID' }, contacts, messages, statuses } }] }] });
const mText = (from, id, body, ts = sec) => ({ from, id, timestamp: String(ts), type: 'text', text: { body } });
const mStatus = (to, id, status, errors) => ({ id, recipient_id: to, status, timestamp: String(sec), ...(errors ? { errors } : {}) });
let evs = C.parseMeta(metaBody([mText(DORA, 'wamid.in1', 'Hola, soy Dora'), { from: DORA, id: 'wamid.img', timestamp: String(sec), type: 'image', image: { id: 'MEDIA1', caption: 'mi recibo' } }, { from: DORA, id: 'wamid.voz', timestamp: String(sec), type: 'audio', audio: { id: 'MEDIA2', voice: true } }, { from: DORA, id: 'wamid.btn', timestamp: String(sec), type: 'button', button: { text: 'Ya pague' } }], [mStatus(DORA, 'wamid.x', 'delivered'), mStatus(DORA, 'wamid.y', 'failed', [{ code: 131047, title: 'Re-engagement message' }]), mStatus(DORA, 'wamid.z', 'deleted')], [{ wa_id: DORA, profile: { name: 'Dora WA' } }]), now);
equal('un aviso de Meta trae varios mensajes y palomitas (las que no conoce se ignoran)', evs.map((e) => [e.kind, e.channel, e.type || e.ack]), [['message', 'meta', 'chat'], ['message', 'meta', 'image'], ['message', 'meta', 'ptt'], ['message', 'meta', 'chat'], ['ack', 'meta', 'device'], ['ack', 'meta', 'failed']]);
equal('el texto, el nombre en WhatsApp, la foto con su texto, la respuesta de un boton y el motivo de un fallo', [evs[0].body, evs[0].pushname, evs[1].body, evs[1].mediaId, evs[3].body, evs[5].error], ['Hola, soy Dora', 'Dora WA', 'mi recibo', 'MEDIA1', 'Ya pague', 'Re-engagement message']);
equal('otro aviso que no es de mensajes no trae nada', C.parseMeta({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'account_update', value: {} }] }] }, now), []);
r = await C.handleWebhook({ db, body: metaBody([mText(DORA, 'wamid.in1', 'Hola, soy Dora')], [], [{ wa_id: DORA, profile: { name: 'Dora WA' } }]) });
chat = (await chatA(DORA).get()).data();
equal('un mensaje que entra por Meta abre el chat con su canal y la hora para contestar', [r.condos, chat.channel, chat.unread, chat.lastPushname, !!chat.lastInboundAt], [[A], 'meta', 1, 'Dora WA', true]);
const metaSent = [];
const metaWa = {
    ...fakeWa, defaultChannel: () => 'meta',
    sendChat: async (cfg, phone, body, ref, channel) => { metaSent.push({ phone, body, channel }); return { ok: true, id: `wamid.out${metaSent.length}` }; }
};
r = await C.sendMessage({ db, whatsapp: metaWa, condominioId: A, caller, data: { chatId: DORA, text: 'Hola Dora, recibido' } });
mine = (await msgsA(DORA).doc(r.id).get()).data();
equal('se le contesta por Meta dentro de las 24 horas y queda con el id de WhatsApp desde ya', [r.ok, r.channel, metaSent[0].channel, mine.waId, mine.channel, (await chatA(DORA).get()).data().lastMessage.id], [true, 'meta', 'meta', 'wamid.out1', 'meta', 'wamid.out1']);
await C.handleWebhook({ db, body: metaBody([], [mStatus(DORA, 'wamid.out1', 'sent')]) });
await C.handleWebhook({ db, body: metaBody([], [mStatus(DORA, 'wamid.out1', 'delivered')]) });
await C.handleWebhook({ db, body: metaBody([], [mStatus(DORA, 'wamid.out1', 'read')]) });
await C.handleWebhook({ db, body: metaBody([], [mStatus(DORA, 'wamid.out1', 'failed', [{ code: 1, title: 'tarde' }])]) });
equal('las palomitas de Meta (enviado, entregado, leido) suben y un fallo tardio no baja un leido', [(await msgsA(DORA).doc(r.id).get()).data().ack, (await chatA(DORA).get()).data().lastMessage.ack], ['read', 'read']);
r = await C.sendMessage({ db, whatsapp: metaWa, condominioId: A, caller, data: { chatId: DORA, text: 'Este no llega' } });
await C.handleWebhook({ db, body: metaBody([], [mStatus(DORA, `wamid.out${metaSent.length}`, 'sent')]) });
await C.handleWebhook({ db, body: metaBody([], [mStatus(DORA, `wamid.out${metaSent.length}`, 'failed', [{ code: 131026, title: 'Message undeliverable' }])]) });
mine = (await msgsA(DORA).doc(r.id).get()).data();
equal('un fallo de Meta sobre un enviado lo marca como no entregado, con su motivo', [mine.ack, mine.error], ['failed', 'Message undeliverable']);
await C.handleWebhook({ db, body: metaBody([], [mStatus(DORA, 'wamid.desconocido', 'delivered')]) });
const estado = (await db.doc('whatsapp_estados/wamid.desconocido').get()).data();
equal('la palomita de un mensaje que no esta en ningun chat (un recordatorio con plantilla) queda aparte, sin borrador en el chat', [estado.ack, estado.phoneTail, (await msgsA(DORA).doc('wamid.desconocido').get()).exists], ['device', '0404', false]);
await C.handleWebhook({ db, body: metaBody([], [mStatus(NADIE, 'wamid.ajeno', 'read')]) });
equal('tambien la de un numero que no es de nadie', (await db.doc('whatsapp_estados/wamid.ajeno').get()).data().ack, 'read');
await chatA(DORA).set({ lastInboundAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }, { merge: true });
await rejects('pasadas 24 horas del ultimo mensaje del residente no se le escribe libremente por Meta', () => C.sendMessage({ db, whatsapp: metaWa, condominioId: A, caller, data: { chatId: DORA, text: 'Hola' } }), 'failed-precondition');
await rejects('ni se empieza un chat nuevo por Meta (eso va con plantilla)', () => C.sendMessage({ db, whatsapp: metaWa, condominioId: A, caller, data: { residentId: 'eva', text: 'Hola Eva' } }), 'failed-precondition');
// Con la plantilla aviso_general (2026-11-27): fuera de las 24 horas, o a un residente que nunca le escribio al numero oficial, lo
// escrito sale dentro del aviso aprobado y el chat muestra lo que le llega
const MT = require('../functions/src/rondas/meta-estado.js');
const tplOf = (cfg, vars) => { const tpl = MT.normalizeTemplate(MT.DEFAULT_TEMPLATES.general); const params = MT.templateParams(tpl, vars); return { tpl, params, text: MT.renderTemplate(tpl, params).trim() }; };
const metaTplSent = [];
const metaTplWa = {
    ...metaWa, chatTemplate: tplOf,
    sendChat: async (cfg, phone, body, ref, channel, template) => { metaTplSent.push({ phone, body, channel, template: template ? template.tpl.name : null, params: template ? template.params : null }); return { ok: true, id: `wamid.tpl${metaTplSent.length}` }; }
};
r = await C.sendMessage({ db, whatsapp: metaTplWa, condominioId: A, caller, data: { chatId: DORA, text: 'Mañana se corta el agua\nde 8 a 12' } });
const tplMsg = (await msgsA(DORA).where('template', '==', 'aviso_general').get()).docs.map((d) => d.data())[0];
equal('pasadas 24 horas, con la plantilla aviso_general sale dentro del aviso aprobado', [r.ok, r.channel, r.template, metaTplSent[0].template, metaTplSent[0].params[2]], [true, 'meta', 'aviso_general', 'aviso_general', 'Mañana se corta el agua de 8 a 12']);
equal('el chat muestra lo que le llega al residente (con su nombre y el condominio) y guarda lo escrito', [/^Hola Dora/.test(tplMsg.body), /le informa: Mañana se corta el agua de 8 a 12\./.test(tplMsg.body), tplMsg.aviso, tplMsg.waId], [true, true, 'Mañana se corta el agua\nde 8 a 12', 'wamid.tpl1']);
r = await C.sendMessage({ db, whatsapp: metaTplWa, condominioId: A, caller, data: { residentId: 'eva', text: 'Bienvenida al chat' } });
equal('se le puede escribir a cualquier residente aunque nunca haya escrito (chat nuevo, con la plantilla)', [r.ok, r.channel, metaTplSent[1].template, /^Hola Eva Sin Chat/.test((await chatA('50244440505').get()).data().lastMessage.text)], [true, 'meta', 'aviso_general', true]);
r = await C.sendMessage({ db, whatsapp: metaTplWa, condominioId: A, caller, data: { chatId: ANA, text: 'Por el oficial' } });
equal('con el WhatsApp oficial activo, un chat que empezo por UltraMsg sale por el oficial (con la plantilla: no le escribio a ese numero)', [r.ok, r.channel, metaTplSent[2].channel, metaTplSent[2].template], [true, 'meta', 'meta', 'aviso_general']);
await chatA(DORA).set({ lastInboundAt: new Date().toISOString(), channel: 'meta' }, { merge: true });
r = await C.sendMessage({ db, whatsapp: metaTplWa, condominioId: A, caller, data: { chatId: DORA, text: 'Gracias, recibido' } });
equal('si el residente le escribio al numero oficial en las ultimas 24 horas, sale como mensaje libre (sin plantilla)', [r.ok, r.template || null, metaTplSent[3].template, metaTplSent[3].body], [true, null, null, 'Gracias, recibido']);
// La plantilla corta (mensaje_chat, 2026-11-27): el punto final de lo escrito no se repite y, si Meta no la entrega, sale la general
const shortOf = (cfg, vars) => {
    const mk = (raw) => { const tpl = MT.normalizeTemplate(raw); const params = MT.templateParams(tpl, vars); return { tpl, params, text: MT.renderTemplate(tpl, params).trim() }; };
    return { ...mk(MT.DEFAULT_TEMPLATES.chat), fallback: mk(MT.DEFAULT_TEMPLATES.general) };
};
let shortCalls = [];
let shortFails = false;
const shortWa = {
    ...metaWa, chatTemplate: shortOf,
    sendChat: async (cfg, phone, body, ref, channel, template) => { shortCalls.push(template); return shortFails ? { ok: true, id: `wamid.fb${shortCalls.length}`, used: template.fallback } : { ok: true, id: `wamid.short${shortCalls.length}` }; }
};
await chatA(DORA).set({ lastInboundAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }, { merge: true });
r = await C.sendMessage({ db, whatsapp: shortWa, condominioId: A, caller, data: { chatId: DORA, text: 'Hola Dora, buena tarde.' } });
let shortMsg = (await msgsA(DORA).where('waId', '==', 'wamid.short1').get()).docs[0].data();
equal('con la plantilla corta le llega como un mensaje normal, sin el punto repetido', [r.template, shortMsg.body, shortMsg.aviso], ['mensaje_chat', 'Mensaje de la administración de Chat A: Hola Dora, buena tarde. Puede responder a este chat.', 'Hola Dora, buena tarde.']);
shortFails = true;
r = await C.sendMessage({ db, whatsapp: shortWa, condominioId: A, caller, data: { chatId: DORA, text: 'Segundo aviso' } });
shortMsg = (await msgsA(DORA).where('waId', '==', 'wamid.fb2').get()).docs[0].data();
equal('si Meta no entrega la corta sale la general y el chat guarda lo que de verdad le llego', [r.template, shortMsg.template, /^Hola Dora/.test(shortMsg.body), /le informa: Segundo aviso\./.test(shortMsg.body)], ['aviso_general', 'aviso_general', true, true]);

// Lo que sale por Recordatorios queda en el chat del vecino y sus palomitas lo encuentran (recordOutgoing)
const recId = await C.recordOutgoing({ db, condominioId: A, phone: '44440505', residentId: 'eva', name: 'Eva Sin Chat', unit: 'C007', text: 'Hola Eva, su saldo es Q100.00', waId: 'wamid.rec1', template: 'aviso_mora', byName: 'Recordatorios' });
const recMsg = (await msgsA('50244440505').doc(recId).get()).data();
equal('un aviso de Recordatorios queda en el chat del vecino, con su plantilla', [recMsg.body, recMsg.source, recMsg.template, recMsg.waId, (await chatA('50244440505').get()).data().lastMessage.text], ['Hola Eva, su saldo es Q100.00', 'recordatorio', 'aviso_mora', 'wamid.rec1', 'Hola Eva, su saldo es Q100.00']);
await C.handleWebhook({ db, body: metaBody([], [mStatus('50244440505', 'wamid.rec1', 'delivered')]) });
equal('y su palomita de Meta lo encuentra (entregado)', (await msgsA('50244440505').doc(recId).get()).data().ack, 'device');
await C.handleWebhook({ db, body: metaBody([{ from: '50244440505', id: 'wamid.resp1', timestamp: String(Math.floor(Date.now() / 1000) + 5), type: 'text', text: { body: 'Ya pague' } }], [], [{ wa_id: '50244440505', profile: { name: 'Eva' } }]) });
const evaChat = (await chatA('50244440505').get()).data();
equal('cuando el vecino responde, su respuesta queda en el mismo chat, sin leer, y se le contesta libremente', [evaChat.unread, evaChat.channel, evaChat.lastMessage.text], [1, 'meta', 'Ya pague']);
r = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: ANA, text: 'Por UltraMsg' } });
equal('sin el WhatsApp oficial, un chat que empezo por UltraMsg se contesta por UltraMsg (sin la regla de las 24 horas)', [r.ok, r.channel, sent[sent.length - 1].body], [true, 'ultramsg', 'Por UltraMsg']);
equal('Meta no guarda los mensajes de antes', (await C.loadHistory({ db, whatsapp: metaWa, condominioId: A, data: { chatId: DORA } })).reason, 'meta');

console.log('\nMeta no entrega la plantilla corta (fallo 131049): se reenvia sola con el aviso general (2026-12-10)');
{
    const BLOCK = [{ code: 131049, title: 'This message was not delivered to maintain healthy ecosystem engagement.' }];
    const calls = [];
    let generalFails = false;
    const retryWa = {
        ...metaWa, chatTemplate: shortOf,
        sendChat: async (cfg, phone, body, ref, channel, template) => {
            calls.push({ phone, body, tpl: template ? template.tpl.name : null, fallback: !!(template && template.fallback) });
            if (generalFails && template && template.tpl.name === 'aviso_general') return { ok: false, error: 'Meta (131048): limite' };
            return { ok: true, id: `wamid.r${calls.length}` };
        }
    };
    const failed = (phone, id, errors = BLOCK) => metaBody([], [mStatus(phone, id, 'failed', errors)]);
    equal('el aviso de Meta trae el codigo del fallo', C.parseMeta(failed(FELI, 'wamid.x'), now)[0].errorCode, 131049);
    r = await C.sendMessage({ db, whatsapp: retryWa, condominioId: A, caller, data: { residentId: 'feli', text: 'Buenos dias' } });
    const feliId = r.id;
    equal('a un vecino que nunca escribio le sale primero la plantilla corta (con la general de respaldo)', [r.template, calls[0].tpl, calls[0].fallback], ['mensaje_chat', 'mensaje_chat', true]);
    await C.handleWebhook({ db, body: metaBody([], [mStatus(FELI, 'wamid.r1', 'sent')]), whatsapp: retryWa });
    let w = await C.handleWebhook({ db, body: failed(FELI, 'wamid.r1'), whatsapp: retryWa });
    let fm = (await msgsA(FELI).doc(feliId).get()).data();
    chat = (await chatA(FELI).get()).data();
    equal('Meta la acepta y despues avisa que no la entrego: el servidor la reenvia sola con el aviso general', [w.retried, calls.length, calls[1].tpl, calls[1].fallback, calls[1].phone, calls[1].body], [1, 2, 'aviso_general', false, FELI, 'Buenos dias']);
    equal('el mismo mensaje del chat queda con lo que de verdad le llega, en cola otra vez y sin el error', [fm.template, fm.waId, fm.ack, fm.error, fm.errorCode, /^Hola Feli Corta, la administración de Chat A le informa: Buenos dias\./.test(fm.body), fm.aviso], ['aviso_general', 'wamid.r2', 'pending', '', null, true, 'Buenos dias']);
    equal('y dice lo que paso (de que plantilla venia, el motivo y su codigo)', [fm.retry.status, fm.retry.from, fm.retry.to, fm.retry.waId, fm.retry.errorCode, /healthy ecosystem/.test(fm.retry.error)], ['reenviado', 'mensaje_chat', 'aviso_general', 'wamid.r1', 131049, true]);
    equal('la lista de chats sigue al mensaje reenviado y el chat recuerda que a ese telefono no le llega la corta', [chat.lastMessage.id, chat.lastMessage.ack, /^Hola Feli/.test(chat.lastMessage.text), !!chat.marketingBlockedAt], ['wamid.r2', 'pending', true, true]);
    w = await C.handleWebhook({ db, body: failed(FELI, 'wamid.r1'), whatsapp: retryWa });
    equal('si Meta repite el mismo aviso, no se reenvia otra vez', [w.retried, calls.length], [0, 2]);
    await C.handleWebhook({ db, body: metaBody([], [mStatus(FELI, 'wamid.r2', 'delivered')]), whatsapp: retryWa });
    equal('las palomitas del reenviado llegan al mismo mensaje', (await msgsA(FELI).doc(feliId).get()).data().ack, 'device');
    r = await C.sendMessage({ db, whatsapp: retryWa, condominioId: A, caller, data: { chatId: FELI, text: 'Otro aviso para Feli' } });
    equal('los siguientes mensajes a ese telefono salen de una vez con el aviso general', [r.template, calls[2].tpl, calls[2].fallback], ['aviso_general', 'aviso_general', false]);
    await chatA(FELI).set({ marketingBlockedAt: new Date(Date.now() - 31 * 86400000).toISOString() }, { merge: true });
    r = await C.sendMessage({ db, whatsapp: retryWa, condominioId: A, caller, data: { chatId: FELI, text: 'Un mes despues' } });
    equal('pasados 30 dias se vuelve a probar con la corta', [r.template, calls[3].tpl], ['mensaje_chat', 'mensaje_chat']);
    // Si el reenvio tampoco sale, el mensaje queda como no entregado con su motivo y lo que se intento
    generalFails = true;
    w = await C.handleWebhook({ db, body: failed(FELI, 'wamid.r4'), whatsapp: retryWa });
    fm = (await msgsA(FELI).doc(r.id).get()).data();
    equal('si el aviso general tampoco sale, queda como no entregado con su motivo y lo que se intento', [w.retried, fm.ack, fm.errorCode, fm.template, fm.retry.status, fm.retry.sendError], [0, 'failed', 131049, 'mensaje_chat', 'fallo', 'Meta (131048): limite']);
    generalFails = false;
    // Sin el proveedor (o con otro fallo) no se reenvia: queda el motivo con su codigo
    await chatA(FELI).set({ marketingBlockedAt: null }, { merge: true });
    r = await C.sendMessage({ db, whatsapp: retryWa, condominioId: A, caller, data: { chatId: FELI, text: 'Sin proveedor' } });
    const before131 = calls.length;
    w = await C.handleWebhook({ db, body: failed(FELI, `wamid.r${before131}`) });
    fm = (await msgsA(FELI).doc(r.id).get()).data();
    equal('sin el proveedor en el aviso no se reenvia, pero queda el codigo y el chat anotado', [w.retried, fm.ack, fm.errorCode, !!fm.retry, !!(await chatA(FELI).get()).data().marketingBlockedAt, calls.length], [0, 'failed', 131049, false, true, before131]);
    await chatA(FELI).set({ marketingBlockedAt: null }, { merge: true });
    r = await C.sendMessage({ db, whatsapp: retryWa, condominioId: A, caller, data: { chatId: FELI, text: 'Numero sin WhatsApp' } });
    const beforeOther = calls.length;
    w = await C.handleWebhook({ db, body: failed(FELI, `wamid.r${beforeOther}`, [{ code: 131026, title: 'Message undeliverable' }]), whatsapp: retryWa });
    fm = (await msgsA(FELI).doc(r.id).get()).data();
    equal('otro fallo (el numero no tiene WhatsApp) no se reenvia: queda su motivo y su codigo', [w.retried, fm.ack, fm.error, fm.errorCode, calls.length], [0, 'failed', 'Message undeliverable', 131026, beforeOther]);
    // Un fallo que llega muy tarde ya no se reenvia
    r = await C.sendMessage({ db, whatsapp: retryWa, condominioId: A, caller, data: { chatId: FELI, text: 'Fallo tardio' } });
    await msgsA(FELI).doc(r.id).set({ at: new Date(Date.now() - 7 * 3600 * 1000).toISOString() }, { merge: true });
    const beforeLate = calls.length;
    w = await C.handleWebhook({ db, body: failed(FELI, `wamid.r${beforeLate}`), whatsapp: retryWa });
    equal('un fallo que llega mas de 6 horas despues no se reenvia', [w.retried, calls.length], [0, beforeLate]);
    // Un numero de Estados Unidos (+1): Meta no le entrega plantillas de Marketing, asi que va de una vez la general
    r = await C.sendMessage({ db, whatsapp: retryWa, condominioId: A, caller, data: { residentId: 'gary', text: 'Hello Gary' } });
    equal('a un numero +1 (Estados Unidos) le sale de una vez el aviso general', [r.ok, r.chatId, r.template, calls[calls.length - 1].tpl, calls[calls.length - 1].fallback], [true, GARY, 'aviso_general', 'aviso_general', false]);
    equal('que telefonos no reciben la plantilla corta', [C.marketingBlocked({}, GARY, Date.now()), C.marketingBlocked({}, FELI, Date.now()), C.marketingBlocked({ marketingBlockedAt: new Date().toISOString() }, FELI, Date.now()), C.marketingBlocked({ marketingBlockedAt: 'x' }, FELI, Date.now())], [true, false, true, false]);
}

console.log('\nBorrar un mensaje enviado: solo para mi o para todos (2026-12-10)');
{
    const revoked = [];
    let revokeOk = true;
    const delWa = { ...fakeWa, revokeMessage: async (cfg, id) => { revoked.push(id); return revokeOk ? { ok: true } : { ok: false, error: 'Ya pasó el tiempo de WhatsApp' }; } };
    const other = { id: 'ofi-2', name: 'Otra Oficina' };
    const del = (data, opts = {}) => C.deleteMessage({ db, whatsapp: delWa, condominioId: A, caller, canDeleteAll: true, ...opts, data });
    const msgOf = async (phone, id) => (await msgsA(phone).doc(id).get()).data();
    // Mensajes nuevos en el chat de Beto (UltraMsg): uno que llega, uno que queda en cola y uno que falla
    await C.handleWebhook({ db, body: inbound(BETO, 'in-b2', 'Gracias') });
    const s1 = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: BETO, text: 'Primero' } });
    await C.handleWebhook({ db, body: { ...outbound(BETO, 'wa-del-1', 'Primero'), referenceId: s1.id } });
    const s2 = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: BETO, text: 'Segundo' } });
    await C.handleWebhook({ db, body: { ...outbound(BETO, 'wa-del-2', 'Segundo'), referenceId: s2.id } });
    failNext = true;
    const s3 = await C.sendMessage({ db, whatsapp: fakeWa, condominioId: A, caller, data: { chatId: BETO, text: 'Este no salio' } });
    equal('el chat termina en el mensaje que no salio', [(await chatA(BETO).get()).data().lastMessage.text, (await chatA(BETO).get()).data().lastMessage.ack], ['Este no salio', 'failed']);

    // Solo para mi
    r = await del({ chatId: BETO, messageId: s1.id, scope: 'yo' }, { canDeleteAll: false });
    let m = await msgOf(BETO, s1.id);
    equal('borrar solo para mi: queda oculto para quien lo borro (con su nombre y la hora) y no hace falta el privilegio de borrar para todos', [r.ok, r.scope, r.changed, Object.keys(m.hiddenFor), m.hiddenFor['adm-chat'].name, !!m.hiddenFor['adm-chat'].at, m.deleted === undefined, m.body], [true, 'yo', true, ['adm-chat'], 'Administradora', true, true, 'Primero']);
    equal('no se llama a WhatsApp ni cambia la lista de chats', [revoked.length, (await chatA(BETO).get()).data().lastMessage.text], [0, 'Este no salio']);
    equal('borrarlo otra vez no cambia nada', (await del({ chatId: BETO, messageId: s1.id, scope: 'yo' })).changed, false);
    await C.deleteMessage({ db, whatsapp: delWa, condominioId: A, caller: other, data: { chatId: BETO, messageId: s1.id, scope: 'yo' } });
    m = await msgOf(BETO, s1.id);
    equal('otra persona de la oficina lo borra para ella: cada quien tiene lo suyo', Object.keys(m.hiddenFor).sort(), ['adm-chat', 'ofi-2']);
    r = await del({ chatId: BETO, messageId: s1.id, scope: 'yo', restore: true });
    m = await msgOf(BETO, s1.id);
    equal('restaurar el mio no toca el de la otra persona', [r.restored, r.changed, Object.keys(m.hiddenFor)], [true, true, ['ofi-2']]);

    // Para todos
    await rejects('borrar para todos pide su privilegio', () => del({ chatId: BETO, messageId: s3.id, scope: 'todos' }, { canDeleteAll: false }), 'permission-denied');
    r = await del({ chatId: BETO, messageId: s3.id, scope: 'todos' });
    m = await msgOf(BETO, s3.id);
    chat = (await chatA(BETO).get()).data();
    equal('un mensaje que no se envio se borra para todos sin llamar a WhatsApp (el vecino nunca lo recibio)', [r.ok, r.phone, revoked.length, m.deleted.byId, m.deleted.byName, m.deleted.phone, !!m.deleted.at, m.body, m.ack], [true, 'no-llego', 0, 'adm-chat', 'Administradora', 'no-llego', true, 'Este no salio', 'failed']);
    equal('la lista de chats pasa al ultimo mensaje que se ve', [chat.lastMessage.text, chat.lastMessage.id, chat.lastAt === (await msgOf(BETO, s2.id)).at], ['Segundo', 'wa-del-2', true]);
    equal('borrarlo otra vez no cambia nada', (await del({ chatId: BETO, messageId: s3.id, scope: 'todos' })).changed, false);
    r = await del({ chatId: BETO, messageId: s2.id, scope: 'todos' });
    m = await msgOf(BETO, s2.id);
    equal('uno que salio por UltraMsg se retira del WhatsApp del vecino (con su id de WhatsApp)', [r.phone, revoked, m.deleted.phone, !!m.revokedAt, (await chatA(BETO).get()).data().lastMessage.text], ['retirado', ['wa-del-2'], 'retirado', true, 'Primero']);
    revokeOk = false;
    r = await del({ chatId: BETO, messageId: s1.id, scope: 'todos' });
    m = await msgOf(BETO, s1.id);
    equal('si WhatsApp ya no deja retirarlo, se borra del chat para todos y se dice que en el telefono se queda', [r.phone, r.phoneError, m.deleted.phone, m.deleted.phoneError, m.revokedAt === undefined, (await chatA(BETO).get()).data().lastMessage.text], ['queda', 'Ya pasó el tiempo de WhatsApp', 'queda', 'Ya pasó el tiempo de WhatsApp', true, 'Hola Beto']);   // el enviado mas reciente que queda a la vista
    revokeOk = true;
    // Restaurar
    r = await del({ chatId: BETO, messageId: s3.id, scope: 'todos', restore: true });
    m = await msgOf(BETO, s3.id);
    equal('restaurar para todos: vuelve a verse y queda el rastro de quien lo borro y quien lo restauro', [r.restored, r.changed, m.deleted, m.deletedLog.length, m.deletedLog[0].byName, m.deletedLog[0].restoredByName, m.deletedLog[0].phone, (await chatA(BETO).get()).data().lastMessage.text], [true, true, null, 1, 'Administradora', 'Administradora', 'no-llego', 'Este no salio']);
    await rejects('restaurar para todos tambien pide el privilegio', () => del({ chatId: BETO, messageId: s2.id, scope: 'todos', restore: true }, { canDeleteAll: false }), 'permission-denied');
    // Por el WhatsApp oficial: Meta no deja retirar un mensaje enviado
    const metaMsg = (await msgsA(DORA).where('waId', '==', 'wamid.out1').get()).docs[0];
    const beforeMeta = revoked.length;
    r = await del({ chatId: DORA, messageId: metaMsg.id, scope: 'todos' });
    equal('uno que salio por el WhatsApp oficial se borra del chat para todos, pero en el telefono se queda (Meta no deja retirarlo)', [r.phone, r.phoneError || null, revoked.length - beforeMeta, (await msgOf(DORA, metaMsg.id)).deleted.phone], ['queda', null, 0, 'queda']);
    // Si se borran todos los mensajes que se ven, la lista queda sin texto (el chat no desaparece)
    const eva = '50244440505';
    for (const d of (await msgsA(eva).get()).docs) if (d.data().fromMe) await del({ chatId: eva, messageId: d.id, scope: 'todos' });
    chat = (await chatA(eva).get()).data();
    equal('un mensaje recibido sigue siendo el ultimo que se ve', chat.lastMessage.text, 'Ya pague');
    for (const d of (await msgsA(GARY).get()).docs) await del({ chatId: GARY, messageId: d.id, scope: 'todos' });
    chat = (await chatA(GARY).get()).data();
    equal('si no queda ningun mensaje a la vista, la lista queda sin texto y el chat sigue en su lugar', [chat.lastMessage.text, !!chat.lastAt, (await msgsA(GARY).get()).size > 0], ['', true, true]);
    // Lo que no se puede
    await rejects('no se borra un mensaje recibido', () => del({ chatId: BETO, messageId: 'in-b2', scope: 'yo' }), 'failed-precondition');
    await rejects('ni uno de otro condominio', () => C.deleteMessage({ db, whatsapp: delWa, condominioId: B, caller, canDeleteAll: true, data: { chatId: BETO, messageId: s1.id, scope: 'yo' } }), 'not-found');
    await rejects('ni uno que no existe', () => del({ chatId: BETO, messageId: 'no-existe', scope: 'yo' }), 'not-found');
    await rejects('ni sin decir para quien', () => del({ chatId: BETO, messageId: s1.id, scope: 'cualquiera' }), 'invalid-argument');
    await rejects('ni con un id raro', () => del({ chatId: BETO, messageId: '../x', scope: 'yo' }), 'invalid-argument');
    // Un mensaje borrado no se reenvia aunque Meta avise el fallo 131049
    const metaShort = { ...metaWa, chatTemplate: shortOf, sendChat: async () => ({ ok: true, id: 'wamid.borrado-1' }) };
    await chatA(FELI).set({ marketingBlockedAt: null }, { merge: true });
    r = await C.sendMessage({ db, whatsapp: metaShort, condominioId: A, caller, data: { chatId: FELI, text: 'Se borra antes del fallo' } });
    await del({ chatId: FELI, messageId: r.id, scope: 'todos' });
    let again = 0;
    const w = await C.handleWebhook({ db, body: metaBody([], [mStatus(FELI, 'wamid.borrado-1', 'failed', [{ code: 131049, title: 'This message was not delivered to maintain healthy ecosystem engagement.' }])]), whatsapp: { ...metaShort, sendChat: async () => { again++; return { ok: true, id: 'wamid.x' }; } } });
    equal('un mensaje ya borrado no se reenvia', [w.retried, again], [0, 0]);
}

console.log('\nImagenes y archivos (pedido del usuario el 2026-12-03)');
{
    const fileSent = [];
    const fileWa = {
        ...fakeWa,
        sendChat: async (cfg, phone, body, ref, channel, template, file) => { fileSent.push({ phone, body, channel, file }); return { ok: true, id: `F-${fileSent.length}`, ...(file ? { mediaId: `MEDIA-${fileSent.length}` } : {}) }; },
        downloadMedia: async () => { downloads++; return { ok: true, buffer: Buffer.from('ffd8ffe000104a464946', 'hex'), mime: 'image/jpeg', size: 10 }; }
    };
    let downloads = 0;
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(200, 7)]);
    const b64 = (buf) => buf.toString('base64');
    r = await C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, text: 'Su recibo', file: { name: 'recibo.png', mime: 'image/png', data: b64(png) } } });
    let m = (await msgsA(ANA).doc(r.id).get()).data();
    const last = fileSent[fileSent.length - 1];
    equal('una imagen sale con su texto como pie y el WhatsApp recibe el archivo tal cual', [r.ok, last.body, last.file.kind, last.file.mime, last.file.fileName, last.file.buffer.equals(png)], [true, 'Su recibo', 'image', 'image/png', 'recibo.png', true]);
    equal('el mensaje queda como imagen, con su copia guardada y el id del archivo', [m.type, m.body, m.fileName, m.mime, m.size, m.fileStored, m.mediaId], ['image', 'Su recibo', 'recibo.png', 'image/png', png.length, true, 'MEDIA-1']);
    let stored = await C.readStoredFile(chatA(ANA), r.id);
    equal('la copia en el chat es el mismo archivo', [stored.mime, stored.fileName, stored.buffer.equals(png)], ['image/png', 'recibo.png', true]);
    r = await C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, text: '', file: { name: '', mime: 'image/png', data: b64(png) } } });
    equal('sin texto tambien sale; sin nombre se llama imagen.png y la lista dice [Imagen]', [r.ok, (await msgsA(ANA).doc(r.id).get()).data().fileName, (await chatA(ANA).get()).data().lastMessage.text], [true, 'imagen.png', '[Imagen]']);
    // Un PDF de 2 MB: la copia va en 3 partes y se arma igual
    const bigPdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2 * 1024 * 1024, 65)]);
    r = await C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, text: 'El reglamento', file: { name: 'Reglamento 2026.pdf', mime: 'application/pdf', data: b64(bigPdf) } } });
    const head = (await chatA(ANA).collection('wa_archivos').doc(r.id).get()).data();
    stored = await C.readStoredFile(chatA(ANA), r.id);
    equal('un archivo grande se guarda en partes de 900 KB y se arma igual (sin los bytes en el documento principal)', [head.parts, head.size, !('bytes' in head), stored.buffer.equals(bigPdf), (await msgsA(ANA).doc(r.id).get()).data().type], [3, bigPdf.length, true, true, 'document']);
    equal('la lista de chats dice el nombre del documento', (await chatA(ANA).get()).data().lastMessage.text, 'El reglamento');
    const docx = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(50, 1)]);
    r = await C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, file: { name: 'Acta.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: b64(docx) } } });
    equal('un Word sale como documento y la lista dice su nombre', [r.ok, (await chatA(ANA).get()).data().lastMessage.text], [true, '[Acta.docx]']);
    await rejects('un tipo que no es de la lista (un programa) no sale', () => C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, file: { name: 'x.exe', mime: 'application/x-msdownload', data: b64(png) } } }), 'invalid-argument');
    await rejects('ni un archivo que dice ser PDF y no lo es', () => C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, file: { name: 'x.pdf', mime: 'application/pdf', data: b64(png) } } }), 'invalid-argument');
    await rejects('ni uno de mas de 5 MB', () => C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, file: { name: 'x.pdf', mime: 'application/pdf', data: b64(Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)])) } } }), 'invalid-argument');
    await rejects('ni un texto de mas de 1024 letras con el archivo', () => C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, text: 'x'.repeat(1025), file: { name: 'x.png', mime: 'image/png', data: b64(png) } } }), 'invalid-argument');
    await rejects('ni un base64 roto', () => C.sendMessage({ db, whatsapp: fileWa, condominioId: A, caller, data: { chatId: ANA, file: { name: 'x.png', mime: 'image/png', data: '%%%no-es-base64' } } }), 'invalid-argument');
    // Con el WhatsApp oficial: dentro de las 24 horas si; fuera, no (un archivo no va dentro de una plantilla)
    const fileMetaWa = { ...fileWa, defaultChannel: () => 'meta', chatTemplate: () => ({ tpl: { name: 'aviso_general' }, params: [], text: 'x' }) };
    await chatA(DORA).set({ lastInboundAt: new Date().toISOString(), channel: 'meta' }, { merge: true });
    r = await C.sendMessage({ db, whatsapp: fileMetaWa, condominioId: A, caller, data: { chatId: DORA, file: { name: 'foto.png', mime: 'image/png', data: b64(png) } } });
    equal('por el WhatsApp oficial, dentro de las 24 horas del vecino, sale', [r.ok, r.channel, fileSent[fileSent.length - 1].channel], [true, 'meta', 'meta']);
    await chatA(DORA).set({ lastInboundAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }, { merge: true });
    const before = fileSent.length;
    await rejects('fuera de las 24 horas no sale un archivo (aunque haya plantilla para el texto)', () => C.sendMessage({ db, whatsapp: fileMetaWa, condominioId: A, caller, data: { chatId: DORA, text: 'Hola', file: { name: 'foto.png', mime: 'image/png', data: b64(png) } } }), 'failed-precondition');
    equal('y no se le manda nada', fileSent.length, before);

    // Ver: la copia guardada, o la de Meta la primera vez (y queda guardada)
    const sentImg = (await msgsA(ANA).where('fileName', '==', 'recibo.png').get()).docs[0];
    let v = await C.loadMedia({ db, whatsapp: fileWa, condominioId: A, data: { chatId: ANA, messageId: sentImg.id } });
    equal('ver una imagen enviada devuelve la copia guardada', [v.ok, v.mime, v.fileName, Buffer.from(v.data, 'base64').equals(png)], [true, 'image/png', 'recibo.png', true]);
    await C.handleWebhook({ db, body: metaBody([{ from: DORA, id: 'wamid.foto-dora', timestamp: String(Math.floor(Date.now() / 1000)), type: 'image', image: { id: 'MEDIA-DORA', caption: 'mi boleta' } }]) });
    downloads = 0;
    v = await C.loadMedia({ db, whatsapp: fileWa, condominioId: A, data: { chatId: DORA, messageId: 'wamid.foto-dora' } });
    const fotoDora = (await msgsA(DORA).doc('wamid.foto-dora').get()).data();
    equal('la imagen que mando el vecino por Meta se baja la primera vez y queda guardada en el chat', [v.ok, v.mime, downloads, fotoDora.fileStored, fotoDora.mime], [true, 'image/jpeg', 1, true, 'image/jpeg']);
    v = await C.loadMedia({ db, whatsapp: fileWa, condominioId: A, data: { chatId: DORA, messageId: 'wamid.foto-dora' } });
    equal('la segunda vez sale de la copia (no se le pide otra vez a Meta)', [v.ok, downloads], [true, 1]);
    const inUltra = (await msgsA(ANA).doc('in-2').get()).data();
    v = await C.loadMedia({ db, whatsapp: fileWa, condominioId: A, data: { chatId: ANA, messageId: 'in-2' } });
    equal('una imagen de UltraMsg (que ya trae su enlace) devuelve el enlace', [v.ok, v.url], [true, inUltra.media]);
    v = await C.loadMedia({ db, whatsapp: { ...fileWa, downloadMedia: async () => ({ ok: false, error: 'Meta ya no tiene ese archivo' }) }, condominioId: A, data: { chatId: DORA, messageId: (await C.handleWebhook({ db, body: metaBody([{ from: DORA, id: 'wamid.vieja', timestamp: String(Math.floor(Date.now() / 1000)), type: 'document', document: { id: 'MEDIA-VIEJA', filename: 'a.pdf' } }]) }), 'wamid.vieja') } });
    equal('si Meta ya no lo tiene, lo dice (sin romperse)', [v.ok, v.error], [false, 'Meta ya no tiene ese archivo']);
    await rejects('no se ve un archivo de un chat de otro condominio', () => C.loadMedia({ db, whatsapp: fileWa, condominioId: B, data: { chatId: ANA, messageId: sentImg.id } }), 'not-found');
    await rejects('ni con un id raro', () => C.loadMedia({ db, whatsapp: fileWa, condominioId: A, data: { chatId: ANA, messageId: '../x' } }), 'invalid-argument');
}

console.log('\nEl aviso por internet (funcion whatsappWebhook del emulador)');
const URL_FN = `http://${EMULATOR.functions[0]}:${EMULATOR.functions[1]}/sisdel-datacenter/us-central1/whatsappWebhook`;
const token = crypto.randomBytes(12).toString('hex');
const cfgRef = db.doc('_privado/whatsapp');
const cfgBefore = (await cfgRef.get()).data() || {};
await cfgRef.set({ webhookTokenHash: crypto.createHash('sha256').update(token, 'utf8').digest('hex') }, { merge: true });
const post = (t, body) => fetch(`${URL_FN}?token=${encodeURIComponent(t)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
let res = await post('clave-falsa', inbound(ANA, 'web-x', 'Falso'));
equal('sin la clave correcta se rechaza y no se guarda nada', [res.status, (await msgsA(ANA).doc('web-x').get()).exists], [403, false]);
res = await post(token, inbound(ANA, 'web-1', 'Por internet'));
equal('con la clave, el mensaje llega al chat', [res.status, (await msgsA(ANA).doc('web-1').get()).exists], [200, true]);
res = await fetch(`${URL_FN}?token=${encodeURIComponent(token)}`);
equal('solo acepta avisos POST', res.status, 405);
// Meta: verificacion de la direccion (GET con la clave de verificacion) y avisos firmados con la clave de la aplicacion
const verifyKey = crypto.randomBytes(9).toString('hex');
const appSecret = crypto.randomBytes(16).toString('hex');
await cfgRef.set({ metaVerifyTokenHash: crypto.createHash('sha256').update(verifyKey, 'utf8').digest('hex'), metaAppSecret: appSecret }, { merge: true });
const verifyUrl = (k) => `${URL_FN}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(k)}&hub.challenge=4242`;
res = await fetch(verifyUrl(verifyKey));
equal('Meta verifica la direccion con la clave correcta (responde el desafio)', [res.status, await res.text()], [200, '4242']);
res = await fetch(verifyUrl('otra'));
equal('con otra clave, no', res.status, 403);
const metaPost = (bodyObj, secret) => {
    const raw = JSON.stringify(bodyObj);
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
    return fetch(URL_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body: raw });
};
res = await metaPost(metaBody([mText(DORA, 'wamid.web1', 'Por Meta')]), 'clave-falsa');
equal('un aviso de Meta sin la firma correcta se rechaza y no se guarda', [res.status, (await msgsA(DORA).doc('wamid.web1').get()).exists], [403, false]);
res = await metaPost(metaBody([mText(DORA, 'wamid.web1', 'Por Meta')]), appSecret);
equal('firmado con la clave de la aplicacion, llega al chat', [res.status, (await msgsA(DORA).doc('wamid.web1').get()).exists], [200, true]);
await cfgRef.set({ metaVerifyTokenHash: cfgBefore.metaVerifyTokenHash || null, metaAppSecret: cfgBefore.metaAppSecret || null }, { merge: true });
await cfgRef.set({ webhookTokenHash: cfgBefore.webhookTokenHash || null }, { merge: true });

await cleanup();
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
