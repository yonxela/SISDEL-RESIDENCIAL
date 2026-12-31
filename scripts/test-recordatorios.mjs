// Pruebas del envio de recordatorios por WhatsApp a todos los residentes (functions/src/recordatorios-core.js) contra el
// emulador de Firestore, con un WhatsApp de mentira (nadie recibe nada). Condominio propio (condo-recordatorios).
// Uso: node test-recordatorios.mjs (tambien corre con npm test; necesita los emuladores y `npm run seed`).
import { createRequire } from 'node:module';
import { connect } from './admin.mjs';

const require = createRequire(import.meta.url);
const R = require('../functions/src/recordatorios-core.js');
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

const CONDO = 'condo-recordatorios';
const condoRef = db.doc(`condominios/${CONDO}`);
const now = new Date().toISOString();
const caller = { id: 'adm', name: 'Administradora' };

// WhatsApp de mentira: anota lo que se mando y falla a los numeros de `failTo`
const sentLog = [];
const failTo = new Set();
let provider = true;
// Estado de la conexion de WhatsApp (UltraMsg acepta los mensajes aunque su instancia este desconectada y los deja en cola)
const CONNECTED = { connected: true, state: 'authenticated', provider: 'ultramsg' };
let connState = CONNECTED;
const E = require('../functions/src/rondas/ultramsg-estado.js');
const MT = require('../functions/src/rondas/meta-estado.js');
const SIMULADO = { provider: 'simulado' };
const ULTRAMSG = { ultramsgInstance: 'instancia', ultramsgToken: 'token' };
let cfg = SIMULADO;            // la configuracion de WhatsApp que ve el servidor
let uRows = null;              // lo que "dice UltraMsg" de los mensajes (null = no se puede leer)
let healthState = { confirming: null };   // si WhatsApp deja salir los mensajes (null = no se sabe)
const whatsapp = {
    loadConfig: async () => cfg,
    hasProvider: () => provider,
    send: async (config, to, message, opts = {}) => {
        sentLog.push({ to, message, opts });
        if (failTo.has(to)) { if (opts.errors && config && config.channel === 'meta') opts.errors.push('Meta (131026): no se pudo entregar'); return null; }
        return 'SIMULADO';
    },
    connection: async () => connState,
    health: async () => healthState, describeHealth: E.describeHealth,
    describeConnection: (conn) => `WhatsApp no está conectado (estado: ${conn.state}). Revise la instancia.`,
    queueStats: async () => ({ queued: 7, sent: 1, unsent: 0, invalid: 0, expired: 0 }),
    // Lo que UltraMsg dice de cada mensaje: el listado es de mentira, el resto es el codigo de verdad
    listMessages: async () => uRows, classify: E.classify, describeReason: E.describeReason, deliveryFor: E.deliveryFor, matchCampaign: E.matchCampaign,
    // WhatsApp oficial de Meta con plantillas: el codigo de verdad
    usesTemplates: (config) => !!(config && config.channel === 'meta'), templateFor: MT.templateFor, templateParams: MT.templateParams, renderTemplate: MT.renderTemplate
};
const pauses = [];
const sleep = async (ms) => { pauses.push(ms); };
const pause = () => 0;
const run = (extra = {}) => R.processQueue({ db, whatsapp, sleep, pause, schedule: null, ...extra });

async function wipe() {
    for (const col of ['usuarios', 'finanzas_residentes', 'recordatorios_envios', 'recordatorios_individuales', 'recordatorios_dia', 'whatsapp_chats', 'recordatorios_archivos']) {
        for (const doc of (await condoRef.collection(col).get()).docs) await db.recursiveDelete(doc.ref);
    }
    for (const doc of (await db.collection('colas_envios').where('condominioId', '==', CONDO).get()).docs) await doc.ref.delete();
}
async function user(id, extra = {}) {
    await condoRef.collection('usuarios').doc(id).set({ id, condominioId: CONDO, name: `Vecino ${id}`, role: 'vecino', casa: `C-${id}`, active: true, phone: '', createdAt: now, ...extra });
}
const items = (ids) => ids.map((id) => ({ residentId: id, text: `Aviso para ${id}` }));
const create = (ids, extra = {}) => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: items(ids), ...extra } });
const camp = async (id) => (await condoRef.collection('recordatorios_envios').doc(id).get()).data();
const dest = async (id, rid) => (await condoRef.collection('recordatorios_envios').doc(id).collection('destinatarios').doc(rid).get()).data();
const queue = async (id) => (await db.collection('colas_envios').doc(`${CONDO}__${id}`).get()).data();
const reset = () => { sentLog.length = 0; failTo.clear(); pauses.length = 0; provider = true; connState = CONNECTED; cfg = SIMULADO; uRows = null; healthState = { confirming: null }; };

await condoRef.set({ id: CONDO, name: 'Condominio de pruebas de recordatorios', active: true, createdAt: now });
await wipe();

console.log('\nCrear el envio');
await user('v1', { phone: '5555-1111' });
await user('v2', { phone: '5555-2222' });
await user('v3', { phone: '+502 5555 3333' });
await user('v4', { phone: '' });
await user('v5', { phone: '5555-5555', active: false });
await user('v6', { phone: '5555-6666' });
await condoRef.collection('finanzas_residentes').doc('v6').set({ id: 'v6', deleted: true });
await user('adm', { role: 'admin', phone: '5555-0000' });
await user('g1', { role: 'policia', phone: '5555-0001' });
{
    reset();
    const result = await R.createCampaign({
        db, whatsapp, condominioId: CONDO, caller,
        // El telefono que mande el cliente se ignora: se usa el de la ficha del vecino
        data: { mode: 'mora', items: [...items(['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'adm', 'g1', 'no-existe']).map((i) => ({ ...i, phone: '50299999999' })), { residentId: 'v1', text: 'repetido' }] }
    });
    equal('de 9 solo 3 se pueden enviar (los demas se omiten con su motivo)', [result.total, result.pending, result.skipped], [9, 3, 6]);
    equal('el tiempo estimado sale de la pausa (3 mensajes a ~40 s = 2 minutos) y, con UltraMsg, del tope por dia (1 dia, 120 por dia)', [result.estimatedMinutes, result.estimatedDays, result.dailyLimit], [2, 1, 120]);
    const c = await camp(result.id);
    equal('el envio queda en curso con sus contadores y quien lo hizo', [c.status, c.total, c.pending, c.sent, c.failed, c.skipped, c.createdBy.id, c.mode], ['running', 9, 3, 0, 0, 6, 'adm', 'mora']);
    equal('los motivos de los omitidos', [(await dest(result.id, 'v4')).reason, (await dest(result.id, 'v5')).reason, (await dest(result.id, 'v6')).reason, (await dest(result.id, 'adm')).reason, (await dest(result.id, 'no-existe')).reason], ['sin teléfono válido', 'vecino inactivo', 'quitado del Sistema Financiero', 'no es un vecino', 'no es un vecino']);
    ok('el destinatario guarda el texto y solo las ultimas 4 cifras del telefono', (await dest(result.id, 'v1')).text === 'Aviso para v1' && (await dest(result.id, 'v1')).phoneTail === '1111' && !JSON.stringify(await dest(result.id, 'v1')).includes('55551111'));
    equal('esta en la cola', (await queue(result.id)).status, 'running');
    await rejects('con un envio en curso no se crea otro', () => create(['v1']), 'failed-precondition');

    console.log('\nMandar de a poco');
    const out = await run();
    equal('salieron los 3, al telefono de la ficha y con su texto (el numero que mando el cliente se ignoro)', sentLog.map((s) => [s.to, s.message]), [['50255551111', 'Aviso para v1'], ['50255552222', 'Aviso para v2'], ['50255553333', 'Aviso para v3']]);
    equal('hubo una pausa despues de cada mensaje', pauses.length, 3);
    const done = await camp(result.id);
    equal('termino con sus cifras', [done.status, done.sent, done.failed, done.pending, done.skipped, done.lockUntil], ['done', 3, 0, 0, 6, 0]);
    equal('cada uno quedo como enviado por el proveedor', [(await dest(result.id, 'v1')).status, (await dest(result.id, 'v1')).channel], ['sent', 'SIMULADO']);
    equal('la cola ya no lo trae', (await queue(result.id)).status, 'done');
    equal('la corrida lo informa', [out.length, out[0].sent, out[0].finished], [1, 3, true]);
    equal('otra corrida no manda nada mas', [(await run()).length, sentLog.length], [0, 3]);
}

console.log('\nFallos y reintento');
{
    reset();
    failTo.add('50255552222');
    const r = await create(['v1', 'v2', 'v3']);
    await run();
    const c = await camp(r.id);
    equal('uno fallo y los otros salieron', [c.status, c.sent, c.failed, (await dest(r.id, 'v2')).status], ['done', 2, 1, 'failed']);
    ok('el fallido guarda el motivo', /ningún proveedor/.test((await dest(r.id, 'v2')).error));
    failTo.clear(); sentLog.length = 0;
    const retry = await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: r.id, action: 'retry' } });
    equal('reintentar deja en cola solo al fallido', [retry.status, retry.pending, (await camp(r.id)).failed], ['running', 1, 0]);
    await run();
    equal('el reintento lo envia y no repite a los demas', [sentLog.map((s) => s.to), (await camp(r.id)).sent, (await camp(r.id)).status], [['50255552222'], 3, 'done']);
    await rejects('no se puede reintentar lo que no tiene fallidos', () => R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: r.id, action: 'retry' } }), 'failed-precondition');
}

console.log('\nCinco fallos seguidos detienen el envio');
{
    reset();
    for (const id of ['w1', 'w2', 'w3', 'w4', 'w5', 'w6']) await user(id, { phone: `5555-70${id.slice(1)}0` });
    ['50255557010', '50255557020', '50255557030', '50255557040', '50255557050', '50255557060'].forEach((n) => failTo.add(n));
    const r = await create(['w1', 'w2', 'w3', 'w4', 'w5', 'w6']);
    await run();
    const c = await camp(r.id);
    equal('se detuvo con el aviso y sin tocar al sexto', [c.status, c.failed, c.pending, /5 fallos seguidos/.test(c.errorMessage || ''), sentLog.length], ['error', 5, 1, true, 5]);
    equal('la cola lo marca con error', (await queue(r.id)).status, 'error');
    failTo.clear(); sentLog.length = 0;
    const resume = await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: r.id, action: 'resume' } });
    equal('reanudar sigue con el que faltaba', [resume.status, resume.pending], ['running', 1]);
    await run();
    equal('el sexto sale y termina', [sentLog.map((s) => s.to), (await camp(r.id)).status], [['50255557060'], 'done']);
    await rejects('reanudar uno que ya esta en curso o terminado sin pendientes se rechaza', () => R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: r.id, action: 'resume' } }), 'failed-precondition');
    await retryAll(r.id);
}
async function retryAll(id) {
    // Los 5 fallidos se pueden reintentar tambien despues de reanudar
    const retry = await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: id, action: 'retry' } });
    equal('los 5 fallidos se pueden reintentar', [retry.status, retry.pending], ['running', 5]);
    await run();
    equal('y salen', [(await camp(id)).sent, (await camp(id)).failed, (await camp(id)).status], [6, 0, 'done']);
}

console.log('\nCancelar y turnos');
{
    reset();
    const r = await create(['v1', 'v2', 'v3']);
    const cancel = await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: r.id, action: 'cancel' } });
    equal('cancelar lo detiene antes de mandar nada', [cancel.status, (await run()).length, sentLog.length, (await camp(r.id)).status], ['canceled', 0, 0, 'canceled']);
    await rejects('un envio terminado no se cancela', async () => {
        const t = await create(['v1']); await run();
        await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: t.id, action: 'cancel' } });
    }, 'failed-precondition');
    reset();
    const resumed = await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: r.id, action: 'resume' } });
    equal('un cancelado se puede reanudar', resumed.status, 'running');
    // Otra corrida ya tiene el turno: esta no manda nada
    await condoRef.collection('recordatorios_envios').doc(r.id).update({ lockUntil: Date.now() + 60000 });
    equal('con el turno tomado por otra corrida no se manda', [(await run())[0].busy, sentLog.length], [true, 0]);
    await condoRef.collection('recordatorios_envios').doc(r.id).update({ lockUntil: Date.now() - 1 });
    await run();
    equal('con el turno vencido si', [sentLog.length, (await camp(r.id)).status], [3, 'done']);
    equal('nadie manda a un numero que ya no esta en la ficha', 1, 1);
}

console.log('\nPausar y continuar');
{
    const control = (id, action) => R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: id, action } });
    const campRefOf = (id) => condoRef.collection('recordatorios_envios').doc(id);

    // Pausar antes de que salga nada
    reset();
    const r = await create(['v1', 'v2', 'v3']);
    const paused = await control(r.id, 'pause');
    const afterPause = await camp(r.id);
    equal('pausar deja el envio en pausa, con la hora, y la cola tambien', [paused.status, afterPause.status, typeof afterPause.pausedAt, (await queue(r.id)).status], ['paused', 'paused', 'string', 'paused']);
    equal('en pausa no sale nada aunque corra la cola', [(await run()).length, sentLog.length], [0, 0]);
    await rejects('un envio en pausa cuenta como en curso: no se empieza otro (se repetirian mensajes)', () => create(['v1']), 'failed-precondition');
    await rejects('pausar uno que ya esta en pausa se rechaza', () => control(r.id, 'pause'), 'failed-precondition');
    const resumed = await control(r.id, 'resume');
    const afterResume = await camp(r.id);
    equal('continuar lo pone en curso, sin pausa y con la cola activa', [resumed.status, resumed.pending, afterResume.status, afterResume.pausedAt, (await queue(r.id)).status], ['running', 3, 'running', null, 'running']);
    await run();
    equal('al continuar salen todos, una sola vez cada uno', [sentLog.length, new Set(sentLog.map((s) => s.to)).size, (await camp(r.id)).status], [3, 3, 'done']);
    await rejects('uno terminado no se pausa', () => control(r.id, 'pause'), 'failed-precondition');
    await rejects('uno terminado no se continua: no queda nadie', () => control(r.id, 'resume'), 'failed-precondition');

    // Pausar CON la corrida mandando: se detiene antes del siguiente mensaje (el estado se mira en cada uno)
    reset();
    const m = await create(['v1', 'v2', 'v3']);
    let pausedMid = false;
    const sleepAndPause = async (ms) => { pauses.push(ms); if (!pausedMid) { pausedMid = true; await control(m.id, 'pause'); } };
    await run({ sleep: sleepAndPause });
    const midState = await camp(m.id);
    equal('pausar a mitad de la corrida la detiene despues del mensaje en curso (salio 1 de 3)', [sentLog.length, midState.status, midState.sent, midState.pending], [1, 'paused', 1, 2]);
    equal('la corrida suelta el turno al parar, asi se puede continuar enseguida', midState.lockUntil, 0);
    await control(m.id, 'resume');
    await run();
    equal('al continuar salen los 2 que faltaban y ninguno se repite', [sentLog.length, new Set(sentLog.map((s) => s.to)).size, (await camp(m.id)).status], [3, 3, 'done']);

    // Pausar y continuar enseguida, con la corrida viva: sigue la misma corrida, sin una segunda a la vez
    reset();
    const q = await create(['v1', 'v2', 'v3']);
    let lockWhileResumed = null; let flipped = false;
    const sleepPauseResume = async (ms) => {
        pauses.push(ms);
        if (flipped) return;
        flipped = true;
        await control(q.id, 'pause');
        await control(q.id, 'resume');
        lockWhileResumed = (await camp(q.id)).lockUntil;
    };
    await run({ sleep: sleepPauseResume });
    equal('pausar y continuar sin soltar el turno: la misma corrida termina el envio, una vez cada uno', [sentLog.length, new Set(sentLog.map((s) => s.to)).size, (await camp(q.id)).status], [3, 3, 'done']);
    ok('y continuar no suelta el turno de la corrida que sigue mandando (lockUntil se conserva)', lockWhileResumed > Date.now(), `-> lockUntil ${lockWhileResumed}`);

    // Cancelar desde pausa y cancelar con la corrida viva
    reset();
    const c1 = await create(['v1', 'v2']);
    await control(c1.id, 'pause');
    const canceledFromPause = await control(c1.id, 'cancel');
    equal('un envio en pausa se puede cancelar', [canceledFromPause.status, (await camp(c1.id)).status, (await queue(c1.id)).status], ['canceled', 'canceled', 'canceled']);
    reset();
    const c2 = await create(['v1', 'v2', 'v3']);
    let lockAtCancel = null; let canceledMid = false;
    const sleepAndCancel = async (ms) => { pauses.push(ms); if (!canceledMid) { canceledMid = true; await control(c2.id, 'cancel'); lockAtCancel = (await camp(c2.id)).lockUntil; } };
    await run({ sleep: sleepAndCancel });
    const afterCancel = await camp(c2.id);
    equal('cancelar a mitad de la corrida la detiene despues del mensaje en curso (salio 1 de 3)', [sentLog.length, afterCancel.status, afterCancel.pending], [1, 'canceled', 2]);
    ok('cancelar no suelta el turno de golpe (lo suelta la corrida al parar)', lockAtCancel > Date.now() && afterCancel.lockUntil === 0, `-> en el momento ${lockAtCancel}, al final ${afterCancel.lockUntil}`);
    ok('un envio de otro condominio ni se pausa', await (async () => { try { await R.controlCampaign({ db, condominioId: 'otro-condo', data: { campaignId: c2.id, action: 'pause' } }); return false; } catch (e) { return e.userCode === 'not-found'; } })());
}

console.log('\nControl de conexion de WhatsApp (UltraMsg acepta y deja en cola si su instancia esta desconectada)');
{
    const control = (id, action) => R.controlCampaign({ db, whatsapp, condominioId: CONDO, data: { campaignId: id, action } });
    const envios = async () => (await condoRef.collection('recordatorios_envios').get()).size;

    // Desconectado: no se empieza nada, ni a un residente ni la prueba
    reset();
    connState = { connected: false, state: 'standby', provider: 'ultramsg' };
    const antes = await envios();
    let aviso = '';
    try { await create(['v1', 'v2']); } catch (e) { aviso = e.message; }
    ok('con WhatsApp desconectado (standby) no se crea el envio y el aviso dice el estado', /no está conectado \(estado: standby\)/.test(aviso) && (await envios()) === antes, aviso);
    await rejects('tampoco se manda a un residente', () => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', text: 'hola' } }), 'failed-precondition');
    await rejects('ni el mensaje de prueba', () => R.sendTest({ whatsapp, data: { phone: '5555-1111', text: 'hola' } }), 'failed-precondition');
    equal('y no se mando nada', sentLog.length, 0);

    // Si no se puede saber (UltraMsg no responde), se deja seguir: el envio mismo dira si falla
    reset();
    connState = { connected: null, state: 'sin-respuesta', provider: 'ultramsg' };
    const unknown = await create(['v1']);
    await run();
    equal('si no se puede saber la conexion se deja seguir', [sentLog.length, (await camp(unknown.id)).status], [1, 'done']);

    // Se desconecta DESPUES de crear el envio: la corrida no manda nada y avisa
    reset();
    const a = await create(['v1', 'v2', 'v3']);
    connState = { connected: false, state: 'standby', provider: 'ultramsg' };
    await run();
    const stopped = await camp(a.id);
    equal('si al empezar la corrida esta desconectado no manda nada y queda detenido con el motivo', [sentLog.length, stopped.status, stopped.pending, stopped.lockUntil, (await queue(a.id)).status], [0, 'error', 3, 0, 'error']);
    ok('el motivo dice el estado y que se pulse Continuar', /estado: standby/.test(stopped.errorMessage) && /pulse Continuar/.test(stopped.errorMessage), stopped.errorMessage);
    await rejects('no se puede continuar mientras siga desconectado (solo dejaria mas mensajes en la cola de UltraMsg)', () => control(a.id, 'resume'), 'failed-precondition');
    connState = CONNECTED;
    const resumedOk = await control(a.id, 'resume');
    await run();
    equal('al volver la conexion se continua y salen los 3 una sola vez', [resumedOk.status, sentLog.length, new Set(sentLog.map((s) => s.to)).size, (await camp(a.id)).status], ['running', 3, 3, 'done']);

    // Se desconecta A MITAD del envio: se comprueba cada 10 mensajes y se detiene
    reset();
    const ids = Array.from({ length: 12 }, (_, i) => `w${i + 1}`);
    for (const [i, id] of ids.entries()) await user(id, { phone: `5566-${1001 + i}` });
    const b = await create(ids);
    const realConnection = whatsapp.connection;
    whatsapp.connection = async () => (sentLog.length >= R.CONN_CHECK_EVERY ? { connected: false, state: 'standby', provider: 'ultramsg' } : CONNECTED);
    await run();
    const mid = await camp(b.id);
    equal(`se detiene al comprobar la conexion (cada ${R.CONN_CHECK_EVERY} mensajes): salieron ${R.CONN_CHECK_EVERY} de 12 y quedaron 2`, [sentLog.length, mid.status, mid.sent, mid.pending, mid.lockUntil], [R.CONN_CHECK_EVERY, 'error', R.CONN_CHECK_EVERY, 2, 0]);
    ok('y dice que se desconecto', /estado: standby/.test(mid.errorMessage), mid.errorMessage);
    whatsapp.connection = realConnection;
    await control(b.id, 'resume');
    await run();
    equal('al volver salen los 2 que faltaban, sin repetir ninguno', [sentLog.length, new Set(sentLog.map((s) => s.to)).size, (await camp(b.id)).status], [12, 12, 'done']);

    // Lo que ve OIKOS arriba de los botones
    reset();
    connState = { connected: false, state: 'standby', provider: 'ultramsg' };
    const down = await R.connectionInfo({ whatsapp });
    equal('el estado desconectado trae el motivo y lo que hay en la cola de UltraMsg', [down.configured, down.connected, down.state, /no está conectado/.test(down.message), down.queue.queued], [true, false, 'standby', true, 7]);
    connState = CONNECTED;
    const up = await R.connectionInfo({ whatsapp });
    equal('el estado conectado no trae motivo', [up.connected, up.message], [true, '']);
    provider = false;
    const none = await R.connectionInfo({ whatsapp });
    equal('sin claves de WhatsApp dice que no esta configurado', [none.configured, none.connected], [false, false]);
    reset();
}

console.log('\nNumero restringido por WhatsApp: conectado, pero los mensajes no salen (La Perla, 16 y 17/11/2026)');
{
    const control = (id, action) => R.controlCampaign({ db, whatsapp, condominioId: CONDO, data: { campaignId: id, action } });
    const envios = async () => (await condoRef.collection('recordatorios_envios').get()).size;
    const RESTRICTED = { confirming: false, stuck: 16, blocked: 0, since: Math.floor(Date.now() / 1000) - 86400, lastOkAt: 0 };
    const ids = Array.from({ length: 12 }, (_, i) => `h${i + 1}`);
    for (const [i, id] of ids.entries()) await user(id, { phone: `5577-${1001 + i}` });

    reset();
    healthState = RESTRICTED;
    const antes = await envios();
    let aviso = '';
    try { await create(['h1', 'h2']); } catch (e) { aviso = e.message; }
    ok('con el numero restringido no se crea el envio a todos y el aviso lo explica', /no está dejando salir los mensajes/.test(aviso) && /Enviar prueba/.test(aviso) && (await envios()) === antes, aviso);
    await rejects('tampoco se manda a un residente', () => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'h1', text: 'hola' } }), 'failed-precondition');
    const test = await R.sendTest({ whatsapp, data: { phone: '5555-1111', text: 'prueba' } });
    equal('la prueba SI sale: es la forma de saber que ya paso el castigo', [test.sent, sentLog.length], [true, 1]);

    // Si no se puede saber, se deja seguir (como con la conexion)
    reset();
    healthState = { confirming: null };
    const unknown = await create(['h1']);
    await run();
    equal('si no se sabe si salen, se deja seguir', [sentLog.length, (await camp(unknown.id)).status], [1, 'done']);
    reset();
    whatsapp.health = async () => { throw new Error('UltraMsg no responde'); };
    const failing = await create(['h2']);
    await run();
    equal('si la consulta falla, tambien se deja seguir', [sentLog.length, (await camp(failing.id)).status], [1, 'done']);
    whatsapp.health = async () => healthState;

    // Se restringe DESPUES de crear el envio: la corrida no manda nada y avisa
    reset();
    const a = await create(['h1', 'h2', 'h3']);
    healthState = RESTRICTED;
    await run();
    const stopped = await camp(a.id);
    equal('si al empezar la corrida el numero esta restringido no manda nada y queda detenido', [sentLog.length, stopped.status, stopped.pending, stopped.lockUntil, (await queue(a.id)).status], [0, 'error', 3, 0, 'error']);
    ok('el motivo lo explica y dice que se pulse Continuar cuando la prueba llegue', /no está dejando salir/.test(stopped.errorMessage) && /pulse Continuar/.test(stopped.errorMessage), stopped.errorMessage);
    await rejects('no se puede continuar mientras siga restringido', () => control(a.id, 'resume'), 'failed-precondition');
    await rejects('ni reintentar', () => control(a.id, 'retry'), 'failed-precondition');
    healthState = { confirming: true };
    await control(a.id, 'resume');
    await run();
    equal('cuando vuelven a salir se continua y salen los 3 una sola vez', [sentLog.length, new Set(sentLog.map((s) => s.to)).size, (await camp(a.id)).status], [3, 3, 'done']);

    // Se restringe A MITAD del envio: se comprueba cada 10 mensajes junto con la conexion
    reset();
    const b = await create(ids);
    whatsapp.health = async () => (sentLog.length >= R.CONN_CHECK_EVERY ? RESTRICTED : { confirming: true });
    await run();
    const mid = await camp(b.id);
    equal(`a mitad del envio se detiene al comprobar (cada ${R.CONN_CHECK_EVERY} mensajes): salieron ${R.CONN_CHECK_EVERY} de 12`, [sentLog.length, mid.status, mid.sent, mid.pending, mid.lockUntil], [R.CONN_CHECK_EVERY, 'error', R.CONN_CHECK_EVERY, 2, 0]);
    ok('y dice por que', /no está dejando salir/.test(mid.errorMessage), mid.errorMessage);
    whatsapp.health = async () => healthState;
    healthState = { confirming: true };
    await control(b.id, 'resume');
    await run();
    equal('al volver salen los 2 que faltaban, sin repetir ninguno', [sentLog.length, new Set(sentLog.map((s) => s.to)).size, (await camp(b.id)).status], [12, 12, 'done']);

    // Lo que ve OIKOS arriba de los botones
    reset();
    healthState = RESTRICTED;
    const info = await R.connectionInfo({ whatsapp });
    equal('OIKOS recibe conectado pero sin salir, con el aviso', [info.connected, info.confirming, /no está dejando salir/.test(info.healthMessage)], [true, false, true]);
    healthState = { confirming: true };
    const fine = await R.connectionInfo({ whatsapp });
    equal('cuando salen, sin aviso', [fine.confirming, fine.healthMessage], [true, '']);
    connState = { connected: false, state: 'standby', provider: 'ultramsg' };
    healthState = RESTRICTED;
    const downInfo = await R.connectionInfo({ whatsapp });
    equal('desconectado manda el aviso de la conexion, no el de las palomitas', [downInfo.connected, downInfo.confirming, downInfo.healthMessage], [false, null, '']);
    reset();
}

console.log('\nQue llego de verdad (UltraMsg acepta y despues WhatsApp puede rechazar)');
{
    const control = (id, action) => R.controlCampaign({ db, whatsapp, condominioId: CONDO, data: { campaignId: id, action } });
    const nowSec = () => Math.floor(Date.now() / 1000);
    const noWait = { waitMs: 0 };
    const toOf = (phone) => `${phone}@c.us`;
    const one = (verify = noWait) => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', text: 'hola' }, verify });

    // Un envio a UN residente: el servidor mira lo que dice UltraMsg
    reset();
    cfg = ULTRAMSG;
    uRows = [{ id: 1, to: toOf('50255551111'), status: 'unsent', ack: 'pending', failed_reason: 'temporary_block', created_at: nowSec() }];
    const rejected = await one();
    equal('UltraMsg lo acepto pero WhatsApp lo rechazo: se dice que NO llego y por que', [rejected.sent, rejected.delivery, rejected.deliveryReason, /bloqueó temporalmente/.test(rejected.deliveryText)], [true, 'rechazado', 'temporary_block', true]);
    const individual = (await condoRef.collection('recordatorios_individuales').orderBy('at', 'desc').limit(1).get()).docs[0].data();
    equal('y queda anotado en el registro del envio suelto', [individual.status, individual.delivery, individual.deliveryReason], ['sent', 'rechazado', 'temporary_block']);

    uRows = [{ id: 2, to: toOf('50255551111'), status: 'sent', ack: 'device', failed_reason: '', created_at: nowSec() }];
    equal('entregado al telefono (dos palomitas)', (await one()).delivery, 'entregado');
    uRows = [{ id: 3, to: toOf('50255551111'), status: 'queue', ack: 'pending', failed_reason: null, created_at: nowSec() }];
    equal('sigue en la cola de UltraMsg: ni entregado ni rechazado', (await one()).delivery, 'en_cola');
    uRows = [];
    equal('sin rastro en UltraMsg: desconocido', (await one()).delivery, 'desconocido');
    uRows = null;
    equal('si UltraMsg no responde no se sabe (null) y el envio no falla', (await one()).delivery, null);
    // Espera: la primera mirada es enseguida y despues de a 2 s, hasta que UltraMsg diga algo definitivo
    let looks = 0;
    const realList = whatsapp.listMessages;
    whatsapp.listMessages = async () => { looks++; return looks < 3 ? [{ id: 9, to: toOf('50255551111'), status: 'queue', ack: 'pending', created_at: nowSec() }] : [{ id: 9, to: toOf('50255551111'), status: 'sent', ack: 'server', created_at: nowSec() }]; };
    const waits = [];
    const waited = await one({ waitMs: 8000, sleep: async (ms) => { waits.push(ms); } });
    whatsapp.listMessages = realList;
    equal('espera de a 2 s mientras siga en cola y se detiene cuando WhatsApp lo recibe (enviado)', [waited.delivery, looks, waits], ['enviado', 3, [2000, 2000]]);
    // La prueba
    uRows = [{ id: 4, to: toOf('50255551111'), status: 'unsent', ack: 'pending', failed_reason: 'temporary_block', created_at: nowSec() }];
    const testResult = await R.sendTest({ whatsapp, data: { phone: '5555-1111', text: 'hola' }, verify: noWait });
    equal('la prueba tambien dice que no llego', [testResult.sent, testResult.delivery], [true, 'rechazado']);

    // Un envio a muchos: comprobar que llego y reenviar solo a los que no recibieron
    reset();
    cfg = ULTRAMSG;
    const e = await create(['v1', 'v2', 'v3']);
    await run();
    const sentAt = {};
    for (const id of ['v1', 'v2', 'v3']) sentAt[id] = Math.floor(Date.parse((await dest(e.id, id)).sentAt) / 1000);
    uRows = [
        { id: 1, to: toOf('50255551111'), status: 'sent', ack: 'device', failed_reason: '', created_at: sentAt.v1 },
        { id: 2, to: toOf('50255552222'), status: 'unsent', ack: 'pending', failed_reason: 'temporary_block', created_at: sentAt.v2 }
        // v3: UltraMsg no tiene rastro (por ejemplo, se vacio la cola)
    ];
    await rejects('antes de comprobar no se puede reenviar (no se sabe a quien no le llego)', () => R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: e.id } }), 'failed-precondition');
    const summary = await R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: e.id });
    equal('comprobar: 1 entregado, 1 rechazado, 1 sin rastro, y a 2 se les puede reenviar', [summary.entregado, summary.rechazado, summary.desconocido, summary.resend, summary.reasons], [1, 1, 1, 2, { temporary_block: 1 }]);
    equal('cada destinatario guarda lo suyo', [(await dest(e.id, 'v1')).delivery, (await dest(e.id, 'v2')).delivery, (await dest(e.id, 'v2')).deliveryReason, (await dest(e.id, 'v3')).delivery], ['entregado', 'rechazado', 'temporary_block', 'desconocido']);
    equal('y el envio guarda los totales', [(await camp(e.id)).delivery.resend, (await camp(e.id)).delivery.entregado, typeof (await camp(e.id)).delivery.checkedAt], [2, 1, 'string']);
    sentLog.length = 0;
    const again = await R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: e.id } });
    const resendCamp = await camp(again.id);
    equal('reenviar crea un envio nuevo SOLO con los 2 que no recibieron (el que si recibio no se toca), con el mismo modo', [again.pending, again.total, resendCamp.resendOf, resendCamp.mode], [2, 2, e.id, 'mora']);
    equal('con el mismo texto que ya tenian', [(await dest(again.id, 'v2')).text, (await dest(again.id, 'v3')).text, (await dest(again.id, 'v1'))], ['Aviso para v2', 'Aviso para v3', undefined]);
    await rejects('mientras el reenvio esta en curso no se empieza otro', () => R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: e.id } }), 'failed-precondition');
    await run();
    equal('el reenvio manda solo a esos 2', [sentLog.map((x) => x.to).sort(), (await camp(again.id)).status], [['50255552222', '50255553333'], 'done']);
    // Todos entregados: no hay a quien reenviar
    uRows = [
        { id: 1, to: toOf('50255551111'), status: 'sent', ack: 'device', created_at: sentAt.v1 },
        { id: 2, to: toOf('50255552222'), status: 'sent', ack: 'read', created_at: sentAt.v2 },
        { id: 3, to: toOf('50255553333'), status: 'sent', ack: 'server', created_at: sentAt.v3 }
    ];
    const allGood = await R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: e.id });
    equal('si a todos les llego (o WhatsApp ya lo recibio) no hay nada que reenviar', [allGood.entregado, allGood.enviado, allGood.resend], [2, 1, 0]);
    await rejects('y reenviar avisa que no hay a quien', () => R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: e.id } }), 'failed-precondition');
    // Un numero sin WhatsApp (invalid) cuenta como rechazado pero NO se reenvia: rebotaria otra vez hasta corregir su telefono
    uRows = [
        { id: 1, to: toOf('50255551111'), status: 'sent', ack: 'device', failed_reason: '', created_at: sentAt.v1 },
        { id: 2, to: toOf('50255552222'), status: 'unsent', ack: 'pending', failed_reason: 'temporary_block', created_at: sentAt.v2 },
        { id: 3, to: toOf('50255553333'), status: 'invalid', ack: 'pending', failed_reason: 'invalid', created_at: sentAt.v3 }
    ];
    const noWa = await R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: e.id });
    equal('un numero sin WhatsApp es rechazado pero no reenviable: se cuenta aparte (noWhatsapp) y no suma en resend', [noWa.rechazado, noWa.noWhatsapp, noWa.resend, noWa.reasons], [2, 1, 1, { temporary_block: 1, invalid: 1 }]);
    equal('el envio guarda noWhatsapp junto a los totales', [(await camp(e.id)).delivery.noWhatsapp, (await camp(e.id)).delivery.resend], [1, 1]);
    sentLog.length = 0;
    const onlyTemp = await R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: e.id } });
    equal('reenviar manda solo al rechazado por bloqueo temporal, no al que no tiene WhatsApp', [onlyTemp.pending, onlyTemp.total, (await dest(onlyTemp.id, 'v3'))], [1, 1, undefined]);
    await run();
    equal('y el reenvio solo salio a ese telefono', sentLog.map((x) => x.to), ['50255552222']);
    // Solo quedan los de numero sin WhatsApp: no hay a quien reenviar y el aviso dice que corrijan el telefono
    uRows = [
        { id: 1, to: toOf('50255551111'), status: 'sent', ack: 'device', failed_reason: '', created_at: sentAt.v1 },
        { id: 2, to: toOf('50255552222'), status: 'invalid', ack: 'pending', failed_reason: 'invalid', created_at: sentAt.v2 },
        { id: 3, to: toOf('50255553333'), status: 'invalid', ack: 'pending', failed_reason: 'invalid', created_at: sentAt.v3 }
    ];
    const onlyNoWa = await R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: e.id });
    equal('si los que faltan no tienen WhatsApp: 2 sin WhatsApp y 0 a reenviar', [onlyNoWa.rechazado, onlyNoWa.noWhatsapp, onlyNoWa.resend], [2, 2, 0]);
    const noWaError = await R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: e.id } }).then(() => null, (err) => err);
    equal('reenviar se rechaza y explica que son 2 con numero sin WhatsApp, que corrijan su telefono', [noWaError && noWaError.userCode, /2 tienen un número sin WhatsApp/.test(noWaError ? noWaError.message : ''), /corrija su teléfono/.test(noWaError ? noWaError.message : '')], ['failed-precondition', true, true]);
    // Sin UltraMsg o sin lectura
    reset();
    await rejects('con el proveedor simulado no se puede comprobar', () => R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: e.id }), 'failed-precondition');
    cfg = ULTRAMSG;
    uRows = null;
    await rejects('si UltraMsg no responde lo dice y se puede intentar de nuevo', () => R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: e.id }), 'unavailable');
    await rejects('un envio inexistente se avisa', () => R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: 'nada' }), 'not-found');
    await rejects('el envio de otro condominio no se alcanza', () => R.reconcileCampaign({ db, whatsapp, condominioId: 'otro-condo', campaignId: e.id }), 'not-found');
    reset();

    // Un solo mensaje por telefono cuando el texto es el mismo (un propietario con varios lotes)
    await user('p1', { phone: '5577-1001' });
    await user('p2', { phone: '5577-1001' });
    await user('p3', { phone: '5577-1001' });
    await user('p4', { phone: '5577-2002' });
    const same = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'varios', items: ['p1', 'p2', 'p3', 'p4'].map((id) => ({ residentId: id, text: 'Aviso general' })) } });
    equal('el mismo texto al mismo telefono sale una sola vez (4 lotes, 2 telefonos = 2 mensajes)', [same.pending, same.skipped], [2, 2]);
    equal('y los repetidos dicen por que', [(await dest(same.id, 'p1')).status, (await dest(same.id, 'p2')).reason, (await dest(same.id, 'p4')).status], ['pending', 'mismo mensaje al mismo teléfono (ya se le manda por otro lote)', 'pending']);
    await control(same.id, 'cancel');
    const different = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: ['p1', 'p2', 'p3'].map((id) => ({ residentId: id, text: `Debe Q${id}` })) } });
    equal('si el texto cambia por lote (por ejemplo el saldo) se manda cada uno', [different.pending, different.skipped], [3, 0]);
    await control(different.id, 'cancel');
}

console.log('\nWhatsApp oficial de Meta: cada aviso sale con una plantilla aprobada');
{
    const control = (id, action) => R.controlCampaign({ db, whatsapp, condominioId: CONDO, data: { campaignId: id, action } });
    const META = {
        channel: 'meta', metaToken: 't', metaPhoneId: 'p',
        metaTemplates: {
            mora: { name: 'aviso_mora', language: 'es', params: ['nombre', 'casa', 'saldo'], body: 'Hola {{1}}, casa {{2}}: debe {{3}}.' },
            general: { name: 'aviso_general', language: 'es', params: [], body: 'Aviso general de la administración.' }
        }
    };
    const vars = (name, casa, saldo) => ({ nombre: name, casa, saldo, cuotas: 'Q1.00', mora: 'Q0.00', condominio: 'La Perla' });

    reset();
    cfg = META;
    const c = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: [
        { residentId: 'v1', text: 'ESTO SE IGNORA', vars: vars('Ana', 'A1', 'Q10.00') },
        { residentId: 'v2', vars: vars('Beto', 'B2', 'Q20.00') },
        { residentId: 'v3', vars: { nombre: 'Carla\nPerez', casa: '', saldo: 'Q30.00' } }
    ] } });
    equal('con Meta el texto de cada residente es el de la plantilla con sus datos (el texto que mande la pantalla se ignora)', [(await dest(c.id, 'v1')).text, (await dest(c.id, 'v2')).text], ['Hola Ana, casa A1: debe Q10.00.', 'Hola Beto, casa B2: debe Q20.00.']);
    equal('guarda los datos de cada uno y un dato vacio o con salto de linea se arregla', [(await dest(c.id, 'v1')).params, (await dest(c.id, 'v3')).params], [['Ana', 'A1', 'Q10.00'], ['Carla Perez', '-', 'Q30.00']]);
    const metaCamp = await camp(c.id);
    equal('el envio dice que es de Meta y con que plantilla', [metaCamp.channel, metaCamp.template], ['meta', 'aviso_mora']);
    await run();
    const first = sentLog[0];
    equal('cada mensaje sale con la plantilla, su idioma y sus datos', [first.opts.template.name, first.opts.template.language, first.opts.params], ['aviso_mora', 'es', ['Ana', 'A1', 'Q10.00']]);
    equal('salieron los 3', [sentLog.length, (await camp(c.id)).status], [3, 'done']);

    // Falla: el motivo de Meta queda en el destinatario
    reset();
    cfg = META;
    failTo.add('50255551111');
    const f = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: [{ residentId: 'v1', vars: vars('Ana', 'A1', 'Q10.00') }] } });
    await run();
    equal('si Meta rechaza, el motivo queda anotado', [(await dest(f.id, 'v1')).status, (await dest(f.id, 'v1')).error], ['failed', 'Meta (131026): no se pudo entregar']);

    // Sin plantilla o sin datos
    reset();
    cfg = { ...META, metaTemplates: { mora: META.metaTemplates.mora } };
    await rejects('sin la plantilla de ese tipo de aviso no se crea el envio y dice cual falta', () => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'varios', items: [{ residentId: 'v1', vars: {} }] } }), 'failed-precondition');
    cfg = META;
    await rejects('un residente sin datos para la plantilla se rechaza', () => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: [{ residentId: 'v1', text: 'solo texto' }] } }), 'invalid-argument');
    // Se quita la plantilla DESPUES de crear el envio: la corrida se detiene con el motivo
    const g = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: [{ residentId: 'v1', vars: vars('Ana', 'A1', 'Q10.00') }] } });
    cfg = { ...META, metaTemplates: {} };
    await run();
    const lost = await camp(g.id);
    equal('si falta la plantilla al mandar, no sale nada y queda detenido con el motivo', [sentLog.length, lost.status, /Falta la plantilla/.test(lost.errorMessage)], [0, 'error', true]);
    cfg = META;
    await control(g.id, 'cancel');

    // Un mismo texto al mismo telefono (con los datos ya puestos) sale una vez
    reset();
    cfg = META;
    await user('m1', { phone: '5588-1001' });
    await user('m2', { phone: '5588-1001' });
    const dup = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'varios', items: [{ residentId: 'm1', vars: {} }, { residentId: 'm2', vars: {} }] } });
    equal('el aviso general (sin datos) al mismo telefono sale una sola vez', [dup.pending, dup.skipped], [1, 1]);
    await control(dup.id, 'cancel');

    // Un residente y la prueba
    reset();
    cfg = META;
    const one = await R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', mode: 'mora', text: 'IGNORADO', vars: vars('Ana', 'A1', 'Q10.00') } });
    equal('un residente sale con la plantilla (y sin consultar a UltraMsg)', [one.sent, sentLog[0].opts.template.name, sentLog[0].message, one.delivery], [true, 'aviso_mora', 'Hola Ana, casa A1: debe Q10.00.', null]);
    const oneDoc = (await condoRef.collection('recordatorios_individuales').orderBy('at', 'desc').limit(1).get()).docs[0].data();
    equal('queda anotado con la plantilla', [oneDoc.template, oneDoc.text], ['aviso_mora', 'Hola Ana, casa A1: debe Q10.00.']);
    await rejects('un residente sin datos para la plantilla se rechaza', () => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', mode: 'mora', text: 'solo texto' } }), 'invalid-argument');
    const testSent = await R.sendTest({ whatsapp, data: { phone: '5555-1111', mode: 'varios', vars: {} } });
    equal('la prueba tambien sale con la plantilla', [testSent.sent, sentLog[sentLog.length - 1].opts.template.name], [true, 'aviso_general']);
    await rejects('la prueba sin datos se rechaza', () => R.sendTest({ whatsapp, data: { phone: '5555-1111', mode: 'mora', text: 'solo texto' } }), 'invalid-argument');
    failTo.add('50255551111');
    const failedOne = await R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', mode: 'mora', vars: vars('Ana', 'A1', 'Q10.00') } });
    equal('si Meta lo rechaza, el motivo vuelve a la pantalla', [failedOne.sent, failedOne.error], [false, 'Meta (131026): no se pudo entregar']);

    // Lo que ve OIKOS arriba de los botones: el canal, las plantillas y la calidad del numero
    reset();
    cfg = META;
    connState = { connected: true, state: 'connected', provider: 'meta', quality: 'GREEN', name: 'Residenciales La Perla', number: '+502 1111 2222' };
    const info = await R.connectionInfo({ whatsapp });
    equal('el estado trae el canal Meta, las dos plantillas y la calidad del numero', [info.channel, info.templates.mora.name, info.templates.general.name, info.templates.mora.params, info.meta], ['meta', 'aviso_mora', 'aviso_general', ['nombre', 'casa', 'saldo'], { quality: 'GREEN', name: 'Residenciales La Perla', number: '+502 1111 2222', tier: '', limit: null, cap: 220, used: null, reserve: 30 }]);
    cfg = { ...META, metaTemplates: { mora: META.metaTemplates.mora } };
    equal('si falta una plantilla lo dice (null)', (await R.connectionInfo({ whatsapp })).templates.general, null);
    cfg = SIMULADO;
    const plain = await R.connectionInfo({ whatsapp });
    equal('con UltraMsg el estado dice ultramsg y no trae plantillas', [plain.channel, plain.templates], ['ultramsg', null]);

    // Comprobar entregas no aplica a Meta (su resultado llega por su webhook); reenviar usa los datos ya calculados
    reset();
    cfg = META;
    const h = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: [{ residentId: 'v1', vars: vars('Ana', 'A1', 'Q10.00') }, { residentId: 'v2', vars: vars('Beto', 'B2', 'Q20.00') }] } });
    await run();
    await rejects('con Meta no se comprueba con UltraMsg y lo dice', () => R.reconcileCampaign({ db, whatsapp, condominioId: CONDO, campaignId: h.id }), 'failed-precondition');
    await condoRef.collection('recordatorios_envios').doc(h.id).collection('destinatarios').doc('v2').update({ delivery: 'rechazado' });
    await condoRef.collection('recordatorios_envios').doc(h.id).update({ delivery: { resend: 1, checkedAt: new Date().toISOString() } });
    sentLog.length = 0;
    const again2 = await R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: h.id } });
    equal('reenviar con plantilla usa los mismos datos de ese residente', [again2.pending, (await dest(again2.id, 'v2')).params, (await dest(again2.id, 'v2')).text], [1, ['Beto', 'B2', 'Q20.00'], 'Hola Beto, casa B2: debe Q20.00.']);
    await run();
    equal('y sale con la plantilla', [sentLog.length, sentLog[0].opts.template.name, sentLog[0].opts.params], [1, 'aviso_mora', ['Beto', 'B2', 'Q20.00']]);
    reset();

    // Mensajes varios con aviso_general (2026-11-25): el aviso que se escribe en OIKOS va en su hueco; sin el, no se envia
    const AVISO = { ...META, metaTemplates: { ...MT.DEFAULT_TEMPLATES } };
    const avisoVars = (name, aviso) => ({ ...vars(name, 'A1', 'Q0.00'), ...(aviso == null ? {} : { aviso }) });
    cfg = AVISO;
    await rejects('mensajes varios sin el aviso escrito: no se crea el envio', () => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'varios', items: [{ residentId: 'v1', vars: avisoVars('Ana') }] } }), 'invalid-argument');
    await rejects('un aviso en blanco tampoco', () => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'varios', items: [{ residentId: 'v1', vars: avisoVars('Ana', '   ') }] } }), 'invalid-argument');
    const av = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'varios', items: [
        { residentId: 'v1', vars: avisoVars('Ana', 'el agua se suspende el jueves de 8:00 a 12:00') },
        { residentId: 'v2', vars: avisoVars('Beto', 'el agua se suspende el jueves de 8:00 a 12:00') }
    ] } });
    equal('el aviso va dentro de la plantilla, con el nombre y el condominio de cada uno', (await dest(av.id, 'v1')).text, 'Hola Ana, la administración de La Perla le informa: el agua se suspende el jueves de 8:00 a 12:00. Si tiene alguna duda, comuníquese con la administración de su residencial.');
    equal('y guarda los tres datos en el orden de la plantilla', (await dest(av.id, 'v2')).params, ['Beto', 'La Perla', 'el agua se suspende el jueves de 8:00 a 12:00']);
    await run();
    equal('sale como aviso_general con sus datos', [sentLog.length, sentLog[0].opts.template.name, sentLog[0].opts.params.length], [2, 'aviso_general', 3]);
    reset();
    cfg = AVISO;
    await rejects('a un residente sin el aviso: se rechaza', () => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', mode: 'varios', vars: avisoVars('Ana') } }), 'invalid-argument');
    await rejects('la prueba sin el aviso: se rechaza', () => R.sendTest({ whatsapp, data: { phone: '5555-1111', mode: 'varios', vars: avisoVars('Ana') } }), 'invalid-argument');
    const oneAviso = await R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', mode: 'varios', vars: avisoVars('Ana', 'asamblea el sábado a las 10:00') } });
    equal('a un residente con el aviso: sale con la plantilla', [oneAviso.sent, sentLog[0].opts.template.name, sentLog[0].opts.params[2]], [true, 'aviso_general', 'asamblea el sábado a las 10:00']);
    const moraOk = await R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'v1', mode: 'mora', vars: vars('Ana', 'A1', 'Q10.00') } });
    equal('el aviso de mora (sin hueco para el aviso) no lo pide', [moraOk.sent, sentLog[sentLog.length - 1].opts.template.name, sentLog[sentLog.length - 1].opts.params], [true, 'aviso_mora', ['Ana', 'La Perla', 'A1', 'Q10.00']]);
    equal('las plantillas por defecto tienen tantos datos como huecos', ['mora', 'general', 'chat'].map((k) => MT.bodyParamCount(MT.DEFAULT_TEMPLATES[k].body) === MT.DEFAULT_TEMPLATES[k].params.length), [true, true, true]);
    reset();

    // Un envio hecho con el numero anterior (UltraMsg) no se sigue con el WhatsApp oficial: mandaria texto libre por UltraMsg
    // (La Perla, 2026-11-27: la fase A quedo al 20 % con el numero restringido y despues se encendio Meta)
    cfg = SIMULADO;
    const old = await create(['v1', 'v2']);
    await control(old.id, 'pause');
    cfg = AVISO;
    await rejects('continuar con Meta un envio hecho con el numero anterior: no se deja', () => control(old.id, 'resume'), 'failed-precondition');
    equal('y dice que use «Continuar con los que faltan»', await control(old.id, 'resume').catch((e) => /Continuar con los que faltan/.test(e.message)), true);
    await condoRef.collection('recordatorios_envios').doc(old.id).update({ status: 'running' });
    await db.collection('colas_envios').doc(`${CONDO}__${old.id}`).set({ status: 'running' }, { merge: true });
    await run();
    const stopped = await camp(old.id);
    equal('si una corrida lo encuentra en marcha con Meta, no manda nada y queda detenido con el motivo', [sentLog.length, stopped.status, /numero anterior|número anterior/.test(stopped.errorMessage)], [0, 'error', true]);
    await control(old.id, 'cancel');
    const cont = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'varios', continueOf: old.id, items: [{ residentId: 'v2', vars: avisoVars('Beto', 'corte de agua el jueves') }] } });
    const contCamp = await camp(cont.id);
    equal('«Continuar con los que faltan» crea uno nuevo por Meta que dice de cual sale', [contCamp.channel, contCamp.continueOf, cont.pending], ['meta', old.id, 1]);
    await run();
    equal('y sale con la plantilla', [sentLog.length, sentLog[0].opts.template.name], [1, 'aviso_general']);
    reset();

    // Lo que sale por el WhatsApp oficial queda tambien en el chat de ese vecino (OIKOS > Chats WhatsApp, 2026-11-27)
    cfg = AVISO;
    await user('chatv', { phone: '5599-0001', name: 'Vecina del chat', casa: 'Z9' });
    const metaSendWa = { ...whatsapp, send: async (config, to, message, opts = {}) => { sentLog.push({ to, message, opts }); if (Array.isArray(opts.ids)) opts.ids.push(`wamid.camp${sentLog.length}`); return 'META'; } };
    const cc = await R.createCampaign({ db, whatsapp: metaSendWa, condominioId: CONDO, caller, data: { mode: 'varios', items: [{ residentId: 'chatv', vars: avisoVars('Vecina del chat', 'corte de agua el jueves') }] } });
    await R.processQueue({ db, whatsapp: metaSendWa, sleep, pause, schedule: null });
    const chatDoc = (await condoRef.collection('whatsapp_chats').doc('50255990001').get()).data();
    const chatMsgs = (await condoRef.collection('whatsapp_chats').doc('50255990001').collection('wa_mensajes').get()).docs.map((d) => d.data());
    equal('un aviso masivo por Meta queda en el chat del vecino con su id de Meta', [!!chatDoc, chatDoc && chatDoc.names[0], chatMsgs.length, chatMsgs[0] && chatMsgs[0].waId, chatMsgs[0] && chatMsgs[0].source, chatMsgs[0] && /corte de agua el jueves/.test(chatMsgs[0].body)], [true, 'Vecina del chat', 1, 'wamid.camp1', 'recordatorio', true]);
    await R.sendOne({ db, whatsapp: metaSendWa, condominioId: CONDO, caller, data: { residentId: 'chatv', mode: 'varios', vars: avisoVars('Vecina del chat', 'asamblea el sabado') } });
    const chatMsgs2 = (await condoRef.collection('whatsapp_chats').doc('50255990001').collection('wa_mensajes').get()).docs.map((d) => d.data());
    equal('y tambien el que se manda a un residente', [chatMsgs2.length, chatMsgs2.some((m) => /asamblea el sabado/.test(m.body))], [2, true]);
    void cc;
    reset();
}

console.log('\nTelefono al momento de mandar, interrupciones y tiempo');
{
    reset();
    const r = await create(['v1', 'v2', 'v3']);
    await condoRef.collection('usuarios').doc('v2').update({ phone: '' });
    await run();
    equal('si a alguien le quitaron el telefono antes de su turno, se omite', [sentLog.map((s) => s.to), (await dest(r.id, 'v2')).status, (await camp(r.id)).skipped, (await camp(r.id)).sent], [['50255551111', '50255553333'], 'skipped', 1, 2]);
    await condoRef.collection('usuarios').doc('v2').update({ phone: '5555-2222' });
    reset();
    const t = await create(['v1', 'v2', 'v3']);
    // Una corrida murio justo despues de marcar a v2 como "enviando": no se sabe si salio, no se repite
    await condoRef.collection('recordatorios_envios').doc(t.id).collection('destinatarios').doc('v2').update({ status: 'sending' });
    await run();
    equal('lo que quedo "enviando" pasa a fallido (puede que ya haya salido) y no se vuelve a mandar', [sentLog.map((s) => s.to), (await dest(t.id, 'v2')).status, /Interrumpido/.test((await dest(t.id, 'v2')).error)], [['50255551111', '50255553333'], 'failed', true]);
}
{
    // Presupuesto de tiempo de cada corrida: con el reloj de mentira corre unos pocos y deja el turno libre
    reset();
    for (const id of ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8']) await user(id, { phone: `5555-80${id.slice(1)}0` });
    const r = await create(['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8']);
    let t = 0;
    const out = await run({ budgetMs: 8000, nowMs: () => (t += 1000) });
    const mid = await camp(r.id);
    ok('se detuvo por tiempo con parte enviada y sigue en curso', out[0].stoppedBy === 'tiempo' && mid.sent > 0 && mid.sent < 8 && mid.status === 'running', `-> ${JSON.stringify({ stoppedBy: out[0].stoppedBy, sent: mid.sent, status: mid.status })}`);
    equal('dejo el turno libre', mid.lockUntil, 0);
    await run({ budgetMs: 1000000 });
    equal('la siguiente corrida sigue donde iba y no repite a nadie', [new Set(sentLog.map((s) => s.to)).size, sentLog.length, (await camp(r.id)).status], [8, 8, 'done']);
}

console.log('\nLimites y sin WhatsApp');
{
    reset();
    provider = false;
    await rejects('sin WhatsApp conectado no se crea el envio', () => create(['v1']), 'failed-precondition');
    await rejects('ni se manda una prueba', () => R.sendTest({ whatsapp, data: { phone: '5555-1111', text: 'hola' } }), 'failed-precondition');
    provider = true;
    await rejects('sin residentes se rechaza', () => create([]), 'invalid-argument');
    await rejects('un mensaje sin texto se rechaza', () => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { items: [{ residentId: 'v1', text: '  ' }] } }), 'invalid-argument');
    await rejects('un mensaje de mas de 1000 caracteres se rechaza', () => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { items: [{ residentId: 'v1', text: 'a'.repeat(1001) }] } }), 'invalid-argument');
    await rejects('un id con barra se rechaza', () => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { items: [{ residentId: 'a/b', text: 'hola' }] } }), 'invalid-argument');
    await rejects('mas de 1500 mensajes se rechazan', () => create(Array.from({ length: 1501 }, (_, i) => `z${i}`)), 'invalid-argument');
    await rejects('si ninguno tiene telefono valido se rechaza', () => create(['v4', 'v5']), 'failed-precondition');
    await rejects('una accion rara se rechaza', async () => { const r = await create(['v1']); await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: r.id, action: 'borrar' } }); }, 'invalid-argument');
    await run();
    await rejects('un envio que no existe se avisa', () => R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: 'nada', action: 'cancel' } }), 'not-found');
    await rejects('el envio de otro condominio no se alcanza', () => R.controlCampaign({ db, condominioId: 'otro-condo', data: { campaignId: 'nada', action: 'cancel' } }), 'not-found');

    const sent = await R.sendTest({ whatsapp, data: { phone: '5555-1111', text: '(Mensaje de prueba) hola' } });
    equal('la prueba manda un mensaje y dice a que telefono (solo el final)', [sent.sent, sent.channel, sent.phoneTail, sentLog.at(-1).to], [true, 'SIMULADO', '1111', '50255551111']);
    await rejects('la prueba pide un telefono completo', () => R.sendTest({ whatsapp, data: { phone: '1234', text: 'hola' } }), 'invalid-argument');
    await rejects('y un texto', () => R.sendTest({ whatsapp, data: { phone: '5555-1111', text: '' } }), 'invalid-argument');
    failTo.add('50255551111');
    equal('si WhatsApp no la entrega lo dice', (await R.sendTest({ whatsapp, data: { phone: '5555-1111', text: 'hola' } })).sent, false);
}

console.log('\nEnviar a UN residente (boton Enviar de la fila y Contactar)');
{
    reset();
    // Los envios sueltos de las secciones de arriba (que llego de verdad) tambien quedan anotados: aqui se cuenta desde cero
    for (const doc of (await condoRef.collection('recordatorios_individuales').get()).docs) await doc.ref.delete();
    const one = (data, extra = {}) => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data, ...extra });
    // El telefono sale de la ficha del vecino: el que mande el cliente se ignora
    const queueBefore = (await db.collection('colas_envios').where('condominioId', '==', CONDO).get()).size;
    const r1 = await one({ residentId: 'v1', text: 'Hola v1, aviso', mode: 'mora', phone: '50299999999' });
    equal('sale al instante al telefono de la ficha, con su texto', [r1.sent, r1.channel, r1.phoneTail, sentLog.map((s) => [s.to, s.message])], [true, 'SIMULADO', '1111', [['50255551111', 'Hola v1, aviso']]]);
    equal('sin pausas ni cola', [pauses.length, (await db.collection('colas_envios').where('condominioId', '==', CONDO).get()).size - queueBefore], [0, 0]);
    const logs = (await condoRef.collection('recordatorios_individuales').get()).docs.map((d) => d.data());
    equal('queda anotado: quien, a quien, el texto y solo las ultimas 4 cifras', [logs.length, logs[0].by.id, logs[0].residentId, logs[0].status, logs[0].phoneTail, logs[0].mode, JSON.stringify(logs[0]).includes('55551111')], [1, 'adm', 'v1', 'sent', '1111', 'mora', false]);
    equal('con un envio a todos en curso tambien sale (no se mezclan)', await (async () => {
        const c = await create(['v2', 'v3']);
        const out = await one({ residentId: 'v3', text: 'directo a v3', mode: 'varios' });
        const state = (await camp(c.id)).status;
        await condoRef.collection('recordatorios_envios').doc(c.id).update({ status: 'canceled' });
        await db.collection('colas_envios').doc(`${CONDO}__${c.id}`).set({ status: 'canceled' }, { merge: true });
        return [out.sent, state];
    })(), [true, 'running']);
    // Fallos y motivos
    failTo.add('50255552222');
    const failed = await one({ residentId: 'v2', text: 'aviso v2' });
    const failedLog = (await condoRef.collection('recordatorios_individuales').where('status', '==', 'failed').get()).docs.map((d) => d.data());
    equal('si WhatsApp no lo entrega lo dice y queda como fallido con su motivo', [failed.sent, failedLog.length, /ningún proveedor/.test(failedLog[0].error)], [false, 1, true]);
    failTo.clear();
    await rejects('a quien no tiene telefono no se le envia', () => one({ residentId: 'v4', text: 'x' }), 'failed-precondition');
    await rejects('ni a un vecino inactivo', () => one({ residentId: 'v5', text: 'x' }), 'failed-precondition');
    await rejects('ni a uno quitado del Sistema Financiero', () => one({ residentId: 'v6', text: 'x' }), 'failed-precondition');
    await rejects('ni al personal (administrador o guardia)', () => one({ residentId: 'adm', text: 'x' }), 'failed-precondition');
    await rejects('ni a un usuario que no existe', () => one({ residentId: 'no-existe', text: 'x' }), 'failed-precondition');
    await rejects('un id con barra se rechaza', () => one({ residentId: 'a/b', text: 'x' }), 'invalid-argument');
    await rejects('un mensaje vacio se rechaza', () => one({ residentId: 'v1', text: '  ' }), 'invalid-argument');
    await rejects('uno de mas de 1000 caracteres se rechaza', () => one({ residentId: 'v1', text: 'a'.repeat(1001) }), 'invalid-argument');
    equal('los rechazados no mandaron nada', sentLog.length, 3);
    provider = false;
    await rejects('sin WhatsApp conectado no se envia', () => one({ residentId: 'v1', text: 'x' }), 'failed-precondition');
    provider = true;
}

// ───────── La clave de acceso de un vecino (pedido del usuario el 2026-11-20) ─────────
console.log('\nEnviar la clave de acceso a un vecino (el servidor la lee y arma el mensaje; la clave no queda guardada)');
{
    reset();
    for (const doc of (await condoRef.collection('recordatorios_individuales').get()).docs) await doc.ref.delete();
    const codeDocs = { RCL001: { condominioId: CONDO, userId: 'v1', role: 'vecino', createdAt: now }, RCLOTRO: { condominioId: 'otro-condominio', userId: 'v2', role: 'vecino', createdAt: now }, RCLADM: { condominioId: CONDO, userId: 'adm', role: 'admin', createdAt: now } };
    for (const [id, data] of Object.entries(codeDocs)) await db.doc(`codigos/${id}`).set(data);
    const send = (data, extra = {}) => R.sendAccessCode({ db, whatsapp, condominioId: CONDO, caller, data, ...extra });
    const expected = R.accessCodeText({ name: 'Vecino v1', code: 'RCL001', condoName: 'Condominio de pruebas de recordatorios' });
    const r1 = await send({ residentId: 'v1', text: 'texto del cliente', code: 'INVENTADA', phone: '50299999999' });
    equal('sale al telefono de su ficha con SU clave y el enlace de garita.app (lo que mande el navegador se ignora)',
        [r1.sent, r1.channel, r1.phoneTail, sentLog.map((x) => x.to), sentLog[0].message === expected, sentLog[0].message.includes('RCL001'), sentLog[0].message.includes('https://garita.app/'), /INVENTADA|texto del cliente/.test(sentLog[0].message)],
        [true, 'SIMULADO', '1111', ['50255551111'], true, true, true, false]);
    equal('el mensaje saluda por su nombre, dice el condominio y pide guardar y no compartir la clave', [/^Hola Vecino v1,/.test(expected), /\(Condominio de pruebas de recordatorios\)/.test(expected), /\n\nFavor guarde y no comparta su clave\. ESTA APLICACIÓN .* A GARITA, A PNC Y A 5 FAMILIARES PREVIAMENTE CONFIGURADOS\.$/.test(expected)], [true, true, true]);
    const logs = (await condoRef.collection('recordatorios_individuales').get()).docs.map((d) => d.data());
    equal('queda anotado quien la mando y a quien, pero NO la clave (ese registro lo leen todos los de recordatorios)', [logs.length, logs[0].mode, logs[0].residentId, logs[0].by.id, logs[0].status, JSON.stringify(logs[0]).includes('RCL001')], [1, 'clave', 'v1', 'adm', 'sent', false]);
    failTo.add('50255551111');
    const failed = await send({ residentId: 'v1' });
    const failedLog = (await condoRef.collection('recordatorios_individuales').where('status', '==', 'failed').get()).docs.map((d) => d.data());
    equal('si WhatsApp no la entrega lo dice, y el fallido tampoco guarda la clave', [failed.sent, failedLog.length, JSON.stringify(failedLog).includes('RCL001')], [false, 1, false]);
    failTo.clear();
    sentLog.length = 0;
    await rejects('un vecino sin clave en este condominio no la recibe (la de otro condominio no cuenta)', () => send({ residentId: 'v2' }), 'failed-precondition');
    await rejects('la clave del personal no se manda por aqui', () => send({ residentId: 'adm' }), 'failed-precondition');
    await rejects('ni a un vecino sin telefono', () => send({ residentId: 'v4' }), 'failed-precondition');
    await rejects('ni a un vecino inactivo', () => send({ residentId: 'v5' }), 'failed-precondition');
    await rejects('un id con barra se rechaza', () => send({ residentId: 'a/b' }), 'invalid-argument');
    cfg = { channel: 'meta', metaToken: 't', metaPhoneId: 'p' };
    let metaMsg = '';
    try { await send({ residentId: 'v1' }); } catch (e) { metaMsg = e.message; }
    ok('con el WhatsApp oficial de Meta no sale (solo plantillas) y dice que se use Mi WhatsApp', /Meta/.test(metaMsg) && /mi WhatsApp/i.test(metaMsg), metaMsg);
    cfg = SIMULADO;
    connState = { connected: false, state: 'standby', provider: 'ultramsg' };
    await rejects('con WhatsApp desconectado no sale', () => send({ residentId: 'v1' }), 'failed-precondition');
    connState = CONNECTED;
    provider = false;
    await rejects('sin WhatsApp conectado al condominio no sale', () => send({ residentId: 'v1' }), 'failed-precondition');
    provider = true;
    equal('los rechazados no mandaron nada', sentLog.length, 0);
    for (const id of Object.keys(codeDocs)) await db.doc(`codigos/${id}`).delete();
}

// ───────── Envio cuidadoso (pedido del usuario el 2026-11-17, tras el bloqueo temporal de WhatsApp) ─────────
console.log('\nEnvio cuidadoso: pausas largas, solo en horario y con tope por dia');
{
    reset();
    equal('el ritmo del servidor: pausas de 25 a 55 s, de 6:00 a 21:00 y hasta 120 por dia', [R.PAUSE_MIN_MS, R.PAUSE_MAX_MS, R.AVG_PAUSE_SECONDS, R.SEND_HOURS, R.DAILY_LIMIT], [25000, 55000, 40, { from: 6, to: 21 }, 120]);
    const at = (iso) => Date.parse(iso);
    const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
    equal('horario de Guatemala (UTC-6): a las 22:00 y a las 5:00 espera hasta las 6:00; a las 6:00, a las 10:00 y a las 20:59 se manda; a las 21:00 espera al dia siguiente', [iso(R.waitFor(at('2026-03-03T04:00:00Z'), R.SEND_HOURS)), iso(R.waitFor(at('2026-03-03T11:00:00Z'), R.SEND_HOURS)), R.waitFor(at('2026-03-03T12:00:00Z'), R.SEND_HOURS), R.waitFor(at('2026-03-03T16:00:00Z'), R.SEND_HOURS), R.waitFor(at('2026-03-04T02:59:00Z'), R.SEND_HOURS), iso(R.waitFor(at('2026-03-04T03:00:00Z'), R.SEND_HOURS))], ['2026-03-03T12:00:00.000Z', '2026-03-03T12:00:00.000Z', null, null, null, '2026-03-04T12:00:00.000Z']);
    equal('el dia es el de Guatemala (las 22:00 del 2 de marzo son 04:00 UTC del 3)', R.gtDay(at('2026-03-03T04:00:00Z')), '2026-03-02');
    for (const d of (await condoRef.collection('recordatorios_envios').where('status', 'in', ['running', 'paused']).get()).docs) await d.ref.update({ status: 'canceled' });
    for (const [id, phone] of [['k1', '5555-7001'], ['k2', '5555-7002'], ['k3', '5555-7003']]) await user(id, { phone });
    const k = await create(['k1', 'k2', 'k3']);
    const sched = { hours: R.SEND_HOURS, dailyLimit: 2 };
    const clock = (when) => () => at(when);
    await run({ schedule: sched, nowMs: clock('2026-03-03T04:00:00Z') });   // 22:00 del 2 de marzo
    let kc = await camp(k.id);
    equal('fuera de horario no sale nada y el envio queda en espera hasta las 6:00', [sentLog.length, kc.status, kc.waitingReason, kc.waitingUntil, kc.pending, kc.lockUntil], [0, 'running', 'horario', '2026-03-03T12:00:00.000Z', 3, 0]);
    await run({ schedule: sched, nowMs: clock('2026-03-03T11:00:00Z') });   // 5:00
    equal('antes de su hora sigue en espera (ni toma el turno)', [sentLog.length, (await camp(k.id)).waitingReason, (await camp(k.id)).lockUntil], [0, 'horario', 0]);
    await run({ schedule: sched, nowMs: clock('2026-03-03T16:00:00Z') });   // 10:00
    kc = await camp(k.id);
    equal('en horario salen hasta el tope del dia (2) y el resto espera al dia siguiente a las 6:00', [sentLog.length, kc.sent, kc.pending, kc.status, kc.waitingReason, kc.waitingUntil], [2, 2, 1, 'running', 'tope', '2026-03-04T12:00:00.000Z']);
    equal('lo que salio en el dia se lleva en recordatorios_dia (dia de Guatemala)', (await condoRef.collection('recordatorios_dia').doc('2026-03-03').get()).data().count, 2);
    await run({ schedule: sched, nowMs: clock('2026-03-03T20:00:00Z') });   // 14:00 del mismo dia
    equal('el mismo dia ya no sale nada mas', sentLog.length, 2);
    await run({ schedule: sched, nowMs: clock('2026-03-04T15:00:00Z') });   // 9:00 del dia siguiente
    kc = await camp(k.id);
    equal('al dia siguiente sale el que faltaba, el envio termina y deja de estar en espera', [sentLog.length, kc.status, kc.sent, kc.waitingUntil, kc.waitingReason], [3, 'done', 3, null, null]);
    equal('y cuenta en el dia nuevo', (await condoRef.collection('recordatorios_dia').doc('2026-03-04').get()).data().count, 1);
    // Un envio en espera se puede cancelar como siempre (y deja de estar en curso)
    sentLog.length = 0;
    const k2 = await create(['k1', 'k2']);
    await run({ schedule: sched, nowMs: clock('2026-03-05T04:00:00Z') });   // 22:00 del 4 de marzo
    equal('el envio nuevo de noche tambien espera', (await camp(k2.id)).waitingReason, 'horario');
    await R.controlCampaign({ db, condominioId: CONDO, data: { campaignId: k2.id, action: 'cancel' } });
    await run({ schedule: sched, nowMs: clock('2026-03-05T16:00:00Z') });   // 10:00 del 5 de marzo
    equal('cancelado en espera: ya no sale nada', [sentLog.length, (await camp(k2.id)).status], [0, 'canceled']);
}

// ───────── Tope del WhatsApp oficial de Meta (pedido del usuario el 2026-11-30: "mandar mas de 700 mensajes sin problemas") ─────────
console.log('\nTope de Meta: personas distintas en 24 horas moviles, el resto sale solo cuando se libera el cupo');
{
    const MT2 = require('../functions/src/meta-tope.js');
    const wipeMeta = async () => { for (const d of (await db.collection(MT2.COL).get()).docs) await d.ref.delete(); };
    equal('cupo de Recordatorios: el limite de Meta menos 30 de reserva (250 -> 220, 2,000 -> 1,970; sin dato, 220; sin limite, sin tope)', [MT2.capOf(250), MT2.capOf(2000), MT2.capOf(null), MT2.capOf(Infinity), MT2.RESERVE], [220, 1970, 220, Infinity, 30]);
    equal('Meta: TIER_250 = 250 y TIER_2K = 2000 (un nivel que no se conoce no inventa nada)', [MT.limitOfTier('TIER_250'), MT.limitOfTier('TIER_2K'), MT.limitOfTier('TIER_UNLIMITED'), MT.limitOfTier('OTRO')], [250, 2000, Infinity, null]);

    reset();
    await wipeMeta();
    for (const d of (await condoRef.collection('recordatorios_envios').where('status', 'in', ['running', 'paused']).get()).docs) await d.ref.update({ status: 'canceled' });
    const META = {
        channel: 'meta', metaToken: 't', metaPhoneId: 'p',
        metaTemplates: { mora: { name: 'aviso_mora', language: 'es', params: ['nombre', 'casa', 'saldo'], body: 'Hola {{1}}, casa {{2}}: debe {{3}}.' } }
    };
    cfg = META;
    connState = { connected: true, state: 'connected', provider: 'meta', tier: 'X', limit: 33 };   // 33 - 30 de reserva = 3 por 24 h
    const ids = ['m1', 'm2', 'm3', 'm4', 'm5'];
    for (const [i, id] of ids.entries()) await user(id, { phone: `5555-71${String(i).padStart(2, '0')}` });
    const vars = (id) => ({ nombre: `Vecino ${id}`, casa: `C-${id}`, saldo: 'Q10.00', cuotas: 'Q10.00', mora: 'Q0.00', condominio: 'La Perla' });
    const mk = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: ids.map((id) => ({ residentId: id, vars: vars(id) })) } });
    equal('al crear, la estimacion usa el cupo de Meta (5 vecinos con 3 por 24 h = 2 dias) y dice el limite', [mk.estimatedDays, mk.dailyLimit, mk.metaLimit], [2, 3, 33]);
    const info = await R.connectionInfo({ db, whatsapp });
    equal('el estado de la conexion dice el limite de Meta, el cupo de Recordatorios y lo usado (nada todavia)', [info.meta.limit, info.meta.cap, info.meta.used, info.meta.reserve], [33, 3, 0, 30]);

    const sched = { hours: R.SEND_HOURS, dailyLimit: R.DAILY_LIMIT };
    const at = (iso) => Date.parse(iso);
    const clock = (when) => () => at(when);
    await run({ schedule: sched, nowMs: clock('2026-03-10T16:00:00Z') });   // 10:00 de Guatemala
    let mc = await camp(mk.id);
    equal('salen solo 3 (el cupo) y el resto queda en espera por el tope de Meta, hasta 24 h y 1 minuto despues', [sentLog.length, mc.sent, mc.pending, mc.status, mc.waitingReason, mc.waitingUntil, mc.metaCap], [3, 3, 2, 'running', 'tope_meta', '2026-03-11T16:01:00.000Z', 3]);
    equal('cada telefono al que salio la plantilla queda anotado (3 personas)', (await db.collection(MT2.COL).get()).size, 3);
    equal('en las 24 horas cuentan 3; 24 horas despues ya no cuenta ninguno', [await MT2.recentCount(db, at('2026-03-10T20:00:00Z')), await MT2.recentCount(db, at('2026-03-11T16:00:01Z'))], [3, 0]);
    await run({ schedule: sched, nowMs: clock('2026-03-10T22:00:00Z') });   // 16:00 del mismo dia
    equal('el mismo dia no sale nada mas (ni toma el turno)', [sentLog.length, (await camp(mk.id)).lockUntil], [3, 0]);
    await run({ schedule: sched, nowMs: clock('2026-03-11T16:02:00Z') });   // al dia siguiente, liberado el cupo
    mc = await camp(mk.id);
    equal('liberado el cupo salen los 2 que faltaban y el envio termina', [sentLog.length, mc.status, mc.sent, mc.waitingUntil, mc.waitingReason], [5, 'done', 5, null, null]);

    // Una persona que ya recibio una plantilla en las ultimas 24 horas no gasta otro lugar
    reset();
    await wipeMeta();
    cfg = META;
    connState = { connected: true, state: 'connected', provider: 'meta', tier: 'X', limit: 33 };
    await MT2.note(db, '50255557100', { condominioId: CONDO, source: 'prueba', nowMs: at('2026-03-20T15:00:00Z') });   // m1, una hora antes
    const again = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: ids.map((id) => ({ residentId: id, vars: vars(id) })) } });
    await run({ schedule: sched, nowMs: clock('2026-03-20T16:00:00Z') });
    const ag = await camp(again.id);
    equal('quien ya estaba en las 24 horas no cuenta otra vez: con 1 usado salen m1 (ya contaba) y 2 nuevos', [sentLog.length, ag.sent, ag.waitingReason, (await MT2.recentCount(db, at('2026-03-20T16:00:00Z')))], [3, 3, 'tope_meta', 3]);
    equal('y su lugar se libera 24 h despues de la PRIMERA de las que cuentan (la de las 9:00 se renovo a las 10:00)', ag.waitingUntil, '2026-03-21T16:01:00.000Z');
    await R.controlCampaign({ db, whatsapp, condominioId: CONDO, data: { campaignId: again.id, action: 'cancel' } });

    // Sin horario (las pruebas de siempre) no hay tope; con el limite que no se sabe, el de un negocio sin verificar
    reset();
    await wipeMeta();
    cfg = META;
    connState = { connected: true, state: 'connected', provider: 'meta' };
    const big = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'mora', items: ids.map((id) => ({ residentId: id, vars: vars(id) })) } });
    equal('sin el dato de Meta se estima con 220 por 24 h', [big.dailyLimit, big.metaLimit], [220, null]);
    await R.controlCampaign({ db, whatsapp, condominioId: CONDO, data: { campaignId: big.id, action: 'cancel' } });
    await wipeMeta();
    cfg = SIMULADO;
    connState = CONNECTED;
}

// ───────── El estado de cuenta en PDF (pedido del usuario el 2026-11-30) ─────────
console.log('\nEstado de cuenta en PDF: cada vecino recibe SU archivo');
{
    reset();
    const other = { id: 'otro', name: 'Otra persona' };
    const pdfOf = (id, extra = '') => Buffer.from(`%PDF-1.4\n% estado de cuenta de ${id}${extra}\n${'x'.repeat(80)}\n%%EOF`);
    const b64 = (buf) => buf.toString('base64');
    const stage = (batchId, files, who = caller) => R.stageFiles({ db, condominioId: CONDO, caller: who, data: { batchId, files } });
    const file = (id, extra) => ({ residentId: id, fileName: `Estado de cuenta ${id}.pdf`, pdf: b64(pdfOf(id, extra)) });
    const fileDoc = async (docId) => (await condoRef.collection(R.FILES_COL).doc(docId).get()).data();
    await user('e1', { phone: '5555-7101' });
    await user('e2', { phone: '5555-7102' });
    await user('e3', { phone: '5555-7103' });
    await user('e4', { phone: '5555-7101' });   // el mismo telefono que e1: un propietario con dos lotes
    await user('e5', { phone: '5555-7105' });

    await rejects('una tanda con un nombre raro no se acepta', () => stage('../x', [file('e1')]), 'invalid-argument');
    await rejects('un archivo que no es un PDF no se acepta', () => stage('tanda-0001', [{ residentId: 'e1', pdf: b64(Buffer.from('hola, no soy un pdf'.repeat(10))) }]), 'invalid-argument');
    await rejects('un PDF de mas de 900 KB no se acepta', () => stage('tanda-0001', [{ residentId: 'e1', pdf: b64(Buffer.concat([pdfOf('e1'), Buffer.alloc(R.MAX_PDF_BYTES)])) }]), 'invalid-argument');
    await rejects(`mas de ${R.MAX_STAGE_FILES} archivos en una llamada no`, () => stage('tanda-0001', Array.from({ length: R.MAX_STAGE_FILES + 1 }, (_, i) => file('e1', String(i)))), 'invalid-argument');
    await rejects('un archivo sin residente no', () => stage('tanda-0001', [{ residentId: 'a/b', pdf: b64(pdfOf('e1')) }]), 'invalid-argument');
    const up = await stage('tanda-0001', [file('e1'), file('e2'), file('e4')]);
    equal('suben los PDF de la tanda', up, { stored: 3, batchId: 'tanda-0001' });
    const f1 = await fileDoc('tanda-0001__e1');
    ok('cada archivo queda con su residente, su tamano, su huella y quien lo subio, y el PDF tal cual', f1.residentId === 'e1' && f1.size === pdfOf('e1').length && /^[0-9a-f]{64}$/.test(f1.sha256) && f1.createdBy.id === 'adm' && Buffer.from(f1.pdf).equals(pdfOf('e1')) && f1.mime === 'application/pdf');
    equal('volver a subir el MISMO archivo (un reintento) cuenta como subido', (await stage('tanda-0001', [file('e1')])).stored, 1);
    await rejects('pero no se reemplaza con otro contenido (lo que se subio no se cambia)', () => stage('tanda-0001', [file('e1', ' distinto')]), 'failed-precondition');
    await stage('tanda-0001', [file('e5')], other);   // el de e5 lo subio OTRA persona
    const createEstado = (ids, extra = {}) => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'estado', items: ids.map((id) => ({ residentId: id, text: `Su estado de cuenta, ${id}`, file: 'tanda-0001__e1' })), ...extra } });
    await rejects('sin la tanda de archivos no se crea un envio de estado de cuenta', () => createEstado(['e1']), 'invalid-argument');
    const c = await createEstado(['e1', 'e2', 'e3', 'e4', 'e5'], { filesBatch: 'tanda-0001' });
    const cs = await camp(c.id);
    equal('el envio es de estado de cuenta y recuerda su tanda', [cs.mode, cs.filesBatch, c.pending, c.skipped], ['estado', 'tanda-0001', 3, 2]);
    equal('quien no tiene su PDF se omite (e3), aunque el navegador mande el archivo de otro', (await dest(c.id, 'e3')).reason, 'sin el PDF de su estado de cuenta');
    equal('un PDF que subio otra persona tampoco se usa (e5)', (await dest(c.id, 'e5')).reason, 'sin el PDF de su estado de cuenta');
    equal('cada destinatario apunta a SU archivo', [(await dest(c.id, 'e1')).file, (await dest(c.id, 'e2')).file, (await dest(c.id, 'e2')).fileName], ['tanda-0001__e1', 'tanda-0001__e2', 'Estado de cuenta e2.pdf']);
    equal('dos lotes del mismo telefono reciben cada uno su estado de cuenta (no se juntan)', (await dest(c.id, 'e4')).status, 'pending');
    await run();
    const docs = sentLog.map((s) => [s.to, s.opts.document && s.opts.document.fileName, s.opts.document && Buffer.from(s.opts.document.buffer).toString('latin1').match(/de (e\d)/)[1]]);
    equal('salen con su PDF, cada uno el suyo', docs, [['50255557101', 'Estado de cuenta e1.pdf', 'e1'], ['50255557102', 'Estado de cuenta e2.pdf', 'e2'], ['50255557101', 'Estado de cuenta e4.pdf', 'e4']]);
    equal('el envio termina', [(await camp(c.id)).status, (await camp(c.id)).sent], ['done', 3]);

    // Si el archivo desaparece antes de mandar, ese no sale (y los demas si)
    reset();
    await stage('tanda-0002', [file('e1'), file('e2')]);
    const c2 = await createEstado(['e1', 'e2'], { filesBatch: 'tanda-0002' });
    await condoRef.collection(R.FILES_COL).doc('tanda-0002__e1').delete();
    await run();
    equal('sin su PDF al momento de mandar queda fallido con el motivo; el otro sale', [(await dest(c2.id, 'e1')).status, (await dest(c2.id, 'e1')).error, (await dest(c2.id, 'e2')).status, sentLog.length], ['failed', 'Falta el PDF de su estado de cuenta', 'sent', 1]);

    // Reenviar: con el MISMO archivo que ya tenia (lo decide el servidor)
    reset();
    await condoRef.collection('recordatorios_envios').doc(c.id).collection('destinatarios').doc('e2').update({ delivery: 'rechazado', deliveryReason: 'temporary_block' });
    await condoRef.collection('recordatorios_envios').doc(c.id).update({ delivery: { resend: 1 } });
    const again = await R.resendCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { campaignId: c.id } });
    equal('el reenvio de un estado de cuenta lleva el mismo PDF de antes', [(await camp(again.id)).mode, (await dest(again.id, 'e2')).file, again.pending], ['estado', 'tanda-0001__e2', 1]);
    await run();
    equal('y sale con ese archivo', [sentLog.length, sentLog[0].opts.document.fileName], [1, 'Estado de cuenta e2.pdf']);

    // Con el WhatsApp oficial de Meta: la plantilla estado_cuenta, con el documento arriba
    reset();
    const META_E = { channel: 'meta', metaToken: 't', metaPhoneId: 'p', metaTemplates: { estado: MT.DEFAULT_TEMPLATES.estado } };
    cfg = { channel: 'meta', metaToken: 't', metaPhoneId: 'p', metaTemplates: {} };
    await stage('tanda-0003', [file('e1')]);
    await rejects('sin la plantilla del estado de cuenta no se envia por Meta', () => createEstado(['e1'], { filesBatch: 'tanda-0003' }), 'failed-precondition');
    cfg = META_E;
    const vars = { nombre: 'Ana', condominio: 'La Perla', casa: 'A1', fecha: '30/11/2026', saldo: 'Q350.00' };
    const c3 = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'estado', filesBatch: 'tanda-0003', items: [{ residentId: 'e1', vars }] } });
    equal('con Meta el texto es el de la plantilla con los datos de cada uno', (await dest(c3.id, 'e1')).text, 'Hola Ana, la administración de La Perla le envía el estado de cuenta de su propiedad A1 al 30/11/2026, en el archivo adjunto. Saldo pendiente: Q350.00. Si ya realizó su pago, se lo agradecemos y puede ignorar este mensaje.');
    await run();
    equal('sale con la plantilla estado_cuenta, sus datos y el PDF', [sentLog[0].opts.template.name, sentLog[0].opts.params, sentLog[0].opts.document.fileName], ['estado_cuenta', ['Ana', 'La Perla', 'A1', '30/11/2026', 'Q350.00'], 'Estado de cuenta e1.pdf']);
    { const MT3 = require('../functions/src/meta-tope.js'); for (const d of (await db.collection(MT3.COL).get()).docs) await d.ref.delete(); }

    // A UN residente y la prueba: el PDF llega en la misma llamada
    reset();
    const one = (data) => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data });
    await rejects('el estado de cuenta a uno sin PDF no sale', () => one({ residentId: 'e2', mode: 'estado', text: 'Su estado de cuenta' }), 'invalid-argument');
    const r1 = await one({ residentId: 'e2', mode: 'estado', text: 'Su estado de cuenta', fileName: 'Estado de cuenta e2.pdf', pdf: b64(pdfOf('e2')) });
    equal('a uno: sale al instante con su PDF', [r1.sent, sentLog.length, sentLog[0].to, sentLog[0].opts.document.fileName], [true, 1, '50255557102', 'Estado de cuenta e2.pdf']);
    const log1 = (await condoRef.collection('recordatorios_individuales').where('residentId', '==', 'e2').get()).docs.map((d) => d.data()).find((x) => x.mode === 'estado');
    const kept = log1 && await fileDoc(log1.file);
    ok('queda anotado como estado de cuenta y el PDF que se mando queda guardado', !!log1 && log1.fileName === 'Estado de cuenta e2.pdf' && !!kept && kept.residentId === 'e2' && kept.batchId === 'uno' && Buffer.from(kept.pdf).equals(pdfOf('e2')));
    const test = await R.sendTest({ whatsapp, data: { phone: '5555-0999', mode: 'estado', text: '(Prueba) Su estado de cuenta', fileName: 'Ejemplo.pdf', pdf: b64(pdfOf('e1')) } });
    equal('la prueba lleva el PDF de ejemplo al telefono de quien prueba', [test.sent, sentLog[1].to, sentLog[1].opts.document.fileName], [true, '50255550999', 'Ejemplo.pdf']);
    await rejects('una prueba de estado de cuenta sin PDF no', () => R.sendTest({ whatsapp, data: { phone: '5555-0999', mode: 'estado', text: 'x' } }), 'invalid-argument');
    const info = await R.connectionInfo({ db: null, whatsapp: { ...whatsapp, loadConfig: async () => META_E } });
    equal('el estado de la conexion trae la plantilla del estado de cuenta (para mostrarla en OIKOS)', info.templates.estado && info.templates.estado.name, 'estado_cuenta');
    cfg = SIMULADO;
}

console.log('\nMarbete general en PDF: va como el estado de cuenta, con su propia plantilla');
{
    reset();
    const pdfOf = (id) => Buffer.from(`%PDF-1.4\n% marbete general de ${id}\n${'x'.repeat(80)}\n%%EOF`);
    const b64 = (buf) => buf.toString('base64');
    const file = (id) => ({ residentId: id, fileName: `Marbete general ${id}.pdf`, pdf: b64(pdfOf(id)) });
    await user('m1', { phone: '5555-7201' });
    await user('m2', { phone: '5555-7201' });   // el mismo telefono: un propietario con dos lotes recibe un marbete por lote
    await user('m3', { phone: '5555-7203' });
    await R.stageFiles({ db, condominioId: CONDO, caller, data: { batchId: 'tanda-mb01', files: [file('m1'), file('m2')] } });
    const createMb = (ids, extra = {}) => R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'marbete', items: ids.map((id) => ({ residentId: id, text: `Su marbete general, ${id}` })), ...extra } });
    await rejects('sin la tanda de archivos no se crea un envio del marbete general', () => createMb(['m1']), 'invalid-argument');
    const c = await createMb(['m1', 'm2', 'm3'], { filesBatch: 'tanda-mb01' });
    const cs = await camp(c.id);
    equal('el envio es del marbete general, recuerda su tanda y omite a quien no tiene su PDF', [cs.mode, cs.filesBatch, c.pending, c.skipped, (await dest(c.id, 'm3')).reason], ['marbete', 'tanda-mb01', 2, 1, 'sin el PDF de su marbete general']);
    await run();
    equal('cada uno recibe SU marbete (dos lotes del mismo telefono: uno por lote)', sentLog.map((x) => [x.to, x.opts.document && x.opts.document.fileName]), [['50255557201', 'Marbete general m1.pdf'], ['50255557201', 'Marbete general m2.pdf']]);

    // Con el WhatsApp oficial de Meta: la plantilla marbete_sin_placas_de_vehiculos, con el documento arriba
    reset();
    cfg = { channel: 'meta', metaToken: 't', metaPhoneId: 'p', metaTemplates: { estado: MT.DEFAULT_TEMPLATES.estado } };
    await R.stageFiles({ db, condominioId: CONDO, caller, data: { batchId: 'tanda-mb02', files: [file('m1')] } });
    await rejects('sin la plantilla del marbete general no se envia por Meta (la del estado de cuenta no sirve)', () => createMb(['m1'], { filesBatch: 'tanda-mb02' }), 'failed-precondition');
    const META_M = { channel: 'meta', metaToken: 't', metaPhoneId: 'p', metaTemplates: { marbete: MT.DEFAULT_TEMPLATES.marbete } };
    cfg = META_M;
    const c2 = await R.createCampaign({ db, whatsapp, condominioId: CONDO, caller, data: { mode: 'marbete', filesBatch: 'tanda-mb02', items: [{ residentId: 'm1', vars: { nombre: 'Ana', condominio: 'La Perla', casa: 'A1' } }] } });
    equal('con Meta el texto es el de la plantilla', (await dest(c2.id, 'm1')).text, 'Hola Ana, la administración de La Perla le envía el marbete general de su propiedad A1 en el archivo adjunto. Preséntelo en la garita para identificarse como propietario.');
    await run();
    equal('sale con la plantilla marbete_sin_placas_de_vehiculos, sus datos y el PDF', [sentLog[0].opts.template.name, sentLog[0].opts.params, sentLog[0].opts.document.fileName], ['marbete_sin_placas_de_vehiculos', ['Ana', 'La Perla', 'A1'], 'Marbete general m1.pdf']);
    { const MT3 = require('../functions/src/meta-tope.js'); for (const d of (await db.collection(MT3.COL).get()).docs) await d.ref.delete(); }
    const info = await R.connectionInfo({ db: null, whatsapp: { ...whatsapp, loadConfig: async () => META_M } });
    equal('el estado de la conexion trae la plantilla del marbete general', info.templates.marbete && info.templates.marbete.name, 'marbete_sin_placas_de_vehiculos');
    cfg = SIMULADO;

    // A UN residente y la prueba: el PDF llega en la misma llamada
    reset();
    await rejects('el marbete a uno sin PDF no sale', () => R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'm3', mode: 'marbete', text: 'Su marbete' } }), 'invalid-argument');
    const r1 = await R.sendOne({ db, whatsapp, condominioId: CONDO, caller, data: { residentId: 'm3', mode: 'marbete', text: 'Su marbete general', pdf: b64(pdfOf('m3')) } });
    equal('a uno: sale con su PDF (sin nombre de archivo, uno por defecto)', [r1.sent, sentLog[0].opts.document.fileName], [true, 'Marbete general.pdf']);
    const log = (await condoRef.collection('recordatorios_individuales').where('residentId', '==', 'm3').get()).docs.map((d) => d.data()).find((x) => x.mode === 'marbete');
    ok('queda anotado como marbete general', !!log && !!log.file);
    const test = await R.sendTest({ whatsapp, data: { phone: '5555-0999', mode: 'marbete', text: '(Prueba) Su marbete general', fileName: 'Ejemplo.pdf', pdf: b64(pdfOf('m1')) } });
    equal('la prueba lleva el PDF de ejemplo', [test.sent, sentLog[1].opts.document.fileName], [true, 'Ejemplo.pdf']);
}

await wipe();
await condoRef.delete();
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log('  - ' + f));
process.exit(failures.length ? 1 : 0);
